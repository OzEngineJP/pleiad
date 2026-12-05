// α 版の配布（docs/desktop-releases.md「α 版」）: 版の種類とタグ・フィードの名前（desktop/release-channel.cjs）、
// 自前の provider（desktop/update-auth.cjs）のチャンネルごとの Release の選び方、α を外したときに前の版へ戻らないこと。
// β・安定版の利用者は、α の版番号が新しく見えても α を選ばない（公開済みの版と同じタグの読み方で示す）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stringify } from 'yaml';

const require = createRequire(import.meta.url);
const channel = require('../../desktop/release-channel.cjs');
const { releaseKind, releaseTag, versionOfTag, feedName, feedFile, feedFiles, builderChannel } = channel;
const { prepareUpdateCheck, newestRelease, notesBetween } = require('../../desktop/update-auth.cjs');
const { Updates, defaultChannel } = require('../../desktop/updates.cjs');
const { AppUpdater } = require('electron-updater/out/AppUpdater.js');
const { PrivateGitHubProvider } = require('electron-updater/out/providers/PrivateGitHubProvider.js');
const semver = require(require.resolve('semver', { paths: [path.dirname(require.resolve('electron-updater/package.json'))] }));

export const name = 'alpha-channel';
export const title = 'α 版の配布: タグとフィードの名前・チャンネルごとの Release の選び方（β は α を選ばない）・α を外しても前の版に戻らない';

const OWNER = 'example', REPO = 'pleiad';
const asset = (tag, file) => ({ name: file, url: `https://api.github.com/assets/${tag}/${file}`, browser_download_url: `https://github.com/${OWNER}/${REPO}/releases/download/${tag}/${file}` });
/** GitHub の Release の代役。α の Release は alpha*.yml だけを持つ（latest*.yml は持たない） */
const release = (version, { tag = releaseTag(version), prerelease = version.includes('-'), draft = false, feeds = feedFiles(releaseKind(version) ?? 'stable'), body } = {}) => ({
  tag_name: tag, prerelease, draft, name: `Pleiad ${version}`, body: body ?? `# Pleiad ${version}\n2026-12-01 · ${version} の題\n\n- 変更`,
  assets: [...feeds, 'Pleiad.exe'].map(file => asset(tag, file)),
});

