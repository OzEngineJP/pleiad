// 振り分け用の使用量の取り置き。委譲のたびに使用量を取りに行って待たないよう、既存の使用量の取得（server の providerQuota。
// 設定の「使用量」・pleiad_usage と同じ quotaStore を通す）を定期的に（既定 5 分ごと、委譲の直後にも）呼び直し、
// 振り分けは snapshot() を同期的に読む。取得中・失敗・前回の値（stale）は「不明」（checkedAt が null）。
//
// snapshot() の形（core/delegation-routing.mjs の checkCandidate が読む）:
//   { [backend]: { available, checkedAt, windows, accounts?, models: { [model]: bool } } }
//   accounts … アカウントを登録したエージェント。[{ account: ''（ログイン中）| アカウント id, label, windows, identity, runnable, loginExpired? }]
//   models   … 候補に挙がっているモデルが今の一覧にあるか（設定画面の「一覧に見当たらない」の注意だけに使う。振り分けは飛ばさない）
//   freeModels … 使用枠を使わないモデル { [model]: true }（一覧の行の free: true。振り分けはその候補に枠を当てない）

import { maskEmail } from './usage.mjs';

import { REFRESH_MS, STALE_MS } from '../web/usage-timing.mjs';
export { REFRESH_MS, STALE_MS };
/** 一覧の確かめ直し（warm）を繰り返さない間隔。確かめたら、その間は同じバックエンドをもう一度確かめない */
export const WARM_MS = 30 * 60_000;

/**
 * 監視の warm の方針（一覧を確かめ直す・登録するのは server.mjs）。バックエンドごとに、WARM_MS のあいだは繰り返さない。
 *   アカウントごとに一覧を持つエージェント（capabilities.accounts が 'token'）… warmModels を回し、成否・ログイン中のアカウントの状態によらず
 *       回したら立てる（ログイン中が未ログインでも、登録したアカウントの一覧だけを引く使い方があり、失敗が続いても 5 分ごとに CLI を起こさない）。
 *   それ以外 … 一覧は引かず、ログインの確認（auth.status。agy はこれで一覧を覚える）だけ。確かめられたら立て、未ログイン・失敗なら次の取り直しでまた確かめる
 * warmModels(b) は、そのエージェントの一覧をログイン中＋使える登録アカウントの分だけ引く（失敗は呑む）。now は試験用
 */
export function createUsageWarm({ warmModels, now = () => Date.now(), intervalMs = WARM_MS }) {
  const last = new Map();
  return async b => {
    if (now() - (last.get(b.id) ?? -Infinity) < intervalMs) return;
    if (b.capabilities?.accounts === 'token') {
      await warmModels(b).catch(() => {});
      last.set(b.id, now());
      return;
    }
    if (!b.auth?.status) return;
    const status = await b.auth.status().catch(() => null);
    if (status?.loggedIn) last.set(b.id, now()); else last.delete(b.id);
  };
}

/**
 * backends()   … 有効なバックエンド（listBackends）
 * installed(id)… CLI が入っているか
 * read(b)      … 使用量（providerQuota）
 * candidates() … 今の設定の候補（'backend:model' の一覧）
 * modelKnown(b, model, account, { passive }) … そのモデルが一覧にあるか（一覧の id と行の resolvedModel の名前）。一覧を引く前なら warm(b) を 1 回呼んでから見直す。
 *               passive が true のとき（アカウントごとに一覧を持つエージェント。capabilities.accounts が 'token'）は、手元の一覧だけで答えること
 *               （一覧の CLI を起こさない・待たない。取り直しを伴う確かめをしない。起こすのは warm だけ）
 * warm(b)      … 一覧を確かめ直す（繰り返さない間隔・エージェントごとの違いは createUsageWarm）。アカウントごとに一覧を持つエージェントでは、
 *               アカウントの数だけ時間がかかりうるので、使用量の公開を待たせず、公開した後に（アカウントを 1 つずつ順に）呼ぶ。
 *               一覧が変わったときだけ、もう 1 回知らせる
 * scopeForAccount(b, account) … 候補に書かれたアカウントの範囲に絞ったバックエンド（使えなければ null）。アカウントごとに一覧を持つエージェントだけに使う
 * claudeIdentities() … { login: { org, email } | null, accounts: [{ id, usageLogin, usageExpired, identity }] }
 */
