// WSL ホスト（docs/specs/desktop.md）。Windows の main で動く。
//
// WSL のディストロを一覧し、その中に Pleiad のサーバー（配布物の resources\app のうち core・web・bin・pure JS の依存）を
// tar で写して起こし、localhost の転送（WSL 2 の NAT 既定・mirrored 両方で 127.0.0.1 が届く）で画面を開く。
// 中継・ペアリングは使わない。同じ PC の同じ利用者が両側にいるので、画面のトークンを渡すだけで済む（VS Code の Remote-WSL と同じ形）。
//
//   WSL 側の置き場（$HOME の下）:
//     ~/.pleiad/wsl-host/<アプリの版>-<ビルドの短いハッシュ>/   サーバーの木（.wsl-host.json は写した印）
//     ~/.pleiad/                                                 サーバーのデータ置き場（既定。control.json・logs/）
//   Windows 側の置き場（userData の下）:
//     wsl-hosts.json    ディストロごとのホスト ID・画面トークン（safeStorage で暗号化。復号できなければもう一度起こし直す）・ポート
//
// ホスト ID は WSL のサーバーの own-host-id（データ置き場の中。core/server.mjs）と同じ値にする。本体の窓はこの ID で
// ほかのホストと同じ口（desktop/remote-hosts.cjs の hostConnections）を張り、ready の hostId と突き合わせる。
//
// Node の組み込みだけ。main と試験が読む。実行は createWslHosts に runner（run・spawnDetached）を渡す。
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { shortBuildHash } = require('./runtime-manifest.cjs');
const { DATA_DIR_NAME } = require('../core/paths.cjs');
const { spawnRaw, spawnDetached: spawnDetachedProcess } = require('./process.cjs');

/** サーバーが要る Node の下限（AGENTS.md と同じ） */
const MIN_NODE = Object.freeze({ major: 22, minor: 16 });
/** WSL 内の、版ごとのサーバーの木を置く所（$HOME からの相対。データ置き場の名前は core/paths.cjs から取る） */
const WSL_HOST_DIR = `${DATA_DIR_NAME}/wsl-host`;
/** 写した印のファイル名（木の中の相対）。tar の末尾に足して一緒に届ける */
const MARKER_FILE = '.wsl-host.json';
const MARKER_SCHEMA = 1;
/** サーバーの入口（木の中の相対） */
const SERVER_ENTRY = 'core/server.mjs';
/** サーバーのデータ置き場（既定）と control.json の場所 */
const DATA_DIR_REL = DATA_DIR_NAME;
const CONTROL_REL = `${DATA_DIR_REL}/control.json`;
const HOST_ID_REL = `${DATA_DIR_REL}/own-host-id`;
/**
 * 画面の既定のポート（使い始めたポートを Windows 側に覚える）。Windows の Pleiad の既定（7420）とずらす:
 * WSL 2 の NAT では WSL の中の 7420 が空いていても、Windows の 127.0.0.1:7420 は Windows の Pleiad に届くため
 */
const DEFAULT_PORT = 7460;
/** ホスト ID の形（core/server.mjs の own-host-id・desktop/remote-hosts.cjs の HOST_ID と同じ） */
const HOST_ID_RE = /^[a-z2-7]{26}$/;
const HOST_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const newHostId = () => Array.from(crypto.randomBytes(26), byte => HOST_ID_ALPHABET[byte % 32]).join('');
/** 版の名前（desktop/runtime.cjs の versionKey と同じ決め方）。スクリプトに埋め込むので形を限る */
const KEY_RE = /^[\w.+-]+$/;

/**
 * WSL に写すファイルか。resources\app（manifest.json の鍵）から:
 * - desktop/（Electron の main 側。WSL では動かさない）
 * - manifest.json（resources\app 全体の目録。WSL 側には自分の印を書く）
 * - node_modules のうち Windows 専用・native の包み（koffi・@koromix・sherpa-onnx・electron-updater・agent-browser の実行ファイル）
 * を除く全部。core・web・bin・pure JS の依存（ws・zod・yaml・smol-toml・yjs・i18next・@modelcontextprotocol/sdk・pdfjs-dist・pleiad-agent・@tanstack/query-core）が残る。
 */
const EXCLUDED = Object.freeze([
  /^desktop\//,
  /^manifest\.json$/,
  /^node_modules\/koffi\//,
  /^node_modules\/@koromix\//,
  /^node_modules\/sherpa-onnx-node\//,
  /^node_modules\/sherpa-onnx-[^/]+\//,
  /^node_modules\/electron-updater\//,
  /^node_modules\/agent-browser\//,
]);

