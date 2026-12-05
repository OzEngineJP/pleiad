import { parse } from 'yaml';
import { DEFAULT_CHANNEL, macFeedNames, classifyMacFeed, macFeedsIn, NEW_BUNDLE_ID, assertFrozenOldFeed, bridgeApplies } from './mac-bridge-release.mjs';

// Check the actual remote feed after publication. Uploading a tag/draft alone is
// not success: the updater must be able to find the version and its manifests.
export function verifyPublished({ gh, repo, tag }) {
  const release = JSON.parse(gh(['api', `repos/${repo}/releases/tags/${tag}`]));
  if (release.draft || release.tag_name !== tag) throw new Error('Release is not published');
  if (Boolean(release.prerelease) !== tag.includes('-beta.')) throw new Error('Release channel mismatch');
  if (!release.prerelease) {
    const latest = JSON.parse(gh(['api', `repos/${repo}/releases/latest`]));
    if (latest.tag_name !== tag) throw new Error(`Latest has not switched to ${tag}`);
  }
  const names = release.assets.map(a => a.name);
  const manifests = release.assets.filter(a => a.name === 'latest.yml' || classifyMacFeed(a.name));
  if (!manifests.some(a => a.name === 'latest.yml')) throw new Error('Windows update feed is missing');
  if (names.some(n => /\.(dmg|zip)$/.test(n)) && !manifests.some(a => classifyMacFeed(a.name)?.kind === 'old')) throw new Error('macOS update feed is missing');
  // 新しい id の feed がある channel は、旧い id の feed（<channel>-mac.yml）が橋の版 N のまま（scripts/mac-bridge-release.mjs）。どちらも添付を指していること
  const hasNewFeed = new Set(macFeedsIn(names).filter(entry => entry.hasNew).map(entry => entry.channel));
  // 橋の版 N より後の Release が mac の zip・dmg を持つなら、新しい id の feed が必須で、旧い id の feed は必ず版 N のまま。
  // 新しい feed が欠けると、旧い id の feed に新しい id の版が載ったまま公開されてしまう
  const afterBridge = names.some(n => /\.(dmg|zip)$/.test(n)) && bridgeApplies(tag.slice(1));
  if (afterBridge) {
    const channels = macFeedsIn(names);
    if (!channels.some(entry => entry.channel === DEFAULT_CHANNEL)) channels.unshift({ ...macFeedNames(), hasNew: false, hasOld: false });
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
    else if (feed.version !== tag.slice(1)) throw inconsistent();
    if (!feed.files?.length || feed.files.some(f => !names.includes(f.url))) throw inconsistent();
    if (info?.kind === 'new' && feed.bundleId !== NEW_BUNDLE_ID) throw inconsistent();
  }
  return { tag, published: true, manifests: manifests.map(a => a.name) };
}
