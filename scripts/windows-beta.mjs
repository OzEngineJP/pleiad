// A single-job, read-only merge_group run prepares unsigned installers. Only
// main can accept them. Load project code only after checking the whole group.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const workflow = '.github/workflows/windows-beta.yml';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trimEnd();
const hash = data => createHash('sha256').update(data).digest('hex');
const sha = /^[0-9a-f]{40}$/;
const validId = id => Number.isSafeInteger(id) && id > 0;
function check(ok) {
  if (!ok) throw new Error('Windows prebuild mismatch');
}

// Positive list: source bundled as data only. In particular, no changes to
// workflows, build hooks, package metadata, Vite config or its Node imports.
export function allowedChanges(raw) {
  const fields = raw.split('\0');
  if (fields.pop() !== '' || fields.length % 2) return false;
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:(000000|100644) (000000|100644) [a-f0-9]+ [a-f0-9]+ [AMD]$/.test(fields[i])) return false;
    const file = fields[i + 1];
    if (!/^[a-zA-Z0-9_./-]+$/.test(file) || /(^|\/)(\.|node_modules\/)/i.test(file)) return false;
    if (/\.config\.|\/package\.json$|\/tsconfig\.json$/i.test(file)) return false;
    // Vite loads published-web, and the version/notes tools load versions.
    if (/^(core\/published-web|web\/versions)\.mjs$/i.test(file)) return false;
    if (!/^(core\/.+\.mjs|web\/ui\/.+\.(tsx?|mjs|css)|web\/[\w-]+\.(mjs|css)|web\/locales\/[\w-]+\/[\w-]+\.json|releases\/unreleased\/[a-z0-9-]+\.json|tests\/.+\.(mjs|tsx?|json)|docs\/.+\.md)$/.test(file)) return false;
  }
  return true;
}

export async function eligible({ BASE_SHA: base, GITHUB_SHA: head }, runGit = git) {
  if (!sha.test(base) || !sha.test(head) || runGit('rev-parse', 'HEAD') !== head) return false;
  runGit('merge-base', '--is-ancestor', base, head);
  if (!allowedChanges(runGit('diff', '--raw', '--no-renames', '-z', base, head))) return false;
  // base_sha からは先行する PR も見える。事前生成だけは最後の取り込み分で決める。
  const { isShippingPath } = await import('./release-notes-fragments.mjs');
  const files = runGit('diff', '--name-only', '--no-renames', '-z', head + '^1', head, '--');
  return files.split('\0').some(isShippingPath);
}

export function artifactName(env, read = fs.readFileSync) {
  const { GITHUB_SHA: head, BASE_SHA: base, RELEASE_TAG: tag, RELEASE_SINCE: since } = env;
  check(/^v\d+\.\d+\.\d+-beta\.\d+$/.test(tag) && /^v\d+\.\d+\.\d+(-beta\.\d+)?$/.test(since));
  const version = tag.slice(1);
  const files = ['package.json', 'package-lock.json', 'web/release-info.json', 'web/release-info-full.json', `releases/${version}.json`];
  const inputs = files.map(file => {
    const bytes = read(file);
    check(JSON.parse(bytes).version === version);
    return hash(bytes);
  });
  return 'windows-' + hash(JSON.stringify([head, base, tag, since, ...inputs]));
}

