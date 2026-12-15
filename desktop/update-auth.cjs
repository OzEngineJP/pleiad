const fs = require('node:fs/promises');
const path = require('node:path');
const { run } = require('./process.cjs');
const { parse } = require('yaml');
const { DEFAULT_CHANNEL, macFeedNames, newFeedChannelName } = require('./mac-feeds.cjs');
const { ALPHA_TAG_PREFIX, releaseKind, releaseTag, versionOfTag, feedName, newIdFeedFile } = require('./release-channel.cjs');

/** execFile の形（失敗は投げる）。中は core/process.mjs の run() */
async function runFile(command, args, options) {
  const result = await run(command, args, options);
  if (result.startError) throw Object.assign(new Error(result.startError), { code: result.startCode ?? 'SPAWN', stdout: result.stdout, stderr: result.stderr });
  if (result.timedOut) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', stdout: result.stdout, stderr: result.stderr });
  if (result.exitCode !== 0) throw Object.assign(new Error(`${command} exited ${result.exitCode}`), { code: result.exitCode ?? 'EXIT', stdout: result.stdout, stderr: result.stderr });
  return { stdout: result.stdout, stderr: result.stderr };
}

// 配布先は public なので、トークンが無くても更新は取れる（認証なしは 1 IP で 1 時間 60 回まで）。
// トークンがあればレート制限を避けるために使う。取れなければ null を返す。
async function resolveGitHubToken({ env = process.env, run = runFile, platform = process.platform } = {}) {
  // Credentials stay in Electron main memory: never save them in update
  // preferences, the renderer, package metadata, or the server environment.
  const existing = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (existing?.trim()) return existing.trim();
  const commands = ['gh'];
  if (platform === 'win32') {
    if (env.ProgramFiles) commands.push(path.join(env.ProgramFiles, 'GitHub CLI', 'gh.exe'));
    if (env.LOCALAPPDATA) commands.push(path.join(env.LOCALAPPDATA, 'Programs', 'GitHub CLI', 'gh.exe'));
  }
  for (const command of commands) {
    try {
      const { stdout } = await run(command, ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8', timeout: 10000, maxBuffer: 16384, windowsHide: true, env,
      });
      if (stdout.trim()) return stdout.trim();
    } catch { /* CLI errors can contain credentials; never forward them. */ }
  }
  return null;
}

