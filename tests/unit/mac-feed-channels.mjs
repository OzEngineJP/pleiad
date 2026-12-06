// mac の feed のファイル名を決める唯一の場所（desktop/mac-feeds.cjs）と、channel（latest・alpha・beta…）ごとの配布の守り。
// 守るもの: 旧い id の版が読む feed（latest-mac.yml・<channel>-mac.yml）には、どの channel でも新しい id の版を載せない（版 N のまま）。
// 実際の GitHub は使わない（download は一時のフォルダーから写す身代わり）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { MAC_BRIDGE_VERSION, NEW_BUNDLE_ID, NEW_FEED, OLD_FEED, assertFrozenOldFeed, macFeedNames, macFeedsIn, classifyMacFeed } from '../../scripts/mac-bridge-release.mjs';
import { mergeMacReleases } from '../../scripts/release-mac-merge.mjs';
import { prepareArtifacts } from '../../scripts/release-artifacts.mjs';
import { verifyPublished } from '../../scripts/release-feed.mjs';
import { probeFeedFiles } from '../lib/mac-feed-probe.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { NEW_ID_MAC_CHANNEL } = require('../../desktop/update-auth.cjs');
const feeds = require('../../desktop/mac-feeds.cjs');
const bridgeModule = require('../../desktop/mac-bridge.cjs');

export const name = 'mac-feed-channels';
export const title = 'mac の feed の名前は 1 か所の関数で決まり、どの channel でも旧い id の feed は版 N のまま（新しい id の版を載せない）';

