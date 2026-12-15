// mac の bundle id 移行の N+1（#134 PR-6 の mac の部分。計画 §1.4・§1.5・§5.2）。
// 新しい id（dev.pleiad.desktop）のアプリが、最初の起動で次の 3 つをする。呼ぶのは desktop/main.cjs だけ（小さい関数に分けてある）。
//
//   1. applyMacIdentity  アプリの名前を Pleiad にし（鍵束の項目は "Pleiad Safe Storage"）、userData を 旧フォルダー → <appData>/Pleiad へ移す（identity-move.cjs）
//   2. migrateSecretKeys 旧い鍵（"agent-host Safe Storage"）で暗号化された秘密を、新しい鍵で書き直す
//   3. cleanupOldIdentity 旧い id が残した物（Caches・Preferences）を片付ける
//
// 秘密の書き直し（migrateSecretKeys）の順:
//   a. 印 <userData>/secret-key-migration.json が done なら何もしない（legacy-app が残っていれば消すだけ）
//   b. 秘密のファイルを読み、暗号文（enc: safeStorage）を集める。sealedBy: Pleiad の印があるファイルは済んでいる。新しい鍵で開けるものは送らない
//   c. 平文を得る。この順に落とす（§1.4）:
//        - legacy-app の旧いアプリを --pleiad-legacy-secrets で子として起こす（平文はパイプだけを通る。ディスクにもログにも書かない）
//        - 写しが無い・子が断った → 旧い鍵束の項目を直接読む（鍵束の確認が 1 回出る）
//        - それも断られた → .bak を残して、秘密は入れ直し（ログインし直し）にする。ファイルは触らない
//        - 子が時間切れ・書き直しに失敗 → 印を付けず次の起動でやり直す（MAX_ATTEMPTS 回まで。越えたら入れ直しにして終える）
//   d. 表（暗号文 → 平文）を作り、包んだ safeStorage（表 → 新しい鍵の順で答える）を返す。main は口とリモートの窓へこれを渡す
//   e. ファイルごとに <file>.lock を取り（core/secret-store.mjs の withFileLock と同じ決まり）、読み直して、表にある項目だけを新しい鍵で暗号化し直し、
//      sealedBy: Pleiad を付けて tmp + rename（0600）で書く。書く前に元のファイルを 1 回だけ <file>.legacy-key.bak（0600）へ写す
//   f. 全部済んだら印を書き、表を捨て、legacy-app を消す（入口を閉じる）。旧い鍵束の項目 "agent-host Safe Storage" は消さない
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeOs = require('node:os');
const nodeCrypto = require('node:crypto');
const { parse: parseYaml } = require('yaml');
const { run: runProcess } = require('./process.cjs');
const { moveUserData, OLD_NAME, NEW_NAME, isComplete } = require('./identity-move.cjs');
const { FLAG: LEGACY_SECRETS_FLAG } = require('./legacy-secrets.cjs');
const { LEGACY_DIR, LEGACY_APP_NAME, isNewIdApp, legacyExecutable, bridgeConfig, removeBridgeStage } = require('./mac-bridge.cjs');

const NEW_APP_NAME = 'Pleiad';
const SEALED_BY = 'Pleiad';
const MARKER_FILE = 'secret-key-migration.json';
const CLEANUP_MARKER_FILE = 'mac-identity-cleanup.json';
const BAK_SUFFIX = '.legacy-key.bak';
const OLD_KEYCHAIN_SERVICE = 'agent-host Safe Storage'; // legacy-name-ok
const OLD_BUNDLE_ID = 'jp.ply.desktop'; // legacy-name-ok
const OLD_UPDATER_CACHE = 'agent-host-updater'; // legacy-name-ok
const CHILD_TIMEOUT_MS = 60 * 1000;
const KEYCHAIN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3; // wait: 古いアプリの子が応答しない・書き直しが毎回失敗する端末で、起動のたびにやり直し続けない上限（越えたら入れ直しにして終える）
const MAX_OUTPUT_CHARS = 8 * 1024 * 1024;
const FILE_MODE = 0o600;

/** データ置き場の中の、safeStorage で暗号化される秘密のファイル（core/secret-store.mjs の形）。page-secrets.json は暗号化しない */
const DATA_SECRET_FILES = [
  'mcp-secrets.json', 'agent-account-secrets.json', 'compat-endpoint-secrets.json', 'voice-secrets.json', 'api-key-secrets.json',
  'secret-values.json', 'plus-secrets.json', 'webhook-secrets.json', 'claude-account-secrets.json', nodePath.join('remote', 'secrets.json'),
];
/** userData の中の秘密のファイル（リモートの端末の資格情報。desktop/remote-windows.cjs） */
const USER_DATA_SECRET_FILES = [nodePath.join('remote-hosts', 'secrets.json')];
const PERMISSION_PANES = [
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
];