// electron-updater は /releases の先頭のプレリリースをそのまま最新とみなす。GitHub はこの一覧を
// タグ名の文字列順で返すため v0.1.0-beta.9 が beta.11 より前に来て、beta.10 以降が見えなくなる。
// プレリリースも含めて探すときは、版番号を semver で比べて一番新しいものを選ぶ。
function newestReleaseProvider({ macNewId = false, distribution = DEFAULT_CHANNEL } = {}) {
  const updaterDir = path.dirname(require.resolve('electron-updater/package.json'));
  const semver = require(require.resolve('semver', { paths: [updaterDir] }));
  const { PrivateGitHubProvider } = require('electron-updater/out/providers/PrivateGitHubProvider');
  return class NewestReleaseProvider extends PrivateGitHubProvider {
    constructor(options, updater, runtimeOptions) { super(options, updater, options.token || null, runtimeOptions); }
    // トークンが無いときは authorization を付けない（`token undefined` を送ると 401 になる）。
    configureHeaders(accept) {
      return this.token ? super.configureHeaders(accept) : { accept };
    }
    // インストーラーと blockmap は API の資産の URL（/releases/assets/<番号>）ではなく、公開の配布の URL
    // （/releases/download/v<版>/<名前>）から取る。資産の URL は名前を含まないので、electron-updater が
    // CPU に合う Pleiad-<版>-win-x64.exe を選べず一覧の先頭の両方入り（2 倍の大きさ）を取り、blockmap の URL も
    // 作れずに差分の取得が毎回失敗して全体を取っていた（0.8.0）。配布の URL は API の回数の上限にも数えられない
    resolveFiles(updateInfo) {
      const files = super.resolveFiles(updateInfo).map(file => {
        const name = path.posix.basename(file.info.url).replace(/ /g, '-');
        const asset = updateInfo.assets.find(it => it?.name === name);
        return asset?.browser_download_url ? { ...file, url: new URL(asset.browser_download_url) } : file;
      });
      this.fileSizes = new Map(files.map(file => [file.url.href, file.info.size]));
      return files;
    }
    // 差分の元は、前回の更新で取って手元に残したインストーラー（installer.exe）。0.8.0 までの版は両方入りを取っていたので、
    // それが残っていれば、前の版の blockmap も両方入りのものを使う（中の x64 の部分がそのまま使え、取る量は変わらない）。
    // 違う blockmap と組むと、組み上げた後の検査で落ちて全体を取り直す
    async getBlockMapFiles(baseUrl, oldVersion, newVersion, oldBlockMapFileBaseUrl = null) {
      const [oldUrl, newUrl] = await super.getBlockMapFiles(baseUrl, oldVersion, newVersion, oldBlockMapFileBaseUrl);
      // 標準の実装は、新しい版の URL の版の文字を前の版に置き換えるだけで、タグの頭（v・alpha-v）は新しい版のまま残す。
      // α と β・安定版をまたぐ更新（α を外した後の β、β から α）では、前の版のタグの置き場を指すよう直す
      const tagDir = /^(.*\/releases\/download\/)[^/]+(\/[^/]+)$/.exec(oldUrl.pathname);
      if (tagDir && releaseKind(oldVersion)) oldUrl.pathname = `${tagDir[1]}${releaseTag(oldVersion)}${tagDir[2]}`;
      const archName = `-${process.arch}.exe.blockmap`;
      const cacheDir = this.updater.downloadedUpdateHelper?.cacheDir;
      // electron-updater は、落とした版の blockmap を cacheDir/current.blockmap に写し、次の差分で「前の版の blockmap」に使う。
      // だが installer.exe（差分の元）は、更新を入れて初めて入っている版に替わる。入れないまま次の版が出ると、
      // 最後に落とした版の blockmap と入っている版のインストーラーという食い違った組になり、組み上げた後の検査で落ちて
      // 全体を取り直していた。写しは使わせず（消すと取り直す）、入っている版の blockmap を配布の URL から取らせる（約 0.17 MB）。
      // Mac の zip（update.zip）の差分も同じ仕組みなので、この早期 return より前で消す
      if (cacheDir) await fs.rm(path.join(cacheDir, 'current.blockmap'), { force: true }).catch(() => {});
      if (!oldUrl.pathname.endsWith(archName) || !cacheDir) return [oldUrl, newUrl];
      // 両方入りは片方だけの約 2 倍の大きさなので、新しいインストーラーとの大きさの比で見分ける
      const newSize = this.fileSizes?.get(baseUrl.href);
      const cachedSize = await fs.stat(path.join(cacheDir, 'installer.exe')).then(s => s.size, () => 0);
      if (!newSize || cachedSize < newSize * 1.5) return [oldUrl, newUrl];
      const combined = new URL(oldUrl);
      combined.pathname = oldUrl.pathname.slice(0, -archName.length) + '.exe.blockmap';
      return [combined, newUrl];
    }
    // 配布先は public なので、取るときにトークンは送らない
    get fileExtraDownloadHeaders() {
      return { accept: 'application/octet-stream' };
    }
    // GitHub の配信は複数の範囲をまとめた要求に 501 を返す。差分は範囲を 1 つずつ取る（標準の GitHubProvider と同じ）
    get isUseMultipleRangeRequest() {
      return false;
    }
    // 見つけた版に、入っている版からの途中の版のノートを添える（画面の「新しいバージョン」の一覧）。
    // 一覧が取れなかったときは何も添えず、画面は見つけた版のノートだけを出す（確認は失敗させない）。
    // 標準の実装はフィードの名前（latest*.yml）を Release を選ぶ前に決める。α の利用者は α の Release（alpha*.yml）も
    // β・安定版の Release（latest*.yml）も選ぶので、先に Release を選び、選んだ版の種類のフィードを標準の読み込みに渡す
    async getLatestVersion() {
      this.releaseList = null;
      this.picked = await this.pickRelease();
      let result;
      try { result = await super.getLatestVersion(); } finally { this.picked = null; }
      const current = this.updater.currentVersion?.version;
      const releases = current ? notesBetween(this.releaseList, current, result.version, semver, { alpha: this.alpha }) : [];
      if (releases.length) result.pleiadReleases = releases;
      return result;
    }
    // フィードの名前は desktop/release-channel.cjs の feedName だけで決める（α の Release は alpha*.yml だけを持ち、latest*.yml を持たない）。
    // 新しい id の mac の版（macNewId）は、feedName の identity: 'new'（pleiad-mac・pleiad-alpha-mac。名前は desktop/mac-feeds.cjs の macFeedNames）を入口にする。
    // 配布の channel（distribution。既定以外は試験用の別 channel）が指定されていれば、それが入口
    getDefaultChannelName() {
      const kind = this.picked ? releaseKind(versionOfTag(this.picked.tag_name)) : null;
      const options = { kind: kind ?? 'stable', platform: this.runtimeOptions.platform, arch: process.env.TEST_UPDATER_ARCH || process.arch };
      if (macNewId && options.platform === 'darwin') return distribution !== DEFAULT_CHANNEL ? newFeedChannelName(null, distribution) : feedName({ ...options, identity: 'new' });
      return feedName(options);
    }
    // 標準の PrivateGitHubProvider は getDefaultChannelName だけで名前を作る。GitHubProvider と同じ入口を踏んでも、名前は 1 つに決まる
    getCustomChannelName() { return this.getDefaultChannelName(); }
    async getLatestVersionInfo(cancellationToken) {
      return this.picked ?? this.pickRelease(cancellationToken);
    }
    // α を受け取る利用者か（desktop/updates.cjs の applyChannel が updater.channel を 'alpha' にする。この provider は
    // それ以外に updater.channel を読まない）。α は先行版も受け取る利用者の上にだけ立つ
    get alpha() {
      return this.updater.channel === 'alpha' && this.updater.allowPrerelease === true;
    }
    async pickRelease(cancellationToken) {
      const json = 'application/vnd.github.v3+json';
      const listUrl = new URL(`${this.basePath}?per_page=100`, this.baseUrl);
      // 標準の実装は失敗を包み直して HTTP の状態コードを落とすので、状態コードでエラー文を分けられるよう自前で取る
      if (!this.updater.allowPrerelease) {
        const url = new URL(`${this.basePath}/latest`, this.baseUrl);
        const latest = JSON.parse(await this.httpRequest(url, this.configureHeaders(json), cancellationToken));
        // 正式な版だけを受ける利用者にも、途中の先行版のノートを見せるので、一覧も取る。失敗しても更新の確認は続ける
        try { this.releaseList = JSON.parse(await this.httpRequest(listUrl, this.configureHeaders(json), cancellationToken)); } catch { this.releaseList = null; }
        return latest;
      }
      const list = JSON.parse(await this.httpRequest(listUrl, this.configureHeaders(json), cancellationToken));
      this.releaseList = list;
      return newestRelease(list, semver, { alpha: this.alpha });
    }
  };
}

