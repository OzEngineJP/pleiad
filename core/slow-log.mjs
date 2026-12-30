import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { appendBounded } from './bounded-log.mjs';

/** @type {Readonly<{ clientMs: number, serverMs: number, loopMs: number, loopWindowMs: number, submitMs: number }>} */
export const DEFAULT_SLOW_THRESHOLDS = Object.freeze({
  clientMs: 2000,
  serverMs: 1000,
  loopMs: 500,
  loopWindowMs: 1000,
  submitMs: 2000,
});

export const SLOW_LOG_FILENAME = 'slow-commands.log';
export const DEFAULT_SLOW_LOG_MAX_BYTES = 128 * 1024;
const MAX_BATCH_ENTRIES = 100;

const ALLOWED_KINDS = new Set([
  'client-pending',
  'client-rtt',
  'server-cmd',
  'event-loop',
  'submit-wait',
  'waiting-card',
  'history-open',
]);
// 会話を開いて最新が見えるまで（history-open）の欄。押した所・窓・道（中継か）と、時間の内訳
const HISTORY_PANES = new Set(['child', 'task', 'host', 'main', 'subagent', 'thread']);
const HISTORY_ENTRIES = new Set(['card', 'list', 'thread', 'tool', 'other']);
const HISTORY_PHASES = new Set(['open', 'reread', 'older']);
const HISTORY_MS_KEYS = ['serverMs', 'replyMs', 'buildMs', 'readMs', 'longTaskMs', 'longTaskMaxMs'];
const HISTORY_COUNT_KEYS = ['bytes', 'served', 'total', 'olderAuto', 'longTasks', 'reads', 'painted'];
const HISTORY_BOOL_KEYS = ['running', 'relay', 'oldFirst', 'closed'];
// 裏で定期に読む命令（使用枠。5 分ごとに 35〜91 秒かかる）。1 回ずつ書くと記録の 4 割を占めて
// 4 時間で流れるので、1 時間に 1 行だけ、回数（repeats）と最も遅かった ms を書く
const BACKGROUND_COMMANDS = new Set(['providerUsage', 'invoke:delegation.usage', 'invoke:delegation.usageRefresh']);
const BACKGROUND_SUMMARY_MS = 60 * 60_000;
const ALLOWED_SOURCES = new Set(['client', 'server']);
const ALLOWED_OUTCOMES = new Set(['pending', 'ok', 'error', 'closed', 'cancelled', 'sent']);
const ALLOWED_PHASES = new Set([
  'newSession',
  'preSend',
  'settings',
  'mode',
  'worktree',
  'postSettings',
  'send',
  'compact',
  'done',
]);

const SAFE_TOKEN_RE = /^[a-zA-Z0-9_.:-]+$/;

const WAIT_MS_KEYS = [
  'newSessionMs',
  'settingsMs',
  'modeMs',
  'worktreeMs',
  'postSettingsMs',
  'sendMs',
  'compactMs',
];
const WAIT_BOOL_KEYS = ['hadSettingsWrite', 'hadModeWrite', 'hadWorktree', 'cancelled', 'hasNewSession'];

function parseThreshold(raw, fallback, min = 0) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.round(n);
}

/**
 * Reads threshold overrides from environment variables (primarily for tests/diagnostics).
 */
export function readSlowThresholds(env = process.env) {
  return {
    clientMs: parseThreshold(env?.PLEIAD_SLOW_CLIENT_MS, DEFAULT_SLOW_THRESHOLDS.clientMs, 1),
    serverMs: parseThreshold(env?.PLEIAD_SLOW_SERVER_MS, DEFAULT_SLOW_THRESHOLDS.serverMs, 1),
    loopMs: parseThreshold(env?.PLEIAD_SLOW_LOOP_MS, DEFAULT_SLOW_THRESHOLDS.loopMs, 1),
    loopWindowMs: parseThreshold(env?.PLEIAD_SLOW_LOOP_WINDOW_MS, DEFAULT_SLOW_THRESHOLDS.loopWindowMs, 10),
    submitMs: parseThreshold(env?.PLEIAD_SLOW_SUBMIT_MS, DEFAULT_SLOW_THRESHOLDS.submitMs, 1),
  };
}

