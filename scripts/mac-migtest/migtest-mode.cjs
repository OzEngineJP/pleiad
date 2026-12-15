// mac-migtest の署名つきビルドだけに入る自動化の入口。scripts/mac-migtest/lib.mjs が desktop/ へ写す。
// 製品の main の代わりに、引数で指定した 1 つの動作（safeStorage・Squirrel・橋）だけを行って終わる。窓は作らない。
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createMacBridge, appPathOf } = require('./mac-bridge.cjs');

const WRITE_SECRET_PREFIX = '--migtest-write-secret=';
const SQUIRREL_PREFIX = '--migtest-squirrel=';
const BRIDGE_PREFIX = '--migtest-bridge=';
const RECOVER_PREFIX = '--migtest-recover=';
const SECRET_TEXT = 'mac-migtest secret roundtrip';
const MODE_TIMEOUT_MS = 4 * 60 * 1000;
const BRIDGE_FEED_URL = 'https://migtest.invalid/pleiad-mac.yml';
const LOCAL_FEED_ORIGIN = 'http://127.0.0.1:17641/';

function modeArg(argv, prefix) {
  const hit = Array.isArray(argv) ? argv.find(arg => typeof arg === 'string' && arg.startsWith(prefix)) : null;
  return hit ? hit.slice(prefix.length) : null;
}

