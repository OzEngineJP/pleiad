import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { parse, stringify } from 'yaml';
import { fileURLToPath } from 'node:url';
import { macFeedNames, macFeedsIn, classifyMacFeed, NEW_BUNDLE_ID, MAC_BRIDGE_VERSION, assertFrozenOldFeed, bridgeApplies } from './mac-bridge-release.mjs';
import releaseChannel from '../desktop/release-channel.cjs';

const { KINDS, releaseKind, builderChannel, feedFile, allFeedFiles } = releaseChannel;

export async function prepareArtifacts(directory, version, percentage, notes, platforms) {
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) throw new Error('Rollout must be 0–100');
  const kind = releaseKind(version);
  if (!kind) throw new Error('Invalid version');
  const names = await fs.readdir(directory);
  // α の Release に latest*.yml（β・安定版の利用者が読むフィード）を、β・安定版に alpha*.yml を載せない（docs/desktop-releases.md「α 版」）
  const foreign = KINDS.filter(other => builderChannel(other) !== builderChannel(kind)).flatMap(allFeedFiles);
  const stray = names.filter(n => foreign.includes(n));
  if (stray.length) throw new Error(`Update feeds of another channel: ${stray.join(', ')}`);
  let manifest;
  if (names.includes('RELEASE-PLATFORMS.json')) {
    manifest = JSON.parse(await fs.readFile(path.join(directory, 'RELEASE-PLATFORMS.json'), 'utf8'));
    if (manifest.version !== version || !['windows', 'all'].includes(manifest.platforms)) throw new Error('Invalid release platform manifest');
    if (platforms && platforms !== manifest.platforms) throw new Error('Release platforms cannot change after packaging');
  }
  platforms ||= manifest?.platforms || 'all';
  if (!['windows', 'all'].includes(platforms)) throw new Error('Release platforms must be windows or all');
  if (platforms === 'windows' && names.some(n => /\.(dmg|zip)$/.test(n) || classifyMacFeed(n))) throw new Error('Unexpected macOS assets in Windows release');
  // β・安定版は latest*.yml（prerelease の印で β と安定版を分ける。段階配布の途中も同じ）、α は alpha*.yml。
  // 名前は desktop/release-channel.cjs の feedFile が決める（mac は desktop/mac-feeds.cjs の macFeedNames から）。
  // 新しい id の feed（macOS bundle id 移行、scripts/mac-bridge-release.mjs）は別で、そのとき同じ channel の旧い id の feed は版 N のまま。
  // 名前は、この Release の channel（latest か alpha）も、ほかに載った channel も macFeedNames（desktop/mac-feeds.cjs）だけで決まる
  const channel = builderChannel(kind);
  const feeds = platforms === 'windows' ? [] : macFeedsIn(names);
  if (platforms !== 'windows' && !feeds.some(feed => feed.channel === channel)) feeds.unshift({ ...macFeedNames(channel), hasNew: false, hasOld: false });
  // 橋の版 N より後の mac の版は、新しい id の feed（pleiad-mac.yml・pleiad-alpha-mac.yml・pleiad-<channel>-mac.yml）が必須で、旧い id の feed は必ず版 N のまま。
  // 新しい feed が欠けた Release は、旧い id の feed に新しい id の版を載せたまま公開できてしまう（旧い id の版が id の違う版を入れて壊れる）ので、ここで止める
  const afterBridge = platforms !== 'windows' && bridgeApplies(version);
  if (afterBridge) {
    for (const feed of feeds) {
      if (!feed.hasNew) throw new Error(`Missing macOS new-id update feed: ${feed.newFeed} (required for ${version}, after ${MAC_BRIDGE_VERSION})`);
      if (!feed.hasOld) throw new Error(`Missing macOS old-id update feed: ${feed.oldFeed} (must stay on ${MAC_BRIDGE_VERSION})`);
    }
  }
  const metadata = [{ name: feedFile({ kind, platform: 'win32' }) }, ...feeds.flatMap(feed => [{ name: feed.oldFeed, role: 'old', hasNew: feed.hasNew }, ...(feed.hasNew ? [{ name: feed.newFeed, role: 'new' }] : [])])];
  const changes = [];
  for (const { name, role, hasNew } of metadata) {
    const data = parse(await fs.readFile(path.join(directory, name), 'utf8'));
    const frozen = role === 'old' && (afterBridge || hasNew);
    if (frozen) {
      try { assertFrozenOldFeed(data, name); } catch (error) { throw new Error(`Invalid metadata: ${name} (${error.message})`); }
    } else if (data.version !== version || !data.files?.length) throw new Error(`Invalid metadata: ${name}`);
    if (role === 'new' && data.bundleId !== NEW_BUNDLE_ID) throw new Error(`Invalid metadata: ${name} bundleId`);
    for (const file of data.files) {
      if (path.basename(file.url) !== file.url || !names.includes(file.url)) throw new Error(`Missing or unsafe asset: ${file.url}`);
      const bytes = await fs.readFile(path.join(directory, file.url));
      if (crypto.createHash('sha512').update(bytes).digest('base64') !== file.sha512) throw new Error(`Checksum mismatch: ${file.url}`);
    }
    // Metadata must carry both CPU architectures; never publish a partial matrix.
    if (role) {
      for (const arch of ['x64', 'arm64']) if (!data.files.some(f => f.url.includes(arch) && f.url.endsWith('.zip'))) throw new Error(`Missing macOS ${arch} ZIP`);
    }
    // 版 N のまま動かさない feed には、この版のリリースノートを付けない
    changes.push([name, { ...data, stagingPercentage: percentage, ...(notes && !frozen ? { releaseNotes: notes } : {}) }]);
  }
  // NSIS builds one installer containing both architectures when built together.
  if (!names.some(n => n.endsWith('.exe')) || (platforms === 'all' && !names.some(n => n.endsWith('.dmg')))) throw new Error('Missing installer for a selected platform');
  for (const [name, data] of changes) await fs.writeFile(path.join(directory, name), stringify(data));
  await fs.writeFile(path.join(directory, 'RELEASE-PLATFORMS.json'), JSON.stringify({ version, platforms }, null, 2) + '\n');
  if (!names.includes('RELEASE-PLATFORMS.json')) names.push('RELEASE-PLATFORMS.json');
  const checksums = [];
  for (const name of names.filter(n => /\.(exe|dmg|zip|blockmap|yml)$/.test(n) || ['RELEASE-PLATFORMS.json', 'Pleiad-Evaluation.cer', 'evaluation-certificate.ps1', 'SIGNING-INFO.json', 'BUILD-INFO.json'].includes(n)).sort()) {
    checksums.push(`${crypto.createHash('sha256').update(await fs.readFile(path.join(directory, name))).digest('hex')}  ${name}`);
  }
  await fs.writeFile(path.join(directory, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, version, percentage, notesFile, platforms] = process.argv.slice(2);
  await prepareArtifacts(directory, version, Number(percentage), notesFile ? await fs.readFile(notesFile, 'utf8') : null, platforms);
}