export async function locate(get, { repo, repoId, head, name }) {
  const definition = await get('workflows/windows-beta.yml');
  check(definition.path === workflow && definition.state === 'active' && validId(definition.id));
  const list = await get(`workflows/${definition.id}/runs?event=merge_group&head_sha=${head}&per_page=2`);
  if (list.total_count === 0 && list.workflow_runs.length === 0) return 'no candidate';
  check(list.total_count === 1 && list.workflow_runs.length === 1);
  const [run] = list.workflow_runs;
  check(validId(run.id) && run.workflow_id === definition.id && run.path === workflow &&
    run.event === 'merge_group' && run.run_attempt === 1 &&
    run.head_sha === head && run.head_branch.startsWith('gh-readonly-queue/main/') &&
    run.repository.full_name === repo && run.head_repository.full_name === repo &&
    validId(repoId) && run.repository.id === repoId && run.head_repository.id === repoId);
  if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status)) return 'not ready';
  check(run.status === 'completed' && run.conclusion === 'success');
  const jobs = await get('runs/' + run.id + '/attempts/1/jobs');
  const [job] = jobs.jobs;
  check(jobs.total_count === 1 && jobs.jobs.length === 1 && job.name === 'package' &&
    job.run_id === run.id && job.run_attempt === 1 && job.head_sha === head && job.conclusion === 'success');
  const result = await get(`runs/${run.id}/artifacts`);
  if (result.total_count === 0 && result.artifacts.length === 0) return 'no candidate';
  check(result.total_count === 1 && result.artifacts.length === 1);
  const [a] = result.artifacts;
  const source = a.workflow_run;
  check(validId(a.id) && a.name === name && a.expired === false && /^sha256:[a-f0-9]{64}$/.test(a.digest) &&
    source.id === run.id && source.head_sha === head && source.head_branch === run.head_branch &&
    source.repository_id === run.repository.id && source.head_repository_id === run.repository.id &&
    validId(a.size_in_bytes) && a.size_in_bytes <= 1024 ** 3);
  return a;
}

export async function download(response, artifact, target) {
  let size = 0;
  const digest = createHash('sha256');
  await pipeline(response.body, async function* (body) {
    for await (const chunk of body) {
      size += chunk.length;
      check(size <= artifact.size_in_bytes);
      digest.update(chunk);
      yield chunk;
    }
  }, fs.createWriteStream(target, { flags: 'wx' }));
  check(size === artifact.size_in_bytes && 'sha256:' + digest.digest('hex') === artifact.digest);
}

export function checkFiles(files, version) {
  const installers = ['', '-x64', '-arm64'].map(suffix => `Pleiad-${version}-win${suffix}.exe`);
  const expected = ['latest.yml', ...installers.flatMap(file => [file, file + '.blockmap'])];
  if (files.includes('builder-effective-config.yaml')) expected.push('builder-effective-config.yaml');
  check(files.length === expected.length && expected.every(file => files.includes(file)));
}

export function autoBeta(env) {
  return env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main' && env.RELEASE_MODE === 'auto' &&
    env.GITHUB_REPOSITORY === 'OzEngineJP/pleiad' && env.SOURCE_SHA === env.GITHUB_SHA && sha.test(env.SOURCE_SHA) &&
    !!env.BETA_STAGE && path.dirname(env.BETA_STAGE) === env.RUNNER_TEMP;
}

