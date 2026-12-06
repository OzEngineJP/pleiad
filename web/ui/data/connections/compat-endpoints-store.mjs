// 互換の接続先の管理の面の状態（DOM に触らない。旧 web/compat-endpoints.mjs の setupCompatEndpoints と同じ動き）。表示は web/ui/agents/CompatEndpointsPanel.tsx。
// createCompatEndpointsStore({ cmd | request, requests, openSettings?, openPage?, onChange?, onAddEnd? })
//   request(name, args)・requests.get('endpoints', { force }) / requests.invalidate('endpoints')。openSettings(): open が呼ぶ（設定を開く）。
//   openPage(page): 「API キーの管理」へ（画面が使う）。onChange(): 一覧が変わった（既定・確認・削除・保存の後だけ。描き直しでは呼ばない）。
//   onAddEnd(): 追加の欄を閉じた（保存・やめる。一覧の［＋ 接続先を追加］へ焦点を戻す）。
// 親が呼ぶ API（旧と同名）: load(force?) / list(agent?) / defaults() / get(id) / invalidate() / keysChanged() / close() / open(which, { add? }) /
//   startAdd(which, presetId) / repaint() / onOpen(fn)（open・close の合図。close は ''）/ openAgent・adding（getter）/ subscribe(fn)・state.version（useSyncExternalStore 用）。
// 画面が呼ぶ操作: setDefault / recheck / confirm / unconfirm / remove / startForm / updateForm(patch, invalidate?) / updateRole / setKeyMode / chooseKey /
//   check / save / backToList / candidateKeys / pickedKey / takeEffects()（描いた後の「名前の欄へ焦点」を 1 回だけ受け取る）。
import { t } from '../../../i18n.mjs';
import { PRESETS, COMPAT_AGENTS, KIND, presetOf } from '../../../compat-presets.mjs';
import { apiKeyList } from '../../../api-key-ui.mjs';
import { keyFitsEndpoint, keyMatchesEndpoint } from '../../../api-keys-model.mjs';
import { emitter } from './store-kit.mjs';