/**
 * Release のタグの版。β・安定版の利用者は、今までどおり v を外して semver で読めるタグだけ（alpha-v… は読めないので候補に入らない。
 * 公開済みの全ての版も同じ読み方）。α の利用者は、それに加えて alpha-v<X.Y.Z-alpha.N> のタグを読む。
 * α の版は alpha-v のタグにだけ置く。v のタグに α の版があっても（出し間違い）、誰にも選ばせない
 */
function tagVersion(tag, semver, { alpha = false } = {}) {
  const text = String(tag ?? '');
  if (text.startsWith(ALPHA_TAG_PREFIX)) return alpha ? versionOfTag(text) : null;
  const version = semver.valid(text.replace(/^v/, ''));
  return version && semver.prerelease(version)?.[0] !== 'alpha' ? version : null;
}

const NOTE_LIMIT = 4000, NOTES_LIMIT = 100000;
/**
 * GitHub の Releases の一覧から、from < 版 ≤ to の版のノートを新しい順で作る。
 * 本文は配布時に作った「# Pleiad 版 / 日付 · 題 / 見出しと箇条書き」の形（scripts/release-info.mjs）。先頭の 2 つを題と日付に分ける。
 * 本文は信用できない入力なので、ここでは文字数を切るだけで、画面が renderMarkdown を通して出す
 */
