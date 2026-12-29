// Claude 以外の公式アカウントの管理の面の状態（DOM に触らない。旧 web/agent-accounts.mjs の setupAgentAccounts と同じ動き）。表示は web/ui/agents/AgentAccountsPanel.tsx。
// createAgentAccountsStore({ cmd | request, requests?, labelOf?, onChange?, isDefault?, makeDefault?, openSettings?, away? })
//   away: 命令の送り先が、この画面の PC と別のホスト。そのホストではブラウザーを開かせない。
//   request(name, { op, args }): 'invoke' で accounts.<list|create|rename|remove|login|cancel> を送る。requests は一覧の取得の共有（無ければ自前）。
//   onChange(backend): 一覧が変わった（ログイン済み・追加・名前・削除）。isDefault(backend, id) / makeDefault(backend, id): 新しい会話の既定。
// 親が呼ぶ API: open(id, { focus? }) / close() / load(id, force?) / list(id) / invalidate(backend?) / authEvent(ev) / add() / repaint() /
//   onOpen(fn)（open が呼ばれた合図）/ openAgent・adding（getter）/ subscribe(fn)・state.version（useSyncExternalStore 用）。
// 画面が呼ぶ操作: edit(a) / cancelForm() → { was, adding } / setFormName / submitForm() / confirm(id) / unconfirm() / remove(a) / startLogin(a) /
//   cancelFlow(record?) / closeFlow(record?) / retryFlow() / takeEffects()（描いた後にやる焦点・スクロールを 1 回だけ受け取る）。
import { t } from '../../../i18n.mjs';
import { createAccountRequestCache } from '../../../account-utils.mjs';
import { emitter, desktop, openPopup, closePopup } from './store-kit.mjs';

