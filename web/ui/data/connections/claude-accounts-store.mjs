// Claude のアカウントの管理の面の状態（DOM に触らない。旧 web/claude-accounts.mjs の setupClaudeAccounts と同じ動き）。表示は web/ui/agents/ClaudeAccountsPanel.tsx。
// createClaudeAccountsStore({ cmd | request, requests?, openSettings?, onChange?, isDefault?, makeDefault?, onAddEnd?, away?, openUrl? })
//   away: 命令の送り先が、この画面の PC と別のホスト（設定の見出しで選んだ別の PC・クラウド）。そのホストでは何も開かせず、PC 版は openUrl(url) でこの PC のブラウザーに開く。
//   request(name, args): claudeAccounts / saveClaudeAccount / deleteClaudeAccount / claudeLoginStart / claudeLoginCode / claudeLoginCancel を送る。requests は一覧の取得の共有。
//   onChange(): 名前の保存・ログイン済み・削除の後（一覧が変わった）にだけ呼ぶ。isDefault(id) / makeDefault(id): 新しい会話の既定（無ければ［既定にする］を出さない）。
//   openSettings(): open が設定の画面を開く。onAddEnd(): 追加のカードを閉じた（焦点を一覧の［＋ 接続先を追加］へ戻す）。
// 親が呼ぶ API: open({ usageLogin?, focus? }) / close() / load(force?) / list() / loginEvent(ev) / add() / adding・openAgent・agent / repaint() / envApiKey() /
//   onOpen(fn)（open が呼ばれた合図）/ invalidate() / subscribe(fn)・state.version（useSyncExternalStore 用）。
// 画面が呼ぶ操作: toggle(id) / fix(id) / nameEnter(id) / setName(id, v) / escape() / confirm(id) / unconfirm() / remove(id) / submitCode(v) / clearCodeError() /
//   cancelFlow() / retryFlow() / entries() / keyOf(id)（DOM の札）/ attach(view)（view = { inCard(id), focusLost(id), dur() }）/ takeEffects()（描いた後の焦点・強調・スクロールを 1 回だけ受け取る）。
import { t } from '../../../i18n.mjs';
import { createAccountRequestCache, CLAUDE_ACCOUNTS_KEY } from '../../../account-utils.mjs';
import { emitter, desktop, openPopup, closePopup } from './store-kit.mjs';

const AGENT = CLAUDE_ACCOUNTS_KEY;   // この面は Claude のアカウント専用。id の置き場は account-utils.mjs の 1 つ
const MAX_NAME = 60;
const live = f => !['done', 'error'].includes(f.phase);

