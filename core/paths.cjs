// データ置き場と実行場所の新旧の名前はここだけが持つ。利用者が何版飛ばして更新しても移せるようにする。
// 名前の解決は読み取りだけ。移動は desktop と直接起動のサーバーの入口に限る。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DATA_DIR_NAME = '.pleiad';
const DEV_DATA_DIR_NAME = '.pleiad-dev';
const RUNTIME_DIR_NAME = 'pleiad-runtime';
const RUNTIME_FALLBACK_DIR = path.join('Pleiad', 'runtime');
const OLD_DATA_DIR_NAME = '.agent-host'; // legacy-name-ok
const OLD_RUNTIME_DIR_NAME = 'agent-host-runtime'; // legacy-name-ok
const OLD_RUNTIME_FALLBACK_DIR = path.join('jp.ply.desktop', 'runtime'); // legacy-name-ok
const OLD_USER_DATA_NAME = 'agent-host'; // legacy-name-ok

/** データ置き場の中の、手元（PC）のページの添付ファイルの置き場の名前（中身は SHA-256 の名前のファイル。ページとの対応は pleiad.db の行） */
const WORKSPACE_ATTACHMENTS_DIR_NAME = 'workspace-attachments';

/** 環境変数の名前。新名が先。空文字は未設定 */
const DATA_ENV_NAMES = Object.freeze(['PLEIAD_DATA', 'AGENT_HOST_DATA']);
const RUNTIME_ENV_NAMES = Object.freeze(['PLEIAD_RUNTIME_DIR', 'AGENT_HOST_RUNTIME_DIR']);

const firstSet = (env, names) => {
  for (const name of names) if (env?.[name]) return env[name];
  return undefined;
};

/** 環境変数が指すデータ置き場（未設定なら undefined。解決はしない） */
function dataDirFromEnv(env = process.env) {
  return firstSet(env, DATA_ENV_NAMES);
}

function locations(home, dev, paths = path) {
  return {
    current: paths.join(home, dev ? DEV_DATA_DIR_NAME : DATA_DIR_NAME),
    old: paths.join(home, OLD_DATA_DIR_NAME + (dev ? '-dev' : '')),
  };
}

// 同じ家の新旧・開発版をすべて守る（更新や旧版への戻しで両方ある場合を含む）。
function defaultDataDirs(home = os.homedir()) {
  return [false, true].flatMap(dev => Object.values(locations(home, dev)));
}

// 完成した新があれば旧は見ない。旧もあるときだけ、空の新を移動先と取り違えないようにする。
function selected({ current, old }) {
  return fs.existsSync(path.join(current, 'data-schema.json')) || !fs.existsSync(old) ? current : old;
}

function dataDir({ env = process.env, home = os.homedir(), absolute = false } = {}) {
  const dir = dataDirFromEnv(env) ?? selected(locations(home, false));
  return absolute ? path.resolve(dir) : dir;
}

function devDataDir({ home = os.homedir() } = {}) {
  return selected(locations(home, true));
}

function usesOldDataDir(dir, home = os.homedir()) {
  return [false, true].some(dev => path.relative(locations(home, dev).old, dir) === '');
}

function pipesBusy(dir, platform) {
  const { holderPipeName } = require('./holder/protocol.mjs');
  const { mainLinkPipeName } = require('./main-link.mjs');
  const pipes = [holderPipeName(dir, { platform }), mainLinkPipeName(dir, { platform })];
  if (platform === 'win32') {
    // 名前付きパイプはファイルとして開かない。生きている名前は OS の一覧にだけある。
    const names = new Set(fs.readdirSync('\\\\.\\pipe\\'));
    return pipes.some(pipe => names.has(path.win32.basename(pipe)));
  }
  // 異常終了後の Unix ソケットは残る。同期起動中なので、存在するときだけ子で接続を確認する。
  return pipes.some(pipe => fs.existsSync(pipe) && require('./process.mjs').runSync(process.execPath, [
    '-e', `require('node:net').connect(process.argv[1]).once('connect', () => process.exit(1))
      .once('error', e => process.exit(['ENOENT', 'ECONNREFUSED'].includes(e.code) ? 0 : 1))`, pipe,
  ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeoutMs: 2000 }).exitCode !== 0);
}