function safeToken(value, maxLen = 80) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return undefined;
  if (!SAFE_TOKEN_RE.test(trimmed)) return undefined;
  return trimmed;
}

function safeMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function safeCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function safeAt(value, now) {
  if (typeof value === 'string' && value.length <= 40) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(now()).toISOString();
}

function sanitizeWait(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  if (typeof raw.phase === 'string' && ALLOWED_PHASES.has(raw.phase)) {
    out.phase = raw.phase;
  }
  for (const key of WAIT_MS_KEYS) {
    const ms = safeMs(raw[key]);
    if (ms !== undefined) out[key] = ms;
  }
  for (const key of WAIT_BOOL_KEYS) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Strips any payload fields (message text, titles, file paths, settings values) and
 * returns a sanitized diagnostic log entry, or null if the entry is invalid.
 */
export function sanitizeSlowEntry(raw, { defaultSource = 'server', now = Date.now } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.kind !== 'string' || !ALLOWED_KINDS.has(raw.kind)) return null;
  const source = typeof raw.source === 'string' && ALLOWED_SOURCES.has(raw.source) ? raw.source : defaultSource;
  if (!ALLOWED_SOURCES.has(source)) return null;

  const entry = {
    at: safeAt(raw.at, now),
    kind: raw.kind,
    source,
  };
  if (raw.kind === 'waiting-card') {
    const id = safeToken(raw.id);
    const connectionId = safeToken(raw.connectionId);
    const { phase, revision, surface } = raw;
    if (!id || !connectionId || !Number.isSafeInteger(revision) || revision < 0 ||
        !['received', 'ignored', 'drawn'].includes(phase)) return null;
    return { ...entry, id, connectionId, revision, phase,
      ...(phase === 'drawn' && ['conversation', 'detail', 'thread'].includes(surface) ? { surface } : {}) };
  }
  if (raw.kind === 'history-open') return sanitizeHistoryOpen(raw, entry);

  const command = safeToken(raw.command, 80);
  if (command !== undefined) entry.command = command;

  const ms = safeMs(raw.ms);
  if (ms !== undefined) entry.ms = ms;

  const sessionId = safeToken(raw.sessionId, 80);
  if (sessionId !== undefined) entry.sessionId = sessionId;

  if (typeof raw.outcome === 'string' && ALLOWED_OUTCOMES.has(raw.outcome)) {
    entry.outcome = raw.outcome;
  }

  const errorCode = safeToken(raw.errorCode, 64);
  if (errorCode !== undefined) entry.errorCode = errorCode;

  const inFlight = safeCount(raw.inFlight);
  if (inFlight !== undefined) entry.inFlight = inFlight;

  const pendingCount = safeCount(raw.pendingCount);
  if (pendingCount !== undefined) entry.pendingCount = pendingCount;

  const windowMs = safeMs(raw.windowMs);
  if (windowMs !== undefined) entry.windowMs = windowMs;

  const meanMs = safeMs(raw.meanMs);
  if (meanMs !== undefined) entry.meanMs = meanMs;

  const p99Ms = safeMs(raw.p99Ms);
  if (p99Ms !== undefined) entry.p99Ms = p99Ms;

  const wait = sanitizeWait(raw.wait);
  if (wait !== undefined) entry.wait = wait;

  const repeats = safeCount(raw.repeats);
  if (repeats !== undefined) entry.repeats = repeats;

  return entry;
}

