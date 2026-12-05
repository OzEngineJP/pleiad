// 置き場の決め方の唯一の口（#134 S1 PR-1）。
// データ置き場（既定 ~/.agent-host）・実行場所（%LOCALAPPDATA%\agent-host-runtime）・開発版のデータ置き場の名前は、ここだけが知る。
// 置き場の名前を変える版（N+1）は、この 1 つのファイルだけを直す。ほかのファイルは、既定の場所を自分で組み立てない
// （tests/lint-data-paths.mjs が、`.agent-host` の直書きをこのファイルの外で見つけたら落とす）。
//
// 環境変数: 旧名 AGENT_HOST_DATA・AGENT_HOST_RUNTIME_DIR を先に読み、無ければ新名 PLEIAD_DATA・PLEIAD_RUNTIME_DIR を読む。
// 旧名を先にするのは、継承された実物の PLEIAD_DATA が、試験が渡した一時の AGENT_HOST_DATA を上書きしないため。
// main は決めた場所を、子へ両方の名前で渡す（desktop/dev-identity.cjs・desktop/main.cjs）。
// 空文字は未設定として扱う（以前は ?? と || が混ざっていた。空文字を意図して渡す呼び出しは無い）。
//
// 組み込みだけを使う（desktop/runtime.cjs の「Node の組み込みだけ」の約束を守る）。ESM からも CJS からも読める。
const os = require('node:os');
const path = require('node:path');

/** 既定のデータ置き場の、ホーム直下の名前 */
const DATA_DIR_NAME = '.agent-host';
/** 開発版（パッケージ版でない起動）の既定のデータ置き場の、ホーム直下の名前 */
const DEV_DATA_DIR_NAME = '.agent-host-dev';
/** 実行場所の、%LOCALAPPDATA% 直下の名前 */
const RUNTIME_DIR_NAME = 'agent-host-runtime';
/** $INSTDIR と前方一致してしまうときに実行場所を移す先（%LOCALAPPDATA% の下。userData と同じ appId の名前） */
const RUNTIME_FALLBACK_DIR = path.join('jp.ply.desktop', 'runtime');

/** データ置き場の中の、手元（PC）のページの添付ファイルの置き場の名前（中身は SHA-256 の名前のファイル。ページとの対応は pleiad.db の行） */
const WORKSPACE_ATTACHMENTS_DIR_NAME = 'workspace-attachments';

/** 環境変数の名前。旧名が先 */
const DATA_ENV_NAMES = Object.freeze(['AGENT_HOST_DATA', 'PLEIAD_DATA']);
const RUNTIME_ENV_NAMES = Object.freeze(['AGENT_HOST_RUNTIME_DIR', 'PLEIAD_RUNTIME_DIR']);

const firstSet = (env, names) => {
  for (const name of names) if (env?.[name]) return env[name];
  return undefined;
};

/** 環境変数が指すデータ置き場（未設定なら undefined。解決はしない） */
function dataDirFromEnv(env = process.env) {
  return firstSet(env, DATA_ENV_NAMES);
}

/**
 * データ置き場。環境変数があればそれ、無ければ <home>/.agent-host。
 * absolute: true なら path.resolve した絶対パスにする（既定は値そのまま。サーバー本体の store は値そのままを使ってきた）
 */
function dataDir({ env = process.env, home = os.homedir(), absolute = false } = {}) {
  const fromEnv = dataDirFromEnv(env);
  if (fromEnv) return absolute ? path.resolve(fromEnv) : fromEnv;
  return absolute ? path.resolve(home, DATA_DIR_NAME) : path.join(home, DATA_DIR_NAME);
}

/** 開発版の既定のデータ置き場（<home>/.agent-host-dev） */
function devDataDir({ home = os.homedir() } = {}) {
  return path.join(home, DEV_DATA_DIR_NAME);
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
  return path.resolve(dir) === path.resolve(home, DATA_DIR_NAME);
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
function runtimeCandidates({ env = process.env, localAppData = env.LOCALAPPDATA } = {}) {
  const override = runtimeDirFromEnv(env);
  if (override) return [path.resolve(override)];
  return localAppData ? [path.join(localAppData, RUNTIME_DIR_NAME), path.join(localAppData, RUNTIME_FALLBACK_DIR)] : [];
}

module.exports = {
  DATA_DIR_NAME, DEV_DATA_DIR_NAME, RUNTIME_DIR_NAME, RUNTIME_FALLBACK_DIR, WORKSPACE_ATTACHMENTS_DIR_NAME, DATA_ENV_NAMES, RUNTIME_ENV_NAMES,
  dataDirFromEnv, dataDir, devDataDir, withDataDir, publishDataDir, isDefaultDataDir, workspaceAttachmentsDir, runtimeDirFromEnv, runtimeCandidates,
};