function isMigtestMode(argv) {
  return Boolean(modeArg(argv, WRITE_SECRET_PREFIX) || modeArg(argv, SQUIRREL_PREFIX) || modeArg(argv, BRIDGE_PREFIX) || modeArg(argv, RECOVER_PREFIX));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function finish(file, report, code) {
  try { writeJson(file, { at: new Date().toISOString(), ...report }); } catch (error) { console.error(error); }
  app.exit(code);
}

function failBeforeReady(file, report, code) {
  try { writeJson(file, { at: new Date().toISOString(), ...report }); } catch (error) { console.error(error); }
  process.exitCode = code;
}

async function writeSecret(file) {
  await app.whenReady();
  if (!safeStorage.isEncryptionAvailable()) return finish(file, { ok: false, error: 'unavailable' }, 1);
  const ciphertext = safeStorage.encryptString(SECRET_TEXT).toString('base64');
  const roundtrip = safeStorage.decryptString(Buffer.from(ciphertext, 'base64')) === SECRET_TEXT;
  finish(file, { ok: roundtrip, ciphertext }, roundtrip ? 0 : 1);
}

const EVENT_DETAIL_CHARS = 300;

function errorFields(error) {
  const message = error?.message ? String(error.message) : String(error ?? '');
  return {
    error: message,
    code: error?.code ?? null,
    domain: typeof error?.domain === 'string' ? error.domain : null,
  };
}

// 落ちたときに「どこまで進んだか」が分かるよう、起きた出来事を順に残す（電子 updater と Squirrel.Mac 本体の両方。アプリの終了も）。
// 出来事のたびに結果ファイルへ書くので、途中で殺されても最後の出来事が残る。
// done で終わりの報告を書いた後に同じ tick の残り（native:error 等）が来ても、phase: 'progress' へ戻さず出来事と欠けた情報だけを足す
function squirrelEvents(file) {
  const events = [];
  let finalReport = null;
  const flush = () => {
    const last = events.at(-1)?.name ?? null;
    const payload = finalReport
      ? { at: new Date().toISOString(), ...finalReport, last, events }
      : { phase: 'progress', last, events };
    try { writeJson(file, payload); } catch (error) { console.error(error); }
  };
  const note = (name, detail) => {
    events.push({ at: new Date().toISOString(), name, ...(detail ? { detail: String(detail).slice(0, EVENT_DETAIL_CHARS) } : {}) });
    flush();
  };
  const done = (report, code) => {
    if (finalReport) {
      if (!finalReport.error && report.error) finalReport.error = report.error;
      if (finalReport.code == null && report.code != null) finalReport.code = report.code;
      if (!finalReport.domain && report.domain) finalReport.domain = report.domain;
      flush();
      return;
    }
    finalReport = { ...report };
    flush();
    app.exit(code);
  };
  return { events, note, done };
}

async function squirrel(file) {
  const { note, done } = squirrelEvents(file);
  const native = require('electron').autoUpdater;
  const failWith = (name, phase, error) => {
    const fields = errorFields(error);
    note(name, fields.error);
    done({ ok: false, phase, ...fields }, 1);
  };
  autoUpdater.autoDownload = false;
  autoUpdater.allowPrerelease = false;
  for (const name of ['checking-for-update', 'update-available', 'update-not-available', 'update-downloaded', 'before-quit-for-update']) native.on(name, () => note(`native:${name}`));
  native.on('error', error => failWith('native:error', 'error', error));
  app.on('before-quit', () => note('app:before-quit'));
  app.on('will-quit', () => note('app:will-quit'));
  autoUpdater.on('checking-for-update', () => note('updater:checking-for-update'));
  autoUpdater.on('error', error => failWith('updater:error', 'error', error));
  autoUpdater.on('update-not-available', () => { note('updater:update-not-available'); done({ ok: false, phase: 'not-available' }, 1); });
  autoUpdater.on('update-available', info => {
    note('updater:update-available', info.version);
    autoUpdater.downloadUpdate().catch(error => done({ ok: false, phase: 'download-error', ...errorFields(error) }, 1));
  });
  autoUpdater.on('update-downloaded', info => {
    note('updater:update-downloaded', info.version);
    setImmediate(() => { note('updater:quit-and-install'); autoUpdater.quitAndInstall(); });
  });
  try { await autoUpdater.checkForUpdates(); }
  catch (error) { done({ ok: false, phase: 'check-error', ...errorFields(error) }, 1); }
}

function localisingFetch(url, options) {
  const text = String(url);
  const local = text.startsWith('https://migtest.invalid/') ? new URL(text.slice('https://migtest.invalid/'.length), LOCAL_FEED_ORIGIN).href : text;
  return fetch(local, options);
}

/**
 * check の戻り値から次の段を決めて行う。戻り値は普通の申し出か、管理者が要るときの { blocked: true, ... }。
 * blocked のときは download を呼ばない。案内を出した（guided）ときだけ成功で、案内済みは成功にしない。
 */
async function bridgeStage(instance, prepared) {
  const offer = await instance.check(prepared, { allowPrerelease: false });
  if (offer?.blocked) {
    const guided = offer.guided === true;
    return { phase: 'admin-guidance', ok: offer.reason === 'admin' && guided, version: offer.version, guided };
  }
  if (!offer) return { phase: 'no-offer', ok: false };
  return { phase: 'download', ok: true, offer, staged: await instance.download(offer) };
}

async function bridge(file) {
  await app.whenReady();
  const pkg = require('../package.json');
  const supportDir = path.join(app.getPath('appData'), 'PleiadMigTest');
  const instance = createMacBridge({
    pkg, version: app.getVersion(), appPath: appPathOf(process.execPath), supportDir,
    feedFile: path.join(process.resourcesPath, 'app-update.yml'), fetchFn: localisingFetch,
    log: line => console.error(`[migtest bridge] ${line}`),
  });
  if (!instance.enabled) return finish(file, { ok: false, phase: 'disabled', appPath: appPathOf(process.execPath), selfBundleId: instance.selfBundleId }, 1);
  const response = await fetch(`${LOCAL_FEED_ORIGIN}pleiad-mac.yml`);
  if (!response.ok) return finish(file, { ok: false, phase: 'feed', error: `HTTP ${response.status}` }, 1);
  const prepared = { bridgeFeed: async () => ({ text: await response.text(), baseUrl: BRIDGE_FEED_URL }) };
  try {
    const stage = await bridgeStage(instance, prepared);
    if (stage.phase !== 'download') return finish(file, stage, stage.ok ? 0 : 1);
    const staged = stage.staged;
    writeJson(file, { phase: 'downloaded', version: staged.version });
    const child = await instance.launchSwap();
    writeJson(file, { phase: 'launched', version: staged.version, pid: child?.pid ?? null });
    app.quit();
  } catch (error) {
    finish(file, { ok: false, phase: 'error', step: error?.step ?? error?.bridgeStep ?? null, error: error?.message ?? String(error) }, 1);
  }
}

// 入れ替えの途中で SIGKILL された後の次の起動が、旧い版を入れ先へ戻すこと（recover は起動時に main が呼ぶ入口）
async function recover(file) {
  await app.whenReady();
  const instance = createMacBridge({
    pkg: require('../package.json'), version: app.getVersion(), appPath: appPathOf(process.execPath),
    supportDir: path.join(app.getPath('appData'), 'PleiadMigTest'), feedFile: path.join(process.resourcesPath, 'app-update.yml'),
    log: line => console.error(`[migtest bridge] ${line}`),
  });
  const outcome = await instance.recover();
  finish(file, { ok: outcome === 'recovered', outcome }, outcome === 'recovered' ? 0 : 1);
}

function runMigtestMode(argv) {
  app.disableHardwareAcceleration?.();
  const secretFile = modeArg(argv, WRITE_SECRET_PREFIX);
  const squirrelFile = modeArg(argv, SQUIRREL_PREFIX);
  const bridgeFile = modeArg(argv, BRIDGE_PREFIX);
  const recoverFile = modeArg(argv, RECOVER_PREFIX);
  const file = secretFile || squirrelFile || bridgeFile || recoverFile;
  if (!file) return;
  const timer = setTimeout(() => {
    const report = { ok: false, phase: 'timeout' };
    try { writeJson(file, { at: new Date().toISOString(), ...report }); } catch {}
    app.exit(2);
  }, MODE_TIMEOUT_MS);
  timer.unref?.();
  const run = secretFile ? writeSecret(file) : squirrelFile ? squirrel(file) : recoverFile ? recover(file) : bridge(bridgeFile);
  Promise.resolve(run).catch(error => {
    try { writeJson(file, { ok: false, phase: 'exception', error: error?.message ?? String(error) }); } catch {}
    app.exit(1);
  });
}

module.exports = { isMigtestMode, runMigtestMode, bridgeStage };