function notesBetween(list, from, to, semver, options) {
  if (!Array.isArray(list) || !semver.valid(from) || !semver.valid(to)) return [];
  const out = [];
  let total = 0;
  const entries = list.filter(release => release && !release.draft && tagVersion(release.tag_name, semver, options))
    .map(release => ({ release, version: tagVersion(release.tag_name, semver, options) }))
    .filter(({ version }) => semver.gt(version, from) && semver.lte(version, to))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  for (const { release, version } of entries) {
    let body = typeof release.body === 'string' ? release.body.replace(/\r\n/g, '\n').trim() : '';
    let date = typeof release.published_at === 'string' ? release.published_at.slice(0, 10) : '';
    let title = typeof release.name === 'string' ? release.name : '';
    const head = /^# [^\n]*\n+(\d{4}-\d{2}-\d{2}) · ([^\n]*)(?:\n+|$)/.exec(body);
    if (head) { date = head[1]; title = head[2]; body = body.slice(head[0].length); }
    body = body.slice(0, NOTE_LIMIT);
    total += body.length;
    if (total > NOTES_LIMIT) break;
    out.push({ version, date, title, body });
  }
  return out;
}

/** 先行版も受け取る利用者の Release の選び方。下書きを除き、版を semver で比べて一番新しいもの（options.alpha のときだけ α のタグも候補） */
function newestRelease(list, semver, options) {
  const version = release => tagVersion(release.tag_name, semver, options);
  const newest = list.filter(release => !release.draft && version(release))
    .sort((a, b) => semver.rcompare(version(a), version(b)))[0];
  if (newest) return newest;
  const error = new Error('No release found');
  error.code = 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND';
  throw error;
}

// 新しい id の mac の版が更新の入口にする feed。名前は desktop/mac-feeds.cjs の 1 か所で決まる（electron-updater は `<channel>.yml` を取る）
const NEW_ID_MAC_CHANNEL = macFeedNames().newChannelName;
const BRIDGE_FEED_TIMEOUT_MS = 20000;
const BRIDGE_FEED_LIMIT = 100000;
const NAME_PART = /^[A-Za-z0-9_.-]+$/;

/**
 * 配布先の最新の Release にある pleiad-mac.yml（mac の橋の入口。desktop/mac-bridge.cjs）を取る。
 * 返すのは { text, baseUrl }。Release が無い・資産が無い・取れないは null（今までどおりの確認に進む）。
 * 資産は公開の配布の URL（browser_download_url）から取る。トークンは API の一覧にだけ付ける
 */
/** API の一覧の応答の ETag と本文。条件つきの要求（If-None-Match）の 304 は API の回数の上限に数えられないので、確認のたびの呼び出しを軽くする */
const bridgeApiCache = new Map();