export function createClaudeAccountsStore({ cmd, request = cmd, requests = createAccountRequestCache({ read: () => request('claudeAccounts') }), openSettings = () => {}, onChange = () => {}, isDefault = () => false, makeDefault = null, onAddEnd = () => {}, away = false, openUrl = () => {} } = {}) {
  const events = emitter();
  const state = {
    openAgent: '', accounts: [], envKey: false,
    openId: '',        // 開いているカード（追加のカードは draftId）
    confirmId: '',     // 削除の確認を出しているカード
    removing: '',      // 畳んで消えていくカード
    message: '', saving: false,
    flow: null,        // 進行中の認可 { id, kind: lg, loginId, phase, url, message, name, accountId, popup }
    names: {}, errors: {}, fresh: {}, draftId: 'new1', cerr: '', version: 0,
  };
  const alias = new Map();   // 追加のカードが実際のアカウントになったとき、そのカードの DOM の札を引き継ぐ（実 id → 札）
  const pending = new Map(); // claudeLoginStart の応答より先に届いたイベント（loginId がまだ分からない）
  let seq = 1, view = null, openHandler = () => {};
  let fx = { focus: null, flash: [], scroll: false };
  const notify = () => { state.version += 1; events.emit(); };
  const focusOn = (target, id = '', select = false) => { fx.focus = { target, id, select }; };
  const coarse = () => typeof matchMedia === 'function' && matchMedia('(hover:none) and (pointer:coarse)').matches;

  async function load(force = false) {
    const info = await requests.get(AGENT, { force });
    if (info) { state.accounts = info.accounts ?? []; state.envKey = Boolean(info.envApiKey); }
    return state.accounts;
  }
  const entries = () => {
    // 認可の途中でサーバーに登録されたアカウントは、追加のカードのまま見せる（別のカードに分かれて見えないように）
    const hide = state.flow && state.flow.id === state.draftId ? state.flow.accountId : null;
    return [...state.accounts.filter(a => a.id !== hide), { id: state.draftId, name: state.flow?.id === state.draftId ? state.flow.name : '', draft: true }];
  };
  const byId = id => entries().find(a => a.id === id);
  const keyOf = id => alias.get(id) ?? id;

  // 表示名の検査（サーバーと同じ決まり: 前後の空白だけ除く・大文字小文字は区別する）
  function check(id, value) {
    const v = String(value ?? '').trim();
    if (!v) return t('accounts.name.required');
    if (v.length > MAX_NAME) return '';
    const a = byId(id);
    // すでに同名が 2 つあるデータは、名前を変えないかぎり咎めない。片方を変えれば解消する
    if (a && !a.draft && a.name.trim() === v) return '';
    return state.accounts.some(x => x.id !== id && x.name.trim() === v) ? t('accounts.name.duplicate') : '';
  }

  /**
   * 名前の書き換えを終える。done=［完了］・Enter（保存。保存できないなら開いたまま誤りを出す）/ esc=名前を戻す /
   * switch=ほかのカードを開く（保存する。空・重複は戻す。サーバーの側の失敗は切り替えを止め、開いたまま誤りを出す）。
   * 流れが走っているカードは、流れの所を開いたまま残す（取り消しは送らない）
   */
  async function closeCard(how) {
    const id = state.openId, a = byId(id);
    if (!a) { state.openId = ''; return true; }
    if (!a.draft) {
      const v = (state.names[id] ?? a.name).trim(), e = check(id, v);
      if (how === 'done' && e) { state.errors[id] = e; focusOn('name', id); notify(); return false; }
      if (how !== 'esc' && !e && v !== a.name) {
        state.saving = true;
        try { await request('saveClaudeAccount', { id, name: v }); await load(true); onChange(); }
        catch (ex) { state.errors[id] = ex.message; focusOn('name', id); state.saving = false; notify(); return false; }
        state.saving = false;
      }
    }
    if (state.flow?.id !== id) { delete state.names[id]; state.cerr = ''; }
    delete state.errors[id]; delete state.fresh[id + ':lg'];
    state.openId = '';
    return true;
  }
  /** 開く。開いているほかのカードは閉じる（名前を保存）。保存に失敗したら切り替えない（false） */
  async function openCard(id, focus) {
    if (state.openId && state.openId !== id && !(await closeCard('switch'))) return false;
    state.confirmId = ''; state.openId = id;
    if (focus) focusOn(...focus);
    else if (coarse()) focusOn('body', id);
    else focusOn('name', id, true);
    return true;
  }
  /** 流れを止める（［やめる］・流れのあるアカウントの削除）。まだ動いている流れ（済み・失敗でない）にだけ取り消しを送る */
  function stopFlow(id) {
    if (state.flow?.id === id) {
      closePopup(state.flow);
      const lid = state.flow.loginId, running = live(state.flow);
      state.flow = null;
      if (lid && running) request('claudeLoginCancel', { loginId: lid }).catch(() => {});
    }
    state.cerr = '';
  }

  // ---------------------------------------------------------------- 認可の流れ
  async function startFlow(id) {
    const a = byId(id); if (!a) return;
    if (state.openId !== id && state.flow?.id !== id && !(await openCard(id, ['slot', id]))) { notify(); return; }
    let name = a.name;
    if (a.draft) {
      name = (state.names[id] ?? '').trim();
      const e = check(id, name);
      if (e) { state.errors[id] = e; focusOn('name', id); notify(); return; }
      delete state.errors[id];
    }
    state.cerr = '';
    await startLogin({ id, accountId: a.draft ? undefined : id, name });
  }
  async function startLogin({ id, accountId, name }) {
    if (state.flow?.loginId && live(state.flow)) await request('claudeLoginCancel', { loginId: state.flow.loginId }).catch(() => {});
    closePopup(state.flow);
    // ブラウザー版: クリックの中で窓を開けておく（デスクトップ版はサーバーが既定のブラウザーで開く。away は URL が届いてから openUrl）
    const popup = openPopup();
    const mine = { id, kind: 'lg', loginId: null, accountId: accountId ?? null, name, phase: 'starting', url: null, message: '', popup };
    state.flow = mine; state.confirmId = ''; focusOn('slot', id); notify();
    try {
      const { loginId } = await request('claudeLoginStart', { kind: 'usage-login', ...(accountId ? { accountId } : { name }), open: !away && desktop() });
      if (state.flow === mine) {
        mine.loginId = loginId;
        // イベントが応答より先に届いていたら、そちらを当てる
        const early = pending.get(loginId); pending.delete(loginId);
        if (early) for (const ev of early) apply(ev);
      }
    } catch (e) {
      try { popup?.close?.(); } catch {}
      if (state.flow === mine) {
        mine.phase = 'error'; mine.message = e.message; mine.popup = null;
        // 開く前に止められた名前の誤り（重複など。サーバーの code: bad-name）は、行の中の流れでなく名前の欄に出す。ほかは流れの所に［やり直す］と出す
        if (!accountId && e.code === 'bad-name') {
          state.flow = null;
          if (state.openId !== id) await openCard(id, ['name', id]);   // やり直しのときは、ほかのカードの書き換えを片付けてから名前の欄を開く
          state.errors[id] = e.message; focusOn('name', id);
        } else focusOn('retry', id);
        notify();
      }
    }
  }
  async function submitCode(code) {
    const f = state.flow; if (!f?.loginId || (f.phase !== 'code' && f.phase !== 'url')) return;
    const value = String(code ?? '').trim();
    if (!value) { state.cerr = t('accounts.flow.codeRequired'); focusOn('code', f.id); notify(); return; }
    f.phase = 'verifying'; f.message = ''; state.cerr = ''; focusOn('slot', f.id); notify();
    try { await request('claudeLoginCode', { loginId: f.loginId, code: value }); }
    catch (e) { if (state.flow === f) { f.phase = 'code'; f.message = e.message; focusOn('code', f.id); notify(); } }
  }
  /** 次の段階の入力欄へフォーカスを移す。ただし、利用者が別の所へ移していたら奪わない */
  const focusIfLost = f => { if (view?.focusLost(f.id)) focusOn('code', f.id); };
  function apply(ev) {
    if (!state.flow || ev.loginId !== state.flow.loginId) return;
    const f = state.flow;
    if (ev.accountId) f.accountId = ev.accountId;
    if (ev.phase === 'url') {
      const first = !f.url;
      f.url = ev.url;
      if (f.phase === 'starting') { f.phase = 'url'; focusIfLost(f); }
      const web = /^https:\/\//.test(ev.url ?? '');
      if (f.popup && web) { try { f.popup.location.href = ev.url; } catch {} f.popup = null; }
      else if (away && first && web && desktop()) openUrl(ev.url);
    } else if (ev.phase === 'code') { f.phase = 'code'; f.message = ev.message ?? ''; focusIfLost(f); }
    else if (ev.phase === 'verifying') f.phase = 'verifying';
    else if (ev.phase === 'done') { f.phase = 'done'; notify(); void finishFlow(f); return; }   // 一覧を取り直す間も入力できない姿で見せる
    else if (ev.phase === 'error') { f.phase = 'error'; f.message = ev.message ?? ''; closePopup(f); focusOn('retry', f.id); }
    else if (ev.phase === 'cancelled') state.flow = null;
    notify();
  }
  /** 済んだ: 一覧を取り直し、行の状態を「✓」にして、追加のカードなら実際のアカウントへ引き継ぐ */
  async function finishFlow(f) {
    try { await load(true); } catch {}
    if (state.flow !== f) return;
    const wasIn = Boolean(view?.inCard(f.id));   // 引き継ぐ前の id で見る
    let id = f.id;
    if (id === state.draftId && f.accountId) id = promoteDraft(f.accountId);
    state.fresh[id + ':' + f.kind] = true; fx.flash.push(id);
    state.flow = null;
    // 書き換え中で開いたままなら［完了］へ。流れだけで開いていたカードは閉じるので、フォーカスがその中にあったときだけ［編集］へ
    if (state.openId === id || wasIn) focusOn('toggle', id);
    notify(); onChange();
  }
  /** 追加のカードが実際のアカウントになった: 同じ DOM を引き継ぎ、新しい追加のカードを用意する */
  function promoteDraft(realId) {
    alias.set(realId, state.draftId);
    if (state.openId === state.draftId) state.openId = realId;
    if (state.names[state.draftId] != null) { state.names[realId] = state.names[state.draftId]; delete state.names[state.draftId]; }
    delete state.errors[state.draftId];
    state.draftId = 'new' + (++seq);
    return realId;
  }

  // ---------------------------------------------------------------- 削除
  async function remove(id) {
    if (state.saving) return;
    state.message = '';
    const order = entries().filter(x => !x.draft).map(x => x.id), next = order.filter(x => x !== id)[Math.min(order.indexOf(id), order.length - 2)];
    try { await request('deleteClaudeAccount', { id }); }
    catch (e) { state.confirmId = ''; state.message = t('accounts.deleteFailed', { error: e.message }); notify(); return; }
    state.confirmId = '';
    if (state.flow?.id === id) stopFlow(id);   // 流れのあるアカウントの削除は、その流れに取り消しを送る
    if (state.openId === id) { delete state.names[id]; delete state.errors[id]; state.openId = ''; }
    state.removing = id; if (next) focusOn('toggle', next); else focusOn('addEnd'); notify();
    // 畳み終わってから一覧から外す（下のカードが跳ばない。待つ長さは面の --dur）
    setTimeout(async () => { try { await load(true); } catch {} state.removing = ''; notify(); onChange(); }, view?.dur() ?? 0);
  }

  const store = {
    kind: AGENT, agent: AGENT, state, entries, check, keyOf, subscribe: events.subscribe,
    isDefault, makeDefault,
    // ---- 親が呼ぶ
    // usageLogin: そのアカウントの claude.ai のログイン（し直し）を始める。focus: そのアカウントのカードの［編集］へフォーカスを置く
    async open({ usageLogin, focus } = {}) {
      openSettings(); state.openAgent = AGENT; openHandler(AGENT);
      state.message = t('accounts.loading'); notify();
      try {
        await load(true);
        state.message = ''; state.confirmId = ''; fx.scroll = true; notify();
        const target = usageLogin && state.accounts.find(a => a.id === usageLogin);
        if (target) await startFlow(target.id);
        else if (usageLogin) { state.message = t('accounts.loginMissing'); notify(); }
        else if (focus && state.accounts.some(a => a.id === focus)) { focusOn('toggle', focus); notify(); }
      } catch (e) { state.message = e.message; notify(); }
    },
    /** 面を閉じる。流れは止めない（開き直すと、流れがまだ生きていれば続きが見える） */
    close() {
      state.openAgent = ''; state.openId = ''; state.confirmId = ''; state.message = '';
      state.names = {}; state.errors = {}; state.fresh = {};
      fx = { focus: null, flash: [], scroll: false };
      notify();
    },
    load, list: () => state.accounts,
    /** サーバーからの claudeLogin イベント */
    loginEvent(ev) {
      if (state.flow && !state.flow.loginId && state.flow.phase === 'starting') {
        const list = pending.get(ev.loginId) ?? []; list.push(ev); pending.set(ev.loginId, list);
        if (pending.size > 20) pending.delete(pending.keys().next().value);
        return;
      }
      apply(ev);
    },
    /** 追加のカードを開く（一覧の［＋ 接続先を追加］→ 公式） */
    add: async () => { if (await openCard(state.draftId)) notify(); },
    get adding() { return state.openId === state.draftId || state.flow?.id === state.draftId; },
    repaint: () => notify(),
    envApiKey: () => state.envKey,
    get openAgent() { return state.openAgent; },
    onOpen(fn) { openHandler = fn; },
    invalidate() { requests.invalidate(AGENT); if (state.openAgent) load().then(notify).catch(() => {}); },
    // ---- 画面が呼ぶ
    /** 面の持ち主が渡す画面の問い合わせ（DOM の探りは画面の側） */
    attach(next) { view = next; return () => { if (view === next) view = null; }; },
    /** 描いた後にやる焦点・強調・スクロールを 1 回だけ渡す。［追加の欄を閉じた］は持ち主へ渡す */
    takeEffects() {
      const out = fx; fx = { focus: null, flash: [], scroll: false };
      if (out.focus?.target === 'addEnd') { out.focus = null; onAddEnd(); }
      return out;
    },
    setName(id, value) { state.names[id] = value; delete state.errors[id]; notify(); },
    clearCodeError() { if (state.cerr) { state.cerr = ''; notify(); } },
    async toggle(id) {
      if (state.saving) return;
      if (state.openId !== id) { if (!(await openCard(id))) { notify(); return; } }
      else if (byId(id)?.draft) { await closeCard('esc'); if (state.flow?.id !== id) focusOn('addEnd'); }
      else if (await closeCard('done')) focusOn('toggle', id);
      else return;
      notify();
    },
    async fix(id) { if (!state.saving) await startFlow(id); },
    /** 名前の欄の Enter。登録済み: 名前を保存して閉じる。新しいカード: 一番の操作（claude.ai にログイン） */
    async nameEnter(id) {
      if (state.saving) return;
      if (byId(id)?.draft) await startFlow(id);
      else if (await closeCard('done')) { focusOn('toggle', id); notify(); }
    },
    /** Esc。1 回に 1 層: 削除の確認 → カード（名前を戻す）。流れは止めない。扱ったら true（画面が設定の画面へ届かせない） */
    escape() {
      const o = state.openId;
      if (!state.confirmId && !o) return false;
      void (async () => {
        if (state.confirmId) { const c = state.confirmId; state.confirmId = ''; focusOn('del', c); }
        else { const dr = byId(o)?.draft, running = state.flow?.id === o; await closeCard('esc'); focusOn(running ? 'slot' : dr ? 'addEnd' : 'toggle', o); }
        notify();
      })();
      return true;
    },
    confirm(id) { if (state.saving) return; state.confirmId = id; focusOn('confirmNo', id); notify(); },
    unconfirm() { const id = state.confirmId; state.confirmId = ''; focusOn('del', id); notify(); },
    remove, submitCode,
    cancelFlow() { const f = state.flow; if (!f || state.saving) return; stopFlow(f.id); focusOn(state.openId === f.id ? 'fix' : 'toggle', f.id); notify(); },
    // origin と同じく、流れが知ったアカウント（登録済みのもの）があればそれで、無ければ名前でやり直す
    async retryFlow() { const f = state.flow; if (!f || state.saving) return; await startLogin({ id: f.id, accountId: f.accountId ?? (byId(f.id)?.draft ? undefined : f.id), name: f.name }); },
  };
  return store;
}
