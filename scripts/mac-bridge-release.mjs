// macOS の bundle id 移行（#134 PR-7m）の配布の決まり。公開のジョブ（evaluation-release.yml の publish）が使う。
//
// 旧い id の版 N（昇格しない橋 #399 を含む最初の公開版。旧 id の最後の版）は、Squirrel.Mac が id の違う版を断るので、
// 新しい id（dev.pleiad.desktop）の版を自分で取って入れ替える（desktop/mac-bridge.cjs）。そのため Release には 2 つの feed を置く:
//   pleiad-mac.yml  新しい id の版を指す（欄 bundleId つき）。新しい id の版（N+1 以降）と、N の橋が読む
//   latest-mac.yml  版 N の zip を指したまま動かさない。N より前の版の electron-updater が読む（N へ上がる）。N+1 以降の新しい id の版は読まない
// 取り込んだ N の zip は、公開のたびに添え直す。カスタムの更新元（desktop/update-auth.cjs の resolveFiles）が、feed に書かれた名前の添付を
// 最新の Release から探すので、添えなければ旧い版の更新が壊れる（計画 §1.3・Q15）。S3（N+2）で旧い id の版を捨てるまで続ける。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parse, stringify } from 'yaml';

// feed のファイル名の決まりは desktop/mac-feeds.cjs の 1 か所（アプリも同じ物を使う）。ここで名前を組み立てない
const { DEFAULT_CHANNEL, macFeedNames, classifyMacFeed, macFeedsIn } = createRequire(import.meta.url)('../desktop/mac-feeds.cjs');
export { DEFAULT_CHANNEL, macFeedNames, classifyMacFeed, macFeedsIn };

/**
 * 版 N: 昇格しない橋（#399）を含む最初の公開版（旧 id の最後の版）。ここを書き換えれば、添え直す zip と latest-mac.yml の版が替わる（唯一の置き場）。
 * beta.2〜beta.6 は橋（#334）を持つが、管理者権限へ昇格する古い形。latest-mac.yml は N のまま動かないので、
 * N をその古い版にすると、N より前の版が（旧い橋を持つ版へ）上がって N+1 を昇格する橋で受けてしまう。#399 を含む版を N にして、そこを避ける
 */
export const MAC_BRIDGE_VERSION = '0.49.0-beta.7';
/** 既定の channel の feed の名前（版 N はこの channel だけで公開された）。ほかの channel は macFeedNames(channel) */
export const NEW_FEED = macFeedNames().newFeed;
export const OLD_FEED = macFeedNames().oldFeed;
export const NEW_BUNDLE_ID = 'dev.pleiad.desktop';
const ARCHS = ['x64', 'arm64'];
// 版の形（X.Y.Z・X.Y.Z-beta.N・X.Y.Z-alpha.N）は desktop/release-channel.cjs の 1 か所
const { VERSION: VERSION_PATTERN, releaseTag, versionOfTag, ALPHA_TAG_PREFIX } = createRequire(import.meta.url)('../desktop/release-channel.cjs');
/** 同じ X.Y.Z での先行版の順（semver と同じ。alpha < beta < 正式版） */
const PRERELEASE_RANK = { alpha: 0, beta: 1 };

function parts(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`Invalid version: ${version}`);
  return { core: match.slice(1, 4).map(Number), rank: match[4] === undefined ? Infinity : PRERELEASE_RANK[match[4]], number: match[5] === undefined ? 0 : Number(match[5]) };
}

/** X.Y.Z・X.Y.Z-beta.N・X.Y.Z-alpha.N の大小（semver の順）。同じ X.Y.Z なら正式版が上、次に beta、alpha */
export function compareVersions(a, b) {
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i += 1) if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
  if (left.rank !== right.rank) return left.rank < right.rank ? -1 : 1;
  return left.number === right.number ? 0 : left.number < right.number ? -1 : 1;
}

/** この版が N より後なら、2 つの feed に分けて公開する。N 自身と N より前（試験の再公開）は今までどおり latest-mac.yml だけ */
export function bridgeApplies(version, bridgeVersion = MAC_BRIDGE_VERSION) {
  return compareVersions(version, bridgeVersion) > 0;
}

/** latest-mac.yml が持つべき版。pleiad-mac.yml があれば N（動かさない）、無ければこの版 */
export function expectedOldFeedVersion({ version, hasNewFeed, bridgeVersion = MAC_BRIDGE_VERSION }) {
  return hasNewFeed ? bridgeVersion : version;
}

