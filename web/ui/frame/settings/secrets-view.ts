// 設定 › 秘密情報と変数の、画面に依らない部分（行の並べ方・下書きの検査・送る形・渡す場所の候補）。
// 値は持たない。変数の値だけが行に入っている（サーバーが変数の値だけを返す）。
import { ENV_NAME, reservedName } from '../../../dotenv.mjs';
import type { Translate } from '../types';

export type Layer = 'host' | 'account';
export type Scope = 'all' | { folders: string[] };
export type Kind = 'apiKey' | 'secret' | 'var' | 'login';

export interface ApiUse { kind: string; id?: string; agent?: string; name?: string }

export interface Row {
  id: string;
  kind: Kind;
  layer: Layer;
  label: string;
  note: string;
  env: { name: string; scope: Scope } | null;
  by: string;
  provider?: string;
  host?: string | null;
  uses?: ApiUse[];
  username?: string;
  sites?: string[];
  lastUse?: { at: string; site?: string } | null;
  value?: string;
  overrides?: string[];
  overriddenBy?: string[];
}

export interface ApiKeyInfo {
  id: string;
  provider: string;
  label: string;
  checkable?: boolean;
  lastCheck?: { ok: boolean; at: string; code?: string } | null;
  uses: ApiUse[];
}

/** 一覧の行の見せ方。own: この範囲の行 · inherited: 下の層から継承した行 · overridden: 上の層に上書きされている行 */
export type RowState = 'own' | 'inherited' | 'overridden';
export interface ShownRow { row: Row; state: RowState; overridden?: boolean }

export const PROVIDER_CHOICES = ['openrouter', 'openai', 'anthropic', 'custom'] as const;
export const KINDS: readonly Kind[] = ['secret', 'var', 'apiKey', 'login'];
export const FOLD_AT = 4;
export const FOLD_SHOWN = 3;
export const MASK = '••••••••';
const MAX_CANDIDATES = 12;

export const layerOf = (scope: string): Layer => (scope === 'account' ? 'account' : 'host');

export const scopeKey = (scope: Scope | null | undefined): string =>
  !scope || scope === 'all' ? 'all' : scope.folders.join('\n');
export const scopeOfKey = (key: string): Scope =>
  key === 'all' || !key ? 'all' : { folders: key.split('\n').filter(Boolean) };
export const sameScope = (a: Scope | null | undefined, b: Scope | null | undefined) =>
  scopeKey(a).toLowerCase() === scopeKey(b).toLowerCase();

/** 渡す場所の文。ドライブの直下（D:）も空にせず、パスのまま出す */
export function scopeText(scope: Scope | null | undefined, t: Translate): string {
  if (!scope || scope === 'all' || !scope.folders.length) return t('secrets.scope.all');
  return scope.folders.length > 1
    ? t('secrets.scope.more', { folder: scope.folders[0], count: scope.folders.length - 1 })
    : scope.folders[0];
}

/** 渡す場所の候補（今の値・ほかの項目に使っている場所・最近の会話の場所）。大文字小文字を区別せず重ねない */
export function folderCandidates(current: Scope | null | undefined, rows: readonly Row[], recent: readonly string[]): string[] {
  const list: string[] = [];
  const add = (folder: string | undefined) => {
    if (folder && !list.some(item => item.toLowerCase() === folder.toLowerCase())) list.push(folder);
  };
  if (current && current !== 'all') current.folders.forEach(add);
  for (const row of rows) if (row.env && row.env.scope !== 'all') row.env.scope.folders.forEach(add);
  recent.forEach(add);
  return list.slice(0, MAX_CANDIDATES);
}

/** 行の見出し。環境変数の名前があればそれ（ログイン情報は名前）。API キーは名前が無ければ提供元 */
export function rowTitle(row: Row, providerLabel: (provider?: string) => string): string {
  if (row.kind === 'login') return row.label;
  if (row.env?.name) return row.env.name;
  if (row.kind === 'apiKey') return row.label || providerLabel(row.provider);
  return row.label;
}

const byTitle = (a: Row, b: Row, title: (row: Row) => string) =>
  title(a).localeCompare(title(b), undefined, { sensitivity: 'base' });

/**
 * 帯で選んだ範囲の行の並び。
 *  - この PC: この PC の行（API キーを含む）を名前順に。上書きされているアカウントの行は、上書きした行の直下に薄く置く。
 *    上書きされていないアカウントの行は、継承として最後にまとめる。
 *  - アカウント: アカウントの行だけ（API キーはこの PC にだけ置く）。
 */
export function arrangeRows(rows: readonly Row[], scope: Layer, title: (row: Row) => string): ShownRow[] {
  const sorted = [...rows].sort((a, b) => byTitle(a, b, title));
  if (scope === 'account') {
    return sorted.filter(row => row.layer === 'account').map(row => ({ row, state: 'own' as const, overridden: Boolean(row.overriddenBy?.length) }));
  }
  const account = sorted.filter(row => row.layer === 'account');
  const placed = new Set<string>();
  const out: ShownRow[] = [];
  for (const row of sorted.filter(item => item.layer === 'host')) {
    out.push({ row, state: 'own' });
    for (const id of row.overrides ?? []) {
      const under = account.find(item => item.id === id);
      if (under && !placed.has(id)) { placed.add(id); out.push({ row: under, state: 'overridden' }); }
    }
  }
  for (const row of account) if (!placed.has(row.id)) out.push({ row, state: row.overriddenBy?.length ? 'overridden' : 'inherited' });
  return out;
}

