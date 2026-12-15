import '../tests/lib/test-env.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startServer, ROOT } from '../tests/lib/server.mjs';
import { open } from '../tests/lib/ws-client.mjs';

export async function packagedRoots(directory) {
  const result = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === (process.arch === 'x64' ? 'win-unpacked' : `win-${process.arch}-unpacked`) && process.platform === 'win32') result.push(path.join(directory, entry.name, 'resources/app'));
    if (process.platform === 'darwin' && entry.name === (process.arch === 'x64' ? 'mac' : `mac-${process.arch}`)) {
      for (const bundle of await fs.readdir(path.join(directory, entry.name))) if (bundle.endsWith('.app')) result.push(path.join(directory, entry.name, bundle, 'Contents/Resources/app'));
    }
  }
  if (!result.length) throw new Error(`No packaged application for ${process.platform}/${process.arch} in ${directory}`);
  return result;
}

/**
 * 1 つの窓を起こして待つ上限。
 * macOS の x64 は Apple Silicon の runner で Rosetta 2 の下で動かす。最初の 1 回だけ Electron の x64 のコードを変換するので、起動に約 75 秒かかる
 * （2 回目からは約 6 秒。2026-12-14 の測定）。窓の中の待ちには外側と同じ起点の期限を渡し、変換に掛かった時間もその中に入れる
 */
export function windowTimeoutMs({ platform = process.platform, arch = process.arch } = {}) {
  return platform === 'darwin' && arch === 'x64' ? 240000 : 60000;
}

/** 内側が時間切れの JSON と画面を出してから外側が止められるよう残す余白。上限は windowTimeoutMs だけが持つ */
export const UI_STARTUP_REPORT_GRACE_MS = 10000;

/** 外側の窓の上限と同じ起点で、内側の起動判定が終える期限。x64 の Rosetta だけに渡し、ほかの環境の 45 秒は変えない */
export function uiStartupDeadlineEnv({ platform = process.platform, arch = process.arch, now = Date.now() } = {}) {
  if (platform !== 'darwin' || arch !== 'x64') return {};
  return { PLEIAD_SMOKE_UI_DEADLINE_MS: String(now + windowTimeoutMs({ platform, arch }) - UI_STARTUP_REPORT_GRACE_MS) };
}


function compactSample(sample) {
  if (!sample) return null;
  const out = {};
  for (const key of ['elapsedMs', 'waitMs', 'remainingMs', 'readyState', 'rows', 'visibleRows', 'resources', 'documentHeight']) if (typeof sample[key] === 'number') out[key] = sample[key];
  for (const key of ['fixtureMatch', 'promptVisible', 'promptUsable', 'promptEditable', 'promptDisabled', 'promptReadOnly', 'composerVisible', 'composerAriaBusy', 'composerBusyVisible', 'onboardingOpen', 'completePresent', 'completeEnabled']) if (typeof sample[key] === 'boolean') out[key] = sample[key];
  if (sample.missing && typeof sample.missing === 'object') {
    out.missing = {};
    for (const [key, value] of Object.entries(sample.missing)) if (typeof value === 'boolean') out.missing[key] = value;
  }
  return out;
}

function renderMeasurement(output) {
  let parsed = null;
  for (const line of output.split(/\r?\n/).reverse()) {
    const text = line.trim();
    if (!text.startsWith('{') || !text.includes('"ok"')) continue;
    try { parsed = JSON.parse(text); break; } catch {}
  }
  if (!parsed) return { outputLength: output.length };
  const measurement = { ok: parsed.ok === true, errorCount: Array.isArray(parsed.errors) ? parsed.errors.length : 0 };
  const render = parsed.render;
  if (!render || typeof render !== 'object') return measurement;
  measurement.render = {};
  for (const key of ['sharedDeadline', 'timedOut', 'userClickAttempted', 'userClickEnabled', 'userClicked', 'userClickError']) if (typeof render[key] === 'boolean') measurement.render[key] = render[key];
  for (const key of ['waitLimitMs', 'finalWaitMs', 'finalRemainingMs', 'userClickWaitMs']) if (typeof render[key] === 'number') measurement.render[key] = render[key];
  measurement.render.marksMs = {};
  for (const mark of Array.isArray(render.marks) ? render.marks : []) if (typeof mark?.name === 'string' && typeof mark.elapsedMs === 'number') measurement.render.marksMs[mark.name] = mark.elapsedMs;
  measurement.render.samples = (Array.isArray(render.samples) ? render.samples : []).map(compactSample);
  measurement.render.final = compactSample(render.final);
  measurement.render.last = compactSample(render.last);
  return measurement;
}