/**
 * 旧い id の版が読む feed（`<channel>-mac.yml`。latest-mac.yml など）の中身が、版 N のままか確かめる。違えば投げる。
 * どの channel の物でも、新しい id の版（N より後）の版・zip・bundleId を載せてはいけない（載せると旧い id の版が id の違う版を入れて壊れる）。
 */
export function assertFrozenOldFeed(feed, name, bridgeVersion = MAC_BRIDGE_VERSION) {
  const bad = reason => new Error(`Old-id update feed ${name} ${reason}`);
  if (classifyMacFeed(name)?.kind !== 'old') throw bad('is not an old-id feed name');
  if (feed?.version !== bridgeVersion) throw bad(`must stay on ${bridgeVersion} (found ${feed?.version})`);
  if (feed.bundleId !== undefined) throw bad('must not carry bundleId');
  if (!Array.isArray(feed.files) || !feed.files.length) throw bad('has no files');
  for (const file of feed.files) {
    if (typeof file?.url !== 'string' || !file.url.startsWith(`Pleiad-${bridgeVersion}-`)) throw bad(`points at a file that is not from ${bridgeVersion}: ${file?.url}`);
  }
  if (typeof feed.path === 'string' && !feed.path.startsWith(`Pleiad-${bridgeVersion}-`)) throw bad(`path is not from ${bridgeVersion}: ${feed.path}`);
}

/** 昇格する古い橋の目印を探す対象（旧 id の版のソース）。swap.sh の説明文は「昇格しない」と書くので、語は見ず、命令だけを見る */
const ESCALATION_CHECKS = Object.freeze([
  { file: 'desktop/mac-bridge.cjs', pattern: /osascript|\bsudo\b|\bchown\b|elevat/i },
  { file: 'desktop/mac-bridge-swap.sh', pattern: /osascript|\bsudo\b|\bchown\b/ },
]);

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

/** そのタグのソースの橋に、昇格（osascript・sudo・chown・elevate）の目印が残っていれば投げる。タグが無くても投げる */
export function assertBridgeTagClean(tag, git = runGit) {
  try { git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]); } catch { throw new Error(`Bridge tag ${tag} does not exist in this checkout (publish it first, with tags fetched)`); }
  for (const { file, pattern } of ESCALATION_CHECKS) {
    let source;
    try { source = git(['show', `refs/tags/${tag}:${file}`]); } catch { throw new Error(`Bridge tag ${tag} has no ${file}`); }
    const found = pattern.exec(source);
    if (found) throw new Error(`Bridge tag ${tag} still escalates privileges: ${file} contains "${found[0]}" (the non-escalating bridge #399 must ship in the last old-id version first)`);
  }
}

/**
 * N より後の版を公開する前に、旧 id のユーザーが持つ橋が昇格しない形か確かめる（公開のジョブ。タグのある checkout で走る）。
 * - 版 N（v<N>）のタグがあり、その橋に昇格が残っていないこと。N の Release が無ければ、N の zip の添え直し（reattachBridgeAssets）も止まる
 * - 出す版より小さい版のうち、公開済みの一番新しい α のタグ（旧 id の α で、利用者が受け取っている物）の橋も同じく昇格しないこと。
 *   integ が #399 を含む main を取り込む前に出した α は古い橋を持つので、新 id の α はその後でないと出せない。
 *   α の利用者は β・安定版（`v*`）も受け取るが、旧 id の latest-mac.yml は N で止まり N より新しい旧 id の版は来ないので、
 *   α より大きい版の β・安定版（0.49.1 以上など）でも、その α が古い橋のままなら止める（α より小さい 0.49.0-beta.x は見ない）
 */
export function assertBridgeReady({ version, bridgeVersion = MAC_BRIDGE_VERSION, git = runGit }) {
  if (!bridgeApplies(version, bridgeVersion)) return;
  assertBridgeTagClean(releaseTag(bridgeVersion), git);
  const earlier = git(['tag', '--list', `${ALPHA_TAG_PREFIX}*`]).split(/\r?\n/).map(tag => ({ tag, version: versionOfTag(tag.trim()) }))
    .filter(entry => entry.version && compareVersions(entry.version, version) < 0).sort((a, b) => compareVersions(b.version, a.version));
  if (earlier.length) assertBridgeTagClean(earlier[0].tag.trim(), git);
}

function sha512Of(bytes) {
  return crypto.createHash('sha512').update(bytes).digest('base64');
}

