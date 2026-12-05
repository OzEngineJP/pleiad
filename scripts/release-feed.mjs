import { parse } from 'yaml';
import { macFeedNames, classifyMacFeed, macFeedsIn, NEW_BUNDLE_ID, assertFrozenOldFeed, bridgeApplies } from './mac-bridge-release.mjs';
import releaseChannel from '../desktop/release-channel.cjs';

const { KINDS, versionOfTag, releaseKind, builderChannel, feedFile, allFeedFiles } = releaseChannel;

// Check the actual remote feed after publication. Uploading a tag/draft alone is
// not success: the updater must be able to find the version and its manifests.
// β・α は prerelease、安定版だけが Latest。フィードの名前は種類ごと（desktop/release-channel.cjs の feedFiles）で、
// ほかの種類のフィード（α の Release の latest*.yml、β・安定版の alpha*.yml）が載っていたら失敗にする。
export function verifyPublished({ gh, repo, tag }) {
  const version = versionOfTag(tag);
  if (!version) throw new Error(`Unsupported release tag: ${tag}`);
  const kind = releaseKind(version);
  const release = JSON.parse(gh(['api', `repos/${repo}/releases/tags/${tag}`]));
  if (release.draft || release.tag_name !== tag) throw new Error('Release is not published');
  if (Boolean(release.prerelease) !== (kind !== 'stable')) throw new Error('Release channel mismatch');
  if (!release.prerelease) {
    const latest = JSON.parse(gh(['api', `repos/${repo}/releases/latest`]));
    if (latest.tag_name !== tag) throw new Error(`Latest has not switched to ${tag}`);
  }
  const names = release.assets.map(a => a.name);
  const windowsFeed = feedFile({ kind, platform: 'win32' });
  const foreign = KINDS.filter(other => builderChannel(other) !== builderChannel(kind)).flatMap(allFeedFiles);
  if (names.some(n => foreign.includes(n))) throw new Error('Update feed of another channel is published');
  const manifests = release.assets.filter(a => a.name === windowsFeed || classifyMacFeed(a.name));
  if (!manifests.some(a => a.name === windowsFeed)) throw new Error('Windows update feed is missing');
  const hasMacAssets = names.some(n => /\.(dmg|zip)$/.test(n));
  if (hasMacAssets && !manifests.some(a => classifyMacFeed(a.name)?.kind === 'old')) throw new Error('macOS update feed is missing');
  // 新しい id の feed がある channel は、旧い id の feed（<channel>-mac.yml）が橋の版 N のまま（scripts/mac-bridge-release.mjs）。どちらも添付を指していること
  const hasNewFeed = new Set(macFeedsIn(names).filter(entry => entry.hasNew).map(entry => entry.channel));
  // 橋の版 N より後の Release が mac の zip・dmg を持つなら、新しい id の feed が必須で、旧い id の feed は必ず版 N のまま。
  // 新しい feed が欠けると、旧い id の feed に新しい id の版が載ったまま公開されてしまう
  const afterBridge = hasMacAssets && bridgeApplies(version);
  if (afterBridge) {
    const channels = macFeedsIn(names);
    const channel = builderChannel(kind);
    if (!channels.some(entry => entry.channel === channel)) channels.unshift({ ...macFeedNames(channel), hasNew: false, hasOld: false });
    for (const entry of channels) {
      if (!entry.hasNew) throw new Error(`macOS new-id update feed is missing: ${entry.newFeed}`);
      if (!entry.hasOld) throw new Error(`macOS old-id update feed is missing: ${entry.oldFeed}`);
    }
  }
  for (const asset of manifests) {
    const feed = parse(gh(['api', `repos/${repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream']));
    const info = classifyMacFeed(asset.name);
    const frozen = info?.kind === 'old' && (afterBridge || hasNewFeed.has(info.channel));
    const inconsistent = () => new Error(`Published update feed is inconsistent: ${asset.name}`);
    if (frozen) { try { assertFrozenOldFeed(feed, asset.name); } catch { throw inconsistent(); } }
    else if (feed.version !== version) throw inconsistent();
    if (!feed.files?.length || feed.files.some(f => !names.includes(f.url))) throw inconsistent();
    if (info?.kind === 'new' && feed.bundleId !== NEW_BUNDLE_ID) throw inconsistent();
  }
  return { tag, published: true, manifests: manifests.map(a => a.name) };
}
