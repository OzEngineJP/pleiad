/** 外部 MCP の追加・編集で、画面の入力から保存する定義を作る */
// i18n-dynamic: mcp.error.

/** 伏せ字。この値のまま送ると、サーバーは前の値を残す */
export const MASK = '••••';

export type Pair = { key: string; value: string; masked: boolean; missing: boolean };
export type McpAuth = 'oauth' | 'token' | 'headers' | 'none';
export type McpKind = 'url' | 'cmd';
export type McpDraft = {
  existing: boolean;
  name: string;
  kind: McpKind;
  auth: McpAuth;
  commandLine: string;
  url: string;
  env: Pair[];
  headers: Pair[];
  clientId: string;
  clientSecret: string;
  token: string;
  /** 編集前の定義（変えない項目をそのまま渡すため） */
  base: Record<string, any>;
};

/** 「npx -y "a b"」を command と args に分ける。引用符の中の空白は区切らない */
export function splitCommand(line: string) {
  const parts: string[] = [];
  for (const m of String(line ?? '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) parts.push(m[1] ?? m[2] ?? m[3]);
  return { command: parts[0] ?? '', args: parts.slice(1) };
}

export const joinCommand = (command: string, args: string[] = []) =>
  [command, ...args].filter(v => v !== undefined && v !== '').map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');

const toPairs = (record: Record<string, string | null> | undefined): Pair[] =>
  Object.entries(record ?? {}).map(([key, value]) => ({ key, value: '', masked: value === MASK, missing: value === null }));

export function newDraft(auth: McpAuth = 'oauth'): McpDraft {
  return {
    existing: false, name: '', kind: 'url', auth, commandLine: '', url: '', env: [], headers: [],
    clientId: '', clientSecret: '', token: '', base: {},
  };
}

/** 保存済みの定義（readPlyMcp の value）から、編集の入力を作る */
export function draftFrom(name: string, value: Record<string, any>): McpDraft {
  return {
    existing: true,
    name,
    kind: value.transport === 'stdio' ? 'cmd' : 'url',
    auth: ({ bearer: 'token', headers: 'headers', oauth: 'oauth', none: 'none' } as Record<string, McpAuth>)[value.auth] ?? 'none',
    commandLine: value.command ? joinCommand(value.command, value.args) : '',
    url: value.url ?? '',
    env: toPairs(value.env),
    headers: toPairs(value.headers),
    clientId: value.oauth?.clientId ?? '',
    clientSecret: '',
    token: '',
    base: value,
  };
}

const pairValues = (pairs: Pair[]) => Object.fromEntries(
  pairs.filter(p => p.key.trim()).map(p => [p.key.trim(), p.value || (p.masked ? MASK : p.missing ? null : '')]),
);

/** 入力が足りなければ、その理由の鍵を投げる */
export class McpFormError extends Error {}

/** 画面の値から保存する定義を作る（伏せ字の値はそのまま渡し、サーバーが前の値を残す） */
export function buildValue(draft: McpDraft, message: (key: string) => string): Record<string, unknown> {
  const base = draft.base;
  if (draft.kind === 'cmd') {
    const { command, args } = splitCommand(draft.commandLine);
    if (!command) throw new McpFormError(message('mcp.error.command'));
    const out: Record<string, unknown> = { transport: 'stdio', command, args, auth: 'none' };
    const env = pairValues(draft.env);
    if (Object.keys(env).length) out.env = env;
    return out;
  }
  const url = draft.url.trim();
  if (!url) throw new McpFormError(message('mcp.error.url'));
  const out: Record<string, any> = { transport: base.transport === 'sse' || /\/sse\/?$/.test(url) ? 'sse' : 'http', url };
  if (draft.auth === 'oauth') {
    out.auth = 'oauth';
    const oauth: Record<string, unknown> = {};
    const clientId = draft.clientId.trim();
    if (clientId) oauth.clientId = clientId;
    if (draft.clientSecret) oauth.clientSecret = draft.clientSecret;
    else if (base.oauth?.clientSecret && clientId) oauth.clientSecret = MASK;
    for (const k of ['scope', 'callbackPort', 'resource']) if (base.oauth?.[k] !== undefined) oauth[k] = base.oauth[k];
    out.oauth = oauth;
  } else if (draft.auth === 'token') {
    out.auth = 'bearer';
    out.bearerToken = draft.token || (base.bearerToken === MASK ? MASK : '');
    if (!out.bearerToken) throw new McpFormError(message('mcp.error.token'));
  } else if (draft.auth === 'headers') {
    out.auth = 'headers';
    out.headers = pairValues(draft.headers);
    if (!Object.keys(out.headers).length) throw new McpFormError(message('mcp.error.headers'));
  } else out.auth = 'none';
  return out;
}
