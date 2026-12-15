// mac の橋（#134 計画 §1.3）。製品 id を jp.ply.desktop → dev.pleiad.desktop へ替えるとき、Squirrel.Mac は「入っている版と id が違う更新」を // legacy-name-ok
// 署名の前に拒む。そこで、id を替える版（N+1）への更新だけは、動いている版（N）が自分で取り・確かめ・入れ替える。
//
//   1. 配布の最新の Release に pleiad-mac.yml（欄 bundleId）があり、その id が自分と違えば、橋に入る。無い間は今までどおり（electron-updater だけ）
//   2. zip を取り、sha512 を確かめ、ditto で展開し、署名（codesign 2 本・spctl）を全部通す。id と Team は config で替えられる（試験は別の id）
//   3. 切り離したスクリプト（mac-bridge-swap.sh。path ではなく本文を /bin/sh -c で渡す）が、自分の終了を待って入れ替え、新しい版を起こす。
//      入れ先に管理者権限が要る形なら、zip を落とす前に DMG からの入れ直しを案内し、入れ替えは試さない（昇格はしない）
//   4. 旧い版は <appData>/Pleiad/legacy-app/Pleiad.app に残す（旧い鍵束を読む子 --pleiad-legacy-secrets のため。desktop/legacy-secrets.cjs）
//   5. どの段階で失敗しても旧い版へ戻し、再インストールの案内を出す。入れ替え前に「入れ替え中」の記録（入れ先の path）を書き、
//      起動時に記録があり、入れ先が無く legacy-app だけが残っていれば、記録の入れ先へ戻す
//   6. 入るのは /Applications/Pleiad.app と ~/Applications/Pleiad.app で動いているときだけ
//
// 新しい版（N+1）を作る側・pleiad-mac.yml を作る側はここにない（PR-7m）。この版は「受け取る側」だけ。
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeOs = require('node:os');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { parse } = require('yaml');
const { run: runProcess, spawnDetached } = require('./process.cjs');

const { overlapsData } = require('../core/paths.cjs');
const { macFeedNames } = require('./mac-feeds.cjs');

const FEED_NAME = macFeedNames().newFeed;
const DEFAULT_BUNDLE_ID = 'dev.pleiad.desktop';
const DEFAULT_TEAM_ID = '84HT58865U';
const SWAP_SCRIPT = 'mac-bridge-swap.sh';
const WORK_DIR = 'bridge';
const LEGACY_DIR = 'legacy-app';
/** <appData>/Pleiad の中に橋が置く物。userData の移動（desktop/identity-move.cjs の PRESERVED_ENTRIES）が「中途半端」と見なさない */
const BRIDGE_ENTRIES = Object.freeze([WORK_DIR, LEGACY_DIR]);
/** 取った zip と展開した .app の置き場（bridge/ の中。毎回作り直す）。印は bridge/ の直下に置くので、作り直しで消えない */
const STAGE_DIR = 'stage';
/** 全件の走査で「管理者が要る」と出た結果を、軽い確かめで持ち続ける長さ。過ぎたら（修正されていないか）取り直す */
const RESCAN_MS = 6 * 60 * 60 * 1000;
/**
 * 印は <appData>/Pleiad/bridge/ の下に置く。<appData>/Pleiad の直下に置くと、N+1 の初回起動で identity-move が
 * 「中途半端なフォルダー」と見なし、Pleiad.stray-<時刻> へ退避してしまう（PRESERVED_ENTRIES は legacy-app・bridge だけ）
 */
const MARKER_FILE = 'bridge-failed.json';
/** 管理者権限が要る入れ先で、DMG の案内を出した版を覚える印。同じ版では 1 回だけ出す */
const ADMIN_GUIDANCE_FILE = 'bridge-admin-guidance.json';
/** 入れ替え中の記録（対象の path）。旧い版の置き場の中に置く（置き場ごと identity-move が保つ）。起動時の復元はこの記録があるときだけ働く */
const SWAP_RECORD_FILE = '.swap-in-progress.json';
/** 旧い版の置き場の中の名前。入れ先の名前がどうであれ、これに固定する */
const LEGACY_APP_NAME = 'Pleiad.app';
const INSTALL_PATH = '/Applications/Pleiad.app';
/** 入れ替えの作業場所（入れ先と同じフォルダーの直下）の名前。利用者が作る 700 の場所（昇格しない）で、入れ替え中は旧い版（old.app）がここに入る */
const SWAP_WORK_PREFIX = `.${LEGACY_APP_NAME}.bridge.`;
const SWAP_WORK_PATTERN = /^[A-Za-z0-9]{6,32}$/;
const SWAP_WORK_OLD = 'old.app';
/** 橋に入ってよい入れ先。DMG の上・名前を変えた app・別の場所の app では入らない（~/Applications は homeInstallPath） */
const homeInstallPath = (home = nodeOs.homedir()) => nodePath.join(home, 'Applications', LEGACY_APP_NAME);
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const EXTRACT_TIMEOUT_MS = 5 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 2 * 60 * 1000;
const PROGRESS_STEPS = 100;
const OUTPUT_LIMIT = 2000;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const TEAM_PATTERN = /^[A-Z0-9]{10}$/;

