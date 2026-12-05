// 配布の版の種類（安定版・β・α）と、その版のタグ・更新フィード（electron-updater が読む yml）の名前を決める 1 か所。
// アプリの更新の確認（desktop/update-auth.cjs・desktop/updates.cjs）と、配布のスクリプト（scripts/release-*.mjs・
// electron-builder.release.cjs・.github/workflows/evaluation-release.yml）が同じ答えを使う（docs/desktop-releases.md「α 版」）。
//
// α は同じ配布先（GitHub の Releases）に、semver として読めないタグ（alpha-v<版>）と α だけのフィード（alpha.yml・alpha-mac.yml）で置く。
// こうすると、α を知らない版（今までに配った版すべて）は α を選ばない:
//   1. 先行版も受け取る利用者の provider は、タグから v を外して semver で読めるものだけを候補にする（alpha-v… は読めない）
//   2. 正式な版だけの利用者は /releases/latest を読み、GitHub はここにプレリリースを返さない
//   3. 仮に選んでも、α の Release には latest*.yml が無いので、electron-updater は何も入れずに確認を失敗で終える

const { macFeedNames } = require('./mac-feeds.cjs');

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-(beta|alpha)\.(\d+))?$/;
const ALPHA_TAG_PREFIX = 'alpha-v';
const KINDS = ['stable', 'beta', 'alpha'];

/** 版の種類。配布の形（X.Y.Z・X.Y.Z-beta.N・X.Y.Z-alpha.N）でなければ null */
function releaseKind(version) {
  const match = VERSION.exec(String(version ?? ''));
  if (!match) return null;
  return match[4] ?? 'stable';
}

/** 版のタグ。α は alpha-v<版>（semver として読めない形にして、α を知らない版の候補から外す）。それ以外は v<版> */
function releaseTag(version) {
  const kind = releaseKind(version);
  if (!kind) throw new Error(`Unsupported release version: ${version}`);
  return kind === 'alpha' ? `${ALPHA_TAG_PREFIX}${version}` : `v${version}`;
}

/** タグから版を読む。α の版は alpha-v の、それ以外は v のタグだけを受ける（取り違えたタグは null） */
function versionOfTag(tag) {
  const text = String(tag ?? '');
  const alpha = text.startsWith(ALPHA_TAG_PREFIX);
  const version = alpha ? text.slice(ALPHA_TAG_PREFIX.length) : text.startsWith('v') ? text.slice(1) : null;
  const kind = releaseKind(version);
  if (!kind || (kind === 'alpha') !== alpha) return null;
  return version;
}

/** electron-builder の publish の channel。フィードの名前の元（channel.yml・channel-mac.yml）。α だけ別にする */
function builderChannel(kind) {
  if (!KINDS.includes(kind)) throw new Error(`Unsupported release kind: ${kind}`);
  return kind === 'alpha' ? 'alpha' : 'latest';
}

/**
 * 更新フィードの名前（拡張子なし）。electron-updater の Provider.getChannelFilePrefix と同じ規則
 * （Windows は名前だけ・mac は -mac・Linux は -linux と x64 以外の CPU）。
 * mac の名前は desktop/mac-feeds.cjs の macFeedNames（#134 の bundle id 移行。名前を決める唯一の場所）から取る。
 * 論理の channel は builderChannel(kind)（α は alpha、それ以外は latest）で、identity が
 *   'old'（既定。旧い id の版が読む <channel>-mac。latest-mac・alpha-mac）か
 *   'new'（新しい id の版が読む pleiad-mac・pleiad-alpha-mac）かを選ぶ
 */
function feedName({ kind, platform, arch = process.arch, identity = 'old' }) {
  const base = builderChannel(kind);
  if (platform === 'darwin') {
    if (identity !== 'old' && identity !== 'new') throw new Error(`Unsupported app identity: ${identity}`);
    const names = macFeedNames(base);
    return identity === 'new' ? names.newChannelName : names.oldFeed.replace(/\.yml$/, '');
  }
  if (platform === 'linux') return `${base}-linux${arch === 'x64' ? '' : `-${arch}`}`;
  return base;
}

function feedFile(options) { return `${feedName(options)}.yml`; }

/** その種類の Release に必ず載るフィード（Windows と、旧い id の mac）。新しい id の mac は newIdFeedFile */
function feedFiles(kind) { return [feedFile({ kind, platform: 'win32' }), feedFile({ kind, platform: 'darwin' })]; }

/** 新しい id（dev.pleiad.desktop）の mac の版が読むフィード（pleiad-mac.yml・pleiad-alpha-mac.yml） */
function newIdFeedFile(kind) { return feedFile({ kind, platform: 'darwin', identity: 'new' }); }

/** その種類の Release に載りうるフィードすべて（Windows・旧い id の mac・新しい id の mac）。ほかの種類の Release に載せない物の一覧に使う */
function allFeedFiles(kind) { return [...feedFiles(kind), newIdFeedFile(kind)]; }

/**
 * 配布の CI（PowerShell の手順など、このモジュールを読み込めない所）が使う形。タグを確かめて、版・種類・フィードの名前を返す。
 * 手元の package.json の版と合わなければ失敗にする（タグと作る物の取り違えを止める）
 */
function describeTag(tag, packageVersion) {
  const version = versionOfTag(tag);
  if (!version) throw new Error(`Unsupported release tag: ${tag}`);
  if (packageVersion !== undefined && packageVersion !== version) throw new Error(`Tag ${tag} does not match package version ${packageVersion}`);
  const kind = releaseKind(version);
  const [windowsFeed, macFeed] = feedFiles(kind);
  return { tag, version, kind, prerelease: kind !== 'stable', windowsFeed, macFeed, newIdMacFeed: newIdFeedFile(kind) };
}

module.exports = { VERSION, ALPHA_TAG_PREFIX, KINDS, releaseKind, releaseTag, versionOfTag, builderChannel, feedName, feedFile, feedFiles, newIdFeedFile, allFeedFiles, describeTag };

// node desktop/release-channel.cjs <タグ> → {"tag","version","kind","prerelease","windowsFeed","macFeed"}（package.json の版と照らす）
if (require.main === module) {
  try {
    const pkg = require('../package.json');
    process.stdout.write(`${JSON.stringify(describeTag(process.argv[2], pkg.version))}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
