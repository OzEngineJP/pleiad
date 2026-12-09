import { dismissPopup } from './dismiss-popup.mjs';
import { createTodoTabs } from './session-todo-tabs.mjs';
// 会話の ToDo のパネル（承認済み 2026-11-19。モック temporary/mockups/session-todo.html の createTodo・createFrame を移したもの）。
// - 頭の ToDo の入口（PC）・⋮ のメニュー（700px 以下）から開く。PC は浮く面、狭い画面は下からのシート。大きく表示できる
// - 普段は見るだけ（完了の印は押せない）。鉛筆で編集の状態へ入り、「編集を終了」か Esc で戻る
// - 行・箱は題だけ。印より右を押すと、その項目のページ（ui/conversation-support/TodoPage.tsx）が開き、題・本文・状態・前後の作業・成果物を見て直せる
//   （承認済み 2026-12-09。モック temporary/mockups/todo-page-db.html）
// - 初期表示は枝分かれ・合流があればフロー、それ以外はリスト。項目があれば手で切り替えられる
// - 頭の「成果物」は、全部の項目の成果物を項目ごとにまとめて出す（ui/conversation-support/TodoArtifacts.tsx。
//   承認済み 2026-12-09。モック temporary/mockups/todo-human-wait-artifacts.html の案 A）
// - 書き換えは todos.* の操作（ifRev 付き）だけ。返った一覧をそのまま映す。AI の変更は todosChanged で届き、
//   見ている間は 1.2 秒光らせて「Claude が完了」などの印を出す。閉じている間は入口に未確認の点を出す
// 計算（配置・依存の正規化）は web/session-todo-model.mjs
import { el, svgEl } from './dom.mjs';
import { t } from './i18n.mjs';
import { reducedMotion, solveSpring, springPreset } from './motion.mjs';
import { expandIcon, collapseIcon, historyIcon } from './icons.mjs';
import { todoBody, todoTitle } from './todo-title.mjs';
import { onTodoReveal, peekTodoReveal, takeTodoReveal } from './todo-reveal.mjs';
import { agentLabel, agentShortLabel, brandedAgents } from './agent-brands.mjs';
import {
  isFlowGraph, hasFlowDependencies, materialize, normalizeAfter, reaches, kindOf, leaves, changesFor,
  layoutList, layoutFlow, flowViewport, linkParts, linkInput, afterMap,
} from './session-todo-model.mjs';

/* ---- 動き: web/motion.mjs のばね（smooth・snappy）を 0→1 の進みにして、1 本の rAF で回す ---- */
const progress = (name) => { const pr = springPreset(name); return (s) => 1 - solveSpring(pr, 1, 0, s)[0]; };
let SPR = null;
const spr = () => (SPR ??= { smooth: { p: progress('smooth'), dur: 0.7 }, snappy: { p: progress('snappy'), dur: 0.45 } });
const tweens = new Set();
let raf = 0;
function tick(now) {
  raf = 0;
  for (const tw of [...tweens]) {
    const s = (now - tw.t0) / 1000, done = s >= tw.spr.dur;
    tw.step(done ? 1 : tw.spr.p(Math.max(0, s)));
    if (done) { tweens.delete(tw); tw.end?.(); }
  }
  if (tweens.size) raf = requestAnimationFrame(tick);
}
function run(how, step, end) {
  if (!how || reducedMotion() || typeof requestAnimationFrame !== 'function') { step(1); end?.(); return null; }
  const tw = { t0: performance.now(), spr: how, step, end };
  tweens.add(tw);
  if (!raf) raf = requestAnimationFrame(tick);
  return tw;
}
const lerp = (a, b, p) => a + (b - a) * p;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---- 印（静的な SVG の文字列だけを innerHTML で入れる） ---- */
export const TODO_ICON = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7l2.2 2.2L9.5 5M13 7.5h7.5M3.5 16.5l2.2 2.2 3.8-4.2M13 17h7.5"/></svg>';
function markSvg(kind) {
  if (kind === 'done') return '<svg viewBox="0 0 16 16" aria-hidden="true"><path class="ck-path" pathLength="1" d="M3.2 8.6l3.1 3.1 6.5-7.2"/></svg>';
  if (kind === 'doing') return '<svg class="spin" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12"/></svg>';
  if (kind === 'wait') return '<svg viewBox="0 0 16 16" aria-hidden="true"><circle class="dotted" cx="8" cy="8" r="6"/></svg>';
  return '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/></svg>';
}
/** 印の SVG を host に入れる（ToDo の印と同じ形・描き方。入力欄の「/」の読み込みの ✓ も使う） */
export function setMark(host, kind) { host.innerHTML = markSvg(kind); }
/** 担当の文字が、ロゴのあるエージェントの id・名前・短い名前と同じなら、その id（大文字・小文字は見ない）。無ければ null */
function assigneeAgent(name) {
  const key = name?.trim().toLowerCase();
  if (!key) return null;
  return brandedAgents().find(id => [id, agentLabel(id), agentShortLabel(id)].some(v => v?.toLowerCase() === key)) ?? null;
}
// i18n-dynamic: todo.status.
// i18n-dynamic: todo.view.
// i18n-dynamic: todo.links.kind.
// i18n-dynamic: todo.links.itemLabel
// i18n-dynamic: todo.links.missingLabel
const statusLabel = (kind) => t(`todo.status.${kind}`);

/**
 * 項目を作った会話の名前（o.sessionTitle に渡す。Chats・Channels で同じ決まり）。
 * bot のスレッドの会話はスレッドの題（脇の索引 threadIndex）、それ以外は会話の題。題の無い会話は空（既定の文言に任せる）
 * @param {{ sessions?: object[], threadIndex?: { threads?: object[] } }} state
 */
export function originTitle(state, sessionId) {
  const session = state?.sessions?.find(s => s.id === sessionId);
  const bot = session?.bot;
  const thread = bot?.threadId ? state.threadIndex?.threads?.find(th => th.channelId === bot.channelId && th.threadId === bot.threadId) : null;
  const title = thread?.title || session?.title;
  return title && title !== '(no title)' ? title : '';
}

/* 大きさの定数（モックのとおり。狭い画面は指で押せる大きさ） */
const K_WIDE = Object.freeze({ NW: 164, MAXW: 280, SW: 112, SH: 28, GX: 12, GY: 32, ROW: 30, GAP: 2, EGAP: 4, MB: 40, MAPW: 84, MAPH: 64 });
const K_NARROW = Object.freeze({ NW: 156, MAXW: 280, SW: 112, SH: 36, GX: 10, GY: 32, ROW: 44, GAP: 2, EGAP: 6, MB: 56, MAPW: 64, MAPH: 56 });
const OX = 8, OY = 2, MX = 8, ZMIN = 0.25, ZMAX = 2;
/** AI の変更の印の文言（todo.by.*）。action は core/todos.mjs の changed */
const BY_KEY = { done: 'done', started: 'started', added: 'added', reopened: 'changed', moved: 'changed', updated: 'changed' };

/**
 * @param {object} o
 * @param {HTMLElement} o.host        パネルと幕を入れる面（body > main。position:relative）
 * @param {HTMLElement} o.header      会話の頭（パネルの上端をその下に合わせる）
 * @param {HTMLElement} o.entry       頭の ToDo の入口（PC）
 * @param {MediaQueryList} o.narrow   700px 以下
 * @param {(op: string, args: object) => Promise<any>} o.invoke
 * @param {() => Promise<any>} o.login
 * @param {(text: string) => void} [o.notify]
 * @param {(link: object) => void} o.openLink          成果物を開く（ファイル・フォルダーは Pleiad のページ、URL はブラウザー）
 * @param {(x: number, y: number, link: object, missing: boolean) => void} [o.linkMenu]  右クリックのメニュー
 * @param {(backend: string) => Node} [o.logo]          エージェントのロゴ
 * @param {(backend: string) => string} [o.labelOf]     エージェントの名前
 * @param {() => void} [o.onChange]   件数・未確認の点が変わった（⋮ の点と件数を描き直す）
 * @param {() => {render: (view: object) => void, close: () => void, host: () => HTMLElement | null}} o.mountPage  項目のページ（毎回新しく作る）
 * @param {(item: object) => void} [o.answer]          ◆ を押した（会話の入力欄へ。無ければ ◆ は押せない）
 * @param {(sessionId: string) => void} [o.openSession] 作った会話を開く（ページの「作った会話」と、bot の行の「スレッド名 ↗」）
 * @param {(sessionId: string) => string} [o.sessionTitle] 作った会話の名前（originTitle）
 * @param {(sessionId: string) => boolean} [o.isHere] 作った会話が今の場所（同じスレッドのほかの bot の会話など）なら true
 */
