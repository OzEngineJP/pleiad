// アカウントの一覧の要求の相乗りと、会話ごとに選ぶアカウントの読み方（DOM に触らない）。
// Claude のアカウントの一覧を引く鍵（この面は Claude 専用。id の置き場は web/ui/data/connections/claude-accounts-store.mjs と、ここの 1 つ）
export const CLAUDE_ACCOUNTS_KEY = 'claude';   // backend-allow: Claude のアカウント専用の鍵
export function createAccountRequestCache({ read, cache = new Map(), accept = () => true }) {
  const pending = new Map();
  return {
    cache,
    get(key, { force = false, refresh = false } = {}) {
      if (!force && !refresh && cache.has(key)) return Promise.resolve(cache.get(key));
      if (!force && pending.has(key)) return pending.get(key).promise;
      const request = {};
      pending.set(key, request);
      const current = () => pending.get(key) === request;
      request.promise = Promise.resolve().then(() => read(key)).then(value => {
        if (!current()) return pending.get(key)?.promise ?? cache.get(key);
        if (accept(value)) cache.set(key, value);
        return value;
      }, error => {
        if (!current()) return pending.get(key)?.promise ?? cache.get(key);
        throw error;
      }).finally(() => { if (current()) pending.delete(key); });
      return request.promise;
    },
    invalidate(key) {
      if (key === undefined) { pending.clear(); cache.clear(); }
      else { pending.delete(key); cache.delete(key); }
    },
    keys: () => new Set([...pending.keys(), ...cache.keys()]),
  };
}

/** 設定と会話で共有する 1 ホスト分の登録。一覧を読めない口では命令を送らない。 */
export function connectionRequests(request, restricted, getHostId) {
  return {
    claude: createAccountRequestCache({ read: () => restricted() ? {} : request('claudeAccounts', { hostId: getHostId() }) }),
    accounts: createAccountRequestCache({ read: async backend => restricted() ? []
      : (await request('invoke', { op: 'accounts.list', args: { backend }, hostId: getHostId() })).accounts ?? [] }),
    endpoints: createAccountRequestCache({ read: () => restricted() ? {} : request('compatEndpoints', { hostId: getHostId() }) }),
  };
}

export function composerAccount({ backend, session = null, draft = null, prefs = {}, kind, homeBot = null }) {
  if (homeBot || !kind) return '';
  if (draft?.account !== undefined) return draft.account;
  if (session) {
    if (draft?.backend && draft.backend !== (session.nextSettings?.backend ?? session.backend)) return '';
    if (session.nextSettings?.account !== undefined) return session.nextSettings.account;
    if (session.nextSettings?.backend && session.nextSettings.backend !== session.backend) return '';
    return session.claudeAccount ?? '';
  }
  return prefs.backends?.[backend]?.account ?? (kind === 'token' ? prefs.claudeAccount : null) ?? '';
}
