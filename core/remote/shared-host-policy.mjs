// 宣言した PC（共有ホスト）の同意と、組織ワークスペースごとに使ってよい秘密情報・作業フォルダー（B1-8）。
//
// 決めごと（docs/decisions/2026-12-11-shared-host-consent.md）:
//   ・誰が頼んでも bot のできることは同じ（H1）。だから絞りは「頼んだ人」ではなく「ワークスペース」で掛ける
//   ・宣言した PC は、設定 › 共有 で「メンバーが頼んでも、あなたと同じことができます」に同意したときだけ capabilities.sharedHost を載せる
//   ・同意した PC では、組織ワークスペースの会話のターン（オーナーが始めたものも）は、そのワークスペースに登録した秘密情報・作業フォルダーだけを使う
//   ・宣言していない PC（今の SHARED_HOST_DECLARED は false）と個人の会話は今までどおり（絞らない）
//
// 置き場は <dataDir>/shared-host.json（秘密情報の台帳とは別のファイル。古い版はこのファイルを知らないので消さない）。
// 値は持たない（秘密情報は id だけ）。起動時に同期で読み、変えたら一時ファイル経由で置き換える。
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { normalizeFolder, inFolder } from '../secrets.mjs';

export const POLICY_FILE = 'shared-host.json';
const VERSION = 1;
export const MAX_POLICY_FOLDERS = 50;
export const MAX_POLICY_SECRETS = 200;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const TENANT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class SharedHostPolicyError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const normTenant = (id) => (typeof id === 'string' && TENANT.test(id) ? id.toLowerCase() : null);

/** 1 つのワークスペースの登録をそろえる（読めないものは落とす） */
export function normalizeWorkspacePolicy(value) {
  const folders = [...new Set((Array.isArray(value?.folders) ? value.folders : []).map(f => normalizeFolder(f)).filter(Boolean))].slice(0, MAX_POLICY_FOLDERS);
  const secrets = [...new Set((Array.isArray(value?.secrets) ? value.secrets : []).filter(s => typeof s === 'string' && ID.test(s)))].slice(0, MAX_POLICY_SECRETS);
  return { folders, secrets };
}

function normalizeState(raw) {
  const consent = raw?.consent && typeof raw.consent.at === 'string' ? { at: raw.consent.at } : null;
  const workspaces = {};
  for (const [k, v] of Object.entries(raw?.workspaces && typeof raw.workspaces === 'object' ? raw.workspaces : {})) {
    const t = normTenant(k);
    if (t) workspaces[t] = normalizeWorkspacePolicy(v);
  }
  return { v: VERSION, consent, workspaces };
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };

/**
 * cwd が登録したフォルダーのどれか（そのもの・中）に入るか。リンクで外へ出ないよう、両方とも実体の場所で比べる
 * @param {string} cwd
 * @param {string[]} folders normalizeFolder でそろえたもの
 */
export function folderAllowed(cwd, folders, platform = process.platform) {
  if (typeof cwd !== 'string' || !cwd || !Array.isArray(folders) || !folders.length) return false;
  const dir = normalizeFolder(real(cwd));
  if (!dir) return false;
  return folders.some(f => {
    const nf = normalizeFolder(real(f));
    return Boolean(nf) && inFolder(dir, nf, platform);
  });
}

const MAX_WORKTREE_HOPS = 5;

/**
 * folderAllowed に、「Pleiad が作った worktree」を足したもの。
 * 組織ワークスペースの会話から委譲した子は、リポジトリの隣（<repo>.pleiad/ply-xxxx）の worktree で走るので、登録が <repo> だと外になってしまう。
 * 台帳（core/worktrees.mjs。byPath・owned・cwdOf）に載った ready の worktree で、cwd がその作業場所（cwdOf）の中、かつ作った元（origin）が登録したフォルダーの中
 * （origin 自体が別の worktree なら、その元をさかのぼる。最大 MAX_WORKTREE_HOPS 段）のときだけ通す。台帳に無い隣のフォルダー・形の外れた項目・登録外のリポジトリの worktree は通さない。
 * @param {string} cwd
 * @param {string[]} folders
 * @param {{ byPath: (p: string) => Promise<object|null>, owned: (e: object) => boolean, cwdOf: (e: object) => string } | null} ledger
 */
export async function folderAllowedViaWorktree(cwd, folders, ledger, platform = process.platform) {
  if (folderAllowed(cwd, folders, platform)) return true;
  if (!ledger) return false;
  let current = cwd;
  for (let hop = 0; hop < MAX_WORKTREE_HOPS; hop++) {
    const entry = await ledger.byPath(current).catch(() => null);
    if (!entry || entry.state !== 'ready' || !ledger.owned(entry) || !entry.origin) return false;
    const dir = normalizeFolder(real(current));
    const base = normalizeFolder(real(ledger.cwdOf(entry)));
    if (!dir || !base || !inFolder(dir, base, platform)) return false;
    if (folderAllowed(entry.origin, folders, platform)) return true;
    current = entry.origin;
  }
  return false;
}

/**
 * @param {{ dataDir: string, now?: () => number, onChange?: (state: object) => void, log?: (ev: string, d?: object) => void }} o
 */
export function createSharedHostPolicy({ dataDir, now = Date.now, onChange = () => {}, log = () => {} }) {
  const file = path.join(dataDir, POLICY_FILE);
  let state = normalizeState(null);
  try {
    state = normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    if (e?.code !== 'ENOENT') log('sharedHostPolicy.read_failed', { code: String(e?.code ?? e?.name ?? '') });
  }
  let chain = Promise.resolve();
  const save = (next) => {
    const run = chain.then(async () => {
      await fs.promises.mkdir(dataDir, { recursive: true });
      await writeAtomic(file, JSON.stringify(next, null, 2) + '\n');
      state = next;
      try { onChange(snapshot()); } catch { /* 知らせの失敗は保存に響かせない */ }
    });
    chain = run.catch(() => {});
    return run;
  };
  const snapshot = () => structuredClone(state);
  return {
    /** 同意しているか */
    consented: () => Boolean(state.consent),
    snapshot,
    /** 組織ワークスペースの登録（無ければ空の登録＝何も使えない） */
    workspace(tenantId) {
      const t = normTenant(tenantId);
      return t && state.workspaces[t] ? structuredClone(state.workspaces[t]) : { folders: [], secrets: [] };
    },
    async setConsent(on) {
      const next = { ...snapshot(), consent: on ? { at: new Date(now()).toISOString() } : null };
      await save(next);
      return snapshot();
    },
    async setWorkspace(tenantId, value) {
      const t = normTenant(tenantId);
      if (!t) throw new SharedHostPolicyError('INVALID_WORKSPACE');
      const next = snapshot();
      next.workspaces[t] = normalizeWorkspacePolicy(value);
      await save(next);
      return snapshot();
    },
  };
}
