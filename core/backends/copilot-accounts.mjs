// Copilot CLI のログインを Pleiad の会話アカウントごとに分ける（COPILOT_HOME をアカウントごとに持つ）。
// 本人の ~/.copilot は共有・複製せず、追加アカウントは Pleiad が所有する別の置き場でログインする。
//
// 資格情報は置き場の config.json（authTokens・loggedInUsers・lastLoggedInUser）。settings.json の storeTokenPlaintext を
// 先に立てておくと、`copilot login` は OS の鍵束ではなく config.json にトークンを書く（1.0.129 実測。鍵束はアカウントで分けられない）。
// 台帳（agent-accounts.json）には、その 3 つを秘密として預ける。置き場が消えても、次の起動で config.json に書き戻す。
import fs from 'node:fs/promises';
import path from 'node:path';
import { run } from '../process.mjs';
import { systemTool } from '../win-system.mjs';
import { t } from '../i18n.mjs';
import { copilotHome } from './copilot-internal.mjs';

const AGENT = 'Copilot CLI';
const stat = p => fs.lstat(p).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
const inside = (root, candidate) => {
  const rel = path.relative(root, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
};
const overlap = (a, b) => inside(a, b) || inside(b, a);

/** アカウントの環境で、CLI に別のログインを使わせる変数（環境変数のトークンは config.json より先に使われる） */
const TOKEN_ENV = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];

async function accountHome(account, dataDir, { create = false } = {}) {
  const root = path.resolve(dataDir, 'accounts', 'copilot');
  if (!account || !/^acct-[0-9a-f]{12}$/i.test(String(account.id ?? '')) || typeof account.dir !== 'string' || !path.isAbsolute(account.dir)) {
    throw new Error('Invalid Copilot account directory');
  }
  const dir = path.resolve(account.dir);
  if (path.basename(dir) !== account.id || path.dirname(dir) !== root || overlap(dir, copilotHome())) {
    throw new Error('Copilot account directory overlaps another home');
  }
  for (let p = dir; ; p = path.dirname(p)) {
    const s = await stat(p);
    if (s && (!s.isDirectory() || s.isSymbolicLink())) throw new Error('Unsafe Copilot account directory');
    if (p === root) break;
    const relative = path.relative(root, p);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('Copilot account directory is outside the account root');
    }
  }
  if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await stat(dir))) throw new Error(t('accounts.backend.directoryRemoved', { agent: AGENT }));
  return dir;
}

async function protect(dir) {
  await fs.chmod(dir, 0o700);
  if (process.platform !== 'win32') return;
  const who = await run(systemTool('whoami'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
  const sid = who.stdout.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error(t('accounts.backend.permissionsUnknown', { agent: AGENT }));
  const acl = await run(systemTool('icacls'), [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], { windowsHide: true });
  if (acl.startError || acl.exitCode !== 0) throw new Error(t('accounts.backend.permissionsFailed', { agent: AGENT }));
}

/** config.json は先頭に // のコメントがある JSON。コメントの行を外して読む */
export function parseCopilotConfig(text) {
  const body = String(text ?? '').split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
  const value = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
  return value;
}

/** config.json からログインの 3 項目だけを取り出す。トークンが 1 つも無ければ null */
export function credentialOf(config) {
  const tokens = config?.authTokens;
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return null;
  const kept = Object.fromEntries(Object.entries(tokens).filter(([, v]) => typeof v?.token === 'string' && v.token));
  if (!Object.keys(kept).length) return null;
  return { config: { authTokens: kept,
    ...(Array.isArray(config.loggedInUsers) ? { loggedInUsers: config.loggedInUsers } : {}),
    ...(config.lastLoggedInUser && typeof config.lastLoggedInUser === 'object' ? { lastLoggedInUser: config.lastLoggedInUser } : {}) } };
}

/** アカウントの置き場に保存されているログイン。無ければ null、壊れていれば例外 */
export async function readCopilotCredential(account, dataDir) {
  const dir = await accountHome(account, dataDir);
  const file = path.join(dir, 'config.json'), s = await stat(file);
  if (!s) return null;
  if (!s.isFile() || s.isSymbolicLink() || s.nlink > 1) throw new Error('Unsafe Copilot configuration file');
  let config;
  try { config = parseCopilotConfig(await fs.readFile(file, 'utf8')); }
  catch { throw new Error(t('accounts.backend.credentialUnreadable', { agent: AGENT })); }
  return credentialOf(config);
}

/** ログインしたユーザー名（表示用。無ければ null） */
export const loginNameOf = credential => credential?.config?.lastLoggedInUser?.login ?? credential?.config?.loggedInUsers?.[0]?.login ?? null;

/** 置き場ごとに、初期化・復元（無いファイルを作る）を 1 つずつにする。設定の一覧と会話の準備が同時に来ても、後の処理は先の処理が作ったファイルを確かめて使う */
const homeQueues = new Map();
function serialHome(key, job) {
  const next = (homeQueues.get(key) ?? Promise.resolve()).then(job);
  const tail = next.catch(() => {});
  homeQueues.set(key, tail);
  void tail.then(() => { if (homeQueues.get(key) === tail) homeQueues.delete(key); });
  return next;
}
/** 無ければ作る。別の経路が先に作っていた（EEXIST）なら、それを使う */
const writeIfAbsent = (file, text) => fs.writeFile(file, text, { flag: 'wx', mode: 0o600 }).catch(error => { if (error?.code !== 'EEXIST') throw error; });

export async function prepareCopilotAccount(account, dataDir, { login = false, allowUnauthenticated = false } = {}) {
  const dir = await accountHome(account, dataDir, { create: login });
  await serialHome(dir, async () => {
    await protect(dir);
    // トークンを鍵束ではなく config.json に書かせる（置き場ごとに分けるため）
    const settings = path.join(dir, 'settings.json');
    if (!(await stat(settings))) await writeIfAbsent(settings, JSON.stringify({ storeTokenPlaintext: true }));
    const current = await readCopilotCredential(account, dataDir);
    if (!current && account.credential != null) {
      const config = account.credential?.config;
      if (!credentialOf(config)) throw new Error('Invalid stored Copilot credential');
      await writeIfAbsent(path.join(dir, 'config.json'), JSON.stringify(config));
    }
  });
  if (!login && !allowUnauthenticated && !(await readCopilotCredential(account, dataDir))) {
    throw Object.assign(new Error(t('accounts.backend.notLoggedIn', { agent: AGENT })), { reason: 'no-login' });
  }
  const env = { ...process.env, COPILOT_HOME: dir, COPILOT_AUTO_UPDATE: 'false' };
  for (const name of TOKEN_ENV) delete env[name];
  return { dir, env };
}