// 会話の id・サブエージェントの id・バックエンドの名前は印の形のときだけ残す。本文・題・パスは載せない
function sanitizeHistoryOpen(raw, entry) {
  const pane = HISTORY_PANES.has(raw.pane) ? raw.pane : null;
  const ms = safeMs(raw.ms);
  if (!pane || ms === undefined) return null;
  const out = { ...entry, pane, ms };
  const sessionId = safeToken(raw.sessionId);
  if (sessionId) out.sessionId = sessionId;
  const agentId = safeToken(raw.agentId);
  if (agentId) out.agentId = agentId;
  const backend = safeToken(raw.backend, 40);
  if (backend) out.backend = backend;
  if (HISTORY_ENTRIES.has(raw.from)) out.from = raw.from;
  if (HISTORY_PHASES.has(raw.phase)) out.phase = raw.phase;
  for (const key of HISTORY_BOOL_KEYS) if (typeof raw[key] === 'boolean') out[key] = raw[key];
  for (const key of HISTORY_MS_KEYS) { const v = safeMs(raw[key]); if (v !== undefined) out[key] = v; }
  for (const key of HISTORY_COUNT_KEYS) { const v = safeCount(raw[key]); if (v !== undefined) out[key] = v; }
  return out;
}

/**
 * Creates a bounded append-only diagnostic logger (`slow-commands.log`) for slow WS commands,
 * server event-loop stalls, slow client RTTs, and submit wait / switch-away events.
 */
const LOOP_TICK_MS = 20;

// The timer's lateness is available even when the histogram misses a long stall.
export function startLoopDelayTimer(onTick) {
  let expected;
  let timer;
  function schedule() {
    expected = performance.now() + LOOP_TICK_MS;
    timer = setTimeout(tick, LOOP_TICK_MS);
    timer.unref();
  }
  function tick() {
    const at = performance.now();
    onTick(at, at - expected);
    schedule();
  }
  schedule();
  return {
    pendingLag: () => performance.now() - expected,
    stop: () => clearTimeout(timer),
  };
}

