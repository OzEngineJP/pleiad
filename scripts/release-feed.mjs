import { parse } from 'yaml';
import releaseChannel from '../desktop/release-channel.cjs';

const { KINDS, versionOfTag, releaseKind, builderChannel, feedFiles } = releaseChannel;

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
  const [windowsFeed, macFeed] = feedFiles(kind);
  const foreign = KINDS.filter(other => builderChannel(other) !== builderChannel(kind)).flatMap(feedFiles);
  if (names.some(n => foreign.includes(n))) throw new Error('Update feed of another channel is published');
  const manifests = release.assets.filter(a => [windowsFeed, macFeed].includes(a.name));
  if (!manifests.some(a => a.name === windowsFeed)) throw new Error('Windows update feed is missing');
  if (names.some(n => /\.(dmg|zip)$/.test(n)) && !manifests.some(a => a.name === macFeed)) throw new Error('macOS update feed is missing');
  for (const asset of manifests) {
    const feed = parse(gh(['api', `repos/${repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream']));
    if (feed.version !== version || !feed.files?.length || feed.files.some(f => !names.includes(f.url))) throw new Error(`Published update feed is inconsistent: ${asset.name}`);
  }
  return { tag, published: true, manifests: manifests.map(a => a.name) };
}
