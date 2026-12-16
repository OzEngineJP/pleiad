import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { HttpError } from 'builder-util-runtime';
import { createRequire } from 'node:module';
import { parse, stringify } from 'yaml';
import { createUpdateGate } from '../../core/update-gate.mjs';
import { createMessageQueue } from '../../core/message-queue.mjs';
import { ensureDataSchema, DATA_SCHEMA } from '../../core/data-schema.mjs';
import { prepareArtifacts } from '../../scripts/release-artifacts.mjs';
import { mergeMacReleases } from '../../scripts/release-mac-merge.mjs';
import { generateReleaseInfo, compareVersions } from '../../scripts/release-info.mjs';
const { Updates } = createRequire(import.meta.url)('../../desktop/updates.cjs');
const { releaseSigning, macArchTargets } = createRequire(import.meta.url)('../../scripts/release-signing.cjs');
const { AppUpdater } = createRequire(import.meta.url)('electron-updater/out/AppUpdater.js');
const { GitHubProvider } = createRequire(import.meta.url)('electron-updater/out/providers/GitHubProvider.js');
const { PrivateGitHubProvider } = createRequire(import.meta.url)('electron-updater/out/providers/PrivateGitHubProvider.js');
const { resolveGitHubToken, prepareUpdateCheck } = createRequire(import.meta.url)('../../desktop/update-auth.cjs');
const { createUpdateLog } = createRequire(import.meta.url)('../../desktop/update-log.cjs');
const { t: tr } = createRequire(import.meta.url)('../../desktop/i18n.cjs');
export const name = 'desktop-updates';
export const title = 'Desktop update state, persistence, release integrity and safe shutdown';
export default async function(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-update-test-'));
  const rejects = async (label, action) => { try { await action(); t.ok(label, false); } catch { t.ok(label, true); } };
  try {
    class FakeUpdater extends EventEmitter {
      checks = 0; downloads = 0; latest = '0.2.0';
      async checkForUpdates() { this.checks++; if (this.fail) throw this.failure ?? new Error('network'); this.emit('update-available', { version: this.latest, releaseNotes: '<script>untrusted()</script>' }); }
      async downloadUpdate() { this.downloads++; this.emit('download-progress', { percent: 51 }); this.emit('update-downloaded'); }
    }
    const updater = new FakeUpdater(); let installed = 0, blocked = false;
    const real = new AppUpdater(undefined, { version: '0.2.0-beta.1', userDataPath: dir, whenReady: async () => {} });
    real.logger = null;
    real.stagingUserIdPromise = { value: Promise.resolve('00000000-0000-4000-8000-000080000000') };
    real.channel = 'latest'; real.allowDowngrade = false; real.allowPrerelease = false;
    t.ok('Real updater does not downgrade beta to older stable', !await real.isUpdateAvailable({ version: '0.1.0' }));
    t.ok('Real updater accepts newer stable', await real.isUpdateAvailable({ version: '0.2.0' }));
    t.ok('Real staged rollout excludes zero and includes 100%', !await real.isUpdateAvailable({ version: '0.3.0', stagingPercentage: 0 }) && await real.isUpdateAvailable({ version: '0.3.0', stagingPercentage: 100 }));
    t.ok('Real staged rollout keeps a stable cohort', !await real.isUpdateAvailable({ version: '0.3.0', stagingPercentage: 10 }) && await real.isUpdateAvailable({ version: '0.3.0', stagingPercentage: 90 }));
    const executor = { request: async options => {
      if (options.path.endsWith('.atom')) return '<feed>' + ['0.3.0-beta.1','0.2.0'].map(v => `<entry><title>${v}</title><link href="https://github.com/example/releases/tag/v${v}"/><content>Notes</content></entry>`).join('') + '</feed>';
      if (options.path.endsWith('/latest')) return JSON.stringify({ tag_name: 'v0.2.0' });
      return stringify({ version: options.path.includes('v0.3.0-beta.1') ? '0.3.0-beta.1' : '0.2.0', files: [{url:'Pleiad.exe',sha512:'hash'}] });
    } };
    const provider = new GitHubProvider({owner:'example',repo:'releases'}, real, {platform:'win32',executor});
    t.ok('Real GitHub provider excludes beta for stable channel', (await provider.getLatestVersion()).version === '0.2.0');
    real.channel = 'beta'; real.allowPrerelease = true; real.allowDowngrade = false;
    t.ok('Real GitHub provider selects opted-in beta', (await provider.getLatestVersion()).version === '0.3.0-beta.1');
    let cliCalls = 0;
    const authOptions = { env: {}, platform: 'linux', run: async (_command, args, options) => {
      cliCalls++;
      t.ok('Credential lookup uses GitHub CLI without a shell or visible window', args.join(' ') === 'auth token --hostname github.com' && options.windowsHide && options.timeout === 10000);
      return { stdout: 'test-private-token\n' };
    } };
    t.ok('Existing environment credential has priority', await resolveGitHubToken({ ...authOptions, env: { GH_TOKEN: 'env-token' } }) === 'env-token' && cliCalls === 0);
    const configFile = path.join(dir, 'app-update.yml');
    const configText = stringify({ provider: 'github', owner: 'tekalu1', repo: 'ply', private: true, channel: 'latest' });
    await fs.writeFile(configFile, configText);
    let feed;
    const feedUpdater = { setFeedURL(value) { feed = value; } };
    await prepareUpdateCheck(feedUpdater, configFile, authOptions);
    t.ok('Private provider receives credentials only in memory', feed.private && feed.token === 'test-private-token' && await fs.readFile(configFile, 'utf8') === configText);
    t.ok('Check reports it is authenticated without exposing the token', JSON.stringify(await prepareUpdateCheck(feedUpdater, configFile, { ...authOptions, env: { GH_TOKEN: 'env-token' } })) === '{"authenticated":true}');
    await prepareUpdateCheck(feedUpdater, configFile, authOptions);
    t.ok('Retry reloads CLI authentication', cliCalls === 2);
    // 認証が無くても止めない（配布先は public）。CLI の生のエラーは握りつぶして外へ出さない
    const noAuthOptions = { env: {}, platform: 'linux', run: async () => { throw new Error('secret-output'); } };
    t.ok('Missing authentication resolves to no token instead of failing', await resolveGitHubToken(noAuthOptions) === null);
    t.ok('Blank environment credential is ignored', await resolveGitHubToken({ ...noAuthOptions, env: { GH_TOKEN: '  ', GITHUB_TOKEN: '' } }) === null);
    let anonymousFeed;
    const anonymousResult = await prepareUpdateCheck({ setFeedURL(value) { anonymousFeed = value; } }, configFile, noAuthOptions);
    t.ok('Update check proceeds without a token using the same newest-release provider', anonymousResult.authenticated === false && !anonymousFeed.token && anonymousFeed.provider === 'custom' && typeof anonymousFeed.updateProvider === 'function' && await fs.readFile(configFile, 'utf8') === configText);
    await fs.writeFile(configFile, stringify({ ...parse(configText), host: 'unexpected.example' }));
    await rejects('Credentials cannot go to an unexpected host', () => prepareUpdateCheck(feedUpdater, configFile, authOptions));
    t.ok('Unsupported host is rejected before credential lookup', cliCalls === 2);
    const privateRequests = [];
    const release = (version, prerelease) => ({ tag_name: `v${version}`, prerelease, draft: false, assets: [
      { name: 'latest.yml', url: `https://api.github.com/assets/${version}/metadata` },
      { name: 'Pleiad.exe', url: `https://api.github.com/assets/${version}/installer` },
    ] });
    const privateProvider = new PrivateGitHubProvider(feed, real, 'test-private-token', { platform: 'win32', executor: { request: async options => {
      privateRequests.push(options);
      if (options.path.endsWith('/releases/latest')) return JSON.stringify(release('0.2.0', false));
      if (options.path.endsWith('/releases')) return JSON.stringify([{ ...release('0.4.0-beta.1', true), draft: true }, release('0.3.0-beta.1', true), release('0.2.0', false)]);
      return stringify({ version: options.path.includes('0.3.0') ? '0.3.0-beta.1' : '0.2.0', files: [{ url: 'Pleiad.exe', sha512: 'hash' }] });
    } } });
    const privateBeta = await privateProvider.getLatestVersion();
    t.ok('Private beta uses latest.yml and skips drafts', privateBeta.version === '0.3.0-beta.1' && privateProvider.resolveFiles(privateBeta)[0].url.pathname.endsWith('/installer'));
    real.channel = 'latest'; real.allowPrerelease = false; real.allowDowngrade = false;
    t.ok('Private stable excludes prereleases', (await privateProvider.getLatestVersion()).version === '0.2.0');
    t.ok('Private metadata and downloads carry authentication', privateRequests.every(r => r.headers.authorization === 'token test-private-token') && privateProvider.fileExtraDownloadHeaders.authorization === 'token test-private-token');
    // GitHub lists releases by tag text, so beta.9 comes before beta.11 and beta.10.
    const listed = ['0.1.0-beta.9', '0.1.0-beta.8', '0.1.0-beta.11', '0.1.0-beta.10'].map(v => release(v, true));
    const newestProvider = new feed.updateProvider(feed, real, { platform: 'win32', executor: { request: async options => {
      if (options.path.includes('/releases?')) return JSON.stringify([{ ...release('0.1.0-beta.12', true), draft: true }, ...listed]);
      return stringify({ version: options.path.match(/assets\/([^/]+)/)[1], files: [{ url: 'Pleiad.exe', sha512: 'hash' }] });
    } } });
    real.channel = 'beta'; real.allowPrerelease = true;
    const newest = await newestProvider.getLatestVersion();
    t.ok('Beta picks the newest version rather than the first listed', newest.version === '0.1.0-beta.11' && newestProvider.resolveFiles(newest)[0].url.pathname.endsWith('/installer'));
    t.ok('Newest-version provider downloads from the public release without the token', JSON.stringify(newestProvider.fileExtraDownloadHeaders) === '{"accept":"application/octet-stream"}');
    // インストーラーは公開の配布の URL（名前入り）から取る。API の資産の URL（番号）では CPU に合うものを選べず、
    // 一覧の先頭の両方入りを取り、blockmap の URL も作れずに差分の取得が毎回失敗していた（0.8.0）
    const { findFile } = createRequire(import.meta.url)('electron-updater/out/providers/Provider.js');
    const download = name => `https://github.com/tekalu1/pleiad/releases/download/v0.8.1/${name}`;
    const archRelease = { version: '0.8.1', files: ['Pleiad-0.8.1-win.exe', 'Pleiad-0.8.1-win-x64.exe', 'Pleiad-0.8.1-win-arm64.exe'].map(url => ({ url, sha512: 'hash', size: 1 })), path: 'Pleiad-0.8.1-win.exe', sha512: 'hash',
      assets: ['Pleiad-0.8.1-win.exe', 'Pleiad-0.8.1-win-x64.exe', 'Pleiad-0.8.1-win-arm64.exe'].map((name, i) => ({ name, url: `https://api.github.com/repos/tekalu1/pleiad/releases/assets/${i + 1}`, browser_download_url: download(name) })) };
    const archFiles = newestProvider.resolveFiles(archRelease);
    const ownArch = findFile(archFiles, 'exe');
    t.ok('The installer for this CPU is chosen, not the combined one listed first', ownArch.url.href === download(`Pleiad-0.8.1-win-${process.arch}.exe`) || !['x64', 'arm64'].includes(process.arch));
    const ownInstaller = new URL(download(`Pleiad-0.8.1-win-${process.arch}.exe`));
    const previous = name => `https://github.com/tekalu1/pleiad/releases/download/v0.8.0/${name}`;
    const [oldBlockMap, newBlockMap] = await newestProvider.getBlockMapFiles(ownInstaller, '0.8.0', '0.8.1');
    t.ok('Block maps for the differential download point at both releases', newBlockMap.href === `${ownInstaller.href}.blockmap`
      && oldBlockMap.href === previous(`Pleiad-0.8.0-win-${process.arch}.exe.blockmap`));
    // 0.8.0 までは両方入りを取って手元に残していた。それが残っていれば、前の版の blockmap も両方入りのものと組む
    const cacheDir = path.join(dir, 'updater-cache');
    await fs.mkdir(cacheDir, { recursive: true });
    real.downloadedUpdateHelper = { cacheDir };
    await fs.writeFile(path.join(cacheDir, 'installer.exe'), 'xx');
    t.ok('A cached combined installer is paired with the combined block map of the previous release', (await newestProvider.getBlockMapFiles(ownInstaller, '0.8.0', '0.8.1'))[0].href === previous('Pleiad-0.8.0-win.exe.blockmap'));
    await fs.writeFile(path.join(cacheDir, 'installer.exe'), 'x');
    t.ok('A cached installer for this CPU keeps the block map for this CPU', (await newestProvider.getBlockMapFiles(ownInstaller, '0.8.0', '0.8.1'))[0].href === previous(`Pleiad-0.8.0-win-${process.arch}.exe.blockmap`));
    // 入れないまま次の版が出たとき、cache の current.blockmap は最後に落とした版のもので、installer.exe（入っている版）と組にならない。
    // 差分の前に写しを消し、electron-updater に入っている版の blockmap を取り直させる
    const staleBlockMap = path.join(cacheDir, 'current.blockmap');
    await fs.writeFile(staleBlockMap, 'blockmap of the last downloaded version');
    await newestProvider.getBlockMapFiles(ownInstaller, '0.8.0', '0.8.2');
    t.ok('A block map cached from the last download is dropped so the installed version block map is fetched', !(await fs.stat(staleBlockMap).then(() => true, () => false)));
    await newestProvider.getBlockMapFiles(ownInstaller, '0.8.0', '0.8.2');
    real.downloadedUpdateHelper = null;
    t.ok('Differential ranges are requested one at a time (GitHub answers multi-range requests with 501)', newestProvider.isUseMultipleRangeRequest === false);
    t.ok('Assets without a public URL keep the API URL', newestProvider.resolveFiles({ ...archRelease, assets: archRelease.assets.map(({ browser_download_url, ...a }) => a) })[1].url.href.endsWith('/assets/2'));
    // トークン無し: 同じプロバイダーで、どの要求にも authorization を付けない
    const anonymousRequests = [];
    const anonymousProvider = new anonymousFeed.updateProvider(anonymousFeed, real, { platform: 'win32', executor: { request: async options => {
      anonymousRequests.push(options);
      if (options.path.includes('/releases?')) return JSON.stringify([{ ...release('0.1.0-beta.12', true), draft: true }, ...listed]);
      if (options.path.endsWith('/releases/latest')) return JSON.stringify(release('0.2.0', false));
      return stringify({ version: options.path.match(/assets\/([^/]+)/)[1], files: [{ url: 'Pleiad.exe', sha512: 'hash' }] });
    } } });
    real.channel = 'beta'; real.allowPrerelease = true;
    const anonymousNewest = await anonymousProvider.getLatestVersion();
    t.ok('Without a token the newest version is still chosen and files resolve', anonymousNewest.version === '0.1.0-beta.11' && anonymousProvider.resolveFiles(anonymousNewest)[0].url.pathname.endsWith('/installer'));
    real.channel = 'latest'; real.allowPrerelease = false;
    t.ok('Without a token the stable channel uses the latest release', (await anonymousProvider.getLatestVersion()).version === '0.2.0');
    t.ok('Without a token no request carries an authorization header', anonymousRequests.length >= 4 && anonymousRequests.every(r => !Object.keys(r.headers).some(k => k.toLowerCase() === 'authorization') && r.headers.accept));
    t.ok('Without a token downloads ask for the raw asset and carry no authorization', JSON.stringify(anonymousProvider.fileExtraDownloadHeaders) === '{"accept":"application/octet-stream"}');
    real.channel = 'latest'; real.allowPrerelease = false;
    t.ok('Stable-channel HTTP failures keep their status code so the error text can tell them apart', await new anonymousFeed.updateProvider(anonymousFeed, real, { platform: 'win32', executor: { request: async () => { throw new HttpError(429); } } }).getLatestVersion().then(() => 0, e => e.statusCode) === 429);
    // 更新の記録: トークン・authorization・署名付きの URL の問い合わせ部分は伏せ、大きくなったら 1 世代だけ残す
    const updateLogFile = path.join(dir, 'logs', 'updater.log');
    const updateLog = createUpdateLog(updateLogFile);
    updateLog.info('Download block maps (old: "https://github.com/o/r/releases/download/v1/a.blockmap", new: https://release-assets.githubusercontent.com/x/1?sig=SECRETSIG&jwt=SECRETJWT)');
    updateLog.error(new Error('HttpError: 401 headers {"authorization":"token gho_0123456789abcdefghijABCDEFGHIJ"} Bearer abcdefghijklmnopqrstuvwxyz'));
    updateLog.warn('github_pat_0123456789abcdefghijklmnop leaked');
    const circular = {}; circular.self = circular;
    updateLog.info('circular', circular);
    t.ok('Update log has no debug channel (the differential plan would flood it)', !('debug' in updateLog));
    await updateLog.flush();
    const logged = await fs.readFile(updateLogFile, 'utf8');
    t.ok('Update log keeps the useful text', logged.includes('Download block maps') && logged.includes('releases/download/v1/a.blockmap') && logged.includes('release-assets.githubusercontent.com/x/1?[redacted]') && logged.includes('circular [object Object]'));
    t.ok('Update log hides tokens and signed URL keys', !/SECRETSIG|SECRETJWT|gho_|github_pat_|abcdefghijklmnopqrstuvwxyz/.test(logged));
    const rotatingFile = path.join(dir, 'logs', 'rotating.log');
    const rotating = createUpdateLog(rotatingFile, { maxBytes: 100 });
    rotating.info('a'.repeat(150));
    rotating.info('second');
    await rotating.flush();
    t.ok('Update log rotates once it grows past its limit', (await fs.readFile(`${rotatingFile}.old`, 'utf8')).includes('aaaa') && (await fs.readFile(rotatingFile, 'utf8')).trim().endsWith('info second'));
    real.channel = 'latest'; real.allowPrerelease = false;
    const file = path.join(dir, 'updates.json');
    const make = version => new Updates({ updater, version, file, enabled: true, install: async () => { if (blocked) throw new Error('Busy'); installed++; } });
    const controller = make('0.1.0'); await controller.init();
    t.ok('更新チャンネルの設定がない正式版は安定版を使う',
      controller.snapshot().channel === 'stable' && updater.channel === 'latest');
    t.ok('First install does not announce an upgrade', !controller.snapshot().notice);
    t.ok('New installs prepare updates automatically but never auto-install', controller.snapshot().autoDownload && !updater.autoInstallOnAppQuit);
    // 前の版が updates.json に書いた autoCheck / autoDownload は読まない（いつもオン）。書き直しても消さず、そのまま残す
    await fs.writeFile(file, JSON.stringify({ channel: 'stable', autoCheck: false, autoDownload: false }));
    const manual = new Updates({ updater: new FakeUpdater(), version: '0.1.0', file, enabled: true, install: async () => {} });
    await manual.init();
    t.ok('Old manual-download and no-check values are read as always on', manual.snapshot().autoDownload && manual.snapshot().autoCheck);
    await manual.command('preferences', { channel: 'stable' });
    const kept = JSON.parse(await fs.readFile(file, 'utf8'));
    t.ok('Old values stay in the file when it is rewritten', kept.autoCheck === false && kept.autoDownload === false && kept.channel === 'stable');
    t.ok('Stable defaults and explicit install', updater.channel === 'latest' && !updater.allowPrerelease && !updater.allowDowngrade && !updater.autoDownload && !updater.autoInstallOnAppQuit);
    await rejects('Cannot install before downloading', () => controller.command('install'));
    await controller.command('check');
    t.ok('Successful checks expose their time', Number.isFinite(Date.parse(controller.snapshot().lastChecked)));
    t.ok('Check downloads the found update without asking, but never installs', controller.snapshot().phase === 'downloaded' && updater.downloads === 1 && installed === 0);
    await rejects('Download needs an offered update', () => controller.command('download'));
    t.ok('Download never installs', controller.snapshot().phase === 'downloaded' && installed === 0);
    await controller.command('preferences', { channel: 'stable', autoDownload: false, autoCheck: false });
    t.ok('Old autoCheck/autoDownload values in a preferences call are ignored and the downloaded update stays', controller.snapshot().phase === 'downloaded' && controller.snapshot().target === '0.2.0' && controller.snapshot().autoDownload === true && controller.snapshot().autoCheck === true);
    const checks = updater.checks; await controller.command('check');
    t.ok('Periodic check preserves downloaded update', updater.checks === checks + 1 && controller.snapshot().phase === 'downloaded' && controller.snapshot().target === '0.2.0');
    updater.fail = true; await controller.command('check'); updater.fail = false;
    t.ok('Failed recheck keeps the downloaded update installable', controller.snapshot().phase === 'downloaded' && controller.snapshot().target === '0.2.0' && !controller.snapshot().error);
    blocked = true;
    await rejects('Work blocks installation', () => controller.command('install'));
    t.ok('Blocked install remains retryable', controller.snapshot().phase === 'downloaded' && installed === 0);
    blocked = false; await controller.command('install');
    t.ok('Explicit install calls lifecycle once', installed === 1);
    const next = make('0.2.0'); await next.init();
    t.ok('Upgrade has one launch notice', next.snapshot().notice);
    const reloaded = make('0.2.0'); await reloaded.init();
    t.ok('Same version next launch has no notice', !reloaded.snapshot().notice);
    await reloaded.command('preferences', { channel: 'beta', autoDownload: true, autoCheck: false });
    t.ok('Beta opt-in never enables downgrade', updater.channel === 'beta' && updater.allowPrerelease && !updater.allowDowngrade);
    const regularVersion = make('0.2.1'); await regularVersion.init();
    t.ok('正式版の版番号でも保存済みのベータ更新チャンネルを維持する',
      regularVersion.snapshot().channel === 'beta' && updater.channel === 'beta' && updater.allowPrerelease);
    class QuietUpdater extends EventEmitter { checks = 0; async checkForUpdates() { this.checks++; this.emit(this.latest ? 'update-available' : 'update-not-available', { version: this.latest }); } async downloadUpdate() { this.emit('update-downloaded'); } }
    const quiet = new QuietUpdater();
    const timed = new Updates({ updater: quiet, version: '0.1.0', file: path.join(dir, 'auto.json'), enabled: true, install: async () => {} });
    await timed.init();
    await timed.command('preferences', { channel: 'stable', autoDownload: false, autoCheck: true });
    t.ok('Automatic check runs when none has run yet', await timed.auto(60_000) && quiet.checks === 1);
    t.ok('Automatic check waits for the minimum gap, manual checks included', !await timed.auto(60_000) && quiet.checks === 1);
    timed.lastAttempt = Date.now() - 61_000;
    t.ok('Automatic check runs again once the gap has passed', await timed.auto(60_000) && quiet.checks === 2);
    quiet.latest = '0.2.0'; await timed.auto();
    t.ok('Automatic check downloads the found update', timed.snapshot().phase === 'downloaded' && quiet.checks === 3);
    await timed.command('preferences', { channel: 'stable', autoDownload: false, autoCheck: false });
    quiet.latest = null;
    t.ok('Automatic check cannot be turned off', timed.snapshot().autoCheck === true && await timed.auto() && quiet.checks === 4);

    // 裏の自動確認と重なっただけなら、操作は断らずに確認の終わりを待つ（downloading / installing へ進んだ長い占有は待たない）
    let finishAutoCheck, autoCheckStarted;
    class DrainUpdater extends EventEmitter {
      async checkForUpdates() {
        autoCheckStarted?.();
        await new Promise(resolve => { finishAutoCheck = resolve; });
        this.emit('update-not-available', {});
      }
      async downloadUpdate() { this.emit('update-downloaded'); }
    }
    const drainCtrl = new Updates({ updater: new DrainUpdater(), version: '0.1.0', file: path.join(dir, 'auto-drain.json'), enabled: true, install: async () => {} });
    await drainCtrl.init();
    const autoStarted = new Promise(resolve => { autoCheckStarted = resolve; });
    const autoRun = drainCtrl.auto();
    await autoStarted;
    const drainStarted = Date.now();
    const waitingCommand = drainCtrl.command('dismiss');
    setTimeout(() => finishAutoCheck(), 100);   // wait: 重なった操作がドレインに入る時間
    await waitingCommand;
    await autoRun;
    t.ok('Automatic check overlap drains instead of rejecting the concurrent action', Date.now() - drainStarted >= 80);

    // downloading / installing 中は preferences を拒否し、downloaded 中は channel 切替だけ待機をクリアする
    let finishDownload, finishInstall;
    class ControllableUpdater extends EventEmitter {
      async checkForUpdates() { this.emit('update-available', { version: '0.2.0', releaseNotes: 'notes', pleiadReleases: [{ version: '0.2.0', date: '2026-11-01', title: 'v0.2.0', body: 'body' }] }); }
      async downloadUpdate() { this.onDownload?.(); await new Promise(resolve => { finishDownload = resolve; }); this.emit('update-downloaded'); }
    }
    const ctrlUpdater = new ControllableUpdater();
    const prefsCtrl = new Updates({ updater: ctrlUpdater, version: '0.1.0', file: path.join(dir, 'prefs-phase.json'), enabled: true, install: () => new Promise(resolve => { finishInstall = resolve; }) });
    await prefsCtrl.init();
    await prefsCtrl.command('preferences', { channel: 'stable' });
    const started = new Promise(resolve => { ctrlUpdater.onDownload = resolve; });
    const downloadingRun = prefsCtrl.command('check');
    await started;
    await rejects('Preferences are rejected while downloading', () => prefsCtrl.command('preferences', { channel: 'beta', autoDownload: true, autoCheck: true }));
    finishDownload(); await downloadingRun;
    t.ok('Download finishes after rejected preferences', prefsCtrl.snapshot().phase === 'downloaded' && prefsCtrl.snapshot().target === '0.2.0');
    const installingRun = prefsCtrl.command('install');
    await rejects('Preferences are rejected while installing', () => prefsCtrl.command('preferences', { channel: 'beta', autoDownload: true, autoCheck: true }));
    finishInstall(); await installingRun;
    // busy が落ちていても downloading / installing 状態なら拒否し、phase を壊さない
    for (const lockedPhase of ['downloading', 'installing']) {
      prefsCtrl.state.phase = lockedPhase;
      await rejects(`Preferences are rejected in ${lockedPhase} phase`, () => prefsCtrl.command('preferences', { channel: 'beta', autoDownload: true, autoCheck: true }));
      t.ok(`${lockedPhase} phase is preserved after rejected preferences`, prefsCtrl.snapshot().phase === lockedPhase);
    }
    prefsCtrl.state.phase = 'downloaded';
    await prefsCtrl.command('preferences', { channel: 'beta', autoDownload: false, autoCheck: true });
    t.ok('Switching channel while downloaded clears the waiting update and applies the new channel',
      prefsCtrl.snapshot().phase === 'idle' && prefsCtrl.snapshot().target === null && prefsCtrl.snapshot().notes === '' && prefsCtrl.snapshot().releases.length === 0
      && prefsCtrl.snapshot().channel === 'beta' && ctrlUpdater.channel === 'beta' && ctrlUpdater.allowPrerelease && !ctrlUpdater.allowDowngrade);
    const persisted = make('0.2.0'); await persisted.init();
    t.ok('Automatic check and download are always on after a restart', persisted.snapshot().autoCheck && persisted.snapshot().autoDownload);
    const downloadsBeforePersisted = updater.downloads;
    await persisted.command('check');
    t.ok('Automatic download runs after check', updater.downloads === downloadsBeforePersisted + 1 && persisted.snapshot().phase === 'downloaded');
    const offline = make('0.2.0'); await offline.init(); updater.fail = true;
    await rejects('Network error propagates', () => offline.command('check'));
    t.ok('Network failure is recoverable', offline.snapshot().phase === 'error');
    updater.fail = false; await offline.command('check');
    t.ok('Retry succeeds', offline.snapshot().phase === 'downloaded');
    const downloadsBeforeNewer = updater.downloads; updater.latest = '0.3.0';
    await offline.command('check');
    t.ok('A newer release replaces the downloaded one', offline.snapshot().phase === 'downloaded' && offline.snapshot().target === '0.3.0' && updater.downloads === downloadsBeforeNewer + 1);
    updater.latest = '0.2.0';
    // 認証なしでも確認は進む。失敗の文は、トークンを付けたかと HTTP の状態コードで分ける
    let authenticated = false;
    const privateController = new Updates({ updater, version: '0.2.0', file, enabled: true, install: async () => {}, prepareCheck: async () => ({ authenticated }) });
    const checksBeforeAuth = updater.checks;
    await privateController.command('check');
    t.ok('A check without any credential is sent and succeeds', privateController.snapshot().phase === 'downloaded' && updater.checks === checksBeforeAuth + 1 && !privateController.snapshot().error);
    const failWith = async (controller, status) => {
      // 確認がダウンロード済みの版を残して失敗を出さない経路ではなく、失敗の文を見る経路にするため、何も受けていない状態から始める
      controller.state.phase = 'idle';
      updater.fail = true; updater.failure = Object.assign(new Error('secret request detail'), { statusCode: status });
      try { await rejects('Failed check surfaces as an error', () => controller.command('check')); } finally { updater.fail = false; updater.failure = null; }
      return controller.snapshot().error;
    };
    const anonymousLimit = await failWith(privateController, 403);
    t.ok('Unauthenticated 403 explains the rate limit and suggests gh auth login', anonymousLimit === tr('update.rateLimited') && anonymousLimit.includes('gh auth login') && anonymousLimit.includes('60'));
    t.ok('Unauthenticated 429 is also the rate limit', await failWith(privateController, 429) === tr('update.rateLimited'));
    t.ok('Unauthenticated 404 is not presented as an authentication problem', await failWith(privateController, 404) === tr('update.networkFailed'));
    authenticated = true; await privateController.command('check');
    t.ok('Authenticated check works and keeps the token out of state', privateController.snapshot().phase === 'downloaded' && !JSON.stringify(privateController.snapshot()).includes('test-private-token'));
    for (const status of [401, 403]) t.ok(`Authenticated ${status} points at the credential`, await failWith(privateController, status) === tr('update.authFailed'));
    t.ok('Authenticated 404 (for example no stable release yet) is not blamed on the credential', await failWith(privateController, 404) === tr('update.networkFailed'));
    const authenticatedLimit = await failWith(privateController, 429);
    t.ok('Authenticated 429 is a plain rate limit without the login hint', authenticatedLimit === tr('update.rateLimitedAuth') && !authenticatedLimit.includes('gh auth login'));
    t.ok('Error text never carries raw request details', !JSON.stringify(privateController.snapshot()).includes('secret request detail'));
    // mac の橋（#134 PR-4m）: 配布先に別 id の版があれば、electron-updater に確認させず橋で取る。無ければ今までどおり
    {
      const bridgeUpdater = new FakeUpdater();
      let offerNow = { version: '0.9.0', bundleId: 'dev.pleiad.migtest.new', url: 'https://example.com/x.zip', sha512: 'x' };
      let bridgeDownloads = 0, failDownload = null; const seenPrepared = [];
      const fakeBridge = {
        async check(prepared, options) { seenPrepared.push([prepared, options]); return offerNow; },
        async download(offer, onProgress) { bridgeDownloads++; onProgress(40); if (failDownload) throw failDownload; return { version: offer.version }; },
      };
      const bridgeFile = path.join(dir, 'bridge-update.json');
      const bridged = new Updates({ updater: bridgeUpdater, version: '0.2.0', file: bridgeFile, enabled: true, install: async () => {}, bridge: fakeBridge, prepareCheck: async () => ({ authenticated: false, bridgeFeed: async () => null }) });
      // 自動ダウンロードはいつもオン: 橋の版も、見つけたら electron-updater に確認させず橋で取る
      await bridged.command('check');
      t.ok('Bridge offer is downloaded through the bridge without asking electron-updater', bridged.snapshot().phase === 'downloaded' && bridged.snapshot().target === '0.9.0' && bridgeUpdater.checks === 0);
      t.ok('The bridge sees the prepared feed accessor and the prerelease flag', typeof seenPrepared[0][0].bridgeFeed === 'function' && seenPrepared[0][1].allowPrerelease === false);
      t.ok('Bridge download reports progress and ends downloaded and bridged', bridged.snapshot().progress === 100 && bridgeDownloads === 1 && bridgeUpdater.downloads === 0 && bridged.bridged === true);
      await bridged.command('check');
      t.ok('A recheck keeps the downloaded bridge version', bridged.snapshot().phase === 'downloaded' && bridged.snapshot().target === '0.9.0' && bridged.bridged === true && bridgeDownloads === 1);
      offerNow = null;
      await bridged.command('check');
      t.ok('A recheck whose feed is gone keeps the staged bridge version (does not fall to electron-updater)', bridged.snapshot().phase === 'downloaded' && bridged.bridged === true && bridgeUpdater.checks === 0);
      // 橋の版を適用するとき、install は橋の経路（main）へ。bridged が真の間は installing でも bridged
      let installedBridge = false;
      const installing = new Updates({ updater: bridgeUpdater, version: '0.2.0', file: path.join(dir, 'bridge-install.json'), enabled: true, install: async () => { installedBridge = installing.bridged; }, bridge: { ...fakeBridge, check: async () => ({ version: '0.9.0' }) } });
      await installing.command('prepare');
      await installing.command('install');
      t.ok('prepare downloads through the bridge and install runs while bridged', installedBridge === true && installing.snapshot().target === '0.9.0');

      // 橋に入らない（offer が無い）ときは今までどおり
      const plain = new Updates({ updater: new FakeUpdater(), version: '0.1.0', file: path.join(dir, 'bridge-plain.json'), enabled: true, install: async () => {}, bridge: { check: async () => null, download: async () => { throw new Error('must not be called'); } } });
      await plain.command('check');
      t.ok('Without an offer the electron-updater path is unchanged', plain.snapshot().target === '0.2.0' && plain.bridged === false && plain.updater.checks === 1);
      t.ok('Without an offer download goes to electron-updater', plain.snapshot().phase === 'downloaded' && plain.updater.downloads === 1 && plain.bridged === false);
      const noBridge = new Updates({ updater: new FakeUpdater(), version: '0.1.0', file: path.join(dir, 'bridge-none.json'), enabled: true, install: async () => {} });
      await noBridge.command('check');
      t.ok('No bridge object at all (Windows, Linux, dev): unchanged', noBridge.bridged === false && noBridge.snapshot().target === '0.2.0');

      // 失敗: 確かめ・展開は DMG から入れ直す案内、取る段階の失敗は回線の問題
      const failing = new Updates({ updater: new FakeUpdater(), version: '0.2.0', file: path.join(dir, 'bridge-fail.json'), enabled: true, install: async () => {}, bridge: { ...fakeBridge, check: async () => ({ version: '0.9.0' }) } });
      failDownload = Object.assign(new Error('secret zip detail'), { bridgeStep: 'verify', guidanceUrl: 'https://github.com/example/releases/releases/latest' });
      await rejects('A failed verification stops the bridge download', () => failing.command('check'));
      t.ok('Verification failure shows the DMG guidance with the link and hides raw details', failing.snapshot().phase === 'error' && failing.snapshot().error === tr('update.bridgeFailed', { url: 'https://github.com/example/releases/releases/latest' }) && !failing.snapshot().error.includes('secret') && failing.bridged === false);
      failDownload = Object.assign(new Error('socket hang up'), { bridgeStep: 'download' });
      await rejects('A failed fetch stops the bridge download', () => failing.command('check'));
      t.ok('A network failure while fetching is the plain network message', failing.snapshot().error === tr('update.networkFailed'));
      t.ok('The bridge strings exist in both languages', tr('update.bridgeRestored', { url: 'https://example.com' }).includes('https://example.com') && tr('update.bridgeOpenPage').length > 0 && tr('update.bridgeClose').length > 0 && tr('update.bridgeRestoredTitle').length > 0);

      // 自動確認・自動ダウンロードはいつもオン: 橋の版も確認→取得まで進む
      const auto = new Updates({ updater: new FakeUpdater(), version: '0.2.0', file: path.join(dir, 'bridge-auto.json'), enabled: true, install: async () => {}, bridge: { ...fakeBridge, check: async () => ({ version: '0.9.0' }) } });
      failDownload = null; bridgeDownloads = 0;
      await auto.command('check');
      t.ok('With automatic download on, the bridge version is downloaded after the check', auto.snapshot().phase === 'downloaded' && auto.bridged === true && bridgeDownloads === 1);

      // 橋が N+1 を見つけて止まった（管理者が要る入れ先）: electron-updater に確認させない・zip を取らない・案内の文面を残す
      const stopUpdater = new FakeUpdater(); bridgeDownloads = 0; failDownload = null;
      const guidanceUrl = 'https://github.com/example/releases/releases/latest';
      const stopped = new Updates({ updater: stopUpdater, version: '0.2.0', file: path.join(dir, 'bridge-stop.json'), enabled: true, install: async () => {}, bridge: { ...fakeBridge, check: async () => ({ blocked: true, reason: 'admin', version: '0.9.0', guidanceUrl, guided: false }) } });
      await stopped.command('check');
      t.ok('A blocked bridge check never calls electron-updater and never downloads', stopUpdater.checks === 0 && stopUpdater.downloads === 0 && bridgeDownloads === 0 && stopped.bridged === false);
      t.ok('A blocked bridge check leaves the admin DMG guidance as the error, with the version and link', stopped.snapshot().phase === 'error' && stopped.snapshot().target === '0.9.0' && stopped.snapshot().error === tr('update.bridgeAdmin', { version: '0.9.0', url: guidanceUrl }));
      await stopped.command('check');
      t.ok('A recheck stays blocked without falling to electron-updater', stopped.snapshot().phase === 'error' && stopUpdater.checks === 0);
    }
    const corruptUpdater = new FakeUpdater();
    corruptUpdater.downloadUpdate = async () => {
      const error = Object.assign(new Error('private request secret'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' });
      corruptUpdater.emit('error', error); throw error;
    };
    let corruptInstalled = false;
    const corrupt = new Updates({ updater: corruptUpdater, version: '0.1.0', file, enabled: true, install: async () => { corruptInstalled = true; } });
    await rejects('Invalid signature prevents an automatic update', () => corrupt.command('check'));
    t.ok('Signature failure is distinct and hides raw errors', corrupt.snapshot().error.includes('安全性') && !corrupt.snapshot().error.includes('secret') && !corruptInstalled);
    await rejects('An invalid update cannot be installed', () => corrupt.command('install'));
    const publisher = { PLEIAD_WIN_PUBLISHER: 'Example Publisher' };
    await rejects('Signing refuses missing credentials', async () => releaseSigning(publisher, 'win32'));
    const pfx = releaseSigning({ ...publisher, CSC_LINK: 'private-key', CSC_KEY_PASSWORD: 'private-password' }, 'win32');
    t.ok('Signing pins updater verification to the publisher and does not embed keys', pfx.win.verifyUpdateCodeSignature && pfx.win.signtoolOptions.publisherName === publisher.PLEIAD_WIN_PUBLISHER && !JSON.stringify(pfx).includes('private-'));
    const store = releaseSigning({ ...publisher, PLEIAD_WINDOWS_SIGNING: 'store', PLEIAD_WIN_CERTIFICATE_SHA1: 'a'.repeat(40) }, 'win32', { signers: ['A'.repeat(40)] });
    t.ok('Hardware-backed Windows store certificate does not require key export', store.win.signtoolOptions.certificateSha1 === 'a'.repeat(40));
    const fixtureCredential = 'azure-secret';
    const azureEnv = { ...publisher, PLEIAD_WINDOWS_SIGNING: 'azure', PLEIAD_AZURE_ENDPOINT: 'https://eus.codesigning.azure.net/', PLEIAD_AZURE_ACCOUNT: 'account', PLEIAD_AZURE_PROFILE: 'profile', AZURE_TENANT_ID: 'tenant', AZURE_CLIENT_ID: 'client', AZURE_CLIENT_SECRET: fixtureCredential };
    const azure = releaseSigning(azureEnv, 'win32', { publishers: [publisher.PLEIAD_WIN_PUBLISHER] });
    t.ok('Cloud signing preserves publisher verification without embedding authentication', azure.win.azureSignOptions.publisherName === publisher.PLEIAD_WIN_PUBLISHER && !JSON.stringify(azure).includes(fixtureCredential) && !azure.win.signtoolOptions);
    await rejects('Signing refuses unrecognized methods', async () => releaseSigning({ ...publisher, PLEIAD_WINDOWS_SIGNING: 'skip' }, 'win32'));
    await rejects('Signing refuses unexpected cloud endpoints', async () => releaseSigning({ ...azureEnv, PLEIAD_AZURE_ENDPOINT: 'https://example.com' }, 'win32'));
    await rejects('macOS release requires notarization credentials', async () => releaseSigning({ CSC_LINK: 'key', CSC_KEY_PASSWORD: 'password' }, 'darwin'));
    const macKey = path.join(dir, 'AuthKey.p8');
    await fs.writeFile(macKey, 'private-api-key');
    const macApi = { CSC_LINK: 'key', CSC_KEY_PASSWORD: 'password', APPLE_API_KEY: macKey, APPLE_API_KEY_ID: 'KEYID', APPLE_API_ISSUER: 'issuer' };
    // 公証は electron-builder 任せにせず afterSign（scripts/notarize-mac.cjs）で行うので、mac.notarize は false。資格情報の要求は変わらない
    t.ok('macOS release requires an App Store Connect API key for notarization', releaseSigning(macApi, 'darwin').mac.notarize === false && !JSON.stringify(releaseSigning(macApi, 'darwin')).includes('private-'));
    t.ok('macOS release accepts an Apple ID for notarization', releaseSigning({ CSC_LINK: 'key', CSC_KEY_PASSWORD: 'password', APPLE_ID: 'a@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 'T' }, 'darwin').mac.hardenedRuntime === true);
    await rejects('macOS API key must be a file path', async () => releaseSigning({ ...macApi, APPLE_API_KEY: '-----BEGIN PRIVATE KEY-----' }, 'darwin'));
    await rejects('macOS API key is incomplete without the issuer', async () => releaseSigning({ ...macApi, APPLE_API_ISSUER: '' }, 'darwin'));
    await rejects('A partial Apple ID overrides the API key and is refused', async () => releaseSigning({ ...macApi, APPLE_ID: 'a@example.com' }, 'darwin'));
    const gate = createUpdateGate(), leave = gate.enter();
    t.ok('Active login/save blocks shutdown lease', !gate.acquire());
    leave(); leave();
    t.ok('Permissions and pending work block lease', !gate.acquire(true));
    t.ok('Idle acquires lease', gate.acquire());
    await rejects('Lease rejects racing new work', () => gate.enter());
    gate.release(); const finish = gate.enter(); finish();
    t.ok('Failed install unlocks work', gate.acquire()); gate.release();
    const finishRead = gate.enter({ blocking: false });
    t.ok('A pending read does not block the update lease', gate.acquire());
    await rejects('The update lease also rejects new reads', () => gate.enter({ blocking: false }));
    finishRead(); finishRead();
    gate.release();
    const finishSave = gate.enter();
    t.ok('Finishing an untracked read cannot release a pending save', !gate.acquire());
    finishSave();
    t.ok('The save still releases its own lease', gate.acquire()); gate.release();
    let resolveQueue;
    const pendingQueue = new Promise(resolve => { resolveQueue = resolve; });
    const queue = createMessageQueue({ store: { get: () => pendingQueue } });
    const read = queue.list('session');
    t.ok('Queue work blocks updates before its first await', queue.busy);
    resolveQueue({ outbox: [] }); await read;
    t.ok('Queue releases update guard after persistence completes', !queue.busy);
    const data = path.join(dir, 'data'); await ensureDataSchema(data);
    t.ok('A new data directory is registered as the current format', JSON.parse(await fs.readFile(path.join(data, 'data-schema.json'), 'utf8')).schema === DATA_SCHEMA);
    await fs.writeFile(path.join(data, 'data-schema.json'), '{"schema":1}');
    await fs.writeFile(path.join(data, 'sessions.json'), '{"keep":{"title":"kept"}}');
    await rejects('Data older than the minimum supported version cannot be upgraded', () => ensureDataSchema(data));
    t.ok('Old data is left untouched (schema file and sessions kept, no backup made)',
      await fs.readFile(path.join(data, 'data-schema.json'), 'utf8') === '{"schema":1}' && await fs.readFile(path.join(data, 'sessions.json'), 'utf8') === '{"keep":{"title":"kept"}}'
      && !(await fs.readdir(data)).some(name => name.startsWith('backup-schema')));
    await fs.writeFile(path.join(data, 'data-schema.json'), JSON.stringify({ schema: DATA_SCHEMA + 1 }));
    await rejects('Future schema cannot be opened by older app', () => ensureDataSchema(data));
    await fs.writeFile(path.join(data, 'data-schema.json'), '{}');
    await rejects('Malformed schema does not silently reset', () => ensureDataSchema(data));
    const assets = path.join(dir, 'assets'); await fs.mkdir(assets);
    const names = ['Pleiad-win.exe', 'Pleiad-mac-x64.zip', 'Pleiad-mac-arm64.zip', 'Pleiad-mac.dmg'];
    for (const name of names) await fs.writeFile(path.join(assets, name), name);
    const entry = name => ({ url: name, sha512: crypto.createHash('sha512').update(name).digest('base64') });
    await fs.writeFile(path.join(assets, 'latest.yml'), stringify({ version: '0.1.0-beta.1', files: [entry(names[0])] }));
    await fs.writeFile(path.join(assets, 'latest-mac.yml'), stringify({ version: '0.1.0-beta.1', files: names.slice(1).map(entry) }));
    await prepareArtifacts(assets, '0.1.0-beta.1', 10, 'Release notes');
    t.ok('Both platform feeds carry rollout and notes', (await Promise.all(['latest.yml', 'latest-mac.yml'].map(async n => parse(await fs.readFile(path.join(assets, n), 'utf8'))))).every(m => m.stagingPercentage === 10 && m.releaseNotes === 'Release notes'));
    await prepareArtifacts(assets, '0.1.0-beta.1', 0);
    t.ok('Rollout can pause at zero', parse(await fs.readFile(path.join(assets, 'latest.yml'), 'utf8')).stagingPercentage === 0);
    await rejects('Invalid rollout is rejected', () => prepareArtifacts(assets, '0.1.0-beta.1', 101));
    await fs.writeFile(path.join(assets, names[1]), 'tampered');
    await rejects('Tampered package prevents publication', () => prepareArtifacts(assets, '0.1.0-beta.1', 100));
    const windowsAssets = path.join(dir, 'windows-assets'); await fs.mkdir(windowsAssets);
    await fs.writeFile(path.join(windowsAssets, names[0]), names[0]);
    await fs.writeFile(path.join(windowsAssets, 'latest.yml'), stringify({ version: '0.1.0-beta.1', files: [entry(names[0])] }));
    await rejects('Missing macOS assets are not silently treated as Windows-only', () => prepareArtifacts(windowsAssets, '0.1.0-beta.1', 10));
    await fs.writeFile(path.join(windowsAssets, 'Pleiad-Evaluation.cer'), 'public certificate');
    await fs.writeFile(path.join(windowsAssets, 'SIGNING-INFO.json'), '{"privateKeyIncluded":false}');
    await fs.writeFile(path.join(windowsAssets, 'certificate.pfx'), 'private key fixture');
    await prepareArtifacts(windowsAssets, '0.1.0-beta.1', 10, 'Windows update', 'windows');
    const sums = await fs.readFile(path.join(windowsAssets, 'SHA256SUMS.txt'), 'utf8');
    t.ok('Evaluation public certificate is covered by checksums while PFX is excluded', sums.includes('Pleiad-Evaluation.cer') && sums.includes('SIGNING-INFO.json') && !sums.includes('certificate.pfx'));
    await prepareArtifacts(windowsAssets, '0.1.0-beta.1', 50);
    t.ok('Windows-only rollout preserves the selected platform manifest', JSON.parse(await fs.readFile(path.join(windowsAssets, 'RELEASE-PLATFORMS.json'), 'utf8')).platforms === 'windows' && parse(await fs.readFile(path.join(windowsAssets, 'latest.yml'), 'utf8')).stagingPercentage === 50);
    await rejects('Release platform selection cannot change during rollout', () => prepareArtifacts(windowsAssets, '0.1.0-beta.1', 50, null, 'all'));
    await fs.writeFile(path.join(windowsAssets, names[0]), 'changed');
    await rejects('Windows-only releases still reject changed installers', () => prepareArtifacts(windowsAssets, '0.1.0-beta.1', 100));
    // macOS は CPU ごとのジョブで作る（PLY_MAC_ARCH）。electron-builder の target を 1 つの CPU に絞る
    const macTargets = parse(await fs.readFile(new URL('../../electron-builder.yml', import.meta.url), 'utf8')).mac.target;
    t.ok('PLY_MAC_ARCH narrows every macOS target to one CPU', JSON.stringify(macArchTargets(macTargets, 'arm64')) === JSON.stringify(macTargets.map(m => ({ ...m, arch: ['arm64'] }))) && macArchTargets(macTargets, 'x64').every(m => m.arch.join() === 'x64'));
    t.ok('Without PLY_MAC_ARCH the macOS targets are unchanged', macArchTargets(macTargets, undefined) === macTargets);
    await rejects('PLY_MAC_ARCH refuses unknown CPUs', async () => macArchTargets(macTargets, 'universal'));
    await rejects('PLY_MAC_ARCH refuses a CPU the target does not build', async () => macArchTargets([{ target: 'zip', arch: ['x64'] }], 'arm64'));
    // CPU ごとの latest-mac.yml を 1 つにまとめる（scripts/release-mac-merge.mjs）
    const macBuild = async (arch, { version = '0.1.0-beta.1', extra = [], tamper = false, files, feed = 'latest-mac.yml' } = {}) => {
      const out = path.join(dir, `mac-${arch}-${crypto.randomUUID()}`); await fs.mkdir(out);
      const names = files ?? [`Pleiad-${version}-mac-${arch}.zip`, `Pleiad-${version}-mac-${arch}.dmg`];
      for (const name of [...names, ...names.map(n => `${n}.blockmap`), ...extra]) await fs.writeFile(path.join(out, name), name);
      if (tamper) await fs.writeFile(path.join(out, names[0]), 'tampered');
      await fs.writeFile(path.join(out, feed), stringify({ version, files: names.map(entry), path: names[0], sha512: entry(names[0]).sha512, releaseDate: `2026-10-17T0${arch === 'x64' ? 1 : 2}:00:00.000Z` }));
      return out;
    };
    const [x64Build, armBuild] = [await macBuild('x64'), await macBuild('arm64')];
    const merged = path.join(dir, 'mac-merged');
    await mergeMacReleases(merged, '0.1.0-beta.1', [armBuild, x64Build]);
    const mergedFeed = parse(await fs.readFile(path.join(merged, 'latest-mac.yml'), 'utf8'));
    t.ok('Merged macOS feed lists both CPUs, x64 first, with the newest build date',
      mergedFeed.files.map(f => f.url).join() === 'Pleiad-0.1.0-beta.1-mac-x64.zip,Pleiad-0.1.0-beta.1-mac-x64.dmg,Pleiad-0.1.0-beta.1-mac-arm64.zip,Pleiad-0.1.0-beta.1-mac-arm64.dmg'
      && mergedFeed.path === 'Pleiad-0.1.0-beta.1-mac-x64.zip' && mergedFeed.releaseDate === '2026-10-17T02:00:00.000Z');
    t.ok('Merged macOS assets include the blockmaps of both CPUs', (await fs.readdir(merged)).filter(n => n.endsWith('.blockmap')).length === 4);
    // まとめたものは、公開の前の照合（両 CPU の zip・checksum）をそのまま通る
    const combined = path.join(dir, 'combined'); await fs.mkdir(combined);
    for (const name of await fs.readdir(merged)) await fs.copyFile(path.join(merged, name), path.join(combined, name));
    await fs.writeFile(path.join(combined, names[0]), names[0]);
    await fs.writeFile(path.join(combined, 'latest.yml'), stringify({ version: '0.1.0-beta.1', files: [entry(names[0])] }));
    await prepareArtifacts(combined, '0.1.0-beta.1', 100, null, 'all');
    t.ok('Merged macOS assets pass the release integrity check with Windows', JSON.parse(await fs.readFile(path.join(combined, 'RELEASE-PLATFORMS.json'), 'utf8')).platforms === 'all');
    await rejects('Merge refuses a missing CPU', () => mergeMacReleases(path.join(dir, 'm1'), '0.1.0-beta.1', [x64Build]));
    await rejects('Merge refuses the same CPU twice', async () => mergeMacReleases(path.join(dir, 'm2'), '0.1.0-beta.1', [x64Build, await macBuild('x64')]));
    await rejects('Merge refuses a build of another version', async () => mergeMacReleases(path.join(dir, 'm3'), '0.1.0-beta.1', [x64Build, await macBuild('arm64', { version: '0.1.0-beta.2' })]));
    await rejects('Merge refuses a tampered package', async () => mergeMacReleases(path.join(dir, 'm4'), '0.1.0-beta.1', [x64Build, await macBuild('arm64', { tamper: true })]));
    await rejects('Merge refuses a feed that mixes CPUs', async () => mergeMacReleases(path.join(dir, 'm5'), '0.1.0-beta.1', [x64Build, await macBuild('arm64', { files: ['Pleiad-0.1.0-beta.1-mac-arm64.zip', 'Pleiad-0.1.0-beta.1-mac-x64.dmg'] })]));
    await rejects('Merge refuses stray packages that are not in the feed', async () => mergeMacReleases(path.join(dir, 'm6'), '0.1.0-beta.1', [x64Build, await macBuild('arm64', { extra: ['Pleiad-0.1.0-beta.1-mac-x64.zip'] })]));
    await rejects('Merge refuses a feed without a ZIP', async () => mergeMacReleases(path.join(dir, 'm7'), '0.1.0-beta.1', [x64Build, await macBuild('arm64', { files: ['Pleiad-0.1.0-beta.1-mac-arm64.dmg'] })]));
    await rejects('Merge refuses a non-empty output', () => mergeMacReleases(merged, '0.1.0-beta.1', [x64Build, armBuild]));
    // α（docs/desktop-releases.md）: フィードは alpha.yml・alpha-mac.yml。β・安定版の利用者が読む latest*.yml を α の Release に作らない・載せない
    const ALPHA = '0.1.1-alpha.1';
    const [alphaX64, alphaArm] = [await macBuild('x64', { version: ALPHA, feed: 'alpha-mac.yml' }), await macBuild('arm64', { version: ALPHA, feed: 'alpha-mac.yml' })];
    const alphaMerged = path.join(dir, 'alpha-merged');
    await mergeMacReleases(alphaMerged, ALPHA, [alphaArm, alphaX64]);
    const alphaMergedNames = await fs.readdir(alphaMerged);
    t.ok('α: macOS feeds merge into alpha-mac.yml and no latest-mac.yml is written', alphaMergedNames.includes('alpha-mac.yml') && !alphaMergedNames.includes('latest-mac.yml')
      && parse(await fs.readFile(path.join(alphaMerged, 'alpha-mac.yml'), 'utf8')).files.length === 4, alphaMergedNames.join());
    await rejects('α: merge refuses CPU builds that only carry latest-mac.yml', async () => mergeMacReleases(path.join(dir, 'm8'), ALPHA, [await macBuild('x64', { version: ALPHA }), await macBuild('arm64', { version: ALPHA })]));
    const alphaAssets = path.join(dir, 'alpha-assets'); await fs.mkdir(alphaAssets);
    for (const name of alphaMergedNames) await fs.copyFile(path.join(alphaMerged, name), path.join(alphaAssets, name));
    await fs.writeFile(path.join(alphaAssets, names[0]), names[0]);
    await fs.writeFile(path.join(alphaAssets, 'alpha.yml'), stringify({ version: ALPHA, files: [entry(names[0])] }));
    await prepareArtifacts(alphaAssets, ALPHA, 100, 'α notes', 'all');
    t.ok('α: release integrity check reads alpha.yml and alpha-mac.yml', (await Promise.all(['alpha.yml', 'alpha-mac.yml'].map(async n => parse(await fs.readFile(path.join(alphaAssets, n), 'utf8'))))).every(m => m.version === ALPHA && m.stagingPercentage === 100 && m.releaseNotes === 'α notes'));
    await fs.writeFile(path.join(alphaAssets, 'latest.yml'), stringify({ version: ALPHA, files: [entry(names[0])] }));
    await rejects('α: a latest.yml next to the α assets stops publication (β and stable users would read it)', () => prepareArtifacts(alphaAssets, ALPHA, 100));
    await fs.rm(path.join(alphaAssets, 'latest.yml'));
    await fs.rm(path.join(alphaAssets, 'alpha.yml'));
    await rejects('α: a missing alpha.yml stops publication', () => prepareArtifacts(alphaAssets, ALPHA, 100));
    await fs.writeFile(path.join(combined, 'alpha-mac.yml'), 'stray');
    await rejects('β: an alpha-mac.yml next to the β assets stops publication', () => prepareArtifacts(combined, '0.1.0-beta.1', 100));
    await generateReleaseInfo();
    const pkg = JSON.parse(await fs.readFile(new URL('../../package.json', import.meta.url), 'utf8'));
    const info = JSON.parse(await fs.readFile(new URL('../../web/release-info.json', import.meta.url), 'utf8'));
    t.ok('Package and visible version share a source', pkg.version === info.version && info.releases.some(r => r.version === pkg.version));
    const ordered = ['0.1.0-beta.9', '0.2.0', '0.1.0', '0.10.0', '0.1.0-beta.74', '0.2.0-beta.1', '0.1.1'].sort((a, b) => compareVersions(b, a));
    t.ok('Release history is newest first in semver order', ordered.join() === '0.10.0,0.2.0,0.2.0-beta.1,0.1.1,0.1.0,0.1.0-beta.74,0.1.0-beta.9');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
