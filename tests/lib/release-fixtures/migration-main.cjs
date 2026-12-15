// 焼き込み済みの main と migtest-mode を起動する。Electron と通常起動用の依存は子プロセス内で置き換える。
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const [dir, source] = process.argv.slice(2);
const main = path.join(dir, 'desktop', 'main.cjs');
const bridge = require(path.join(dir, 'desktop', 'mac-bridge.cjs'));
const appName = process.argv[4];
assert.equal(bridge.INSTALL_PATH, '/Applications/' + appName);
assert.equal(bridge.homeInstallPath(dir), path.join(dir, 'Applications', appName));
assert.equal(bridge.LEGACY_APP_NAME, appName);
const report = path.join(dir, source + '.json');
const read = () => JSON.parse(fs.readFileSync(report, 'utf8'));
const app = new EventEmitter();
const native = new EventEmitter();
const updater = new EventEmitter();
app.exit = code => { assert.equal(code, 1); };
app.getPath = () => dir;
app.setAppUserModelId = () => {};
app.requestSingleInstanceLock = () => assert.fail('unexpected single instance lock');
updater.checkForUpdates = async () => updater.emit('update-available', { version: '2.0.0' });
updater.downloadUpdate = async () => updater.emit('update-downloaded', { version: '2.0.0' });
updater.quitAndInstall = () => {
  native.emit('checking-for-update');
  const progress = read();
  assert.equal(progress.phase, 'progress');
  assert.deepEqual(progress.events.map(event => event.name), [
    'updater:update-available', 'updater:update-downloaded', 'updater:quit-and-install', 'native:checking-for-update',
  ]);
  const emitter = source === 'native' ? native : updater;
  emitter.emit('error', Object.assign(new Error('rejected'), { code: 2, domain: 'fixture' }));
  app.emit('before-quit');
  const final = read();
  assert.equal(final.phase, 'error');
  assert.equal(final.error, 'rejected');
  assert.equal(final.code, 2);
  assert.equal(final.domain, 'fixture');
  assert.equal(final.events.at(-2).name, source + ':error');
  assert.equal(final.last, 'app:before-quit');
  console.log('reported');
};

const load = Module._load;
Module._load = function (id, parent, ...rest) {
  if (id === 'electron') return { app, autoUpdater: native, ipcMain: { handle() {}, on() {} } };
  if (id === 'electron-updater') return { autoUpdater: updater };
  if (parent?.filename === main && id.startsWith('.') && id !== './migtest-mode.cjs' && id !== '../core/paths.cjs') {
    if (id === './call-toast.cjs') return { createCallToasts: () => ({ update() {}, handle: () => false }) };
    if (id === './legacy-secrets.cjs') return {
      isLegacySecretsMode: () => source === 'legacy',
      runLegacySecrets: ({ guard }) => guard(),
      checkLegacyCaller: ({ supportDir }) => console.log(supportDir),
    };
    return new Proxy({}, { get: () => () => undefined });
  }
  return load.call(this, id, parent, ...rest);
};
if (source !== 'legacy') process.argv.push('--migtest-squirrel=' + report);
require(main);