let semverModule;
function semver() {
  if (!semverModule) {
    const updaterDir = nodePath.dirname(require.resolve('electron-updater/package.json'));
    semverModule = require(require.resolve('semver', { paths: [updaterDir] }));
  }
  return semverModule;
}

/** package.json の macBridge（試験用の署名つきの版が、別の id・Team を焼き込む）。無ければ既定 */
function bridgeConfig(pkg) {
  const raw = pkg?.macBridge && typeof pkg.macBridge === 'object' ? pkg.macBridge : {};
  return {
    bundleId: typeof raw.bundleId === 'string' && ID_PATTERN.test(raw.bundleId) ? raw.bundleId : DEFAULT_BUNDLE_ID,
    teamId: typeof raw.teamId === 'string' && TEAM_PATTERN.test(raw.teamId) ? raw.teamId : DEFAULT_TEAM_ID,
  };
}

function stepError(step, message) { return Object.assign(new Error(message), { step }); }

/** 配布先が出す pleiad-mac.yml。欄 bundleId が無い・版が読めない・zip が無ければ null。zip は CPU に合うものを選ぶ */
function parseBridgeFeed(text, { arch = process.arch, baseUrl } = {}) {
  let doc;
  try { doc = parse(String(text)); } catch { return null; }
  if (!doc || typeof doc !== 'object') return null;
  const bundleId = typeof doc.bundleId === 'string' && ID_PATTERN.test(doc.bundleId) ? doc.bundleId : null;
  const version = typeof doc.version === 'string' ? semver().valid(doc.version) : null;
  if (!bundleId || !version) return null;
  let base;
  try { base = new URL(baseUrl); } catch { return null; }
  if (base.protocol !== 'https:') return null;
  const zips = (Array.isArray(doc.files) ? doc.files : []).filter(file => typeof file?.url === 'string' && /\.zip$/i.test(file.url) && typeof file.sha512 === 'string' && file.sha512);
  const pick = zips.find(file => arch === 'arm64' ? /arm64/i.test(file.url) : !/arm64/i.test(file.url));
  if (!pick) return null;
  let url;
  try { url = new URL(pick.url, base); } catch { return null; }
  if (url.protocol !== 'https:' || url.origin !== base.origin) return null;
  return {
    version, bundleId, url: url.href, sha512: pick.sha512,
    size: Number.isSafeInteger(pick.size) && pick.size > 0 ? pick.size : null,
    name: nodePath.posix.basename(url.pathname),
  };
}

/** 橋に入るか。配布先の id が「期待した新しい id」で、自分と違い、版が新しいときだけ */
function offerFor({ feed, selfBundleId, config, currentVersion }) {
  if (!feed || !selfBundleId) return null;
  if (feed.bundleId !== config.bundleId || feed.bundleId === selfBundleId) return null;
  if (!semver().valid(currentVersion) || !semver().gt(feed.version, currentVersion)) return null;
  return feed;
}

/**
 * 署名の要件。id と Team を焼き込む（config の値は ID_PATTERN・TEAM_PATTERN を通ったものだけなので、引用符は混じらない）。
 * certificate 1[field.1.2.840.113635.100.6.2.6] は Developer ID の中間証明書の印（Apple の開発者用の自己署名・別の発行元の証明書を除く）
 */
function requirementString(config) {
  return `identifier "${config.bundleId}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[subject.OU] = "${config.teamId}"`;
}

