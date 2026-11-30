// Claude 以外のエージェントのアカウント（会話ごとに選ぶ。core/agent-accounts.mjs、ADR 0222）の設定。
// 一覧の追加・名前の変更・削除と、ログイン（エージェントの口 backend.accountLogin。ブラウザーで開く URL か、端末で打つコマンドを出す）。
// 資格情報は画面に出さない（サーバーも返さない。ログインしたか・アカウントの見出しだけ）。
// 面と部品は設定の管理の面（web/manage-panel.css の .mp-*）を使う。Claude のアカウントは web/claude-accounts.mjs。
import { el } from './dom.mjs';
import { t, applyDom } from './i18n.mjs';
import { connCard, connConfirm } from './conn-card.mjs';

// Invalidation also retires pending requests, including their error handlers.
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
    /** 覚えている・取りかけている鍵の一覧（条件に当たるものだけ捨てるために使う） */
    keys: () => new Set([...pending.keys(), ...cache.keys()]),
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

// isDefault(backend, id) / makeDefault(backend, id): 新しい会話の既定（設定のカードの［既定にする］1 つ。web/client.mjs が持つ。ADR 0359）。
// onAddEnd: 追加の欄を閉じた（フォーカスを一覧の［＋ 接続先を追加］へ戻す）。見出し・説明・［＋ 追加］は持たない（接続先の一覧の面が持つ）
export function setupAgentAccounts({ cmd, request = cmd, openSettings, requests, labelOf = (id) => id, onChange = () => {}, isDefault = () => false, makeDefault = null, onAddEnd = () => {} }) {
  const accountCmd = (operation, args) => request('invoke', { op: `accounts.${operation}`, args });
  const panel = document.createElement('section');
  // 面の中の要素は面の中で探す。面はカードの枠へ移り、カードの描き直しで文書から外れることがある（そのときも例外で止めない）
  const $ = (id) => panel.querySelector(`#${id}`);
  panel.className = 'mp-panel'; panel.id = 'agentAccountsPanel'; panel.hidden = true;
  panel.innerHTML = `<div id="aaList"></div>
  <section class="mp-card" id="aaFlow" hidden aria-live="polite"><h3 id="aaFlowTitle"></h3><div id="aaFlowBody"></div></section>
  <form id="aaForm" class="mp-card" hidden><h3 id="aaFormTitle"></h3>
  <label class="mp-field"><span data-i18n="agentAccounts.form.name"></span><input id="aaName" required maxlength="60" data-i18n-placeholder="agentAccounts.form.namePlaceholder" autocomplete="off"></label>
  <div class="mp-actions"><button type="button" class="btn" id="aaCancel" data-i18n="agentAccounts.cancel"></button><button type="submit" class="btn btn-primary" id="aaSubmit"></button></div>
  <p class="mp-state" id="aaFormState" role="status"></p></form>
  <p class="mp-state" id="aaState" role="status"></p>`;
  applyDom(panel);
  document.getElementById('agentControls')?.append(panel);

  const lists = requests ?? createAccountRequestCache({ read: async id => (await accountCmd('list', { backend: id })).accounts ?? [] });
  const cache = lists.cache;
  let backend = null, editingId = '', confirming = '', onOpen = () => {};
  let view = null, formVersion = 0, transition = Promise.resolve(), running = null;
  const showing = captured => view === captured && !panel.hidden;
  // Identity is immutable; presentation state belongs to this attempt alone.
  let flow = null;
  const desktop = () => Boolean(window.plyDesktop) && !window.plyRemote;

  async function load(id, force = false) {
    if (!id) return [];
    return (await lists.get(id, { force })) ?? [];
  }
  const button = (text, onclick, className = 'btn') => { const b = el('button', className, text); b.type = 'button'; b.onclick = onclick; return b; };
  const status = (a) => (a.hasCredential ? (a.label ? t('conn.officialAs', { email: a.label }) : t('conn.signedIn')) : t('conn.signedOut'));

  // 1 枚 = 名前（· 新しい会話の既定）・状態の 1 行 |［ログインする］（ログインしていないときだけ）［既定にする］（既定でないときだけ）［編集］［削除］（web/conn-card.mjs）
  function draw() {
    const drawnView = view;
    const accounts = cache.get(backend) ?? [];
    $('aaList').replaceChildren(...accounts.map((a) => {
      const def = isDefault(backend, a.id), asking = confirming === a.id;
      return connCard({
        name: a.name, isDefault: def, status: status(a), warn: !a.hasCredential, dataset: { account: a.id }, confirming: asking,
        actions: asking ? [] : [
          !a.hasCredential && { label: t('conn.login'), quiet: true, onClick: () => startLogin(a, drawnView) },
          !def && makeDefault && { label: t('conn.makeDefault'), onClick: () => makeDefault(backend, a.id) },
          { label: t('conn.edit'), onClick: () => edit(a, drawnView) },
          { label: t('conn.delete'), onClick: () => { if (showing(drawnView)) { confirming = a.id; draw(); } } },
        ],
        extra: [asking && connConfirm({ name: a.name, onNo: () => { confirming = ''; draw(); }, onYes: () => remove(a, drawnView) })],
      });
    }));
  }

  // ---------------------------------------------------------------- ログインの進み具合
  function drawFlow() {
    const box = $('aaFlow');
    if (!flow || flow.attempt.backend !== backend || panel.hidden) { box.hidden = true; $('aaFlowBody').replaceChildren(); return; }
    const shown = flow;
    box.hidden = false;
    $('aaFlowTitle').textContent = t('agentAccounts.flow.title', { name: shown.attempt.name });
    const body = [];
    const actions = (...buttons) => { const row = el('div', 'mp-actions'); row.append(...buttons); return row; };
    const cancel = button(t('agentAccounts.cancel'), () => cancelFlow(shown));
    const close = () => { if (flow === shown) { flow = null; drawFlow(); } };
    switch (flow.phase) {
      case 'starting':
        body.push(el('p', null, t('agentAccounts.flow.starting')), actions(cancel));
        break;
      case 'url': {
        body.push(el('p', null, t('agentAccounts.flow.openBrowser')));
        if (/^https:\/\//.test(flow.url ?? '')) {
          const a = el('a', null, t('agentAccounts.flow.openLink'));
          a.href = flow.url; a.target = '_blank'; a.rel = 'noreferrer';
          const p = el('p', 'mp-note'); p.append(a); body.push(p);
        }
        if (flow.message) body.push(el('p', 'mp-note', flow.message));
        body.push(actions(cancel));
        break;
      }
      case 'message':
        // URL もコマンドも無く、メッセージだけ届いた段（ブラウザーが別に開く・agy が自分で開く）。どのエージェントにも効く
        body.push(el('p', null, flow.message || t('agentAccounts.flow.openBrowser')), actions(cancel));
        break;
      case 'command': {
        body.push(el('p', null, t('agentAccounts.flow.runCommand')));
        const line = el('p', 'mp-note'); line.append(el('code', null, flow.command ?? ''));
        body.push(line);
        const copy = button(t('agentAccounts.flow.copy'), () => navigator.clipboard?.writeText(shown.command ?? '').catch(() => {}));
        if (flow.message) body.push(el('p', 'mp-note', flow.message));
        body.push(actions(cancel, copy));
        break;
      }
      case 'done':
        body.push(el('p', null, t('conn.loggedInNote')),
          actions(button(t('agentAccounts.close'), close)));
        break;
      case 'error':
        body.push(el('p', 'mp-state', flow.message || t('agentAccounts.flow.failed')),
          actions(button(t('agentAccounts.close'), close),
            button(t('agentAccounts.flow.retry'), () => startLogin({ id: shown.attempt.accountId, name: shown.attempt.name }))));
        break;
    }
    $('aaFlowBody').replaceChildren(...body);
  }

  const closePopup = record => { try { record?.popup?.close?.(); } catch {} if (record) record.popup = null; };
  async function cancelAttempt(record) {
    closePopup(record);
    if (record?.started && !record.settled) await accountCmd('cancel', { id: record.attempt.accountId, attempt: record.attempt.loginId });
    if (running === record) running = null;
  }
  function enqueue(action) {
    const next = transition.catch(() => {}).then(action);
    transition = next;
    return next;
  }
  function startLogin(a, capturedView = view) {
    if (!showing(capturedView)) return;
    const previous = flow;
    closePopup(previous);
    let popup = null;
    // ブラウザー版はクリックの中で窓を開けておく（URL が届いてから開くとポップアップとして止められる）
    if (!desktop()) { try { popup = window.open('', '_blank'); if (popup) popup.opener = null; } catch {} }
    const attempt = Object.freeze({ accountId: a.id, name: a.name, backend: capturedView.backend, loginId: crypto.randomUUID() });
    const record = { attempt, phase: 'starting', url: null, command: null, message: '', label: '', popup, started: false, settled: false };
    flow = record;
    $('aaForm').hidden = true; confirming = ''; draw(); drawFlow();
    $('aaFlow').scrollIntoView?.({ block: 'nearest' });
    const fail = e => { if (flow === record) { record.phase = 'error'; record.message = e.message; closePopup(record); drawFlow(); } };
    return enqueue(async () => {
      await cancelAttempt(running);
      if (flow !== record || panel.hidden || backend !== attempt.backend) { closePopup(record); return; }
      record.started = true;
      running = record;
      // Dispatch inside the transition queue, but keep the long login outside it.
      record.result = accountCmd('login', { id: attempt.accountId, open: desktop(), attempt: attempt.loginId });
      void record.result.then(async r => {
        record.settled = true;
        if (running === record) running = null;
        closePopup(record);
        if (flow === record) { record.phase = 'done'; record.label = r?.label ?? ''; drawFlow(); }
        lists.invalidate(attempt.backend); onChange(attempt.backend);
        await load(attempt.backend, true).catch(e => { if (!panel.hidden && backend === attempt.backend) $('aaState').textContent = e.message; });
        if (!panel.hidden && backend === attempt.backend) draw();
      }, e => { record.settled = true; if (running === record) running = null; fail(e); }).catch(fail);
    }).catch(fail);
  }
  function cancelFlow(record = flow) {
    if (flow === record) { flow = null; drawFlow(); }
    closePopup(record);
    return enqueue(() => cancelAttempt(record)).catch(e => { if (!panel.hidden && backend === record?.attempt.backend) $('aaState').textContent = e.message; });
  }
  /** サーバーの auth イベントのうち、アカウントのログインのもの（accountId 付き。web/client.mjs が渡す） */
  function authEvent(ev) {
    if (!flow || flow.settled || ev.backend !== flow.attempt.backend || ev.accountId !== flow.attempt.accountId || ev.loginId !== flow.attempt.loginId) return;
    if (ev.phase === 'url') {
      if (/^https:\/\//.test(ev.url ?? '')) {
        flow.phase = 'url'; flow.url = ev.url; flow.message = ev.message ?? '';
        if (flow.popup) { try { flow.popup.location.href = ev.url; } catch {} }
      } else if (!ev.url) { flow.phase = 'message'; flow.message = ev.message ?? ''; }
      else { flow.phase = 'command'; flow.command = ev.url; flow.message = ev.message ?? ''; closePopup(flow); }
    } else if (ev.phase === 'error') { flow.phase = 'error'; flow.message = ev.message ?? ''; closePopup(flow); }
    drawFlow();
  }

  // ---------------------------------------------------------------- 追加・名前の変更
  function resetForm() {
    formVersion += 1;
    $('aaSubmit').disabled = false;
    editingId = ''; $('aaFormTitle').textContent = t('agentAccounts.form.addTitle', { agent: labelOf(backend) });
    $('aaName').value = ''; $('aaFormState').textContent = ''; $('aaSubmit').textContent = t('agentAccounts.form.addAndLogin');
  }
  function edit(a, capturedView = view) {
    if (!showing(capturedView)) return;
    resetForm(); editingId = a.id; confirming = '';
    $('aaFormTitle').textContent = t('agentAccounts.form.editTitle', { name: a.name }); $('aaName').value = a.name;
    $('aaSubmit').textContent = t('agentAccounts.form.save');
    $('aaForm').hidden = false; draw(); $('aaName').focus();
  }
  async function remove(a, capturedView = view) {
    if (!showing(capturedView)) return;
    const id = capturedView.backend;
    const activeFlow = flow?.attempt.accountId === a.id && flow?.attempt.backend === id ? flow : null;
    $('aaState').textContent = '';
    try {
      await accountCmd('remove', { id: a.id });
      if (activeFlow && flow === activeFlow) { closePopup(activeFlow); flow = null; drawFlow(); }
      lists.invalidate(id); onChange(id);
      if (showing(capturedView)) { confirming = ''; if (editingId === a.id) { $('aaForm').hidden = true; resetForm(); } }
      await load(id, true);
      if (showing(capturedView)) draw();
    } catch (e) { if (showing(capturedView)) $('aaState').textContent = t('agentAccounts.deleteFailed', { error: e.message }); }
  }
  $('aaForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('aaName').value.trim();
    if (!name) { $('aaFormState').textContent = t('agentAccounts.form.nameRequired'); $('aaName').focus(); return; }
    $('aaSubmit').disabled = true;
    const capturedView = view, version = formVersion, editing = editingId, id = backend;
    const sameForm = () => showing(capturedView) && formVersion === version;
    try {
      const created = editing ? await accountCmd('rename', { id: editing, name }) : await accountCmd('create', { backend: id, name });
      const keepForm = sameForm();
      if (keepForm) { $('aaForm').hidden = true; resetForm(); }
      lists.invalidate(id); onChange(id);
      await load(id, true).catch(err => { if (showing(capturedView)) $('aaState').textContent = err.message; });
      if (showing(capturedView)) draw();
      if (!editing && keepForm && showing(capturedView) && formVersion === version + 1) startLogin({ id: created.id, name: created.name }, capturedView);
    } catch (err) { if (sameForm()) $('aaFormState').textContent = err.message; }
    finally { if (sameForm()) $('aaSubmit').disabled = false; }
  };
  const close = () => { panel.hidden = true; view = null; $('aaForm').hidden = true; resetForm(); void cancelFlow(); };
  const openForm = () => { resetForm(); confirming = ''; $('aaForm').hidden = false; draw(); $('aaName').focus(); };
  /**
   * 足す前の注意のモーダル（エージェントの記述の accountAddNotice の鍵。<鍵>.title・.body・.ok）。［理解して追加する］で true、［やめる］・Esc で false。
   * 面の中に置く（試験が見つけやすく、閉じれば消える）。showModal が無い環境でも open で出す
   */
  // i18n-dynamic: agentAccounts.addNotice.
  function confirmNotice(key) {
    return new Promise((resolve) => {
      const dialog = el('dialog', 'rm-dialog aa-notice');
      dialog.setAttribute('aria-labelledby', 'aaNoticeTitle');
      const title = el('h2', null, t(`${key}.title`)); title.id = 'aaNoticeTitle';
      let decided = false;
      const done = (yes) => {
        if (decided) return;
        decided = true;
        const finish = () => { dialog.remove(); resolve(yes); };
        if (!dialog.matches?.(':modal')) { finish(); return; }
        dialog.addEventListener('close', finish, { once: true });
        dialog.close();
      };
      const no = button(t('agentAccounts.cancel'), () => done(false));
      const yes = button(t(`${key}.ok`), () => done(true), 'btn btn-primary');
      yes.dataset.act = 'notice-ok'; no.dataset.act = 'notice-cancel';
      const actions = el('div', 'mp-actions'); actions.append(no, yes);
      dialog.append(title, el('p', 'rm-dialog-hint', t(`${key}.body`)), actions);
      dialog.addEventListener('cancel', (e) => { e.preventDefault?.(); done(false); });
      // Esc は 1 層だけ閉じる（設定の画面まで閉じない。追加の欄の Esc と同じ）
      dialog.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || e.isComposing) return; e.preventDefault(); e.stopPropagation(); done(false); });
      panel.append(dialog);
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
      yes.focus?.();
    });
  }
  /** 追加の欄を開く。notice（記述の accountAddNotice）があるときは、先に注意のモーダルを出し、［理解して追加する］のときだけ名前の欄へ進む */
  const add = async ({ notice = null } = {}) => {
    if (notice && !(await confirmNotice(notice))) { onAddEnd(); return false; }
    openForm();
    return true;
  };
  $('aaCancel').onclick = () => {
    const was = editingId, adding = !was;
    $('aaForm').hidden = true; resetForm();
    if (adding) onAddEnd(); else $('aaList').querySelector(`[data-account="${CSS.escape(was)}"] .mp-card-actions button`)?.focus();
  };
  $('aaForm').onkeydown = (e) => { if (e.key !== 'Escape' || e.isComposing) return; e.preventDefault(); e.stopPropagation(); $('aaCancel').click(); };

  // focus: そのアカウントの行の［ログインし直す］へフォーカスを置く（設定 › 委譲の「ログインし直す」。ADR 0264）
  async function open(id, { focus } = {}) {
    if (flow && flow.attempt.backend !== id) void cancelFlow();
    const capturedView = Object.freeze({ backend: id });
    view = capturedView;
    openSettings(); backend = id; panel.hidden = false; onOpen(id);
    $('aaForm').hidden = true; resetForm(); confirming = ''; draw(); drawFlow();
    $('aaState').textContent = t('agentAccounts.loading');
    try {
      await load(id, true); if (!showing(capturedView)) return; draw(); drawFlow(); $('aaState').textContent = ''; panel.scrollIntoView({ block: 'nearest' });
      if (focus) $('aaList').querySelector(`[data-account="${CSS.escape(focus)}"] .mp-card-actions button`)?.focus();
    }
    catch (e) { if (showing(capturedView)) $('aaState').textContent = e.message; }
  }
  return {
    open, load, authEvent, close,
    /** 追加の欄（名前 →［足してログインする］）を開く（一覧の［＋ 接続先を追加］→ 公式） */
    add,
    /** 追加の欄が開いている・追加のログインが走っている */
    get adding() { return !panel.hidden && ((!$('aaForm').hidden && !editingId) || Boolean(flow && !flow.settled)); },
    /** 既定の印・［既定にする］を描き直す */
    repaint: () => { if (!panel.hidden) draw(); },
    /** 管理の面（web/client.mjs がカードの枠へ移し、描き直しの前に元の置き場へ戻す） */
    panel,
    /** 開いている面のエージェント（閉じていれば ''。設定のカードの再描画で使う） */
    get openAgent() { return panel.hidden ? '' : (backend ?? ''); },
    /** open() が呼ばれた（カードの「接続」の面を開く合図。web/client.mjs が受ける） */
    onOpen(fn) { onOpen = fn; },
    /** 取ってある一覧（同期。まだ取っていなければ空） */
    list: (id) => cache.get(id) ?? [],
    invalidate: (changedBackend) => {
      lists.invalidate(changedBackend);
      const capturedView = view;
      if (showing(capturedView) && backend && (!changedBackend || backend === changedBackend)) load(backend).then(() => { if (showing(capturedView)) draw(); }).catch(() => {});
    },
  };
}
