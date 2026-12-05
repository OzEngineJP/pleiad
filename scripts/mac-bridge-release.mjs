// macOS の bundle id 移行（#134 PR-7m）の配布の決まり。公開のジョブ（evaluation-release.yml の publish）が使う。
//
// 旧い id の版 N（橋を持つ最初の公開版）は、Squirrel.Mac が id の違う版を断るので、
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
import { parse } from 'yaml';

/** 版 N: 橋（#334）を含む最初の公開版。ここを書き換えれば、添え直す zip と latest-mac.yml の版が替わる（唯一の置き場） */
export const MAC_BRIDGE_VERSION = '0.49.0-beta.2';
export const NEW_FEED = 'pleiad-mac.yml';
export const OLD_FEED = 'latest-mac.yml';
export const NEW_BUNDLE_ID = 'dev.pleiad.desktop';
const ARCHS = ['x64', 'arm64'];
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

function parts(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`Invalid version: ${version}`);
  return { core: match.slice(1, 4).map(Number), beta: match[4] === undefined ? Infinity : Number(match[4]) };
}

/** x.y.z-beta.n と x.y.z の大小。同じ x.y.z なら正式版が上 */
export function compareVersions(a, b) {
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i += 1) if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
  return left.beta === right.beta ? 0 : left.beta < right.beta ? -1 : 1;
}

/** この版が N より後なら、2 つの feed に分けて公開する。N 自身と N より前（試験の再公開）は今までどおり latest-mac.yml だけ */
export function bridgeApplies(version, bridgeVersion = MAC_BRIDGE_VERSION) {
  return compareVersions(version, bridgeVersion) > 0;
}

/** latest-mac.yml が持つべき版。pleiad-mac.yml があれば N（動かさない）、無ければこの版 */
export function expectedOldFeedVersion({ version, hasNewFeed, bridgeVersion = MAC_BRIDGE_VERSION }) {
  return hasNewFeed ? bridgeVersion : version;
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
 * 版 N の zip（x64・arm64）と blockmap を出力へ添え直し、N の latest-mac.yml をそのまま置く。
 * N の feed に書かれた sha512 と、落とした zip の中身が合わなければ止まる（ここで合わない物を公開しない）。
 * @param {object} o
 * @param {string} o.output  公開する物を集めたフォルダー（新しい版の物が入っている）
 * @param {(tag: string, directory: string) => Promise<void>} o.download  版 N の Release から落とす
 * @returns {Promise<{ version: string, files: string[] }>}
 */
export async function reattachBridgeAssets({ output, download, bridgeVersion = MAC_BRIDGE_VERSION }) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-bridge-'));
  try {
    await download(`v${bridgeVersion}`, work);
    const feedText = await fs.readFile(path.join(work, OLD_FEED), 'utf8').catch(() => { throw new Error(`Missing ${OLD_FEED} in v${bridgeVersion}`); });
    const feed = parse(feedText);
    if (feed?.version !== bridgeVersion || !Array.isArray(feed.files) || !feed.files.length) throw new Error(`Invalid ${OLD_FEED} in v${bridgeVersion}`);
    const copies = [];
    for (const file of feed.files) {
      if (typeof file?.url !== 'string' || path.basename(file.url) !== file.url || !file.url.endsWith('.zip')) throw new Error(`Unsafe or unexpected file in ${OLD_FEED}: ${file?.url}`);
      const bytes = await fs.readFile(path.join(work, file.url)).catch(() => { throw new Error(`Missing asset: ${file.url}`); });
      if (sha512Of(bytes) !== file.sha512) throw new Error(`Checksum mismatch: ${file.url}`);
      copies.push(file.url);
      const blockmap = `${file.url}.blockmap`;
      if ((await fs.stat(path.join(work, blockmap)).catch(() => null))?.isFile()) copies.push(blockmap);
    }
    for (const arch of ARCHS) if (!feed.files.some(file => file.url.includes(`-mac-${arch}.`))) throw new Error(`Missing macOS ${arch} ZIP in v${bridgeVersion}`);
    const present = new Set(await fs.readdir(output));
    for (const name of [...copies, OLD_FEED]) if (present.has(name)) throw new Error(`Bridge asset collides with a new asset: ${name}`);
    for (const name of copies) await fs.copyFile(path.join(work, name), path.join(output, name), fs.constants.COPYFILE_EXCL);
    await fs.writeFile(path.join(output, OLD_FEED), feedText);
    return { version: bridgeVersion, files: copies };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
