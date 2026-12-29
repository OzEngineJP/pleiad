// ==================== 会話の右パネル「この会話のコンテキスト」 ====================
// 会話の頭の札（指示 2 · Skills 14 · MCP … · Pleiad の指示 3）を押すと、ファイルプレビューと同じ右パネルに開く（web/file-preview.mjs の openPanel）。
// 一番上は作業場所の面: 「<場所>」と「全体の設定どおり／このフォルダーで n 件変更／<親> の設定から n 件変更／<親> の設定どおり」、
//   「この場所の設定を開く」（設定 › プラグインを、範囲をこのフォルダーにして開く）。一言は保存したフォルダーの一覧（contextScopes）から決める。
// そのすぐ下が指示の量の面: 毎ターン最初に読み込まれる指示の合計と、ユーザー／この場所と親フォルダー／Pleiad が足す分の積み上げ、
//   自分で書いた分にだけ引く目安の線。エージェント任せの指示は、そのエージェントの規則で Pleiad が探した結果を数えて「推定」と添える。
//   同じ面の中に「気になる所」（違うファイルのほぼ同じ段落と、もう無いパス。contextFindings）を件数付きで畳む（0 件も完了を残す）。
//   面の最後が「見直しを頼む」: 同じ作業場所に未送信の新しい会話を作り、入力欄に依頼文の下書きを入れて開く（送らない。askReview）
// ふだんは sessionContext の記録（core/server.mjs）から作る。種類ごとに、渡したものを出どころ（ユーザー／この場所と親フォルダー／追加した場所）で分ける。
//   - 開始後に指示・Skills が変わった: 次の送信で自動的に読み込み直す。「新しい内容で会話を続ける」（refreshContext）は送信を待たずに今すぐ反映する操作と「差分を見る」
//   - MCP: 接続中（ツール数・呼び出し回数）／要ログイン（ブラウザでログイン・この会話では外す）／失敗（理由）
//   - エージェント任せの MCP は、そのエージェントの設定に登録されているものを読み取りのみで並べる（agentMcp）
//   - antigravity で Pleiad 担当を扱わなかった会話は、その理由
//   - Pleiad の指示（core/pleiad-instructions.mjs。担当によらない）: 項目ごとに入れたか・入れなかった理由と、渡した文
//   - Hooks: この場所で見つかった定義は「登録あり · 読み込み未確認」まで（有効・実行済みにしない）。
//     発火の記録は受け取った事実だけ（Claude の hook_started / hook_response）。受け取れない接続は「観測できません」
import { el } from './dom.mjs';
import { t, fmt } from './i18n.mjs';
import { runMark } from './arc.mjs';
import { estimateTokens } from './token-estimate.mjs';
import { DEFAULT_BUDGET, instructionAmount } from './instruction-amount.mjs';
import { findingCount, reviewDraft, reviewUrged } from './context-review.mjs';
import { freshAgents, savedText, lockedAgentChip } from './context-matrix.mjs';
import { placeName } from './context-scope-marks.mjs';
import { openHookSheet, agentLabel, rowName, eventLabel, order, codexState, scopeLabel } from './hooks-card.mjs';
import { unifySessionBox, unsupportedAgentText } from './hooks-unify-ui.mjs';

const KEY = 'session-context';
const SOURCE = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', devin: 'Devin', antigravity: 'Antigravity', copilot: 'Copilot', grok: 'Grok', common: t('sessionContext.source.common'), ply: 'Pleiad' };
const GROUPS = ['user', 'dir', 'extra'];
const SKILLS_SHOWN = 6;
const HOOKS_SHOWN = 4;   // 右パネルに並べるユーザーの Hooks（残りは畳む）