/** 公開済みの版 N の Release から、feed と zip（と blockmap）を directory へ落とす。gh は GH_TOKEN・GH_REPO で認証・対象を決める */
export function ghDownload({ bridgeVersion = MAC_BRIDGE_VERSION, repo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY, run = execFileSync } = {}) {
  return async (tag, directory) => {
    if (!repo) throw new Error('GH_REPO is required to fetch the bridge version assets');
    const patterns = [OLD_FEED, `Pleiad-${bridgeVersion}-mac-*.zip`, `Pleiad-${bridgeVersion}-mac-*.zip.blockmap`];
    run('gh', ['release', 'download', tag, '--repo', repo, '--dir', directory, ...patterns.flatMap(pattern => ['--pattern', pattern])], { stdio: 'inherit' });
  };
}

/**
 * 版 N の zip（x64・arm64）と blockmap を出力へ添え直し、N の feed から .dmg 項目を除いて書き出す。
 * N の feed に書かれた sha512 と、落とした zip の中身が合わなければ止まる（ここで合わない物を公開しない）。
 * 配布済みの旧い id の版は PrivateGitHubProvider.resolveFiles が feed の files 全件が Release に在ることを求めるため、
 * 添え直さない版 N の .dmg 項目は形式だけ確かめて落とし・写しを省き、出力の feed の files からも除く。
 * @param {object} o
 * @param {string} o.output  公開する物を集めたフォルダー（新しい版の物が入っている）
 * @param {(tag: string, directory: string) => Promise<void>} o.download  版 N の Release から落とす
 * @returns {Promise<{ version: string, files: string[] }>}
 */
export async function reattachBridgeAssets({ output, download, bridgeVersion = MAC_BRIDGE_VERSION, channel = DEFAULT_CHANNEL }) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-bridge-'));
  // 版 N が公開されたのは既定の channel だけなので、取り元は N の latest-mac.yml。置き先の名前は channel の旧い id 用の feed
  const target = macFeedNames(channel).oldFeed;
  try {
    await download(releaseTag(bridgeVersion), work);
    const feedText = await fs.readFile(path.join(work, OLD_FEED), 'utf8').catch(() => { throw new Error(`Missing ${OLD_FEED} in v${bridgeVersion}`); });
    const feed = parse(feedText);
    if (feed?.version !== bridgeVersion || !Array.isArray(feed.files) || !feed.files.length) throw new Error(`Invalid ${OLD_FEED} in v${bridgeVersion}`);
    const prefix = `Pleiad-${bridgeVersion}-mac-`;
    const copies = [];
    const zipFiles = [];
    for (const file of feed.files) {
      if (typeof file?.url !== 'string' || path.basename(file.url) !== file.url) throw new Error(`Unsafe or unexpected file in ${OLD_FEED}: ${file?.url}`);
      if (file.url.endsWith('.dmg')) {
        if (!file.url.startsWith(prefix)) throw new Error(`Unsafe or unexpected file in ${OLD_FEED}: ${file.url}`);
        continue;
      }
      if (!file.url.endsWith('.zip')) throw new Error(`Unsafe or unexpected file in ${OLD_FEED}: ${file.url}`);
      const bytes = await fs.readFile(path.join(work, file.url)).catch(() => { throw new Error(`Missing asset: ${file.url}`); });
      if (sha512Of(bytes) !== file.sha512) throw new Error(`Checksum mismatch: ${file.url}`);
      copies.push(file.url);
      zipFiles.push(file);
      const blockmap = `${file.url}.blockmap`;
      if ((await fs.stat(path.join(work, blockmap)).catch(() => null))?.isFile()) copies.push(blockmap);
    }
    if (feed.path !== undefined && (typeof feed.path !== 'string' || path.basename(feed.path) !== feed.path || !feed.path.endsWith('.zip'))) {
      throw new Error(`Unsafe or unexpected path in ${OLD_FEED}: ${feed.path}`);
    }
    const outputFeed = { ...feed, files: zipFiles };
    try { assertFrozenOldFeed(outputFeed, OLD_FEED, bridgeVersion); } catch { throw new Error(`Invalid ${OLD_FEED} in v${bridgeVersion}`); }
    for (const arch of ARCHS) if (!zipFiles.some(file => file.url.includes(`-mac-${arch}.`))) throw new Error(`Missing macOS ${arch} ZIP in v${bridgeVersion}`);
    const present = new Set(await fs.readdir(output));
    for (const name of [...copies, target]) if (present.has(name)) throw new Error(`Bridge asset collides with a new asset: ${name}`);
    for (const name of copies) await fs.copyFile(path.join(work, name), path.join(output, name), fs.constants.COPYFILE_EXCL);
    await fs.writeFile(path.join(output, target), stringify(outputFeed));
    return { version: bridgeVersion, files: copies };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