export function createSlowLog({
  dataDir,
  thresholds = readSlowThresholds(),
  maxBytes = DEFAULT_SLOW_LOG_MAX_BYTES,
  now = Date.now,
  log = line => console.log(line),
} = {}) {
  if (!dataDir) throw new Error('createSlowLog: dataDir is required');
  const logPath = path.join(dataDir, SLOW_LOG_FILENAME);
  const effectiveMaxBytes = Math.max(1024, Math.floor(maxBytes));

  let queue = Promise.resolve();
  let closed = false;
  let loopMonitor = null;
  let loopTimer = null;
  let loopSelfMax = 0;
  let loopWindowStart = 0;
  let loopInFlight = null;
  const background = new Map(); // 命令 → { since, repeats, maxMs }（BACKGROUND_COMMANDS のまとめ）

  const writeBlock = block => appendBounded(logPath, block, effectiveMaxBytes);

  function enqueueLines(entries, defaultSource) {
    if (closed || !Array.isArray(entries) || entries.length === 0) return 0;
    const lines = [];
    for (const raw of entries.slice(0, MAX_BATCH_ENTRIES)) {
      const entry = sanitizeSlowEntry(raw, { defaultSource, now });
      if (!entry) continue;
      lines.push(JSON.stringify(entry));
      if (entry.kind === 'submit-wait' && entry.outcome === 'error' && entry.wait?.hasNewSession) {
        log(`  [submit-wait] ${JSON.stringify({ at: entry.at, totalMs: entry.ms, newSessionMs: entry.wait.newSessionMs, errorCode: entry.errorCode })}`);
      }
    }
    if (lines.length === 0) return 0;
    const block = `${lines.join('\n')}\n`;
    queue = queue.then(() => writeBlock(block)).catch(() => {});
    return lines.length;
  }

  // 自前の遅れの測定: 20ms ごとのタイマーの「予定の時刻と実際の時刻の差」。塞がれた分だけ必ず遅れて
  // 発火するので取りこぼさない（monitorEventLoopDelay だけだと、長い塞ぎが記録されない窓があった）
  function loopTick(t, lag) {
    if (lag > loopSelfMax) loopSelfMax = lag;
    if (t - loopWindowStart >= thresholds.loopWindowMs) {
      sampleLoop();
      loopWindowStart = t;
    }
  }

  function sampleLoop() {
    if (!loopMonitor) return;
    const pending = loopTimer.pendingLag();
    const selfMax = Math.max(loopSelfMax, pending);
    loopSelfMax = 0;
    const rawMax = loopMonitor.max;
    const rawMean = loopMonitor.mean;
    const rawP99 = loopMonitor.percentile(99);
    loopMonitor.reset();
    const histMs = Number.isFinite(rawMax) ? Math.round(rawMax / 1e6) : 0;
    const maxMs = Math.max(histMs, Math.round(selfMax));
    if (maxMs < thresholds.loopMs) return;
    const meanMs = Number.isFinite(rawMean) ? Math.round(rawMean / 1e6) : 0;
    const p99Ms = Number.isFinite(rawP99) ? Math.round(rawP99 / 1e6) : 0;
    const inFlight = typeof loopInFlight === 'function' ? loopInFlight() : undefined;
    enqueueLines([
      {
        kind: 'event-loop',
        source: 'server',
        ms: maxMs,
        windowMs: thresholds.loopWindowMs,
        meanMs,
        p99Ms,
        ...(inFlight !== undefined ? { inFlight } : {}),
      },
    ], 'server');
  }

  return {
    logPath,
    thresholds: Object.freeze({ ...thresholds }),

    clientConfig() {
      return {
        clientMs: thresholds.clientMs,
        submitMs: thresholds.submitMs,
      };
    },

    recordServerCommand({ command, ms, sessionId, outcome = 'ok', errorCode, inFlight } = {}) {
      if (command === 'invoke:app.reportSlow') return 0;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < thresholds.serverMs) return 0;
      let repeats;
      if (BACKGROUND_COMMANDS.has(command)) {
        // 初めの 1 回は書く。そのあとは 1 時間たつまで数えるだけにし、たったら回数と最も遅い ms を 1 行で書く
        const t = now();
        const seen = background.get(command);
        if (seen && t - seen.since < BACKGROUND_SUMMARY_MS) {
          seen.repeats += 1;
          seen.maxMs = Math.max(seen.maxMs, ms);
          return 0;
        }
        if (seen) { repeats = seen.repeats + 1; ms = Math.max(seen.maxMs, ms); }
        background.set(command, { since: t, repeats: 0, maxMs: 0 });
      }
      return enqueueLines([
        {
          kind: 'server-cmd',
          source: 'server',
          command,
          ms,
          sessionId,
          outcome,
          errorCode,
          inFlight,
          repeats,
        },
      ], 'server');
    },

    recordPanelReturn(id, step, received, started) {
      if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id)) return;
      const command = 'panel.' + id + '.' + step;
      const row = (suffix, from, to) => ({
        kind:'server-cmd', command:command + suffix,
        at:new Date(performance.timeOrigin + from).toISOString(), ms:Math.round(to - from),
      });
      enqueueLines([row('.wait', received, started), row('.run', started, performance.now())], 'server');
    },

    recordClientBatch(entries) {
      return { recorded: enqueueLines(entries, 'client') };
    },

    startLoopMonitor({ getInFlight } = {}) {
      if (closed || loopMonitor) return;
      loopInFlight = typeof getInFlight === 'function' ? getInFlight : null;
      loopMonitor = monitorEventLoopDelay({ resolution: 20 });
      loopMonitor.enable();
      loopWindowStart = performance.now();
      loopTimer = startLoopDelayTimer(loopTick);
    },

    flush() {
      return queue;
    },

    async close() {
      if (loopTimer) {
        sampleLoop();
        loopTimer.stop();
        loopTimer = null;
      }
      if (loopMonitor) {
        try { loopMonitor.disable(); } catch {}
        loopMonitor = null;
      }
      closed = true;
      await queue;
    },
  };
}
