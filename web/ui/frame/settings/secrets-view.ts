// 設定 › 秘密情報と変数の、画面に依らない部分（行の並べ方・下書きの検査・送る形・渡す場所の候補）。
// 値は持たない。変数の値だけが行に入っている（サーバーが変数の値だけを返す）。
import { ENV_NAME, reservedName } from '../../../dotenv.mjs';
import type { Translate } from '../types';

/** 秘密を送ったときは、値を含まない範囲の検査結果だけを具体的に出す。 */
export function draftSaveError(error: unknown, draft: Draft, t: Translate) {
  const message = (error as Error)?.message ?? '';
  const privateValues = [draft.value, draft.password].map(value => value.trim()).filter(Boolean);
  const scopeError = (error as { code?: string })?.code === 'INVALID_SCOPE';
  if (!message || (privateValues.length && (!scopeError || privateValues.some(value => message.includes(value))))) {
    return t('stopped.rejected');
  }
  return message;
}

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
export const MASK = '••••••';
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
 *  - この PC: この PC の行（API キーを含む）と、アカウントから継いだ行を名前順に。上書きされてどこでも効かないアカウントの行は
 *    出さない（上書きした行に、アカウントの値と ↺ を添える）。一部のフォルダーだけの上書きなら、ほかの場所ではまだ効くので残す。
 *  - アカウント: アカウントの行だけ（API キーはこの PC にだけ置く）。
 */
export function arrangeRows(rows: readonly Row[], scope: Layer, title: (row: Row) => string): ShownRow[] {
  const sorted = [...rows].sort((a, b) => byTitle(a, b, title));
  if (scope === 'account') {
    return sorted.filter(row => row.layer === 'account').map(row => ({ row, state: 'own' as const, overridden: Boolean(row.overriddenBy?.length) }));
  }
  const replaced = new Set(rows.filter(row => row.layer === 'host').flatMap(row => (row.overrides ?? []).filter(id => {
    const under = rows.find(other => other.id === id);
    return row.env?.scope === 'all' || sameScope(row.env?.scope, under?.env?.scope);
  })));
  return sorted.filter(row => !replaced.has(row.id))
    .map(row => ({ row, state: row.layer === 'host' ? 'own' : row.overriddenBy?.length ? 'overridden' : 'inherited' }));
}

/** 渡す場所の選びで「渡さない」を表す印（フォルダーのパスとぶつからない） */
export const NONE = '\u0000none';

export interface Draft {
  kind: Kind;
  /** 表示名（API キーは持たない。提供元か「その他」の名前が表示名になる）。空なら名前と同じ */
  label: string;
  /** 開いた時点で表示名が環境変数の名前と同じだった項目の、その名前。名前を直すと表示名も一緒に変わり、名前を空にしてもこれが残る */
  followed: string;
  /** 環境変数の名前。渡すときだけ要る */
  name: string;
  provider: string;
  customName: string;
  value: string;
  /** ログイン情報の 1 つ目のサイト。2 つ目からは moreSites に持ち、触らない */
  site: string;
  moreSites: string[];
  /** ログイン情報をサイトの自動入力に使う（切ると sites を空にする） */
  sitesOn: boolean;
  username: string;
  password: string;
  layer: Layer;
  /** 渡す場所。'all'・フォルダーの並び・NONE（渡さない） */
  scope: string;
  note: string;
  toSecret: boolean;
}

/** 追加の下書き。kind は押した節の種類（ダイアログで選び直せる）。API キーはこの PC にだけ置く */
export const emptyDraft = (layer: Layer, provider: string, kind: Kind = 'secret'): Draft => ({
  kind, label: '', followed: '', name: '', provider, customName: '', value: '', site: '', moreSites: [], sitesOn: true,
  username: '', password: '', layer: kind === 'apiKey' ? 'host' : layer, scope: 'all', note: '', toSecret: false,
});