async function fetchBridgeFeed({ config, token, allowPrerelease, alpha = false, channel = DEFAULT_CHANNEL, fetchFn = globalThis.fetch, cache = bridgeApiCache }) {
  macFeedNames(channel); // 使えない channel は取りに行く前に止める
  if (!NAME_PART.test(config?.owner ?? '') || !NAME_PART.test(config?.repo ?? '')) return null;
  const updaterDir = path.dirname(require.resolve('electron-updater/package.json'));
  const semver = require(require.resolve('semver', { paths: [updaterDir] }));
  const headers = { accept: 'application/vnd.github.v3+json', 'user-agent': 'Pleiad', ...(token ? { authorization: `token ${token}` } : {}) };
  const api = `https://api.github.com/repos/${config.owner}/${config.repo}/releases`;
  const get = async url => {
    const key = `${token ? 'auth' : 'public'} ${url}`;
    const cached = cache.get(key);
    const response = await fetchFn(url, {
      headers: { ...headers, ...(cached?.etag ? { 'if-none-match': cached.etag } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(BRIDGE_FEED_TIMEOUT_MS),
    });
    if (response.status === 304 && cached) return cached.body;
    if (!response.ok) return null;
    const body = await response.json();
    const etag = response.headers?.get?.('etag');
    if (etag) cache.set(key, { etag, body });
    return body;
  };
  let release;
  if (allowPrerelease) {
    const list = await get(`${api}?per_page=100`);
    if (!list) return null;
    // α を受け取る利用者（desktop/updates.cjs の applyChannel）には α のタグも候補に入れる。α を知らない読み方では alpha-v のタグは選ばれない
    try { release = newestRelease(list, semver, { alpha: alpha === true }); } catch { return null; }
  } else {
    release = await get(`${api}/latest`);
    if (!release) return null;
  }
  // 入口の名前は、選んだ Release の種類（β・安定版は pleiad-mac.yml、α は pleiad-alpha-mac.yml）の新しい id の feed。
  // 名前は desktop/release-channel.cjs の newIdFeedFile（desktop/mac-feeds.cjs の macFeedNames から）。配布の channel を指定したときはその channel の入口
  const newFeed = channel !== DEFAULT_CHANNEL ? macFeedNames(channel).newFeed : newIdFeedFile(releaseKind(versionOfTag(release?.tag_name)) ?? 'stable');
  const asset = (Array.isArray(release?.assets) ? release.assets : []).find(item => item?.name === newFeed);
  if (typeof asset?.browser_download_url !== 'string') return null;
  const file = await fetchFn(asset.browser_download_url, { redirect: 'follow', signal: AbortSignal.timeout(BRIDGE_FEED_TIMEOUT_MS) });
  if (!file.ok) return null;
  const text = await file.text();
  return text.length > BRIDGE_FEED_LIMIT ? null : { text, baseUrl: asset.browser_download_url };
}

/**
 * 公開の配布先で、更新の入口の名前だけ差し替える（標準の GitHubProvider の動きは変えない）。
 * 標準の GitHubProvider は updater.channel（Updates.applyChannel が常に latest か beta に立てる）かプレリリースの名前があると
 * getDefaultChannelName ではなく getCustomChannelName(channel) で名前を作るので、両方を新しい id の feed の名前へ写す
 */
function channelGitHubProvider(distribution) {
  const { GitHubProvider } = require('electron-updater/out/providers/GitHubProvider');
  return class ChannelGitHubProvider extends GitHubProvider {
    getCustomChannelName(channel) { return newFeedChannelName(channel, distribution); }
    getDefaultChannelName() { return newFeedChannelName(null, distribution); }
  };
}

/**
 * options.macNewId: 動いているのが新しい id の mac の版（isNewIdApp）。更新の入口を新しい id 用の feed（既定の channel なら pleiad-mac.yml）にする。
 * options.channel: 配布の channel（既定 latest。alpha など）。feed の名前は desktop/mac-feeds.cjs の macFeedNames で決まる
 * 旧い id の版・Windows・Linux は今までどおり（latest.yml / latest-mac.yml）
 */
async function prepareUpdateCheck(updater, configFile, authOptions, { macNewId = false, channel = DEFAULT_CHANNEL } = {}) {
  const config = parse(await fs.readFile(configFile, 'utf8'));
  if (config.provider !== 'github') return;
  if (macNewId) macFeedNames(channel); // 使えない channel は、更新の確認の前に止める
  // 公開の配布先: electron-updater の既定のままで（新しい id の mac だけ入口の名前を替える）、橋の入口（pleiad-mac.yml）をトークン無しで見る
  if (config.private !== true) {
    if (macNewId) updater.setFeedURL({ ...config, provider: 'custom', updateProvider: channelGitHubProvider(channel) });
    return { authenticated: false, bridgeFeed: (allowPrerelease, { alpha = false } = {}) => fetchBridgeFeed({ config, token: null, allowPrerelease, alpha, channel }) };
  }
  // Only the GitHub host for which we resolve authentication may receive it.
  if (config.host && config.host !== 'github.com') throw new Error('Unsupported private update host');
  const token = await resolveGitHubToken(authOptions);
  updater.setFeedURL({ ...config, token, provider: 'custom', updateProvider: newestReleaseProvider({ macNewId, distribution: channel }) });
  // 呼び出し側がエラー文を分けるための印。トークンそのものは返さない。
  // bridgeFeed は関数（JSON にすると落ちる）。トークンは閉じ込めたまま、mac の橋に配布先の pleiad-mac.yml だけを渡す
  return { authenticated: Boolean(token), bridgeFeed: (allowPrerelease, { alpha = false } = {}) => fetchBridgeFeed({ config, token, allowPrerelease, alpha, channel }) };
}

module.exports = { resolveGitHubToken, prepareUpdateCheck, fetchBridgeFeed, newestRelease, notesBetween, NEW_ID_MAC_CHANNEL };