/** 展開した .app を確かめる 3 つのコマンド（全部通らなければ入れない） */
function verifyCommands({ appPath, config }) {
  return [
    { label: 'codesign', command: '/usr/bin/codesign', args: ['--verify', '--deep', '--strict', appPath] },
    { label: 'requirement', command: '/usr/bin/codesign', args: ['--verify', `-R=${requirementString(config)}`, appPath] },
    { label: 'spctl', command: '/usr/sbin/spctl', args: ['-a', '-t', 'exec', '-vv', appPath] },
  ];
}

function plistString(text, key) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text);
  return match ? match[1] : null;
}

/** .app の Info.plist から id・版・実行ファイル名。読めなければ null の欄 */
function readAppInfo({ fs = nodeFs, appPath }) {
  try {
    const text = fs.readFileSync(nodePath.join(appPath, 'Contents', 'Info.plist'), 'utf8');
    return { bundleId: plistString(text, 'CFBundleIdentifier'), version: plistString(text, 'CFBundleShortVersionString'), executable: plistString(text, 'CFBundleExecutable') };
  } catch { return { bundleId: null, version: null, executable: null }; }
}

/** 動いている実行ファイルの .app（…/Pleiad.app/Contents/MacOS/Pleiad の 3 つ上）。.app の中でなければ null */
function appPathOf(execPath) {
  const posix = nodePath.posix;
  const exec = String(execPath);
  const dir = posix.dirname(posix.dirname(posix.dirname(exec)));
  return posix.basename(dir).endsWith('.app') && posix.basename(posix.dirname(exec)) === 'MacOS' ? dir : null;
}

/**
 * 動いているのが「新しい id の版」（N+1 以降）か。Info.plist の id が、橋の移行先の id（bridgeConfig）と同じとき。
 * 旧い id の版（N までと、試験用ビルドの旧い版）は false で、今までどおり latest-mac.yml を見る。
 * 配布の更新の入口（pleiad-mac.yml か latest-mac.yml か）と、初回の起動の移行（desktop/mac-migration.cjs）を決める
 */
function isNewIdApp({ pkg, execPath, platform = process.platform, fs = nodeFs }) {
  if (platform !== 'darwin') return false;
  const appPath = appPathOf(execPath);
  if (!appPath) return false;
  const own = readAppInfo({ fs, appPath }).bundleId;
  return Boolean(own) && own === bridgeConfig(pkg).bundleId;
}

/** 旧い版の実行ファイル（--pleiad-legacy-secrets の子を起こす側が使う。desktop/legacy-secrets.cjs） */
function legacyExecutable({ fs = nodeFs, legacyAppPath }) {
  const { executable } = readAppInfo({ fs, appPath: legacyAppPath });
  return executable ? nodePath.join(legacyAppPath, 'Contents', 'MacOS', executable) : null;
}

/** 配布先（app-update.yml の owner/repo）の Releases のページ。DMG を取り直す案内に使う。読めなければ null */
function releasesPage({ fs = nodeFs, feedFile }) {
  try {
    const config = parse(fs.readFileSync(feedFile, 'utf8'));
    const part = /^[A-Za-z0-9_.-]+$/;
    if (config?.provider !== 'github' || !part.test(config.owner ?? '') || !part.test(config.repo ?? '')) return null;
    return `https://github.com/${config.owner}/${config.repo}/releases/latest`;
  } catch { return null; }
}

/**
 * 入れ替えに管理者権限が要る形か。入れ先のフォルダー・app 本体が書けない、または中に今の利用者の持ち物でない項目があるとき。
 * 読めない所があれば安全側（要る）に倒す。symlink の先は辿らない（symlink 自体の持ち主だけを見る）。
 * deep: false は軽い確かめ（入れ先のフォルダー・app 本体が書けるか、app 本体の持ち主だけ。30 分ごとの確認で使う）。
 * 中の全項目（7,000 件超の lstat）を見るのは deep: true だけで、落とす前に版ごとに 1 回
 */
function targetNeedsAdmin({ fs = nodeFs, target, uid, deep = true }) {
  const writable = (file) => { try { fs.accessSync(file, fs.constants.W_OK); return true; } catch { return false; } };
  const parent = nodePath.dirname(target);
  if (!writable(parent)) return true;
  if (!fs.existsSync(target)) return false;
  if (!writable(target)) return true;
  if (typeof uid !== 'number' || uid < 0) return true;
  if (!deep) {
    try { return fs.lstatSync(target).uid !== uid; } catch { return true; }
  }
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try { stat = fs.lstatSync(current); } catch { return true; }
    if (typeof stat.uid === 'number' && stat.uid !== uid) return true;
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    let entries;
    try { entries = fs.readdirSync(current); } catch { return true; }
    for (const entry of entries) stack.push(nodePath.join(current, entry));
  }
  return false;
}