const isWslServerFile = rel => {
  const s = String(rel ?? '');
  if (!s || s.includes('\\') || s.startsWith('/') || s.split('/').some(p => !p || p === '.' || p === '..')) return false;
  return !EXCLUDED.some(re => re.test(s));
};

/** manifest（desktop/runtime-manifest.cjs）から、WSL に写すファイルの一覧（並べ替え済み） */
function wslServerFiles(manifest) {
  const files = manifest?.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw Object.assign(new Error('manifest is missing'), { code: 'manifest-missing' });
  return Object.keys(files).filter(isWslServerFile).sort();
}

/** 版の名前。main が読んだ manifest から作る */
const versionKeyOf = manifest => {
  const key = `${String(manifest?.appVersion ?? '').replace(/[^\w.+-]/g, '_')}-${shortBuildHash(manifest?.buildHash ?? '')}`;
  if (!KEY_RE.test(key)) throw Object.assign(new Error(`invalid version key: ${key}`), { code: 'key-invalid' });
  return key;
};

// ── wsl.exe の出力の読み方 ────────────────────────────────────

/** `wsl -l -v` は UTF-16LE で出す（Windows のコンソール API 互換）。文字列ならそのまま */
function decodeWslText(input) {
  const text = typeof input === 'string' ? input : Buffer.isBuffer(input) ? input.toString('utf16le') : String(input ?? '');
  return text.replace(/^\ufeff/, '');
}

/** `wsl -l -v` の一覧を行へ。戻り値 [{ name, state, version, isDefault }]（古い wsl.exe で状態が読めなければ state: null） */
function parseDistroList(input) {
  const rows = [];
  for (const line of decodeWslText(input).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(/^\s*(\*)?\s*(.+?)\s+(\S+)\s+(\d+)\s*$/);
    if (!m) continue;   // 見出し（NAME STATE VERSION）や壊れた行
    rows.push({ isDefault: m[1] === '*', name: m[2].trim(), state: m[3], version: Number(m[4]) });
  }
  return rows;
}

