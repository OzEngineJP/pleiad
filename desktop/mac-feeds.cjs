'use strict';
// macOS の更新の feed のファイル名を決める唯一の場所（#134 PR-7m）。
// アプリ（update-auth.cjs・mac-bridge.cjs）も、公開の CI の scripts（mac-bridge-release.mjs ほか）も、ここ以外で feed の名前を組み立てない。
//
// channel（latest = 既定。beta の版もここ。alpha など）ごとに 2 つの feed がある:
//   newFeed  新しい id（dev.pleiad.desktop）の版が読む。欄 bundleId つき。N の橋も読む。
//   oldFeed  旧い id の版が読む（electron-updater の `<channel>-mac.yml`）。版 N の zip を指したまま動かす物で、新しい id の版は載せない
// 名前の決まり: 既定の channel は pleiad-mac.yml / latest-mac.yml。ほかは pleiad-<channel>-mac.yml / <channel>-mac.yml
// channel を足すときは、呼び出し側に名前を書かず、macFeedNames(channel) だけを使う。

const DEFAULT_CHANNEL = 'latest';
/** 新しい id の feed の名前の頭。channel 名には使えない（旧い id の feed `<channel>-mac.yml` と見分けがつかなくなる） */
const NEW_ID_PREFIX = 'pleiad';
const CHANNEL_PATTERN = /^[a-z][a-z0-9]*$/;

/** channel 名が使える形か。使えなければ投げる（ファイル名・URL にそのまま入るので、英小文字と数字だけ） */
function assertChannel(channel) {
  if (typeof channel !== 'string' || !CHANNEL_PATTERN.test(channel) || channel === NEW_ID_PREFIX) throw new Error(`Invalid update channel: ${channel}`);
  return channel;
}

/**
 * channel の feed のファイル名。
 * @returns {{ channel: string, newFeed: string, oldFeed: string, newChannelName: string }}
 *   newChannelName は electron-updater の getDefaultChannelName に返す名前（`.yml` を付けた物が newFeed）
 */
function macFeedNames(channel = DEFAULT_CHANNEL) {
  assertChannel(channel);
  const newChannelName = channel === DEFAULT_CHANNEL ? `${NEW_ID_PREFIX}-mac` : `${NEW_ID_PREFIX}-${channel}-mac`;
  return { channel, newFeed: `${newChannelName}.yml`, oldFeed: `${channel}-mac.yml`, newChannelName };
}

/**
 * beta の版は既定の feed に載る。Release が置く新しい id の feed は pleiad-mac.yml だけで（pleiad-beta-mac.yml は置かない）、
 * beta と安定版の違いは更新の受け手の allowPrerelease で決まる。electron-updater は updater.channel = 'beta'、
 * またはプレリリースの名前（v0.50.0-beta.1 の beta）から `beta` の feed を取りに行くので、ここで既定の feed に写す
 * （404 から latest へ落ちる electron-updater の fallback に頼らない）
 */
const SHARED_FEED_CHANNELS = new Set([DEFAULT_CHANNEL, 'beta']);

/**
 * electron-updater の channel（updater.channel・options.channel・プレリリースの名前）から、新しい id の feed の channel を決める。
 * 空なら既定、beta は既定の feed、使えない名前（数字だけ・大文字・pleiad など）は既定、ほかの名前（alpha など）はそのまま
 */
function feedChannelFor(requested) {
  if (requested == null || requested === '' || SHARED_FEED_CHANNELS.has(requested)) return DEFAULT_CHANNEL;
  return typeof requested === 'string' && CHANNEL_PATTERN.test(requested) && requested !== NEW_ID_PREFIX ? requested : DEFAULT_CHANNEL;
}

/**
 * 新しい id の版が electron-updater に返す入口の名前（`.yml` なし）。
 * distribution: 配布の channel（prepareUpdateCheck の channel。既定以外ならそれが入口）。
 * 既定のときは requested（updater.channel など）を feedChannelFor で写す
 */
function newFeedChannelName(requested, distribution = DEFAULT_CHANNEL) {
  return macFeedNames(distribution !== DEFAULT_CHANNEL ? distribution : feedChannelFor(requested)).newChannelName;
}

/** ファイル名が mac の feed なら { kind: 'new' | 'old', channel }、そうでなければ null */
function classifyMacFeed(name) {
  if (typeof name !== 'string') return null;
  const added = /^pleiad-(?:([a-z][a-z0-9]*)-)?mac\.yml$/.exec(name);
  if (added) {
    const channel = added[1] ?? DEFAULT_CHANNEL;
    // 既定の channel は名前に出さない。`pleiad-latest-mac.yml` は feed ではない
    return added[1] === DEFAULT_CHANNEL ? null : { kind: 'new', channel };
  }
  const legacy = /^([a-z][a-z0-9]*)-mac\.yml$/.exec(name);
  return legacy && legacy[1] !== NEW_ID_PREFIX ? { kind: 'old', channel: legacy[1] } : null;
}

/** 配布物の名前の一覧にある mac の feed を channel ごとに集める。{ channel, newFeed, oldFeed, hasNew, hasOld } の配列（channel の並びは既定が先、あとは名前順） */
function macFeedsIn(names) {
  const found = new Map();
  for (const name of names) {
    const info = classifyMacFeed(name);
    if (!info) continue;
    const entry = found.get(info.channel) ?? { ...macFeedNames(info.channel), hasNew: false, hasOld: false };
    if (info.kind === 'new') entry.hasNew = true; else entry.hasOld = true;
    found.set(info.channel, entry);
  }
  return [...found.values()].sort((a, b) => (a.channel === DEFAULT_CHANNEL ? -1 : b.channel === DEFAULT_CHANNEL ? 1 : a.channel.localeCompare(b.channel)));
}

module.exports = { DEFAULT_CHANNEL, NEW_ID_PREFIX, macFeedNames, classifyMacFeed, macFeedsIn, feedChannelFor, newFeedChannelName };