// ---- 1. 名前と userData ------------------------------------------------------------------------------------------

function containsData(fs, dir, data) {
  const inside = (parent, child) => {
    const relative = nodePath.relative(parent, child);
    return !nodePath.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + nodePath.sep);
  };
  if (inside(dir, data)) return true;
  if (!fs.existsSync(dir) || !fs.existsSync(data)) return false;
  try { return inside(fs.realpathSync(dir), fs.realpathSync(data)); }
  catch { return true; } // 実体を確認できないときも改名しない
}

/**
 * 新しい id のアプリ（配布版の mac）だけ、名前を Pleiad にして userData を移す。ほかは null（今までどおり）。
 * app.getPath('userData')・safeStorage・requestSingleInstanceLock より前に呼ぶ。
 * 旧い版（agent-host の userData）がまだ動いていれば quit: true（呼び出し側は終わる。旧い版に second-instance が届く）
 * @returns {null | { quit: boolean, action: string, userData: string }}
 */
function applyMacIdentity({ app, pkg, explicitData, argv = process.argv, execPath = process.execPath, platform = process.platform, appData = () => app.getPath('appData'), fs = nodeFs, now = Date.now, version = '', probes = [] }) {
  if (platform !== 'darwin' || !app.isPackaged) return null;
  // 橋の通し試験（scripts/mac-migtest）の署名つきビルドは、試験用の id でも agent-host の userData を持つ。本物のデータへ触れないよう動かさない
  if (pkg?.migtest === true) return null;
  // 旧い版を子として起こす入口（--pleiad-legacy-secrets）は、名前も userData も替えない（旧い鍵のまま復号するため）
  if (Array.isArray(argv) && argv.includes(LEGACY_SECRETS_FLAG)) return null;
  if (!isNewIdApp({ pkg, execPath, platform, fs })) return null;
  app.setName(NEW_APP_NAME);
  const root = typeof appData === 'function' ? appData() : appData;
  if (explicitData) {
    const old = nodePath.join(root, OLD_NAME);
    const current = nodePath.join(root, NEW_NAME);
    // 旧設定の移動も、新しい場所の一時退避も、指定先を巻き込むときは行わない。
    // 設定をその場で使い、単一起動の確認は main でこの場所に対して行う。
    if (containsData(fs, old, explicitData) || containsData(fs, current, explicitData)) {
      const userData = isComplete(fs, current) || !fs.existsSync(old) ? current : old;
      app.setPath('userData', userData);
      return { quit: false, action: 'keep', userData };
    }
  }
  const moved = moveUserData({ app, appData: root, fs, now, version: version || app.getVersion?.() || '', probes });
  return { quit: moved.action === 'old-alive', action: moved.action, userData: moved.userData, ...(moved.code ? { code: moved.code } : {}) };
}

// ---- 2. 秘密の書き直し ---------------------------------------------------------------------------------------------

function normalizeCipher(value) {
  return Buffer.isBuffer(value) ? value.toString('base64') : Buffer.from(String(value), 'base64').toString('base64');
}