export interface Draft {
  kind: Kind;
  name: string;
  provider: string;
  customName: string;
  value: string;
  site: string;
  username: string;
  password: string;
  layer: Layer;
  scope: string;
  note: string;
  toSecret: boolean;
}

export const emptyDraft = (layer: Layer, provider: string): Draft => ({
  kind: 'secret', name: '', provider, customName: '', value: '', site: '', username: '', password: '',
  layer, scope: 'all', note: '', toSecret: false,
});

export function draftOf(row: Row, scope: string): Draft {
  return {
    kind: row.kind, name: row.kind === 'login' ? row.label : row.env?.name ?? '',
    provider: row.provider ?? 'openrouter', customName: row.kind === 'apiKey' ? row.label : '',
    value: row.kind === 'var' ? row.value ?? '' : '', site: row.sites?.[0] ?? '',
    username: row.username ?? '', password: '', layer: row.layer, scope, note: row.note ?? '', toSecret: false,
  };
}

export const siteOf = (site: string) => site.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');

/** 環境変数の名前の検査。空なら null（渡さない）。だめなら理由の文 */
export function nameProblem(name: string, t: Translate): string | null {
  const text = name.trim();
  if (!text) return null;
  if (!ENV_NAME.test(text)) return t('secrets.errors.name', { name: text });
  if (reservedName(text)) return t('secrets.errors.reserved', { name: text });
  return null;
}

/** 送る前の検査。足りないものがあれば、理由の文を返す */
export function draftProblem(draft: Draft, editing: boolean, t: Translate): string | null {
  const name = draft.name.trim();
  if (draft.kind === 'login') {
    if (!editing && !siteOf(draft.site) && !name) return t('secrets.errors.label');
    if (!editing && !draft.password) return t('secrets.errors.password');
    return null;
  }
  const bad = nameProblem(draft.name, t);
  if (bad) return bad;
  if (draft.kind === 'apiKey') {
    if (!editing && !draft.value.trim()) return t('secrets.errors.value');
    if (draft.provider === 'custom' && !draft.customName.trim()) return t('secrets.errors.label');
    return null;
  }
  if (!name) return t('secrets.errors.label');
  if (draft.kind === 'secret' && !editing && !draft.value) return t('secrets.errors.value');
  return null;
}

/** 渡す場所の下書き（文字）を、サーバーへ送る env に */
export const envOf = (draft: Draft): { name: string; scope: Scope } | null =>
  draft.name.trim() ? { name: draft.name.trim(), scope: scopeOfKey(draft.scope) } : null;

/** secrets.save の引数。値は、入れたときだけ送る（空のまま保存すると今の値のまま） */
export function saveArgs(draft: Draft, id: string | undefined, originalLayer: Layer | undefined): Record<string, unknown> {
  const args: Record<string, unknown> = { note: draft.note.trim() };
  if (id) args.id = id; else args.kind = draft.kind;
  if (draft.kind === 'login') {
    const site = siteOf(draft.site);
    args.label = draft.name.trim() || site;
    args.username = draft.username.trim();
    args.sites = site ? [site] : [];
    if (draft.password) args.password = draft.password;
  } else {
    args.label = draft.name.trim();
    args.env = envOf(draft);
    if (draft.kind === 'secret' && draft.value) args.value = draft.value;
    if (draft.kind === 'var') {
      args.value = draft.value;
      if (id && draft.toSecret) args.toSecret = true;
    }
  }
  if (!id || draft.layer !== originalLayer) args.layer = draft.layer;
  return args;
}

/** 使い道の使い先を出すときのエージェント名（互換エンドポイントを立てられるエージェント） */
// backend-allow: 秘密情報の使用先に表示するエージェント名
export const AGENT_NAME: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', 'pleiad-agent': 'Pleiad Agent' };

export function useLabel(use: ApiUse, t: Translate): string {
  if (use.kind === 'endpoint') return t('apiKeys.uses.endpoint', { agent: AGENT_NAME[use.agent ?? ''] ?? use.agent ?? '', name: use.name ?? '' });
  if (use.kind === 'voice') return t('apiKeys.uses.voice');
  if (use.kind === 'computer') return t('apiKeys.uses.computer');
  return t('apiKeys.uses.judge');
}

export function useEffectText(use: ApiUse, t: Translate): string {
  // i18n-dynamic: apiKeys.effect.
  return t(`apiKeys.effect.${['endpoint', 'voice', 'computer'].includes(use.kind) ? use.kind : 'judge'}`);
}

/** 使っている所の設定のページ（settings.nav.<名前>） */
export const useNav = (use: ApiUse) => (use.kind === 'voice' ? 'voice' : use.kind === 'judge' ? 'delegation' : use.kind === 'computer' ? 'computer' : 'agents');