export function createSessionTodo(o) {
  const { host, header, entry, narrow } = o;
  const K = () => (narrow.matches ? K_NARROW : K_WIDE);

  /* ---- 枠（幕・面）---- */
  const veil = el('div', 'veil todo-veil');
  const root = el('div', 'pop todo-pop');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', t('todo.title'));
  root.hidden = true;
  host.append(veil, root);

  const grab = el('div', 'sheet-grab');
  const head = el('div', 'td-head');
  const stage = el('div', 'td-stage');
  const body = el('div', 'td-body');
  const emptyEl = el('div', 'td-empty');
  const canvasHost = el('div');
  canvasHost.style.display = 'contents';
  const canvas = o.mountCanvas(canvasHost, startCanvasGesture);
  const svg = svgEl('svg', { class: 'td-edges', 'aria-hidden': 'true' });
  canvas.append(svg);
  body.append(emptyEl, canvasHost);
  // フローの下端の帯: 拡大縮小と位置の手がかりを、中身の上に重ねず不透明な帯に入れる（モックの重なりを直した形）
  const bar = el('div', 'td-bar');
  const mapEl = el('div', 'td-map'); mapEl.setAttribute('aria-hidden', 'true');
  const zoom = el('div', 'td-zoom'); zoom.setAttribute('role', 'group'); zoom.setAttribute('aria-label', t('todo.zoom.label'));
  bar.append(mapEl, zoom);
  stage.append(body);
  const addWrap = el('div', 'td-addwrap');
  // 成果物の表示（頭の「成果物」）は中身の末尾に描く。リスト・フローの間は空
  const renderArtifacts = o.mountControls(head, { empty: emptyEl, zoom, add: addWrap, fold: stage, arts: body }, t)?.renderArtifacts ?? (() => {});
  const countEl = head.querySelector('.td-count');
  const seg = head.querySelector('.td-seg');
  const editBtn = head.querySelector('.td-edit');
  const editLt = editBtn.querySelector('.lb > span');
  const maxBtn = head.querySelector('.td-max');
  const closeBtn = head.querySelector('.td-close');
  const emptyAdd = emptyEl.querySelector('button');
  const foldBtn = stage.querySelector('.td-fold');
  const zOut = zoom.querySelector('.z-out');
  const zIn = zoom.querySelector('.z-in');
  const zFit = zoom.querySelector('.z-fit');
  const addClip = addWrap.querySelector('.td-addclip');
  const addForm = addWrap.querySelector('.td-add');
  const addInput = addForm.querySelector('input');
  stage.append(bar);
  const nativeStatus = el('p', 'td-tab-state td-native-status');
  nativeStatus.setAttribute('role', 'status');
  nativeStatus.hidden = true;
  stage.prepend(nativeStatus);
  const invoke = async (op, args = {}) => {
    const response = await o.invoke(op, args);
    return response?.result ?? response;
  };
  let directBotOwner = null;
  const tabs = createTodoTabs({ invoke, stage, addWrap, showNative,
    openLink: o.openLink, login: o.login, mountTabs: o.mountTabs, botRef: () => o.botForSession?.(conversationId) ?? directBotOwner });
  root.append(grab, head, tabs.bar, tabs.panel, tabs.chooser);
  root.dataset.mode = 'view';

  /* ---- 状態 ---- */
  let localItems = [];
  const S = { session: null, rev: -1, hasDependencies: false, autoFlow: false, view: 'auto', expand: false, L: null, loading: 0,
    get items() { return o.items ? o.items.get() : localItems; },
    set items(next) { if (o.items) o.items.set(next); else localItems = next; },
  };
  let conversationId = null, conversationRev = -1, conversationStats = { done: 0, n: 0 }, boardActive = false;
  const listScope = key => key?.startsWith('list:');
  const botScope = key => key?.startsWith('bot:');
  const nativeCall = (verb, key, args = {}) => listScope(key)
    ? invoke(`todoLists.${verb}`, { listId: key.slice(5), ...args })
    : botScope(key) ? invoke(`todos.${verb}`, { botId: key.slice(4), ...args })
    : invoke(`todos.${verb}`, { sessionId: key, ...args });
  const badges = new Map();       // id → { text, backend }（AI が変えた印。パネルを閉じるまで）
  const unseen = new Set();       // 閉じている間に AI が変えた id（開いたときに光らせる）
  /**
   * 表示していない会話の変更の印（会話 ID → { badges, unseen, rev }）。切り替えで捨てず、戻ったときに戻す。
   * 表示していない会話に届いた AI の変更（todosChanged）もここへ覚える（rev が覚えより新しいものだけ）
   */
  const kept = new Map();
  const keptOf = (id) => {
    let k = kept.get(id);
    if (!k) { k = { badges: new Map(), unseen: new Set(), rev: -1 }; kept.set(id, k); }
    kept.delete(id); kept.set(id, k);
    if (kept.size > 50) kept.delete(kept.keys().next().value);
    return k;
  };
  let tw = null, vtw = null, Vgoal = null, drive = false, Wover = null, menu = null, isMax = false, edit = false, skipClick = false;
  let isOpen = false;
  /** 開いている項目のページ（{ id, view: mountPage の戻り, missing: 無い成果物の id }）。無ければ null */
  let page = null;
  /** ページを開いた行の項目 id（閉じた後、その行の題へ焦点を戻す） */
  let pageReturn = null;
  /** 成果物の表示: 見つからない成果物の id・描いているか・ファイルの有無を読んだ範囲（S.session） */
  const artsMissing = new Set();
  let artsShown = false, artsChecked = null;
  /** 書き込み中の会話（会話ごとに 1 本。A の更新中でも B は操作できる） */
  const busy = new Set();
  const V = { x: 0, y: 0, z: 1, mode: 'home' };
  let flowCamera = null;
  const els = new Map(), edgeEls = new Map(), edges = new Map();
  let linkPath = null;
  const drawGraph = o.mountEdges(svg, (key, path) => path ? edgeEls.set(key, path) : edgeEls.delete(key), path => { linkPath = path; });
  const drawMap = o.mountMap(mapEl);
  const stackEls = new Map();
  let mapBox = null, mapOn = false;

  const byId = (id) => S.items.find((i) => i.id === id);
  const flowView = () => S.items.length > 0 && (S.view === 'auto' ? S.autoFlow : S.view === 'flow');
  /** 頭の「成果物」: 行・箱の代わりに、成果物を項目ごとにまとめて出す（行の並びはリストのまま裏で保つ） */
  const linksView = () => S.items.length > 0 && S.view === 'links';
  const deps = () => materialize(S.items, S.hasDependencies);
  const depsOf = (id) => deps().get(id) ?? [];
  const MB = () => (flowView() ? (mapOn ? Math.max(K().MB, K().MAPH + 12) : K().MB) : 0);

  /* ---- 行・箱の要素 ---- */
  function itemEl(cls) {
    const node = el('div', cls);
    node._unmount = o.mountRow(node, { answer: t('todo.row.answer'),
      wakeConfirm: t('todo.wake.confirm'), wakeBack: t('todo.wake.back'), wakeCancel: t('todo.wake.doCancel') });
    const part = (selector) => node.querySelector(selector);
    node._p = {
      mark: part('.td-mark'), open: part('.td-open'), title: part('.td-title'), meta: part('.td-meta'),
      ask: part('.td-ask'), owner: part('.td-owner'), ownerLogo: part('.td-owner-logo'),task: part('.td-child'), issue: part('.td-task-issue'),
      turn: part('.td-turn'), wake: part('.td-wake'), wakeIcon: part('.td-wake-icon'),
      wakeTime: part('.td-wake time'), wakeText: part('.td-wake-text'),
      wakeActions: part('.td-wake-actions'),
      wakeMenu: part('.td-wake-menu'), wakeCancel: part('.td-wake-cancel'), wakeConfirm: part('.td-wake-confirm'),
      wakeBack: part('.td-wake-back'), wakeDo: part('.td-wake-do'), origin: part('.td-origin'),
      by: part('.td-by'), byLogo: part('.td-logo'), byText: part('.td-by > span:last-child'),
      badge: part('.td-badge'), badgeN: part('.td-badge > span'),
    };
    node._p.wakeIcon.innerHTML = historyIcon;
    return node;
  }
  const meas = itemEl('td-item td-meas');
  meas.setAttribute('aria-hidden', 'true'); meas.inert = true;
  // 高さ 0 の箱で包む（1 件も無いとき、見えない測り役が面の下にはみ出してスクロールバーを出さない。offsetHeight は切られても測れる）
  const measBox = el('div', 'td-meas-box'); measBox.append(meas); canvas.append(measBox);
  let wakeAction = null;
  const wakeRequests = new Set();
  function showWakeAction(id, step) {
    wakeAction = step ? { id, step } : null;
    refresh();
    const row = els.get(id)?._p;
    const focus = step === 'confirm' ? row?.wakeBack
      : step === 'menu' ? row?.wakeCancel : row?.wakeActions;
    focus?.focus({ preventScroll: true });
  }
  async function cancelWake(it, wake) {
    const bot = typeof o.botForSession === 'function' ? o.botForSession(conversationId) : null;
    const scope = S.session;
    const botId = wake.botId ?? (botScope(scope) ? scope.slice(4) : bot?.id);
    if (!botId || wakeRequests.has(wake.id)) return;
    wakeRequests.add(wake.id);
    try {
      await invoke('brain.wakeCancel', { botId, id: wake.id });
    } catch {
      if (S.session === scope && byId(it.id)?.followUp?.status === 'pending') o.notify?.(t('todo.failed'));
    } finally {
      wakeRequests.delete(wake.id);
      if (S.session === scope) {
        await reload();
        if (isOpen && document.activeElement === document.body) closeBtn.focus({ preventScroll: true });
      }
    }
  }
  function paintWakeConfirm(p, it, wake, confirming) {
    p.wakeConfirm.hidden = !confirming;
    p.wakeBack.onclick = confirming ? (event) => { event.stopPropagation(); showWakeAction(it.id, 'menu'); } : null;
    p.wakeDo.onclick = confirming ? (event) => { event.stopPropagation(); void cancelWake(it, wake); } : null;
  }
  /** 担当の印: ロゴのあるエージェントならそのロゴ、それ以外（人の名前など）は行の型にある人の形 */
  function fillOwner(p, it) {
    const name = it.assignee ?? '';
    p.owner.hidden = !name;
    p.owner.title = name;
    if (name) p.owner.setAttribute('aria-label', t('todo.row.owner', { name }));
    else p.owner.removeAttribute('aria-label');
    if (p.owner._who === name) return;
    p.owner._who = name;
    const agent = assigneeAgent(name);
    const logo = agent && o.logo ? o.logo(agent) : null;
    p.ownerLogo.firstChild?.remove();
    if (logo) p.ownerLogo.append(logo);
    p.owner.toggleAttribute('data-agent', Boolean(logo));
  }
  /** 項目を作った会話（今の会話と違い、開く口があるときだけ）。名前（無ければ既定の文言）と sessionId */
  function originOf(it) {
    const sessionId = it.origin?.sessionId;
    if (!sessionId || sessionId === conversationId || !o.openSession || o.isHere?.(sessionId)) return null;
    return { sessionId, label: o.sessionTitle?.(sessionId) || t('todo.page.openChat') };
  }
  function openOrigin(sessionId) { closePage(); close(); o.openSession(sessionId); }
  function fillFoot(p, it) {
    fillOwner(p, it);
    p.issue.hidden = !it.taskIssue;
    // i18n-dynamic: todo.taskIssue.
    p.issue.textContent = it.taskIssue ? t(`todo.taskIssue.${it.taskIssue}`) : '';
    const wake = it.followUp?.type === 'wake' ? it.followUp : null;
    const pending = wake?.status === 'pending';
    const botScopeNow = botScope(S.session);
    const showBotTurn = botScopeNow && it.status !== 'done' && !pending;
    p.ask.hidden = !it.humanWaiting || it.status === 'done' || (botScopeNow && !showBotTurn);
    p.ask.disabled = !o.answer;
    p.task.hidden = !it.taskId || (botScopeNow && (!showBotTurn || it.humanWaiting));
    const taskLabel = botScopeNow ? t('todo.turn.child') : t('todo.child');
    p.task.setAttribute('aria-label', taskLabel); p.task.title = taskLabel;
    const ownTurn = showBotTurn && !it.humanWaiting && !it.taskId;
    p.turn.hidden = !ownTurn;
    p.turn.textContent = ownTurn ? t('todo.turn.self') : '';
    p.wake.hidden = !wake;
    const opened = pending && wakeAction?.id === it.id;
    const confirming = opened && wakeAction.step === 'confirm';
    p.wakeActions.hidden = !pending;
    p.wakeActions.setAttribute('aria-expanded', String(opened));
    p.wakeMenu.hidden = !opened;
    p.wakeCancel.hidden = !opened || confirming;
    if (wake) {
      const date = new Date(wake.firedAt ?? wake.at);
      const when = date.toLocaleString(document.documentElement.lang || undefined,
        { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      p.wakeTime.hidden = p.wakeIcon.hidden = !pending;
      p.wakeText.hidden = pending && !botScopeNow;
      if (pending) {
        p.wakeTime.dateTime = date.toISOString();
        p.wakeTime.textContent = when;
      }
      if (wake.status === 'cancelled') p.wakeText.textContent = t('todo.wake.cancelled');
      else if (wake.status === 'fired') p.wakeText.textContent = t('todo.wake.fired', { time: when });
      else if (wake.status === 'dropped') p.wakeText.textContent = t('todo.wake.dropped');
      else p.wakeText.textContent = t('todo.wake.waiting');
      p.wakeActions.setAttribute('aria-label', t('todo.wake.actions'));
      p.wakeActions.title = t('todo.wake.actions');
      p.wakeActions.onclick = (event) => { event.stopPropagation(); showWakeAction(it.id, opened ? null : 'menu'); };
      p.wakeCancel.textContent = t('todo.wake.cancel');
      p.wakeCancel.onclick = (event) => { event.stopPropagation(); showWakeAction(it.id, 'confirm'); };
    }
    paintWakeConfirm(p, it, wake, confirming);
    // bot の ToDo: 項目を作ったスレッドが今のスレッドと違うときだけ、その名前を出す（押すとそのスレッドへ。「子の会話 ↗」と同じ形）
    const origin = botScopeNow ? originOf(it) : null;
    p.origin.hidden = !origin;
    p.origin.textContent = origin ? `${origin.label} ↗` : '';
    if (origin) p.origin.title = origin.label; else p.origin.removeAttribute('title');
    p.meta.hidden = !(it.taskIssue || wake || ownTurn || origin);
    const n = it.links.length, b = badges.get(it.id), bt = b?.text ?? '';
    p.by.hidden = !bt; p.byText.textContent = bt; p.by.title = bt;
    if (bt) p.by.setAttribute('aria-label', bt); else p.by.removeAttribute('aria-label');
    if (b && p.byLogo._be !== b.backend) { p.byLogo._be = b.backend; p.byLogo.replaceChildren(...(b.backend && o.logo ? [o.logo(b.backend)] : [])); }
    p.badge.hidden = !n; p.badgeN.textContent = n > 99 ? '99+' : String(n);
  }
  function itemHeight(it, W, flow) {
    meas.style.width = `${W}px`; meas._p.title.textContent = todoTitle(it); fillFoot(meas._p, it);
    return flow ? meas.offsetHeight : Math.max(K().ROW, meas.offsetHeight);
  }
  const gapNow = () => (edit ? K().EGAP : K().GAP);
  const layout = (W, flow) => {
    const height = (it, width) => itemHeight(it, width, flow);
    if (flow) return layoutFlow(S.items, afterMap(S.items), W, K(), height, S.expand);
    // 編集の間は畳まない（並べ替えのつかむ位置と、メニューの上へ・下へが全件の並びを前提にしている）
    const k = K();
    return layoutList(S.items, W, height, gapNow(), S.hasDependencies ? deps() : undefined, { fold: !edit, expand: S.expand, SW: k.SW, SH: k.SH });
  };
  function setRect(node, r) {
    node._r = r;
    node.style.transform = `translate(${r.x}px,${r.y}px)`;
    node.style.width = `${r.w}px`; node.style.height = `${r.h}px`;
    node.style.opacity = r.o < 1 ? String(r.o) : '';
  }
  const canvasW = () => (Wover != null ? Wover : body.clientWidth - 16);

  /* ---- 線 ---- */
  function edgePath(e) {
    const rect = id => (stackEls.get(id) ?? els.get(id))?._r;
    const ra = rect(e.a), rb = rect(e.b);
    if (!ra || !rb) return '';
    const inlet = e.inlet * Math.min(1, (rb.w - 24) / (S.L.R.get(e.b).w - 24));
    const p0 = { x: ra.x + ra.w / 2, y: ra.y + ra.h }, pn = { x: rb.x + rb.w / 2 + inlet, y: rb.y - 1 };
    const pts = [p0, ...e.via, pn];
    let d = `M${p0.x} ${p0.y}`;
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], my = (a.y + b.y) / 2; d += `C${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y}`; }
    if (pn.y - p0.y > 9) d += `M${pn.x - 3.5} ${pn.y - 5}L${pn.x} ${pn.y}L${pn.x + 3.5} ${pn.y - 5}`;
    return d;
  }
  function drawEdges() { if (!S.L) return; for (const e of S.L.E) edgeEls.get(e.key)?.setAttribute('d', edgePath(e)); }
  function syncEdges(E) {
    const keep = new Set(E.map(e => e.key));
    for (const [key, edge] of edges) {
      if (keep.has(key) || edge.leaving) continue;
      edge.leaving = true;
      setTimeout(() => {
        if (edges.get(key) !== edge || !edge.leaving) return;
        edges.delete(key);
        drawGraph([...edges.values()]);
      }, 140);
    }
    for (const e of E) edges.set(e.key, { key: e.key, dashed: !S.L.stacks.has(e.a) && byId(e.a)?.status !== 'done' });
    drawGraph([...edges.values()]);
  }

  /* ---- 見ている場所（つかんで動かす・拡大縮小）---- */
  const liveVp = () => ({ w: body.clientWidth, h: body.clientHeight });
  function clampV(v, vp) {
    const z = clamp(v.z, ZMIN, ZMAX), B = S.L.B;
    const rng = (c0, c1, a0, a1) => (c1 - c0 <= a1 - a0 ? [a0 - c0, a1 - c1] : [a1 - c1, a0 - c0]);
    const [xl, xh] = rng(OX + B.x0 * z, OX + B.x1 * z, MX, vp.w - MX), [yl, yh] = rng(OY + B.y0 * z, OY + B.y1 * z, OY, vp.h - MB());
    return { x: clamp(v.x, xl, xh), y: clamp(v.y, yl, yh), z };
  }
  function viewportV(vp, fit = false) {
    const target = flowViewport(S.L.B, vp.w - 2 * MX, vp.h - OY - MB(), ZMIN, fit);
    target.x += MX - OX;
    return fit ? target : clampV(target, vp);
  }
  function targetV(vp, base) {
    if (!flowView()) return { x: 0, y: 0, z: 1 };
    if (V.mode === 'fit') return viewportV(vp, true);
    if (V.mode === 'home') return viewportV(vp);
    return clampV(base, vp);
  }
  function reflowV({ view: base, layout: from, width, height }, to) {
    // 幅に合わせて並べ直すとき、見ていた中心に最も近いカードを基準にする。
    const x = ((width + 16) / 2 - OX - base.x) / base.z;
    const y = (height / 2 - OY - base.y) / base.z;
    let nearest = Infinity, dx = 0, dy = 0;
    for (const [id, a] of from.R) {
      const b = to.R.get(id);
      if (!a.o || !b?.o) continue;
      const ax = a.x + a.w / 2, ay = a.y + a.h / 2;
      const distance = Math.hypot(ax - x, ay - y);
      if (distance >= nearest) continue;
      nearest = distance;
      dx = ax - b.x - b.w / 2;
      dy = ay - b.y - b.h / 2;
    }
    return { x: base.x + dx * base.z, y: base.y + dy * base.z, z: base.z };
  }
  function applyV() {
    const id = Math.abs(V.x) < 0.01 && Math.abs(V.y) < 0.01 && Math.abs(V.z - 1) < 0.0001;
    canvas.style.transform = id ? '' : `translate(${Math.round(V.x * 2) / 2}px,${Math.round(V.y * 2) / 2}px) scale(${V.z})`;
    zIn.setAttribute('aria-disabled', V.z >= ZMAX - 0.001 ? 'true' : 'false');
    zOut.setAttribute('aria-disabled', V.z <= ZMIN + 0.001 ? 'true' : 'false');
    updateMap();
  }
  function stopV() { drive = false; if (vtw) { tweens.delete(vtw); vtw = null; } Vgoal = null; }
  function setV(T, mode) { stopV(); const c = clampV(T, liveVp()); V.mode = mode; V.x = c.x; V.y = c.y; V.z = c.z; applyV(); }
  function animV(T, how, mode) {
    stopV(); V.mode = mode;
    const V0 = { x: V.x, y: V.y, z: V.z };
    Vgoal = T;
    vtw = run(how, (p) => { V.x = lerp(V0.x, T.x, p); V.y = lerp(V0.y, T.y, p); V.z = lerp(V0.z, T.z, p); applyV(); }, () => { vtw = null; Vgoal = null; });
    if (!vtw) Vgoal = null;
  }
  const zoomAt = (b, px, py, z1) => { z1 = clamp(z1, ZMIN, ZMAX); const cx = (px - OX - b.x) / b.z, cy = (py - OY - b.y) / b.z; return { x: px - OX - cx * z1, y: py - OY - cy * z1, z: z1 }; };
  function zoomBy(f) { const vp = liveVp(), b = Vgoal || V; animV(clampV(zoomAt(b, vp.w / 2, (vp.h - MB()) / 2, b.z * f), vp), spr().snappy, 'user'); }
  function panBy(dx, dy) { const b = Vgoal || V; animV(clampV({ x: b.x + dx, y: b.y + dy, z: b.z }, liveVp()), spr().snappy, 'user'); }
  function fitNow() { animV(viewportV(liveVp(), true), spr().smooth, 'fit'); }
  zIn.onclick = () => { if (zIn.getAttribute('aria-disabled') !== 'true') zoomBy(1.25); };
  zOut.onclick = () => { if (zOut.getAttribute('aria-disabled') !== 'true') zoomBy(0.8); };
  zFit.onclick = fitNow;

  /* 位置の手がかり: 全体が収まっていない間だけ、下端の帯の左に出す。出ている間は帯が高くなり、中身はその上までに収める */
  function buildMap() {
    mapBox = null;
    const L = S.L;
    if (!L || !flowView()) { setMapOn(false); drawMap(); return; }
    const k = K(), B = L.B, pd = 10, vw = B.x1 - B.x0 + 2 * pd, vh = B.y1 - B.y0 + 2 * pd, s = Math.min(k.MAPW / vw, k.MAPH / vh);
    const rects = [];
    for (const it of S.items) {
      const r = L.R.get(it.id);
      if (r && r.o !== 0) rects.push({ ...r, className: it.status === 'doing' ? 'mb doing' : 'mb' });
    }
    for (const id of L.stacks.keys()) rects.push({ ...L.R.get(id), className: 'mb' });
    drawMap({ width: vw * s, height: vh * s, viewBox: `${B.x0 - pd} ${B.y0 - pd} ${vw} ${vh}`, rects });
    mapBox = { x: B.x0 - pd, y: B.y0 - pd, s };
  }
  function setMapOn(on) {
    if (mapOn === on) return;
    mapOn = on;
    mapEl.classList.toggle('on', on);
    root.style.setProperty('--td-mb', `${MB()}px`);
  }
  function updateMap() {
    if (!mapBox || !flowView()) { setMapOn(false); return; }
    const vp = liveVp(), B = S.L.B, x0 = (-OX - V.x) / V.z, x1 = (vp.w - OX - V.x) / V.z, y0 = (-OY - V.y) / V.z, y1 = (vp.h - MB() - OY - V.y) / V.z;
    const all = x0 <= B.x0 + 2 && x1 >= B.x1 - 2 && y0 <= B.y0 + 2 && y1 >= B.y1 - 2;
    // 手がかりを出すと帯が高くなって見える範囲が狭まるので、出すかどうかは帯の低いときの範囲で決める（行ったり来たりしない）
    const y1low = (vp.h - K().MB - OY - V.y) / V.z;
    const fits = x0 <= B.x0 + 2 && x1 >= B.x1 - 2 && y0 <= B.y0 + 2 && y1low >= B.y1 - 2;
    setMapOn(!fits && vp.w > 0);
    const mv = mapEl.querySelector('.mv');
    if (!mv) return;
    void all;
    mv.setAttribute('x', x0); mv.setAttribute('y', y0); mv.setAttribute('width', Math.max(0, x1 - x0)); mv.setAttribute('height', Math.max(0, y1 - y0));
  }
  mapEl.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!mapBox) return;
    const go = (ev) => {
      const r = mapEl.firstChild.getBoundingClientRect(), vp = liveVp(), cx = mapBox.x + (ev.clientX - r.left) / mapBox.s, cy = mapBox.y + (ev.clientY - r.top) / mapBox.s;
      setV({ x: vp.w / 2 - OX - cx * V.z, y: (vp.h - MB()) / 2 - OY - cy * V.z, z: V.z }, 'user');
    };
    const up = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
    go(e); addEventListener('pointermove', go); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
  body.addEventListener('wheel', (e) => {
    if (!flowView()) return;
    e.preventDefault();
    const r = body.getBoundingClientRect(), dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    setV(zoomAt(V, e.clientX - r.left, e.clientY - r.top, V.z * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018))), 'user');
  }, { passive: false });
  body.addEventListener('scroll', () => {   // フォーカスで中身が送られたら、移動に置き換える
    if (!flowView() || (!body.scrollTop && !body.scrollLeft)) return;
    const T = { x: V.x - body.scrollLeft, y: V.y - body.scrollTop, z: V.z };
    body.scrollTop = 0; body.scrollLeft = 0; setV(T, 'user');
  });
  const ptrs = new Map();
  let pan = null, pinch = null;
  const bodyPt = (x, y) => { const r = body.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
  function ptrMove(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size >= 2 && pinch) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = bodyPt((a.x + b.x) / 2, (a.y + b.y) / 2), z = clamp(pinch.z * d / pinch.d, ZMIN, ZMAX);
      setV({ x: m.x - OX - pinch.cx * z, y: m.y - OY - pinch.cy * z, z }, 'user');
      if (pan) pan.moved = true;
      return;
    }
    if (!pan || e.pointerId !== pan.id) return;
    const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
    if (!pan.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      pan.moved = true; root.dataset.pan = 'on'; document.documentElement.style.userSelect = 'none'; getSelection()?.removeAllRanges(); closeMenu(); stopV();
    }
    const c = clampV({ x: pan.vx + dx, y: pan.vy + dy, z: V.z }, liveVp());
    if (c.x !== V.x || c.y !== V.y) { V.mode = 'user'; V.x = c.x; V.y = c.y; applyV(); }
  }
  function ptrUp(e) {
    if (!ptrs.delete(e.pointerId)) return;
    if (ptrs.size === 1 && pinch) { pinch = null; const [id, p] = [...ptrs.entries()][0]; pan = { id, x0: p.x, y0: p.y, vx: V.x, vy: V.y, moved: true }; return; }
    if (ptrs.size) return;
    removeEventListener('pointermove', ptrMove); removeEventListener('pointerup', ptrUp); removeEventListener('pointercancel', ptrUp);
    if (pan?.moved) { skipClick = true; setTimeout(() => { skipClick = false; }, 60); }
    pan = null; pinch = null; delete root.dataset.pan; document.documentElement.style.userSelect = '';
  }
  body.addEventListener('pointerdown', (e) => {
    if (!flowView() || e.target.closest('input') || (edit && e.target.closest('.td-port'))) return;
    if (e.pointerType === 'mouse' && e.button > 1) return;
    if (e.pointerType === 'mouse' && !e.target.closest('input,button,[role=button]')) body.focus({ preventScroll: true });
    if (!ptrs.size) { addEventListener('pointermove', ptrMove); addEventListener('pointerup', ptrUp); addEventListener('pointercancel', ptrUp); }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) pan = { id: e.pointerId, x0: e.clientX, y0: e.clientY, vx: V.x, vy: V.y, moved: false };
    else if (ptrs.size === 2) {
      stopV();
      const [a, b] = [...ptrs.values()], m = bodyPt((a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), z: V.z, cx: (m.x - OX - V.x) / V.z, cy: (m.y - OY - V.y) / V.z };
    }
  });
  body.addEventListener('mousedown', (e) => { if (!e.target.closest('input') && (flowView() || (edit && e.target.closest('.td-item')))) e.preventDefault(); });
  root.addEventListener('click', (e) => { if (skipClick) { skipClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
  stage.addEventListener('keydown', (e) => {
    if (!flowView() || e.target.closest('input') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowLeft') panBy(48, 0);
    else if (k === 'ArrowRight') panBy(-48, 0);
    else if (k === 'ArrowUp') panBy(0, 48);
    else if (k === 'ArrowDown') panBy(0, -48);
    else if (k === '+' || k === '=' || k === ';') zoomBy(1.25);
    else if (k === '-') zoomBy(0.8);
    else if (k === '0') fitNow();
    else return;
    e.preventDefault();
  });

  /* ---- 描く ---- */
  let flowWidth = 0, flowHeight = 0;
  function apply(anim, how) {
    const fv = flowView(), now = fv ? 'flow' : linksView() ? 'links' : 'list';
    const wasFlow = root.dataset.view === 'flow';
    const previous = wasFlow
      ? { layout: S.L, width: flowWidth, height: flowHeight, mapOn, view: { ...V, ...Vgoal } }
      : flowCamera;
    // 成果物の表示はリストと同じ大きさ（覚える大きさもリストのもの）
    updateFloatingSize(fv ? 'flow' : 'list');
    if (root.dataset.view !== now) {
      if (wasFlow) flowCamera = S.items.length ? previous : null;
      V.mode = fv ? previous?.view.mode ?? 'home' : 'home';
      root.dataset.view = now; body.scrollTop = 0; body.scrollLeft = 0;
      if (fv) {
        body.tabIndex = 0; body.setAttribute('role', 'group'); body.setAttribute('aria-label', t('todo.flowLabel'));
        if (previous?.mapOn) setMapOn(true);
      }
      else { body.removeAttribute('tabindex'); body.removeAttribute('role'); body.removeAttribute('aria-label'); }
    }
    root.dataset.drag = !S.hasDependencies && !fv ? 'on' : 'off';
    root.style.setProperty('--td-mb', `${MB()}px`);
    const W = canvasW();
    if (W <= 0) return;
    const L = layout(W, fv);
    let viewTarget = Vgoal || V;
    if (fv) {
      if (previous && V.mode === 'user') {
        viewTarget = previous.view;
        if (previous.layout && previous.width !== W) viewTarget = reflowV(previous, L);
      }
      flowWidth = W;
    }
    S.L = L;
    const moves = [];
    for (const it of S.items) {
      const to = L.R.get(it.id);
      if (!to) continue;
      // 畳んだ項目には要素を作らない（完了が数百件でも、要素と描き直しは見える行の数で済む）
      let node = els.get(it.id);
      if (!node) { if (to.o === 0) continue; node = addNode(it); }
      node.classList.toggle('gone', to.o === 0);
      node.inert = to.o === 0;
      node.classList.toggle('td-indented', !fv && to.w < Math.min(W, 640));
      if (node._drag) continue;
      moves.push([node, node._r || { ...to, y: to.y + 12, o: 0 }, to]);
    }
    for (const [id, count] of L.stacks) {
      let stackEl = stackEls.get(id);
      if (!stackEl) {
        const stackHost = el('div', 'support-host');
        const view = o.mountStack(stackHost, () => { S.expand = true; refresh(); });
        stackEl = view.render(t('todo.stack', { n: count }), statusLabel('done'));
        stackEl._stack = { host: stackHost, view };
        canvas.append(stackHost);
        stackEls.set(id, stackEl);
      } else stackEl._stack.view.render(t('todo.stack', { n: count }), statusLabel('done'));
      const to = L.R.get(id);
      moves.push([stackEl, stackEl._r || { ...to, o: 0 }, to]);
      stackEl._dead = false;
    }
    for (const [id, node] of stackEls) if (!L.stacks.has(id)) {
      node._dead = true;
      moves.push([node, node._r, { ...node._r, o: 0 }]);
    }
    foldBtn.hidden = linksView() || !(S.expand && L.canFold);
    syncEdges(L.E); highlightIncoming(); buildMap();
    const h0 = canvas._h == null ? L.H : canvas._h, w0 = canvas._w == null ? L.CW : canvas._w;
    if (tw) tweens.delete(tw);
    stopV(); drive = true;
    const V0 = { x: V.x, y: V.y, z: V.z };
    tw = run(anim === false ? null : (how || spr().smooth), (p) => {
      for (const [node, f, to] of moves) setRect(node, { x: lerp(f.x, to.x, p), y: lerp(f.y, to.y, p), w: lerp(f.w, to.w, p), h: lerp(f.h, to.h, p), o: lerp(f.o, to.o, p) });
      canvas._h = lerp(h0, L.H, p); canvas._w = lerp(w0, L.CW, p);
      canvas.style.height = `${canvas._h}px`; canvas.style.width = `${canvas._w}px`;
      svg.setAttribute('width', canvas._w); svg.setAttribute('height', canvas._h);
      drawEdges();
      if (drive) { const T = targetV(liveVp(), viewTarget); V.x = lerp(V0.x, T.x, p); V.y = lerp(V0.y, T.y, p); V.z = lerp(V0.z, T.z, p); }
      applyV();
      if (fv) flowHeight = body.clientHeight - MB();
    }, () => {
      tw = null;
      for (const [id, node] of stackEls) if (node._dead) { removeStack(node); stackEls.delete(id); }
      // 畳み終えた項目の要素は外す（開くときに作り直す）
      for (const [id, node] of els) if (node.inert && !node._drag && node.classList.contains('gone')) { els.delete(id); node._unmount(); node.remove(); }
    });
  }
  function removeStack(node) {
    node._stack.view.remove();
    node._stack.host.remove();
  }
  function paint(it) {
    const node = els.get(it.id), p = node._p, kind = kindOf(it, S.hasDependencies);
    if (node.dataset.kind !== kind) {
      node.classList.toggle('just', kind === 'done' && !!node.dataset.kind);
      node.dataset.kind = kind; setMark(p.mark, kind);
    }
    p.mark.setAttribute('aria-checked', it.status === 'done' ? 'true' : 'false');
    const title = todoTitle(it);
    p.mark.setAttribute('aria-label', t('todo.markLabel', { text: title, status: statusLabel(kind) }));
    p.mark.title = statusLabel(kind);
    if (edit) p.mark.removeAttribute('aria-disabled'); else p.mark.setAttribute('aria-disabled', 'true');
    p.mark.tabIndex = edit ? 0 : -1;
    if (p.title.textContent !== title) p.title.textContent = title;
    p.open.setAttribute('aria-expanded', String(page?.id === it.id));
    fillFoot(p, it);
    const lab = t('todo.links.count', { n: it.links.length });
    p.badge.title = lab; p.badge.setAttribute('aria-label', lab);
  }
  function stats(items = S.items) { return { done: items.filter((i) => i.status === 'done').length, n: items.length }; }
  const entryUnseen = () => S.session === conversationId ? unseen.size : kept.get(conversationId)?.unseen.size ?? 0;
  function entryLabel() {
    const st = conversationStats;
    const base = st.n ? t('todo.entryCount', { done: st.done, total: st.n }) : t('todo.entry');
    // 点だけでは読み上げに伝わらない。閉じている間の AI の変更は名前にも足す
    return entryUnseen() && !isOpen ? `${base} · ${t('todo.unseen')}` : base;
  }
  function addNode(it) {
    const node = itemEl('td-item'); node.setAttribute('role', 'listitem'); node.dataset.id = it.id; canvas.append(node); els.set(it.id, node);
    paint(it);
    return node;
  }
  function refresh(anim, how) {
    // 要素は描くとき（apply）に、見える項目の分だけ作る。ここでは今ある要素を塗り直すだけ
    const ids = new Set();
    for (const it of S.items) { ids.add(it.id); if (els.has(it.id)) paint(it); }
    for (const [id, node] of els) if (!ids.has(id)) { els.delete(id); node.style.transition = 'opacity 120ms'; node.style.opacity = '0'; node.style.pointerEvents = 'none'; setTimeout(() => { node._unmount(); node.remove(); }, 130); }
    const st = stats();
    const unavailable = listScope(S.session) && S.rev < 0;
    countEl.textContent = !boardActive && st.n ? `${st.done}/${st.n}` : '';
    emptyEl.hidden = st.n > 0;
    seg.hidden = boardActive || st.n === 0;
    editBtn.hidden = boardActive || unavailable;
    body.hidden = unavailable;
    nativeStatus.hidden = !unavailable;
    const current = flowView() ? 'flow' : linksView() ? 'links' : 'list';
    for (const b of seg.children) { const on = b.dataset.v === current; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    if (isOpen) apply(anim, how);
    drawArtifacts();
    paintDot();
    if (page) renderPage();
  }
  /** 成果物の表示: 成果物のある項目ごとに、頭（押すとリストでその項目を光らせる）と成果物の行。畳んだ完了の項目の分も出す */
  function drawArtifacts() {
    if (!isOpen || boardActive || !linksView()) {
      if (artsShown) { renderArtifacts(null); artsShown = false; }
      artsMissing.clear(); artsChecked = null;
      return;
    }
    const groups = S.items.filter(it => it.links.length).map(it => {
      const kind = kindOf(it, S.hasDependencies);
      return { id: it.id, title: todoTitle(it), mark: kind, markLabel: statusLabel(kind), reveal: () => reveal(it.id),
        links: it.links.map(l => linkView(l, artsMissing.has(l.id), false)) };
    });
    renderArtifacts({ label: t('todo.links.title'), show: t('todo.links.show'), empty: t('todo.links.empty'), groups });
    artsShown = true;
    if (artsChecked !== S.session) { artsChecked = S.session; void checkArtifactLinks(); }
  }
  /** ファイル・フォルダーの成果物が今もあるかを読み、無いものを「見つかりません」にする（成果物の表示を開いたときに 1 回） */
  async function checkArtifactLinks() {
    const sid = S.session;
    const items = S.items.filter(it => it.links.some(l => l.kind !== 'url'));
    const outs = await Promise.all(items.map(it => nativeCall('checkLinks', sid, { id: it.id }).catch(() => null)));
    if (S.session !== sid || artsChecked !== sid) return;
    let changed = false;
    for (const out of outs) for (const x of out?.links ?? []) if (!x.exists && !artsMissing.has(x.id)) { artsMissing.add(x.id); changed = true; }
    if (changed) drawArtifacts();
  }
  function flash(id) {
    if (!byId(id)) return;
    if (!isOpen || boardActive || root.offsetWidth === 0) { unseen.add(id); return; }
    const node = els.get(id);
    if (!node) return; // 畳まれている
    node.classList.remove('flash'); void node.offsetWidth; node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1250);
  }

  /* ---- 書く: todos.* を ifRev 付きで呼び、返った一覧を映す ---- */
  function setItems(list, rev) {
    cancelReorder?.(false);
    cancelLink?.();
    if (wakeAction && !list.some(it => it.id === wakeAction.id && it.followUp?.status === 'pending')) {
      const row = els.get(wakeAction.id)?._p;
      if (row?.wakeMenu.contains(document.activeElement) || row?.wakeActions === document.activeElement) closeBtn.focus({ preventScroll: true });
      wakeAction = null;
    }
    S.items = [...list].sort((a, b) => a.order - b.order);
    S.rev = rev;
    if (S.session === conversationId) updateConversationStats(S.items, rev);
    if (!S.items.length) S.view = 'auto';
    S.hasDependencies = hasFlowDependencies(S.items);
    S.autoFlow = isFlowGraph(S.items);
    const ids = new Set(S.items.map(it => it.id));
    for (const id of [...badges.keys()]) if (!ids.has(id)) badges.delete(id);
    for (const id of [...unseen]) if (!ids.has(id)) unseen.delete(id);
  }
  async function send(op, args, touched = []) {
    const sid = S.session, rev = S.rev;
    if (!sid || busy.has(sid)) return null;
    busy.add(sid);
    try {
      const out = await nativeCall(op.split('.')[1], sid, { ...args, ifRev: rev });
      if (S.session !== sid || !out?.items) return out;
      for (const id of touched) badges.delete(id);
      if (out.rev > S.rev) setItems(out.items, out.rev);
      return out;
    } catch (e) {
      if (S.session !== sid) return null;
      if (e?.code === 'TODO_CONFLICT') o.notify?.(t('todo.conflict'));
      else o.notify?.(t('todo.failed'));
      await reload();
      return null;
    } finally { busy.delete(sid); }
  }
  async function reload() {
    const sid = S.session;
    if (!sid) return;
    const token = ++S.loading;
    try {
      const out = await nativeCall('list', sid);
      if (S.session !== sid || token !== S.loading || !out?.items || out.rev < S.rev) return;
      setItems(out.items, out.rev);
      refresh(isOpen ? undefined : false);
      if (isOpen && !boardActive) flashUnseen();
      if (peekTodoReveal()) tryReveal();
      return true;
    } catch {
      if (S.session === sid && token === S.loading && listScope(sid)) {
        nativeStatus.textContent = t('todoTabs.listFailed');
        refresh(false);
      }
      return false;
    }
  }
  async function setStatus(it, status) { await send('todos.update', { items: [{ id: it.id, status }] }, [it.id]); refresh(); }
  async function renameItem(it, title) { await send('todos.update', { items: [{ id: it.id, title }] }, [it.id]); refresh(true, spr().snappy); }
  /** 本文を書き換える。題を付けていない項目は、今見えている題を一緒に保存する（本文を変えても題が変わらない） */
  async function setBody(it, text) {
    await send('todos.update', { items: [{ id: it.id, text, ...(it.title ? {} : { title: todoTitle(it) }) }] }, [it.id]);
    refresh(true, spr().snappy);
  }
  async function addItem(title) {
    const after = S.hasDependencies ? leaves(S.items, afterMap(S.items)) : undefined;
    await send('todos.add', { items: [{ title, ...(after ? { after } : {}) }] });
    refresh(true, spr().snappy);
  }
  /** 並びと依存を組み替えた結果を送る */
  async function sendGraph(nextDeps, items = S.items, touched = []) {
    const { order, after } = normalizeAfter(items, nextDeps);
    const changes = changesFor(items, order, after);
    if (!changes.length) return true;
    return Boolean(await send('todos.update', { items: changes }, touched));
  }
  async function removeItem(it) {
    // 消す項目を待っていた項目は、消す項目が待っていた項目を待つようにつなぎ直す。
    // つなぎ直しは押した時の並びで決め、消すのと同じ 1 回の todos.remove（同じ会話・同じ版）で送る
    let items;
    if (S.hasDependencies) {
      const d = deps(), rest = S.items.filter((x) => x.id !== it.id), next = new Map();
      for (const x of rest) { const own = d.get(x.id) ?? []; next.set(x.id, own.includes(it.id) ? [...new Set([...own.filter((y) => y !== it.id), ...(d.get(it.id) ?? [])])] : own); }
      const { order, after } = normalizeAfter(rest, next);
      items = changesFor(rest, order, after);
    }
    await send('todos.remove', { ids: [it.id], ...(items?.length ? { items } : {}) });
    refresh();
  }
  async function toggleDep(it, other) {
    const d = deps(), own = d.get(it.id) ?? [];
    d.set(it.id, own.includes(other.id) ? own.filter((x) => x !== other.id) : [...own, other.id]);
    await sendGraph(d, S.items, [it.id]);
    refresh();
  }
  async function moveTo(it, beforeId) {
    // リストの並べ替え。依存が 1 本道として残っていれば外す（並びが先に終える順になる）
    const changes = [{ id: it.id, before: beforeId ?? null }];
    for (const x of S.items) if (x.after?.length) { const c = x.id === it.id ? changes[0] : (changes[changes.push({ id: x.id }) - 1]); c.after = []; }
    await send('todos.update', { items: changes });
    refresh(true, spr().snappy);
  }

  /* ---- 閲覧と編集 ---- */
  function setEditWidth() {
    const pad = narrow.matches ? 26 : 22;
    editBtn.style.setProperty('--td-edit-w', `${Math.ceil(editLt.offsetWidth) + pad}px`);
  }
  function setEdit(v, focusAdd, anim) {
    v = !!v;
    if (edit === v) return;
    closeMenu(); edit = v;
    root.dataset.mode = v ? 'edit' : 'view'; addClip.inert = !v;
    const l = v ? t('todo.editEnd') : t('todo.edit');
    editBtn.setAttribute('aria-label', l); editBtn.title = l; editBtn.setAttribute('aria-pressed', v ? 'true' : 'false');
    if (v) setEditWidth();
    // 編集は行を直す。成果物の表示からはリストへ移る
    if (v && S.view === 'links') S.view = 'list';
    refresh(anim);
    if (v && focusAdd) addInput.focus({ preventScroll: true });
  }
  editBtn.onclick = () => setEdit(!edit);
  emptyAdd.onclick = () => setEdit(true, true);
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = addInput.value.trim();
    if (!v) return;
    addInput.value = '';
    await addItem(v);
    if (!flowView()) body.scrollTop = body.scrollHeight;
  });
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.view = b.dataset.v;
    if (S.view === 'links' && edit) setEdit(false); else refresh();
  });
  foldBtn.onclick = () => { S.expand = false; refresh(); };
  canvas.addEventListener('click', (e) => {
    const node = e.target.closest('.td-item');
    if (!node) return;
    const it = byId(node.dataset.id);
    if (!it) return;
    if (e.target.closest('.td-mark')) { if (edit) setStatus(it, it.status === 'done' ? 'todo' : 'done'); }
    else if (e.target.closest('.td-badge')) openLinks(it, node._p.badge);
    else if (e.target.closest('.td-child')) o.openTask?.(it.taskId);
    else if (e.target.closest('.td-ask')) answer(it);
    else if (e.target.closest('.td-origin')) { const from = originOf(it); if (from) openOrigin(from.sessionId); }
    // 印・つまみ・丸・予約の操作より外は、どこを押してもページを開く（並べ替えのドラッグの後の click は除く）
    else if (!skipClick && !e.target.closest('.td-grip,.td-port,.td-wake-actions,.td-wake-menu')) openPage(it);
  });

  function highlightIncoming() {
    const hovered = canvas.querySelector('.td-item:hover');
    const focused = document.activeElement?.closest('.td-item');
    for (const edge of S.L?.E ?? []) {
      edgeEls.get(edge.key)?.classList.toggle('highlight', edge.b === hovered?.dataset.id || edge.b === focused?.dataset.id);
    }
  }
  for (const event of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
    canvas.addEventListener(event, () => requestAnimationFrame(highlightIncoming));
  }

  /* 並べ替え（編集の状態のリストで、依存が無いとき。タッチは左のつまみだけ） */
  let cancelReorder = null, cancelLink = null;
  function startCanvasGesture(e) {
    const node = e.target.closest('.td-item');
    if (!node || e.button || busy.has(S.session)) return;
    if (flowView()) { if (edit && e.target.closest('.td-port')) startLink(e, node); return; }
    if (!edit || S.hasDependencies) return;
    // 題（ページを開くボタン）はマウスならつかんで並べ替えられる。ほかのボタンはつかまない
    if (!e.target.closest('.td-grip') && (e.pointerType !== 'mouse' || e.target.closest('button:not(.td-open),input'))) return;
    if (cancelReorder || !node._r) return;
    const it = byId(node.dataset.id), y0 = e.clientY, r0 = { ...node._r }, start = S.items.slice();
    let moved = false;
    const mv = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const dy = ev.clientY - y0;
      if (!moved && Math.abs(dy) < 4) return;
      if (!moved) { moved = true; node._drag = true; node.classList.add('drag'); closeMenu(); }
      setRect(node, { ...r0, y: clamp(r0.y + dy, -6, S.L.H - r0.h + 6) });
      const cy = node._r.y + node._r.h / 2, rest = S.items.filter((x) => x !== it);
      let idx = 0, acc = 0;
      for (const x of rest) { const h = S.L.R.get(x.id)?.h ?? K().ROW; if (cy > acc + h / 2) idx++; acc += h + gapNow(); }
      if (S.items.indexOf(it) !== idx) { rest.splice(idx, 0, it); S.items = rest; apply(true, spr().snappy); }
    };
    function finish(ev, repaint = true) {
      if (ev && ev.pointerId !== e.pointerId) return;
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      cancelReorder = null;
      if (!moved) return;
      node._drag = false; node.classList.remove('drag');
      skipClick = true; setTimeout(() => { skipClick = false; }, 60);
      if (ev?.type !== 'pointerup') { S.items = start; if (repaint) refresh(true, spr().snappy); return; }
      const i = S.items.indexOf(it), changed = S.items.some((x, k) => x.id !== start[k].id);
      if (changed) moveTo(it, S.items[i + 1]?.id ?? null); else refresh(true, spr().snappy);
    }
    const up = ev => finish(ev);
    cancelReorder = repaint => finish(null, repaint);
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
  /* 箱の丸から別の箱へドラッグして、依存を付ける */
  function startLink(e, node) {
    if (!linkPath || cancelLink) return;
    e.preventDefault(); e.stopPropagation();
    const src = byId(node.dataset.id), cr = () => canvas.getBoundingClientRect();
    const p = linkPath;
    p.classList.add('td-edge');
    root.dataset.link = 'on';
    const r = node._r, x0 = r.x + r.w / 2, y0 = r.y + r.h;
    let aim = null;
    const pick = (ev) => {
      const hit = document.elementFromPoint(ev.clientX, ev.clientY), n = hit?.closest('.td-item');
      if (!n || !canvas.contains(n) || n === node) return null;
      const it = byId(n.dataset.id), d = deps();
      return it && !reaches(src.id, it.id, d) && !(d.get(it.id) ?? []).includes(src.id) ? n : null;
    };
    const mv = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const c = cr();
      p.setAttribute('d', `M${x0} ${y0}L${(ev.clientX - c.left) / V.z} ${(ev.clientY - c.top) / V.z}`);
      const n = pick(ev);
      if (aim && aim !== n) aim.classList.remove('aim');
      aim = n;
      if (aim) aim.classList.add('aim');
    };
    const up = (ev) => {
      if (ev && ev.pointerId !== e.pointerId) return;
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      cancelLink = null;
      p.classList.remove('td-edge'); p.removeAttribute('d'); delete root.dataset.link;
      const n = ev?.type === 'pointerup' ? pick(ev) : null;
      if (aim) aim.classList.remove('aim');
      if (n) toggleDep(byId(n.dataset.id), src);
    };
    cancelLink = () => up();
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }

  /* ページの「…」・状態のメニューと、成果物の一覧。ページから開いたものはページ（dialog）の中に置く（外は押せない） */
  function closeMenu() {
    if (!menu) return;
    const previous = menu;
    menu = null;
    previous.view.close();
    previous.button?.setAttribute('aria-expanded', 'false');
    root.querySelectorAll('.td-badge[aria-expanded=true]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }
  function menuFor(key, button, inside) {
    const wasOpen = menu?.key === key;
    closeMenu();
    if (wasOpen) return null;
    const view = o.createMenu(inside ?? root, closeMenu);
    menu = { key, view, button };
    button.setAttribute('aria-expanded', 'true');
    return view;
  }
  function openMenu(it, btn, inside) {
    const view = menuFor(it.id, btn, inside);
    if (!view) return;
    // i18n-dynamic: todo.menu.
    const action = (key, run, options) => ({ label: t(`todo.menu.${key}`), run, ...options });
    const finish = run => () => { closeMenu(); run(); };
    const main = () => {
      const cur = byId(it.id) ?? it;
      const actions = [
        cur.status === 'todo' ? action('start', finish(() => setStatus(cur, 'doing')))
          : action('reopen', finish(() => setStatus(cur, 'todo'))),
        action('deps', () => sub(S.items.find(x => x.id !== it.id)?.id), { disabled: S.items.length < 2 }),
        action('links', finish(() => { if (btn.isConnected) openLinks(cur, btn, inside); })),
      ];
      if (!S.hasDependencies && !flowView()) {
        const i = S.items.findIndex(x => x.id === cur.id);
        actions.push(action('up', finish(() => moveTo(cur, S.items[i - 1].id)), { disabled: i === 0 }));
        actions.push(action('down', finish(() => moveTo(cur, S.items[i + 2]?.id ?? null)), { disabled: i === S.items.length - 1 }));
      }
      actions.push({ separator: true }, action('remove', finish(() => removeItem(cur)), { danger: true }));
      view.draw({ actions, focus: 'first' }, btn);
    };
    const sub = (focus, track) => {
      const d = deps();
      const actions = S.items.filter(x => x.id !== it.id).map(x => {
        const checked = (d.get(it.id) ?? []).includes(x.id);
        return { label: todoTitle(x), key: x.id, checked, disabled: !checked && reaches(x.id, it.id, d), run: async () => {
          const cur = byId(it.id);
          if (!cur) return closeMenu();
          await toggleDep(cur, x);
          if (menu?.view === view) sub(x.id, true);
        } };
      });
      view.draw({ title: t('todo.menu.depsHead'), back: { label: t('todo.menu.back'), run: main }, actions, focus: focus ?? 'first', track }, btn);
    };
    main();
  }
  /** 成果物の一覧の 1 件（行の一覧とページで同じ形）。ページの中では右クリックのメニューを付けない（ページの外は押せない） */
  function linkView(l, gone, inPage) {
    const parts = linkParts(l);
    // 印と読み上げの種類だけ、プルリクエストを見分ける（開き方はもとの種類のまま）
    const kind = parts.kind ?? l.kind;
    return {
      id: l.id, kind, name: parts.name, where: gone ? t('todo.links.missing') : parts.where,
      title: l.url ?? l.path ?? '', missing: gone,
      label: t(gone ? 'todo.links.missingLabel' : 'todo.links.itemLabel', { kind: t(`todo.links.kind.${kind}`), name: parts.name }),
      // ファイル・フォルダーは Pleiad のページで開く（ToDo のページは閉じる）。URL はブラウザーなのでページは残す
      open: () => { closeMenu(); if (inPage && l.kind !== 'url') closePage(); o.openLink(l); },
      context: !inPage && l.kind !== 'url' && o.linkMenu ? (x, y) => o.linkMenu(x, y, l, gone) : undefined,
    };
  }
  async function openLinks(it, btn, inside) {
    const view = menuFor(`L${it.id}`, btn, inside);
    if (!view) return;
    const missing = new Set();
    // 外す・足すは、編集の状態か、その項目のページから開いたときだけ
    const writable = () => edit || (Boolean(inside) && page?.id === it.id);
    const draw = (focus) => {
      const cur = byId(it.id);
      if (!cur) return closeMenu();
      const links = cur.links.map(l => ({
        ...linkView(l, missing.has(l.id), Boolean(inside)),
        unlink: writable() ? async () => {
          await send('todos.update', { items: [{ id: cur.id, removeLinks: [l.id] }] }, [cur.id]);
          refresh(true, spr().snappy);
          if (menu?.view !== view) return;
          // 最後の 1 件を外すと数の印が消える。そのときは題のボタンに付け直す
          if (!btn.isConnected || !btn.offsetWidth) btn = els.get(cur.id)?._p.open ?? btn;
          btn.setAttribute('aria-expanded', 'true');
          draw();
        } : undefined,
      }));
      const add = writable() ? async value => {
        await send('todos.update', { items: [{ id: cur.id, addLinks: [linkInput(value)] }] }, [cur.id]);
        refresh(true, spr().snappy);
        if (menu?.view !== view) return;
        if (!inside) {
          btn.setAttribute('aria-expanded', 'false');
          btn = els.get(cur.id)?._p.badge ?? btn;
        }
        btn.setAttribute('aria-expanded', 'true');
        draw('link');
      } : undefined;
      view.draw({ title: t('todo.links.title'), unlinkLabel: t('todo.links.unlink'), addLabel: t('todo.links.add'), links, add, focus }, btn);
    };
    draw();
    if (it.links.some(l => l.kind !== 'url')) {
      try {
        const out = await nativeCall('checkLinks', S.session, { id: it.id });
        if (menu?.view !== view) return;
        for (const x of out?.links ?? []) if (!x.exists) missing.add(x.id);
        if (missing.size) draw();
      } catch { /* The open operation reports inaccessible files. */ }
    }
  }

  /* ---- 項目のページ（題・状態・担当・前後の作業・成果物・本文）。ワークスペースのページと同じ部品で、共通のダイアログに出す ---- */
  /** ◆: 人の返事を待つ項目に、会話の入力欄で答える（パネルとページは閉じる） */
  function answer(it) {
    if (!o.answer) return;
    closePage();
    close();
    o.answer(it);
  }
  function openPage(it) {
    if (!it) return;
    closeMenu();
    if (page) { page.id = it.id; page.missing = new Set(); }
    else { page = { id: it.id, view: o.mountPage(), missing: new Set() }; pageReturn = it.id; }
    renderPage();
    for (const x of S.items) if (els.has(x.id)) paint(x);
    void checkPageLinks(it);
  }
  function closePage() {
    if (!page) return;
    const { view } = page;
    page = null;
    closeMenu();
    view.close();
    for (const x of S.items) if (els.has(x.id)) paint(x);
  }
  /** ファイル・フォルダーの成果物が今もあるかを読み、無いものを「見つかりません」にする */
  async function checkPageLinks(it) {
    if (!it.links.some(l => l.kind !== 'url')) return;
    const at = page;
    try {
      const out = await nativeCall('checkLinks', S.session, { id: it.id });
      if (page !== at || page?.id !== it.id) return;
      for (const x of out?.links ?? []) if (!x.exists) page.missing.add(x.id);
      if (page.missing.size) renderPage();
    } catch { /* 開くときに読めないと伝える */ }
  }
  function renderPage() {
    const it = page && byId(page.id);
    if (!it) { closePage(); return; }
    page.view.render(pageView(it));
  }
  /** 状態のメニュー（未着手・進行中・完了。今の状態に印） */
  function openStatusMenu(it, btn) {
    const view = menuFor(`S${it.id}`, btn, page?.view.host() ?? undefined);
    if (!view) return;
    const actions = ['todo', 'doing', 'done'].map(status => ({
      label: statusLabel(status), mark: status, key: status, checked: it.status === status, radio: true,
      run: () => { closeMenu(); if (it.status !== status) void setStatus(it, status); },
    }));
    view.draw({ actions, focus: it.status }, btn);
  }
  function pageView(it) {
    const kind = kindOf(it, S.hasDependencies);
    const chip = x => {
      const k = kindOf(x, S.hasDependencies);
      return { id: x.id, title: todoTitle(x), kind: k, kindLabel: statusLabel(k), open: () => openPage(byId(x.id)) };
    };
    const prev = (afterMap(S.items).get(it.id) ?? []).map(byId).filter(Boolean).map(chip);
    const next = S.items.filter(x => x.after?.includes(it.id)).map(chip);
    const owner = it.assignee ? { name: it.assignee, logo: (() => {
      const agent = assigneeAgent(it.assignee);
      return agent && o.logo ? o.logo(agent) : null;
    })() } : undefined;
    const bot = botScope(S.session);
    // 作った会話: 会話の ToDo は今の会話なので出さない。bot・一覧の ToDo は作ったスレッドへ戻れるようにする
    const from = originOf(it);
    const origin = from ? { label: from.label, open: () => openOrigin(from.sessionId) } : undefined;
    const readOnly = listScope(S.session) && S.rev < 0;
    return {
      id: it.id, title: todoTitle(it), body: todoBody(it), kind, statusLabel: statusLabel(kind),
      owner,
      // 答える場所が無い面（bot のページ）では、欄は出したまま押せなくする
      human: Boolean(it.humanWaiting) && it.status !== 'done',
      answer: o.answer ? () => answer(it) : undefined,
      child: it.taskId && o.openTask ? { label: bot ? t('todo.turn.child') : t('todo.page.openChat'), open: () => { closePage(); o.openTask(it.taskId); } } : undefined,
      origin,
      prev, next,
      links: it.links.map(l => linkView(l, page.missing.has(l.id), true)),
      narrow: narrow.matches,
      readOnly,
      onMenu: btn => openMenu(it, btn, page?.view.host() ?? undefined),
      onStatus: btn => openStatusMenu(byId(it.id) ?? it, btn),
      onTitle: title => { const cur = byId(it.id); if (cur && title !== todoTitle(cur)) void renameItem(cur, title); },
      onBody: text => { const cur = byId(it.id); if (cur) void setBody(cur, text); },
      onClose: closePage,
      // 閉じた時に読む（page はもう null）。開いた行の題へ戻す
      opener: () => els.get(pageReturn)?._p.open ?? null,
    };
  }

  // 項目のページ（共通のダイアログ。束の中の別の dismissPopup が見る）が開いている間は、Esc と外の押下をページに任せる
  dismissPopup({ isOpen: () => isOpen && !page, surfaces: () => [root],
    opener: () => entry.offsetWidth ? entry : o.moreButton,
    close, outside: () => !isMax,
    escape: () => {
      if (tabs.closeChooser()) return false;
      if (wakeAction) { showWakeAction(wakeAction.id, wakeAction.step === 'confirm' ? 'menu' : null); return false; }
      if (edit) { setEdit(false); editBtn.focus({ preventScroll: true }); }
      else if (isMax) toggleMax();
      else return true;
      return false;
    } });

  /* ---- 枠: 開く・閉じる・大きく表示 ---- */
  const sizeKey = 'pleiad.sessionTodo.sizes';
  let sizes = {};
  try { sizes = JSON.parse(localStorage.getItem(sizeKey)) ?? {}; } catch { /* storage unavailable */ }
  const resizeHandles = new Map();
  const dimensionLimits = () => ({
    width: Math.max(1, host.clientWidth - 36),
    height: Math.max(1, host.clientHeight - header.offsetTop - header.offsetHeight - 12),
  });
  const minimum = { width: 360, height: 280 };
  const bounded = (axis, value, limits) => clamp(value, Math.min(minimum[axis], limits[axis]), limits[axis]);
  function updateFloatingSize(view) {
    const limits = dimensionLimits();
    const saved = sizes[view];
    const width = bounded('width', saved?.width ?? (view === 'flow' ? 480 : 360), limits);
    const height = bounded('height', saved?.height ?? 560, limits);
    root.style.setProperty('--td-width', `${width}px`);
    root.style.setProperty('--td-height', `${height}px`);
    for (const [axis, handle] of resizeHandles) {
      const current = axis === 'width' ? width : height;
      if (axis === 'both') {
        handle.setAttribute('aria-label', t('todo.resize.both', { width, height }));
      } else {
        handle.setAttribute('aria-valuemin', String(Math.min(minimum[axis], limits[axis])));
        handle.setAttribute('aria-valuemax', String(limits[axis]));
        handle.setAttribute('aria-valuenow', String(current));
      }
    }
  }
  function storeSize(view, size) {
    if (size) sizes[view] = size;
    else delete sizes[view];
    try { localStorage.setItem(sizeKey, JSON.stringify(sizes)); } catch { /* storage unavailable */ }
    apply(false);
  }
  for (const axis of ['width', 'height', 'both']) {
    const handle = el(axis === 'both' ? 'button' : 'div', `td-resize td-resize-${axis}`);
    if (axis === 'both') handle.type = 'button';
    else {
      handle.tabIndex = 0;
      handle.setAttribute('role', 'separator');
      handle.setAttribute('aria-orientation', axis === 'width' ? 'vertical' : 'horizontal');
      // i18n-dynamic: todo.resize.
      handle.setAttribute('aria-label', t(`todo.resize.${axis}`));
    }
    resizeHandles.set(axis, handle);
    root.append(handle);
    const view = () => flowView() ? 'flow' : 'list';
    handle.ondblclick = () => storeSize(view(), null);
    handle.onkeydown = e => {
      const step = e.shiftKey ? 48 : 16;
      const limits = dimensionLimits();
      const size = { width: root.offsetWidth, height: root.offsetHeight };
      if (e.key === 'Home') storeSize(view(), null);
      else if (axis !== 'height' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        size.width = bounded('width', size.width + (e.key === 'ArrowLeft' ? step : -step), limits);
        storeSize(view(), size);
      } else if (axis !== 'width' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        size.height = bounded('height', size.height + (e.key === 'ArrowDown' ? step : -step), limits);
        storeSize(view(), size);
      } else return;
      e.preventDefault();
    };
    handle.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      const mode = view();
      const start = { x: e.clientX, y: e.clientY, width: root.offsetWidth, height: root.offsetHeight };
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove = move => {
        if (move.pointerId !== e.pointerId || isMax || narrow.matches || mode !== view()) return;
        const dx = start.x - move.clientX, dy = move.clientY - start.y;
        if (Math.hypot(axis === 'height' ? 0 : dx, axis === 'width' ? 0 : dy) < 4 && !handle.classList.contains('resizing')) return;
        handle.classList.add('resizing');
        const limits = dimensionLimits();
        storeSize(mode, {
          width: bounded('width', start.width + (axis === 'height' ? 0 : dx), limits),
          height: bounded('height', start.height + (axis === 'width' ? 0 : dy), limits),
        });
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        handle.classList.remove('resizing');
      };
    };
  }

  const placeTop = () => { root.style.setProperty('--td-top', `${header.offsetTop + header.offsetHeight}px`); };
  const setFrame = (r) => { root.classList.add('free'); root.style.left = `${r.l}px`; root.style.top = `${r.t}px`; root.style.width = `${r.w}px`; root.style.height = `${r.h}px`; };
  const clearFrame = () => { root.classList.remove('free'); root.style.left = root.style.top = root.style.width = root.style.height = ''; };
  function setMaxButton() {
    maxBtn.innerHTML = isMax ? collapseIcon : expandIcon;
    const l = isMax ? t('todo.restore') : t('todo.max');
    maxBtn.title = l; maxBtn.setAttribute('aria-label', l);
  }
  setMaxButton();
  function flashUnseen() {
    for (const id of [...unseen]) { unseen.delete(id); flash(id); }
  }
  function shown() {
    flowCamera = null; V.mode = 'home'; apply(false);
    drawArtifacts();
    flashUnseen();
    if (!flowView() && !linksView()) {
      const it = S.items.find((i) => i.status === 'doing'), r = it && S.L?.R.get(it.id);
      if (r && S.L.H > body.clientHeight) body.scrollTop = Math.max(0, r.y - 60);
    }
  }
  function paintDot() {
    // ◆: この会話に人の返事を待っている ToDo があり、会話が走っていない（o.waitMark。web/work-status.mjs の todoWaitShown）
    const mark = Boolean(conversationId && o.waitMark?.(conversationId));
    const label = mark ? `${entryLabel()} · ${t('sidebar.waitingAnswer')}` : entryLabel();
    const unread = Boolean(entryUnseen()) && !isOpen;
    if (o.presentEntry) o.presentEntry({ label, unread, mark, hidden: !conversationId && !directBotOwner, expanded: isOpen });
    else {
      const dot = entry.querySelector('.entry-dot');
      if (dot) dot.hidden = !unread;
      entry.setAttribute('aria-label', label); entry.title = label;
      entry.setAttribute('aria-expanded', String(isOpen)); entry.classList.toggle('on', isOpen);
    }
    o.onChange?.();
  }
  function open() {
    if (isOpen || (!conversationId && !S.session)) return;
    isOpen = true;
    placeTop();
    root.hidden = false; root.classList.remove('out'); root.classList.add('in');
    if (narrow.matches) veil.classList.add('on');
    if (!boardActive) shown();
    paintDot(); tabs.refresh();
    (edit ? editBtn : closeBtn).focus({ preventScroll: true });
  }
  function close() {
    if (!isOpen) return;
    wakeAction = null;
    cancelReorder?.(); cancelLink?.();
    isOpen = false; closePage(); closeMenu(); tabs.closeChooser(false);
    if (isMax) { isMax = false; root.classList.remove('max'); setMaxButton(); }
    veil.classList.remove('on'); root.classList.remove('in'); root.classList.add('out');
    setTimeout(() => {
      if (isOpen) return;
      root.hidden = true; root.classList.remove('out'); clearFrame();
      const had = badges.size > 0;
      badges.clear();
      if (edit) setEdit(false, false, false); else if (had) for (const it of S.items) paint(it);
      Wover = null;
    }, reducedMotion() ? 0 : 130);
    paintDot();
  }
  const maxRect = (ar) => {
    const n = narrow.matches, w = n ? ar.width : Math.min(1040, ar.width * 0.94), h = n ? ar.height : Math.min(720, ar.height * 0.86);
    return { l: (ar.width - w) / 2, t: (ar.height - h) / 2, w, h };
  };
  function snapshot() { return { h: canvas._h, w: canvas._w, v: { ...V }, r: [...els.values(), ...stackEls.values()].map((n) => [n, n._r]) }; }
  function restore(s) { canvas._h = s.h; canvas._w = s.w; for (const [n, r] of s.r) if (r) setRect(n, r); Object.assign(V, s.v); applyV(); }
  function relayout(W, anim) { Wover = W == null ? null : W; apply(anim); }
  function toggleMax() {
    const ar = host.getBoundingClientRect(), pr = root.getBoundingClientRect(), from = { l: pr.left - ar.left, t: pr.top - ar.top, w: pr.width, h: pr.height };
    isMax = !isMax;
    let to;
    if (isMax) to = maxRect(ar);
    else {
      const snap = snapshot();
      clearFrame(); root.classList.remove('max', 'in'); relayout(null, false);
      const r = root.getBoundingClientRect();
      to = { l: r.left - ar.left, t: r.top - ar.top, w: r.width, h: r.height };
      restore(snap);
    }
    root.classList.remove('in'); root.classList.toggle('max', isMax); setFrame(from);
    if (!narrow.matches) veil.classList.toggle('on', isMax);
    V.mode = 'home'; setMaxButton(); closeMenu();
    relayout(to.w - 16 - (body.offsetWidth - body.clientWidth), true);
    run(spr().smooth, (p) => setFrame({ l: lerp(from.l, to.l, p), t: lerp(from.t, to.t, p), w: lerp(from.w, to.w, p), h: lerp(from.h, to.h, p) }),
      () => { if (!isMax) clearFrame(); relayout(null, false); });
  }
  if (!o.presentEntry) entry.addEventListener('click', () => (isOpen ? close() : open()));
  closeBtn.onclick = () => { close(); (entry.offsetWidth ? entry : o.moreButton)?.focus({ preventScroll: true }); };
  maxBtn.onclick = toggleMax;

  narrow.addEventListener?.('change', () => {
    if (page) renderPage();
    if (!isOpen) return;
    if (isMax) { isMax = false; root.classList.remove('max'); clearFrame(); setMaxButton(); }
    veil.classList.toggle('on', narrow.matches);
    placeTop();
    if (edit) setEditWidth();
    relayout(null, false);
  });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!isOpen || isMax || narrow.matches || root.classList.contains('free')) return;
      placeTop();
      apply(false);
    }).observe(host);
    let last = '';
    new ResizeObserver(() => {
      const size = `${body.clientWidth}x${body.clientHeight}`;
      if (!isOpen || size === last || tw) return;
      last = size;
      if (Wover == null) apply(false);
    }).observe(body);
  }

  /* ---- 会話の切り替えと、届いた変更 ---- */
  function clearView() {
    wakeAction = null;
    closePage();
    closeMenu();
    cancelReorder?.(false); cancelLink?.();
    if (edit) setEdit(false, false, false);
    badges.clear(); unseen.clear(); flowCamera = null;
    S.items = []; S.rev = -1; S.hasDependencies = S.autoFlow = false; S.view = 'auto'; S.expand = false; S.L = null;
    for (const node of els.values()) { node._unmount(); node.remove(); }
    els.clear();
    edges.clear();
    drawGraph([]);
    for (const node of stackEls.values()) removeStack(node);
    stackEls.clear();
    canvas._h = canvas._w = null; Object.assign(V, { x: 0, y: 0, z: 1, mode: 'home' });
  }
  function updateConversationStats(items, rev) {
    if (rev < conversationRev) return;
    conversationRev = rev;
    conversationStats = stats(items);
  }
  function showNative(scope, board) {
    closeMenu();
    if (edit) setEdit(false, false, false);
    boardActive = board;
    stage.hidden = addWrap.hidden = board;
    if (board) { refresh(false); return; }
    return loadScope(scope ?? conversationId);
  }
  async function loadScope(sessionId) {
    if (S.session === sessionId) { refresh(false); return sessionId ? reload() : false; }
    // 離れる会話の印は覚えておく（開いて見た印は close が消している）
    if (S.session && (badges.size || unseen.size)) Object.assign(keptOf(S.session), { badges: new Map(badges), unseen: new Set(unseen), rev: S.rev });
    else if (S.session) kept.delete(S.session);
    clearView();
    S.session = sessionId || null;
    nativeStatus.textContent = t('todoTabs.loading');
    const back = S.session ? kept.get(S.session) : null;
    if (back) { for (const [id, b] of back.badges) badges.set(id, b); for (const id of back.unseen) unseen.add(id); kept.delete(S.session); }
    if (!S.session) { refresh(false); paintDot(); return false; }
    refresh(false);
    const ok = await reload();
    paintDot();
    return ok;
  }
  function load(id) {
    if (conversationId === id && !directBotOwner) return;
    directBotOwner = null;
    conversationId = id;
    conversationRev = -1;
    conversationStats = stats([]);
    if (o.presentEntry) paintDot();
    else entry.hidden = !id;
    if (!id) close();
    return tabs.load(id, isOpen);
  }
  /** bot の設定画面から、その bot の ToDo を開く */
  function openBot(owner) {
    if (!owner?.id) return false;
    directBotOwner = owner;
    conversationId = null;
    conversationRev = -1;
    conversationStats = stats([]);
    tabs.loadBot(owner);
    open();
    paintDot();
    return true;
  }
  function reconnected() {
    if (isOpen) tabs.refresh();
    if (S.session === conversationId) return reload();
    const sid = conversationId;
    if (sid) void nativeCall('list', sid).then(out => {
      if (conversationId !== sid) return;
      updateConversationStats(out.items, out.rev);
      paintDot();
    }).catch(() => {});
    return reload();
  }
  function reset() { load(null); }
  /** 表示していない会話に届いた変更。AI の変更の印を覚え、人の変更なら印を外す（開いたときの一覧は読み直す） */
  function keepHidden(ev) {
    if (!ev.sessionId) return;
    const k = kept.get(ev.sessionId);
    if (k && !(ev.rev > k.rev)) return;
    const agent = ev.by?.kind === 'agent';
    if (!agent && !k) return;
    const into = keptOf(ev.sessionId);
    into.rev = ev.rev;
    const alive = new Set((ev.items ?? []).map((i) => i.id));
    for (const c of ev.changed ?? []) {
      if (!alive.has(c.id) || !agent) { into.badges.delete(c.id); into.unseen.delete(c.id); continue; }
      const key = BY_KEY[c.action];
      if (!key) continue;
      const name = o.labelOf?.(ev.by.backend) ?? ev.by.backend ?? '';
      // i18n-dynamic: todo.by.
      into.badges.set(c.id, { text: t(`todo.by.${key}`, { name }), backend: ev.by.backend ?? null });
      into.unseen.add(c.id);
    }
    if (!into.badges.size && !into.unseen.size) kept.delete(ev.sessionId);
  }
  function onEvent(ev) {
    if (ev?.type === 'plusStatus') { tabs.plusStatus(ev.status, isOpen); return; }
    if (ev?.type === 'brainChanged') {
      const botId = botScope(S.session) ? S.session.slice(4) : o.botForSession?.(conversationId)?.id;
      if (ev.botId && (botId === ev.botId || S.items.some(it => it.followUp?.botId === ev.botId))) void reload();
      return;
    }
    if (ev?.type === 'todoListChanged') {
      if (S.session === `list:${ev.listId}` && ev.rev > S.rev) void reload();
      return;
    }
    if (ev?.type !== 'todosChanged') return;
    const eventScope = ev.scopeKind === 'bot' ? `bot:${ev.botId}` : ev.sessionId;
    if (eventScope !== S.session) {
      if (ev.scopeKind === 'bot') return;
      keepHidden(ev);
      if (ev.sessionId === conversationId) { updateConversationStats(ev.items ?? [], ev.rev); paintDot(); }
      return;
    }
    if (!(ev.rev > S.rev)) return;
    const before = new Map(S.items.map((i) => [i.id, i]));
    setItems(ev.items ?? [], ev.rev);
    const agent = ev.by?.kind === 'agent';
    const touched = [];
    let bump = null;
    for (const c of ev.changed ?? []) {
      if (!byId(c.id)) continue;
      if (!agent) { badges.delete(c.id); continue; }
      let key = BY_KEY[c.action];
      if (!key) continue;
      const old = before.get(c.id), now = byId(c.id);
      if (c.action === 'updated' && old && now.links.length > old.links.length) { key = 'links'; bump = c.id; }
      const name = o.labelOf?.(ev.by.backend) ?? ev.by.backend ?? '';
      // i18n-dynamic: todo.by.
      badges.set(c.id, { text: t(`todo.by.${key}`, { name }), backend: ev.by.backend ?? null });
      touched.push(c.id);
    }
    refresh();
    if (!agent) return;
    for (const id of touched) flash(id);
    if (bump && isOpen) { const b = els.get(bump)?._p.badge; if (b) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); } }
    paintDot();
  }

  /**
   * パネルを開き、項目をリストで見せて 1.2 秒光らせる（通知の一覧のあなた待ちの行・成果物の一覧の項目の頭から）。
   * 畳んだ完了の中なら畳みを開く。項目が無ければ false
   */
  function reveal(itemId) {
    if (!byId(itemId)) return false;
    closePage();
    closeMenu();
    if (S.view !== 'list') S.view = 'list';
    if (!isOpen) open();
    refresh(false);
    if (S.L?.R.get(itemId)?.o === 0) { S.expand = true; refresh(false); }
    const r = S.L?.R.get(itemId);
    if (r) body.scrollTop = Math.max(0, r.y - 60);
    flash(itemId);
    return true;
  }
  /**
   * 通知から頼まれた項目（web/todo-reveal.mjs）を拾う。画面に出ている ToDo だけが拾う。
   * 今の一覧に無ければ、通知の会話を出しているときに限り、項目のあるタブ（会話・bot）へ切り替えて、読み終えた後にもう一度見る
   */
  function tryReveal() {
    const req = peekTodoReveal();
    if (!req || !host.isConnected || !host.getClientRects().length) return;
    if (byId(req.itemId)) { takeTodoReveal(req); reveal(req.itemId); return; }
    if (req.sessionId && req.sessionId === conversationId) tabs.showOwnTab(req.scope?.kind === 'bot' ? req.scope.id : null);
  }
  onTodoReveal(tryReveal);

  return {
    load, reset, reconnected, onEvent, open, openBot, close, isOpen: () => isOpen,
    toggle: () => (isOpen ? close() : open()),
    stats: () => conversationStats, label: entryLabel,
    hasUnseen: () => entryUnseen() > 0 && !isOpen,
    sessionId: () => conversationId,
    /** 返事待ちの ◆ を描き直す（todoWaits イベント・会話の走り始めと走り終え） */
    paintMark: () => paintDot(),
    reveal,
  };
}