// これより古い形式は、旧い置き場を読む 0.48.0 で先に更新する必要がある。
const MIN_MOVE_SCHEMA = 6;

function moveDataDir(pair, probes) {
  const { current, old } = pair;
  try {
    const { schema } = JSON.parse(fs.readFileSync(path.join(old, 'data-schema.json'), 'utf8'));
    if (!Number.isInteger(schema) || schema < MIN_MOVE_SCHEMA) return old;
    const stray = fs.existsSync(current);
    if (probes.some(probe => probe(old) || (stray && probe(current)))) return old;
    // ほかの起動が先に移していれば、その結果を使う。
    if (selected(pair) === current) return current;
    if (stray) fs.renameSync(current, `${current}.stray-${Date.now()}`);
    fs.renameSync(old, current);
    return current;
  } catch {
    // 使用中・権限不足・調査不能ならコピーせず次回再試行。競合で既に移っていれば新を選ぶ。
    return selected(pair);
  }
}

function settleDataDir({ env = process.env, home = os.homedir(), dev = false, platform = process.platform,
  probes = [dir => pipesBusy(dir, platform), dir => require('./data-lock.mjs').dataDirBusy(dir)] } = {}) {
  const explicit = dataDirFromEnv(env);
  if (explicit) return explicit;
  const pair = locations(home, dev);
  const pending = selected(pair) === pair.old;
  const dir = pending ? moveDataDir(pair, probes) : pair.current;
  // 開発版からはインストール版に触らない。旧のままなら実行場所も保持役のキーも一緒に残す。
  if (dev || dir === pair.old) return dir;
  const development = locations(home, true);
  const devPending = selected(development) === development.old;
  if (devPending && moveDataDir(development, probes) === development.old) return dir;
  if ((pending || devPending) && platform === 'win32' && env.LOCALAPPDATA && !runtimeDirFromEnv(env)) {
    for (const name of [OLD_RUNTIME_DIR_NAME, OLD_RUNTIME_FALLBACK_DIR]) {
      const root = path.join(env.LOCALAPPDATA, name);
      try {
        if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory() && !require('./runtime-use.mjs').isRuntimeInUse({ root })) {
          fs.rmSync(root, { recursive: true, force: true });
        }
      } catch { /* 展開した写しの片付けだけ */ }
    }
  }
  return dir;
}

function relativeUnder(paths, parent, file) {
  const rel = paths.relative(parent, file);
  return rel === '..' || rel.startsWith('..' + paths.sep) || paths.isAbsolute(rel) ? null : rel;
}

// 未作成の末尾だけを外し、存在する親のリンクを解決してから末尾を戻す。
// 壊れたリンクや権限エラーを「未作成」と見なさない。
function resolvedLocation(fs, file) {
  let dir = path.resolve(file);
  const tail = [];
  while (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('unresolved root');
    tail.unshift(path.basename(dir));
    dir = parent;
  }
  return path.join(fs.realpathSync(dir), ...tail);
}

function overlapsData(fs, target, dataDir) {
  if (!dataDir) return false;
  const overlaps = (a, b) => relativeUnder(path, a, b) !== null || relativeUnder(path, b, a) !== null;
  try {
    if (overlaps(target, dataDir)) return true;
    const realTarget = resolvedLocation(fs, target);
    if (overlaps(realTarget, resolvedLocation(fs, dataDir))) return true;
    // 最終到達先が外でも、途中のリンクを移動・削除すると保存先に届かなくなる。
    let file = path.resolve(dataDir);
    for (let hops = 0; hops < 40; hops++) {
      let dir = path.parse(file).root;
      const parts = file.slice(dir.length).split(path.sep);
      let redirected = false;
      for (const [i, part] of parts.entries()) {
        dir = path.join(dir, part);
        const st = fs.lstatSync(dir, { throwIfNoEntry: false });
        if (!st) return false;
        if (!st.isSymbolicLink?.()) continue;
        file = path.resolve(path.dirname(dir), fs.readlinkSync(dir), ...parts.slice(i + 1));
        if (overlaps(target, file) || overlaps(realTarget, file)) return true;
        redirected = true;
        break;
      }
      if (!redirected) return false;
    }
    return true;
  } catch { return true; } // 判定できないときは移動も削除もしない
}

