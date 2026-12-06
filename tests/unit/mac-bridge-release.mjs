// macOS の bundle id 移行の配布（#134 PR-7m。scripts/mac-bridge-release.mjs）。
// pleiad-mac.yml の組み立て・版 N の zip の付け直しと sha512 の確かめ・latest-mac.yml を N に止める検査・公開後の feed 検査・新しい id の版の feed の読み分け。
// 実際の GitHub は使わない（download は一時のフォルダーから写す身代わり）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { parse, stringify } from 'yaml';
import { MAC_BRIDGE_VERSION, NEW_FEED, OLD_FEED, NEW_BUNDLE_ID, compareVersions, bridgeApplies, expectedOldFeedVersion, reattachBridgeAssets, ghDownload, assertBridgeReady } from '../../scripts/mac-bridge-release.mjs';
import { mergeMacReleases } from '../../scripts/release-mac-merge.mjs';
import { prepareArtifacts } from '../../scripts/release-artifacts.mjs';
import { verifyPublished } from '../../scripts/release-feed.mjs';
import { probeFeedFiles } from '../lib/mac-feed-probe.mjs';

const require = createRequire(import.meta.url);
const { NEW_ID_MAC_CHANNEL } = require('../../desktop/update-auth.cjs');
const { isNewIdApp } = require('../../desktop/mac-bridge.cjs');

export const name = 'mac-bridge-release';
export const title = 'mac の移行の配布: pleiad-mac.yml の組み立て・N の zip の付け直し（sha512）・latest-mac.yml を N に止める検査・feed の読み分け';