async function serverFacts(host, fixtureId = '') {
  const client = await open(host);
  try {
    const [sessions, onboarding, auth] = await Promise.all([
      client.cmd('listSessions').catch(() => null),
      client.cmd('onboardingStatus').catch(() => null),
      client.cmd('authStatus', { backend: 'fake' }).catch(() => null),
    ]);
    return {
      sessionCount: Array.isArray(sessions) ? sessions.length : null,
      fixturePresent: Boolean(fixtureId && Array.isArray(sessions) && sessions.some(row => row?.id === fixtureId)),
      onboardingSeen: typeof onboarding?.seen === 'boolean' ? onboarding.seen : null,
      setupComplete: typeof onboarding?.setupComplete === 'boolean' ? onboarding.setupComplete : null,
      agentCount: Array.isArray(onboarding?.agents) ? onboarding.agents.length : null,
      fakeLoggedIn: typeof auth?.loggedIn === 'boolean' ? auth.loggedIn : null,
      fakeInstalled: typeof auth?.installed === 'boolean' ? auth.installed : null,
    };
  } finally { client.close(); }
}

async function checkedWindow(host, sessionId, scratch, label) {
  let failure = null;
  try { await checkWindow(host, sessionId, scratch, label); }
  catch (error) { failure = error.message; }
  const server = await serverFacts(host, sessionId).catch(() => null);
  if (server) console.log(`${label}: server facts ${JSON.stringify(server)}`);
  return failure;
}

async function checkWindow(host, sessionId, scratch, label) {
  const executable = createRequire(import.meta.url)('electron');
  const env = { ...process.env, PLEIAD_SMOKE_URL: `http://127.0.0.1:${host.port}/?token=${host.token}`, PLEIAD_SMOKE_PROFILE: path.join(scratch, label), PLEIAD_SMOKE_SESSION: sessionId || '', PLEIAD_SMOKE_SHOT: path.join(scratch, `${label}.png`) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PLEIAD_SMOKE_UI_DEADLINE_MS;
  await fs.mkdir(env.PLEIAD_SMOKE_PROFILE, { recursive: true });
  await new Promise((resolve, reject) => {
    Object.assign(env, uiStartupDeadlineEnv());
    const child = spawn(executable, [path.join(ROOT, 'tests/desktop/ui-startup-smoke.cjs')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-128000); });
    const timer = setTimeout(() => { child.kill(); }, windowTimeoutMs());
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', code => {
      clearTimeout(timer);
      const measurement = renderMeasurement(output);
      if (code !== 0 || measurement.ok !== true) reject(new Error(`${label}: UI startup failed ${JSON.stringify(measurement)}`));
      else { console.log(`${label}: render measurement ${JSON.stringify(measurement)}`); resolve(); }
    });
  });
}

export async function smoke(root) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-ui-smoke-'));
  let host, client, passed = false;
  try {
    const options = { lazy: true, entry: path.join(root, 'core/server.mjs'), dataDir: path.join(scratch, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja', PLEIAD_CHROME_USER_DATA: path.join(scratch, 'no-chrome') } };
    host = await startServer(options);
    await host.ready();
    client = await open(host);
    await client.cmd('authLogin', { backend: 'fake' });
    client.close(); client = null;
    const failures = [];
    const freshFailure = await checkedWindow(host, '', scratch, 'fresh');
    if (freshFailure) failures.push(freshFailure);
    client = await open(host);
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: scratch });
    await client.cmd('setTitle', { sessionId, title: 'Release startup fixture' });
    client.close(); client = null;
    await host.stop(); host = null;
    host = await startServer(options);
    await host.ready();
    client = await open(host);
    await client.cmd('authLogin', { backend: 'fake' });
    client.close(); client = null;
    const existingFailure = await checkedWindow(host, sessionId, scratch, 'existing');
    if (existingFailure) failures.push(existingFailure);
    if (failures.length) throw new Error(failures.join(' | '));
    passed = true;
  } finally {
    client?.close();
    await host?.stop();
    if (passed) await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    else console.error(`Smoke diagnostics retained in ${scratch}`);
  }
}