export function draftOf(row: Row): Draft {
  // 表示名が環境変数の名前と同じ項目は、表示名を空（名前と同じ）で開く。名前だけ直したとき、表示名が古い名前のまま残らない
  const follows = row.kind !== 'apiKey' && row.kind !== 'login' && Boolean(row.env) && row.label === row.env?.name;
  return {
    kind: row.kind, label: row.kind === 'apiKey' || follows ? '' : row.label, followed: follows ? row.label : '', name: row.env?.name ?? '',
    provider: row.provider ?? 'openrouter', customName: row.kind === 'apiKey' ? row.label : '',
    value: row.kind === 'var' ? row.value ?? '' : '', site: row.sites?.[0] ?? '', moreSites: row.sites?.slice(1) ?? [],
    sitesOn: (row.sites?.length ?? 0) > 0, username: row.username ?? '', password: '', layer: row.layer,
    scope: row.env ? scopeKey(row.env.scope) : NONE, note: row.note ?? '', toSecret: false,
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

/** 渡す場所の下書き（文字）を、サーバーへ送る env に。名前が空か、渡さないを選んでいれば null */
export const envOf = (draft: Draft): { name: string; scope: Scope } | null =>
  draft.name.trim() && draft.scope !== NONE ? { name: draft.name.trim(), scope: scopeOfKey(draft.scope) } : null;

/** 送る表示名。空なら、ログイン情報はサイト、ほかは入れた名前（渡さなくても名前は表示名になる。名前を空にしたときは今までの名前）。API キーは持たない */
export function labelOf(draft: Draft): string {
  if (draft.kind === 'apiKey') return '';
  const own = draft.label.trim();
  if (own) return own;
  return draft.kind === 'login' ? siteOf(draft.site) : draft.name.trim() || draft.followed;
}

/** ログイン情報の、自動入力に使うサイト（1 つ目を直しても、2 つ目からは残す） */
export const sitesOf = (draft: Draft): string[] =>
  draft.sitesOn ? [siteOf(draft.site), ...draft.moreSites].filter(Boolean) : [];

/** 送る前の検査。足りないものがあれば、理由の文を返す */
export function draftProblem(draft: Draft, editing: boolean, t: Translate): string | null {
  const bad = draft.scope === NONE ? null : nameProblem(draft.name, t);
  if (bad) return bad;
  if (draft.kind === 'login') {
    if (!labelOf(draft)) return t('secrets.errors.label');
    if (!editing && !draft.password) return t('secrets.errors.password');
    return null;
  }
  if (draft.kind === 'apiKey') {
    if (!editing && !draft.value.trim()) return t('secrets.errors.value');
    if (draft.provider === 'custom' && !draft.customName.trim()) return t('secrets.errors.label');
    return null;
  }
  if (!labelOf(draft)) return t('secrets.errors.label');
  if (draft.kind === 'secret' && !editing && !draft.value) return t('secrets.errors.value');
  return null;
}

const sameEnv = (a: ReturnType<typeof envOf>, b: ReturnType<typeof envOf>) =>
  a === b || (Boolean(a) && Boolean(b) && a!.name === b!.name && sameScope(a!.scope, b!.scope));

/**
 * secrets.save の引数。追加はそろえて送り、編集は開いた時点の下書き（base）から変わった項目だけを送る
 * （一覧が読み直されても、ほかから入った変更を古い値で上書きしない）。
 * 値・パスワードは、入れたときだけ送る（空のまま保存すると今の値のまま）。
 */
export function saveArgs(draft: Draft, id: string | undefined, base: Draft | undefined): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (id) args.id = id; else args.kind = draft.kind;
  const was = id ? base : undefined;
  const note = draft.note.trim();
  if (!was ? note : note !== was.note.trim()) args.note = note;
  const label = labelOf(draft);
  if (!was || label !== labelOf(was)) args.label = label;
  const env = envOf(draft);
  if (!was || !sameEnv(env, envOf(was))) args.env = env;
  if (draft.kind === 'login') {
    const username = draft.username.trim();
    if (!was ? username : username !== was.username.trim()) args.username = username;
    const sites = sitesOf(draft);
    if (!was || sites.join('\n') !== sitesOf(was).join('\n')) args.sites = sites;
    if (draft.password) args.password = draft.password;
  } else {
    if (draft.kind === 'secret' && draft.value) args.value = draft.value;
    if (draft.kind === 'var') {
      if (!was || draft.value !== was.value) args.value = draft.value;
      if (id && draft.toSecret) args.toSecret = true;
    }
  }
  if (!was || draft.layer !== was.layer) args.layer = draft.layer;
  return args;
}

/** 変わった項目が無い（id だけ）か */
export const nothingToSave = (args: Record<string, unknown>) => Object.keys(args).every(key => key === 'id');

/** 使い道の使い先を出すときのエージェント名（互換エンドポイントを立てられるエージェント） */
// backend-allow: 秘密情報の使用先に表示するエージェント名
export const AGENT_NAME: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', copilot: 'Copilot CLI', 'pleiad-agent': 'Pleiad Agent' };

export function useLabel(use: ApiUse, t: Translate): string {
  if (use.kind === 'endpoint') return t('apiKeys.uses.endpoint', { agent: AGENT_NAME[use.agent ?? ''] ?? use.agent ?? '', name: use.name ?? '' });
  if (use.kind === 'call') return t('apiKeys.uses.call');
  if (use.kind === 'computer') return t('apiKeys.uses.computer');
  return t('apiKeys.uses.judge');
}

export function useEffectText(use: ApiUse, t: Translate): string {
  // i18n-dynamic: apiKeys.effect.
  return t(`apiKeys.effect.${['endpoint', 'computer', 'call'].includes(use.kind) ? use.kind : 'judge'}`);
}

/** 使っている所の設定のページ。path は道筋（ページ/タブ）、name は吹き出しに出す名前 */
export function usePage(use: ApiUse, t: Translate) {
  if (use.kind === 'endpoint') return { path: 'connections/agents', name: t('settings.nav.connections') };
  if (use.kind === 'call') return { path: 'voice', name: t('settings.nav.voice') };
  if (use.kind === 'computer') return { path: 'access/computer', name: `${t('settings.nav.access')} › ${t('settings.tab.computer')}` };
  return { path: 'delegation', name: t('settings.nav.delegation') };
}