function readGuidanceFile({ fs, file, version }) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value?.version === version ? { version, at: String(value?.at ?? '') } : null;
  } catch { return null; }
}

function writeAdminGuidance({ fs = nodeFs, file, version, at = new Date().toISOString() }) {
  fs.mkdirSync(nodePath.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify({ version, at })}\n`, { mode: 0o600 });
}

/**
 * DMG の案内を出した版。無い・壊れている・別の版なら null。
 * legacyFile は印を <appData>/Pleiad の直下に置いていた版の場所。あれば読んで新しい場所へ写し、古い方は消す
 */
function readAdminGuidance({ fs = nodeFs, file, legacyFile, version }) {
  const current = readGuidanceFile({ fs, file, version });
  if (!legacyFile || !fs.existsSync(legacyFile)) return current;
  const old = readGuidanceFile({ fs, file: legacyFile, version });
  try { fs.rmSync(legacyFile, { force: true }); } catch { /* 次の確認でもう一度 */ }
  if (current || !old) return current;
  try { writeAdminGuidance({ fs, file, version, at: old.at }); } catch { /* 写せなくても、この版では案内済みとして扱う */ }
  return old;
}

/** zip を取って、大きさと sha512（base64）を確かめる。違えば捨てて投げる */
async function downloadVerified({ fetchFn, url, dest, sha512, size, fs, onProgress }) {
  const response = await fetchFn(url, { redirect: 'follow', headers: { accept: 'application/octet-stream' }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response?.ok || !response.body) throw stepError('download', `HTTP ${response?.status ?? 'none'}`);
  const total = size ?? (Number(response.headers?.get?.('content-length')) || 0);
  const hash = crypto.createHash('sha512');
  let received = 0, lastStep = -1;
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk); received += chunk.length;
      const step = total ? Math.min(PROGRESS_STEPS, Math.floor(received * PROGRESS_STEPS / total)) : 0;
      if (step !== lastStep) { lastStep = step; onProgress?.(step); }
      done(null, chunk);
    },
  });
  try { await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(dest, { mode: 0o600 })); }
  catch (error) { throw stepError('download', error?.message ?? 'download failed'); }
  if (size && received !== size) throw stepError('checksum', `size ${received} != ${size}`);
  if (hash.digest('base64') !== sha512) throw stepError('checksum', 'sha512 mismatch');
}

async function runChecked({ run, command, args, timeoutMs, step, label }) {
  const result = await run(command, args, { timeoutMs });
  if (result.startError || result.timedOut || result.exitCode !== 0) {
    const detail = String(result.stderr || result.stdout || result.startError || (result.timedOut ? 'timed out' : `exit ${result.exitCode}`)).trim().slice(0, OUTPUT_LIMIT);
    throw stepError(step, `${label}: ${detail}`);
  }
}

/** 展開した .app に署名の確かめ 3 本を通す。どれかが通らなければ step=verify で投げる */
async function verifyApp({ run, appPath, config }) {
  for (const check of verifyCommands({ appPath, config })) {
    await runChecked({ run, command: check.command, args: check.args, timeoutMs: VERIFY_TIMEOUT_MS, step: 'verify', label: check.label });
  }
}

/** 取って・展開して・確かめる。作業の場所は workDir（毎回作り直す）。返す appPath が入れ替える元 */
async function stageUpdate({ offer, workDir, config, fs = nodeFs, run = runProcess, fetchFn = globalThis.fetch, onProgress }) {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const zip = nodePath.join(workDir, 'update.zip');
  const extracted = nodePath.join(workDir, 'extracted');
  await downloadVerified({ fetchFn, url: offer.url, dest: zip, sha512: offer.sha512, size: offer.size, fs, onProgress });
  fs.mkdirSync(extracted, { recursive: true });
  await runChecked({ run, command: '/usr/bin/ditto', args: ['-x', '-k', zip, extracted], timeoutMs: EXTRACT_TIMEOUT_MS, step: 'extract', label: 'ditto' });
  fs.rmSync(zip, { force: true });
  const apps = fs.readdirSync(extracted, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.endsWith('.app'));
  if (apps.length !== 1) throw stepError('extract', `expected 1 app, found ${apps.length}`);
  const appPath = nodePath.join(extracted, apps[0].name);
  await verifyApp({ run, appPath, config });
  const info = readAppInfo({ fs, appPath });
  if (info.bundleId !== config.bundleId) throw stepError('verify', `bundle id ${info.bundleId} != ${config.bundleId}`);
  if (info.version !== offer.version) throw stepError('verify', `version ${info.version} != ${offer.version}`);
  return { appPath, version: offer.version };
}

/** 入れ替え中の記録を読む。無い・壊れている・入れ先が許す形でなければ null */
function readSwapRecord({ fs = nodeFs, file, allowedTargets }) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const target = value?.target;
  if (typeof target !== 'string' || !nodePath.isAbsolute(target) || !allowedTargets.includes(target)) return null;
  // 作業場所は、入れ先と同じフォルダーの直下の決まった名前だけ。それ以外は無いものとして扱う（記録を書き換えられても別の場所を指さない）
  const work = value?.work;
  const valid = typeof work === 'string' && nodePath.dirname(work) === nodePath.dirname(target)
    && nodePath.basename(work).startsWith(SWAP_WORK_PREFIX) && SWAP_WORK_PATTERN.test(nodePath.basename(work).slice(SWAP_WORK_PREFIX.length));
  return { target, work: valid ? work : null };
}

/**
 * 起動時: 入れ替え中の記録があり、入れ先が無くて旧い版だけが残っていれば、記録の入れ先へ戻す。'recovered' | 'none' | 'failed'。
 * 記録が無ければ何もしない（旧い版の置き場があるだけでは動かさない）。記録の入れ先は allowedTargets の中だけ
 */
async function recoverLegacyApp({ fs = nodeFs, run = runProcess, legacyDir, allowedTargets = [INSTALL_PATH, homeInstallPath()] }) {
  const file = nodePath.join(legacyDir, SWAP_RECORD_FILE);
  if (!fs.existsSync(file)) return 'none';
  const record = readSwapRecord({ fs, file, allowedTargets });
  const clear = () => { try { fs.rmSync(file, { force: true }); } catch { /* 次の起動でもう一度 */ } };
  if (!record) { clear(); return 'none'; }
  const target = record.target;
  // 旧い版の在り処は 2 つ: 入れ替えの途中で止まったときの作業場所の old.app（読めるときだけ）と、入れ替えが済んだ後の legacy-app
  const inWork = record.work ? nodePath.join(record.work, SWAP_WORK_OLD) : null;
  const sources = [inWork, nodePath.join(legacyDir, LEGACY_APP_NAME)].filter(Boolean);
  const source = sources.find(candidate => fs.existsSync(candidate));
  // 入れ先がある（新しい版が入った・元の版へ戻った）なら、戻すものは無い
  if (fs.existsSync(target)) { clear(); return 'none'; }
  if (!source) {
    // 作業場所はあるのに中の old.app が見えない（root だけが読める場所に旧い版が残った）。ここでは戻せないので記録を残し、案内に回す
    if (record.work && fs.existsSync(record.work)) return 'failed';
    clear();
    return 'none'; // 入れ替えの前に止まった（旧い版は動かしていない）
  }
  try { fs.renameSync(source, target); }
  catch (error) {
    if (error?.code !== 'EXDEV') return 'failed';
    try {
      await runChecked({ run, command: '/usr/bin/ditto', args: [source, target], timeoutMs: EXTRACT_TIMEOUT_MS, step: 'restore', label: 'ditto' });
      fs.rmSync(source, { recursive: true, force: true });
    } catch { fs.rmSync(target, { recursive: true, force: true }); return 'failed'; }
  }
  // 作業場所に残っていた物（旧い版を出した後の空の場所）は片付ける。消せなくても、次の管理者の入れ替えが消す
  if (record.work) { try { fs.rmSync(record.work, { recursive: true, force: true }); } catch { /* 次の入れ替えが消す */ } }
  clear();
  return 'recovered';
}

/**
 * 入れ替えのスクリプトが失敗したときに書く印を、読んで消す。無ければ null。
 * legacyFile は印を <appData>/Pleiad の直下に置いていた版の場所（あれば、新しい場所の印が無いときの代わりに読み、消す）
 */
function takeFailureMarker({ fs = nodeFs, file, legacyFile }) {
  let text = null;
  for (const candidate of [file, legacyFile]) {
    if (!candidate) continue;
    let read;
    try { read = fs.readFileSync(candidate, 'utf8'); } catch { continue; }
    try { fs.rmSync(candidate, { force: true }); } catch { /* 消せなくても案内は出す */ }
    text ??= read;
  }
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return { at: String(value?.at ?? ''), step: String(value?.step ?? ''), version: String(value?.version ?? '') };
  } catch { return { at: '', step: 'unknown', version: '' }; }
}

/**
 * N+1 の最初の起動: 橋の作業場所（stage/）を消す。途中で止まった zip や、入れ替えの後に残った空の extracted/ が対象。
 * 印（bridge-failed.json・bridge-admin-guidance.json）と legacy-app は触らない。消せなければ false（次の起動でもう一度）
 */
function removeBridgeStage({ fs = nodeFs, supportDir, dataDir, log = () => {} }) {
  const dir = nodePath.join(supportDir, WORK_DIR, STAGE_DIR);
  try {
    if (!fs.existsSync(dir) || overlapsData(fs, dir, dataDir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    log('bridge stage removed');
    return true;
  } catch (error) { log(`bridge stage remove failed: ${error?.code ?? 'error'}`); return false; }
}

/**
 * main が持つ橋。fs・run・fetch・spawn は試験で差し替える。
 * @param {object} o
 * @param {object} o.pkg package.json（macBridge）
 * @param {string} o.version 今の版
 * @param {string|null} o.appPath 今の .app（appPathOf(process.execPath)）
 * @param {string} o.supportDir <appData>/Pleiad（橋の作業場所と旧い版の置き場の親）
 * @param {string} [o.feedFile] app-update.yml（案内の URL に使う）
 */
function createMacBridge({
  pkg, version, appPath, supportDir, feedFile, platform = process.platform, arch = process.arch, pid = process.pid,
  fs = nodeFs, run = runProcess, fetchFn = globalThis.fetch, spawn = spawnDetached, log = () => {}, now = Date.now,
  user = nodeOs.userInfo().username, uid = typeof process.getuid === 'function' ? process.getuid() : 0,
  home = nodeOs.homedir(), readBody = () => nodeFs.readFileSync(nodePath.join(__dirname, SWAP_SCRIPT), 'utf8'), onAdminGuidance = () => {},
}) {
  const config = bridgeConfig(pkg);
  const own = appPath ? readAppInfo({ fs, appPath }) : { bundleId: null };
  const bridgeDir = nodePath.join(supportDir, WORK_DIR);
  const workDir = nodePath.join(bridgeDir, STAGE_DIR);
  const legacyDir = nodePath.join(supportDir, LEGACY_DIR);
  const markerFile = nodePath.join(bridgeDir, MARKER_FILE);
  const guidanceFile = nodePath.join(bridgeDir, ADMIN_GUIDANCE_FILE);
  // 印を <appData>/Pleiad の直下に置いていた版の場所（読んだら消す）
  const legacyMarkerFile = nodePath.join(supportDir, MARKER_FILE);
  const legacyGuidanceFile = nodePath.join(supportDir, ADMIN_GUIDANCE_FILE);
  const recordFile = nodePath.join(legacyDir, SWAP_RECORD_FILE);
  const allowedTargets = [INSTALL_PATH, homeInstallPath(home)];
  // 入ってよいのは、決まった 2 か所の Pleiad.app で動いているときだけ。DMG の上・App Translocation・名前を変えた app・別の場所の app は入らない
  // （復元と入れ替えが別の場所を指さないため）。すでに新しい id の版なら、橋は要らない
  const enabled = platform === 'darwin' && Boolean(appPath) && allowedTargets.includes(appPath) && Boolean(own.bundleId) && own.bundleId !== config.bundleId;
  const guided = new Set();
  const bridge = {
    enabled, config, workDir, bridgeDir, legacyDir, markerFile, guidanceFile, selfBundleId: own.bundleId, staged: null, blocked: null,
    guidanceUrl: () => releasesPage({ fs, feedFile: feedFile ?? '' }),
  };
  const adminError = (version = '') => Object.assign(stepError('admin', 'administrator privileges would be required'), { bridgeStep: 'admin', guidanceUrl: bridge.guidanceUrl(), version });
  // 全件の走査（7,000 件超の lstat）の結果。版ごとに持つ。確認・入れ替えの直前は軽い確かめだけにする。
  // 「要らない」は、この起動の間は持つ（走査は 1 回）。「要る」は持ち続けず、RESCAN_MS が過ぎた後の確認と、落とす前の走査で、全件を取り直す
  // （止まっている間は本体が download を呼ばないので、実際に解けるのは RESCAN_MS 後の確認か再起動。利用者が所有者を直す・root の項目を消したとき）。案内は版ごとに 1 回のままで、繰り返さない
  const scanned = new Map();
  const needsAdmin = (version, { deep }) => {
    if (targetNeedsAdmin({ fs, target: appPath, uid, deep: false })) return true;
    const known = scanned.get(version);
    if (known && !known.needs) return false;
    if (known && !deep && now() - known.at < RESCAN_MS) return true;
    if (!known && !deep) return false;
    const needs = targetNeedsAdmin({ fs, target: appPath, uid, deep: true });
    scanned.set(version, { needs, at: now() });
    return needs;
  };
  /**
   * 管理者権限が要る入れ先なら、その版の申し出を止める。初回だけ DMG の案内を出し、同じ版では繰り返さない。
   * deep: 中の全項目まで見る（落とす前の 1 回。結果は版ごとに持つ）。false は軽い確かめ（確認・入れ替えの直前）
   */
  const blockAdmin = (offer, { deep = false } = {}) => {
    if (!enabled || !needsAdmin(offer.version, { deep })) { bridge.blocked = null; return null; }
    const url = bridge.guidanceUrl();
    const blocked = { blocked: true, reason: 'admin', version: offer.version, guidanceUrl: url, guided: false };
    bridge.blocked = blocked;
    const already = guided.has(offer.version) || Boolean(readAdminGuidance({ fs, file: guidanceFile, legacyFile: legacyGuidanceFile, version: offer.version }));
    if (already) return blocked;
    guided.add(offer.version);
    try { writeAdminGuidance({ fs, file: guidanceFile, version: offer.version }); } catch (error) { log(`bridge admin guidance marker: ${error?.message ?? error}`); }
    blocked.guided = true;
    try { onAdminGuidance({ version: offer.version, url }); } catch (error) { log(`bridge admin guidance: ${error?.message ?? error}`); }
    return blocked;
  };
  Object.assign(bridge, {
    /** 配布先の pleiad-mac.yml を見て、橋に入るなら offer を返す。取れない・無い・読めないは null（今までどおりの確認に進む） */
    async check(prepared, { allowPrerelease = false, alpha = false } = {}) {
      if (!enabled || typeof prepared?.bridgeFeed !== 'function') return null;
      try {
        const found = await prepared.bridgeFeed(allowPrerelease, { alpha });
        if (!found) return null;
        const feed = parseBridgeFeed(found.text, { arch, baseUrl: found.baseUrl });
        const offer = offerFor({ feed, selfBundleId: own.bundleId, config, currentVersion: version });
        if (!offer) return null;
        // 管理者が要る形なら、橋が N+1 を見つけたまま止める（blocked を返す。electron-updater には確認させない）。軽い確かめだけ
        return blockAdmin(offer) ?? offer;
      } catch (error) { log(`bridge feed: ${error?.message ?? error}`); return null; }
    },
    /** 取って・確かめて、入れ替える元を用意する。失敗は bridgeStep・guidanceUrl を付けて投げる（旧い版は何も変わらない） */
    async download(offer, onProgress) {
      // 落とす前に、中の全項目まで見る（版ごとに 1 回）。要るなら zip を落とさず、同じ案内を 1 回出す
      if (blockAdmin(offer, { deep: true })) throw adminError(offer.version);
      if (bridge.staged?.version === offer.version && fs.existsSync(bridge.staged.appPath)) { onProgress?.(PROGRESS_STEPS); return bridge.staged; }
      bridge.staged = null;
      try {
        bridge.staged = await stageUpdate({ offer, workDir, config, fs, run, fetchFn, onProgress });
        return bridge.staged;
      } catch (error) {
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* 次の取得で消す */ }
        log(`bridge stage failed (${error?.step ?? 'unknown'}): ${error?.message ?? error}`);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { bridgeStep: error?.step ?? 'verify', guidanceUrl: bridge.guidanceUrl() });
      }
    },
    /** 切り離した入れ替えのスクリプトを起こす。呼んだ後、main は終わる（スクリプトが終わりを待つ）。起こせなければ投げる */
    async launchSwap() {
      const staged = bridge.staged;
      if (!enabled || !allowedTargets.includes(appPath)) throw new Error('bridge is not available here');
      if (!staged || !fs.existsSync(staged.appPath)) throw new Error('no staged update');
      if (!semver().valid(staged.version)) throw new Error('invalid staged version');
      if (blockAdmin(staged)) {
        bridge.staged = null;
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* 次の取得で消す */ }
        throw adminError(staged.version);
      }
      // 取ってから時間がたち、利用者が書き換えられる場所にある。起こす直前にもう一度確かめる（写しの段でも確かめ直す）
      try {
        await verifyApp({ run, appPath: staged.appPath, config });
        const info = readAppInfo({ fs, appPath: staged.appPath });
        if (info.bundleId !== config.bundleId || info.version !== staged.version) throw stepError('verify', `staged app changed: ${info.bundleId} ${info.version}`);
      } catch (error) {
        bridge.staged = null;
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* 次の取得で消す */ }
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { bridgeStep: error?.step ?? 'verify', guidanceUrl: bridge.guidanceUrl() });
      }
      // スクリプトは path ではなく本文で渡す（切り離した段が、利用者の書き換えられるファイルを走らせないため）
      const body = readBody();
      fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
      // 作業場所の名前はここで決めて記録に書く（途中で SIGKILL・停電になっても、起動時の復元が旧い版（<作業場所>/old.app）を探せる）。
      // 作る（mkdir）のは入れ替えの段で、既にあれば入れ替えない
      const work = nodePath.join(nodePath.dirname(appPath), `${SWAP_WORK_PREFIX}${crypto.randomBytes(6).toString('hex')}`);
      fs.writeFileSync(recordFile, `${JSON.stringify({ target: appPath, work, at: new Date().toISOString() })}\n`, { mode: 0o600 });
      fs.rmSync(markerFile, { force: true });
      const args = ['-c', body, 'sh', 'main', String(pid), staged.appPath, appPath, legacyDir, markerFile, recordFile, user, staged.version, requirementString(config), work];
      const child = spawn('/bin/sh', args, { env: { ...process.env, PLEIAD_BRIDGE_BODY: body } });
      child.once?.('error', error => log(`bridge swap spawn: ${error?.message ?? error}`));
      return child;
    },
    /** 起動時: 入れ替え中の記録があり、旧い版だけが残っていれば、記録の入れ先へ戻す */
    recover: () => recoverLegacyApp({ fs, run, legacyDir, allowedTargets }),
    /** 起動時: 前回の入れ替えが失敗した印（読んで消す） */
    takeFailure: () => takeFailureMarker({ fs, file: markerFile, legacyFile: legacyMarkerFile }),
    /** 起動時に出す案内を決めたことの記録（admin で止まった印を案内に回したとき、同じ版の案内を二度出さない） */
    markGuided(version) {
      if (guided.has(version) || readAdminGuidance({ fs, file: guidanceFile, legacyFile: legacyGuidanceFile, version })) return false;
      guided.add(version);
      try { writeAdminGuidance({ fs, file: guidanceFile, version }); } catch (error) { log(`bridge admin guidance marker: ${error?.message ?? error}`); }
      return true;
    },
  });
  return bridge;
}

module.exports = {
  FEED_NAME, DEFAULT_BUNDLE_ID, DEFAULT_TEAM_ID, BRIDGE_ENTRIES, MARKER_FILE, ADMIN_GUIDANCE_FILE, INSTALL_PATH, SWAP_RECORD_FILE, SWAP_WORK_PREFIX, LEGACY_APP_NAME, LEGACY_DIR, SWAP_SCRIPT,
  homeInstallPath, bridgeConfig, parseBridgeFeed, offerFor, requirementString, verifyCommands, readAppInfo, appPathOf, isNewIdApp, legacyExecutable, releasesPage,
  targetNeedsAdmin, readAdminGuidance, writeAdminGuidance, downloadVerified, stageUpdate, recoverLegacyApp, takeFailureMarker, removeBridgeStage, createMacBridge,
  RESCAN_MS,
};
