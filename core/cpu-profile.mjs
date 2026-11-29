import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeAtomic } from './atomic-file.mjs';
import { DEFAULT_SLOW_THRESHOLDS, startLoopDelayTimer } from './slow-log.mjs';

export const DEFAULT_PROFILE_SECONDS = 60;
export const MAX_PROFILE_SECONDS = 300;
const KEEP_PROFILES = 3;
const PROFILE_NAME = /^cpu-\d{13}-[a-f0-9-]{36}\.cpuprofile$/;
const APP_ROOT = fileURLToPath(new URL('../', import.meta.url));
const V8_FRAMES = new Set(['(root)', '(program)', '(idle)', '(garbage collector)']);
const SYNC_FRAMES = /^(?:DatabaseSync\.|StatementSync\.|JSON\.(?:parse|stringify)$)|Sync(?:$|\.)/;
const NATIVE_FRAMES = /^(?:exec|run|get|all|iterate|prepare|(?:DatabaseSync|StatementSync)\.[a-zA-Z]+|JSON\.(?:parse|stringify))$/;
const SQLITE_CALLER = /^core\/(?:db|session-search-index|memory\/index)\.mjs:/;
const SQLITE_METHOD = /^(?:exec|run|get|all|iterate|prepare)$/;

// Keep only source locations in the installed app and Node, and a few V8/native
// labels. Dynamic scripts can put arbitrary strings in names and source URLs.
function sourceFile(url) {
  if (/^node:[a-zA-Z0-9_/-]+$/.test(url)) return url;
  if (!url.startsWith('file:') || /[?#]/.test(url)) return '';
  try {
    const relative = path.relative(APP_ROOT, fileURLToPath(url)).split(path.sep).join('/');
    return /^(?:core|node_modules|web)\/(?:[a-zA-Z0-9_.@/-]+)\.(?:[cm]?js|json)$/.test(relative) ? relative : '';
  } catch {
    return '';
  }
}

function safeProfile({ nodes, startTime, endTime, samples, timeDeltas }) {
  const files = new Map();
  return {
    startTime, endTime, samples, timeDeltas,
    nodes: nodes.map(({ id, callFrame, hitCount, children, positionTicks }) => {
      const { functionName, url, scriptId, lineNumber, columnNumber } = callFrame;
      if (!files.has(url)) files.set(url, sourceFile(url));
      const file = files.get(url);
      const name = file && /^[\w$ .<>[\]/:-]{1,120}$/.test(functionName) ? functionName
        : !url && scriptId === '0' && (V8_FRAMES.has(functionName) || NATIVE_FRAMES.test(functionName)) ? functionName
          : '(anonymous)';
      return { id, hitCount, children, positionTicks, callFrame: {
        functionName: name, scriptId, url: file, lineNumber: file ? lineNumber : -1, columnNumber: file ? columnNumber : -1,
      } };
    }),
  };
}

function locationOf({ url, lineNumber }) {
  return url && lineNumber >= 0 ? `${url}:${lineNumber + 1}` : url || null;
}

function summarize({ nodes, samples, timeDeltas }) {
  const parents = new Map();
  for (const { callFrame, children } of nodes) {
    for (const child of children ?? []) parents.set(child, callFrame);
  }
  const samplesByNode = new Map();
  for (let i = 0; i < samples.length; i++) {
    const id = samples[i];
    samplesByNode.set(id, (samplesByNode.get(id) ?? 0) + timeDeltas[i]);
  }
  const totals = new Map();
  for (const { id, callFrame: frame } of nodes) {
    const selfUs = samplesByNode.get(id);
    if (selfUs === undefined) continue;
    const { functionName } = frame;
    if (V8_FRAMES.has(functionName)) continue;
    const location = locationOf(frame);
    const caller = !location && parents.has(id) ? locationOf(parents.get(id)) : null;
    const key = JSON.stringify([functionName, location, caller]);
    if (!totals.has(key)) totals.set(key, { functionName, location, ...(caller ? { caller } : {}), selfMs: 0 });
    totals.get(key).selfMs += selfUs / 1000;
  }
  const ranked = [...totals.values()].sort((a, b) => b.selfMs - a.selfMs);
  const top = (frames) => frames.slice(0, 10).map((frame) => ({ ...frame, selfMs: Math.round(frame.selfMs) }));
  const likelySync = ranked.filter(({ functionName, caller }) => SYNC_FRAMES.test(functionName) ||
    (SQLITE_METHOD.test(functionName) && SQLITE_CALLER.test(caller ?? '')));
  return { topSelf: top(ranked), likelySync: top(likelySync) };
}

async function capture(seconds) {
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 1000 });
    await session.post('Profiler.start');
    const started = performance.now();
    const startedAt = Date.now();
    const stalls = [];
    const record = (at, lag) => {
      if (lag >= DEFAULT_SLOW_THRESHOLDS.loopMs) {
        stalls.push({ at: new Date(startedAt + at - started).toISOString(), ms: Math.round(lag) });
      }
    };
    const timer = startLoopDelayTimer(record);
    try {
      await delay(seconds * 1000);
    } finally {
      // The stop timer can run before an overdue monitoring tick.
      record(performance.now(), timer.pendingLag());
      timer.stop();
    }
    const durationMs = Math.round(performance.now() - started);
    const { profile } = await session.post('Profiler.stop');
    return { profile: safeProfile(profile), startedAt: new Date(startedAt).toISOString(), durationMs, stalls };
  } finally {
    session.disconnect();
  }
}

export function createCpuProfiler(dataDir) {
  const directory = path.resolve(dataDir, 'diagnostics', 'cpu-profiles');
  const results = new Map();
  let active = false;

  async function run(profileId, seconds, filename) {
    try {
      const { profile, ...timing } = await capture(seconds);
      const summary = { ...timing, ...summarize(profile) };
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const files = (await fs.readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && PROFILE_NAME.test(entry.name))
        .map((entry) => entry.name).sort().reverse();
      for (const old of files.slice(KEEP_PROFILES - 1)) {
        await fs.rm(path.join(directory, old), { force: true });
      }
      const savedPath = path.join(directory, filename);
      await writeAtomic(savedPath, JSON.stringify(profile), { mode: 0o600 });
      results.set(profileId, { profileId, state: 'completed', path: savedPath, summary });
    } catch {
      results.set(profileId, { profileId, state: 'failed' });
    } finally {
      active = false;
    }
  }

  return {
    get: (profileId) => results.get(profileId),
    start(seconds) {
      if (active) return null;
      active = true;
      const profileId = randomUUID();
      const result = { profileId, state: 'running' };
      results.set(profileId, result);
      if (results.size > KEEP_PROFILES) results.delete(results.keys().next().value);
      void run(profileId, seconds, `cpu-${Date.now()}-${profileId}.cpuprofile`);
      return result;
    },
  };
}