async function fetchBuild(env) {
  if (!await eligible(env)) return 'not eligible';
  check(env.ARCHIVE_TOKEN);
  const name = artifactName(env);
  const repo = env.GITHUB_REPOSITORY;
  const signal = AbortSignal.timeout(75_000);
  const request = async route => {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/${route}`, {
      headers: { Authorization: `Bearer ${env.ARCHIVE_TOKEN}` }, signal,
    });
    check(res.ok);
    return res;
  };
  const get = async route => (await request(route)).json();
  const a = await locate(get, { repo, repoId: Number(env.GITHUB_REPOSITORY_ID), head: env.SOURCE_SHA, name });
  if (typeof a === 'string') return a;
  const temp = env.BETA_STAGE;
  const zip = path.join(temp, 'payload.zip');
  await download(await request(`artifacts/${a.id}/zip`), a, zip);
  const current = await get(`runs/${a.workflow_run.id}`);
  check(current.id === a.workflow_run.id && current.run_attempt === 1 && current.conclusion === 'success' &&
    current.status === 'completed' && current.head_sha === env.SOURCE_SHA);
  // No archive parser or executable sees the payload before the digest and
  // independent run checks. Only fixed root-level files may be extracted.
  const version = env.RELEASE_TAG.slice(1);
  const run = (bin, ...args) => execFileSync(bin, args, { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 30_000 });
  const tar = path.join(env.SystemRoot, 'System32', 'tar.exe');
  checkFiles(run(tar, '-tf', zip).trimEnd().split(/\r?\n/), version);
  const dist = path.join(temp, 'dist');
  fs.mkdirSync(dist);
  run(tar, '-xf', zip, '-C', dist);
  // Restore the unpacked applications from the actual installers for the
  // unchanged signature, architecture, speech and packaged UI checks.
  const seven = path.join(env.ProgramFiles, '7-Zip', '7z.exe');
  for (const cpu of ['x64', 'arm64']) {
    const dir = path.join(temp, cpu);
    run(seven, 'e', path.join(dist, `Pleiad-${version}-win-${cpu}.exe`), '-r', 'app-*.7z', '-o' + dir);
    const entries = fs.readdirSync(dir);
    check(entries.length === 1 && /^app-[\w-]+\.7z$/.test(entries[0]));
    const app = path.join(dist, cpu === 'x64' ? 'win-unpacked' : 'win-arm64-unpacked');
    run(seven, 'x', path.join(dir, entries[0]), '-o' + app);
    const packaged = path.join(app, 'resources', 'app');
    check(JSON.parse(fs.readFileSync(path.join(packaged, 'package.json'))).version === version);
    for (const file of ['web/release-info.json', 'web/release-info-full.json']) {
      check(fs.readFileSync(path.join(packaged, file)).equals(fs.readFileSync(file)));
    }
  }
  const { verifyWindowsArchitectures } = await import('./verify-windows-architectures.mjs');
  await verifyWindowsArchitectures(dist);
  fs.renameSync(dist, path.join(temp, name));
  return 'verified';
}

// Only fixed local states cross the process boundary. Never forward API data,
// archive names, exceptions or child process output to the release log.
export function fallbackReason(stage) {
  for (const reason of ['not eligible', 'no candidate', 'mismatch']) {
    if (fs.existsSync(path.join(stage, reason))) return reason;
  }
  return fs.existsSync(path.join(stage, 'verified')) ? null : 'not ready';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  switch (process.argv[2]) {
    case 'eligible':
      if (await eligible(env)) fs.appendFileSync(env.GITHUB_OUTPUT, 'ok=true\n');
      break;
    case 'name':
      fs.appendFileSync(env.GITHUB_OUTPUT, `name=${artifactName(env)}\n`);
      break;
    case 'fetch': {
      // Independent of the release path. Never wait for an incomplete build.
      if (!autoBeta(env)) break;
      const reason = await fetchBuild(env).catch(error =>
        ['TimeoutError', 'AbortError'].includes(error?.name) || error?.code === 'ETIMEDOUT' ? 'not ready' : 'mismatch');
      fs.writeFileSync(path.join(env.BETA_STAGE, reason), '');
      break;
    }
    case 'accept':
      try {
        check(autoBeta(env) && env.PLY_WINDOWS_SIGNING === 'none');
        const reason = fallbackReason(env.BETA_STAGE);
        if (reason) {
          console.log(reason);
          break;
        }
        const dir = path.join(env.BETA_STAGE, artifactName(env));
        check(await eligible(env));
        const { parse } = await import('yaml');
        const feed = parse(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
        check(feed.version === env.RELEASE_TAG.slice(1) && feed.files.length === 3);
        const installers = new Set(fs.readdirSync(dir).filter(f => f.endsWith('.exe')));
        check(installers.size === 3);
        for (const file of feed.files) {
          check(installers.delete(file.url));
          const bytes = fs.readFileSync(path.join(dir, file.url));
          check(bytes.length === file.size && createHash('sha512').update(bytes).digest('base64') === file.sha512);
        }
        fs.renameSync(dir, 'dist-desktop');
        console.log('Verified unsigned Windows beta');
      } catch { console.log('mismatch'); }
      break;
    default: throw new Error('Unknown Windows beta command');
  }
}