/** `wsl -l -q` の形（1 行 1 つの名前。UTF-16LE のこともある）を名前の配列へ */
function parseNameList(input) {
  return decodeWslText(input).replace(/\0/g, "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

/** `node --version` の出力（v22.16.0）を番号へ。読めなければ null */
function parseNodeVersion(text) {
  const m = String(text ?? '').match(/v?(\d+)\.(\d+)\.(\d+)/);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/** Node の版が下限以上か */
function nodeVersionOk(version) {
  if (!version) return false;
  return version.major > MIN_NODE.major
    || (version.major === MIN_NODE.major && version.minor >= MIN_NODE.minor);
}

// ── tar（ustar）を書く ────────────────────────────────────────
// core/claude-sdk-install.mjs の readTar と対になる書き手。読み手と同じ規則（普通のファイルだけ・パスは / 区切り）で書く。

const OCTAL = (n, len) => `${n.toString(8)}\0`.padStart(len, '0');

/** ustar のへッダー。名前が 100 バイトを超えるときは prefix へ割る（割れなければ Error） */
function tarHeader(name, size, { mtime = 0, mode = 0o644 } = {}) {
  const raw = Buffer.from(String(name), 'utf8');
  let file = raw, prefix = Buffer.alloc(0);
  if (raw.length > 100) {
    // / の位置で割って、prefix ≤ 155・名前 ≤ 100 にする
    let split = -1;
    for (let i = raw.length - 101; i <= 155; i++) {
      if (i >= 0 && i < raw.length && raw[i] === 0x2f && i <= 155 && raw.length - i - 1 <= 100) { split = i; break; }
    }
    if (split < 0) throw Object.assign(new Error(`a tar entry name cannot be split: ${name.slice(0, 200)}`), { code: 'tar-name' });
    prefix = raw.subarray(0, split);
    file = raw.subarray(split + 1);
  }
  const block = Buffer.alloc(512);
  file.copy(block, 0);
  block.write(OCTAL(mode, 8), 100);
  block.write(OCTAL(0, 8), 108);          // uid
  block.write(OCTAL(0, 8), 116);          // gid
  block.write(OCTAL(size, 12), 124);
  block.write(OCTAL(Math.floor(mtime / 1000), 12), 136);
  block.write('        ', 148);           // chksum（下で埋める）
  block.write('0', 156);                  // typeflag: 普通のファイル
  block.write('ustar\0', 257);
  block.write('00', 263);
  prefix.copy(block, 345);
  let sum = 0;
  for (const b of block) sum += b;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** entries（{ path, data }。data は Buffer）の tar を、512 ごとの Buffer として順に返す */
async function* tarChunks(entries, { readFile = fsp.readFile } = {}) {
  const pad = size => Buffer.alloc((512 - (size % 512)) % 512);
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : await readFile(String(entry.data));
    yield tarHeader(entry.path, data.length, entry.mtime ? { mtime: entry.mtime } : {});
    yield data;
    if (data.length % 512) yield pad(data.length);
  }
  yield Buffer.alloc(1024);   // 終わりの印
}

// ── ホストの操作 ──────────────────────────────────────────────

/**
 * 利用者のターミナルと同じ PATH と Node を探すシェルの断片。PATH を差し替え、Node の絶対パスを PLEIAD_NODE に置く（無ければ空）。
 * wsl.exe から走らせる `bash -lc` は対話でないので、nvm・fnm・volta などを ~/.bashrc（Ubuntu の既定では対話でなければ冒頭で抜ける）や
 * ~/.zshrc で読み込む人の Node が見えない。VS Code の Remote-WSL と同じく、利用者のログインシェルを対話で 1 回起こして PATH を写す。
 *   - ログインシェルが bash・zsh 以外（fish など）なら bash で読む
 *   - Windows のドライブ（/mnt/c/…）の node は使わない（Windows の Node を WSL のサーバーにしない）。/mnt/wsl など Linux の置き場は使う
 *   - それでも無ければ nvm の既定の置き場の一番新しい版
 */
function nodeResolveScript() {
  return [
    'pleiad_sh=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'case "$pleiad_sh" in */bash|*/zsh) ;; *) pleiad_sh=bash;; esac',
    `pleiad_path=$("$pleiad_sh" -lic 'printf "\n@@path=%s\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^@@path=//p' | tail -n 1)`,
    '[ -n "$pleiad_path" ] && PATH="$pleiad_path" && export PATH',
    'PLEIAD_NODE=$(command -v node 2>/dev/null)',
    'case "$PLEIAD_NODE" in /mnt/[A-Za-z]/*|"") PLEIAD_NODE=$(ls -d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1);; esac',
    'if [ -n "$PLEIAD_NODE" ]; then PATH="$(dirname "$PLEIAD_NODE"):$PATH"; export PATH; fi',
  ].join('\n');
}

/**
 * ディストロの中の状態を 1 回の wsl.exe で読むスクリプト。@@ の行で区切る。
 * withNode が偽なら Node を探さない（起動・停止の待ちで繰り返し読むときは、対話のシェルを毎回起こさない）
 */
function inspectScript(key, { withNode = true } = {}) {
  const dir = `$HOME/${WSL_HOST_DIR}/${key}`;
  return [
    ...(withNode ? [nodeResolveScript()] : []),
    'echo "@@node"',
    ...(withNode ? ['[ -n "$PLEIAD_NODE" ] && "$PLEIAD_NODE" --version 2>/dev/null || true'] : []),
    'echo "@@marker"',
    `cat "${dir}/${MARKER_FILE}" 2>/dev/null || true`,
    'echo "@@control"',
    `cat "$HOME/${CONTROL_REL}" 2>/dev/null || true`,
    'echo "@@hostid"',
    `cat "$HOME/${HOST_ID_REL}" 2>/dev/null || true`,
    'echo "@@alive"',
    `pid=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' "$HOME/${CONTROL_REL}" 2>/dev/null)`,
    'if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then echo "$pid"; else echo none; fi',
  ].join('\n');
}

/** inspectScript の出力を { node, installed, control, hostId, alivePid } へ。読めない所は null */
function parseInspect(text) {
  const sections = new Map();
  let current = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.startsWith('@@')) { current = line.slice(2); sections.set(current, []); continue; }
    if (current != null) sections.get(current).push(line);
  }
  const pick = name => (sections.get(name) ?? []).join('\n').trim();
  let control = null;
  try { control = JSON.parse(pick('control')) ?? null; } catch { control = null; }
  let installed = null;
  try { installed = JSON.parse(pick('marker')) ?? null; } catch { installed = null; }
  const alive = pick('alive');
  const hostId = pick('hostid');
  return {
    hostId: HOST_ID_RE.test(hostId) ? hostId : null,
    node: parseNodeVersion(pick('node')),
    installed: installed && installed.schema === MARKER_SCHEMA ? installed : null,
    control: control && typeof control === 'object' ? control : null,
    alivePid: /^\d+$/.test(alive) ? Number(alive) : null,
  };
}

const tokenText = () => crypto.randomBytes(16).toString('hex');