export default async function (t) {
  // ---- 版の種類・タグ・フィードの名前（1 か所で決める）
  t.ok('Versions are classified as stable, beta or alpha', releaseKind('0.49.0') === 'stable' && releaseKind('0.49.0-beta.4') === 'beta'
    && releaseKind('0.49.1-alpha.2') === 'alpha' && releaseKind('0.49.0-rc.1') === null && releaseKind('v0.49.0') === null);
  t.ok('Alpha releases are tagged alpha-v and others v', releaseTag('0.49.1-alpha.2') === 'alpha-v0.49.1-alpha.2' && releaseTag('0.49.0-beta.4') === 'v0.49.0-beta.4' && releaseTag('0.49.0') === 'v0.49.0');
  t.ok('A tag only reads back as a version when its prefix matches the kind', versionOfTag('alpha-v0.49.1-alpha.2') === '0.49.1-alpha.2' && versionOfTag('v0.49.0-beta.4') === '0.49.0-beta.4'
    && versionOfTag('v0.49.1-alpha.2') === null && versionOfTag('alpha-v0.49.0-beta.4') === null && versionOfTag('alpha-v0.49.0') === null);
  t.ok('Alpha tags are not semver, so the version filter of every shipped build skips them', semver.valid('alpha-v0.49.1-alpha.2'.replace(/^v/, '')) === null);
  t.ok('Alpha builds publish alpha.yml and alpha-mac.yml, beta and stable keep latest.yml and latest-mac.yml',
    JSON.stringify(feedFiles('alpha')) === '["alpha.yml","alpha-mac.yml"]' && JSON.stringify(feedFiles('beta')) === '["latest.yml","latest-mac.yml"]'
    && JSON.stringify(feedFiles('stable')) === '["latest.yml","latest-mac.yml"]' && builderChannel('alpha') === 'alpha' && builderChannel('beta') === 'latest');
  t.ok('Linux feed names follow electron-updater (arch suffix only off x64)', feedFile({ kind: 'stable', platform: 'linux', arch: 'x64' }) === 'latest-linux.yml'
    && feedFile({ kind: 'alpha', platform: 'linux', arch: 'arm64' }) === 'alpha-linux-arm64.yml');
  const real = new AppUpdater(undefined, { version: '0.49.0-beta.4', userDataPath: os.tmpdir(), whenReady: async () => {} });
  real.logger = null;
  t.ok('The beta and stable feed names equal what electron-updater asks for by default', ['win32', 'darwin', 'linux'].every(platform =>
    feedName({ kind: 'stable', platform, arch: process.env.TEST_UPDATER_ARCH || process.arch }) === new PrivateGitHubProvider({ owner: OWNER, repo: REPO }, real, null, { platform, executor: { request: async () => '' } }).getDefaultChannelName()));
  t.ok('Alpha numbering sits above the beta it branched from and below the next beta', ['0.49.0-beta.4', '0.49.1-alpha.1', '0.49.1-alpha.2', '0.49.1-alpha.10', '0.49.1-beta.1', '0.49.1']
    .every((version, i, list) => i === 0 || semver.gt(version, list[i - 1])));
  t.ok('An unknown kind is rejected', (() => { try { feedFile({ kind: 'nightly', platform: 'win32' }); return false; } catch { return true; } })());

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-alpha-channel-'));
  try {
    // ---- 自前の provider（配布の更新の確認と同じもの）
    const configFile = path.join(dir, 'app-update.yml');
    await fs.writeFile(configFile, stringify({ provider: 'github', owner: OWNER, repo: REPO, private: true, channel: 'latest' }));
    let feed;
    await prepareUpdateCheck({ setFeedURL(value) { feed = value; } }, configFile, { env: {}, platform: 'linux', run: async () => { throw new Error('no gh'); } });
    const updater = new AppUpdater(undefined, { version: '0.49.0-beta.4', userDataPath: dir, whenReady: async () => {} });
    updater.logger = null;
    const updates = new Updates({ updater, version: '0.49.0-beta.4', file: path.join(dir, 'updates.json'), enabled: true, install() {} });
    await updates.init();

    const requested = [];
    const provider = (list, { platform = 'win32', latest = list.find(r => !r.prerelease && !r.draft) } = {}) => new feed.updateProvider(feed, updater, { platform, executor: { request: async options => {
      requested.push(options.path);
      if (options.path.endsWith('/releases/latest')) return JSON.stringify(latest);
      if (options.path.includes('/releases?')) return JSON.stringify(list);
      const [, tag, file] = /\/assets\/([^/]+)\/([^/]+)$/.exec(options.path);
      return stringify({ version: versionOfTag(tag), files: [{ url: 'Pleiad.exe', sha512: 'hash', size: 1 }], path: 'Pleiad.exe', sha512: 'hash', file });
    } } });
    const check = async (list, options) => {
      requested.length = 0;
      const result = await provider(list, options).getLatestVersion();
      return { version: result.version, feed: result.file, notes: (result.plyReleases ?? []).map(r => r.version), requested: [...requested] };
    };
    // GitHub の一覧はタグ名の文字列順に近い。α の版は β より新しく見える（0.49.1-alpha.* > 0.49.0-beta.4）
    const list = [
      release('0.49.1-alpha.11', { draft: true }),
      release('0.49.1-alpha.10'),
      release('0.49.1-alpha.2'),
      release('0.49.0-beta.4'),
      release('0.49.0-beta.3'),
      release('0.48.0'),
    ];

    // β の利用者
    t.ok('A beta install starts on the beta channel', updates.state.channel === 'beta' && updater.channel === 'beta' && updater.allowPrerelease === true && updater.allowDowngrade === false);
    t.ok('The beta selection (same tag filter as every shipped build) never picks alpha', newestRelease(list, semver).tag_name === 'v0.49.0-beta.4');
    const beta = await check(list);
    t.ok('Beta users get the newest beta even when an alpha looks newer, through latest.yml', beta.version === '0.49.0-beta.4' && beta.feed === 'latest.yml');
    t.ok('Beta users never fetch anything from an alpha release', beta.requested.every(p => !p.includes('alpha')));
    const mistagged = [release('0.49.2-alpha.1', { tag: 'v0.49.2-alpha.1', feeds: ['latest.yml', 'latest-mac.yml'] }), ...list];
    t.ok('An alpha version published under a v tag by mistake is still not offered to beta users', (await check(mistagged)).version === '0.49.0-beta.4');
    t.ok('Beta notes skip alpha releases', notesBetween(list, '0.49.0-beta.3', '0.49.0-beta.4', semver).map(r => r.version).join() === '0.49.0-beta.4'
      && notesBetween([...list, release('0.49.1-beta.1')], '0.49.0-beta.4', '0.49.1-beta.1', semver).every(r => releaseKind(r.version) !== 'alpha'));

    // 安定版の利用者
    await updates.command('preferences', { channel: 'stable' });
    const stable = await check(list);
    t.ok('Stable users read /releases/latest and latest.yml', stable.version === '0.48.0' && stable.feed === 'latest.yml' && stable.requested.some(p => p.endsWith('/releases/latest')));

    // α の利用者
    await updates.command('preferences', { channel: 'alpha' });
    t.ok('The alpha channel marks the updater and keeps prereleases on without downgrades', updater.channel === 'alpha' && updater.allowPrerelease === true && updater.allowDowngrade === false
      && JSON.parse(await fs.readFile(path.join(dir, 'updates.json'), 'utf8')).channel === 'alpha');
    const alpha = await check(list);
    t.ok('Alpha users get the newest alpha by version (alpha.10 over alpha.2), skipping drafts, through alpha.yml', alpha.version === '0.49.1-alpha.10' && alpha.feed === 'alpha.yml');
    t.ok('Alpha notes include the alpha releases in between', alpha.notes.join() === '0.49.1-alpha.10,0.49.1-alpha.2');
    const mac = await check(list, { platform: 'darwin' });
    t.ok('Alpha users on Mac read alpha-mac.yml', mac.version === '0.49.1-alpha.10' && mac.feed === 'alpha-mac.yml');
    const withBeta = [release('0.49.1-beta.1'), ...list];
    const after = await check(withBeta);
    t.ok('Alpha users also get a newer beta, through latest.yml', after.version === '0.49.1-beta.1' && after.feed === 'latest.yml');
    t.ok('Alpha users ignore an alpha version under a v tag', (await check(mistagged)).version === '0.49.1-alpha.10');
    const noFeed = [release('0.49.1-alpha.12', { feeds: [] }), ...list];
    t.ok('A release without its feed file stops the check instead of installing anything', await provider(noFeed).getLatestVersion().then(() => null, e => e.code) === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND');
    // α の Release は latest*.yml を持たないので、もし β・安定版の provider の手に渡っても、読むフィードが無く何も入らない
    const stray = provider(list);
    stray.picked = list[1];
    t.ok('An alpha release carries no feed a beta or stable build would read', !list[1].assets.some(a => a.name.startsWith('latest'))
      && feedName({ kind: 'stable', platform: 'win32' }) === 'latest' && stray.getDefaultChannelName() === 'alpha');
    // 一覧の取り直しを壊していないこと（provider は 1 回の確認ごとに Release を選び直す）
    const reused = provider(list);
    const first = await reused.getLatestVersion();
    updater.allowPrerelease = false;
    const second = await reused.getLatestVersion();
    updater.allowPrerelease = true;
    t.ok('Each check picks its release afresh', first.version === '0.49.1-alpha.10' && second.version === '0.48.0' && reused.picked === null);

    // ---- α を外す: 前の版には戻らない
    const alphaUpdater = new AppUpdater(undefined, { version: '0.49.1-alpha.3', userDataPath: dir, whenReady: async () => {} });
    alphaUpdater.logger = null;
    alphaUpdater.stagingUserIdPromise = { value: Promise.resolve('00000000-0000-4000-8000-000080000000') };
    const alphaFile = path.join(dir, 'alpha-updates.json');
    const onAlpha = new Updates({ updater: alphaUpdater, version: '0.49.1-alpha.3', file: alphaFile, enabled: true, install() {} });
    await onAlpha.init();
    t.ok('An alpha install starts on the alpha channel', defaultChannel('0.49.1-alpha.3') === 'alpha' && onAlpha.state.channel === 'alpha' && alphaUpdater.channel === 'alpha');
    await onAlpha.command('preferences', { channel: 'beta' });
    t.ok('Leaving alpha keeps prereleases and never allows downgrades', alphaUpdater.channel === 'beta' && alphaUpdater.allowPrerelease === true && alphaUpdater.allowDowngrade === false);
    t.ok('After leaving alpha an older beta is not installed', !await alphaUpdater.isUpdateAvailable({ version: '0.49.0-beta.5' }));
    t.ok('After leaving alpha the same version is not reinstalled', !await alphaUpdater.isUpdateAvailable({ version: '0.49.1-alpha.3' }));
    t.ok('After leaving alpha the first newer beta is installed', await alphaUpdater.isUpdateAvailable({ version: '0.49.1-beta.1' }));
    await onAlpha.command('preferences', { channel: 'stable' });
    t.ok('Going to stable from alpha also never downgrades', alphaUpdater.allowDowngrade === false && !await alphaUpdater.isUpdateAvailable({ version: '0.49.0' })
      && await alphaUpdater.isUpdateAvailable({ version: '0.49.1' }));
    const leftNotes = notesBetween([release('0.49.1-beta.1'), ...list], '0.49.1-alpha.3', '0.49.1-beta.1', semver);
    t.ok('The first beta after alpha lists only itself as new', leftNotes.map(r => r.version).join() === '0.49.1-beta.1');

    // ---- 保存した alpha を読む・前の版が読んでも壊れない
    await fs.writeFile(alphaFile, JSON.stringify({ channel: 'alpha', lastVersion: '0.49.0-beta.4' }));
    const reread = new Updates({ updater: alphaUpdater, version: '0.49.1-alpha.3', file: alphaFile, enabled: true, install() {} });
    await reread.init();
    t.ok('A saved alpha channel is read back', reread.state.channel === 'alpha' && alphaUpdater.channel === 'alpha' && alphaUpdater.allowDowngrade === false);
    // 前の版が読む欄（lastVersion・previousVersion と、前の版が書いた autoCheck など）は α でもそのまま残す
    await fs.writeFile(alphaFile, JSON.stringify({ channel: 'beta', lastVersion: '0.49.0-beta.4', autoCheck: false }));
    const kept = new Updates({ updater: alphaUpdater, version: '0.49.1-alpha.3', file: alphaFile, enabled: true, install() {} });
    await kept.init();
    await kept.command('preferences', { channel: 'alpha' });
    const written = JSON.parse(await fs.readFile(alphaFile, 'utf8'));
    t.ok('Choosing alpha keeps the fields older versions read', written.channel === 'alpha' && written.lastVersion === '0.49.1-alpha.3'
      && written.previousVersion === '0.49.0-beta.4' && written.autoCheck === false);
    t.ok('An unknown channel is refused', await kept.command('preferences', { channel: 'nightly' }).then(() => false, () => true) && kept.state.channel === 'alpha');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