const sha512 = bytes => crypto.createHash('sha512').update(bytes).digest('base64');
const CHANNELS = ['latest', 'alpha', 'beta', 'nightly2'];
const NEW = '0.50.0-beta.1';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-feed-channels-'));
  const rejects = async (label, action, pattern) => {
    try { await action(); t.ok(label, false); } catch (error) { t.ok(label, pattern ? pattern.test(String(error?.message)) : true); }
  };
  try {
    // ---- 名前の決まり ----
    t.ok('既定の channel: pleiad-mac.yml と latest-mac.yml（今までの名前のまま）', macFeedNames().newFeed === 'pleiad-mac.yml' && macFeedNames().oldFeed === 'latest-mac.yml'
      && NEW_FEED === 'pleiad-mac.yml' && OLD_FEED === 'latest-mac.yml' && feeds.DEFAULT_CHANNEL === 'latest');
    t.ok('ほかの channel: pleiad-<channel>-mac.yml と <channel>-mac.yml', macFeedNames('alpha').newFeed === 'pleiad-alpha-mac.yml' && macFeedNames('alpha').oldFeed === 'alpha-mac.yml'
      && macFeedNames('beta').newFeed === 'pleiad-beta-mac.yml' && macFeedNames('beta').oldFeed === 'beta-mac.yml');
    t.ok('electron-updater に渡す channel 名は新しい feed の `.yml` を除いた物', CHANNELS.every(channel => `${macFeedNames(channel).newChannelName}.yml` === macFeedNames(channel).newFeed));
    t.ok('channel ごとに 4 つの名前は重ならない', new Set(CHANNELS.flatMap(channel => [macFeedNames(channel).newFeed, macFeedNames(channel).oldFeed])).size === CHANNELS.length * 2);
    for (const bad of ['', 'Alpha', 'a-b', 'a/b', '../x', 'pleiad', '1a', 5, null]) {
      await rejects(`使えない channel は止まる: ${JSON.stringify(bad)}`, async () => macFeedNames(bad), /Invalid update channel/);
    }
    t.ok('名前から種類と channel が引ける（往復する）', CHANNELS.every(channel => {
      const names = macFeedNames(channel);
      const added = classifyMacFeed(names.newFeed); const legacy = classifyMacFeed(names.oldFeed);
      return added?.kind === 'new' && added.channel === channel && legacy?.kind === 'old' && legacy.channel === channel;
    }));
    t.ok('pleiad-mac.yml は新しい id の feed（channel 名 pleiad の旧い feed とは見なさない）', classifyMacFeed('pleiad-mac.yml')?.kind === 'new');
    t.ok('feed でない名前・既定の channel を名前に出した形は null', ['latest.yml', 'pleiad-latest-mac.yml', 'x.zip', 'a-b-mac.yml', 'Alpha-mac.yml', '', 'latest-mac.yml.blockmap'].every(n => classifyMacFeed(n) === null) && classifyMacFeed(5) === null);
    t.ok('配布物の一覧から channel ごとに集める（既定が先）', JSON.stringify(macFeedsIn(['alpha-mac.yml', 'pleiad-alpha-mac.yml', 'latest-mac.yml', 'a.zip', 'beta-mac.yml']).map(f => [f.channel, f.hasOld, f.hasNew]))
      === JSON.stringify([['latest', true, false], ['alpha', true, true], ['beta', true, false]]));

    // アプリの側（desktop）が、同じ名前を使っている
    t.ok('アプリの入口の名前は同じ関数の物（update-auth・mac-bridge）', NEW_ID_MAC_CHANNEL === macFeedNames().newChannelName && bridgeModule.FEED_NAME === macFeedNames().newFeed);

    // feed の名前をほかの場所へ書き写さない（書き写すと channel を足すとき直し漏れる）
    const sources = ['scripts/mac-bridge-release.mjs', 'scripts/release-mac-merge.mjs', 'scripts/release-artifacts.mjs', 'scripts/release-feed.mjs', 'desktop/update-auth.cjs', 'desktop/mac-bridge.cjs'];
    for (const file of sources) {
      const text = await fs.readFile(path.join(ROOT, file), 'utf8');
      t.ok(`${file} に feed の名前の文字列が無い（macFeedNames を使う）`, !/['"`](?:pleiad|latest|alpha|beta)(?:-[a-z0-9]+)?-mac\.yml/.test(text));
    }

    // ---- channel ごとの組み立て・検査 ----
    const build = async (channel, arch, version = NEW) => {
      const out = path.join(dir, `build-${channel}-${arch}-${crypto.randomUUID()}`); await fs.mkdir(out);
      const files = [`Pleiad-${version}-mac-${arch}.zip`, `Pleiad-${version}-mac-${arch}.dmg`];
      for (const file of [...files, ...files.map(f => `${f}.blockmap`)]) await fs.writeFile(path.join(out, file), `${file}\n`);
      await fs.writeFile(path.join(out, macFeedNames(channel).oldFeed), stringify({ version, files: files.map(url => ({ url, sha512: sha512(`${url}\n`), size: url.length + 1 })), path: files[0], sha512: sha512(`${files[0]}\n`) }));
      return out;
    };
    // 版 N の Release（既定の channel だけで公開された。本物と同じく feed には zip・dmg の両方があり、落とす資産は zip だけ）の身代わり
    const bridge = path.join(dir, 'bridge'); await fs.mkdir(bridge);
    const bridgeFiles = [];
    for (const arch of ['x64', 'arm64']) {
      const url = `Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.zip`;
      await fs.writeFile(path.join(bridge, url), `bridge zip ${arch}`);
      bridgeFiles.push({ url, sha512: sha512(`bridge zip ${arch}`), size: 1 });
      bridgeFiles.push({ url: `Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.dmg`, sha512: sha512(`bridge dmg ${arch}`), size: 2 });
    }
    await fs.writeFile(path.join(bridge, OLD_FEED), stringify({ version: MAC_BRIDGE_VERSION, files: bridgeFiles, path: bridgeFiles[0].url, sha512: bridgeFiles[0].sha512 }));
    const download = async (tag, target) => { for (const file of await fs.readdir(bridge)) await fs.copyFile(path.join(bridge, file), path.join(target, file)); };

    const mergedByChannel = new Map();
    for (const channel of CHANNELS) {
      const { oldFeed, newFeed } = macFeedNames(channel);
      const output = path.join(dir, `merged-${channel}`);
      await mergeMacReleases(output, NEW, [await build(channel, 'arm64'), await build(channel, 'x64')], { download }, { channel });
      mergedByChannel.set(channel, output);
      const names = await fs.readdir(output);
      const added = parse(await fs.readFile(path.join(output, newFeed), 'utf8'));
      const legacy = parse(await fs.readFile(path.join(output, oldFeed), 'utf8'));
      t.ok(`${channel}: 新しい feed ${newFeed} は新しい版と bundleId を持つ`, added.version === NEW && added.bundleId === NEW_BUNDLE_ID);
      t.ok(`${channel}: 旧い id の feed ${oldFeed} は版 N のまま dmg 項目を除いた zip 2 件だけ（新しい版・bundleId・新しい zip を載せない）`, legacy.version === MAC_BRIDGE_VERSION && !('bundleId' in legacy)
        && legacy.files.map(f => f.url).join() === `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip,Pleiad-${MAC_BRIDGE_VERSION}-mac-arm64.zip` && !JSON.stringify(legacy).includes(NEW));
      t.ok(`${channel}: 旧い feed の検査（assertFrozenOldFeed）を通る`, (() => { try { assertFrozenOldFeed(legacy, oldFeed); return true; } catch { return false; } })());
      t.ok(`${channel}: 出力にある mac の feed はこの channel の 2 つだけ`, names.filter(n => classifyMacFeed(n)).sort().join() === [newFeed, oldFeed].sort().join());
    }
    t.ok('既定の channel でない出力に latest-mac.yml が紛れ込まない', !(await fs.readdir(mergedByChannel.get('nightly2'))).includes(OLD_FEED));

    // 旧い id の feed を壊す形は、どれも止まる
    const nfeed = parse(await fs.readFile(path.join(mergedByChannel.get('latest'), NEW_FEED), 'utf8'));
    const lfeed = parse(await fs.readFile(path.join(mergedByChannel.get('latest'), OLD_FEED), 'utf8'));
    const broken = {
      '新しい版の feed': nfeed,
      '版は N だが bundleId がある': { ...lfeed, bundleId: NEW_BUNDLE_ID },
      '版は N だが zip が新しい版': { ...lfeed, files: nfeed.files },
      'path が新しい版': { ...lfeed, path: nfeed.path },
      '版が無い': { ...lfeed, version: undefined },
      'files が空': { ...lfeed, files: [] },
    };
    for (const channel of CHANNELS) for (const [label, feed] of Object.entries(broken)) {
      await rejects(`assertFrozenOldFeed: ${macFeedNames(channel).oldFeed} が「${label}」なら止まる`, async () => assertFrozenOldFeed(feed, macFeedNames(channel).oldFeed), /Old-id update feed/);
    }
    await rejects('assertFrozenOldFeed: 新しい id の feed の名前には使えない', async () => assertFrozenOldFeed(lfeed, NEW_FEED), /not an old-id feed name/);

    // 公開前の検査（release-artifacts）と公開後の検査（release-feed）: 既定の channel と、ほかの channel（nightly2。α は版の種類として別に確かめる）を 1 つのリリースに載せる
    const combine = async channels => {
      const combined = path.join(dir, `combined-${channels.join('-')}-${crypto.randomUUID()}`); await fs.mkdir(combined);
      for (const channel of channels) for (const file of await fs.readdir(mergedByChannel.get(channel))) {
        try { await fs.copyFile(path.join(mergedByChannel.get(channel), file), path.join(combined, file), fs.constants.COPYFILE_EXCL); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      const exe = `Pleiad-${NEW}-win.exe`;
      await fs.writeFile(path.join(combined, exe), exe);
      await fs.writeFile(path.join(combined, 'latest.yml'), stringify({ version: NEW, files: [{ url: exe, sha512: sha512(exe) }] }));
      return combined;
    };
    const both = await combine(['latest', 'nightly2']);
    await prepareArtifacts(both, NEW, 100, 'notes', 'all');
    for (const channel of ['latest', 'nightly2']) {
      const { oldFeed, newFeed } = macFeedNames(channel);
      const legacy = parse(await fs.readFile(path.join(both, oldFeed), 'utf8'));
      const added = parse(await fs.readFile(path.join(both, newFeed), 'utf8'));
      t.ok(`公開前の検査: ${channel} は旧い feed が N のままでリリースノートが付かず、新しい feed にだけ付く`, legacy.version === MAC_BRIDGE_VERSION && !('releaseNotes' in legacy) && added.releaseNotes === 'notes');
    }
    for (const channel of ['latest', 'nightly2', 'beta']) {
      const bad = await combine(['latest', 'nightly2', 'beta']);
      const { oldFeed, newFeed } = macFeedNames(channel);
      await fs.copyFile(path.join(bad, newFeed), path.join(bad, oldFeed));
      await rejects(`公開前の検査: ${oldFeed} に新しい id の版を載せたら止まる（${channel}）`, () => prepareArtifacts(bad, NEW, 100, null, 'all'), new RegExp(`Invalid metadata: ${oldFeed.replace('.', '\\.')}`));
    }

    const published = async prepared => {
      const assets = []; const bodies = new Map(); let id = 1;
      for (const file of await fs.readdir(prepared)) {
        assets.push({ id, name: file });
        if (file.endsWith('.yml')) bodies.set(id, await fs.readFile(path.join(prepared, file), 'utf8'));
        id += 1;
      }
      return { assets, bodies };
    };
    const gh = ({ assets, bodies }) => args => {
      if (args[1].includes('/releases/tags/')) return JSON.stringify({ draft: false, tag_name: `v${NEW}`, prerelease: true, assets });
      return bodies.get(Number(/releases\/assets\/(\d+)/.exec(args[1])[1]));
    };
    const ok = verifyPublished({ gh: gh(await published(both)), repo: 'owner/repo', tag: `v${NEW}` });
    t.ok('公開後の検査: 既定と nightly2 の feed が全部通る', ok.manifests.sort().join() === ['nightly2-mac.yml', 'latest-mac.yml', 'latest.yml', 'pleiad-nightly2-mac.yml', 'pleiad-mac.yml'].sort().join());
    for (const channel of ['latest', 'nightly2']) {
      await rejects(`公開後の検査: ${macFeedNames(channel).oldFeed} が新しい id の版を指していたら止まる`, async () => {
        const state = await published(both);
        const old = state.assets.find(a => a.name === macFeedNames(channel).oldFeed).id;
        state.bodies.set(old, state.bodies.get(state.assets.find(a => a.name === macFeedNames(channel).newFeed).id));
        verifyPublished({ gh: gh(state), repo: 'owner/repo', tag: `v${NEW}` });
      }, /inconsistent/);
    }

    // ---- 旧い id のまま α を入れている人: β・安定版の新しい id の版へ、版を下げる入れ替えをしない ----
    // 橋（desktop/mac-bridge.cjs の offerFor）は「配布先の版 > 今の版」のときだけ入る。α は β・安定版より新しい番号（X.Y.(Z+1)-alpha.N）なので断る
    const bridgeConfig = { bundleId: NEW_BUNDLE_ID };
    const offerAt = (currentVersion, feedVersion) => bridgeModule.offerFor({ feed: { bundleId: NEW_BUNDLE_ID, version: feedVersion }, selfBundleId: 'jp.example.old', config: bridgeConfig, currentVersion });
    t.ok('旧い id の α（0.50.1-alpha.3）は、新しい id の β（0.50.0-beta.4）・安定版（0.50.0）へ下げて入れ替えない', offerAt('0.50.1-alpha.3', '0.50.0-beta.4') === null && offerAt('0.50.1-alpha.3', '0.50.0') === null);
    t.ok('同じ版へも入れ替えない（上がるときだけ）', offerAt('0.50.0', '0.50.0') === null && offerAt('0.50.1-alpha.3', '0.50.1-alpha.3') === null);
    t.ok('配布先の版が今より新しければ、α からでも入る（版が上がる）', offerAt('0.50.1-alpha.3', '0.50.1')?.version === '0.50.1' && offerAt('0.49.0-beta.2', '0.50.0-beta.1')?.version === '0.50.0-beta.1');

    // 新しい id の α の入口（pleiad-alpha-mac.yml）を橋の取り口が見る（channel を渡したとき）
    const bridgeFetch = async channel => {
      const asked = [];
      const fetchFn = async (url) => {
        asked.push(String(url));
        if (String(url).endsWith('/releases/latest')) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ assets: ['pleiad-mac.yml', 'pleiad-alpha-mac.yml'].map(name => ({ name, browser_download_url: `https://example.test/dl/${name}` })) }) };
        return { ok: true, status: 200, text: async () => `from ${String(url).split('/').pop()}` };
      };
      const found = await require('../../desktop/update-auth.cjs').fetchBridgeFeed({ config: { owner: 'example', repo: 'releases' }, token: null, allowPrerelease: false, channel, fetchFn, cache: new Map() });
      return found?.text;
    };
    t.ok('橋の取り口: 既定は pleiad-mac.yml、alpha は pleiad-alpha-mac.yml を取る', await bridgeFetch() === 'from pleiad-mac.yml' && await bridgeFetch('alpha') === 'from pleiad-alpha-mac.yml');

    // 橋の取り口（α を受け取る利用者）: α の Release（タグ alpha-v…）の pleiad-alpha-mac.yml を取る。α を知らない読み方では alpha-v のタグを選ばない
    const bridgeFetchKind = async ({ alpha, tags }) => {
      const asked = [];
      const fetchFn = async (url) => {
        asked.push(String(url));
        if (String(url).includes('/releases?') || String(url).endsWith('/releases')) {
          return { ok: true, status: 200, headers: { get: () => null }, json: async () => tags.map(tag => ({ tag_name: tag, draft: false, prerelease: true, assets: ['pleiad-mac.yml', 'pleiad-alpha-mac.yml', 'alpha-mac.yml'].map(name => ({ name, browser_download_url: `https://example.test/${tag}/${name}` })) })) };
        }
        return { ok: true, status: 200, text: async () => `from ${String(url).replace('https://example.test/', '')}` };
      };
      const found = await require('../../desktop/update-auth.cjs').fetchBridgeFeed({ config: { owner: 'example', repo: 'releases' }, token: 'token', allowPrerelease: true, alpha, fetchFn, cache: new Map() });
      return found?.text ?? null;
    };
    t.ok('橋の取り口（α を受け取る）: α の Release の pleiad-alpha-mac.yml を取る', await bridgeFetchKind({ alpha: true, tags: ['alpha-v0.50.1-alpha.2'] }) === 'from alpha-v0.50.1-alpha.2/pleiad-alpha-mac.yml');
    t.ok('橋の取り口（α を受け取る）: β の Release が最新なら pleiad-mac.yml', await bridgeFetchKind({ alpha: true, tags: ['v0.60.0-beta.1', 'alpha-v0.50.1-alpha.2'] }) === 'from v0.60.0-beta.1/pleiad-mac.yml');
    t.ok('橋の取り口（α を知らない）: alpha-v のタグは選ばない', await bridgeFetchKind({ alpha: false, tags: ['alpha-v0.50.1-alpha.2'] }) === null);

    // feedName（desktop/release-channel.cjs）は mac の名前を macFeedNames から決める（名前を書き写さない）
    const releaseChannel = require('../../desktop/release-channel.cjs');
    for (const kind of releaseChannel.KINDS) {
      const base = releaseChannel.builderChannel(kind);
      const names = macFeedNames(base);
      t.ok(`feedName(${kind}): 旧い id の mac は ${names.oldFeed}、新しい id の mac は ${names.newFeed}（macFeedNames と一致）`,
        `${releaseChannel.feedName({ kind, platform: 'darwin' })}.yml` === names.oldFeed
        && `${releaseChannel.feedName({ kind, platform: 'darwin', identity: 'new' })}.yml` === names.newFeed
        && releaseChannel.feedFile({ kind, platform: 'darwin' }) === names.oldFeed && releaseChannel.newIdFeedFile(kind) === names.newFeed
        && releaseChannel.allFeedFiles(kind).includes(names.newFeed) && releaseChannel.allFeedFiles(kind).includes(names.oldFeed));
    }
    t.ok('feedName: α は alpha-mac.yml（旧い id）と pleiad-alpha-mac.yml（新しい id）、β・安定版は latest-mac.yml と pleiad-mac.yml',
      releaseChannel.feedFile({ kind: 'alpha', platform: 'darwin' }) === 'alpha-mac.yml' && releaseChannel.newIdFeedFile('alpha') === 'pleiad-alpha-mac.yml'
      && ['stable', 'beta'].every(kind => releaseChannel.feedFile({ kind, platform: 'darwin' }) === 'latest-mac.yml' && releaseChannel.newIdFeedFile(kind) === 'pleiad-mac.yml'));
    await rejects('feedName: 使えない identity は止まる', async () => releaseChannel.feedName({ kind: 'stable', platform: 'darwin', identity: 'x' }), /Unsupported app identity/);
    t.ok('feedName: mac 以外は identity に関わらず今までの名前（latest.yml・alpha.yml・latest-linux）', releaseChannel.feedName({ kind: 'stable', platform: 'win32', identity: 'new' }) === 'latest'
      && releaseChannel.feedName({ kind: 'alpha', platform: 'win32' }) === 'alpha' && releaseChannel.feedName({ kind: 'stable', platform: 'linux', arch: 'x64' }) === 'latest-linux');
    t.ok('旧い id の latest-mac.yml は α にも新しい id にも使われない（α の旧い id は alpha-mac.yml、新しい id は pleiad-*-mac.yml）',
      releaseChannel.feedFile({ kind: 'alpha', platform: 'darwin' }) !== OLD_FEED && releaseChannel.allFeedFiles('alpha').every(name => name !== OLD_FEED && name !== NEW_FEED));

    // ---- α の版（タグ alpha-v…）の Release: 組み立て・公開前・公開後の検査 ----
    const ALPHA = '0.50.1-alpha.2';
    const ALPHA_TAG = `alpha-v${ALPHA}`;
    const alphaOut = path.join(dir, 'merged-alpha-kind');
    await mergeMacReleases(alphaOut, ALPHA, [await build('alpha', 'arm64', ALPHA), await build('alpha', 'x64', ALPHA)], { download });
    const alphaNames = await fs.readdir(alphaOut);
    const alphaNew = parse(await fs.readFile(path.join(alphaOut, 'pleiad-alpha-mac.yml'), 'utf8'));
    const alphaOld = parse(await fs.readFile(path.join(alphaOut, 'alpha-mac.yml'), 'utf8'));
    t.ok('α の版: 新しい feed は pleiad-alpha-mac.yml（版・bundleId あり）、旧い feed は alpha-mac.yml で N の zip 2 件のみ（dmg を除く）', alphaNew.version === ALPHA && alphaNew.bundleId === NEW_BUNDLE_ID
      && alphaOld.version === MAC_BRIDGE_VERSION && !('bundleId' in alphaOld) && !JSON.stringify(alphaOld).includes(ALPHA)
      && alphaOld.files.map(f => f.url).join() === `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip,Pleiad-${MAC_BRIDGE_VERSION}-mac-arm64.zip`
      && !alphaNames.some(n => n.startsWith(`Pleiad-${MAC_BRIDGE_VERSION}-`) && n.endsWith('.dmg')));
    t.ok('α の版: 出力に latest-mac.yml・pleiad-mac.yml を作らない', !alphaNames.includes(OLD_FEED) && !alphaNames.includes(NEW_FEED));
    const alphaRelease = async () => {
      const copy = path.join(dir, `alpha-release-${crypto.randomUUID()}`); await fs.mkdir(copy);
      for (const file of alphaNames) await fs.copyFile(path.join(alphaOut, file), path.join(copy, file));
      const exe = `Pleiad-${ALPHA}-win.exe`;
      await fs.writeFile(path.join(copy, exe), exe);
      await fs.writeFile(path.join(copy, 'alpha.yml'), stringify({ version: ALPHA, files: [{ url: exe, sha512: sha512(exe) }] }));
      return copy;
    };
    const alphaDir = await alphaRelease();
    await prepareArtifacts(alphaDir, ALPHA, 100, 'notes', 'all');
    t.ok('α の版: 公開前の検査を通り、旧い feed にリリースノートが付かない', !('releaseNotes' in parse(await fs.readFile(path.join(alphaDir, 'alpha-mac.yml'), 'utf8')))
      && parse(await fs.readFile(path.join(alphaDir, 'pleiad-alpha-mac.yml'), 'utf8')).releaseNotes === 'notes');
    const ghTag = (state, tag) => args => {
      if (args[1].includes('/releases/tags/')) return JSON.stringify({ draft: false, tag_name: tag, prerelease: true, assets: state.assets });
      return state.bodies.get(Number(/releases\/assets\/(\d+)/.exec(args[1])[1]));
    };
    const alphaState = await published(alphaDir);
    const alphaOk = verifyPublished({ gh: ghTag(alphaState, ALPHA_TAG), repo: 'owner/repo', tag: ALPHA_TAG });
    t.ok('α の版: 公開後の検査を通る（alpha.yml・alpha-mac.yml・pleiad-alpha-mac.yml）', alphaOk.manifests.sort().join() === ['alpha-mac.yml', 'alpha.yml', 'pleiad-alpha-mac.yml'].sort().join());
    await rejects('α の版: 旧い id の feed（alpha-mac.yml）に新しい版を載せたら公開前に止まる', async () => {
      const bad = await alphaRelease();
      await fs.copyFile(path.join(bad, 'pleiad-alpha-mac.yml'), path.join(bad, 'alpha-mac.yml'));
      await prepareArtifacts(bad, ALPHA, 100, null, 'all');
    }, /Invalid metadata: alpha-mac\.yml/);
    await rejects('α の版: 新しい feed が無ければ公開前に止まる', async () => {
      const bad = await alphaRelease(); await fs.rm(path.join(bad, 'pleiad-alpha-mac.yml'));
      await prepareArtifacts(bad, ALPHA, 100, null, 'all');
    }, /Missing macOS new-id update feed: pleiad-alpha-mac\.yml/);
    await rejects('α の版: latest.yml・latest-mac.yml が紛れ込んだら公開前に止まる', async () => {
      const bad = await alphaRelease(); await fs.copyFile(path.join(bad, 'alpha-mac.yml'), path.join(bad, OLD_FEED));
      await prepareArtifacts(bad, ALPHA, 100, null, 'all');
    }, /another kind|another channel|Update feeds of another/);
    await rejects('α の版: pleiad-mac.yml が紛れ込んだら公開前に止まる', async () => {
      const bad = await alphaRelease(); await fs.copyFile(path.join(bad, 'pleiad-alpha-mac.yml'), path.join(bad, NEW_FEED));
      await prepareArtifacts(bad, ALPHA, 100, null, 'all');
    }, /another kind|another channel|Update feeds of another/);
    await rejects('α の版: 公開後に latest-mac.yml が載っていたら止まる', async () => {
      const state = await published(await alphaRelease());
      state.assets.push({ id: 99, name: OLD_FEED }); state.bodies.set(99, state.bodies.get(state.assets.find(a => a.name === 'alpha-mac.yml').id));
      verifyPublished({ gh: ghTag(state, ALPHA_TAG), repo: 'owner/repo', tag: ALPHA_TAG });
    });
    await rejects('β の Release に pleiad-alpha-mac.yml が載っていたら公開前に止まる', async () => {
      const bad = await combine(['latest']);
      await fs.copyFile(path.join(bad, NEW_FEED), path.join(bad, 'pleiad-alpha-mac.yml'));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /another kind|another channel|Update feeds of another/);

    // ---- アプリ（update-auth）の入口の名前は channel の関数と同じ ----
    // 本物の provider の getLatestVersion() を偽の HTTP で動かし、読みに行った feed のファイル名を見る（tests/lib/mac-feed-probe.mjs。
    // updater.channel は Updates.applyChannel と同じく常に latest か beta を立てる。getDefaultChannelName() は直接呼ばない）。
    // 配布先には新旧・channel の feed を全部置いてあり、読みに行った名前は 1 つだけ（404 から別の名前へ落ちる fallback に頼らない）
    const probe = options => probeFeedFiles({ dir, macNewId: true, ...options });
    const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
    for (const isPrivate of [false, true]) {
      const where = isPrivate ? 'private' : 'public';
      t.ok(`[${where}] 安定版（updater.channel=latest）は pleiad-mac.yml だけを読む`, same(await probe({ isPrivate, updaterChannel: 'latest' }), ['pleiad-mac.yml']));
      t.ok(`[${where}] beta（updater.channel=beta・プレリリースの Release）は pleiad-mac.yml だけを読む（pleiad-beta-mac.yml・beta-mac.yml・latest-mac.yml へ行かない）`,
        same(await probe({ isPrivate, updaterChannel: 'beta', allowPrerelease: true, tag: 'v0.50.0-beta.1' }), ['pleiad-mac.yml']));
      t.ok(`[${where}] beta の人が安定版の Release を見つけたときも pleiad-mac.yml だけ`, same(await probe({ isPrivate, updaterChannel: 'beta', allowPrerelease: true, tag: 'v0.50.0' }), ['pleiad-mac.yml']));
      t.ok(`[${where}] updater.channel が無くても既定の入口（pleiad-mac.yml）`, same(await probe({ isPrivate, updaterChannel: null }), ['pleiad-mac.yml']));
      t.ok(`[${where}] updater.channel=alpha（α の Release）は pleiad-alpha-mac.yml だけを読む`, same(await probe({ isPrivate, updaterChannel: 'alpha', allowPrerelease: true, tag: isPrivate ? 'alpha-v0.50.1-alpha.2' : 'v0.50.1-alpha.2' }), ['pleiad-alpha-mac.yml']));
      t.ok(`[${where}] 配布の channel=alpha を渡すと、updater.channel が latest でも pleiad-alpha-mac.yml`, same(await probe({ isPrivate, updaterChannel: 'latest', channel: 'alpha' }), ['pleiad-alpha-mac.yml']));
      t.ok(`[${where}] 配布の channel=nightly2 も同じ決まりで pleiad-nightly2-mac.yml`, same(await probe({ isPrivate, updaterChannel: 'latest', channel: 'nightly2' }), ['pleiad-nightly2-mac.yml']));
    }
    t.ok('旧い id の版（private）は今までどおり latest-mac.yml を読む（新しい id の feed を読まない）', same(await probe({ isPrivate: true, macNewId: false, updaterChannel: 'latest' }), ['latest-mac.yml']));
    t.ok('旧い id の版（public）は標準の provider のまま（setFeedURL しない）', await probe({ isPrivate: false, macNewId: false, updaterChannel: 'latest' }) === null);
    t.ok('feedChannelFor: beta は既定の feed、使えない名前は既定、alpha はそのまま', feeds.feedChannelFor('beta') === 'latest' && feeds.feedChannelFor('Bad') === 'latest' && feeds.feedChannelFor('1') === 'latest' && feeds.feedChannelFor('pleiad') === 'latest' && feeds.feedChannelFor('alpha') === 'alpha');
    await rejects('使えない channel は更新の確認の前に止まる', () => probe({ isPrivate: true, channel: 'Bad/Channel' }), /Invalid update channel/);
    await rejects('使えない channel は public でも更新の確認の前に止まる', () => probe({ isPrivate: false, channel: 'Bad/Channel' }), /Invalid update channel/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