export function createCompatEndpointsStore({ cmd, request = cmd, requests, openSettings = () => {}, openPage = () => {}, onChange = () => {}, onAddEnd = () => {} } = {}) {
  const events = emitter();
  const state = {
    openAgent: '', endpoints: [], defaults: Object.fromEntries(COMPAT_AGENTS.map(a => [a, ''])),
    /** 設定 › API キーの一覧（キーの欄で選ぶ）。取れなければ null（古い置き場の入力欄にする）。keyRev は取り直すたびに増える */
    keyData: null, keyRev: 0,
    agent: COMPAT_AGENTS[0], view: 'list', confirming: '', checking: '', message: '',
    /** 追加・編集の途中の値。uid は欄を作るたびに増える（画面の部品の作り直しの目印）、checked は確認の結果が届くたびに増える */
    form: null, focusFirst: false, version: 0,
  };
  let uidSeq = 0, openHandler = () => {};
  const notify = () => { state.version += 1; events.emit(); };
  async function load(force = false) {
    const info = await requests.get('endpoints', { force });
    if (info) { state.endpoints = info.endpoints ?? []; state.defaults = info.defaults ?? state.defaults; }
    return state.endpoints;
  }
  const blankForm = presetId => {
    const p = presetOf(state.agent, presetId);
    return { uid: ++uidSeq, checked: 0, id: '', preset: p.id, name: p.id === 'custom' ? '' : p.name, baseUrl: p.urls[0]?.value ?? '',
      authMode: KIND[state.agent] === 'anthropic-messages' ? (['bearer', 'x-api-key'].includes(p.auth) ? p.auth : 'auto') : (p.auth === 'api-key' ? 'api-key' : 'bearer'),
      key: '', keyRef: '', keyMode: 'registered', keyChosen: false, show: false, hasKey: false, phase: 'edit', result: null, models: [], modelInfo: {}, roles: { ...p.roles }, context: p.context ?? '',
      sendThinking: Boolean(p.thinking), saved: false, stale: false, error: '' };
  };
  function startForm(e = null, presetId = null) {
    state.confirming = ''; state.message = ''; state.view = 'form';
    if (!e) state.form = blankForm(presetId ?? PRESETS[state.agent][0].id);
    else state.form = { uid: ++uidSeq, checked: 0, id: e.id, preset: e.preset, name: e.name, baseUrl: e.baseUrl, authMode: e.authMode, key: '', keyRef: e.keyRef ?? '', keyMode: 'registered', keyChosen: false, show: false, hasKey: e.hasKey,
      phase: 'edit', result: null, models: e.models ?? [], modelInfo: e.modelInfo ?? {}, roles: { ...e.roles }, context: e.options?.contextTokens ? String(e.options.contextTokens) : '',
      sendThinking: Boolean(e.options?.sendThinking), saved: false, stale: false, error: '' };
    notify();
  }
  /**
   * キーの欄で選べる登録済みのキー（この接続先のプロバイダー・URL のホスト用のものだけ。別のホスト用のキーは出さない）。
   * null は古い置き場の入力欄（移行を保留中・API キーを読めない・キーの要らないプリセット・合うキーが無い）
   */
  const candidateKeys = P => {
    const form = state.form, keyData = state.keyData;
    if (!keyData || keyData.migration?.state === 'deferred' || P.nokey || !form) return null;
    const endpoint = { preset: form.preset, baseUrl: form.baseUrl };
    const list = keyData.keys.filter(k => keyFitsEndpoint(k, endpoint));
    return list.length ? list : null;
  };
  /**
   * 「登録済みのキー」を選んでいるときの、選んでいるキー（そうでなければ null）。選んでいるキーが候補から外れた（URL を替えた）ときは、
   * ホストが確かに合うキーだけを既定にし、無ければ「別のキーを入れる」にする（まだどのホストにも結び付いていないキーは選べるが、既定にしない）
   */
  function pickedKey() {
    const form = state.form; if (!form) return null;
    const list = candidateKeys(presetOf(state.agent, form.preset));
    if (!list || form.keyMode !== 'registered') return null;
    if (!list.some(k => k.id === form.keyRef)) {
      const endpoint = { preset: form.preset, baseUrl: form.baseUrl };
      // 人が「登録済みのキー」を選び直したときは、まだ結び付いていないキーも選べる（結び付くのは保存のとき）
      const sure = list.filter(k => keyMatchesEndpoint(k, endpoint));
      const pool = sure.length ? sure : form.keyChosen ? list : [];
      if (!pool.length) { form.keyMode = 'own'; form.keyRef = ''; return null; }
      form.keyRef = (pool.find(k => k.uses.length) ?? pool[0]).id;
    }
    return list.find(k => k.id === form.keyRef);
  }
  const input = () => {
    const form = state.form, registered = pickedKey();
    return { agent: state.agent, name: form.name, preset: form.preset, baseUrl: form.baseUrl, authMode: form.authMode,
      // 登録済みのキーを選んだときは keyRef（値は画面を通らない）。別のキーを入れるときは key（保存すると API キーに登録される）
      ...(registered ? { keyRef: registered.id } : { key: form.key }),
      roles: form.roles, options: { contextTokens: form.context, sendThinking: form.sendThinking }, probeModel: form.roles.main || '' };
  };
  /** 接続情報（URL・キー・認証）が変わった。確認済みなら確認前に戻す（画面の描き直しは呼んだ側が notify する） */
  function invalidateCheck() {
    const form = state.form;
    if (!form || (form.phase !== 'ok' && form.phase !== 'fail')) return;
    form.stale = form.phase === 'ok'; form.phase = 'edit'; form.result = null;
  }
  const store = {
    kind: 'compat', state, subscribe: events.subscribe, openPage,
    load,
    /** 読み込み済みの一覧（入力欄の面が読む）。まだなら空 */
    list: a => state.endpoints.filter(e => !a || e.agent === a),
    defaults: () => ({ ...state.defaults }),
    get: id => state.endpoints.find(e => e.id === id) ?? null,
    invalidate() { requests.invalidate('endpoints'); if (state.openAgent && state.view === 'list') load().then(notify).catch(() => {}); },
    /** API キーの登録・差し替え・削除が届いたとき。キーの欄の選べるキーを取り直す（入力の途中の値は変えない） */
    keysChanged() {
      if (!state.openAgent || state.view !== 'form' || !state.form) return;
      apiKeyList(request).then(keys => { state.keyData = keys; state.keyRev += 1; if (state.view === 'form' && state.form) notify(); }).catch(() => {});
    },
    /** 面を閉じる（エージェントのカードの「接続」を畳むとき） */
    close() { state.openAgent = ''; state.view = 'list'; state.form = null; openHandler(''); notify(); },
    /** 接続先の一覧を開いたとき、そのエージェントの互換のカードを出す */
    async open(which, { add = null } = {}) {
      openSettings();
      state.agent = which; state.view = 'list'; state.form = null; state.confirming = ''; state.message = t('compat.loading');
      state.openAgent = which; openHandler(which); notify();
      try {
        [, state.keyData] = await Promise.all([load(true), apiKeyList(request).catch(() => null)]);
        state.keyRev += 1;
        state.message = ''; if (add) startForm(null, add); else notify();
      } catch (e) { state.message = e.message; notify(); }
    },
    /** 一覧の「接続先の種類」で互換の種類（プリセット）を選んだ。② 接続情報から始める（既に開いていれば名前の欄へ焦点） */
    async startAdd(which, presetId) {
      if (!state.openAgent || state.agent !== which) { await store.open(which, { add: presetId }); return; }
      await load().catch(() => {});
      state.focusFirst = true;
      startForm(null, presetId);
    },
    /** 追加の欄が開いている */
    get adding() { return Boolean(state.openAgent && state.view === 'form' && state.form && !state.form.id); },
    /** 描き直す（既定が変わったとき） */
    repaint() { if (state.openAgent) notify(); },
    /** どのエージェントの面が開いているか（設定の行のボタンの aria-expanded に使う） */
    onOpen(fn) { openHandler = fn; },
    get openAgent() { return state.openAgent; },
    takeEffects() { const out = { focusFirst: state.focusFirst }; state.focusFirst = false; return out; },

    // ---------------------------------------------------------------- 一覧
    async setDefault(id) {
      state.message = '';
      try { await request('compatEndpointDefault', { agent: state.agent, id }); await load(true); onChange(); }
      catch (e) { state.message = e.message; }
      notify();
    },
    async recheck(e) {
      state.checking = e.id; state.message = ''; notify();
      try {
        const r = await request('compatEndpointRecheck', { id: e.id });
        state.message = r.ok ? t('compat.list.recheckOk', { name: e.name }) : t('compat.list.recheckFailed', { name: e.name, error: r.error });
        await load(true); onChange();
      } catch (err) { state.message = err.message; }
      state.checking = ''; notify();
    },
    confirm(id) { state.confirming = id; notify(); },
    unconfirm() { state.confirming = ''; notify(); },
    async remove(e) {
      state.message = '';
      try { await request('compatEndpointDelete', { id: e.id }); state.confirming = ''; await load(true); onChange(); }
      catch (err) { state.message = t('compat.list.deleteFailed', { error: err.message }); }
      notify();
    },

    // ---------------------------------------------------------------- 追加・編集
    startForm, blankForm, candidateKeys, pickedKey, invalidateCheck,
    /** 値を入れる。invalidate: 接続情報（URL・キー・認証）の変更なので確認済みを確認前に戻す */
    updateForm(patch, invalidate = false) { if (!state.form) return; Object.assign(state.form, patch); if (invalidate) invalidateCheck(); notify(); },
    updateRole(key, value) { if (!state.form) return; state.form.roles[key] = value; notify(); },
    /** 「登録済みのキー」/「別のキーを入れる」 */
    setKeyMode(mode) {
      const form = state.form; if (!form) return;
      form.keyMode = mode; if (mode === 'registered') form.keyChosen = true;
      invalidateCheck(); notify();
    },
    /** キーの選び（登録済みのキーの一覧から） */
    chooseKey(id) {
      const form = state.form; if (!form) return;
      if (id) form.keyRef = id;
      form.keyMode = 'registered'; form.keyChosen = true;
      invalidateCheck(); notify();
    },
    async check() {
      const form = state.form; if (!form) return;
      form.error = '';
      if (!form.baseUrl.trim()) { form.error = t('compat.form.urlRequired'); notify(); return; }
      // 「別のキーを入れる」を選んだのに空のまま確認しない（保存済みのキーのまま確かめて、入れたつもりになるのを避ける）
      if (form.keyMode === 'own' && candidateKeys(presetOf(state.agent, form.preset)) && !form.key.trim()) { form.error = t('apiKeys.endpoint.keyRequired'); notify(); return; }
      form.phase = 'checking'; form.result = null; form.stale = false; notify();
      const mine = form;
      try {
        const r = await request('compatEndpointCheck', { input: input(), ...(form.id ? { id: form.id } : {}) });
        if (state.form !== mine) return;
        form.phase = r.ok ? 'ok' : 'fail';
        form.result = r; form.checked += 1;
        if (r.ok) { form.receipt = r.receipt; if (r.models?.length) { form.models = r.models; form.modelInfo = r.modelInfo ?? {}; } }
      } catch (e) { if (state.form !== mine) return; form.phase = 'fail'; form.result = { ok: false, error: e.message, lines: [] }; form.checked += 1; }
      notify();
    },
    async save() {
      const form = state.form; if (!form) return;
      form.error = '';
      if (!form.name.trim()) { form.error = t('compat.form.nameRequired'); notify(); return; }
      try {
        await request('compatEndpointSave', { input: input(), receipt: form.receipt, ...(form.id ? { id: form.id } : {}) });
        // 保存したら一覧へ戻る（足したカードが一覧に並ぶ。済んだことは状態の行に 1 行）
        const adding = !form.id, name = form.name;
        form.key = ''; state.view = 'list'; state.form = null;
        await load(true).catch(() => {}); onChange();
        state.message = t('compat.form.saved', { name });
        notify();
        if (adding) onAddEnd();
        return;
      } catch (e) { form.error = e.message; }
      notify();
    },
    backToList() {
      const adding = Boolean(state.form && !state.form.id);
      state.view = 'list'; state.form = null; state.message = ''; notify();
      if (adding) onAddEnd();
    },
  };
  return store;
}
