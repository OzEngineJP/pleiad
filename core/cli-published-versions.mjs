import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AGENTS } from './backends/agents.mjs';
import { stableCliVersion } from './cli-installation.mjs';
import { downloadTarball } from './claude-sdk-install.mjs';
import { writeAtomic } from './atomic-file.mjs';
import { dataDir } from './paths.cjs';
import { assertNotGuarded } from './test-guard.mjs';

export const PUBLISHED_CLI_REFRESH_MS = 24 * 60 * 60 * 1000;
export const PUBLISHED_CLI_DIST_TAGS_MAX_BYTES = 64 * 1024;
export const PUBLISHED_CLI_FETCH_IDLE_MS = 5_000;
export const CLI_PUBLISHED_CACHE_FILE = 'cli-published-versions.json';

const CACHE_VERSION = 1;
const NPM_REGISTRY = 'https://registry.npmjs.org';
const jobs = new Map();
const cacheWrites = new Map();

export function publishedCliPackage(id) {
  const cli = AGENTS[id]?.cli;
  return cli?.pickNewest && typeof cli.npmPackage === 'string' && cli.npmPackage ? cli.npmPackage : null;
}

function knownPackages() {
  return new Set(Object.values(AGENTS).map((agent) => agent.cli?.pickNewest ? agent.cli.npmPackage : null).filter(Boolean));
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version !== CACHE_VERSION || !parsed.packages || typeof parsed.packages !== 'object' || Array.isArray(parsed.packages)) return {};
    const known = knownPackages();
    const out = {};
    for (const [name, row] of Object.entries(parsed.packages)) {
      if (!known.has(name) || !row || typeof row !== 'object') continue;
      const checkedAt = Number(row.checkedAt);
      if (!Number.isFinite(checkedAt)) continue;
      out[name] = { version: stableCliVersion(row.version), checkedAt };
    }
    return out;
  } catch { return {}; }
}

export function readPublishedCliVersion(id, { env = process.env, cacheDir = dataDir({ env }) } = {}) {
  const packageName = publishedCliPackage(id);
  if (!packageName) return null;
  return readCache(path.join(cacheDir, CLI_PUBLISHED_CACHE_FILE))[packageName]?.version ?? null;
}

export async function fetchPublishedCliVersion(packageName, { registry = NPM_REGISTRY, env = process.env, download = downloadTarball } = {}) {
  const url = new URL(`/-/package/${packageName}/dist-tags`, registry).href;
  const body = await download(url, {
    env,
    maxBytes: PUBLISHED_CLI_DIST_TAGS_MAX_BYTES,
    idleTimeoutMs: PUBLISHED_CLI_FETCH_IDLE_MS,
    userAgent: null,
    accept: 'application/json',
    resource: 'the dist-tags',
  });
  const tags = JSON.parse(body.toString('utf8'));
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) throw new Error('dist-tags is not an object');
  const chosen = Object.prototype.hasOwnProperty.call(tags, 'stable') ? tags.stable : tags.latest;
  return stableCliVersion(chosen);
}

async function writeCacheEntry(file, packageName, version, { env, now }) {
  assertNotGuarded(file, 'write the published CLI version cache in', env);
  const packages = readCache(file);
  packages[packageName] = { version, checkedAt: now() };
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await writeAtomic(file, JSON.stringify({ version: CACHE_VERSION, packages }, null, 2));
}

function enqueueCacheWrite(file, write) {
  const previous = cacheWrites.get(file) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(write);
  cacheWrites.set(file, current);
  current.finally(() => { if (cacheWrites.get(file) === current) cacheWrites.delete(file); }).catch(() => {});
  return current;
}

export function ensurePublishedCliVersion(id, {
  env = process.env,
  cacheDir = dataDir({ env }),
  registry = NPM_REGISTRY,
  download = downloadTarball,
  now = () => Date.now(),
  refreshMs = PUBLISHED_CLI_REFRESH_MS,
} = {}) {
  const packageName = publishedCliPackage(id);
  if (!packageName) return null;
  const file = path.join(cacheDir, CLI_PUBLISHED_CACHE_FILE);
  const held = readCache(file)[packageName];
  if (held && now() - held.checkedAt < refreshMs) return null;
  const key = `${file}\n${packageName}`;
  if (jobs.has(key)) return jobs.get(key);
  const job = (async () => {
    const before = readCache(file)[packageName];
    let version = before?.version ?? null;
    let fetched = false;
    try {
      version = await fetchPublishedCliVersion(packageName, { registry, env, download });
      fetched = true;
    } catch {}
    try { await enqueueCacheWrite(file, () => writeCacheEntry(file, packageName, version, { env, now })); } catch {}
    return { packageName, version, fetched };
  })().finally(() => { if (jobs.get(key) === job) jobs.delete(key); });
  jobs.set(key, job);
  return job;
}