const sha512 = bytes => crypto.createHash('sha512').update(bytes).digest('base64');

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-bridge-release-'));
  const rejects = async (label, action, pattern) => {
    try { await action(); t.ok(label, false); } catch (error) { t.ok(label, pattern ? pattern.test(String(error?.message)) : true); }
  };
  try {
    // ---- 版の比べ方・N の置き場 ----
    t.ok('N の既定は 0.49.0-beta.7（昇格しない橋 #399 を含む最初の旧 id の版。置き場は 1 か所）', MAC_BRIDGE_VERSION === '0.49.0-beta.7');
    t.ok('beta.10 は beta.9 より上（文字でなく数で比べる）', compareVersions('1.0.0-beta.10', '1.0.0-beta.9') === 1);
    t.ok('正式版は同じ番号の beta より上', compareVersions('1.0.0', '1.0.0-beta.99') === 1 && compareVersions('1.0.0-beta.1', '1.0.0') === -1);
    t.ok('同じ版は 0', compareVersions('0.49.0-beta.7', '0.49.0-beta.7') === 0);
    t.ok('N の後だけ 2 つの feed に分ける（N 自身と前、昇格する古い橋の beta.2〜beta.6 は今までどおり）', bridgeApplies('0.49.0-beta.8') && bridgeApplies('0.50.0') && !bridgeApplies('0.49.0-beta.7')
      && ['0.49.0-beta.6', '0.49.0-beta.3', '0.49.0-beta.2', '0.49.0-beta.1'].every(version => !bridgeApplies(version)));
    t.ok('N の既定を替えられる（唯一の置き場の引数）', bridgeApplies('1.0.0-beta.2', '1.0.0-beta.1') && !bridgeApplies('1.0.0-beta.1', '1.0.0-beta.1'));
    t.ok('latest-mac.yml の版: 新しい feed があれば N のまま、無ければこの版', expectedOldFeedVersion({ version: '0.50.0', hasNewFeed: true }) === MAC_BRIDGE_VERSION && expectedOldFeedVersion({ version: '0.50.0', hasNewFeed: false }) === '0.50.0');
    await rejects('版の書式が違えば止まる', async () => compareVersions('v1', '1.0.0'), /Invalid version/);

    // ---- 材料: 新しい版の CPU ごとのビルドと、N の Release の中身 ----
    const NEW = '0.50.0-beta.1';
    const build = async (arch, version = NEW) => {
      const out = path.join(dir, `build-${arch}-${crypto.randomUUID()}`); await fs.mkdir(out);
      const files = [`Pleiad-${version}-mac-${arch}.zip`, `Pleiad-${version}-mac-${arch}.dmg`];
      for (const file of [...files, ...files.map(f => `${f}.blockmap`)]) await fs.writeFile(path.join(out, file), `${file}\n`);
      await fs.writeFile(path.join(out, 'latest-mac.yml'), stringify({ version, files: files.map(url => ({ url, sha512: sha512(`${url}\n`), size: url.length + 1 })), path: files[0], sha512: sha512(`${files[0]}\n`), releaseDate: '2026-12-01T00:00:00.000Z' }));
      return out;
    };
    /** 版 N の Release の身代わり。本物（v0.49.0-beta.7）と同じく feed には zip・dmg の両方があり、落とす資産は zip だけ。opts で壊す */
    const bridgeRelease = async (opts = {}) => {
      const { version = MAC_BRIDGE_VERSION, archs = ['x64', 'arm64'], tamper = false, urlFor = arch => `Pleiad-${version}-mac-${arch}.zip`, dmgArchs = archs, dmgUrlFor = arch => `Pleiad-${version}-mac-${arch}.dmg`, extraFiles = [], pathOverride, noFeed = false, blockmaps = true } = opts;
      const out = path.join(dir, `bridge-${crypto.randomUUID()}`); await fs.mkdir(out);
      const files = [];
      for (const arch of archs) {
        const url = urlFor(arch);
        const bytes = `bridge zip ${arch}`;
        if (path.basename(url) === url) {
          await fs.writeFile(path.join(out, url), tamper ? 'tampered' : bytes);
          if (blockmaps) await fs.writeFile(path.join(out, `${url}.blockmap`), `map ${arch}`);
        }
        files.push({ url, sha512: sha512(bytes), size: bytes.length });
        if (dmgArchs.includes(arch)) {
          const dmg = dmgUrlFor(arch);
          files.push({ url: dmg, sha512: sha512(`bridge dmg ${arch}`), size: 99 });
        }
      }
      for (const arch of dmgArchs) {
        if (!archs.includes(arch)) files.push({ url: dmgUrlFor(arch), sha512: sha512(`bridge dmg ${arch}`), size: 99 });
      }
      for (const extra of extraFiles) files.push(extra);
      if (!noFeed) await fs.writeFile(path.join(out, OLD_FEED), stringify({ version, files, path: pathOverride !== undefined ? pathOverride : files[0].url, sha512: files[0].sha512, releaseDate: '2026-12-06T06:07:26.627Z' }));
      return out;
    };
    const downloadFrom = source => async (tag, target) => {
      t.ok('N の Release の tag（v<N>）から落とす', tag === `v${MAC_BRIDGE_VERSION}`);
      for (const file of await fs.readdir(source)) await fs.copyFile(path.join(source, file), path.join(target, file));
    };
    const merge = async (bridgeDir, { version = NEW, label = crypto.randomUUID() } = {}) => {
      const output = path.join(dir, `merged-${label}`);
      await mergeMacReleases(output, version, [await build('arm64', version), await build('x64', version)], { download: downloadFrom(bridgeDir) });
      return output;
    };

    // ---- pleiad-mac.yml の組み立て・N の zip の付け直し ----
    const goodBridge = await bridgeRelease();
    const merged = await merge(goodBridge, { label: 'ok' });
    const names = await fs.readdir(merged);
    const newFeed = parse(await fs.readFile(path.join(merged, NEW_FEED), 'utf8'));
    t.ok('pleiad-mac.yml は新しい版の両 CPU の zip・dmg を指し、x64 が先', newFeed.version === NEW && newFeed.files.map(f => f.url).join() === `Pleiad-${NEW}-mac-x64.zip,Pleiad-${NEW}-mac-x64.dmg,Pleiad-${NEW}-mac-arm64.zip,Pleiad-${NEW}-mac-arm64.dmg`);
    t.ok('pleiad-mac.yml に bundleId（新しい id）の欄がある', newFeed.bundleId === NEW_BUNDLE_ID && NEW_BUNDLE_ID === 'dev.pleiad.desktop');
    const oldFeedText = await fs.readFile(path.join(merged, OLD_FEED), 'utf8');
    const oldFeed = parse(oldFeedText);
    const sourceOldFeed = parse(await fs.readFile(path.join(goodBridge, OLD_FEED), 'utf8'));
    t.ok('latest-mac.yml は N の feed から dmg 項目を除いた zip 2 件だけを指し、path・sha512・releaseDate を保つ', sourceOldFeed.files.length === 4 && oldFeed.version === MAC_BRIDGE_VERSION
      && oldFeed.files.map(f => f.url).join() === `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip,Pleiad-${MAC_BRIDGE_VERSION}-mac-arm64.zip`
      && oldFeed.path === `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip` && oldFeed.sha512 === sourceOldFeed.sha512 && oldFeed.releaseDate === sourceOldFeed.releaseDate && !('bundleId' in oldFeed));
    t.ok('N の zip（x64・arm64）と blockmap が毎回のリリースに添え直され、N の dmg は写されない', ['x64', 'arm64'].every(arch => names.includes(`Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.zip`) && names.includes(`Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.zip.blockmap`) && !names.includes(`Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.dmg`)));
    t.ok('新しい版の物も全部そろっている（4 つの本体・4 つの blockmap）', names.filter(n => n.startsWith(`Pleiad-${NEW}-`)).length === 8);
    t.ok('添え直した zip は N の feed の sha512 と一致する', (await Promise.all(oldFeed.files.map(async f => sha512(await fs.readFile(path.join(merged, f.url)))  === f.sha512))).every(Boolean));

    // bridge を渡さなければ今までどおり（latest-mac.yml だけ。pleiad-mac.yml も N の zip も出ない）
    const plain = path.join(dir, 'merged-plain');
    await mergeMacReleases(plain, NEW, [await build('x64'), await build('arm64')]);
    const plainNames = await fs.readdir(plain);
    t.ok('bridge 無しは latest-mac.yml が新しい版を指し、pleiad-mac.yml・N の zip は出ない', parse(await fs.readFile(path.join(plain, OLD_FEED), 'utf8')).version === NEW && !plainNames.includes(NEW_FEED) && !plainNames.some(n => n.includes(MAC_BRIDGE_VERSION)));

    // sha512 の確かめ・N の Release の検査
    await rejects('N の zip の中身が feed の sha512 と違えば止まる', async () => merge(await bridgeRelease({ tamper: true }), { label: 'x1' }), /Checksum mismatch/);
    await rejects('N の Release に CPU が片方の zip しか無ければ止まる（もう片方の dmg があっても通さない）', async () => merge(await bridgeRelease({ archs: ['x64'], dmgArchs: ['x64', 'arm64'] }), { label: 'x2' }), /Missing macOS arm64 ZIP/);
    await rejects('N の Release に feed が無ければ止まる', async () => merge(await bridgeRelease({ noFeed: true }), { label: 'x3' }), /Missing latest-mac\.yml/);
    await rejects('N の feed の版が N でなければ止まる', async () => merge(await bridgeRelease({ version: '0.49.0-beta.1', urlFor: arch => `Pleiad-0.49.0-beta.1-mac-${arch}.zip` }), { label: 'x4' }), /Invalid latest-mac\.yml/);
    await rejects('N の feed に dir を抜ける zip 名があれば止まる', async () => merge(await bridgeRelease({ urlFor: arch => `../evil-${arch}.zip` }), { label: 'x5' }), /Unsafe or unexpected file/);
    await rejects('N の feed に zip・dmg 以外の拡張子（.exe 等）があれば止まる', async () => merge(await bridgeRelease({ extraFiles: [{ url: `Pleiad-${MAC_BRIDGE_VERSION}-win-x64.exe`, sha512: 'x', size: 1 }] }), { label: 'x6' }), /Unsafe or unexpected file/);
    await rejects('N の feed に別の版の dmg があれば止まる', async () => merge(await bridgeRelease({ dmgUrlFor: arch => `Pleiad-0.49.0-beta.6-mac-${arch}.dmg` }), { label: 'x6b' }), /Unsafe or unexpected file/);
    await rejects('N の feed に dir を抜ける dmg 名があれば止まる', async () => merge(await bridgeRelease({ dmgUrlFor: arch => `../Pleiad-${MAC_BRIDGE_VERSION}-mac-${arch}.dmg` }), { label: 'x6c' }), /Unsafe or unexpected file/);
    await rejects('N の feed の path が zip 以外（.dmg）を指せば止まる', async () => merge(await bridgeRelease({ pathOverride: `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.dmg` }), { label: 'x6d' }), /Unsafe or unexpected path/);
    await rejects('N の feed に zip が 1 つも無く dmg だけなら止まる', async () => merge(await bridgeRelease({ archs: [], dmgArchs: ['x64', 'arm64'], pathOverride: `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip` }), { label: 'x6e' }), /Invalid latest-mac\.yml/);
    await rejects('N の zip が実際に無ければ止まる', async () => {
      const source = await bridgeRelease();
      await fs.rm(path.join(source, `Pleiad-${MAC_BRIDGE_VERSION}-mac-arm64.zip`));
      await merge(source, { label: 'x7' });
    }, /Missing asset/);
    await rejects('新しい版の物と名前がぶつかれば止まる（上書きしない）', async () => {
      // N と同じ版を新しい版として作ると、zip の名前がぶつかる
      await mergeMacReleases(path.join(dir, 'merged-collide'), MAC_BRIDGE_VERSION, [await build('x64', MAC_BRIDGE_VERSION), await build('arm64', MAC_BRIDGE_VERSION)], { download: downloadFrom(goodBridge) });
    }, /collides/);
    // blockmap が N に無くても付け直しは通る（任意の物）
    const noMaps = await merge(await bridgeRelease({ blockmaps: false }), { label: 'nomap' });
    t.ok('N に blockmap が無くても付け直せる（zip 2 つと feed だけ）', (await fs.readdir(noMaps)).filter(n => n.includes(MAC_BRIDGE_VERSION)).sort().join() === `Pleiad-${MAC_BRIDGE_VERSION}-mac-arm64.zip,Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip`);

    // 直接の呼び出し: reattachBridgeAssets は出力の中に N の feed を書く
    const direct = path.join(dir, 'direct'); await fs.mkdir(direct);
    const result = await reattachBridgeAssets({ output: direct, download: downloadFrom(goodBridge) });
    t.ok('reattachBridgeAssets は N の版と添えた名前を返す', result.version === MAC_BRIDGE_VERSION && result.files.length === 4 && (await fs.readdir(direct)).includes(OLD_FEED));
    await rejects('出力のフォルダーが無ければ止まる（mkdir 済みを渡す決まり）', () => reattachBridgeAssets({ output: path.join(dir, 'no-such-output'), download: downloadFrom(goodBridge) }));
    const otherN = await bridgeRelease({ version: '1.2.3', urlFor: arch => `Pleiad-1.2.3-mac-${arch}.zip` });
    const otherOutput = path.join(dir, 'other-n'); await fs.mkdir(otherOutput);
    const otherResult = await reattachBridgeAssets({ output: otherOutput, bridgeVersion: '1.2.3', download: async (tag, target) => { t.ok('N を替えれば tag も替わる', tag === 'v1.2.3'); for (const f of await fs.readdir(otherN)) await fs.copyFile(path.join(otherN, f), path.join(target, f)); } });
    t.ok('N は引数で替えられる（唯一の置き場の既定を上書き）', otherResult.version === '1.2.3' && parse(await fs.readFile(path.join(otherOutput, OLD_FEED), 'utf8')).version === '1.2.3');

    // gh の呼び出し（実行は身代わり）
    const calls = [];
    await ghDownload({ repo: 'owner/repo', run: (command, args) => { calls.push([command, args]); } })(`v${MAC_BRIDGE_VERSION}`, '/somewhere');
    const [[command, args]] = calls;
    t.ok('gh release download: N の tag・対象のリポジトリ・feed と N の zip・blockmap だけ', command === 'gh' && args.slice(0, 3).join() === `release,download,v${MAC_BRIDGE_VERSION}` && args.includes('owner/repo')
      && args.filter((a, i) => args[i - 1] === '--pattern').join() === `${OLD_FEED},Pleiad-${MAC_BRIDGE_VERSION}-mac-*.zip,Pleiad-${MAC_BRIDGE_VERSION}-mac-*.zip.blockmap`);
    await rejects('対象のリポジトリが分からなければ落とさない', () => ghDownload({ repo: '', run: () => {} })('v1', '/x'), /GH_REPO/);

    // ---- 昇格しない橋が配られていることの守り（assertBridgeReady。git は身代わり）----
    const CLEAN_CJS = '// never asks for administrator privileges\nconst x = 1;\n';
    const CLEAN_SH = '# It never elevates\nmv a b\n';
    const gitOf = (tags, { cjs = {}, sh = {} } = {}) => args => {
      if (args[0] === 'tag') return Object.keys(tags).filter(tag => tag.startsWith(args[2].replace('*', ''))).join('\n');
      const spec = args.at(-1);
      if (args[0] === 'rev-parse') { const tag = /^refs\/tags\/(.+)\^\{commit\}$/.exec(spec)[1]; if (!(tag in tags)) throw new Error('unknown'); return 'sha\n'; }
      const [, tag, file] = /^refs\/tags\/([^:]+):(.+)$/.exec(spec);
      if (!(tag in tags)) throw new Error('unknown');
      return file.endsWith('.sh') ? (sh[tag] ?? CLEAN_SH) : (cjs[tag] ?? CLEAN_CJS);
    };
    const nTag = `v${MAC_BRIDGE_VERSION}`;
    assertBridgeReady({ version: NEW, git: gitOf({ [nTag]: 1 }) });
    t.ok('守り: N のタグがあり、橋に昇格が無ければ通る（説明文の「never elevates」は昇格と見ない）', true);
    assertBridgeReady({ version: MAC_BRIDGE_VERSION, git: () => { throw new Error('must not run'); } });
    assertBridgeReady({ version: '0.49.0-beta.3', git: () => { throw new Error('must not run'); } });
    t.ok('守り: N 自身と N より前の版（昇格する古い橋の版の再公開を含む）は何も見ない', true);
    await rejects('守り: N のタグが無ければ止まる（N の Release を先に出す）', async () => assertBridgeReady({ version: NEW, git: gitOf({}) }), /does not exist/);
    for (const [label, cjs] of [['osascript', 'run("osascript", args)'], ['sudo', 'spawn("sudo", [])'], ['chown', 'chown -R root'], ['elevate', 'elevate: true']]) {
      await rejects(`守り: N の橋に ${label} が残っていれば止まる`, async () => assertBridgeReady({ version: NEW, git: gitOf({ [nTag]: 1 }, { cjs: { [nTag]: cjs } }) }), /still escalates privileges/);
    }
    await rejects('守り: N の入れ替えのスクリプトに sudo が残っていれば止まる', async () => assertBridgeReady({ version: NEW, git: gitOf({ [nTag]: 1 }, { sh: { [nTag]: 'sudo mv a b' } }) }), /still escalates privileges/);
    await rejects('守り: N のタグに橋のファイルが無ければ止まる', async () => assertBridgeReady({ version: NEW, git: args => { if (args[0] === 'show') throw new Error('no file'); return 'sha'; } }), /has no desktop\/mac-bridge\.cjs/);
    // α: 公開済みの一番新しい α（旧 id で利用者が受け取っている物）の橋も見る。自分と、自分より新しい α は見ない
    const ALPHA = '0.50.1-alpha.3';
    const alphas = { [nTag]: 1, 'alpha-v0.49.1-alpha.1': 1, 'alpha-v0.49.1-alpha.2': 1, [`alpha-v${ALPHA}`]: 1, 'alpha-v0.50.1-alpha.9': 1 };
    assertBridgeReady({ version: ALPHA, git: gitOf(alphas) });
    t.ok('守り: α は N と、直前の α（0.49.1-alpha.2）の橋が昇格しなければ通る', true);
    await rejects('守り: α は直前の α の橋に昇格が残っていれば止まる（integ が #399 を取り込む前の α）', async () => assertBridgeReady({ version: ALPHA, git: gitOf(alphas, { cjs: { 'alpha-v0.49.1-alpha.2': 'osascript' } }) }), /alpha-v0\.49\.1-alpha\.2 still escalates/);
    assertBridgeReady({ version: ALPHA, git: gitOf(alphas, { cjs: { 'alpha-v0.49.1-alpha.1': 'osascript', 'alpha-v0.50.1-alpha.9': 'osascript' } }) });
    t.ok('守り: 直前より古い α と、自分より新しい α は見ない（受け取る橋は直前の α のもの）', true);
    assertBridgeReady({ version: ALPHA, git: gitOf({ [nTag]: 1 }) });
    t.ok('守り: 公開済みの α が 1 つも無ければ N だけを見る', true);
    // β・安定版: α より大きい版だけ、その α（公開済みで一番新しい、自分より小さい物）の橋を見る
    const oldAlpha = { [nTag]: 1, 'alpha-v0.49.1-alpha.1': 1 };
    const oldAlphaCjs = { cjs: { 'alpha-v0.49.1-alpha.1': 'osascript' } };
    assertBridgeReady({ version: '0.49.0-beta.8', git: gitOf(oldAlpha, oldAlphaCjs) });
    t.ok('守り: α より小さい β（0.49.0-beta.8）は、古い橋の α があっても止まらない', true);
    for (const next of ['0.49.1', '0.50.0', NEW]) {
      await rejects(`守り: α より大きい ${next} は、古い橋の α があると止まる`, async () => assertBridgeReady({ version: next, git: gitOf(oldAlpha, oldAlphaCjs) }), /alpha-v0\.49\.1-alpha\.1 still escalates/);
      assertBridgeReady({ version: next, git: gitOf(oldAlpha) });
    }
    t.ok('守り: α より大きい版は、#399 入りの α（昇格しない橋）があれば通る', true);
    assertBridgeReady({ version: '0.49.1', git: gitOf({ ...oldAlpha, 'alpha-v0.50.1-alpha.9': 1 }, { cjs: { 'alpha-v0.50.1-alpha.9': 'osascript' } }) });
    t.ok('守り: 出す版より大きい α は見ない（古い橋の α は直前の物だけ見る）', true);

    // ---- 公開前の検査（release-artifacts.mjs）----
    const withWindows = async (source, version = NEW) => {
      const combined = path.join(dir, `combined-${crypto.randomUUID()}`); await fs.mkdir(combined);
      for (const file of await fs.readdir(source)) await fs.copyFile(path.join(source, file), path.join(combined, file));
      const exe = `Pleiad-${version}-win.exe`;
      await fs.writeFile(path.join(combined, exe), exe);
      await fs.writeFile(path.join(combined, 'latest.yml'), stringify({ version, files: [{ url: exe, sha512: sha512(exe) }] }));
      return combined;
    };
    const combined = await withWindows(merged);
    await prepareArtifacts(combined, NEW, 100, 'new release notes', 'all');
    const publishedNew = parse(await fs.readFile(path.join(combined, NEW_FEED), 'utf8'));
    const publishedOld = parse(await fs.readFile(path.join(combined, OLD_FEED), 'utf8'));
    t.ok('2 つの feed を持つリリースが検査を通り、pleiad-mac.yml にだけリリースノートが付く', publishedNew.releaseNotes === 'new release notes' && !('releaseNotes' in publishedOld) && publishedOld.version === MAC_BRIDGE_VERSION && publishedNew.bundleId === NEW_BUNDLE_ID);
    t.ok('どちらの feed にも公開の割合が入る', publishedNew.stagingPercentage === 100 && publishedOld.stagingPercentage === 100);
    await rejects('pleiad-mac.yml に bundleId が無ければ止まる', async () => {
      const bad = await withWindows(merged);
      const feed = parse(await fs.readFile(path.join(bad, NEW_FEED), 'utf8')); delete feed.bundleId;
      await fs.writeFile(path.join(bad, NEW_FEED), stringify(feed));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /bundleId/);
    await rejects('latest-mac.yml が N でなく新しい版を指していたら止まる（2 つの feed があるとき）', async () => {
      const bad = await withWindows(merged);
      await fs.copyFile(path.join(bad, NEW_FEED), path.join(bad, OLD_FEED));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /Invalid metadata: latest-mac\.yml/);
    await rejects('feed が指す N の zip が添えられていなければ止まる', async () => {
      const bad = await withWindows(merged);
      await fs.rm(path.join(bad, `Pleiad-${MAC_BRIDGE_VERSION}-mac-x64.zip`));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /Missing or unsafe asset/);
    await rejects('Windows だけのリリースに pleiad-mac.yml があれば止まる', async () => {
      const bad = await withWindows(merged);
      await prepareArtifacts(bad, NEW, 100, null, 'windows');
    }, /Unexpected macOS assets/);
    // N より後の版は、pleiad-mac.yml が無ければ（latest-mac.yml が新しい版のままの形でも、N のままの形でも）公開前に止まる
    const legacyShape = await withWindows(plain);
    await rejects('N より後の版で pleiad-mac.yml が無く、latest-mac.yml が新しい版を指す形は公開前に止まる', () => prepareArtifacts(legacyShape, NEW, 100, 'notes', 'all'), /Missing macOS new-id update feed: pleiad-mac\.yml/);
    await rejects('N より後の版で pleiad-mac.yml だけが欠けても止まる（latest-mac.yml が N のままでも）', async () => {
      const bad = await withWindows(merged);
      await fs.rm(path.join(bad, NEW_FEED));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /Missing macOS new-id update feed/);
    await rejects('N より後の版で latest-mac.yml が欠けても止まる', async () => {
      const bad = await withWindows(merged);
      await fs.rm(path.join(bad, OLD_FEED));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /(Missing macOS old-id update feed|ENOENT|no such file)/);
    await rejects('N より後の版は、ほかの channel も新しい feed が必須（nightly2-mac.yml だけがあれば止まる）', async () => {
      const bad = await withWindows(merged);
      await fs.copyFile(path.join(bad, OLD_FEED), path.join(bad, 'nightly2-mac.yml'));
      await prepareArtifacts(bad, NEW, 100, null, 'all');
    }, /Missing macOS new-id update feed: pleiad-nightly2-mac\.yml/);
    // N 自身（と N 以前の試験の再公開）は今までどおり latest-mac.yml だけ（新しい feed を求めない）
    const plainN = path.join(dir, 'merged-plain-n');
    await mergeMacReleases(plainN, MAC_BRIDGE_VERSION, [await build('x64', MAC_BRIDGE_VERSION), await build('arm64', MAC_BRIDGE_VERSION)]);
    const legacyN = await withWindows(plainN, MAC_BRIDGE_VERSION);
    await prepareArtifacts(legacyN, MAC_BRIDGE_VERSION, 100, 'notes', 'all');
    t.ok('N 自身は pleiad-mac.yml 無しで今までどおり通る（latest-mac.yml が N・リリースノートが付く）', parse(await fs.readFile(path.join(legacyN, OLD_FEED), 'utf8')).releaseNotes === 'notes');
    t.ok('bridgeApplies は N より後だけ真', bridgeApplies(NEW) && !bridgeApplies(MAC_BRIDGE_VERSION) && !bridgeApplies('0.49.0-beta.1') && bridgeApplies('0.50.0') && bridgeApplies('1.0.0'));

    // ---- 公開後の検査（release-feed.mjs）----
    const published = prepared => {
      const assets = []; const bodies = new Map();
      let id = 1;
      return fs.readdir(prepared).then(async list => {
        for (const file of list) {
          assets.push({ id: id, name: file });
          if (file.endsWith('.yml')) bodies.set(id, await fs.readFile(path.join(prepared, file), 'utf8'));
          id += 1;
        }
        return { assets, bodies };
      });
    };
    const gh = ({ assets, bodies }, { tag = `v${NEW}`, prerelease = true } = {}) => args => {
      const target = args[1];
      if (target.includes('/releases/tags/')) return JSON.stringify({ draft: false, tag_name: tag, prerelease, assets });
      const match = /releases\/assets\/(\d+)/.exec(target);
      return bodies.get(Number(match[1]));
    };
    const okState = await published(combined);
    const verdict = verifyPublished({ gh: gh(okState), repo: 'owner/repo', tag: `v${NEW}` });
    t.ok('公開後: 3 つの feed が添付を指している', verdict.published && verdict.manifests.sort().join() === [NEW_FEED, OLD_FEED, 'latest.yml'].sort().join());
    await rejects('公開後: pleiad-mac.yml の bundleId が違えば止まる', async () => {
      const state = await published(combined);
      const feedId = state.assets.find(a => a.name === NEW_FEED).id;
      state.bodies.set(feedId, stringify({ ...parse(state.bodies.get(feedId)), bundleId: 'jp.example.other' }));
      verifyPublished({ gh: gh(state), repo: 'owner/repo', tag: `v${NEW}` });
    }, /inconsistent: pleiad-mac\.yml/);
    await rejects('公開後: 2 つの feed があるのに latest-mac.yml が新しい版を指していたら止まる', async () => {
      const state = await published(combined);
      const feedId = state.assets.find(a => a.name === OLD_FEED).id;
      state.bodies.set(feedId, state.bodies.get(state.assets.find(a => a.name === NEW_FEED).id));
      verifyPublished({ gh: gh(state), repo: 'owner/repo', tag: `v${NEW}` });
    }, /inconsistent: latest-mac\.yml/);
    // N より後の Release が mac の zip・dmg を持つのに新しい feed が無ければ、公開後の検査で止まる
    await rejects('公開後: mac の zip を持つ N より後の Release に pleiad-mac.yml が無ければ止まる（latest-mac.yml が N のままでも）', async () => {
      const state = await published(combined);
      state.assets.splice(state.assets.findIndex(a => a.name === NEW_FEED), 1);
      verifyPublished({ gh: gh(state), repo: 'owner/repo', tag: `v${NEW}` });
    }, /macOS new-id update feed is missing: pleiad-mac\.yml/);
    await rejects('公開後: 今までの形（latest-mac.yml が新しい版・pleiad-mac.yml 無し）は止まる', async () => {
      verifyPublished({ gh: gh(await published(legacyShape)), repo: 'owner/repo', tag: `v${NEW}` });
    }, /macOS new-id update feed is missing: pleiad-mac\.yml/);
    await rejects('公開後: pleiad-mac.yml があっても latest-mac.yml が新しい版なら（pleiad-mac.yml の有無にかかわらず）止まる', async () => {
      const state = await published(combined);
      state.assets.splice(state.assets.findIndex(a => a.name === NEW_FEED), 1);
      state.bodies.set(state.assets.find(a => a.name === OLD_FEED).id, stringify({ ...parse(state.bodies.get(state.assets.find(a => a.name === OLD_FEED).id)), version: NEW }));
      verifyPublished({ gh: gh(state), repo: 'owner/repo', tag: `v${NEW}` });
    }, /macOS new-id update feed is missing/);
    const verdictN = verifyPublished({ gh: gh(await published(legacyN), { tag: `v${MAC_BRIDGE_VERSION}` }), repo: 'owner/repo', tag: `v${MAC_BRIDGE_VERSION}` });
    t.ok('公開後: N 自身は pleiad-mac.yml 無しで通る（今までどおり）', verdictN.published && verdictN.manifests.includes(OLD_FEED) && !verdictN.manifests.includes(NEW_FEED));

    // ---- 新しい id の版の feed の読み分け（desktop/update-auth.cjs・desktop/mac-bridge.cjs）----
    // 本物の provider の getLatestVersion() を偽の HTTP で動かし、読みに行った feed のファイル名を見る（tests/lib/mac-feed-probe.mjs。
    // updater.channel は Updates.applyChannel と同じく latest か beta。getDefaultChannelName() は直接呼ばない。詳しい行列は mac-feed-channels）
    const feedsRead = options => probeFeedFiles({ dir, ...options });
    const only = (actual, name) => JSON.stringify(actual) === JSON.stringify([name]);
    t.ok('feed の名前: pleiad-mac（新しい id の版が読む入口）', NEW_ID_MAC_CHANNEL === 'pleiad-mac');
    for (const updaterChannel of ['latest', 'beta']) {
      const prerelease = updaterChannel === 'beta';
      const tag = prerelease ? 'v0.50.0-beta.1' : 'v0.50.0';
      t.ok(`新しい id の版（private の配布先・updater.channel=${updaterChannel}）は pleiad-mac.yml を読む`, only(await feedsRead({ isPrivate: true, macNewId: true, updaterChannel, allowPrerelease: prerelease, tag }), 'pleiad-mac.yml'));
      t.ok(`新しい id の版（public の配布先・updater.channel=${updaterChannel}）は pleiad-mac.yml を読む`, only(await feedsRead({ isPrivate: false, macNewId: true, updaterChannel, allowPrerelease: prerelease, tag }), 'pleiad-mac.yml'));
    }
    t.ok('新しい id の版は認証が無くても pleiad-mac.yml を読む（private の配布先）', only(await feedsRead({ isPrivate: true, macNewId: true, updaterChannel: 'latest', token: '' }), 'pleiad-mac.yml'));
    t.ok('旧い id の版（private）は今までどおり latest-mac.yml（pleiad-mac にしない）', only(await feedsRead({ isPrivate: true, macNewId: false, updaterChannel: 'latest' }), 'latest-mac.yml') && only(await feedsRead({ isPrivate: true, updaterChannel: 'latest' }), 'latest-mac.yml'));
    t.ok('旧い id の版（public）は標準の provider のまま（setFeedURL しない）', await feedsRead({ isPrivate: false, macNewId: false }) === null && await feedsRead({ isPrivate: false }) === null);

    // 新しい id かどうかは、動いている app 自身の bundle id で決める（ビルドの種類でなく）
    const appWithId = (id, extra = {}) => ({ platform: 'darwin', execPath: '/Applications/Pleiad.app/Contents/MacOS/Pleiad', pkg: {},
      fs: { readFileSync: () => `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>` }, ...extra });
    t.ok('isNewIdApp: dev.pleiad.desktop の mac は true', isNewIdApp(appWithId(NEW_BUNDLE_ID)) === true);
    t.ok('isNewIdApp: 旧い id は false（N までと試験用の旧い版は latest-mac.yml のまま）', isNewIdApp(appWithId('jp.ply.desktop')) === false); // legacy-name-ok
    t.ok('isNewIdApp: Windows・Linux・.app の外・読めない plist は false', [appWithId(NEW_BUNDLE_ID, { platform: 'win32' }), appWithId(NEW_BUNDLE_ID, { platform: 'linux' }),
      appWithId(NEW_BUNDLE_ID, { execPath: '/usr/local/bin/pleiad' }), appWithId(NEW_BUNDLE_ID, { fs: { readFileSync() { throw new Error('ENOENT'); } } })].every(app => isNewIdApp(app) === false));
    t.ok('isNewIdApp: package.json の macBridge.bundleId で移行先の id を替えた試験用ビルドは、その id のときだけ true', isNewIdApp(appWithId('dev.example.migtest', { pkg: { macBridge: { bundleId: 'dev.example.migtest' } } })) === true && isNewIdApp(appWithId(NEW_BUNDLE_ID, { pkg: { macBridge: { bundleId: 'dev.example.migtest' } } })) === false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