/**
 * WSL ホストの口。deps:
 *   run(args, { input?, timeoutMs? })  wsl.exe を引数で走らせて終わるのを待つ。input は stdin へ（Buffer か Readable）
 *   spawnDetached(args, { input })     main の子でない形で起こす（start 専用）。input は stdin へ（トークンなど、wsl.exe のコマンドラインに載せないもの）。戻り値 { pid }
 *   appRoot                            resources\app（npm start の作業ツリーではリポジトリの根）
 *   manifest                           resources\app の manifest（desktop/runtime-manifest.cjs）。無ければ buildManifest で作る
 *   stateDir                           Windows 側の wsl-hosts.json を置く所（userData）
 *   cipher                             safeStorageCipher 互換（encrypt・decrypt）。無ければ平文
 *   log                                1 行の文字列を受け取る
 *   pickPort(preferred)                Windows の 127.0.0.1 で空いているポート（preferred が空いていればそれ）。無ければ preferred のまま
 *   probeHostId(origin, token)         動いているサーバーが ready で名乗るホスト ID（読めなければ null）。中継を有効にしたサーバーは
 *                                      own-host-id でなく中継の ID を名乗る（core/server.mjs の ownHostIdNow）ので、名乗りを正本にする
 */
function createWslHosts(deps) {
  const { run, spawnDetached, appRoot, manifest, stateDir,
    cipher = null, log = () => {}, readFile = fsp.readFile, now = Date.now, wait = delay, pickPort = async port => port, probeHostId = async () => null } = deps;

  const key = versionKeyOf(manifest);
  const dirRel = `${WSL_HOST_DIR}/${key}`;
  const stateFile = path.join(stateDir, 'wsl-hosts.json');
  let stateChain = Promise.resolve();

  // ── Windows 側の状態（ディストロごとのトークンとポート） ──
  async function readState() {
    try {
      const raw = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
      const distros = raw?.distros && typeof raw.distros === 'object' ? raw.distros : {};
      const out = {};
      for (const [name, rec] of Object.entries(distros)) {
        let token = null;
        if (typeof rec?.token === 'string' && rec.token) {
          try { token = cipher ? await cipher.decrypt(rec.token) : rec.token; } catch { token = null; }
        }
        out[name] = { token, port: Number.isInteger(rec?.port) ? rec.port : null, hostId: HOST_ID_RE.test(String(rec?.hostId)) ? rec.hostId : null };
      }
      return out;
    } catch { return {}; }
  }
  async function writeState(next) {
    await fsp.mkdir(stateDir, { recursive: true });
    const distros = {};
    for (const [name, rec] of Object.entries(next)) {
      distros[name] = { ...(rec.hostId ? { hostId: rec.hostId } : {}),
        ...(rec.token ? { token: cipher ? await cipher.encrypt(rec.token) : rec.token } : {}),
        ...(rec.port ? { port: rec.port } : {}) };
    }
    await fsp.writeFile(stateFile, `${JSON.stringify({ schema: 1, distros }, null, 2)}\n`, { mode: 0o600 });
  }
  // 書き込みは 1 本ずつ。1 回の失敗（容量不足など）で後の書き込みが止まらないよう、鎖には失敗を握った形を残す
  const updateState = mutate => {
    const next = stateChain.then(async () => { const s = await readState(); const value = mutate(s) ?? s; await writeState(value); return value; });
    stateChain = next.catch(() => {});
    return next;
  };

  // ── 読む ──
  async function inspect(distro, { withNode = true } = {}) {
    const r = await run(['-d', distro, '-e', 'bash', '-lc', inspectScript(key, { withNode })]);
    if (r.code !== 0) throw Object.assign(new Error(`wsl.exe exited with ${r.code}`), { code: 'wsl-failed', stderr: r.stderr?.toString?.() ?? '' });
    return parseInspect(r.stdout);
  }

  /**
   * 一覧。戻り値 [{ name, hostId, isDefault, state, version, awake, node, nodeOk, installed, running }]
   * hostId はディストロごとに 1 度だけ決めて覚える（中のサーバーが own-host-id を持っていれば、それに合わせる）。
   * 中を読む（inspect）のは、いま動いているディストロだけ。止まっているディストロに wsl.exe -d を打つと、それだけで起動してしまうため、
   * 一覧を見ただけでは起こさない。止まっている行は awake: false で、node・nodeOk・installed は分からない（null）。
   * withNode が偽なら Node を探さない（node・nodeOk は null。対話のシェルを毎回起こさない）。
   * 動いているかを読めなかった（wsl.exe が応答しない・起こせない）ときは、止まっていると言わず awake: null にする。
   * 動いているディストロの中を読めなかったときは、止まっていると言わず running: null にする（node・nodeOk・installed も null）
   */
  async function listDistros({ withNode = true } = {}) {
    const list = await run(['-l', '-v']);
    if (list.code !== 0) throw Object.assign(new Error('wsl.exe -l -v failed'), { code: 'wsl-failed' });
    const rows = parseDistroList(list.stdout);
    // 動いているものの名前（`-l -v` の STATE の文言は OS の言語で変わり得るので、名前だけを返す口で見る）。
    // 動いているディストロが無いと wsl.exe は 0 以外で終わるので、そのときは空とみなす。
    // 時間切れ・起こせないなど、答えが返らなかったときは分からない（null）として、止まっている扱いにしない
    const awakeList = await run(['-l', '--running', '-q']).catch(e => { log(`wsl -l --running failed: ${e?.code ?? e?.message}`); return null; });
    const awake = awakeList == null ? null : new Set(awakeList.code === 0 ? parseNameList(awakeList.stdout) : []);
    const ids = await hostIdsFor(rows.map(row => row.name));
    const state = await readState().catch(() => ({}));
    const out = await Promise.all(rows.map(async row => {
      const base = { ...row, hostId: ids[row.name] };
      if (awake == null) return { ...base, awake: null, node: null, nodeOk: null, installed: null, running: false };
      if (!awake.has(row.name)) return { ...base, awake: false, node: null, nodeOk: null, installed: null, running: false };
      let info = null;
      try { info = await inspect(row.name, { withNode }); } catch { info = null; }
      // 中を読めなかった（時間切れ・異常終了）: 動いているとも止まっているとも言わない（running: null）。
      // running: false にすると、動いているサーバーの口を上位（desktop/wsl-connections.cjs）が捨ててしまう
      if (!info) return { ...base, awake: true, node: null, nodeOk: null, installed: null, running: null };
      // 動いているサーバーは名乗りを正本にする（中継を有効にしたサーバーは own-host-id と違う ID を名乗る）
      const token = state[row.name]?.token;
      const named = info?.alivePid && info?.control?.origin && /^[0-9a-f]{32}$/.test(String(token))
        ? await probeHostId(info.control.origin, token).catch(() => null) : null;
      const hostId = named ?? info?.hostId ?? null;
      return {
        ...base,
        ...(hostId ? { hostId } : {}),
        awake: true,
        // 中を読めなかった（時間切れなど）ときは、Node が無いと言わず分からない（null）にする
        node: withNode && info ? info.node ?? null : null,
        nodeOk: withNode && info ? nodeVersionOk(info.node) : null,
        installed: info?.installed?.buildHash === manifest.buildHash,
        running: Boolean(info?.alivePid),
      };
    }));
    // 中のサーバーの ID（名乗り・own-host-id）が覚えた ID と違えば（前から WSL で Pleiad を使っていた・中継を有効にした）、中の ID に合わせて覚え直す
    const moved = out.filter(row => row.hostId !== ids[row.name]);
    if (moved.length) await updateState(s => { const next = { ...s }; for (const row of moved) next[row.name] = { ...(next[row.name] ?? {}), hostId: row.hostId }; return next; }).catch(e => log(`wsl hosts: saving host ids failed: ${e.message}`));
    return out;
  }

  /** ディストロごとのホスト ID。まだ無いものは作って覚える（覚えられなくても、この一覧ではその値を使う） */
  async function hostIdsFor(names) {
    const known = await readState();
    const ids = {};
    for (const name of names) ids[name] = known[name]?.hostId ?? null;
    const missing = names.filter(name => !ids[name]);
    if (!missing.length) return ids;
    for (const name of missing) ids[name] = newHostId();
    const saved = await updateState(s => {
      const next = { ...s };
      for (const name of missing) next[name] = { ...(next[name] ?? {}), hostId: next[name]?.hostId ?? ids[name] };
      return next;
    }).catch(e => { log(`wsl hosts: saving host ids failed: ${e.message}`); return null; });
    for (const name of missing) ids[name] = saved?.[name]?.hostId ?? ids[name];
    return ids;
  }

  // ── 写す ──
  /** サーバーの木を tar で写す。版が同じ印があれば何もしない。戻り値 { installed: boolean, alreadyInstalled: boolean } */
  async function install(distro) {
    // 写したかは印だけで分かる。Node の判定は start が済ませている（対話のシェルをもう一度起こさない）
    const info = await inspect(distro, { withNode: false });
    if (info.installed?.buildHash === manifest.buildHash) return { installed: true, alreadyInstalled: true };
    const files = wslServerFiles(manifest);
    if (!files.length) throw Object.assign(new Error('no server files in the manifest'), { code: 'manifest-missing' });
    const marker = `${JSON.stringify({ schema: MARKER_SCHEMA, appVersion: manifest.appVersion, buildHash: manifest.buildHash, installedAt: new Date(now()).toISOString() })}\n`;
    // tar は 1 つの先頭フォルダー（版の名前）の中に全部を届ける。印はその末尾に足す（写しの途中で止まれば印が無いので、次はもう一度写す）
    const entries = [
      ...files.map(rel => ({ data: path.join(appRoot, ...rel.split('/')), path: `${key}/${rel}` })),
      { data: Buffer.from(marker, 'utf8'), path: `${key}/${MARKER_FILE}` },
    ];
    const script = `mkdir -p "$HOME/${WSL_HOST_DIR}" && tar -xf - -C "$HOME/${WSL_HOST_DIR}"`;
    const r = await run(['-d', distro, '-e', 'bash', '-lc', script], { input: Readable.from(tarChunks(entries, { readFile })), timeoutMs: INSTALL_TIMEOUT_MS });
    if (r.code !== 0) throw Object.assign(new Error(`copying the server into ${distro} failed (exit ${r.code})`), { code: 'install-failed', stderr: r.stderr?.toString?.() ?? '' });
    // 使っていない古い版の木を消す（今の版だけ残す。データ置き場には触れない）
    const prune = `for d in "$HOME/${WSL_HOST_DIR}"/*; do [ "$d" = "$HOME/${dirRel}" ] || rm -rf "$d"; done`;
    await run(['-d', distro, '-e', 'bash', '-lc', prune], { timeoutMs: PRUNE_TIMEOUT_MS }).catch(e => log(`wsl prune failed: ${e.message}`));
    return { installed: true, alreadyInstalled: false };
  }

  // ── 起こす・止める ──
  /**
   * 開くための起動。今の版の木が写してあり、トークンの分かるサーバーが動いていれば付け直す。
   * そうでなければ、動いているサーバー（古い版・トークンの分からないもの）を止め、今の版の木が無ければ写してから起こす。
   * 戻り値 { url, origin, token, hostId, pid, reused, installed }（installed は今回写したか）
   * onPhase('copying' | 'starting') で、写し始め・起こし始めを知らせる（本体の窓の「準備しています」「起動しています」）。
   * hostId は中のサーバーの own-host-id。まだ無ければ、覚えた ID（無ければ新しく作る）を起こす前に書いておく
   */
  async function start(distro, { onPhase = () => {} } = {}) {
    const state = await readState();
    const saved = state[distro] ?? {};
    const rememberedId = saved.hostId ?? (await hostIdsFor([distro]))[distro];
    let before;
    try { before = await inspect(distro); }
    catch (e) {
      // wsl.exe が応答しない・異常終了した: Node が無い（no-node）と同じにせず、読めなかった失敗として伝える
      throw Object.assign(new Error(`reading the state of ${distro} failed: ${e?.message ?? e}`), { code: e?.code ?? 'wsl-failed' });
    }
    if (!nodeVersionOk(before.node)) {
      throw Object.assign(new Error(`Node.js ${MIN_NODE.major}.${MIN_NODE.minor} or newer is required inside ${distro}`), { code: 'no-node' });
    }
    const oldPid = before?.alivePid ?? null;
    const current = before?.installed?.buildHash === manifest.buildHash;
    if (oldPid && current && /^[0-9a-f]{32}$/.test(String(saved.token)) && before?.control?.origin) {
      const hostId = (await probeHostId(before.control.origin, saved.token)) ?? before.hostId ?? rememberedId;
      if (hostId !== saved.hostId) await updateState(s => ({ ...s, [distro]: { ...(s[distro] ?? {}), hostId } })).catch(e => log(`wsl host ${distro}: saving the host id failed: ${e.message}`));
      return { url: `${before.control.origin}/?token=${encodeURIComponent(saved.token)}`, origin: before.control.origin, token: saved.token, hostId, pid: oldPid, reused: true, installed: false };
    }
    // 写しの後の片付けは今の版以外の木を消すので、古い版で動いているサーバーは先に止める
    if (oldPid) await stopDistro(distro);
    if (!current) onPhase('copying');
    const copied = current ? false : !(await install(distro)).alreadyInstalled;
    onPhase('starting');
    // トークンは開発者が作る乱数（hex 32 字）。覚えていた値が壊れていたら作り直す（標準入力で渡す前に形を確かめる）
    const token = /^[0-9a-f]{32}$/.test(String(saved.token)) ? saved.token : tokenText();
    // Windows の 127.0.0.1 で空いているポート（ほかの Pleiad・別のディストロと重ねない）
    const port = await pickPort(saved.port ?? DEFAULT_PORT);
    const hostId = before?.hostId ?? rememberedId;
    // Node と PATH は利用者のターミナルと同じものにする（エージェントの CLI も、その PATH で探す）
    const script = [
      // 画面のトークンは wsl.exe のコマンドラインに載せない（同じ WSL の他のプロセス・アカウントにプロセス一覧で読めるため）。標準入力から受け取る
      'IFS= read -r pleiad_token || exit 1',
      '[ ${#pleiad_token} -eq 32 ] || exit 1',
      nodeResolveScript(),
      '[ -n "$PLEIAD_NODE" ] || exit 127',
      // 中のサーバーのホスト ID（own-host-id）が無ければ、覚えた ID を書いておく（あれば触らない）
      `[ -s "$HOME/${HOST_ID_REL}" ] || { mkdir -p "$HOME/${DATA_DIR_REL}" && printf '%s\\n' ${hostId} > "$HOME/${HOST_ID_REL}"; }`,
      // 出力は WSL のデータ置き場の logs/server.log へ（core/server-log.mjs。token は伏せる）
      `exec env PLEIAD_PORT=${port} PLEIAD_TOKEN="$pleiad_token" PLEIAD_SERVER_LOG="$HOME/${DATA_DIR_REL}/logs/server.log" "$PLEIAD_NODE" "$HOME/${dirRel}/${SERVER_ENTRY}"`,
    ].join('\n');
    const child = spawnDetached(['-d', distro, '-e', 'bash', '-lc', script], { input: `${token}\n` });
    log(`wsl host ${distro}: starting (wsl pid ${child.pid})`);
    // 起動の待ち: control.json が新しい pid・origin を書くまで。起動の速さは拾うもの（ターン・MCP）で変わるので長めに待つ
    const deadline = now() + START_TIMEOUT_MS;
    for (;;) {
      const info = await inspect(distro, { withNode: false }).catch(() => null);
      if (info?.control?.origin && info.alivePid && info.alivePid !== oldPid) {
        // 保存に失敗しても、起きたサーバーの窓は開く（次に開くときはトークンが分からないので、止めて起こし直す）
        const startedId = (await probeHostId(info.control.origin, token)) ?? info.hostId ?? hostId;
        await updateState(s => ({ ...s, [distro]: { ...(s[distro] ?? {}), token, port, hostId: startedId } })).catch(e => log(`wsl host ${distro}: saving the token failed: ${e.message}`));
        return { url: `${info.control.origin}/?token=${encodeURIComponent(token)}`, origin: info.control.origin, token, hostId: startedId, pid: info.alivePid, reused: false, installed: copied };
      }
      if (now() >= deadline) throw Object.assign(new Error(`wsl host ${distro} did not start within ${START_TIMEOUT_MS / 1000}s`), { code: 'start-timeout' });
      await wait(POLL_MS);   // wait: control.json の書き換えを、ポーリングで拾う待ち
    }
  }

  async function stopDistro(distro) {
    const info = await inspect(distro, { withNode: false }).catch(() => null);
    if (!info?.alivePid) return { stopped: true, wasRunning: false };
    await run(['-d', distro, '-e', 'bash', '-lc', `kill ${info.alivePid}`]).catch(e => log(`wsl stop failed: ${e.message}`));
    const deadline = now() + STOP_TIMEOUT_MS;
    while (now() < deadline) {
      const next = await inspect(distro, { withNode: false }).catch(() => null);
      if (!next?.alivePid) break;
      await wait(POLL_MS);   // wait: プロセスの終わりを、ポーリングで拾う待ち
    }
    return { stopped: true, wasRunning: true };
  }

  /** 写した木を消す（データ置き場には触れない。ホスト ID は中の own-host-id と同じなので覚えたまま） */
  async function remove(distro) {
    await stopDistro(distro);
    await run(['-d', distro, '-e', 'bash', '-lc', `rm -rf "$HOME/${dirRel}"`]);
    await updateState(s => ({ ...s, [distro]: { hostId: s[distro]?.hostId ?? null } }));
    return { removed: true };
  }

  return { listDistros, install, start, stop: stopDistro, remove, inspect, versionKey: key };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
/** 写しの期限。100 MB 台の木を 9P とディスクの速さで書くので長めに待つ */
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const PRUNE_TIMEOUT_MS = 30_000;
/** 起こしの待ちの上限。desktop/server-boot.cjs と同じ値 */
const START_TIMEOUT_MS = 10 * 60_000;
/** 止めの待ちの上限 */
const STOP_TIMEOUT_MS = 15_000;
const POLL_MS = 250;
/** wsl.exe 1 回の待ちの上限（一覧・状態の読み取り） */
const RUN_TIMEOUT_MS = 30_000;

/**
 * wsl.exe の実行（main が使う本物の runner）。試験は run・spawnDetached を差し替える。
 *   run(args, { input?, timeoutMs? })  stdout・stderr は Buffer（`wsl -l -v` は UTF-16LE なので Buffer のまま返す）
 *   spawnDetached(args)                サーバーを起こす。stdio なし・窓なしで、待たない
 */
function createWslRunner({ wslExe = 'wsl.exe', spawn = spawnRaw, spawnDetached: spawnDetachedFn = spawnDetachedProcess, timeoutMs = RUN_TIMEOUT_MS, platform = process.platform } = {}) {
  function run(args, { input = null, timeoutMs: limit = timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(wslExe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const out = [], err = [];
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        reject(Object.assign(new Error('wsl.exe timed out'), { code: 'wsl-timeout' }));
      }, limit); // wait: wsl.exe が応答しないまま待ち続けないこと
      child.stdout?.on('data', d => out.push(d));
      child.stderr?.on('data', d => err.push(d));
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('close', code => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }); });
      if (input == null) child.stdin?.end();
      else if (Buffer.isBuffer(input)) child.stdin?.end(input);
      else {
        input.on('error', e => { try { child.stdin?.destroy(e); } catch {} });
        input.pipe(child.stdin);
      }
    });
  }
  function spawnDetached(args, { input = null } = {}) {
    // Windows では detached にしない。detached は DETACHED_PROCESS になって CREATE_NO_WINDOW が効かず、wsl.exe が自分でコンソールの窓を開いて
    // サーバーの出力を映す（core/process.mjs の run() も Windows では detached にしない）。親の main が終わっても、Windows の子は止まらない
    const child = spawnDetachedFn(wslExe, args, { detached: platform !== 'win32', stdio: input == null ? 'ignore' : ['pipe', 'ignore', 'ignore'], windowsHide: true });
    child.on('error', () => {});
    // 画面のトークンのように、コマンドラインに載せられないものは標準入力で渡す（渡したら口は閉じる）
    if (input != null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    return { pid: child.pid };
  }
  return { run, spawnDetached };
}