// realpath が ENOENT のときだけ呼ぶ。既定の新旧の同じ組の中だけで読み替える。
function relocatedPath(file, dir, { home = os.homedir(), platform = process.platform } = {}) {
  if (!dir) return null;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  for (const dev of [false, true]) {
    const { old, current } = locations(home, dev, paths);
    if (paths.relative(current, dir) !== '') continue;
    const rel = relativeUnder(paths, old, file);
    if (rel === null) return null;
    return paths.join(current, rel);
  }
  return null;
}

const oldReference = new RegExp(String.raw`(?:^|[\\/])([.]${OLD_DATA_DIR_NAME.slice(1)}(?:-dev)?)(?![\w.-])`, 'gi');
function legacyDataRefs(text) {
  return Array.from(text.matchAll(oldReference), match => match[1]);
}

/** 子へ渡す環境にデータ置き場を書く。旧名・新名の両方（旧名だけを読む古い子にも届く） */
function withDataDir(env, dir) {
  return { ...env, AGENT_HOST_DATA: dir, PLEIAD_DATA: dir };
}

/** 今の process.env に、決めたデータ置き場を両方の名前で書く（main が起動の最初に呼ぶ） */
function publishDataDir(dir, env = process.env) {
  env.AGENT_HOST_DATA = dir;
  env.PLEIAD_DATA = dir;
  return dir;
}

/** home の既定の置き場と同じ場所か（子へ渡す env に書く必要があるかの判断に使う） */
function isDefaultDataDir(dir, { home = os.homedir() } = {}) {
  return path.relative(dir, selected(locations(home, false))) === '';
}

/** データ置き場 dir の中の、手元のページの添付ファイルの置き場（core/workspace-data・控えの作成が使う） */
function workspaceAttachmentsDir(dir) {
  return path.join(dir, WORKSPACE_ATTACHMENTS_DIR_NAME);
}

/** 実行場所の上書き（テスト・ハーネス用）。未設定なら undefined */
function runtimeDirFromEnv(env = process.env) {
  return firstSet(env, RUNTIME_ENV_NAMES);
}

/** 実行場所の候補（先頭が本命）。上書きがあればそれだけ、無ければ %LOCALAPPDATA% の下の 2 つ、LOCALAPPDATA が無ければ空 */
function runtimeCandidates({ env = process.env, localAppData = env.LOCALAPPDATA, home = os.homedir() } = {}) {
  const override = runtimeDirFromEnv(env);
  if (override) return [path.resolve(override)];
  if (localAppData && usesOldDataDir(dataDir({ env, home }), home)) {
    return [path.join(localAppData, OLD_RUNTIME_DIR_NAME), path.join(localAppData, OLD_RUNTIME_FALLBACK_DIR)];
  }
  return localAppData ? [path.join(localAppData, RUNTIME_DIR_NAME), path.join(localAppData, RUNTIME_FALLBACK_DIR)] : [];
}

module.exports = {
  overlapsData,
  MIN_MOVE_SCHEMA, OLD_DATA_DIR_NAME, OLD_RUNTIME_DIR_NAME, OLD_USER_DATA_NAME, defaultDataDirs, usesOldDataDir, settleDataDir, relocatedPath, legacyDataRefs,
  DATA_DIR_NAME, DEV_DATA_DIR_NAME, RUNTIME_DIR_NAME, RUNTIME_FALLBACK_DIR, WORKSPACE_ATTACHMENTS_DIR_NAME, DATA_ENV_NAMES, RUNTIME_ENV_NAMES,
  dataDirFromEnv, dataDir, devDataDir, withDataDir, publishDataDir, isDefaultDataDir, workspaceAttachmentsDir, runtimeDirFromEnv, runtimeCandidates,
};