function isJson(text) {
  if (typeof text !== 'string') return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

function readMarker(fs, file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

function writeJsonAtomic(fs, file, value) {
  const tmp = `${file}.tmp-${process.pid}-${nodeCrypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: FILE_MODE });
  try { fs.chmodSync(tmp, FILE_MODE); } catch { /* 取り込む先の権限が使えない FS */ }
  try { fs.renameSync(tmp, file); } catch (error) { try { fs.rmSync(tmp, { force: true }); } catch { /* 残っても害は無い */ } throw error; }
}

/** 秘密のファイルを読む。無ければ null（何もしない）、壊れていれば { corrupt: true } */
function readSecretFile(fs, file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { return error?.code === 'ENOENT' ? null : { corrupt: true }; }
  try {
    const data = JSON.parse(text);
    if (data?.version !== 1 || !data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) return { corrupt: true };
    return { data };
  } catch { return { corrupt: true }; }
}

/** 暗号文を持つ項目（enc: safeStorage）を [{ key, cipher }] で返す */
function encryptedEntries(data) {
  const out = [];
  for (const [key, entry] of Object.entries(data.entries)) {
    if (entry?.enc === 'safeStorage' && typeof entry.data === 'string' && entry.data) out.push({ key, cipher: normalizeCipher(entry.data) });
  }
  return out;
}

/** 包んだ safeStorage: decryptString は表 → 新しい鍵の順で答える。encryptString は常に新しい鍵。表は捨てられる（clear） */
function createMigratingSafeStorage(real, table = new Map()) {
  return {
    table,
    clear() { table.clear(); },
    isEncryptionAvailable: () => real.isEncryptionAvailable(),
    getSelectedStorageBackend: () => real.getSelectedStorageBackend?.(),
    encryptString: text => real.encryptString(text),
    decryptString(buffer) {
      const key = normalizeCipher(buffer);
      return table.has(key) ? table.get(key) : real.decryptString(buffer);
    },
  };
}

/** 旧い版の子を起こして平文を受け取る。{ kind: 'ok', values: Map } | 'absent' | 'refused' | 'timeout' */
async function decryptViaLegacyChild({ fs, supportDir, ciphers, run, log }) {
  let executable = null;
  try {
    const appPath = nodePath.join(supportDir, LEGACY_DIR, LEGACY_APP_NAME);
    if (fs.existsSync(appPath)) executable = legacyExecutable({ fs, legacyAppPath: appPath });
    if (executable && !fs.existsSync(executable)) executable = null;
  } catch { executable = null; }
  if (!executable) return { kind: 'absent' };
  const input = JSON.stringify({ items: ciphers.map((cipher, index) => ({ id: String(index), ciphertext: cipher })) });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = await run(executable, [LEGACY_SECRETS_FLAG], { input, timeoutMs: CHILD_TIMEOUT_MS, maxOutputChars: MAX_OUTPUT_CHARS, env });
  if (result.timedOut) { log('legacy child timed out'); return { kind: 'timeout' }; }
  // 出力には平文が入る。ログへは固定の語だけ
  let parsed = null;
  try { parsed = JSON.parse(String(result.stdout ?? '').trim().split('\n').pop()); } catch { parsed = null; }
  if (result.startError || !parsed?.ok || !Array.isArray(parsed.items)) {
    log(`legacy child refused (${typeof parsed?.error === 'string' ? parsed.error.slice(0, 40) : result.startError ? 'start-failed' : 'no-answer'})`);
    return { kind: 'refused' };
  }
  const values = new Map();
  for (const item of parsed.items) {
    const cipher = ciphers[Number(item?.id)];
    if (cipher !== undefined && typeof item.value === 'string' && isJson(item.value)) values.set(cipher, item.value);
  }
  return { kind: 'ok', values };
}

/**
 * Chromium（macOS）の os_crypt の形で、旧い鍵束の項目の合言葉から暗号文を開く。
 * 鍵 = PBKDF2-HMAC-SHA1(合言葉, 'saltysalt', 1003 回, 16 バイト)、AES-128-CBC、IV = 空白 16 個、暗号文の頭に 'v10'
 */
function decryptWithKeychainPassword(password, cipher) {
  const bytes = Buffer.from(cipher, 'base64');
  if (bytes.length < 3 + 16 || bytes.subarray(0, 3).toString('latin1') !== 'v10') throw new Error('unsupported');
  const key = nodeCrypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const decipher = nodeCrypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  return Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()]).toString('utf8');
}

/** 旧い項目の合言葉を直接読む（鍵束の確認が 1 回出る）。読めなければ null。値はログに出さない */
async function readOldKeychainPassword({ run = runProcess, platform = process.platform } = {}) {
  if (platform !== 'darwin') return null;
  const result = await run('/usr/bin/security', ['find-generic-password', '-w', '-s', OLD_KEYCHAIN_SERVICE], { timeoutMs: KEYCHAIN_TIMEOUT_MS, maxOutputChars: 4096 });
  if (result.startError || result.timedOut || result.exitCode !== 0) return null;
  const password = String(result.stdout ?? '').replace(/\r?\n$/, '');
  return password || null;
}

function decryptViaKeychain({ password, ciphers }) {
  const values = new Map();
  for (const cipher of ciphers) {
    try {
      const value = decryptWithKeychainPassword(password, cipher);
      if (isJson(value)) values.set(cipher, value);
    } catch { /* 開けなかった項目は表に入れない */ }
  }
  return values;
}

function removeLegacyApp({ fs, supportDir, log }) {
  const dir = nodePath.join(supportDir, LEGACY_DIR);
  try {
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    log('legacy-app removed');
    return true;
  } catch (error) { log(`legacy-app removal failed: ${error?.code ?? 'error'}`); return false; }
}

function copyBackupOnce(fs, file) {
  const bak = `${file}${BAK_SUFFIX}`;
  if (fs.existsSync(bak)) return bak;
  fs.copyFileSync(file, bak);
  try { fs.chmodSync(bak, FILE_MODE); } catch { /* 同上 */ }
  return bak;
}

/**
 * 1 つのファイルを書き直す（排他の中）。表にある項目だけを新しい鍵で暗号化し直す。書いた項目の数を返す。
 * seal が false（このファイルの移行待ちの暗号文のうち、開けなかった物が残る）なら sealedBy を付けない（残りを次の起動でやり直せるように）
 */
function rewriteFile({ fs, file, safeStorage, table, seal = true }) {
  const read = readSecretFile(fs, file);
  if (!read?.data) throw new Error('unreadable');
  const data = read.data;
  let count = 0;
  const entries = { ...data.entries };
  for (const [key, entry] of Object.entries(data.entries)) {
    if (entry?.enc !== 'safeStorage' || typeof entry.data !== 'string') continue;
    const value = table.get(normalizeCipher(entry.data));
    if (value === undefined) continue;
    entries[key] = { ...entry, data: safeStorage.encryptString(value).toString('base64') };
    count += 1;
  }
  if (!count) return 0;
  copyBackupOnce(fs, file);
  writeJsonAtomic(fs, file, { ...data, ...(seal ? { sealedBy: SEALED_BY } : {}), entries });
  return count;
}

/**
 * @param {object} o
 * @param {string} o.userData  印と、リモートの端末の資格情報（remote-hosts）の置き場
 * @param {string} o.dataDir   データ置き場（秘密のファイルが入る）
 * @param {string} o.supportDir  <appData>/Pleiad（legacy-app の親）
 * @param {object} o.safeStorage  Electron の safeStorage（新しい鍵）
 * @param {boolean} [o.remoteHostsDir]  userData の remote-hosts を含めるか（配布版は true）
 * @returns {Promise<{ status: 'already'|'nothing'|'rewritten'|'relogin'|'retry'|'unavailable'|'partial', safeStorage: object, files?: string[], reason?: string }>}
 *   safeStorage は main が attachSecretBridge・createRemoteWindows へ渡すもの。済んでいれば元の safeStorage と同じ答えをする
 */
async function migrateSecretKeys({
  userData, dataDir, supportDir, safeStorage, remoteHostsDir = true, fs = nodeFs, run = runProcess, now = Date.now, log = () => {},
  readKeychainPassword = () => readOldKeychainPassword({ run }), withFileLock,
}) {
  const markerFile = nodePath.join(userData, MARKER_FILE);
  const marker = readMarker(fs, markerFile);
  const wrapped = createMigratingSafeStorage(safeStorage);
  // 橋の作業場所（途中の zip・空の extracted/）は、新しい id の版には要らない。印と legacy-app はここでは消さない
  removeBridgeStage({ fs, supportDir, log });
  if (marker?.done) { removeLegacyApp({ fs, supportDir, log }); return { status: 'already', safeStorage: wrapped }; }

  let available = false;
  try { available = Boolean(safeStorage.isEncryptionAvailable()); } catch { available = false; }
  // 使えない（Linux の basic_text など）なら、暗号化された物は無い。印を付けず何もしない
  if (!available) return { status: 'unavailable', safeStorage: wrapped };

  const attempts = Number.isInteger(marker?.attempts) ? marker.attempts : 0;
  const files = [
    ...DATA_SECRET_FILES.map(name => nodePath.join(dataDir, name)),
    ...(remoteHostsDir ? USER_DATA_SECRET_FILES.map(name => nodePath.join(userData, name)) : []),
  ];
  const label = file => (file.startsWith(userData) ? nodePath.relative(userData, file) : nodePath.relative(dataDir, file)).split(nodePath.sep).join('/');
  const writeMarker = value => { try { writeJsonAtomic(fs, markerFile, { at: new Date(now()).toISOString(), ...value }); } catch (error) { log(`marker write failed: ${error?.code ?? 'error'}`); } };
  const giveUpOrRetry = (reason, extra = {}) => {
    const next = attempts + 1;
    if (next >= MAX_ATTEMPTS) { finish('relogin', { reason, attempts: next, ...extra }); return { status: 'relogin', safeStorage: wrapped, reason }; }
    writeMarker({ done: false, attempts: next, reason, ...extra });
    return { status: 'retry', safeStorage: wrapped, reason };
  };
  function finish(outcome, extra = {}) {
    writeMarker({ done: true, outcome, files: [], ...extra });
    removeLegacyApp({ fs, supportDir, log });
  }

  // b. 集める
  const targets = [];
  const corrupt = [];
  const pending = new Set();
  for (const file of files) {
    const read = readSecretFile(fs, file);
    if (!read) continue;
    if (read.corrupt) { corrupt.push(label(file)); continue; }
    if (read.data.sealedBy === SEALED_BY) continue;
    const entries = encryptedEntries(read.data);
    if (!entries.length) continue;
    targets.push({ file, ciphers: new Set(entries.map(entry => entry.cipher)) });
    for (const entry of entries) {
      // 新しい鍵で開けて JSON になるものは、もう新しい鍵の物（旧い鍵の暗号文は新しい鍵では普通は開けない）
      let openable = false;
      try { openable = isJson(safeStorage.decryptString(Buffer.from(entry.cipher, 'base64'))); } catch { openable = false; }
      if (!openable) pending.add(entry.cipher);
    }
  }

  if (!pending.size) {
    // 書き直す物が無い。壊れたファイルがあれば印を付けず、続けて見張る（上限で終える）
    if (corrupt.length) return giveUpOrRetry('corrupt-file', { corrupt });
    finish('nothing');
    return { status: 'nothing', safeStorage: wrapped };
  }

  // c. 平文を得る
  const ciphers = [...pending];
  const writeBackups = () => {
    const names = [];
    for (const { file } of targets) { try { copyBackupOnce(fs, file); names.push(label(file)); } catch (error) { log(`backup failed: ${error?.code ?? 'error'}`); } }
    return names;
  };
  let values = new Map();
  const child = await decryptViaLegacyChild({ fs, supportDir, ciphers, run, log });
  if (child.kind === 'timeout') return giveUpOrRetry('child-timeout');
  if (child.kind === 'ok') values = new Map(child.values);
  // 「全部開けた」かどうかは件数でなく、移行待ちの暗号文ごとに見る。子が一部しか開けなかった分だけ、旧い項目を直接読んで開ける
  let unresolved = ciphers.filter(cipher => !values.has(cipher));
  if (unresolved.length) {
    const password = await Promise.resolve().then(readKeychainPassword).catch(() => null);
    if (password) for (const [cipher, value] of decryptViaKeychain({ password, ciphers: unresolved })) values.set(cipher, value);
    unresolved = ciphers.filter(cipher => !values.has(cipher));
    // 前の起動で一部だけ移せていた（印に partial がある）なら、今回 1 つも開けなくてもすぐには諦めず、上限まで再試行する
    if (!values.size && !marker?.partial) {
      // 入れ直し: .bak を残し、ファイルは触らない。入口（legacy-app）は閉じる。旧い鍵束の項目は残す
      const backups = writeBackups();
      finish('relogin', { files: backups, reason: child.kind === 'ok' ? 'undecryptable' : `child-${child.kind}`, attempts: attempts + 1, ...(corrupt.length ? { corrupt } : {}) });
      return { status: 'relogin', safeStorage: wrapped, files: backups };
    }
  }

  // d. 表（暗号文 → 平文）。メモリだけ
  for (const [cipher, value] of values) wrapped.table.set(cipher, value);

  // e. 書き直す（ファイルごとに排他）
  const lock = withFileLock ?? (await import('../core/secret-store.mjs')).withFileLock;
  const rewritten = [];
  let failed = 0;
  for (const { file, ciphers: own } of targets) {
    if (![...own].some(cipher => wrapped.table.has(cipher))) continue;
    // このファイルの移行待ちの暗号文が 1 つでも開けないまま残るなら、sealedBy を付けない
    const seal = [...own].every(cipher => !pending.has(cipher) || wrapped.table.has(cipher));
    try {
      const count = await lock(`${file}.lock`, async () => rewriteFile({ fs, file, safeStorage, table: wrapped.table, seal }));
      if (count) rewritten.push(label(file));
    } catch (error) { failed += 1; log(`rewrite failed: ${label(file)} (${error?.code ?? error?.message ?? 'error'})`); }
  }
  // 一部だけ移せた: 開けなかった数（暗号文の種類の数）。値は含めない。印と案内に出す
  const partial = unresolved.length ? { partial: { remaining: unresolved.length, of: Number.isInteger(marker?.partial?.of) ? marker.partial.of : ciphers.length } } : {};
  if (failed || corrupt.length || unresolved.length) {
    // 書けなかった・壊れたファイルがある・一部の暗号文が開けない。表は残し（この起動の間、口は旧い暗号文にも答える）、
    // 印（done）は付けず、legacy-app も消さず、次の起動で残りだけをやり直す。上限に達したら入れ直しの案内で終える
    const reason = failed ? 'rewrite-failed' : corrupt.length ? 'corrupt-file' : 'partial';
    const outcome = giveUpOrRetry(reason, { ...(corrupt.length ? { corrupt } : {}), ...partial });
    return { ...outcome, ...(unresolved.length && outcome.status === 'retry' ? { status: 'partial' } : {}), files: rewritten, ...partial };
  }

  // f. 印 → 表を捨てる → 入口を閉じる
  finish('rewritten', { files: rewritten, attempts: attempts + 1 });
  wrapped.clear();
  return { status: 'rewritten', safeStorage: wrapped, files: rewritten };
}

// ---- 3. 片付け -----------------------------------------------------------------------------------------------------

/** electron-updater の保存先の名前（app-update.yml の updaterCacheDirName。無ければ <アプリ名>-updater） */
function updaterCacheDirName({ fs = nodeFs, feedFile, appName = NEW_APP_NAME }) {
  try {
    const name = parseYaml(fs.readFileSync(feedFile, 'utf8'))?.updaterCacheDirName;
    if (typeof name === 'string' && /^[A-Za-z0-9_. -]+$/.test(name)) return name;
  } catch { /* 読めなければ既定 */ }
  return `${appName}-updater`;
}

/**
 * 旧い id が残した物を 1 回だけ片付ける（§1.5）。済んだ印 <userData>/mac-identity-cleanup.json。
 * 移し終えた後（秘密の移行の印が done）にだけ呼ぶ。失敗しても投げない。
 * @returns {Promise<{ ran: boolean, removed: string[] }>}
 */
async function cleanupOldIdentity({ userData, home = nodeOs.homedir(), fs = nodeFs, platform = process.platform, currentUpdaterCache, now = Date.now, log = () => {} }) {
  const markerFile = nodePath.join(userData, CLEANUP_MARKER_FILE);
  if (platform !== 'darwin' || readMarker(fs, markerFile)?.done) return { ran: false, removed: [] };
  const targets = [
    nodePath.join(home, 'Library', 'Caches', `${OLD_BUNDLE_ID}.ShipIt`),
    nodePath.join(home, 'Library', 'Caches', OLD_BUNDLE_ID),
    nodePath.join(home, 'Library', 'Preferences', `${OLD_BUNDLE_ID}.plist`),
  ];
  // 今の更新の保存先が同じ名前なら（package.json の name がまだ旧いとき）、使っているので消さない
  if (currentUpdaterCache !== OLD_UPDATER_CACHE) targets.push(nodePath.join(home, 'Library', 'Caches', OLD_UPDATER_CACHE));
  const removed = [];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(nodePath.basename(target));
    } catch (error) { log(`cleanup failed: ${nodePath.basename(target)} (${error?.code ?? 'error'})`); }
  }
  try { writeJsonAtomic(fs, markerFile, { done: true, at: new Date(now()).toISOString(), removed }); } catch (error) { log(`cleanup marker failed: ${error?.code ?? 'error'}`); }
  return { ran: true, removed };
}

/**
 * 移行の直後に 1 回だけ、画面収録・アクセシビリティ・マイクの許可し直しを案内する窓を出すか。
 * 旧い id の許可は引き継がれないので、コンピューターの操作などを使っていた人にだけ意味がある。出すのは片付けが実際に走った起動だけ
 */
function shouldGuideRegrant(cleanup) { return Boolean(cleanup?.ran); }

module.exports = {
  NEW_APP_NAME, SEALED_BY, MARKER_FILE, CLEANUP_MARKER_FILE, BAK_SUFFIX, OLD_KEYCHAIN_SERVICE, OLD_BUNDLE_ID, MAX_ATTEMPTS, PERMISSION_PANES,
  DATA_SECRET_FILES, USER_DATA_SECRET_FILES,
  applyMacIdentity, migrateSecretKeys, createMigratingSafeStorage, decryptWithKeychainPassword, readOldKeychainPassword,
  cleanupOldIdentity, updaterCacheDirName, shouldGuideRegrant, bridgeConfig,
};