/** この runner の CPU のインストーラー（Pleiad-<版>-win-<cpu>.exe。無ければ両 CPU 入りの Pleiad-<版>-win.exe） */
export async function windowsInstaller(directory, arch = process.arch) {
  const names = (await fs.readdir(directory)).filter(name => /^Pleiad-.+\.exe$/.test(name));
  const pick = names.find(name => name.endsWith(`-win-${arch}.exe`)) ?? names.find(name => name.endsWith('-win.exe'));
  if (!pick) throw new Error(`No Windows installer for ${arch} in ${directory}`);
  return path.join(directory, pick);
}

/**
 * 無停止の更新（desktop/server-boot.cjs が実行場所から起こすサーバー）が、インストールした版で使えることを確かめる。
 * win-unpacked は NSIS を通らないので、NSIS が黙って落とすファイル（新しい 7-Zip の ARM64 フィルターで固めた .dll など。scripts/pack-runtime.cjs）があっても見えない。
 * 本物のインストーラーを黙って入れ（今の利用者として・一時のフォルダーへ）、起動のときと同じ desktop/runtime.cjs の install で実行場所を組み、
 * その pleiad-node.exe が動くことまで見る。組めなければ（source-missing など）失敗する。
 * 本物の appId で入れる（同じ PC の Pleiad の登録を書き換え、古い版を片付ける）ので、CI（GITHUB_ACTIONS）か PLEIAD_SMOKE_INSTALL=1 のときだけ走る
 */
export async function installedRuntimeSmoke(directory, { env = process.env } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' && env.PLEIAD_SMOKE_INSTALL !== '1') {
    console.log('installed runtime: skipped (it installs Pleiad under the real app id; runs on CI, or set PLEIAD_SMOKE_INSTALL=1 on a disposable machine)');
    return null;
  }
  const installer = await windowsInstaller(directory);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-installed-'));
  let passed = false;
  try {
    const target = path.join(scratch, 'app');
    // NSIS の /D= は最後に、引用符なしで渡す（空白があると読めない）
    if (/\s/.test(target)) throw new Error(`installed runtime: the scratch path has a space: ${target}`);
    await new Promise((resolve, reject) => {
      const child = spawn(installer, ['/S', '/currentuser', `/D=${target}`], { windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill(); reject(new Error('installed runtime: the installer did not finish in 4 minutes')); }, 240000);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`installed runtime: ${path.basename(installer)} exited with ${code}`)); });
    });
    const resourcesDir = path.join(target, 'resources');
    await fs.access(path.join(resourcesDir, 'app', 'manifest.json'));
    const runtime = createRequire(import.meta.url)('../desktop/runtime.cjs');
    let installed;
    try { installed = await runtime.install({ root: path.join(scratch, 'runtime'), resourcesDir }); }
    catch (error) { throw new Error(`installed runtime: the runtime location could not be prepared from ${path.basename(installer)} (the zero-downtime update would fall back to the utility process): ${error.code ?? ''} ${error.message}`); }
    const version = execFileSync(installed.nodeExe, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
    console.log(`installed runtime: ${path.basename(installer)} → ${installed.key} prepared (${installed.stats.files} files, ${installed.stats.ms} ms, node ${version})`);
    passed = true;
    return installed;
  } finally {
    if (passed) await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    else console.error(`Installed runtime diagnostics retained in ${scratch}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory = 'dist-desktop'] = process.argv.slice(2);
  if (directory === '--source') {
    execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: ROOT, stdio: 'inherit' });
  }
  const roots = directory === '--source' ? [ROOT] : await packagedRoots(path.resolve(directory));
  for (const root of roots) await smoke(root);
  if (directory !== '--source' && process.platform === 'win32') await installedRuntimeSmoke(path.resolve(directory));
}