// 「9/23 09:05」か「09:05」
function stamp(at, withDay = true) {
  if (!at) return '';
  return withDay ? fmt.dateTime(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : fmt.time(at);
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const base = p => String(p ?? '').split(/[\\/]/).pop();
/** ホーム（C:\Users\名前・/home/名前・/Users/名前）の下は ~ で短くする */
const shortPath = p => { const m = /^([A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/.exec(String(p ?? '')); return m ? `~${String(p).slice(m[0].length)}` : String(p ?? ''); };
const dir = p => String(p ?? '').replace(/[\\/][^\\/]*$/, '');
/** 行の出どころ。足した場所（root）で見つかったもの／ユーザーの範囲（home）／この場所と親フォルダー（Git のルートから作業場所まで） */
const groupOf = e => e.root ? 'extra' : (e.scope ?? e.origins?.[0]?.scope) === 'user' ? 'user' : 'dir';
function button(text, className = 'btn', onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  if (onClick) b.onclick = onClick;
  return b;
}
/** 渡さなかった理由（記録に理由の文が無いとき） */
const REASON = {
  excluded: () => t('sessionContext.reason.excluded'),
  shadowed: () => t('sessionContext.reason.shadowed'),
  duplicate: () => t('sessionContext.reason.duplicate'),
  disabled: () => t('sessionContext.reason.disabled'),
  unsupported: () => t('sessionContext.reason.unsupported'),
};
/** Pleiad が担当した種類、または Stage 2 で解決結果が出ている種類か（antigravity で扱わなかった会話は、エージェント任せ） */
const managed = (info, kind) => info?.report?.status !== 'native' && (
  (info.owners ?? info.report?.owners ?? {})[kind] === 'ply'
  || (kind !== 'mcp' && (info?.report?.entries ?? []).some(e => e.kind === kind))
);
/** Pleiad の指示の記録 1 件。前の版の記録（{ id: 'delegation', variant, text }）も読む */
const addedItem = a => ({ ...a, inserted: a.inserted ?? Boolean(a.variant), name: a.name ?? t('sessionContext.added.delegation') });

/** パスを比べる形（区切りを / に、末尾の / を落とし、ドライブのあるパスは大文字小文字を区別しない） */
const pathKeyOf = p => { const s = String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, ''); return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s; };
const samePath = (a, b) => pathKeyOf(a) === pathKeyOf(b);
const inside = (child, parent) => pathKeyOf(child).startsWith(`${pathKeyOf(parent)}/`);

/**
 * 作業場所の面の一言。places は contextScopes の places（保存したフォルダー: { path, changes: { total }, parent: { path } | null }）。
 * この場所を保存していれば、その変えた数と上のフォルダー。保存していなければ、保存した一番近い上のフォルダーに従う
 */
export function placeLine(cwd, places) {
  const list = Array.isArray(places) ? places : [];
  const own = cwd ? list.find(p => samePath(p.path, cwd)) : null;
  const parent = own ? own.parent?.path ?? null
    : (cwd ? list.filter(p => inside(cwd, p.path)).sort((a, b) => pathKeyOf(b.path).length - pathKeyOf(a.path).length)[0]?.path : null) ?? null;
  const count = own?.changes?.total ?? 0;
  if (count) return { changed: true, count, parent, text: parent
    ? t('sessionContext.place.changedFrom', { count, parent: placeName(parent) })
    : t('sessionContext.place.changed', { count }) };
  return { changed: false, count: 0, parent, text: parent ? t('sessionContext.place.sameAs', { parent: placeName(parent) }) : t('sessionContext.place.global') };
}

// i18n-dynamic: sessionContext.state.
// i18n-dynamic: sessionContext.amount.reading
// i18n-dynamic: sessionContext.group.
// i18n-dynamic: sessionContext.added.reason.
// i18n-dynamic: sessionContext.amount.part.
// i18n-dynamic: sessionContext.findings.scope.
export function setupSessionContext({ operations, preview, session, info, refreshInfo, openSettings, labelOf, mountChanges, mountAmount, mountPlace, mountInstructions, isRunning = () => false, budget = () => DEFAULT_BUDGET, askReview = null, openAccount = null, remoteHost = () => null, openRemote = null, host = () => null, signal = undefined }) {
  // ほかの PC の会話なら、その PC の名前（手元の会話は null）。この面の設定の保存・フックの編集・MCP のログイン・アカウントの入り直しは
  // 手元の PC のものを書き換えるので閉じ、その PC の画面で開くよう案内する。設定の窓も手元の PC の設定なので、向こうのフォルダーで開かず
  // 設定 › リモート（その PC の「開く」）へ向ける
  const remote = () => remoteHost?.() || null;
  // 会話の id で聞かない補助の読み取り（指示・作業場所の設定・エージェント側の MCP など）は、開いている会話のホストへ聞く。覚えの鍵にも入れる
  const hostNow = () => host() ?? null;
  const backendsKey = () => `${hostNow()}|backends`;
  const openSettingsHere = target => (remote() && openRemote ? openRemote() : openSettings(target));
  const logins = new Map();     // MCP 名 -> ログインの進み具合（ブラウザで続けてください… / ログインしました）
  const agentCache = new Map(); // cwd -> agentMcp の結果
  const backendCache = new Map(); // backends の能力。会話の担当の選択に使う
  const nativeCache = new Map(); // cwd|エージェント -> nativeInstructions の結果（結果と取得状態）。パネルを開くたびに読み直す
  let addedContextOpen = false;          // 指示の量の面の「Pleiad が足す分」を開いているか
  const findingsCache = new Map(); // 会話|場所|エージェント -> contextFindings の結果（結果と取得状態）。パネルを開くたびに計算し直す
  let issuesOpen = true;        // 「気になる所」を開いているか（最初は開く）
  let reviewing = null, reviewError = ''; // 「見直しを頼む」で会話を作っている途中か（二度押しで 2 つ作らない）・作れなかった理由
  let diff = null, diffOpen = false, busy = false, notice = '';
  let diffPending = null, refreshPending = null;
  let refreshLoadingVisible = false;
  let changesContent = null;
  let amountContent = null;
  let placeContent = null;
  const removedPending = new Map();
  let chip = null;
  // 作業場所の設定（contextSettings。Skills の定義の選択に使う）と、保存したフォルダーの一覧（contextScopes。面の一言に使う）。placeBusy は保存の途中か
  let place = { cwd: null, view: null, scopes: null, loading: false }, placeBusy = false, toastTimer = null, toastOn = false, toastFresh = false, toastPruned = null;
  // Hooks（sessionHooks の戻り）。会話・場所・実行中かが変わったら取り直す
  let hooks = { key: null, data: null };
  // 同じ名前の Skill の定義の選択肢を［変更］で開いている名前
  const choiceOpen = new Set();

  const title = t('sessionContext.title');
  function subtitle(data) {
    const started = data.startedAt ?? data.report?.at;
    // Antigravity・Grok は会話を始めるときだけ設定を読む。その会話では「次のターンから」と言わない（レビュー S8）
    const fresh = freshAgents().includes(session()?.backend);
    const text = started
      ? (fresh ? t('sessionContext.subtitle.startedAtFresh', { time: stamp(started) }) : t('sessionContext.subtitle.startedAt', { time: stamp(started) }))
      : (fresh ? t('sessionContext.subtitle.startedFresh') : t('sessionContext.subtitle.started'));
    return data.refreshedAt ? t('sessionContext.subtitle.refreshed', { text, time: stamp(data.refreshedAt) }) : text;
  }
  const backendLabel = () => labelOf(session()?.backend) || t('sessionContext.agent');
  const cwdOf = data => data?.report?.cwd ?? session()?.cwd ?? null;
  /** 設定のプラグインのその画面を、この会話のフォルダーの範囲で開く（MCP・コネクターは MCP の画面、指示は指示の画面） */
  const openPage = (page, data) => openSettingsHere({ page, folder: cwdOf(data) });
  const here = () => place.view?.places?.find(p => p.current) ?? null;

  // 結果と取得状態を別々に保つ。再取得や失敗でも、前回届いた部分を空にしない。
  function readPart(cache, key, read, args) {
    let part = cache.get(key);
    if (!part) cache.clear(); // 開いている対象の前回結果だけを保つ。
    if (!part || (part.stale && !part.pending)) {
      part = { value: part?.value ?? null, pending: true, error: false };
      cache.set(key, part);
      const current = part;
      read(args).then(value => {
        if (cache.get(key) !== current) return;
        Object.assign(current, { value, pending: false }); refresh();
      }).catch(() => {
        if (cache.get(key) !== current) return;
        Object.assign(current, { error: true, pending: false }); refresh();
      });
    }
    return part;
  }
  function stateLine(text, { pending = false, error = false, retry = null } = {}) {
    const row = el('div', 'scx-state');
    row.setAttribute('role', 'status');
    if (pending || error) {
      const mark = pending ? runMark() : el('span', 'scx-state-mark', '!');
      mark.setAttribute('aria-hidden', 'true'); row.append(mark);
    }
    row.append(el('span', null, text));
    if (retry) row.append(button(t('sessionContext.state.retry'), 'btn btn-quiet', retry));
    return row;
  }
  function retryPart(part) { part.stale = true; refresh(); }

  // ---------------------------------------------------------------- 描画
  let shownFor = null;
  function disposeChanges() {
    changesContent?.view.dispose();
    changesContent = null;
  }
  function disposeAmount() {
    amountContent?.view.dispose();
    amountContent = null;
  }
  function disposePlace() {
    placeContent?.view.dispose();
    placeContent = null;
  }
  let instructionContent = null, hookContent = null;
  function disposeInstructions() {
    instructionContent?.view.dispose();
    instructionContent = null;
    hookContent?.view.dispose();
    hookContent = null;
  }
  function render() {
    // 別の会話へ移った。前の会話の差分・ログインの途中経過は持ち越さない
    if (session()?.id !== shownFor) {
      disposeChanges();
      disposeInstructions();
      shownFor = session()?.id ?? null;
      diff = null; diffOpen = false; notice = ''; reviewing = null; reviewError = ''; busy = false; refreshLoadingVisible = false;
      diffPending = null; refreshPending = null;
      logins.clear(); removedPending.clear(); choiceOpen.clear();
    }
    const data = info();
    if (!data?.report || !data.changed?.differs) disposeChanges();
    if (!data?.report) { disposeAmount(); disposePlace(); disposeInstructions(); }
    const box = el('div', 'scx');
    if (data?.pending || data?.error) box.append(stateLine(t(data.pending
      ? (data.report ? 'sessionContext.state.refreshing' : 'sessionContext.state.loading') : 'sessionContext.state.error'),
      { pending: data.pending, error: data.error, retry: data.error ? () => refreshInfo(true) : null }));
    if (!data?.report) {
      if (!data?.pending && !data?.error) box.append(data == null
        ? stateLine(t('sessionContext.state.loading'), { pending: true })
        : el('p', 'cx-sub', t('sessionContext.notStarted')));
      return box;
    }
    const report = data.report;
    loadPlace(cwdOf(data));
    readPart(backendCache, backendsKey(), operations.backends, { hostId: hostNow() });
    if (remote()) box.append(remoteNotice(remote()));
    box.append(placeFace(data));
    box.append(amountFace(data));
    if (data.changed?.differs) box.append(changedNotice(data));
    if (report.guardedBackend) {
      box.append(noticeBox(t('sessionContext.guarded.title'), report.reason ?? t('sessionContext.guarded.reason', { backend: report.guardedBackend })));
    }
    if (report.status === 'failed') box.append(noticeBox(t('sessionContext.failed.title'), t('sessionContext.failed.hint')));
    const sections = [instructions(data)];
    if (data.added?.length) sections.push(addedInstructions(data));
    sections.push(skills(data), mcp(data));
    const props = { sections, translate: t };
    if (instructionContent) instructionContent.view.update(props);
    else {
      const host = el('div');
      host.className = 'scx-contents';
      instructionContent = { host, view: mountInstructions(host, props) };
    }
    box.append(instructionContent.host);
    box.append(...hookBoxes(data));
    const toast = el('div', 'cx-toast scx-toast' + (toastOn ? ' on' : ''), savedText(toastFresh, toastPruned)); toast.setAttribute('role', 'status');
    box.append(toast);
    return box;
  }
  /** 見出しと補足の 2 行の知らせ（scx-notice） */
  function noticeBox(title, hint, className = '') {
    const n = el('div', className ? `scx-notice ${className}` : 'scx-notice');
    n.append(el('p', 'cx-strong', title), el('p', 'cx-sub', hint));
    return n;
  }
  /** ほかの PC の会話の案内。設定を変えるのはその PC の画面で（設定 › リモートのその PC の「開く」） */
  function remoteNotice(name) {
    const n = noticeBox(t('sessionContext.remote.title', { host: name }), t('sessionContext.remote.hint', { host: name }), 'scx-remote');
    if (openRemote) n.append(button(t('sessionContext.remote.open', { host: name }), 'btn lnk', () => openRemote()));
    return n;
  }
  function kindBox(label, who, isManaged) {
    const k = el('section', 'scx-kind');
    const head = el('div', 'cx-khead');
    head.append(el('h4', null, label), el('span', 'scx-who' + (isManaged ? ' ply' : ''), who));
    k.append(head);
    return k;
  }
  const about = n => t('sessionContext.amount.about', { n: fmt.number(n) });

  // ---------------------------------------------------------------- 指示の量の面（「① 量を見せる」）
  // 数えるのは毎ターン最初に読み込まれる指示だけ（条件付きの rules・Skills の本文・MCP のツール定義・履歴は数えない）。
  // 自分で書いた分は、Pleiad が渡した会話では記録の行（tokens）、エージェント任せの会話では nativeInstructions の見積もり。
  // Pleiad が足す分は、直前のターンで実際に渡した文（plyParts。core/instruction-amount.mjs）。この面はファイルを変えない
  /** エージェント任せの指示を、そのエージェントの規則で探した結果と取得状態 */
  function nativeFound(data) {
    const where = cwdOf(data), agent = session()?.backend ?? '';
    const hostId = hostNow(), key = `${hostId}|${where}|${agent}`;
    return readPart(nativeCache, key, operations.nativeInstructions, { cwd: where, backend: agent, hostId });
  }
  function nativeStatusInfo(part) {
    if (part.error) return { text: t('sessionContext.state.nativeError'), error: true, retry: () => retryPart(part) };
    if (part.pending) return { text: t(part.value ? 'sessionContext.state.nativeRefreshing' : 'sessionContext.amount.reading', { agent: backendLabel() }), pending: true };
    if (!Array.isArray(part.value?.entries)) return { text: t('sessionContext.amount.unknown', { agent: backendLabel() }) };
    if (!part.value.entries.length) return { text: t('sessionContext.amount.nativeNone', { agent: backendLabel() }) };
    return null;
  }
  function amountFace(data) {
    const managedHere = managed(data, 'instruction');
    const native = managedHere ? null : nativeFound(data);
    const unknown = !managedHere && !Array.isArray(native.value?.entries);
    const estimated = !managedHere && !unknown;
    const rows = managedHere ? data.report.entries.filter(e => e.kind === 'instruction' && (e.status === 'supplied' || e.status === 'native')) : native?.value?.entries ?? [];
    const parts = data.plyParts ?? null;
    const a = instructionAmount({ rows, parts: parts ?? [], budget: budget() });
    const k = el('section', 'scx-kind scx-amount');
    k.setAttribute('aria-labelledby', 'scxAmountTitle');
    const found = findingsOf(data);
    const props = {
      amount: a, estimated, unknown, parts, status: native ? nativeStatusInfo(native) : null,
      findings: findingsModel(found), review: askReview && rows.length ? reviewModel({ rows, amount: a, found, cwd: cwdOf(data) }) : null,
      expanded: addedContextOpen, onExpand: open => { addedContextOpen = open; }, translate: t, number: (value, options) => fmt.number(value, options),
    };
    if (amountContent) amountContent.view.update(props);
    else {
      const host = el('div', 'scx-amount-content');
      amountContent = { host, view: mountAmount(host, props) };
    }
    k.append(amountContent.host);
    return k;
  }

  // ---------------------------------------------------------------- 見直しを頼む（「③ 見直しを頼む」）
  // 目安を超えたか気になる所があれば主要操作、どちらも無ければ控えめ。押すと同じ作業場所に未送信の新しい会話を作り、
  // 入力欄に依頼文の下書き（web/context-review.mjs）を入れて開く。自動では送らない
  function reviewModel({ rows, amount, found, cwd }) {
    const id = shownFor;
    const disabled = Boolean(reviewing || found.pending || found.error || !found.value);
    return {
      urged: reviewUrged(amount, found.value), disabled, error: reviewError,
      async request() {
        if (disabled || reviewing || session()?.id !== id) return;
        const pending = Symbol();
        reviewing = pending; reviewError = ''; refresh();
        try { await askReview({ cwd, text: reviewDraft({ rows, amount, findings: found.value }) }); }
        catch (e) {
          if (reviewing === pending && session()?.id === id) reviewError = t('sessionContext.review.failed', { error: e?.message ?? String(e) });
        } finally {
          if (reviewing === pending) { reviewing = null; refresh(); }
        }
      },
    };
  }

  // ---------------------------------------------------------------- 気になる所（「② 気になる所を知らせる」）
  // 数えている指示ファイルのうち、違うファイルのほぼ同じ段落（重複）と、この場所の指示に書かれたもう無いパスだけ。
  // 文の意味は読まない（core/context-findings.mjs）。パネルを開いたときにサーバーが計算し、保存しない
  function findingsOf(data) {
    const id = session()?.id ?? '', where = cwdOf(data), agent = session()?.backend ?? '';
    const key = `${hostNow()}|${id}|${where}|${agent}`;
    return readPart(findingsCache, key, operations.findings, { sessionId: id, cwd: where, backend: agent });
  }
  function findingsModel(part) {
    const found = part.value;
    let status = null;
    if (part.error) status = { text: t('sessionContext.state.findingsError'), error: true, retry: () => retryPart(part) };
    else if (part.pending) status = { text: t(found ? 'sessionContext.state.findingsRefreshing' : 'sessionContext.state.checking'), pending: true };
    else if (!found) status = { text: t('sessionContext.state.unknown') };
    const where = side => {
      const scope = side.root ? 'extra' : side.scope === 'user' ? 'user' : 'dir';
      return { path: side.path, line: side.line, displayPath: shortPath(side.path), scope: t(`sessionContext.findings.scope.${scope}`),
        label: t('sessionContext.findings.openAria', { name: base(side.path), line: side.line }) };
    };
    return {
      known: Boolean(found), count: findingCount(found), more: (found?.more?.duplicates ?? 0) + (found?.more?.missing ?? 0), status,
      duplicates: (found?.duplicates ?? []).map(item => item.sides.map(side => ({ ...where(side), segments: side.segments }))),
      missing: (found?.missing ?? []).map(item => ({ ...where(item), target: item.target,
        hint: item.from === 'folder' ? t('sessionContext.findings.missingFolder') : t('sessionContext.findings.missingRepo') })),
      expanded: issuesOpen, onExpand: open => { issuesOpen = open; },
      onOpen: (path, line, element) => preview.open({ path, line }, element),
    };
  }

  // ---------------------------------------------------------------- 作業場所の面
  function loadPlace(cwd) {
    const hostId = hostNow();
    if (!cwd) { place = { cwd, hostId, view: null, scopes: null, loading: false }; return; }
    if (place.cwd === cwd && place.hostId === hostId && !place.stale) return;
    const same = place.cwd === cwd && place.hostId === hostId;
    const current = { cwd, hostId, view: same ? place.view : null, scopes: same ? place.scopes : null, loading: true, error: false };
    place = current;
    Promise.all([operations.settings({ cwd, hostId }), operations.scopes({ hostId })]).then(([view, scopes]) => {
      if (place !== current) return;
      Object.assign(place, { view, scopes: Array.isArray(scopes?.places) ? scopes.places : [], loading: false }); refresh();
    }).catch(() => {
      if (place !== current) return;
      Object.assign(place, { error: true, loading: false }); refresh();
    });
  }
  /** 「<場所>  <一言>  [この場所の設定を開く]」。押すと設定 › プラグインを、範囲をこのフォルダーにして開く */
  function placeFace(data) {
    const cwd = cwdOf(data) ?? '';
    const known = Boolean(place.view && place.scopes);
    const status = place.loading || place.error || !known ? {
      text: t(place.error ? 'sessionContext.state.settingsError'
        : place.loading ? (known ? 'sessionContext.state.settingsRefreshing' : 'sessionContext.state.settingsLoading') : 'sessionContext.state.settingsUnknown'),
      pending: place.loading, error: place.error, retry: place.error ? () => { place.stale = true; refresh(); } : null,
    } : null;
    const props = { cwd, summary: known ? placeLine(cwd, place.scopes) : null, status, openSettings: openSettingsHere, translate: t };
    if (placeContent) placeContent.view.update(props);
    else {
      const host = el('section', 'scx-place');
      host.setAttribute('aria-label', t('sessionContext.place.aria'));
      placeContent = { host, view: mountPlace(host, props) };
    }
    return placeContent.host;
  }
  /** この場所の設定を 1 つ変えて保存する。focus は描き直した後に戻す先 */
  async function placeWork(fn, focus) {
    if (placeBusy) return;
    placeBusy = true; notice = '';
    // fn は true（Antigravity・Grok に渡る物が変わった）か、{ fresh, pruned }（上限に届いて外した数も言う）を返す
    try {
      const r = await fn();
      toastFresh = r === true || r?.fresh === true;
      toastPruned = r?.pruned ?? null;
      showToast();
    }
    catch (e) { notice = t('context.saveFailed', { error: e.message }); }
    finally { placeBusy = false; refresh(); if (focus) focusIn(focus); }
  }
  function showToast() {
    toastOn = true;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastOn = false;
      if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
        document.querySelector('.scx-toast')?.classList.remove('on');
      }
    }, 1800);
    toastTimer?.unref?.();
  }
  function focusIn(selector) {
    requestAnimationFrame(() => {
      if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
        document.querySelector(`.scx ${selector}`)?.focus();
      }
    });
  }

  // ---------------------------------------------------------------- ふだんの種類の面（記録から）
  function instructionGroups(entries, toRow) {
    return GROUPS.flatMap(group => {
      const rows = entries.filter(entry => groupOf(entry) === group).map(toRow);
      return rows.length ? [{ label: t(`sessionContext.group.${group}`), rows }] : [];
    });
  }

  function instructions(data) {
    const isManaged = managed(data, 'instruction');
    const rows = data.report.entries.filter(e => e.kind === 'instruction');
    const given = rows.filter(e => e.status === 'supplied' || e.status === 'loaded' || e.status === 'native');
    const title = t('sessionContext.word.instruction');
    const owner = isManaged ? t('sessionContext.instruction.who', { count: given.length }) : t('sessionContext.native');
    const section = { title, owner, managed: isManaged };
    const amount = entry => Number.isFinite(entry.tokens) ? about(entry.tokens) : '';
    if (!isManaged) {
      // Pleiad が同じ規則で探したもの（指示の量の「推定」の中身）。畳んで出す
      const part = nativeFound(data), found = part.value?.entries;
      return { ...section, hint: t('sessionContext.instruction.native', { agent: backendLabel() }), status: nativeStatusInfo(part),
        fold: found?.length ? { label: t('sessionContext.amount.nativeFound', { count: found.length }),
          groups: instructionGroups(found, e => ({ mark: '·', name: e.name, description: shortPath(dir(e.path)), amount: amount(e) })) } : undefined };
    }
    const groups = instructionGroups(given, e => ({ mark: '✓', name: e.name, on: true, amount: amount(e), description: e.status === 'loaded'
      ? t('sessionContext.instruction.loaded', { path: shortPath(dir(e.path)) })
      : e.status === 'native'
        ? `${shortPath(dir(e.path))} · ${t('sessionContext.native')}`
        : shortPath(dir(e.path)) }));
    const left = rows.filter(e => !['supplied', 'loaded', 'native'].includes(e.status));
    return { ...section, groups, hint: given.length ? '' : t('sessionContext.instruction.none'),
      fold: left.length ? { label: t('sessionContext.instruction.notGiven', { count: left.length }),
        rows: left.map(e => ({ mark: '–', name: e.name, description: `${shortPath(dir(e.path))} · ${reasonOf(e)}` })) } : undefined };
  }
  function skills(data) {
    const isManaged = managed(data, 'skill');
    const rows = data.report.entries.filter(e => e.kind === 'skill');
    const offered = rows.filter(e => ['available', 'manual-only', 'loaded', 'native'].includes(e.status));
    const section = { title: 'Skills', owner: isManaged ? t('sessionContext.skill.who', { count: offered.length }) : t('sessionContext.native'), managed: isManaged };
    if (!isManaged) return { ...section, hint: t('sessionContext.skill.native', { agent: backendLabel() }) };
    // 使ったものを先に。多いので最初の数件だけ並べ、残りは畳む
    const sorted = [...offered.filter(e => e.status === 'loaded'), ...offered.filter(e => e.status !== 'loaded')];
    // 同じ名前の定義が複数あったとき、使わなかった方（core/context-runtime.mjs の markChoices）
    const unused = rows.filter(e => e.shadowedBy === 'choice');
    const make = e => {
      const note = e.status === 'loaded' ? t('sessionContext.skill.usedMark') : e.status === 'manual-only' ? t('sessionContext.skill.manualOnly') : e.status === 'native' ? t('sessionContext.native') : '';
      return { mark: '✓', name: e.name, description: [shortPath(dir(dir(e.path))), note].filter(Boolean).join(' · '), on: true,
        choice: e.choice ? skillChoice(e, [e, ...unused.filter(x => x.name === e.name)]) : undefined };
    };
    const groups = instructionGroups(sorted.slice(0, SKILLS_SHOWN), make);
    const folds = [];
    if (sorted.length > SKILLS_SHOWN) {
      folds.push({ label: t('sessionContext.more', { count: sorted.length - SKILLS_SHOWN }), groups: instructionGroups(sorted.slice(SKILLS_SHOWN), make) });
    }
    if (unused.length) folds.push({ label: t('sessionContext.mcp.unusedDefs', { count: unused.length }),
      rows: unused.map(e => ({ mark: '–', name: e.name, description: `${shortPath(dir(dir(e.path)))} · ${reasonOf(e)}` })) });
    const other = rows.filter(e => !offered.includes(e) && !unused.includes(e));
    if (other.length) folds.push({ label: t('sessionContext.skill.notOffered', { count: other.length }),
      rows: other.map(e => ({ mark: '–', name: e.name, description: reasonOf(e) })) });
    return { ...section, groups, folds, hint: offered.length ? '' : t('sessionContext.skill.noneOffered') };
  }
  /** 定義の置き場所の呼び方。出どころ（ユーザー・この場所）がほかの定義と違えばその呼び方、同じ出どころの定義があれば Skills のフォルダー */
  const skillPlace = (x, group) => group.some(g => g !== x && groupOf(g) === groupOf(x)) ? shortPath(dir(dir(x.path))) : t(`sessionContext.findings.scope.${groupOf(x)}`);
  /**
   * 同じ名前の Skill の定義が複数あったとき: どれを使ったかの 1 行と［変更］、開くと定義の選択肢。
   * 1 行は記録どおり（このターンに使った方）。選び直したものは次のターンから使うので、違えばその旨を添える
   */
  function skillChoice(used, group) {
    const name = used.name, id = `scx-skill-choice-${String(used.id).replace(/[^\w-]/g, '_')}`;
    const open = choiceOpen.has(name);
    const saved = here()?.kinds?.skill?.value?.prefer?.[name];
    const pick = group.find(x => saved && samePath(x.path, saved)) ?? used;
    return {
      id, open, label: t('mcp.choice.aria', { name }),
      summary: t('sessionContext.skill.choice', { n: used.choice.others + 1, place: skillPlace(used, group),
        by: used.choice.by === 'prefer' ? t('sessionContext.mcp.byPrefer') : t('sessionContext.mcp.byFirst') }),
      toggle() { if (open) choiceOpen.delete(name); else choiceOpen.add(name); refresh(); focusIn(`#${CSS.escape(id)}-change`); },
      nextTurn: pick !== used ? t('sessionContext.skill.nextTurn', { place: skillPlace(pick, group) }) : '',
      options: group.map(x => ({ path: x.path, label: t(`sessionContext.findings.scope.${groupOf(x)}`), folder: shortPath(dir(dir(x.path))),
        selected: x === pick, disabled: placeBusy || !place.view || Boolean(remote()),
        select: () => saveSkillPrefer(name, x.path, group, `#${CSS.escape(id)} input:checked`) })),
    };
  }
  /**
   * 選んだ定義を保存する。この場所の定義が絡むなら この場所に、ユーザーの定義どうしなら今効いている設定（上の場所か全体）に。
   * 設定の画面（設定 › プラグイン › Skills）はユーザーの定義どうしを全体の設定で選ぶので、同じところへ書く
   */
  function saveSkillPrefer(name, file, group, focus) {
    if (remote()) return Promise.resolve();   // 手元の作業場所の設定を書き換えない（ほかの PC の会話）
    const view = here();
    const target = group.some(x => groupOf(x) !== 'user') ? place.cwd : view?.kinds.skill.from ?? null;
    return placeWork(async () => {
      const value = structuredClone(view?.kinds.skill.value ?? place.view.defaults.kinds.skill.value);
      value.prefer = { ...(value.prefer ?? {}), [name]: file };
      place.view = await operations.saveSetting({ cwd: place.cwd, place: target, kind: 'skill', value, hostId: place.hostId });
      place.stale = true;   // 変えた数（contextScopes）も読み直す
    }, focus);
  }
  function reasonOf(e) {
    // paths 付きの Claude rules。当たるファイルを扱うまでは渡さない
    if (!e.reason && e.status === 'conditional') return t('sessionContext.reason.conditional', { paths: (e.paths ?? []).join(', ') });
    if (e.reason) return e.reason;
    return REASON[e.status]?.() ?? e.status;
  }
  function lockChip(backend, reason, name) {
    return host => {
      if (!host) return;
      host.firstChild?.remove();
      host.append(lockedAgentChip(backend, { mode: 'locked', reason, state: 'on' }, name));
    };
  }
  function mcp(data) {
    const isManaged = managed(data, 'mcp');
    // off にしたのにエージェント自身の側を止められなかった行（nativeLock。作業場所の定義・リンクを作れない PC）も出す。
    // エージェントが自分でつなぐので「使う」側に置き、一覧と同じ鍵のアイコンと吹き出しで理由を出す
    const rows = data.report.entries.filter(e => e.kind === 'mcp' && (['connected', 'standby', 'starting', 'pending', 'needs-auth', 'failed', 'removed'].includes(e.status)
      || (e.status === 'excluded' && e.nativeLock)));
    const section = { title: 'MCP', managed: isManaged, connectors: accountConnectors(data), owner: isManaged
      ? t('sessionContext.mcp.who', { count: rows.filter(e => e.status !== 'removed' && e.status !== 'excluded').length })
      : t('sessionContext.native') };
    if (!isManaged) return { ...section, ...nativeMcp(data) };
    if (!rows.length) section.lead = t('sessionContext.mcp.none');
    const primaryFree = !data.changed?.differs;
    let waiting = false;
    section.groups = instructionGroups(rows, raw => {
      const pending = removedPending.get(raw.name);
      const e = pending ? { ...raw, status: pending.removed ? 'removed' : (raw.status === 'removed' ? 'connected' : raw.status) } : raw;
      const unstopped = e.status === 'excluded' && Boolean(e.nativeLock);
      const row = { name: e.name, description: '', dot: e.status === 'connected' || unstopped ? 'on' : e.status === 'starting' ? 'up' : e.status === 'failed' ? '' : 'off' };
      const login = logins.get(e.name);
      const where = e.origins?.[0]?.source === 'ply' ? '' : `${shortPath(e.path)} · `;
      if (e.status === 'connected') row.description = where + t('sessionContext.mcp.connected', { tools: e.tools ?? 0, usage: e.calls ? t('sessionContext.mcp.calls', { count: e.calls }) : t('sessionContext.mcp.unused') });
      else if (e.status === 'standby') row.description = where + t('sessionContext.mcp.standby', { tools: e.tools ?? 0 });
      else if (e.status === 'starting') row.description = where + t('sessionContext.mcp.starting');
      else if (e.status === 'pending') row.description = where + (e.reason ?? t('sessionContext.mcp.pending'));
      else if (e.status === 'removed') row.description = t('sessionContext.mcp.removed');
      else if (unstopped) row.description = where + (e.reason ?? '');
      else if (e.status === 'failed') {
        row.detail = { lead: t('sessionContext.mcp.failed'), className: 'cx-fail' };
        row.description = ` · ${e.reason ?? t('sessionContext.mcp.unknownReason')}`;
      }
      else {
        waiting = true;
        const oauth = e.auth === 'oauth';
        if (login) row.detail = login;
        else {
          row.detail = { lead: oauth ? t('sessionContext.mcp.needsLogin') : t('sessionContext.mcp.authFailed'), className: 'cx-strong' };
          row.description = t('sessionContext.mcp.authRest', { reason: e.reason && e.reasonCode !== 'MCP_AUTH_REQUIRED' ? t('sessionContext.mcp.reasonParen', { reason: e.reason }) : '' });
        }
      }
      // 同じ名前の定義が複数あったとき、どれを使ったか（core/context-runtime.mjs の markChoices）
      if (e.choice) row.extra = t('sessionContext.mcp.choice', { n: e.choice.others + 1, source: SOURCE[e.choice.source] ?? e.choice.source ?? '',
        by: e.choice.by === 'prefer' ? t('sessionContext.mcp.byPrefer') : t('sessionContext.mcp.byFirst') });
      const fromPleiad = e.origins?.[0]?.source === 'ply';
      if (e.status === 'needs-auth' && fromPleiad && e.auth === 'oauth' && !login?.done && !remote()) row.action = { label: t('sessionContext.mcp.login'), className: primaryFree ? 'btn btn-primary' : 'btn btn-quiet', run: () => startLogin(e.name) };
      if (e.status === 'needs-auth' && e.auth !== 'oauth') row.action = { label: t('sessionContext.mcp.openSettings'), className: 'btn', run: () => openPage('mcp', data) };
      if (unstopped && session()?.backend) row.lock = lockChip(session().backend, e.nativeLock, e.name);
      if (['needs-auth', 'failed', 'removed'].includes(raw.status) || pending) {
        row.toggle = { checked: e.status !== 'removed', busy: Boolean(pending), saving: pending?.visible ? t('pending.saving') : undefined,
          label: e.status === 'removed' ? t('sessionContext.mcp.restore') : t('sessionContext.mcp.remove'),
          change: () => setRemoved(e.name, e.status !== 'removed') };
      }
      return row;
    });
    const unused = data.report.entries.filter(e => e.kind === 'mcp' && e.shadowedBy === 'choice');
    if (unused.length) section.fold = { label: t('sessionContext.mcp.unusedDefs', { count: unused.length }),
      rows: unused.map(e => ({ mark: '–', name: e.name, description: `${shortPath(e.path)} · ${reasonOf(e)}` })) };
    if (waiting) section.note = t('sessionContext.mcp.waiting');
    section.notice = notice;
    return section;
  }
  /**
   * 会話の Claude のアカウント（登録したもの）の claude.ai のコネクター（サーバーの sessionConnectorsInfo）。
   * オンで使えるなら名前と状態、オフなら外部 MCP へ、止まっていれば理由と直す先。ログイン中のアカウント・互換の接続先では何も出さない
   */
  // i18n-dynamic: mcp.accounts.status.
  function accountConnectors(data) {
    const c = data.claudeConnectors;
    if (!c?.accountId) return;
    const title = t('sessionContext.connectors.group', { name: c.accountName });
    const toSettings = (label, className = 'btn lnk') => ({ label, className, run: () => openPage('mcp', data) });
    if (c.status === 'off') {
      return { title, state: t('sessionContext.connectors.off', { name: c.accountName }), action: toSettings(t('sessionContext.connectors.turnOn')) };
    }
    if (c.status === 'stopped') {
      const key = c.blockKind === 'env' && c.blockScope === 'settings' ? 'settings' : (c.blockKind ?? 'login');
      const state = t('sessionContext.connectors.stopped', { why: t(`mcp.accounts.status.${key}`) });
      const action = ['login', 'ownDirLogin', 'keychainAuth'].includes(key) && openAccount && !remote()
        ? { label: t('sessionContext.connectors.relogin'), className: 'btn btn-quiet', run: () => openAccount({ usageLogin: c.accountId }) }
        : toSettings(t('sessionContext.connectors.change'));
      return { title, state, action };
    }
    const section = { title, foot: t('sessionContext.connectors.footLead'), link: toSettings(t('sessionContext.connectors.footLink'), 'cx-link') };
    if (!Array.isArray(c.connectors)) section.note = t('sessionContext.connectors.unread');
    else if (!c.connectors.length) section.note = t('sessionContext.connectors.none');
    else {
      const auth = new Set(c.needsAuth ?? []);
      section.rows = c.connectors.map(name => {
        const dim = auth.has(name);
        return { name, dim, dot: dim ? 'off' : 'on', description: dim ? t('sessionContext.connectors.needsAuth') : '' };
      });
    }
    return section;
  }
  /** Pleiad の指示（core/pleiad-instructions.mjs）。直前のターンの記録。項目ごとに入れたか・入れなかった理由、入れた文は畳んで出す */
  function addedInstructions(data) {
    const items = data.added.map(addedItem), given = items.filter(a => a.inserted);
    const rows = items.map(a => {
      // エージェントで絞った項目は、どのエージェント向けかを添える（効いていない理由が分かるように。2026-10-24）
      const only = a.reason === 'agent' && Array.isArray(a.agents) && a.agents.length
        ? t('sessionContext.added.reason.agentOnly', { agents: a.agents.map(id => labelOf(id)).join(t('sessionContext.chip.join')) }) : '';
      const why = a.inserted ? t('sessionContext.added.inserted') + (a.id === 'route' ? t('sessionContext.added.linked') : '')
        : a.reason === 'target' ? (a.target === 'child' ? t('sessionContext.added.reason.forChild') : t('sessionContext.added.reason.forParent'))
        : only || t(`sessionContext.added.reason.${a.reason}`);
      return { mark: a.inserted ? '✓' : '–', name: a.name, description: why, on: a.inserted };
    });
    return { title: t('sessionContext.added.title'), managed: given.length > 0, rows,
      owner: given.length ? t('sessionContext.added.who', { count: given.length }) : t('sessionContext.added.none'),
      fold: given.length ? {
        label: t('sessionContext.added.show', { tokens: fmt.number(given.reduce((n, a) => n + estimateTokens(a.text), 0)) }),
        markdown: given.map(a => a.text).join('\n\n'),
      } : undefined,
      settings: () => openPage('instructions', data) };
  }
  /** エージェント任せの MCP。そのエージェントの設定に登録されているもの（読むだけ） */
  function nativeMcp(data) {
    const s = session(), label = backendLabel();
    const where = data.report.cwd ?? s?.cwd;
    const hostId = hostNow(), placeKeyed = `${hostId}|${where}`;
    const cached = agentCache.get(placeKeyed);
    if (!cached) {
      operations.agentMcp({ cwd: where, hostId }).then(r => { agentCache.set(placeKeyed, r); refresh(); }).catch(() => { agentCache.set(placeKeyed, { agents: {} }); refresh(); });
      return { lead: t('sessionContext.nativeMcp.reading', { agent: label }) };
    }
    // 読み方を知っているエージェント（エージェントの記述の contextSources）だけが返りに載る
    if (!Object.hasOwn(cached.agents ?? {}, s?.backend)) return { lead: t('sessionContext.nativeMcp.unreadable', { agent: label }) };
    const list = cached.agents[s.backend] ?? [];
    if (!list.length) return { lead: t('sessionContext.nativeMcp.none', { agent: label }) };
    // off にしたのに止められなかった名前（記録の unstopped）は、右端に設定の一覧と同じ鍵つきのアイコン
    const locks = new Map((data.report.unstopped ?? []).map(u => [u.name, u.nativeLock]));
    const rowOf = x => ({ name: x.name, plainName: true,
      description: x.disabled ? t('sessionContext.nativeMcp.disabled', { path: shortPath(x.path) }) : shortPath(x.path),
      trailingLock: locks.has(x.name) && !x.disabled ? lockChip(s.backend, locks.get(x.name), x.name) : undefined });
    return { lead: t('sessionContext.nativeMcp.list', { agent: label, count: list.length }), rows: list.slice(0, 5).map(rowOf),
      fold: list.length > 5 ? { label: t('sessionContext.more', { count: list.length - 5 }), rows: list.slice(5).map(rowOf) } : undefined };
  }

  // ---------------------------------------------------------------- Hooks（エージェントの設定で見つかった定義と、受け取った発火の記録）
  // 取り直すのは会話・場所・エージェントが変わったとき。Claude の会話は、ターンが終わったときも取り直す（発火の記録がターンの終わりに残る）。
  // Codex の信頼状態はターンでは変わらないので、ターンの開始・終わりでは hooks/list を呼ばない
  function loadHooks(data, force = false) {
    const s = session(), cwd = cwdOf(data), running = isRunning();
    const hostId = hostNow();
    const key = [s?.id, cwd, s?.backend, data.report?.at ?? '', hostId].join('|');
    const turnEnded = s?.backend === 'claude' && hooks.running && !running;
    hooks.running = running;
    if (!force && !turnEnded && hooks.key === key) return;
    const keep = hooks.key?.split('|')[0] === s?.id ? hooks.data : null;
    hooks = { key, data: keep, running };
    const args = { sessionId: s?.id, cwd, backend: s?.backend, hostId };
    operations.hooks(args)
      .then(r => {
        if (hooks.key !== key) return;
        hooks.data = r; refresh();
        // Codex の信頼状態は一覧を出した後に重ねる（app-server の起動を待たせない）
        if (r?.report?.trustPending) operations.hooks({ ...args, trust: true }).then(t2 => { if (hooks.key === key) { hooks.data = t2; refresh(); } }).catch(() => {});
      })
      .catch(e => { if (hooks.key === key) { hooks.data = { failed: e.message }; refresh(); } });
  }
  /** Hooks を渡せるエージェントの名前（能力の印 hooks の宣言から。固定の一覧は持たない。渡せない会話の説明に出す） */
  function hookAgentNames() {
    const part = backendCache.get(backendsKey());
    const list = Array.isArray(part?.value) ? part.value : [];
    return list.filter(b => b.capabilities?.hooks).map(b => labelOf(b.id)).join(t('app.listSeparator'));
  }
  function hookBoxes(data) {
    loadHooks(data);
    const h = hooks.data;
    // Hooks を Pleiad がそろえた会話: そのターンの記録（渡した・止めた・渡せなかった・漏れ）と発火の記録
    if (h?.unify?.owner === 'ply') {
      return [unifySessionBox(h.unify, { kindBox, short: shortPath, agents: hookAgentNames() }), hookView([hookRuns(h)])];
    }
    const section = nativeHooks(h, data);
    return [hookView(h?.agent && h.report && !section.hint ? [section, hookRuns(h)] : [section])];
  }
  function hookView(sections) {
    const props = { sections, translate: t };
    if (hookContent) hookContent.view.update(props);
    else {
      const host = el('div');
      host.className = 'scx-contents';
      hookContent = { host, view: mountInstructions(host, props) };
    }
    return hookContent.host;
  }
  function nativeHooks(h, data) {
    const section = { title: 'Hooks', owner: t('sessionContext.native'), managed: false };
    if (!h) return { ...section, hint: t('sessionContext.hooks.reading') };
    if (h.failed) return { ...section, hint: t('sessionContext.hooks.failed', { error: h.failed }) };
    if (h.unify?.unsupportedAgent || (h.owner === 'ply' && !h.agent)) return { ...section, hint: unsupportedAgentText(hookAgentNames()) };
    if (!h.agent || !h.report) return { ...section, hint: t('sessionContext.hooks.unknownAgent', { agent: backendLabel() }) };
    const ctx = { cmd: operations.hookRequest, scan: h.report, short: shortPath, onSaved: async () => { showToast(); loadHooks(info() ?? data, true); } };
    const warnings = h.report.files.filter(f => f.status === 'error')
      .map(f => t('sessionContext.hooks.fileError', { path: shortPath(f.path), error: f.error ?? '' }));
    const entries = h.report.entries.slice().sort((a, b) => order(h.report, a.event) - order(h.report, b.event));
    // 出どころの区切りは他の種類と同じ（ユーザー／この場所と親フォルダー）。Skill の hooks は Skill の置き場で分ける
    const mine = e => ['user', 'plugin', 'managed'].includes(e.scope) || e.skillScope === 'user' ? 'user' : 'directory';
    // ユーザーの定義は設定の画面で見る・直すもの。ここでは数件だけ並べて残りは畳み、パスと編集は作業場所の定義にだけ付ける
    const makeRow = ({ hook: e }) => {
      const bits = [e.event, e.matcher !== null && e.matcher !== undefined ? e.matcher || '*' : null,
        e.agent === 'codex' ? codexState(e) : null, e.agent === 'antigravity' && !e.enabled ? t('hooks.state.agyOff') : null,
        e.stoppedBySameName ? t('hooks.state.agySame') : null, ['plugin', 'managed'].includes(e.scope) ? scopeLabel(e) : null,
        e.scope === 'skill' ? t('sessionContext.hooks.skill', { name: e.skill ?? '' }) : null, t('sessionContext.hooks.registered')].filter(Boolean);
      const name = rowName(e), inPlace = mine(e) !== 'user';
      return { name, description: bits.join(' · '), path: inPlace ? shortPath(e.path) : '',
        edit: inPlace && e.editable && !remote() ? { label: t('hooks.edit'), title: t('sessionContext.hooks.editAria', { name }),
          run: () => openHookSheet(ctx, { entry: e }) } : undefined };
    };
    const rows = entries.map(e => ({ root: null, scope: mine(e), hook: e }));
    const users = rows.filter(r => r.scope === 'user'), places = rows.filter(r => r.scope !== 'user');
    return { ...section, lead: h.observable ? t('sessionContext.hooks.lead') : t('sessionContext.hooks.leadUnobserved'), warnings,
      groups: instructionGroups(users.slice(0, HOOKS_SHOWN), makeRow), followingGroups: instructionGroups(places, makeRow),
      fold: users.length > HOOKS_SHOWN ? { label: t('sessionContext.more', { count: users.length - HOOKS_SHOWN }), rows: users.slice(HOOKS_SHOWN).map(makeRow) } : undefined,
      note: entries.length ? '' : t('sessionContext.hooks.none', { agent: agentLabel(h.agent) }),
      add: remote() ? undefined : { label: t('sessionContext.hooks.add'), run: () => openHookSheet(ctx, { agents: [h.agent], scope: 'project', base: h.cwd }) } };
  }
  /** 発火の記録。開始と応答を hook_id で組にする。応答が無いものは「開始を受信 · 完了は未確認」のまま（推定で完了にしない） */
  function hookRuns(h) {
    const section = { title: t('sessionContext.hooks.runsTitle'), owner: h.observable ? t('sessionContext.hooks.runsWho') : t('sessionContext.hooks.unobservable'), managed: false };
    if (!h.observable) return { ...section, hint: t('sessionContext.hooks.unobservedNote', { agent: agentLabel(h.agent) }) };
    // Antigravity は Pleiad が渡した分だけ（アダプターの記録）。止めたネイティブの定義が走ったかは分からない
    const lead = h.observed === 'pleiad' ? t('hooks.unify.session.observedPleiad') : '';
    const runs = [], byId = new Map();
    for (const r of h.runs ?? []) {
      const known = r.hookId && byId.get(r.hookId);
      if (r.phase === 'response' && known && !known.response) { known.response = r; continue; }
      const run = r.phase === 'started' ? { started: r } : { response: r };
      runs.push(run);
      if (r.hookId) byId.set(r.hookId, run);
    }
    if (!runs.length) return { ...section, lead, hint: t('sessionContext.hooks.noRuns') };
    // 通知の名前は「イベント:matcher」。同じイベント・matcher の定義が 1 つだけなら、その定義の名前で出す。結べなければイベントだけ
    const defs = (h.report?.entries ?? []).filter(e => e.agent === 'claude');
    const titleOf = r => {
      // Pleiad が渡した定義（コールバック・sessionFlags・アダプターの記録）は登録の名前
      if (r.pleiad) return t('hooks.unify.session.runPleiad', { name: r.name || eventLabel(r.event) });
      const at = String(r.name ?? '').indexOf(':'), matcher = at < 0 ? null : r.name.slice(at + 1);
      const hits = defs.filter(e => e.event === r.event && (matcher === null ? !e.matcher || e.matcher === '*' : e.matcher === matcher));
      return hits.length === 1 ? rowName(hits[0]) : eventLabel(r.event);
    };
    const make = run => {
      const r = run.response ?? run.started, done = run.response;
      const mark = !done ? '○' : done.outcome === 'success' || done.outcome === 'blocked' ? '✓' : done.outcome === 'cancelled' ? '–' : '×';
      // blocked は Codex の「hook がツールを止めた」（hook 自身は動いて答えた）
      const what = !done ? t('sessionContext.hooks.startedOnly') : done.outcome === 'success' ? t('sessionContext.hooks.done')
        : done.outcome === 'blocked' ? t('hooks.unify.session.blocked')
        : done.outcome === 'cancelled' ? t('sessionContext.hooks.cancelled') : t('sessionContext.hooks.failedRun');
      const bits = [stamp(run.started?.at ?? r.at, false), r.event, what, r.leak ? t('hooks.unify.session.leakRun') : null, r.unknownNative ? t('hooks.unify.session.unknownNativeRun') : null,
        !r.pleiad && r.source && r.source !== 'unknown' ? t(`hooks.scope.${r.source === 'user' || r.source === 'project' || r.source === 'plugin' ? r.source : 'managed'}`) : null];
      if (Number.isInteger(done?.exitCode)) bits.push(t('sessionContext.hooks.exit', { code: done.exitCode }));
      if (done && run.started) bits.push(t('sessionContext.hooks.ms', { ms: Number.isInteger(done.ms) ? done.ms : Math.max(0, done.at - run.started.at) }));
      return { mark, name: titleOf(r), description: bits.filter(Boolean).join(' · '), on: done?.outcome === 'success' };
    };
    const recent = runs.slice(-8);
    return { ...section, lead, rows: recent.map(make),
      fold: runs.length > recent.length ? { label: t('sessionContext.more', { count: runs.length - recent.length }), rows: runs.slice(0, -8).map(make) } : undefined,
      note: t('sessionContext.hooks.runsNote') };
  }

  function changedNotice(data) {
    const files = data.changed.files ?? (data.changed.paths ?? []).map(path => ({ path, name: base(path) }));
    const descriptions = files.slice(0, 3).map(f => {
      const name = f.name ?? base(f.path);
      return f.after === null && f.before ? t('sessionContext.changed.removed', { name }) : !f.before ? t('sessionContext.changed.added', { name })
        : f.modifiedAt ? t('sessionContext.changed.updatedAt', { name, time: stamp(f.modifiedAt, !sameDay(f.modifiedAt, Date.now())) }) : t('sessionContext.changed.updated', { name });
    });
    if (files.length > 3) descriptions.push(t('sessionContext.more', { count: files.length - 3 }));
    const props = { count: files.length || 1, descriptions, difference: diff, expanded: diffOpen,
      busy, loading: busy && refreshLoadingVisible, running: isRunning(), translate: t, onToggle: toggleDiff, onRefresh: refreshNow };
    if (changesContent) changesContent.view.update(props);
    else {
      const host = el('div');
      changesContent = { host, view: mountChanges(host, props) };
    }
    return changesContent.host;
  }
  async function toggleDiff() {
    diffOpen = !diffOpen;
    if (diffOpen && !diff && !diffPending) {
      refresh();
      const id = session()?.id;
      const pending = operations.diff({ sessionId: id });
      diffPending = pending;
      const result = await pending.catch(e => ({ error: t('sessionContext.diff.failed', { error: e.message }) }));
      if (session()?.id !== id || diffPending !== pending) return;
      diffPending = null; diff = result;
    }
    refresh();
  }
  async function refreshNow() {
    if (busy || isRunning()) return;
    busy = true; notice = '';
    refreshLoadingVisible = false;
    refresh();
    const id = session()?.id;
    const pending = {};
    refreshPending = pending;
    const current = () => session()?.id === id && refreshPending === pending;
    const timer = setTimeout(() => {
      if (!current()) return;
      refreshLoadingVisible = true; refresh();
    }, 150);
    try {
      await operations.refresh({ sessionId: id });
      if (!current()) return;
      diff = null; diffOpen = false; diffPending = null;
      await refreshInfo(true);
    } catch (e) { if (current()) notice = t('sessionContext.refreshFailed', { error: e.message }); }
    finally {
      clearTimeout(timer);
      if (current()) { refreshPending = null; busy = false; refreshLoadingVisible = false; refresh(); }
    }
  }
  async function setRemoved(name, removed) {
    if (removedPending.has(name)) return;
    notice = '';
    const pending = { removed, visible: false };
    const id = session()?.id;
    removedPending.set(name, pending);
    refresh();
    const current = () => session()?.id === id && removedPending.get(name) === pending;
    const timer = setTimeout(() => { if (current()) { pending.visible = true; refresh(); } }, 150);
    try {
      await operations.setMcp({ sessionId: id, name, removed });
      if (current()) await refreshInfo(true);
    } catch (e) { if (current()) notice = e.message; }
    finally {
      clearTimeout(timer);
      if (current()) { removedPending.delete(name); refresh(); }
    }
  }
  async function startLogin(name) {
    try {
      const started = await operations.startMcpAuth({ name, hostId: hostNow() });
      const url = /^https?:\/\//i.test(started.url ?? '') ? started.url : undefined;
      logins.set(name, { lead: t('sessionContext.login.continue'), url, link: url ? t('sessionContext.login.link') : undefined });
    } catch (e) { logins.set(name, { lead: t('sessionContext.login.startFailed', { error: e.message }) }); }
    refresh();
  }
  window.addEventListener('pleiad:mcp-auth', e => {
    const ev = e.detail ?? {};
    if (!logins.has(ev.name) && !info()?.report?.entries?.some(x => x.kind === 'mcp' && x.name === ev.name)) return;
    if (ev.phase === 'done') logins.set(ev.name, { lead: t('sessionContext.login.done'), done: true });
    else if (ev.phase === 'error') logins.set(ev.name, { lead: ev.message ? t('sessionContext.login.failedWith', { error: ev.message }) : t('sessionContext.login.failed') });
    else return;
    refresh();
  }, { signal });

  // ---------------------------------------------------------------- 開閉
  function open(element) {
    chip = element ?? chip;
    const data = info() ?? {};
    // 開くたびに作業場所の設定を読み直す（設定の画面や別の窓で変わっていることがある）。エージェント任せの指示の見積もりも同じ
    place.stale = true;
    for (const part of backendCache.values()) if (!part.pending) part.stale = true;
    for (const cache of [nativeCache, findingsCache]) for (const part of cache.values()) if (!part.pending) part.stale = true;
    preview.openPanel({ key: KEY, title, subtitle: data.report ? subtitle(data) : '', body: render(), label: title, element: chip,
      onClose: () => { disposeChanges(); disposeAmount(); disposePlace(); disposeInstructions(); chip?.setAttribute('aria-expanded', 'false'); } });
    if (!data.report && !data.pending && !data.error) refreshInfo(true);
  }
  /** 記録が変わったとき（ターンの開始・読み込み直し・外す）。開いていれば描き直す */
  function refresh() {
    // 閉じているときは描かない（描くと作業場所の設定やエージェント任せの指示の見積もりを読みに行く）
    if (preview.panelOpen(KEY)) {
      const data = info() ?? {};
      preview.updatePanel(KEY, { subtitle: data.report ? subtitle(data) : '', body: render() });
    }
  }
  return { open, refresh, isOpen: () => preview.panelOpen(KEY) };
}