export function createAgentAccountsStore({ cmd, request = cmd, requests, labelOf = id => id, away = false, onChange = () => {}, isDefault = () => false, makeDefault = null, openSettings = () => {} } = {}) {
  const accountCmd = (operation, args) => request('invoke', { op: `accounts.${operation}`, args });
  const events = emitter();
  const lists = requests ?? createAccountRequestCache({ read: async id => (await accountCmd('list', { backend: id })).accounts ?? [] });
  const state = {
    openAgent: '', backend: '', editingId: '', editName: '', confirming: '', message: '',
    formOpen: false, formName: '', formError: '', formBusy: false, flow: null, version: 0,
    effects: { form: false, account: '', flow: false, panel: false },
  };
  let view = null, formVersion = 0, transition = Promise.resolve(), running = null, openHandler = () => {};
  const notify = () => { state.version += 1; events.emit(); };
  const showing = captured => view === captured && Boolean(state.openAgent);
  const enqueue = action => { const next = transition.catch(() => {}).then(action); transition = next; return next; };

  async function load(id, force = false) {
    if (!id) return [];
    return (await lists.get(id, { force })) ?? [];
  }
  function resetForm() {
    formVersion += 1;
    state.formBusy = false; state.editingId = ''; state.editName = ''; state.formName = ''; state.formError = '';
  }
  async function cancelAttempt(record) {
    closePopup(record);
    if (record?.started && !record.settled) await accountCmd('cancel', { id: record.attempt.accountId, attempt: record.attempt.loginId });
    if (running === record) running = null;
  }
  function startLogin(a, capturedView = view) {
    if (!showing(capturedView)) return;
    closePopup(state.flow);
    // ブラウザー版はクリックの中で窓を開けておく（URL が届いてから開くとポップアップとして止められる）
    const popup = openPopup();
    const attempt = Object.freeze({ accountId: a.id, name: a.name, backend: capturedView.backend, loginId: crypto.randomUUID() });
    const record = { attempt, phase: 'starting', url: null, command: null, message: '', label: '', popup, started: false, settled: false };
    state.flow = record; state.formOpen = false; state.confirming = ''; state.effects.flow = true; notify();
    const fail = e => { if (state.flow === record) { record.phase = 'error'; record.message = e.message; closePopup(record); notify(); } };
    return enqueue(async () => {
      await cancelAttempt(running);
      if (state.flow !== record || !state.openAgent || state.backend !== attempt.backend) { closePopup(record); return; }
      record.started = true; running = record;
      // 発行は直列の中、長いログインそのものは外で待つ
      record.result = accountCmd('login', { id: attempt.accountId, open: !away && desktop(), attempt: attempt.loginId });
      void record.result.then(async r => {
        record.settled = true; if (running === record) running = null; closePopup(record);
        if (state.flow === record) { record.phase = 'done'; record.label = r?.label ?? ''; notify(); }
        lists.invalidate(attempt.backend); onChange(attempt.backend);
        await load(attempt.backend, true).catch(e => { if (state.openAgent && state.backend === attempt.backend) state.message = e.message; });
        if (state.openAgent && state.backend === attempt.backend) notify();
      }, e => { record.settled = true; if (running === record) running = null; fail(e); }).catch(fail);
    }).catch(fail);
  }
  function cancelFlow(record = state.flow) {
    if (state.flow === record) { state.flow = null; notify(); }
    closePopup(record);
    return enqueue(() => cancelAttempt(record)).catch(e => {
      if (state.openAgent && state.backend === record?.attempt.backend) { state.message = e.message; notify(); }
    });
  }
  /** サーバーの auth イベントのうち、アカウントのログインのもの（accountId 付き） */
  function authEvent(ev) {
    const flow = state.flow;
    if (!flow || flow.settled || ev.backend !== flow.attempt.backend || ev.accountId !== flow.attempt.accountId || ev.loginId !== flow.attempt.loginId) return;
    if (ev.phase === 'url') {
      if (/^https:\/\//.test(ev.url ?? '')) {
        flow.phase = 'url'; flow.url = ev.url; flow.message = ev.message ?? '';
        if (flow.popup) { try { flow.popup.location.href = ev.url; } catch {} }
      } else if (!ev.url) { flow.phase = 'message'; flow.message = ev.message ?? ''; }
      else { flow.phase = 'command'; flow.command = ev.url; flow.message = ev.message ?? ''; closePopup(flow); }
    } else if (ev.phase === 'error') { flow.phase = 'error'; flow.message = ev.message ?? ''; closePopup(flow); }
    notify();
  }

  const store = {
    kind: 'agent', state, subscribe: events.subscribe,
    /** focus: そのアカウントの行の最初のボタンへ焦点を置く（設定 › 委譲の「ログインし直す」） */
    async open(id, { focus } = {}) {
      if (state.flow && state.flow.attempt.backend !== id) void store.cancelFlow();
      const captured = Object.freeze({ backend: id });
      view = captured;
      openSettings(); state.backend = id; state.openAgent = id; openHandler(id);
      state.formOpen = false; resetForm(); state.confirming = '';
      state.message = t('agentAccounts.loading'); notify();
      try {
        await load(id, true);
        if (!showing(captured)) return;
        state.message = ''; state.effects.panel = true; if (focus) state.effects.account = focus; notify();
      } catch (e) { if (showing(captured)) { state.message = e.message; notify(); } }
    },
    load, authEvent,
    close() {
      state.openAgent = ''; view = null; state.formOpen = false; resetForm();
      state.effects = { form: false, account: '', flow: false, panel: false };
      void store.cancelFlow(); notify();
    },
    /** 追加の欄（名前 →［足してログインする］）を開く */
    add() { resetForm(); state.confirming = ''; state.formOpen = true; state.effects.form = true; notify(); },
    edit(a) {
      if (!showing(view)) return;
      resetForm(); state.editingId = a.id; state.editName = a.name; state.formName = a.name; state.confirming = '';
      state.formOpen = true; state.effects.form = true; notify();
    },
    /** 追加・編集をやめる。画面が焦点の戻し先を決める（追加なら onAddEnd、編集ならそのカード） */
    cancelForm() {
      const was = state.editingId;
      state.formOpen = false; resetForm(); notify();
      return { was, adding: !was };
    },
    setFormName(value) { state.formName = value; notify(); },
    async submitForm() {
      const name = state.formName.trim();
      if (!name) { state.formError = t('agentAccounts.form.nameRequired'); state.effects.form = true; notify(); return; }
      state.formBusy = true; notify();
      const captured = view, version = formVersion, editing = state.editingId, id = state.backend;
      const sameForm = () => showing(captured) && formVersion === version;
      try {
        const created = editing ? await accountCmd('rename', { id: editing, name }) : await accountCmd('create', { backend: id, name });
        const keepForm = sameForm();
        if (keepForm) { state.formOpen = false; resetForm(); }
        lists.invalidate(id); onChange(id);
        await load(id, true).catch(err => { if (showing(captured)) state.message = err.message; });
        if (showing(captured)) notify();
        if (!editing && keepForm && showing(captured) && formVersion === version + 1) startLogin({ id: created.id, name: created.name }, captured);
      } catch (err) { if (sameForm()) { state.formError = err.message; notify(); } }
      finally { if (sameForm()) { state.formBusy = false; notify(); } }
    },
    confirm(id) { if (!showing(view)) return; state.confirming = id; notify(); },
    unconfirm() { state.confirming = ''; notify(); },
    async remove(a, captured = view) {
      if (!showing(captured)) return;
      const id = captured.backend;
      const activeFlow = state.flow?.attempt.accountId === a.id && state.flow?.attempt.backend === id ? state.flow : null;
      state.message = '';
      try {
        await accountCmd('remove', { id: a.id });
        if (activeFlow && state.flow === activeFlow) { closePopup(activeFlow); state.flow = null; notify(); }
        lists.invalidate(id); onChange(id);
        if (showing(captured)) { state.confirming = ''; if (state.editingId === a.id) { state.formOpen = false; resetForm(); } }
        await load(id, true);
        if (showing(captured)) notify();
      } catch (e) { if (showing(captured)) { state.message = t('agentAccounts.deleteFailed', { error: e.message }); notify(); } }
    },
    startLogin, cancelFlow,
    closeFlow(record = state.flow) { if (state.flow === record) { state.flow = null; notify(); } },
    retryFlow() { const f = state.flow; if (f) startLogin({ id: f.attempt.accountId, name: f.attempt.name }); },
    /** 描いた後にやる焦点・スクロール（1 回だけ受け取る） */
    takeEffects() { const out = state.effects; state.effects = { form: false, account: '', flow: false, panel: false }; return out; },
    /** 追加の欄が開いている・追加のログインが走っている */
    get adding() { return Boolean(state.openAgent && ((state.formOpen && !state.editingId) || (state.flow && !state.flow.settled))); },
    /** 既定の印・［既定にする］を描き直す */
    repaint() { if (state.openAgent) notify(); },
    get openAgent() { return state.openAgent; },
    /** open() が呼ばれた（カードの「接続」の面を開く合図） */
    onOpen(fn) { openHandler = fn; },
    /** 取ってある一覧（同期。まだ取っていなければ空） */
    list: id => lists.cache.get(id) ?? [],
    invalidate(changedBackend) {
      lists.invalidate(changedBackend);
      const captured = view;
      if (showing(captured) && state.backend && (!changedBackend || state.backend === changedBackend)) load(state.backend).then(() => { if (showing(captured)) notify(); }).catch(() => {});
    },
    isDefault, makeDefault, labelOf,
  };
  return store;
}