export function createUsageMonitor({ backends, installed = () => true, read, candidates, modelKnown, warm = async () => {}, claudeIdentities = async () => null,
  scopeForAccount = null, intervalMs = REFRESH_MS, onChange = () => {} }) {
  let state = {};
  let running = null, timer = null, again = false;
  // アカウントごとに一覧を持つエージェントの warm は、公開の後に回す。回す先のバックエンド id（まとめて 1 本で順に処理する）
  let rechecking = null;
  const recheckIds = new Set();

  /** 候補は `backend:model`・`backend@<account>:model`（delegation-routing.mjs の parseCandidate と同じ形） */
  const parseWanted = async () => (await candidates()).map(c => {
    const at = c.indexOf(':');
    const [backend, account] = c.slice(0, at).split('@');
    return { backend, account: account ?? '', model: c.slice(at + 1) };
  }).filter(c => !c.account.startsWith('ep-'));
  /** アカウントごとに一覧を持つエージェントか（能力の印。id は見ない） */
  const perAccountList = b => b.capabilities?.accounts === 'token';
  const anyMissing = k => Object.values(k.accountModels).some(map => Object.values(map).some(v => !v));

  /** そのバックエンドの候補が、候補のアカウントの一覧にあるか（accountModels は '' がログイン中・指定なし。models はアカウントを問わず 1 つでもあれば true） */
  async function knownFor(b, wanted) {
    const byAccount = new Map();
    for (const c of wanted) {
      if (c.backend !== b.id) continue;
      const acct = c.account ?? '';
      if (!byAccount.has(acct)) byAccount.set(acct, new Set());
      byAccount.get(acct).add(c.model);
    }
    // modelKnown が一覧を引くとき、候補のたびに取り直さないよう、1 回の確認では一覧の取りかけを分け合う（最初の呼び出しの 1 本。引数は問わない）。
    // アカウントの範囲に絞ったバックエンドは、そのアカウントの一覧を別に持つ。範囲に絞らないもの（対象がバックエンドのまま）は 1 本を全員で分け合う
    const shareModels = target => {
      if (typeof target?.models !== 'function') return target;
      let list = null;
      return { ...target, models: (...args) => (list ??= target.models(...args)) };
    };
    const shared = shareModels(b);
    const accountModels = {};
    const models = {};
    const freeModels = {};
    const defaultModels = {};
    await Promise.all([...byAccount.entries()].map(async ([acct, set]) => {
      let target = b;
      if (acct && scopeForAccount && perAccountList(b)) {
        try { target = await scopeForAccount(b, acct); } catch { target = null; }
      }
      if (!target) {
        accountModels[acct] = Object.fromEntries([...set].map(m => [m, false]));
        return;
      }
      const backend = target === b ? shared : shareModels(target);
      // アカウントごとに一覧を持つエージェントは、手元の一覧だけで読む（passive）。アカウントの数だけ一覧の CLI が並んで起きない・使用量の公開を待たせない
      const passive = perAccountList(b);
      const entries = await Promise.all([...set].map(async m => [m, !m || await modelKnown(backend, m, acct, { passive }).catch(() => false)]));
      accountModels[acct] = Object.fromEntries(entries);
      for (const [m, ok] of entries) models[m] = Boolean(models[m] || ok);
      // 既定のモデル（''）の行は、使用量の枠を当てるために実際の id（resolvesTo）を覚える。
      // 使用枠を使わないモデル（一覧の行の free: true）。passive では modelKnown と同じ手元の一覧を分け合う
      if (typeof backend.models === 'function' && (!passive || set.has(''))) {
        const catalog = await backend.models(undefined, passive ? { passive: true } : undefined).catch(() => null);
        if (catalog?.['']?.resolvesTo) defaultModels[acct] = catalog[''].resolvesTo;
        if (!passive) for (const [m, info] of Object.entries(catalog ?? {})) if (info?.free === true) freeModels[m] = true;
      }
    }));
    return { models, accountModels, freeModels, defaultModels };
  }

  async function one(b, wanted, deferred) {
    // accountable: アカウントを持てるエージェント（登録が無ければ、選ぶのはログイン中のアカウント）
    const entry = { available: installed(b.id), checkedAt: null, windows: [], models: {}, accountModels: {}, freeModels: {}, defaultModels: {}, accountable: Boolean(b.capabilities?.accounts) };
    if (!entry.available) return entry;
    const applyKnown = k => { entry.models = k.models; entry.accountModels = k.accountModels; entry.freeModels = k.freeModels; entry.defaultModels = k.defaultModels; };
    const first = await knownFor(b, wanted);
    applyKnown(first);
    if (anyMissing(first)) {
      // 一覧に無いモデルは、一覧を確かめ直して（warm）から見直す。アカウントごとに一覧を持つエージェントは、確かめ直しが長引きうる（アカウントの数だけ
      // CLI を順に起こす）ので、使用量の公開の後に回す（deferred に積む）。ほかのエージェントはこれまでどおりここで待つ
      if (perAccountList(b)) deferred.add(b.id);
      else { await warm(b).catch(() => {}); applyKnown(await knownFor(b, wanted)); }
    }
    if (!b.usage) return entry;
    let quota;
    try { quota = await read(b); } catch { return entry; }
    // 取得に失敗した値（checkedAt が null）と、再起動直後の前回の値（stale）は「不明」のまま
    if (!quota?.checkedAt || quota.stale) return entry;
    entry.checkedAt = quota.checkedAt;
    const freshWindows = row => Array.isArray(row.connections)
      ? row.connections.filter(c => c.state === 'ready').flatMap(c => c.windows ?? []) : Array.isArray(row.windows) ? row.windows : [];
    entry.windows = freshWindows(quota);
    if (Array.isArray(quota.accounts)) {
      // Claude は台帳の持ち主の手がかり（使用量の設定フォルダ）とトークンの有無で見る。ほかのエージェントは使用量の行（エージェントが読んだもの）のまま
      const ids = b.capabilities?.accounts === 'token' ? await claudeIdentities().catch(() => null) : null;
      entry.accounts = quota.accounts.map(row => {
        const account = row.accountId ?? '';
        const registered = account && ids ? ids.accounts?.find(a => a.id === account) : null;
        // 見出しは人が付けた名前で、メールアドレスを書いていることがある。振り分けの記録はエージェントにも返るので伏せる（pleiad_usage と同じ）
        return { account, label: maskEmail(row.label), windows: freshWindows(row),
          ...(Object.hasOwn(row, 'checkedAt') ? { checkedAt: row.checkedAt } : {}),
          identity: ids ? (account ? registered?.identity ?? null : ids.login ?? null) : row.identity ?? null,
          // 登録したアカウントは資格情報（Claude は専用フォルダのログイン）が無いと会話を回せない。ログイン中のアカウントは使用量が読めていれば回せる
          // ログインが切れた印の付いたアカウントは、ログインし直すまで選ばない（loginExpired は振り分けの理由を分けるため）
          runnable: account && ids ? Boolean(registered?.usageLogin) && !registered?.usageExpired : row.ready !== false,
          ...(registered?.usageExpired ? { loginExpired: true } : {}) };
      });
    }
    return entry;
  }

  async function refreshAll() {
    const wanted = await parseWanted();
    const list = backends();
    const next = {};
    const deferred = new Set();
    await Promise.all(list.map(async b => { next[b.id] = await one(b, wanted, deferred).catch(() => ({ available: false, checkedAt: null, windows: [], models: {}, accountModels: {}, freeModels: {}, defaultModels: {} })); }));
    state = next;
    onChange();
    // 公開した後で、一覧の確かめ直し（アカウントごとに一覧を持つエージェント）を回す。公開の遅れは、アカウントの数に比例させない
    if (deferred.size) scheduleRecheck(deferred);
  }

  /** 一覧の確かめ直し（warm）→ 見直し。取り直しの 1 回の公開とは別に、変わったときだけ現在の値の models・accountModels を差し替えてもう 1 回知らせる */
  async function recheck(id) {
    const b = backends().find(x => x.id === id);
    if (!b || !installed(b.id)) return;
    await warm(b).catch(() => {});
    const k = await knownFor(b, await parseWanted());
    const current = state[id];
    if (!current) return;
    if (JSON.stringify([current.models, current.accountModels, current.freeModels, current.defaultModels]) === JSON.stringify([k.models, k.accountModels, k.freeModels, k.defaultModels])) return;
    state = { ...state, [id]: { ...current, models: k.models, accountModels: k.accountModels, freeModels: k.freeModels, defaultModels: k.defaultModels } };
    onChange();
  }
  /** 確かめ直しは 1 本で、バックエンドごとに順に回す（同じ取り直しが続けて呼んでも重ならない。一覧の CLI を並べて起こさない） */
  function scheduleRecheck(ids) {
    for (const id of ids) recheckIds.add(id);
    if (rechecking) return;
    rechecking = (async () => {
      try {
        while (recheckIds.size) {
          const [id] = recheckIds;
          recheckIds.delete(id);
          await recheck(id).catch(() => {});
        }
      } finally { rechecking = null; }
    })();
  }

  const monitor = {
    /** 取り直す。走っている最中に呼ばれたら、終わった後にもう 1 回取り直す。戻るのは使用量の公開まで（一覧の確かめ直しは待たない） */
    refresh() {
      if (running) { again = true; return running; }
      running = (async () => {
        try { do { again = false; await refreshAll(); } while (again); }
        finally { running = null; }
      })();
      return running;
    },
    /** 取り直しと、その後の一覧の確かめ直しがすべて終わるまで待つ（試験用） */
    async settle() {
      while (running || rechecking) await Promise.allSettled([running, rechecking].filter(Boolean));
    },
    /** 今の値（同期）。取得中は前回の値 */
    snapshot() { return state; },
    /**
     * まだ一度も取れていない、または有効なバックエンドのどれかの値が STALE_MS を超えて古ければ取り直し
     * （すでに取得中ならそれに相乗り）、最長 ms だけ待つ。それ以外（新しい値が揃っている）はすぐ戻る
     */
    async ensureFresh(ms) {
      const isStale = () => !Object.keys(state).length
        || backends().some(b => { const e = state[b.id]; return e?.available && (e.checkedAt == null || Date.now() - e.checkedAt > STALE_MS); });
      if (!running && !isStale()) return;
      const wait = running ?? monitor.refresh();
      await Promise.race([wait.catch(() => {}), new Promise(r => setTimeout(r, ms).unref?.())]);
    },
    start() {
      if (timer) return;
      monitor.refresh().catch(() => {});
      timer = setInterval(() => { monitor.refresh().catch(() => {}); }, intervalMs);
      timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
  };
  return monitor;
}