/** Windows の 127.0.0.1 で空いているポート。preferred が空いていればそれ、無ければ OS に選ばせる。どちらも駄目なら preferred */
function pickLoopbackPort(preferred, { net = require('node:net') } = {}) {
  const tryListen = port => new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(null));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const got = server.address()?.port ?? null;
      server.close(() => resolve(got));
    });
  });
  return tryListen(preferred).then(port => port ?? tryListen(0)).then(port => port ?? preferred);
}

/** probeHostId の待ちの上限。ready はつないですぐ届く */
const PROBE_TIMEOUT_MS = 5000;

/**
 * 動いているサーバーへ画面と同じ WebSocket をつなぎ、最初の ready の hostId を読んで閉じる。読めなければ null。
 * origin は control.json の http://127.0.0.1:<port>、token は起こすときに渡した画面のトークン
 */
function probeServerHostId(origin, token, { WebSocketImpl = globalThis.WebSocket, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (typeof WebSocketImpl !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    let socket = null;
    let done = false;
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* 閉じ済み */ }
      resolve(value);
    };
    // wait: ready が届かないサーバー（起動の途中・別物）を待ち続けない
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      const url = new URL('/ws', origin);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('token', token);
      socket = new WebSocketImpl(url.toString());
    } catch { finish(null); return; }
    socket.addEventListener('message', event => {
      let frame = null;
      try { frame = JSON.parse(String(event.data)); } catch { frame = null; }
      if (frame?.kind !== 'ready') return;
      finish(HOST_ID_RE.test(String(frame.hostId)) ? frame.hostId : null);
    });
    socket.addEventListener('error', () => finish(null));
    socket.addEventListener('close', () => finish(null));
  });
}

module.exports = {
  MIN_NODE, WSL_HOST_DIR, MARKER_FILE, DATA_DIR_REL, DEFAULT_PORT, HOST_ID_RE,
  isWslServerFile, wslServerFiles, versionKeyOf,
  decodeWslText, parseDistroList, parseNameList, parseNodeVersion, nodeVersionOk,
  tarHeader, tarChunks, nodeResolveScript, inspectScript, parseInspect, createWslHosts, createWslRunner, pickLoopbackPort, probeServerHostId,
};
