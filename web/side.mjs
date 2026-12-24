// 脇のパネル（セッション一覧）。
//
// 別画面にすると「今どれが自分の番か」を見るのに会話から離れることになる（設計メモ §2.1）。
// 常に横にあって、そこから開ける形にする。
//
// 見出し = 状態（SDK の tag、自由文字列）の値ごと。状態は事前定義しない（設計メモ §6）ので、
// 状態という実体は無く、付いているセッションの集合でしかない。tag が使われた時点で存在する。
// 順序は listStatuses の順（既出順）。ここでは並べ直さない。アイコンは sidecar の飾り。既定はフォルダ。
//
// グループ = fork でつながった会話のまとまり（§4.1）。親子でつながり・状態が同じ・人が外していない、
// の 3 つで決まる（web/family.mjs）。見出しはフォルダの役目だけを持ち、選べない。根の会話は
// グループの中の先頭の行として選ぶ（行はどれも自分の題を出す）。つかんで別の状態へ落とせば、
// 行は 1 本だけ、見出しならグループごと移る。
//
// 絞り込み（作業ディレクトリ × 状態、AND）と畳んだ状態・開いたグループは端末ごとの好みなので
// localStorage に持つ。
//
// 一覧は置き場所の木（role=tree、フォーカスは #groups 1 つ）。置き場所・状態・グループの器・行が treeitem で、
// 指している項目は aria-activedescendant で伝える。Tab 1 回で入って 1 回で抜ける（行が何百あっても）。
// 矢印は指す項目を動かすだけで会話は開かない。Enter / Space で開く。
import { isUnreadCompletion } from './unread.mjs';
import { channelWorkRows } from './sidebar-rows.mjs';
import { desktopBridge } from './shell-bridge.mjs';
import { hostAccessLost } from "./host-connection.mjs";
import { createSidebarTree, placeSidebarChildren } from "./sidebar-window.mjs";
import { isComposingKey, shortcutLabel, shortcutAria } from "./keyboard.mjs";
import { openEmojiPicker, closeEmojiPicker } from "./emoji-picker.mjs";
import { hide as hideEl, show as showEl } from "./motion.mjs";
import { setShownOnChange } from "./ui/shown-state.mjs";
import { runMark, satMark } from "./arc.mjs";
import { rowMarkState, groupMarkState, combineMarkStates } from "./sidebar-marks.mjs";
import { timeText } from "./schedule-times.mjs";
import { el, icon, moreButton, relTime, svgEl } from "./dom.mjs";
import { botIcon } from './channels/bot-icon.mjs';
import { fmt, lang, t } from "./i18n.mjs";
import { familiesOf } from "./family.mjs";
import { interruptUnread, isInterrupted, warnMark, interruptLabel, showsReasonInMeta } from "./interrupt.mjs";
import { branchIcon } from "./icons.mjs";
import { parseTerms, matchLocal, findRanges, localOrder, periodSince, pushRecentSearch, searchShortcutLabel, searchShortcutAria } from "./session-find.mjs";
import { agentBrand, agentLabel, agentName } from "./agent-brands.mjs";
import { brandLogoUrl, ensureBrandMark } from "./brand-marks.mjs";
import { searchAcrossHosts } from './sidebar-search.mjs';
import { currentWorkspaceId, onCurrentWorkspace } from './current-workspace.mjs';
import { readSidePrefs, statusPrefsOf, withStatusPrefs, onStatusPrefsChanged, SIDE_STORE_KEY } from './side-status-prefs.mjs';
import { externalPlace, placeLabel, placeTip } from './row-origin.mjs';
import { storedWorkspace } from './workspace-key.mjs';
import { hostOrOwnOrNull, isOwnHost, ownHostIdOrNull, placeKey } from './host-ref.mjs';
import { hostStatusText } from './workspace-hosts.mjs';

/**
 * エージェントのロゴ（14px）。一覧の行とバックグラウンドのダイアログで使う。ロゴはエージェントの記述の brand（web/agent-brands.mjs）。
 * mark のロゴは SVG の #mark を currentColor で描き、色は .row-be-<id>（web/style.css）。ロゴの無いエージェントは ◇
 * #mark は外部参照（./brand/x.svg#mark）ではなく文書内の <symbol> を指す（web/brand-marks.mjs。
 * 外部参照は挿すたびにファイルを取り直し、行の作り直しでロゴがちかちかする）
 */
export function backendLogo(id, label) {
  const mark = el("span", "row-be");
  mark.title = label;
  const brand = agentBrand(id);
  const src = brand ? brandLogoUrl(brand.logo) : null;
  if (src) {
    mark.classList.add(`row-be-${id}`);
    if (brand.mark) {
      const svg = svgEl("svg", { viewBox: "0 0 24 24", role: "img", "aria-label": label });
      svg.append(svgEl("use", { href: `#${ensureBrandMark(brand.logo)}` }));
      mark.append(svg);
      return mark;
    }
    const img = el("img");
    img.src = src;
    img.alt = label;
    img.draggable = false;
    mark.append(img);
  } else {
    mark.textContent = "◇";
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", label);
  }
  return mark;
}

/**
 * 名前の横に置くエージェントのロゴ（読み上げない。名前は横の字で読む）。入力欄の「宛先とモデル」のチップ・bot の返答の頭・
 * 切り替えの行で同じ形にするための 1 か所（承認済み 2026-12-01）
 */
export function agentLogo(id) {
  const mark = backendLogo(id, "");
  mark.removeAttribute("title");
  mark.removeAttribute("role");
  mark.removeAttribute("aria-label");
  mark.setAttribute("aria-hidden", "true");
  for (const node of mark.querySelectorAll("[aria-label],[alt]")) {
    node.removeAttribute("aria-label");
    if (node.tagName === "IMG") node.alt = "";
  }
  return mark;
}

export function unreadMark() {
  const mark = svgEl("svg", { viewBox: "0 0 14 14", class: "unread-mark", role: "img", "aria-label": t("sidebar.unread") });
  const title = svgEl("title");
  title.textContent = t("sidebar.unread");
  mark.append(title, svgEl("circle", { cx: 7, cy: 7, r: 4.5, fill: "currentColor" }));
  return mark;
}

/** 脇の行の時計の印と時刻の字（「◷ 14:20」「◷ 2:30 に再開」）。 */
function scheduleMark(text, label = text) {
  const mark = el("span", "row-sched");
  const svg = svgEl("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  svg.append(svgEl("circle", { cx: 12, cy: 12, r: 8 }), svgEl("path", { d: "M12 7v5l3 2" }));
  mark.append(svg, document.createTextNode(text));
  mark.setAttribute("aria-label", label);
  return mark;
}

/** 承認待ちの印。器の見出しでは文言を出さず ◆ だけ（2 件以上なら数を添える） */
function approvalMark(n) {
  const label = n > 1 ? t("sidebar.waitingCount", { count: n }) : t("sidebar.waiting");
  const m = el("span", "wait only", n > 1 ? String(n) : "");
  m.setAttribute("role", "img");
  m.setAttribute("aria-label", label);
  m.title = label;
  return m;
}

/**
 * 印の状態（web/sidebar-marks.mjs の rowMarkState・groupMarkState）から印を 1 つ作る。脇の行・見出し・器・bot の行はすべてこれを通す。
 * waiting は場所に合わせて approval（◆）・dot（行の印）・text（行の字）を選ぶ。
 * runningLabel は見出し・bot の行で変える。stopped は詳細のある会話では理由を引く。
 */
function markNode(state, { waiting = "approval", waitingLabel, runningLabel, stoppedLabel, stoppedRead } = {}) {
  if (!state?.kind) return null;
  if (state.kind === "waiting") {
    if (waiting === "text") return el("span", "wait", waitingLabel ?? t("sidebar.waiting"));
    if (waiting === "dot") {
      const m = el("span", "wait only", "");
      m.setAttribute("role", "img");
      m.setAttribute("aria-label", waitingLabel ?? t("sidebar.waiting"));
      return m;
    }
    return approvalMark(1);   // 見出しは ◆ だけ。数を添えるのは親の行の要約（famSummary）
  }
  if (state.kind === "running") return runMark(runningLabel ?? t("activity.turnRunning"));
  if (state.kind === "behind") return satMark(state.behind ?? state.n ?? 1, t("activity.behindCount", { count: state.behind ?? state.n ?? 1 }));
  if (state.kind === "stopped") return warnMark(state.stopped?.failed ? t("channels:feed.state.failed")
    : stoppedLabel ?? (state.stopped && Object.keys(state.stopped).length ? interruptLabel(state.stopped) : interruptLabel(null)), { read: stoppedRead ?? state.stopped?.unread === false });
  if (state.kind === "missed") return warnMark(t("schedule.sideMissed"));
  if (state.kind === "scheduled") return scheduleMark(t("schedule.sideSend", { time: timeText(state.sendAt) }));
  if (state.kind === "unread") return unreadMark();
  return null;
}

export function paintMarks(container, nodes) {
  placeSidebarChildren(container, nodes);
}

/** 行に出す動きの印（あなた待ちの有無とは別）。 */
function activityMarkNode(state, options) {
  return markNode({ ...state, kind: state?.activityKind ?? null }, options);
}

/**
 * スレッド 1 つの行の印（web/sidebar-rows.mjs の threadMarkState から）。脇のスレッドの行が出していたものと同じ:
 * あなた待ちの ◆（回答待ちなら字もそう読む）と、動きの印（弧・衛星・注意の三角・青い丸）。チャンネルの画面の投稿の足元・ボードが使う。
 * unread: false なら青い丸を出さない（未読の点を別に出す所）
 */
export function threadMarkNodes(state, { unread = true } = {}) {
  const nodes = [];
  if (state?.waiting) nodes.push(markNode(state, { waiting: "dot", waitingLabel: state.answerWait ? t("sidebar.waitingAnswer") : t("sidebar.waiting") }));
  if (state?.activityKind && (unread || state.activityKind !== "unread")) nodes.push(activityMarkNode(state));
  return nodes;
}

/**
 * 行の集まり（チャンネル・畳んだ節）の印（groupMarkState・combineMarkStates から）。中にあなた待ちがあれば ◆、
 * それと並べて、あなた待ちを除いた一番強い動きの印（弧 → 衛星 → 注意の三角 → 青い丸）。スレッドの行と同じく、待ちが動きを隠さない
 */
export function groupMarkNodes(state) {
  const nodes = [];
  if (state?.waitingCount) nodes.push(approvalMark(1));
  const activity = activityMarkNode(state, { runningLabel: t("sidebar.somethingRunning"), stoppedLabel: interruptLabel(null) });
  if (activity) nodes.push(activity);
  return nodes;
}

/** 保存待ちの語（移動中・削除中・作成中）。回る弧は「動いている会話」の印なので置かず、語の上を光が通る */
function pendingLabel(text, queued = false) {
  const label = el("span", queued ? "pending-label queued" : "pending-label");
  label.append(queued ? text : el("span", "pending-glint", text));
  return label;
}

const STORE_KEY = "pleiad-side";
const UNDO_MS = 12000;       // 「元に戻す」の一行が出ている時間。押さなければ静かに消える
const RECENT_SEARCH_KEY = "pleiad-side-recent";   // 最近の検索（結果を開いた語だけ。端末ごと）
const RECENT_SEARCH_MAX = 5;
const EXTERNAL_END_PX = 160; // 一覧の終わりまでこの距離になったら、Pleiad の外の古い会話を読み足す
const SEARCH_WAIT_MS = 120;// 打ってから本文まで探す問い合わせを送るまでの待ち。題・状態・場所の一致はその間に手元で出す
const PARTIAL_POLL_MS = 1500;   // サーバーが写しを読み込み中（partial）の間、結果を取り直す間隔
const PARTIAL_POLL_MAX = 40;
const SORT_POLL_MS = 2000;   // 一覧が動いたときの取り直しの下限（走っている会話が一覧を更新し続けても問い合わせを連打しない）
const PERIODS = [0, 1, 7, 30];   // 期間の絞り込み（日数。0 = すべて、1 = 今日）
const ORIGINS = ["pleiad", "external"];   // 作成元の絞り込み（Pleiad で作った・Pleiad の外で作った）

const PLUS = "M12 5v14M5 12h14";
// 既定のアイコン。アイコン未設定のグループはフォルダ（他のアイコンと同じ線幅 1.6・丸端）
const FOLDER = "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";

/** 10px の chevron。閉じているとき右向き、開くと 90° 回る（回転は CSS） */
function chevron() {
  const svg = svgEl("svg", { class: "fam-chev", viewBox: "0 0 10 10", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: "M3.5 1.5 7 5l-3.5 3.5" }));
  return svg;
}

export function sideDisclosure(glyph) {
  const slot = el("span", "side-disclosure");
  slot.setAttribute("aria-hidden", "true");
  const mark = el("span", "side-disclosure-glyph");
  mark.append(glyph);
  slot.append(mark, chevron());
  return slot;
}

export function sideAddRow(key, label, action) {
  const row = el("div", "side-add-row");
  row.tabIndex = -1;
  row.id = `side-add-${key}`;
  row.dataset.key = `add:${key}`;
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", "2");
  row.treeOpen = () => action(row);
  row.onclick = row.treeOpen;
  row.append(icon(PLUS), el("span", "row-t", label));
  return row;
}

/** 作業ディレクトリの末尾。一覧で場所を見分けるのに足りる最小 */
const shortDir = (d) => String(d ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "";

function loadPrefs(workspaceId = null) {
  const p = readSidePrefs();
  const scopedStatus = statusPrefsOf(p, workspaceId);
  return {
    filter: { backends: Array.isArray(p.filter?.backends) ? p.filter.backends.filter(x => typeof x === "string") : [], dir: p.filter?.dir ?? null, status: scopedStatus.status,
      period: PERIODS.includes(p.filter?.period) ? p.filter.period : 0,
      // 作成元（Pleiad / Pleiad の外）。無ければ絞らない
      origin: ORIGINS.includes(p.filter?.origin) ? p.filter.origin : null,
      // ホストの絞り込み（U-4-3）。無ければ端末の既定（undefined）・null はすべて・文字列はそのホスト
      host: "host" in (p.filter ?? {}) ? (p.filter.host === null ? null : typeof p.filter.host === "string" && p.filter.host ? p.filter.host : undefined) : undefined },
    collapsed: new Set(scopedStatus.collapsed),
    expanded: new Set(Array.isArray(p.expanded) ? p.expanded : []),
    sort: p.sort === "recent" ? "recent" : "relevance",
    // 前の版の "home"（チャット見出しの畳み）と chMore・statusMore は読まない。次の保存で消える
    chCollapsed: new Set((Array.isArray(p.chCollapsed) ? p.chCollapsed : []).filter((k) => k !== "home")),
    // チャンネルの名前を 2 行で切らずに全部出す（端末ごと）
    fullNames: p.fullNames === true,
  };
}

function loadRecentSearches() {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) ?? "[]");
    return Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.trim()).slice(0, RECENT_SEARCH_MAX) : [];
  } catch { return []; }
}

/**
 * @param {object} o
 * @param {(sessionId: string|null, jump?: { uuid: string, role: string, query: string, speaker: string }|null) => void} o.onOpen
 *   行を押した（null = まだ id の無い新しいセッション）。検索の抜粋を押したときは jump（その発言の uuid・探した語）も渡す
 * @param {(input: object) => Promise<object>} [o.onSearch]  本文まで探す（sessions.search の入力を渡し、結果を返す）
 * @param {({backend, status, cwd}) => void} o.onNew        一時チャットの見出しの ＋・Ctrl+Shift+O（絞り込みのエージェント・状態・作業ディレクトリを引き継ぐ）
 * @param {(sessionId: string|null, status: string) => void} o.onSetStatus  選ばれた行の combo で状態を変えた
 * @param {(status: string, icon: string) => void} o.onSetIcon         アイコンを選んだ（空 = なし）
 * @param {(session: object, x: number, y: number) => void} [o.onContext]  行の右クリック
 * @param {(status: string|null, x: number, y: number) => void} [o.onGroupContext]  状態の見出しの右クリック
 * @param {(root: object, members: object[], x: number, y: number) => void} [o.onFamilyContext]  グループの親の行の右クリック
 * @param {(session: object, ungrouped: boolean) => void} [o.onSetGrouped]  グループから外す / 戻す
 * @param {(session: object, root: object) => void} [o.onJoinGroup]  そのグループへ入れる（状態も根に揃える）
 * @param {(root: object, status: string) => void} [o.onMoveGroup]  グループごと別の状態へ移す
 * @param {(x: number, y: number) => void} [o.onListContext]  一覧の空白の右クリック
 * @param {(channelId: string) => void} [o.onOpenChannel]  置き場所の木の見出しの名前を押した（流れを開く）
 * @param {() => Element[]} [o.channelExtras]  置き場所の木に差し込む節（data-sec が routines は先頭、channels は一時チャットのすぐ下。web/channels/sidebar.mjs が描く）
 */
/** 描いたときの一覧の入力の写し（あとで外から書き換えられても、描いた時点の中身で比べるため） */
class Frozen { constructor(v) { this.json = JSON.stringify(v); } }
function snapshotInput(v) {
  if (Array.isArray(v)) return v.slice();
  if (v instanceof Set) return new Set(v);
  if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, x && typeof x === 'object' ? new Frozen(x) : x]));
  return v && typeof v === 'object' ? new Frozen(v) : v;
}
/** 一覧の入力が、描いたときの写しと同じ中身か（配列・Set は要素の同一性で見る） */
function sameInput(snap, v) {
  if (snap === v) return true;
  if (snap instanceof Frozen) return !!v && typeof v === 'object' && snap.json === JSON.stringify(v);
  if (!snap || !v || typeof snap !== 'object' || typeof v !== 'object') return false;
  if (Array.isArray(snap)) return Array.isArray(v) && snap.length === v.length && snap.every((x, i) => x === v[i]);
  if (snap instanceof Set) return v instanceof Set && snap.size === v.size && [...snap].every((x) => v.has(x));
  if (snap instanceof Map) return v instanceof Map && snap.size === v.size
    && [...snap].every(([k, x]) => v.has(k) && (x instanceof Frozen ? sameInput(x, v.get(k)) : x === v.get(k)));
  return false;
}

export function createSide({ onOpen, onNew, onSetStatus, onSetIcon, onContext, onGroupContext, onFamilyContext,
                             onSetGrouped, onJoinGroup, onMoveGroup, onListContext, onSettings, onSearch, visible: isVisible = () => true,
                             onOpenChannel, onNewBot, onNavigate, onThreadFolderMenu, channelExtras = () => [], createViewport, setSearchResults, mountRecentSearch, mountSidebarFilter, searchHosts = null, onHostsChanged, onShown, onRemoteContext, remoteWrites = null, onMoreExternal, onMoreThreads, onVisible }) {
  const $ = (id) => document.getElementById(id);
  const root = $("groups");
  const viewport = createViewport(root);
  let moreChannels;
  const listeners = new AbortController();
  const listen = { signal: listeners.signal };
  // 面の切り替えで位置を保存するとき、root.scrollTop をその場で読むと、たまった描画の変更を
  // 同期で確定させてしまう（切り替えのたびに一覧全体のレイアウト）。スクロールの知らせで写しを保つ。
  let scrollTopNow = root.scrollTop;
  root.addEventListener("scroll", () => { scrollTopNow = root.scrollTop; moreExternalAtEnd();
    if (root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 80) {
      if (face === 'channels') moreChannels?.();
      else onMoreThreads?.();
    } }, { ...listen, passive: true });
  /**
   * 一覧の終わりまでスクロールしたら、Pleiad の外で作った古い会話を読み足す（待つ間は骨組みの棒 3 本。字は出さない）。
   * 一覧が短くて動かない（終わりが初めから見えている）ときは、描いた後にも確かめる（render の末尾）。
   * 外の会話は個人のワークスペースのものなので、組織のワークスペースでは短くても読み足さない
   */
  function moreExternalAtEnd() {
    if (!onMoreExternal || !last.externalMore || last.externalLoading || searchOn || face !== "chats" || !isVisible() || (statusWorkspace !== null && !last.moreRows)) return;
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - (last.moreRows && !root.scrollTop ? 0 : EXTERNAL_END_PX)) onMoreExternal();
  }
  const navigate = onNavigate ?? (detail => document.dispatchEvent(new CustomEvent("channels:show", { detail })));
  let statusWorkspace = currentWorkspaceId();
  const prefs = loadPrefs(statusWorkspace);
  let fullNames = prefs.fullNames;              // チャンネルの名前を 2 行で切らずに全部出す（channels-side.css の #groups.full-names）
  root.classList.toggle("full-names", fullNames);
  let frame = null;
  let wait = null;
  const openRow = (id, jump, hostId = null) => {
    if (frame && id != null && !jump && !isRemoteHost(hostId) && face === 'chats' && !String(id).startsWith('thread:')) {
      frame.navigate([id], hostId ? { hostId } : undefined);
      frame.closeList();
      return;
    }
    if (frame && face === 'channels') {
      const thread = last.threads.find(row => row.id === id)?.thread;
      if (thread && !jump) {
        frame.navigate(['channel', thread.channelId, thread.threadId]);
        frame.closeList();
        return;
      }
    }
    const opened = onOpen?.(id, jump, hostId);
    frame?.closeList();
    return opened;
  };
  const openChannel = (id, hostId = null) => {
    // ほかのホストのチャンネルは住所（URL）に載らないので、native の道（onOpenChannel の hostId）へ渡す
    const remote = isRemoteHost(hostId) ? hostId : null;
    if (!frame || remote) return onOpenChannel?.(id, remote);
    frame.navigate(['channel', id]);
    frame.closeList();
  };
  let plan = createSidebarTree();
  let logicalItems = [];
  let logicalByKey = new Map();
  let activeNodes = new Map();
  let lastSelection = null;
  const offsets = new Map();
  // channelExtras の節の高さ。offsetHeight をその場で読むと、たまった描画の変更を同期で確定させる
  // （面の切り替えのたびに一覧全体のレイアウト）。ResizeObserver で写しを保ち、初回だけ仮の値を使う。
  const extraHeights = new WeakMap();
  const extraSizes = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => {
    for (const e of entries) extraHeights.set(e.target, Math.max(32, e.contentRect.height || 32));
  }) : null;
  const spacer = () => {
    const node = el("div", "side-window-spacer");
    node.setAttribute("aria-hidden", "true");
    return node;
  };
  const beforeWindow = spacer(), afterWindow = spacer();
  const addTo = (parent, ...nodes) => plan.add(parent, ...nodes);
  const deferred = (key, size, create, item) => plan.leaf(key, size, create, item);
  const rowPart = (tag, className, ...children) => ({ tag, className, children });
  const rowMenuPart = (label, open) => ({
    menu: label,
    title: t("sidebar.menuKey", { label }),
    open(button) {
      const rect = button.getBoundingClientRect();
      open(rect.left, rect.bottom + 4, button);
    },
  });
  function rowContents(node, parts) {
    node.sidebarParts = parts;
  }
  // ほかのホストの行（U-5-1）は、同じ id がこの PC や別のホストにもありうるので、鍵にホストを付ける。この PC の行の鍵は今までどおり
  const itemKey = (s) => `s:${isRemoteRow(s) ? dirKey(s.hostId, s.id) : (s.id ?? "")}`;
  const describe = (s, level, size, create) => deferred(itemKey(s), size, create, {
    key: itemKey(s), title: titleOf(s), level, selected: isCurrentRow(s), row: true,
  });

  function paintWindow(items, total) {
    const focused = document.activeElement;
    const addId = focused?.id?.startsWith('side-add-') && root.contains(focused) ? focused.id : null;
    const byParent = new Map([[root, []]]);
    const nodes = byParent.get(root);
    const top = items[0]?.start ?? 0;
    const bottom = Math.max(0, total - (items.at(-1)?.end ?? 0));
    beforeWindow.style.height = `${Math.max(0, top - 2)}px`;
    afterWindow.style.height = `${Math.max(0, bottom - 2)}px`;
    if (top) nodes.push(beforeWindow);
    nextRows = new Map();
    activeNodes = new Map();
    const measured = [];
    for (const item of items) {
      const entry = plan.entries[item.index];
      if (!entry) continue;
      let parent = root;
      for (const group of entry.path) {
        if (!byParent.has(group)) {
          byParent.get(parent).push(group);
          byParent.set(group, []);
        }
        parent = group;
      }
      const node = entry.create();
      node.dataset.index = String(item.index);
      byParent.get(parent).push(node);
      if (node.dataset.key) activeNodes.set(node.dataset.key, node);
      else for (const child of node.querySelectorAll('[data-key]')) activeNodes.set(child.dataset.key, child);
      measured.push(node);
    }
    if (bottom) nodes.push(afterWindow);
    for (const [parent, desired] of [...byParent].reverse()) placeSidebarChildren(parent, desired);
    if (addId && focused !== document.activeElement) $(addId)?.focus({ preventScroll: true });
    renderedRows = nextRows;
    if (!searchOn) paintActive();
    return measured;
  }

  function showPlan() {
    plan.finish();
    logicalItems = plan.entries.flatMap(entry => entry.items
      ? entry.items.map(item => ({ index: entry.index, item }))
      : entry.item ? [entry] : []);
    logicalByKey = new Map(logicalItems.map(entry => [entry.item.key, entry]));
    paintPlan();
  }

  function paintPlan() {
    viewport.update({ entries: plan.entries, paint: paintWindow, wait,
      afterPaint(top) {
        scrollTopNow = top;
        if (searchOn) paintOption(false);
      } });
  }
  let dragId = null;                            // つかんでいる行（またはグループの根）の sessionId
  let dragKind = null;                          // "row" = 1 本 / "group" = グループごと
  let dragHost = null;                          // つかんだ行がほかのホスト（同じ PC の WSL）の行なら、そのホスト ID
  const inFamily = new Set();                   // いまグループの器の中に描かれている行
  let undoTimer = null;                         // 「元に戻す」の一行を消すタイマー
  let activeKey = null;                         // 一覧の中で指している項目（行 "s:<id>"・状態の見出し "g:<状態>"・器 "f:<根の id>"）
  let keyboard = false;                         // キーボードで一覧に入った・触っている（輪と下の一行を出す）
  let typed = "", typedAt = 0;                  // 打った文字で行へ飛ぶ（web/tree.mjs と同じ 800ms）
  let itemSeq = 0;                              // aria-activedescendant が指す id の連番
  const filter = prefs.filter;                 // { dir: string|null, status: string|null|undefined }
  const collapsed = prefs.collapsed;
  const expanded = prefs.expanded;              // 開いている家族（根の sessionId）。既定は畳んだ状態
  const chCollapsed = prefs.chCollapsed;        // 畳んだ置き場所（"bot:<id>" かチャンネルの id）
  const decided = new Set();                    // 人が開閉を決めた家族。決めるまで、今いる会話の器は開いたまま
  const made = new Set();                       // この画面で作った（まだ誰も付いていない）仮の状態
  let last = { sessions: [], statuses: [], currentId: null, currentHostId: null, runningIds: new Set(), waitingIds: new Set(), chromeWaitIds: new Set(), answerWaitIds: new Set(), unreadIds: new Set(), interrupted: new Map(), schedules: new Map(), draft: null, backendLabels: null, pendingRows: new Map(), pendingStatuses: new Map(), threads: [], dmRows: [], externalMore: false, externalLoading: false };
  // エージェントの表示名。backendLabels は 2 つ以上あるときだけ届くので、無ければエージェントの記述の名前（内部の id は出さない）
  const agentTitle = (id) => last.backendLabels?.[id] ?? agentLabel(id) ?? agentName(id);
  // Channels（web/channels/sidebar.mjs）から借りるもの。bot の会話の行の印（アイコン・#チャンネル）と、検索の横断
  let directory = { channels: new Map(), bots: new Map(), hosts: [], statusHeadings: [], unreached: [], stateOf: () => 'idle', botMenu: null };   // id → Channel / Bot。bot の今の状態とメニュー。ホストの一覧と届かないホスト（U-4-3）
  let face = 'chats';                           // 脇の面（'chats' = チャット、'channels' = bot。web/channels/side-tabs.mjs）
  let channelsLink = null;                      // connectChannels() の口。無ければ Chats だけを探す
  const rendered = new Set();                   // 描き直しの知らせ（Channels 側のタブの点）
  let renderedRows = new Map();
  let nextRows = new Map();
  let dirty = true;

  const applyStatusWorkspace = (workspaceId) => {
    statusWorkspace = storedWorkspace(workspaceId);
    const scoped = statusPrefsOf(readSidePrefs(), statusWorkspace);
    if (scoped.status === undefined) delete filter.status;
    else filter.status = scoped.status;
    collapsed.clear();
    for (const name of scoped.collapsed) collapsed.add(name);
    dirty = true;
    render();
  };
  const offCurrentWorkspace = onCurrentWorkspace((workspaceId) => {
    if (storedWorkspace(workspaceId) !== storedWorkspace(statusWorkspace)) applyStatusWorkspace(workspaceId);
  });
  const offStatusPrefsChanged = onStatusPrefsChanged((workspaceId) => {
    if (storedWorkspace(workspaceId) === storedWorkspace(statusWorkspace)) applyStatusWorkspace(workspaceId);
  });

  const keyed = (node, key) => {
    node.dataset.sideKey = key;
    return node;
  };
  // 会話の行の外枠（この PC の行・ほかのホストの行で同じ作り）
  const rowShell = (className, key) => keyed(el("div", className), key);

  const save = () => {
    try {
      const existing = readSidePrefs();
      const personal = statusPrefsOf(existing, null);
      const inPersonal = storedWorkspace(statusWorkspace) === null;
      const filterOut = { backends: filter.backends, dir: filter.dir, ...(filter.period ? { period: filter.period } : {}),
        ...(filter.origin ? { origin: filter.origin } : {}),
        ...(filter.host === undefined ? {} : { host: filter.host }) };
      const statusForLegacy = inPersonal ? filter.status : personal.status;
      if (statusForLegacy !== undefined) filterOut.status = statusForLegacy;
      // 前の版の chMore・statusMore などは引き継がない（次の保存で消える）。残すのは他のワークスペースの状態の分だけ
      const out = withStatusPrefs({
        ...(existing.workspaces ? { workspaces: existing.workspaces } : {}),
        filter: filterOut,
        sort: sortMode,
        collapsed: inPersonal ? [...collapsed] : personal.collapsed,
        chCollapsed: [...chCollapsed],
        ...(fullNames ? { fullNames: true } : {}),
        // 消えたセッションの id は溜めない（一覧を受け取る前は間引かない）
        expanded: last.sessions.length ? [...expanded].filter((id) => last.sessions.some((s) => s.id === id)) : [...expanded],
      }, statusWorkspace, { status: filter.status, collapsed: [...collapsed] });
      localStorage.setItem(SIDE_STORE_KEY, JSON.stringify(out));
    } catch { /* 保存できなくても動く */ }
  };

  let sortMode = prefs.sort;                    // 結果の並び。"relevance" | "recent"（端末ごと）
  const filtering = () => filter.dir != null || filter.status !== undefined || filter.backends.length > 0 || filter.period > 0 || filter.origin != null;
  const statusKey = (s) => (s.status ? String(s.status) : null);
  const iconOf = (st) => last.statuses.find((x) => x.status === st)?.icon ?? directory.statusHeadings?.find((x) => x.name === st)?.icon ?? null;
  /** 行の id → 会話かスレッドの行。ドラッグ中の行の解決に使う（スレッドは "thread:<チャンネル>:<根>"） */
  const rowById = (id) => last.sessions.find((x) => x.id === id) ?? last.threads.find((x) => x.id === id);

  /**
   * 一覧に出すグループの順。listStatuses の順（既出順）のうち、今どれかのセッションに付いているか
   * kept（statuses.json にある = 人が作った器）のものだけ。履歴にだけ残る旧名は候補には出るがグループにはしない
   * （削除したグループが空のまま残らないように）。まだ listStatuses に無いもの（付けた直後・この画面で
   * 作った仮のもの）を足し、最後に「状態なし」
   */
  function groupOrder(rows = [...last.sessions, ...last.threads]) {
    const inUse = new Set(rows.map(statusKey).filter(Boolean));
    for (const status of homeUnread().keys()) if (status) inUse.add(status);
    const known = [];
    const addKnown = (status) => { if (status && !known.includes(status)) known.push(status); };
    // ほかのホストにだけある器も出す。mergeHostScoped は全ホストの既出順に並べてあり、
    // 過去にだけ使われた状態は除いている。未読み込み・古い一覧で足りない分は、この PC の statuses で補う
    for (const h of directory.statusHeadings ?? []) addKnown(h.name);
    for (const x of last.statuses.filter((x) => inUse.has(x.status) || x.kept)) addKnown(x.status);
    const extra = new Set(inUse);
    if (last.draft?.status) extra.add(last.draft.status);
    for (const k of made) extra.add(k);
    const rest = [...extra].filter((k) => !known.includes(k));
    return [...known, ...rest, null];
  }

  // チャンネルの印だけに作業中の会話を足す。検索や一時チャットの一覧には混ぜない。
  function remoteChannelRows(hostId) {
    const rows = new Map();
    const activity = last.activityForHost?.(hostId);
    for (const row of channelWorkRows(activity?.work, hostId, activity?.openWaits)) {
      if (!matchesFilter(row)) continue;
      const id = row.thread.channelId;
      if (!rows.has(id)) rows.set(id, []);
      rows.get(id).push(row);
    }
    return rows;
  }
  function channelMarkRows() {
    if (!last.channelWork?.length) return last.threads;
    // 索引の行はスレッド内の会話を集計済み。作業の行の id は会話の ID なので、所属で照合する。
    const key = (row) => `${row.hostId ?? ''}:${row.thread.channelId}:${row.thread.threadId}`;
    const known = new Set(last.threads.map(key));
    return last.threads.concat(last.channelWork.filter(row => !known.has(key(row))));
  }
  const matchesFilter = (s) =>
    (filter.dir == null || (s.worktree?.origin ?? s.cwd ?? "") === filter.dir) &&
    (filter.status === undefined || statusKey(s) === filter.status) &&
    (!filter.backends.length || filter.backends.includes(s.backend)) &&
    (!filter.period || (s.lastModified ?? 0) >= periodSince(filter.period)) &&
    (filter.origin == null || (externalPlace(s) != null) === (filter.origin === "external")) &&
    hostPass(s.hostId);

  // ---- ホスト（U-4-3）-----------------------------------------------------
  // 複数のホストの持ち物を 1 つの一覧に混ぜて出す。絞り込みの値は端末ごとに覚える。
  // filter.host: undefined = 人がまだ選んでいない（既定はすべて）・null = すべて・文字列 = そのホスト
  const remoteStore = new Map();   // hostId -> 行（hostId 付き。この PC の一覧とは別の入れ物）
  let remoteGen = 0;
  const hostsNow = () => directory.hosts ?? [];
  /** 自分のホスト以外の、実際のホストの ID か（空・自分のホストは偽。自分の ID が分からないうちは、空でなければ ID とみなす） */
  const isRemoteHost = (hostId) => Boolean(hostId) && !isOwnHost(hostId);
  /** 画面が覚える鍵（placeKey）。自分のホストの ID がまだ分からず行にも無いときだけ素の id（その行は宛先にしない） */
  const placeKeyOrId = (hostId, id) => { const h = hostOrOwnOrNull(hostId); return h ? placeKey(h, id) : String(id); };
  // hostPass は一覧の行ごとに呼ばれる（6933 行のフィクスチャーでは数万回）。hosts は setDirectory で
  // 差し替わるので、その世代と絞り込みの値が同じ間は前の答えを使う。
  let directoryGen = 0;
  let calls = { rooms: new Map(), mark: null, sig: '', nodes: new Map() };   // チャンネルの今の通話（setCalls）
  let hostFilterCache = { gen: -1, wanted: undefined, value: null, sessions: null, remoteGen: -1 };
  function hostFilter() {
    const hosts = hostsNow();
    if (hosts.length < 2) return null;      // ホストが 1 つなら絞っても見た目が変わらない
    const wanted = filter.host ?? null;
    const cache = hostFilterCache;
    if (cache.gen === directoryGen && cache.wanted === wanted && cache.sessions === last.sessions && cache.remoteGen === remoteGen) return cache.value;
    const value = wanted == null ? null : hosts.some((h) => h.id === wanted) ? wanted : null;   // 消えたホストは「すべて」に戻す
    hostFilterCache = { gen: directoryGen, wanted, value, sessions: last.sessions, remoteGen };
    return value;
  }
  const hostFiltered = () => hostFilter() !== null;
  const hostPass = (hostId) => {
    const id = hostOrOwnOrNull(hostId);
    if (statusWorkspace && !hostsNow().some(h => h.id === id)) return false;
    const only = hostFilter();
    return only == null || id === only;
  };
  /** 絞っているホストが、この状態の見出しを持っていると分かるか。状態なしはどのホストにもある。
   *  見出しの一覧（statusHeadings）に無い名前は、この PC の statuses.list にあるものだけ、この PC に絞っているときに持つとみなす */
  const hostOwnsHeading = (st) => {
    if (st == null) return true;
    const h = directory.statusHeadings?.find((x) => x.name === st);
    if (h) return (h.hosts ?? []).some((id) => hostPass(id));
    return hostPass(null) && last.statuses.some((x) => x.status === st);
  };
  const hostName = (hostId) => {
    const known = hostsNow().find((h) => h.id === hostId)?.name;
    if (known && known !== hostId) return known;
    return isOwnHost(hostId) ? t("sidebar.filter.thisPc") : hostId;
  };
  /** 行の名前に添えるホスト名。2 つ以上のホストで、絞っていないときだけ。この端末のホスト（自分のホスト）の行には付けない */
  function hostSuffix(hostId) {
    const id = hostOrOwnOrNull(hostId);
    if (hostsNow().length < 2 || hostFiltered()) return null;
    if (id == null || isOwnHost(id)) return null;
    return hostName(id);
  }
  /** 一覧の持ち物（チャンネル・bot）を引く鍵。この PC の行は今までどおり素の id（既存の参照をそのまま通す） */
  const dirKey = (hostId, id) => (isRemoteHost(hostId) ? placeKey(hostId, id) : id);
  const channelOf = (hostId, id) => directory.channels.get(dirKey(hostId, id));
  const homeUnread = () => new Map(directory.attention?.find(a => !isRemoteHost(a.hostId) && hostPass(a.hostId))?.homeUnread ?? []);
  const hasUnread = kind => directory.attention?.some(a => hostPass(a.hostId) && a[kind] > 0);
  const dmUnread = b => directory.attention?.find(a => a.hostId === hostOrOwnOrNull(b.hostId))?.dmUnread?.[b.dmChannelId]
    ?? channelOf(b.hostId, b.dmChannelId)?.unread;
  const botOf = (hostId, id) => directory.bots.get(dirKey(hostId, id));

  // ---- ほかのホストの会話の行（U-5-1）-----------------------------------------
  // この PC の一覧（last.sessions）には混ぜず、ホスト別の入れ物に持つ。取るのは web/remote-session-lists.mjs。
  // 書き込みのメニュー・ドラッグは付けない。会話の id はホストをまたいで一意でないので、鍵は dirKey（ホスト付き）
  const isRemoteRow = (s) => isRemoteHost(s?.hostId);
  const remoteHasRow = (hostId, id) => (remoteStore.get(hostId) ?? []).some((r) => r.id === id);
  const remoteRowOf = (hostId, id) => (remoteStore.get(hostId) ?? []).find((r) => r.id === id) ?? null;
  /** 手元と同じに書けるホスト（同じ PC の WSL）か */
  const movableHost = (hostId) => Boolean(remoteWrites?.canMove(hostId));
  /** 家族の中身の要素の id（ホスト付きの鍵の区切り \u0000 は id に使わない） */
  const famDomId = (key) => "fam-" + String(key).replace(/\u0000/g, "-");
  /** 今開いている会話が、ほかのホストの行か。その行が一覧にあるときだけ（currentHostId が古いままでも、この PC の行の選択を奪わない） */
  const currentIsRemote = () => last.currentId != null && isRemoteHost(last.currentHostId) && remoteHasRow(last.currentHostId, last.currentId);
  /** 選ばれている行か。ほかのホストの行は id とホストの両方が合うとき、この PC の行はほかのホストの行が選ばれていないとき */
  function isCurrentRow(s) {
    if (s.id == null || s.id !== last.currentId) return false;
    return isRemoteRow(s) ? s.hostId === last.currentHostId : !currentIsRemote();
  }
  const remoteHomeRows = () => (remoteStore.size ? [...remoteStore.values()].flat().filter((s) => !s.bot && matchesFilter(s)).sort(newest) : []);

  // ---- 描画 --------------------------------------------------------------

  // 骨組みを置いている間 true。本物の一覧が渡された（render が呼ばれた）時点で false（隠れた引き出しで呼ばれても、開いたときの redraw が描く）
  function sideSkeleton(key) {
    const list = el('div', 'side-skeleton');
    if (key) keyed(list, key);
    wait = { target: list, label: t("sidebar.search.searching"), count: key ? 3 : 8 };
    return list;
  }
  const emptyRow = (message = t("sidebar.empty")) => el("div", "empty", message);
  function noticeButton(label, action) {
    const button = el("button", "btn", label);
    button.type = "button";
    button.onclick = action;
    return button;
  }
  let skeletal = false;
  /** 最後に一覧を組み直したときの入力の写し（同じ入力の呼び出しを飛ばす） */
  let painted = null;
  let shownPending = true;   // 隠れていた・検索中だった一覧が、次に描かれたとき（または最初の描画）に onShown を呼ぶ
  let hostsSig = null;
  /** 取得の条件（ホストの一覧・ホストの絞り込み）が変わったら知らせる（web/remote-session-lists.mjs の再取得の契機） */
  function noteHosts() {
    const sig = JSON.stringify([hostFilter(), hostsNow().map((h) => [h.id, h.state, h.askable])]);
    if (sig === hostsSig) return;
    hostsSig = sig;
    onHostsChanged?.();
  }
  // チャンネルと bot の行は、会話の一覧を待たずに描ける。
  const hasDirectoryRows = () => face === 'channels' && (directory.channels.size || directory.bots.size);
  // 親子の選択では器も開閉する。単独の会話なら、木と索引を保ったまま表示範囲を描き直せる。
  function moveSelection(previous) {
    if (face !== 'chats' || isRemoteHost(last.currentHostId) || filtering() || last.draft
        || !last.currentId || inFamily.has(previous) || inFamily.has(last.currentId)) return false;
    const next = logicalByKey.get(`s:${last.currentId}`);
    if (!next?.item.row) return false;
    const old = logicalByKey.get(`s:${previous}`);
    if (old) old.item.selected = false;
    next.item.selected = true;
    return true;
  }

  function render(selectionOnly = false) {
    if (skeletal && !hasDirectoryRows()) return;
    skeletal = false;
    if (!isVisible() || frame?.active === false) { dirty = true; shownPending = true; return; }
    if (root.dataset.loading) { delete root.dataset.loading; root.removeAttribute("aria-busy"); }
    const q = $("q").value.trim();
    syncSearchBar(q);
    if (q) { dirty = true; shownPending = true; return renderResults(q); }
    resetRemote();
    const activeGroup = logicalByKey.get(activeKey)?.path?.at(-1)?.dataset.sideKey;
    if (selectionOnly && moveSelection(painted.input.currentId)) paintPlan();
    else buildPlan();
    // 一覧が短くて終わりが初めから見えているときも読み足す（描いた後の配置が決まってから見る）
    if (last.externalMore && !last.externalLoading) requestAnimationFrame(moreExternalAtEnd);
    const selection = logicalItems.find(entry => entry.item.selected);
    if (selection && selection.item.key !== lastSelection) reveal(selection);
    else {
      const active = logicalByKey.get(activeKey);
      if (activeGroup && active?.path?.at(-1)?.dataset.sideKey !== activeGroup && active?.item.row) reveal(active);
    }
    lastSelection = selection?.item.key ?? null;
    dirty = false;
    painted = { face, minute: Math.floor(Date.now() / 60000), input: Object.fromEntries(Object.entries(last).map(([k, v]) => [k, snapshotInput(v)])) };

    renderChips();
    paintActive();
    noteHosts();
    if (shownPending) { shownPending = false; onShown?.(); }
  }

  // チャットと bot は表示範囲の行を署名で再利用する。チャンネルは見出しの印だけを差し替える。
  const channelMarks = new Map();
  function buildPlan() {
    channelMarks.clear();
    wait = null;
    plan = createSidebarTree();
    if (last.stoppedRetry) {
      const retry = noticeButton(t("pending.retry"), last.stoppedRetry);
      retry.classList.add("btn-quiet");
      retry.dataset.key = "stopped-retry";
      const error = keyed(emptyRow(t("app.noReply")), "stopped-error");
      error.append(retry);
      addTo(plan.tree, error);
    }
    buildPlaces(plan.tree);
    if (last.threadsPending) addTo(plan.tree, sideSkeleton('thread-index-wait'));
    else if (last.externalLoading) addTo(plan.tree, sideSkeleton('external-wait'));
    showPlan();
  }

  /** チャットの面の状態ごとのフォルダー（1 段目）。ドラッグは従来と同じ。remoteRows はほかのホストの行（根として出す。ドラッグの対象にしない） */
  function buildHomeStatuses(wanted, homeRows, remoteRows = []) {
    if (last.stoppedRetry && !last.draft && !homeRows.length && !remoteRows.length) return;
    if (last.freshCloud && !last.draft && !homeRows.length && !remoteRows.length && !filtering()) {
      addTo(wanted, emptyRow());
      return;
    }
    const groups = groupOrder(remoteRows.length ? [...homeRows, ...remoteRows] : homeRows);
    let visibleGroups = filter.status === undefined ? groups : groups.filter((g) => g === filter.status);
    // ホストで絞っているときは、そのホストに状態のある見出しだけ残す（状態の見出しは名前ごとに全ホストぶんをまとめている）
    if (hostFiltered() && directory.statusHeadings?.length) visibleGroups = visibleGroups.filter((g) => {
      if (remoteRows.some((s) => statusKey(s) === g)) return true;
      if (g == null) return true;   // 状態なしはどのホストにもあり得るので、ホストの絞り込みでは残す
      const h = directory.statusHeadings.find((x) => x.name === g);
      return !h || (h.hosts ?? []).some((id) => hostPass(id));
    });

    // グループ（根とその子孫）にまとめる。器は根の状態の見出しの下に入り、枝は器の中だけに出る。
    // 親が絞り込みで消えている枝は、入れる一番近い祖先に付く。付ける先が無ければ自分が根（= ただの行）
    const byGroup = new Map();
    inFamily.clear();
    for (const fam of familiesOf(homeRows, last.sessions)) {
      const k = statusKey(fam.root);
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(fam);
      if (fam.kin.length) for (const s of members(fam)) inFamily.add(s.id);
    }
    // ほかのホストの行は、家族を組まず 1 行ずつの根として入れる（親子の引き当ては、この PC の行（last.sessions）だけ）。
    // 書けるホスト（同じ PC の WSL）だけは、そのホストの行どうしで手元と同じにまとめる
    const remoteFams = [];
    const byHost = new Map();
    for (const s of remoteRows) {
      if (!movableHost(s.hostId)) { remoteFams.push({ root: s, kin: [] }); continue; }
      if (!byHost.has(s.hostId)) byHost.set(s.hostId, []);
      byHost.get(s.hostId).push(s);
    }
    for (const [hostId, rows] of byHost) {
      for (const fam of familiesOf(rows, remoteStore.get(hostId) ?? rows)) {
        remoteFams.push(fam);
        if (fam.kin.length) for (const s of members(fam)) inFamily.add(dirKey(hostId, s.id));
      }
    }
    for (const fam of remoteFams) {
      const k = statusKey(fam.root);
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(fam);
    }
    const unreadByStatus = homeUnread();
    for (const st of visibleGroups) {
      // 新しい順。家族は中で一番新しい行で並ぶ（枝が動けば器ごと上に来る）
      const fams = (byGroup.get(st) ?? []).sort((a, b) => famWhen(b) - famWhen(a));
      const rows = fams.flatMap(members);        // このグループに出る行（器の中の枝を含む）
      const draftHere = last.draft && (last.draft.status ?? null) === st;
      // 状態・場所・期間などで絞っているときは空のグループを出さない。ホストの絞り込みでは、そのホストが持つと分かっている空の見出しだけ出す
      if (!rows.length && !draftHere && (filtering() || (hostFiltered() && !hostOwnsHeading(st)))) continue;

      const sec = keyed(el("section", "grp"), `group:${st ?? ''}`, true);
      sec.setAttribute("role", "none");
      const isCollapsed = collapsed.has(st ?? "");
      // 動いている行（main が作業中）と、main は返答済みで裏だけを待っている行を分ける
      // 状態フォルダーにはほかのホストの行も入れる。稼働状況がホストごとに分かれているので、各行へ渡す材料だけを
      // markSnapshotFor で差し替え、強さの順は手元と同じ rowMarkState → combineMarkStates（groupMarkState の本体）を使う
      const groupState = combineMarkStates(rows, markStateOf,
        { directUnread: !filtering() && unreadByStatus.get(st ?? '') });
      if (isCollapsed) sec.classList.add("collapsed");

      const head = el("div", "grp-head status-head");
      const setOpen = (open) => { const k = st ?? ""; if (open) collapsed.delete(k); else collapsed.add(k); save(); render(); };
      treeItem(head, `g:${st ?? ""}`, 1, {
        expanded: !isCollapsed,
        open: () => setOpen(isCollapsed),
        expand: setOpen,
        menu: onGroupContext && ((x, y) => onGroupContext(st, x, y)),
      });
      const ic = sideDisclosure(iconOf(st) || icon(FOLDER));
      const name = el("span", "grp-name" + (st == null ? " none" : ""), st ?? t("session.status.none"));
      head.onclick = () => setOpen(isCollapsed);
      head.append(ic, name);
      const pendingStatus = last.pendingStatuses.get(st);
      if (pendingStatus) {
        head.classList.add('pending-status');
        if (pendingStatus.visible) head.append(pendingLabel(pendingStatus.text));
      }
      // 畳んだ見出しには、中の行の最も強い状態の印を 1 つだけ出す
      const groupMark = markNode(groupState, { runningLabel: t("sidebar.somethingRunning"), stoppedLabel: t("interrupt.groupMark") });
      if (isCollapsed && groupMark) head.append(groupMark);
      if (st != null) {
        const add = el("button", "btn btn-icon grp-add");
        add.type = "button";
        add.tabIndex = -1;
        add.title = t("sidebar.group.newSession");
        add.setAttribute("aria-label", add.title);
        add.append(icon(PLUS));
        add.onclick = (e) => { e.stopPropagation(); onNew?.({ status: st }); };
        head.append(add);
      }
      if (st != null) ic.dataset.status = st;
      // 右クリックと同じメニューを開く「…」。タッチでは右クリックもドラッグも届かない（docs/specs/remote-relay.md）
      if (onGroupContext) head.append(menuButton("grp-more", t("session.groupMore", { status: st ?? t("session.status.none") }), (x, y) => onGroupContext(st, x, y)));
      head.oncontextmenu = (e) => { if (!onGroupContext) return; e.preventDefault(); onGroupContext(st, e.clientX, e.clientY); };
      head.setAttribute("aria-label", spoken([...head.children].filter((c) => c.tagName !== "BUTTON")));
      addTo(sec, head);
      // 行とグループの見出しを落とせる先。掴んでいる間、上に来た状態の面が一段持ち上がる。
      // 同じ状態へ落とすのは「グループから外すだけ」の意味になる（中の行のときだけ受ける）
      sec.addEventListener("dragover", (e) => {
        if (dragId == null) return;
        const s = dragHost ? remoteRowOf(dragHost, dragId) : rowById(dragId);
        if (!s) return;
        if (statusKey(s) === st && !(dragKind === "row" && inFamily.has(dragHost ? dirKey(dragHost, s.id) : s.id))) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        sec.classList.add("over");
      });
      sec.addEventListener("dragleave", (e) => { if (!sec.contains(e.relatedTarget)) sec.classList.remove("over"); });
      sec.addEventListener("drop", (e) => {
        e.preventDefault();
        sec.classList.remove("over");
        const id = dragId ?? e.dataTransfer.getData("text/plain");
        const kind = dragKind, host = dragHost;
        dragId = null;
        dragKind = null;
        dragHost = null;
        if (host) {
          // ほかのホスト（同じ PC の WSL）の行: 手元と同じ意味で、そのホストへ書く
          const remote = remoteRowOf(host, id);
          if (!remote || !remoteWrites) return;
          if (statusKey(remote) === st) {
            if (kind === "row" && inFamily.has(dirKey(host, remote.id))) remoteWrites.setGrouped(remote, true);
            return;
          }
          if (kind === "group") remoteWrites.moveGroup(remote, st ?? "");
          else remoteWrites.setStatus(remote, st ?? "");
          return;
        }
        const s = rowById(id);
        if (!s) return;
        if (statusKey(s) === st) {
          // 同じ状態の空きへ: 状態はそのままグループから外れるだけ
          if (kind === "row" && inFamily.has(s.id)) onSetGrouped?.(s, true);
          return;
        }
        // 空になる状態はこの画面に残す（「まだ無い」）。落とした先が消えて見えるのを防ぐ
        const from = statusKey(s);
        if (from && ![...last.sessions, ...last.threads].some((x) => x.id !== id && statusKey(x) === from)) made.add(from);
        if (kind === "group") onMoveGroup?.(s, st ?? "");
        else onSetStatus?.(id, st ?? "");
      });

      const rowsEl = keyed(el("div", "rows"), `rows:${st ?? ''}`, true);
      rowsEl.setAttribute("role", "group");
      if (!isCollapsed && draftHere) addTo(rowsEl, chatRow({ id: null, ...last.draft }, 2));
      if (!isCollapsed) for (const fam of fams) addTo(rowsEl, fam.kin.length ? family(fam, 2) : chatRow(fam.root, 2));
      if (!isCollapsed && !rows.length && !draftHere) addTo(rowsEl, emptyRow());
      if (!isCollapsed) addTo(sec, rowsEl);
      addTo(wanted, sec);
    }
    if (!plan.hasChildren(wanted)) addTo(wanted, el("div", "empty", filtering() ? t("sidebar.noMatch") : t("sidebar.empty")));
  }

  // ---- 置き場所の木 ---------------------------------------------------
  // チャットの面: 会話（状態ごと）だけ。bot の面: 畳めるルーティン（channelExtras）→「Bots ＋」→ bot の行（下に DM のスレッド）
  // →「チャンネル ＋」（channelExtras）→ チャンネルごとに開閉できる見出しとスレッド（全部）。

  /** ◆ の字。待っているものが Chrome の操作だけなら、承認ではないのでそう言う */
  // 質問への回答だけを待っている会話は「回答待ち」（Issue #231。通知の一覧の「あなた待ち」の質問と同じ見分け）
  const waitingLabel = (id, state = last) => state.chromeWaitIds?.has(id) ? t("sidebar.waitingChrome") : state.answerWaitIds?.has(id) ? t("sidebar.waitingAnswer") : t("sidebar.waiting");

  /**
   * 行の印へ渡す 1 ホスト分の材料。ほかのホストの行は、そのホストの稼働状況の写しに差し替える。
   * 決め方は手元と同じ rowMarkState / groupMarkState（web/sidebar-marks.mjs）で、リモート専用の強弱は付けない
   */
  function markSnapshotFor(row) {
    if (!isRemoteRow(row)) return last;
    const activity = last.activityForHost?.(row.hostId) ?? {};
    const readAt = Math.max(row.readAt ?? 0, activity.reads?.get(row.id) ?? 0);
    return {
      ...activity,
      unreadIds: isUnreadCompletion(row.completedAt, readAt) ? new Set([row.id]) : null,
      interrupted: isInterrupted(row) ? new Map([[row.id, { ...row.interrupted, unread: interruptUnread(row, readAt) }]]) : null,
    };
  }
  const markStateOf = row => rowMarkState(row, markSnapshotFor(row));

  function threadGroupMark(rows, directUnread) {
    return markNode(combineMarkStates(rows, markStateOf, { directUnread }), { runningLabel: t("sidebar.somethingRunning"), stoppedLabel: interruptLabel(null) });
  }

  function threadFolderIcon(archive) {
    const svg = svgEl('svg', { viewBox: '0 0 20 18', class: 'channel-folder-icon', 'aria-hidden': 'true' });
    const paths = archive
      ? [['archive-lid', 'M3 4h14v3H3z'], ['', 'M4 7v7.5h12V7M8 10h4']]
      : [
        ['paper-back', 'M1.5 5.3a2 2 0 0 1 2-2h4.8l1.8 1.8h6.3a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H3.5a2 2 0 0 1-2-2z'],
        ['paper-slip', 'M5 6a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v6H5z'],
        ['paper-front', 'M2 8h15a1 1 0 0 1 1 1v4.4a1.6 1.6 0 0 1-1.6 1.6H3.6A1.6 1.6 0 0 1 2 13.4z'],
      ];
    for (const [cls, d] of paths) svg.append(svgEl('path', { class: cls, d }));
    return svg;
  }

  /**
   * チャンネルの行の右端に出す通話の印（電話と人数。部屋は web/call/index.mjs が setCalls で渡す）。出すものが無ければ null
   * @param {object} channel
   * @returns {HTMLElement|null}
   */
  function channelCallMark(channel) {
    const ck = placeKeyOrId(channel.hostId, channel.id);
    const room = channel.archivedAt ? null : calls.rooms.get(ck);
    const node = room && calls.mark ? calls.mark(room, calls.nodes.get(ck)) : null;
    if (node) calls.nodes.set(ck, node);
    return node;
  }

  /** チャンネルの 1 行（# 名前・中のスレッドをまとめた印・〔通話の印〕・⋮）。スレッドは脇に出さず、チャンネルの画面（投稿・ボード）で見る。行のどこを押しても開く */
  function channelSection(channel, rows, level) {
    const { id: key, name } = channel;
    const ck = dirKey(channel.hostId, key);   // ほかのホストのチャンネルとは id が重なりうるので、鍵はホストで分ける
    const local = !isRemoteHost(channel.hostId);
    const host = hostSuffix(channel.hostId);
    const wrapper = keyed(el('section', 'grp chsec thread-channel'), `chsec:${ck}`, true);
    wrapper.setAttribute('role', 'none');
    const open = () => openChannel(key, channel.hostId);
    const direct = channel.kind === 'direct';
    const menu = !direct && onThreadFolderMenu && ((x, y) => onThreadFolderMenu(local ? { channel } : { channel, onOpen: open }, x, y));
    const node = el('div', 'grp-head channel-thread-face chsec-head');
    treeItem(node, `c:${ck}`, level, { open, menu });
    const chosen = directory.selected;
    const selected = face === 'channels' && chosen?.kind === 'channel' && chosen.id === key
      && hostOrOwnOrNull(chosen.hostId) === hostOrOwnOrNull(channel.hostId);
    node.classList.toggle('sel', selected);
    node.setAttribute('aria-selected', String(selected));
    if (selected) node.setAttribute('aria-current', 'page');
    const title = el('span', 'grp-name chsec-name', name);
    title.title = name;
    // ホスト名は CSS の ::after（data-host）で添える。狭い画面では 2 行目へ回す。
    // 読み上げには aria-label で入れる（::after の字は textContent に無いため。U-4-3）
    if (host) {
      title.dataset.host = host;
      title.setAttribute('aria-label', `${name}, ${host}`);
    }
    // 中のスレッドの印をまとめる。あなた待ちの ◆ と、動きの印（弧・衛星など）を並べる（待ちが走っている印を隠さない）
    const mark = el('span', 'channel-thread-mark');
    if (!channel.archivedAt) mark.append(...groupMarkNodes(combineMarkStates(rows, markStateOf, { directUnread: channel.unread })));
    node.append(direct ? directory.personFace({ uid: channel.peerUid, name, className: 'ch-av you' }) : el('span', 'chsec-ic', '#'), title, mark);
    // 通話の印（電話と人数。右端・⋮ の手前。web/call/index.mjs が setCalls で渡す）
    const call = channelCallMark(channel);
    if (call) node.append(call);
    node.setAttribute('aria-label', spoken([title, ...mark.children, ...(call ? [...call.children] : [])]));
    if (!local && !channel.archivedAt) channelMarks.set(ck, next => {
      paintMarks(mark, groupMarkNodes(combineMarkStates(next, markStateOf, { directUnread: channel.unread })));
      node.setAttribute('aria-label', spoken([title, ...mark.children, ...(call ? [...call.children] : [])]));
    });
    if (menu) {
      node.append(menuButton('row-more', t('session.rowMore', { title: name }), menu));
      node.oncontextmenu = (e) => { e.preventDefault(); menu(e.clientX, e.clientY); };
    }
    node.onclick = (e) => { if (!e.target.closest('button')) open(); };
    addTo(wrapper, node);
    return wrapper;
  }

  function botPaneGroup({ key, label, glyph, addLabel, add, mark, hideHeading = false }) {
    const collapseKey = `section:${key}`;
    const closed = !hideHeading && chCollapsed.has(collapseKey);
    const sec = keyed(el("section", `grp side-list${closed ? " collapsed" : ""}`), collapseKey, true);
    sec.setAttribute("role", "none");
    const children = keyed(el("div", "rows side-list-rows"), `${collapseKey}:rows`, true);
    children.setAttribute("role", "group");
    const setOpen = (open) => {
      if (open === !chCollapsed.has(collapseKey)) return;
      if (open) chCollapsed.delete(collapseKey); else chCollapsed.add(collapseKey);
      save();
      render();
    };
    if (!hideHeading) {
      const head = el("div", "grp-head side-list-head");
      const toggle = () => setOpen(closed);
      treeItem(head, `section:${key}`, 1, { expanded: !closed, open: toggle, expand: setOpen });
      head.onclick = toggle;
      const name = el("span", "grp-name", label);
      const button = el("button", "btn btn-icon grp-add cs-add");
      button.id = `side-add-${key}-heading`;
      button.type = "button";
      button.tabIndex = -1;
      button.title = addLabel;
      button.setAttribute("aria-label", addLabel);
      button.append(icon(PLUS));
      button.onclick = (e) => { e.stopPropagation(); add(button); };
      const status = closed ? mark() : null;
      head.append(sideDisclosure(glyph), name, ...(status ? [status] : []));
      if (add) head.append(button);
      head.setAttribute("aria-label", spoken([name, ...(status ? [status] : [])]));
      addTo(sec, head);
    }
    return { sec, children, setOpen, closed };
  }

  /** bot の 1 行。DM のスレッドは元の投稿から開く */
  function botSection(b, rows) {
    const hostId = isRemoteHost(b.hostId) ? b.hostId : null;
    const key = `bot:${dirKey(hostId, b.id)}`;
    const selected = face === "channels" && directory.selected?.kind === "bot" && directory.selected.id === b.id
      && hostOrOwnOrNull(directory.selected.hostId) === hostOrOwnOrNull(hostId);
    const state = directory.stateOf(b);
    const groupState = combineMarkStates(rows, markStateOf, {
      directUnread: dmUnread(b),
      waiting: state === "waiting", running: state === "working",
    });
    const suffix = hostSuffix(hostId);
    const signature = JSON.stringify([b, selected, state, groupState, suffix, document.documentElement.lang]);
    const cached = renderedRows.get(key);
    if (cached?.signature === signature && cached.node.isConnected) {
      nextRows.set(key, cached);
      return cached.node;
    }
    const sec = keyed(el("section", "grp chsec botsec"), `chsec:${key}`, true);
    nextRows.set(key, { signature, node: sec });
    sec.setAttribute("role", "none");
    const at = hostId ? { hostId } : {};
    const go = () => {
      // ほかのホストの行は住所（URL）に載らないので、native の道（navigate の hostId）へ渡す
      if (frame && !hostId) {
        frame.navigate(b.dmChannelId ? ['channel', b.dmChannelId] : ['bot', b.id]);
        frame.closeList();
      } else navigate(b.dmChannelId ? { kind: "channel", id: b.dmChannelId, ...at } : { kind: "bot", id: b.id, ...at });
    };
    const head = el("div", "grp-head chsec-head botsec-head");
    if (selected) { head.classList.add("sel"); head.setAttribute("aria-current", "page"); }
    const openMenu = (x, y, options) => directory.botMenu(b, x, y, head, { opener: root, ...options });
    treeItem(head, `b:${dirKey(hostId, b.id)}`, 2, { open: go, menu: directory.botMenu && openMenu });
    const av = botIcon(b, "bot-face-av bot-row-icon");
    av.setAttribute("aria-hidden", "true");
    const label = rowPart("span", "grp-name chsec-name", ...(suffix ? [b.name, rowPart("span", "host-suffix", suffix)] : [b.name]));
    const marks = [];
    // i18n-dynamic: channels:side.botState.
    const botMark = markNode(groupState, { runningLabel: t("channels:side.botState.working"), stoppedLabel: interruptLabel(null) });
    if (botMark) marks.push(botMark);
    head.setAttribute("aria-label", [b.name, spoken(marks)].filter(Boolean).join(", "));
    head.onclick = event => { if (!event?.target?.closest?.('button')) go(); };
    const parts = [av, label, ...marks];
    if (directory.botMenu) {
      parts.push(rowMenuPart(t("session.rowMore", { title: b.name }), (x, y, more) => {
        more.setAttribute("aria-expanded", "true");
        openMenu(x, y, { opener: more, onClose: () => more.setAttribute("aria-expanded", "false") });
      }));
      head.oncontextmenu = (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY); };
    }
    rowContents(head, parts);
    sec.sidebarContent = head;
    sec.append(head);
    return sec;
  }

  // 一時チャットのスレッドはチャットの面、DM のスレッドの状態は bot の行に置く
  const newest = (a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0);
  const isHomeThread = s => Boolean(directory.channels.get(s.thread?.channelId)?.home);

  /**
   * チャットの面の行（状態の見出しを作る行）。会話と一時チャットのスレッドを新しい順。
   * match は表示の絞り込み（状態の候補 statusChoices は絞り込まずに同じ行を見る）
   */
  function homeRowsOf(match = () => true) {
    return [...last.sessions.filter((s) => !s.bot && match(s)), ...last.threads.filter((s) => isHomeThread(s) && match(s))].sort(newest);
  }

  function buildPlaces(wanted) {
    if (face !== "channels") {
      buildHomeStatuses(wanted, homeRowsOf(matchesFilter), remoteHomeRows());
      return;
    }
    const filtered = filtering();
    if (!filtered) putExtra(wanted, "routines");
    const allChannels = [...directory.channels.values()].filter((c) => c.kind === "channel" && !c.home && hostPass(c.hostId))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: "base" }));
    const channels = allChannels.filter(c => !c.archivedAt);
    const byChannel = new Map();
    for (const s of channelMarkRows().filter(matchesFilter)) {
      const key = s.thread.channelId;
      if (!byChannel.has(key)) byChannel.set(key, []);
      byChannel.get(key).push(s);
    }
    // ほかのホストのスレッドは索引に無いが、running の所属から作った行が入る（web/sidebar-rows.mjs）
    const remoteChannels = new Map();
    const rowsOfChannel = c => {
      if (!isRemoteHost(c.hostId)) return byChannel.get(c.id) ?? [];
      if (!remoteChannels.has(c.hostId)) remoteChannels.set(c.hostId, remoteChannelRows(c.hostId));
      return remoteChannels.get(c.hostId).get(c.id) ?? [];
    };
    const channelForm = channelExtras().find(n => n?.dataset.sec === "channels");
    const createChannel = (anchor) => channelForm?.startCreate?.(anchor, () => channelGroup.setOpen(true));
    const chatIcon = (lines = "") => icon("M4 5h16v11H9l-5 4V5z" + lines);
    const channelGroup = botPaneGroup({
      key: "channels", label: t("channels:side.sections.channels"),
      glyph: chatIcon("M8 9h8m-8 3h5"),
      addLabel: t("channels:side.newChannel"), add: createChannel, hideHeading: filtered,
      mark: () => threadGroupMark(channels.flatMap(c => rowsOfChannel(c)), hasUnread('channel') || channels.some(c => c.unread > 0)),
    });
    if (!channelGroup.closed) for (const c of channels) {
      const rows = rowsOfChannel(c);
      if (filtered && !rows.length) continue;
      addTo(channelGroup.children, channelSection(c, rows, filtered ? 1 : 2));
    }
    if (!channelGroup.closed && !filtered && channelForm) {
      putExtra(channelGroup.children, "channels");
      addTo(channelGroup.children, sideAddRow("channel", t("channels:side.addChannel"), createChannel));
    }
    if (!channelGroup.closed && plan.hasChildren(channelGroup.children)) addTo(channelGroup.sec, channelGroup.children);
    addTo(wanted, channelGroup.sec);

    const direct = [...directory.channels.values()].filter(c => c.kind === 'direct' && hostPass(c.hostId))
      .sort((a, b) => b.lastPostAt - a.lastPostAt);
    if (!filtered && (directory.choosePeer || direct.length)) {
      const group = botPaneGroup({
        key: "direct", label: t("channels:side.dm"), glyph: chatIcon(),
        addLabel: t("channels:side.newDirect"), add: directory.choosePeer,
        mark: () => threadGroupMark([], hasUnread('direct') || direct.some(c => c.unread > 0)),
      });
      if (!group.closed && direct.length) {
        for (const channel of direct) addTo(group.children, channelSection(channel, rowsOfChannel(channel), 2));
        addTo(group.sec, group.children);
      }
      addTo(wanted, group.sec);
    }

    const archivedChannels = allChannels.filter(c => c.archivedAt);
    if (!filtered && archivedChannels.length) {
      const archive = botPaneGroup({
        key: "archivedChannels", label: t("channels:side.archivedChannels"),
        glyph: threadFolderIcon(true), mark: () => null,
      });
      if (!archive.closed) {
        for (const channel of archivedChannels) addTo(archive.children, channelSection(channel, [], 2));
        addTo(archive.sec, archive.children);
      }
      addTo(wanted, archive.sec);
    }

    const bots = [...directory.bots.values()].filter(b => !b.plain && hostPass(b.hostId)
      && (!filter.backends.length || filter.backends.includes(b.backend))
      && (filter.dir == null || b.folders?.some(folder => folder.path === filter.dir)));
    const allByChannel = new Map();
    for (const thread of last.threads) {
      const { channelId } = thread.thread;
      if (!allByChannel.has(channelId)) allByChannel.set(channelId, []);
      allByChannel.get(channelId).push(thread);
    }
    // bot の行がまとめるのは、DM のスレッドと DM の会話の裏の作業（last.dmRows）。
    const dmRowsOf = b => {
      if (isRemoteHost(b.hostId)) return b.dmSessionId ? [{ id: b.dmSessionId, hostId: b.hostId }] : [];
      const rows = last.dmRows.filter(row => row.thread.channelId === b.dmChannelId);
      // 会話一覧に DM の行がなくても、bot の持つ会話 ID から裏の作業の印を引ける。
      if (!rows.length && b.dmSessionId && last.bgWaiting.has(b.dmSessionId)) return [{ id: b.dmSessionId }];
      return rows;
    };
    const matches = bots.map(b => [b, [...(isRemoteHost(b.hostId) ? [] : allByChannel.get(b.dmChannelId) ?? []), ...dmRowsOf(b)]]);
    const createBot = (anchor) => onNewBot
      ? onNewBot(anchor)
      : navigate({ kind: "bot", id: "new" });
    const botGroup = botPaneGroup({
      key: "bots", label: t("channels:side.sections.bots"),
      glyph: icon("M5 9a3 3 0 0 1 4-3 3.2 3.2 0 0 1 6 0 3 3 0 0 1 4 3c2 1 3 3 3 5 0 4-4 6-10 6S2 18 2 14c0-2 1-4 3-5zM9 11v4m6-4v4"),
      addLabel: t("channels:side.newBot"), add: createBot,
      mark: () => {
        const states = matches.map(([b]) => directory.stateOf(b));
        const rows = matches.flatMap(([, threads]) => threads);
        return markNode(combineMarkStates(rows, markStateOf, {
          directUnread: matches.some(([b]) => dmUnread(b) > 0),
          waiting: states.includes("waiting"), running: states.includes("working"),
        }), { runningLabel: t("channels:side.botState.working"), stoppedLabel: interruptLabel(null) });
      },
    });
    if (!botGroup.closed) {
      if (!bots.length) addTo(botGroup.children, el("div", "empty", t("channels:side.botsEmpty")));
      for (const [b, rows] of matches) addTo(botGroup.children, deferred(`bot:${dirKey(b.hostId, b.id)}`, 32,
        () => botSection(b, rows), { key: `b:${dirKey(b.hostId, b.id)}`, title: b.name, level: 2,
          selected: directory.selected?.id === b.id && hostOrOwnOrNull(directory.selected?.hostId) === hostOrOwnOrNull(b.hostId) }));
      addTo(botGroup.children, sideAddRow("bot", t("channels:side.addBot"), createBot));
      addTo(botGroup.sec, botGroup.children);
    }
    addTo(wanted, botGroup.sec);
  }

  /** channelExtras の節（data-sec）の置き場の印を足す。描くと元の節がそこへ入る（reconcile）。節が無ければ何も置かない */
  function putExtra(wanted, sec) {
    const node = channelExtras().find((n) => n?.dataset.sec === sec);
    if (!node) return;
    node.dataset.sideKey ??= `extra:${sec}`;
    if (!extraHeights.has(node)) { extraHeights.set(node, 32); extraSizes?.observe(node); }
    const entry = deferred(node.dataset.sideKey, extraHeights.get(node), () => node);
    entry.items = [...node.querySelectorAll('[data-key]')]
      .filter(child => {
        const hidden = child.closest('[hidden]');
        return (!hidden || !node.contains(hidden)) &&
          !(node.classList.contains('collapsed') && child.closest('.side-list-rows'));
      })
      .map(child => ({
        key: child.dataset.key,
        title: child.getAttribute('aria-label') ?? '',
        level: Number(child.getAttribute('aria-level')),
        selected: child.classList.contains('sel'),
        row: child.classList.contains('row'),
        external: true,
      }));
    addTo(wanted, entry);
  }

  /** 一覧先頭の新規チャットと Ctrl+Shift+O は絞り込みのエージェント（1 つだけのとき）・状態・作業ディレクトリを引き継ぐ */
  function newChat() {
    onNew?.();
  }

  // ---- キーボード（一覧をひとつのツリーとして扱う。web/tree.mjs と同じ規則） ----------------------

  /**
   * 項目を treeitem にする。o.open は Enter / Space、o.expand(open) は → / ←（開閉できる項目だけ）、
   * o.menu(x, y) は Shift+F10・メニューキー
   */
  function treeItem(node, key, level, o) {
    node.id = `side-item-${++itemSeq}`;
    node.dataset.key = key;
    node.setAttribute("role", "treeitem");
    node.setAttribute("aria-level", String(level));
    if (o.expanded != null) node.setAttribute("aria-expanded", String(o.expanded));
    node.treeOpen = o.open;
    node.treeExpand = o.expand;
    node.treeMenu = o.menu || null;
  }

  /** 読み上げの名前。印は aria-label か title、それ以外は字。aria-hidden の字（印と同じことを言う字）は読まない */
  const spoken = (nodes) => nodes.filter((c) => c.getAttribute?.("aria-hidden") !== "true").map((c) => c.getAttribute?.("aria-label") || c.textContent.trim() || c.title || "")
    .filter(Boolean).join(", ");

  /** 「…」。右クリックと同じメニュー。Tab には入れず、title にキーボードの入口を添える */
  function menuButton(cls, label, open) {
    const b = moreButton(cls, label, open);
    b.tabIndex = -1;
    b.title = t("sidebar.menuKey", { label });
    return b;
  }

  /** 今見えている項目（畳んだ状態の中の行は除く）。上から順 */
  const treeItems = () => logicalItems;
  /**
   * 指している項目へ送る。動かした位置を返す（分からなければ undefined、送った・送る予定なら null）。
   * setFace は、これを古い保存位置で virtualizer へ上書きしないための判断に使う。
   */
  function reveal(entry) {
    if (entry.item.external) {
      const current = activeNodes.get(entry.item.key);
      if (current) { current.scrollIntoView({ block: "nearest" }); return null; }
      requestAnimationFrame(() => {
        if (activeKey === entry.item.key) activeNodes.get(activeKey)?.scrollIntoView({ block: "nearest" });
      });
      return viewport.reveal(entry.index) ?? null;
    }
    return viewport.reveal(entry.index);
  }

  /** 一覧に入ったときに指す項目。開いている会話の行、見えなければ先頭の行 */
  function entryItem(items = treeItems()) {
    return items.find(entry => entry.item.selected) ?? items.find(entry => entry.item.row) ?? items[0] ?? null;
  }

  /** 指している項目に印を付け、aria-activedescendant を向ける。scroll なら見えるところまで送る */
  function paintActive(scroll = false) {
    const item = activeNodes.get(activeKey);
    for (const n of root.querySelectorAll(".is-active")) if (n !== item) n.classList.remove("is-active");
    if (item) { item.classList.add("is-active"); root.setAttribute("aria-activedescendant", item.id); }
    else root.removeAttribute("aria-activedescendant");
    if (scroll) { const entry = logicalByKey.get(activeKey); if (entry) reveal(entry); }
    syncKeyboard();
    return item;
  }

  /** 輪と脇の下の操作の一行は、キーボードで一覧にいる間だけ */
  function syncKeyboard() {
    root.classList.toggle("kbd", keyboard);
    setShownOnChange($("keyHint"), keyboard && document.activeElement === root, { kind: "fast" });
  }

  /** 枝の親は元の会話。元の会話や単独の行の親は状態の見出し。 */
  root.setAttribute("role", "tree");
  root.tabIndex = 0;
  root.setAttribute("aria-label", t("sidebar.list"));
  root.addEventListener("focus", () => {
    if (root.matches(":focus-visible")) keyboard = true;
    const items = treeItems();
    if (!items.some((n) => n.item.key === activeKey)) activeKey = entryItem(items)?.item.key ?? null;
    paintActive(keyboard);
  }, listen);
  root.addEventListener("blur", syncKeyboard, listen);
  root.addEventListener("pointerdown", () => {
    keyboard = false;
    searchKbd = false;
    syncKeyboard();
    syncSearchHint();
  }, listen);
  // 押した・右クリックした項目を指す（描き直しても同じ項目を指し続ける）。各項目の処理より先に決める
  const pointAt = (e) => { const n = e.target.closest?.("[role=treeitem]"); if (n && root.contains(n)) { activeKey = n.dataset.key; paintActive(); } };
  root.addEventListener("click", pointAt, { ...listen, capture: true });
  root.addEventListener("contextmenu", pointAt, { ...listen, capture: true });
  root.addEventListener("keydown", (e) => {
    if (e.target !== root || isComposingKey(e)) return;
    const items = treeItems();
    if (!items.length) return;
    const cur = items.find((n) => n.item.key === activeKey) ?? null;
    const at = items.indexOf(cur);
    const node = activeNodes.get(activeKey);
    const go = (n) => { if (!n) return; activeKey = n.item.key; paintActive(true); };
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      if (!node?.treeMenu) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      node.treeMenu(r.left + 24, r.bottom);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    if (key === "ArrowDown") go(cur ? items[Math.min(items.length - 1, at + 1)] : entryItem(items));
    else if (key === "ArrowUp") go(cur ? items[Math.max(0, at - 1)] : entryItem(items));
    else if (key === "Home") go(items[0]);
    else if (key === "End") go(items[items.length - 1]);
    else if (key === "ArrowRight") {
      if (!cur) go(entryItem(items));
      else if (!node?.hasAttribute("aria-expanded")) return;
      else if (node?.getAttribute("aria-expanded") === "false") node.treeExpand(true);
      else go(items[at + 1]?.item.level > cur.item.level ? items[at + 1] : null);
    } else if (key === "ArrowLeft") {
      if (!cur) return;
      if (node?.getAttribute("aria-expanded") === "true") node.treeExpand(false);
      else go(items.slice(0, at).findLast(entry => entry.item.level < cur.item.level));
    } else if (key === "Enter" || key === " ") {
      if (!cur) return;
      node?.treeOpen();
    } else if (key.length === 1 && /\S/.test(key)) {
      // 打った文字で始まる次の項目へ。続けて打つと語で絞る
      const now = Date.now();
      typed = now - typedAt < 800 ? typed + key : key;
      typedAt = now;
      const from = at + 1;
      const found = [...items.slice(from), ...items.slice(0, from)]
        .find((n) => n.item.title.toLowerCase().startsWith(typed.toLowerCase()));
      if (!found) return;
      go(found);
    } else return;
    e.preventDefault();
    keyboard = true;
    syncKeyboard();
  }, listen);

  // ---- 家族（fork した会話の器） ------------------------------------------
  // 元の会話を親の行にし、枝の枝もその下へ平らに並べる。

  const rowOrder = (a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0);
  /** 器に並ぶ行。根が先頭、続けて枝を新しい順に */
  const members = (fam) => [fam.root, ...[...fam.kin].sort(rowOrder)];
  const famWhen = (fam) => Math.max(...members(fam).map((s) => s.lastModified ?? 0));
  const titleOf = (s) => (s.thread ? (s.title ?? "") : s.bot ? botTitle(s) : s.title === "(no title)" ? "" : (s.title ?? ""));
  /**
   * bot の会話の題。会話の題は「🦉 Owl · #checkout-perf › 根の投稿の頭」（core/bots/sessions.mjs の sessionTitle）で、
   * bot とチャンネルは行の印（.row-ch）が示すので、題には根の投稿の頭だけを出す。頭が無ければ bot の名前
   */
  function botTitle(s) {
    const parts = botTitleParts(s);
    return parts.head || directory.bots.get(s.bot.botId)?.name || parts.bot;
  }
  /** 会話の題「🦉 Owl · #checkout-perf › 頭」を { bot, channel, head } に分ける（DM は「🦉 Owl」だけ） */
  function botTitleParts(s) {
    const m = /^(.*?)(?: · #(.*?))?(?: › (.*))?$/su.exec(String(s.title ?? "").trim());
    const bot = (m?.[1] ?? "").replace(/^\S+\s+/u, "");
    return { bot, channel: m?.[2] ?? "", head: m?.[3] ?? "" };
  }
  /** bot の会話の印: bot のアイコンと #チャンネル（DM なら「DM」）。行の時刻の前に置く */
  function botChannelMark(s) {
    const bot = directory.bots.get(s.bot.botId);
    const channel = s.bot.channelId ? channelOf(s.hostId, s.bot.channelId)
      ?? directory.cachedChannel?.(hostOrOwnOrNull(s.hostId), s.bot.channelId) : null;
    const mark = el("span", "row-ch");
    // スレッドの行は、話している bot がいればそのアイコン（人だけのスレッドはアイコンを出さない）。名前は一覧から（題から推さない）
    if (!s.thread || s.bot.botId) {
      const av = botIcon(bot, 'av xs');
      av.setAttribute("aria-hidden", "true");
      mark.append(av);
    }
    const name = channel?.name ?? (s.thread ? "" : botTitleParts(s).channel);   // 一覧をまだ読めていなければ会話の題から（id は出さない）
    // 一時チャットは置き場の名前（# を付けない）
    const where = s.bot.kind === "dm" || channel?.kind === "dm" ? t("channels:side.dm") : channel?.home ? name : name ? `#${name}` : "";
    const label = el("span", "row-ch-name", where);
    mark.append(label);
    if (!channel && s.bot.channelId && s.bot.kind !== "dm") {
      void directory.lookupChannel?.(hostOrOwnOrNull(s.hostId), s.bot.channelId).then(c => {
        if (c) label.textContent = c.home ? t("channels:side.home") : '#' + c.name;
      });
    }
    // 分けたスレッド（枝。channels.branchThread）は「分岐」の札（元のスレッドと同じ題が並ぶので見分ける）
    if (s.thread?.branch) mark.append(el("span", "row-branch", t("channels:feed.branch")));
    if (bot) mark.title = where ? `${bot.name} · ${where}` : bot.name;
    return mark;
  }

  /**
   * fork で生まれた会話の印。題の前に出す。グループから外しても、状態を変えても消えない
   * （「この会話は誰かの続き」という事実は変わらないため）。押せない、見るだけの印
   */
  function forkMark() {
    const svg = svgEl("svg", { class: "forkmark", viewBox: "0 0 16 16", role: "img", "aria-label": t("sidebar.forked") });
    const title = svgEl("title");
    title.textContent = t("sidebar.forked");
    svg.append(title,
      svgEl("path", { d: "M5 4.6v3.4a3 3 0 0 0 3 3h2.6" }),
      svgEl("circle", { cx: 5, cy: 3, r: 1.5 }),
      svgEl("circle", { cx: 12.4, cy: 11, r: 1.5 }));
    return svg;
  }

  /**
   * 畳んだグループの親の行に出す枝の要約。中の様子を開かずに読めるようにする。
   * 印（走っている・裏で待っている・中断・未確認・承認待ち）だけ。状態ごとの件数と枝の本数は出さない
   * （器は根の状態の見出しの下に並び、状態は見出しが言う）
   */
  function famSummary(list) {
    const sum = el("span", "fam-sum");
    // 動きの印（弧・衛星・中断・未読）と、承認待ちの数の ◆ を並べる
    // ほかのホストの枝は、そのホストの稼働状況の写しで印を決める（markStateOf）
    const state = list.some(isRemoteRow) ? combineMarkStates(list, markStateOf) : groupMarkState(list, last);
    const mark = activityMarkNode(state, { runningLabel: t("sidebar.somethingRunning"), stoppedLabel: t("interrupt.groupMark") });
    if (mark) sum.append(mark);
    if (state.waitingCount) sum.append(approvalMark(state.waitingCount));
    return sum;
  }

  function family(fam, level = 2) {
    const list = members(fam);
    const branches = list.slice(1);
    // ほかのホスト（同じ PC の WSL）の家族は、ホスト付きの鍵で開閉を覚える（同じ id の手元の家族と混ぜない）
    const famHost = isRemoteRow(fam.root) ? fam.root.hostId : null;
    const id = famHost ? dirKey(famHost, fam.root.id) : fam.root.id;
    const here = branches.some((s) => isCurrentRow(s));
    const open = expanded.has(id) || (!decided.has(id) && here);
    const box = keyed(el("div", "fam" + (here && !open ? " here" : "")), 'family:' + id, true);
    box.sideFamily = fam;
    box.setAttribute("role", "none");
    const setOpen = (next) => {
      decided.add(id);
      if (next) expanded.add(id); else expanded.delete(id);
      save();
      render();
    };
    addTo(box, describe(fam.root, level, 52, () => row(fam.root, level, { disclosure: {
      open, here, setOpen, list, summary: open ? null : famSummary(branches),
    } })));
    // 外にある枝をここへ落とすと、このグループに入る（状態も根に揃う）
    // 引き込める行か（同じホストの、まだグループに入っていない行）
    const canJoin = () => dragId != null && dragKind === "row" && (famHost
      ? dragHost === famHost && !inFamily.has(dirKey(famHost, dragId)) && Boolean(remoteRowOf(famHost, dragId))
      : !dragHost && !inFamily.has(dragId) && last.sessions.some((x) => x.id === dragId));
    box.addEventListener("dragover", (e) => {
      // スレッドの行はグループに入れない（器は会話のまとまりだけ）
      if (!canJoin()) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      for (const g of root.querySelectorAll(".over")) g.classList.remove("over");
      box.classList.add("over");
    });
    box.addEventListener("dragleave", (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove("over"); });
    box.addEventListener("drop", (e) => {
      if (!canJoin()) return;
      e.preventDefault();
      e.stopPropagation();
      box.classList.remove("over");
      const s = famHost ? remoteRowOf(famHost, dragId) : last.sessions.find((x) => x.id === dragId);
      dragId = null;
      dragKind = null;
      dragHost = null;
      if (s && famHost) remoteWrites?.joinGroup(s, box.sideFamily.root);
      else if (s) onJoinGroup?.(s, box.sideFamily.root);
    });
    const kids = keyed(el("div", open ? "fam-rows" : "fam-rows collapsed"), "family-rows:" + id, true);
    kids.id = famDomId(id);
    kids.setAttribute("role", "group");
    if (open) {
      for (const branch of branches) addTo(kids, chatRow(branch, level + 1, { branch: true }));
      addTo(box, kids);
    }
    return box;
  }

  /**
   * 一覧の行。id が null なら、まだ id の無い新しいセッション（印は付かず、掴めない）
   * @param {number} level ツリーの深さ（作成中 1・状態の見出しの下 2・器の中 3）
   */
  function chatRow(s, level, options) {
    return describe(s, level, 52, () => row(s, level, options));
  }

  function row(s, level, { disclosure, branch = false } = {}) {
    if (isRemoteRow(s)) return remoteRow(s, level, { disclosure, branch });
    const key = `session:${level}:${s.id ?? ''}`;
    const pendingRow = last.pendingRows.get(s.id);
    const markState = rowMarkState(s, last);
    // 分をまたいでも、行に出す相対時刻が同じなら DOM を再利用する。
    const whenText = pendingRow?.visible || markState.sendAt || markState.missed
      ? null : s.id == null ? fmt.justNow() : relTime(s.lastModified);
    const signature = JSON.stringify([s, level, branch,
      disclosure && [disclosure.open, disclosure.here, disclosure.list.map(s => s.id), disclosure.summary?.innerHTML], isCurrentRow(s), last.runningIds.has(s.id), last.waitingIds.has(s.id), last.chromeWaitIds.has(s.id), last.answerWaitIds.has(s.id),
      last.bgWaiting.get(s.id), last.unreadIds.has(s.id), last.interrupted.get(s.id), last.schedules.get(s.id),
      pendingRow, last.backendLabels, document.documentElement.lang, whenText,
      s.bot ? [directory.bots.get(s.bot.botId), s.bot.channelId ? directory.channels.get(s.bot.channelId) : null] : null]);
    const cached = renderedRows.get(key);
    if (cached?.signature === signature && cached.node.isConnected) {
      nextRows.set(key, cached);
      return cached.node;
    }
    const open = s.id == null ? Boolean(last.draft?.title) : isCurrentRow(s);
    const r = rowShell("row side-chat-row" + (open ? " sel" : "") + (disclosure ? " fam-root" : branch ? " fam-branch" : ""), key);
    nextRows.set(key, { signature, node: r });
    const interactive = s.id != null && pendingRow?.kind !== 'new';
    if (pendingRow) r.classList.add('pending-row', `pending-${pendingRow.kind ?? 'move'}`);
    // 開いている会話は白い面（.sel）と aria-selected・aria-current。指している項目（キーボード）とは別に示す
    const openConversation = () => { if (!open) openRow(s.id, null, ownHostIdOrNull()); };
    const menu = disclosure && onFamilyContext
      ? (x, y) => onFamilyContext(s, disclosure.list, x, y)
      : onContext && interactive && ((x, y) => onContext(s, x, y));
    treeItem(r, 's:' + (s.id ?? ""), level, {
      open: openConversation,
      expanded: disclosure?.open,
      expand: disclosure?.setOpen,
      menu,
    });
    if (disclosure) {
      r.setAttribute("aria-controls", "fam-" + s.id);
      if (disclosure.open) r.setAttribute("aria-owns", "fam-" + s.id);
    }
    r.setAttribute("aria-selected", String(open));
    if (open) r.setAttribute("aria-current", "page");
    r.dataset.session = s.id ?? "";
    if (s.thread) r.dataset.thread = `${s.thread.channelId}:${s.thread.threadId}`;
    const title = [];
    // fork で生まれた会話の印。グループから外しても状態を変えても消えない（§4.1）
    if (s.parent?.sessionId && !branch && !disclosure) title.push(forkMark());
    title.push(rowPart("span", "row-t", titleOf(s)));
    // 右クリックと同じメニューを開く「…」。キーボードは一覧の Shift+F10・メニューキーで同じメニュー
    if (menu) title.push(rowMenuPart(t("session.rowMore", { title: titleOf(s) || t("session.untitled") }), menu));
    const meta = [];
    // 行の印は共通の判定（web/sidebar-marks.mjs）。中断・送信予定の理由の字はこの行の今の見た目のまま残す
    const stopped = markState.stopped;
    const moving = Boolean(markState.running || markState.behind);
    const missed = markState.missed;
    const activityMark = activityMarkNode(markState);
    if (activityMark) meta.push(activityMark);
    // 自分で押した中断でないもの（更新・終了・再起動）は理由の字も出す。読み上げは三角の名前が同じことを言うので読ませない
    // 字だけの弱い印。理由の字・作成元の区切りは読み上げない（hidden）
    const quietMark = (className, text, hidden = true) => {
      const mark = el("span", className, text);
      if (hidden) mark.setAttribute("aria-hidden", "true");
      return mark;
    };
    if (stopped && !moving && showsReasonInMeta(stopped)) meta.push(quietMark("row-why", interruptLabel(stopped)));
    if (missed) meta.push(quietMark("row-why", t("schedule.sideMissed")));
    if (s.bot) { r.classList.add("botwait"); meta.push(botChannelMark(s)); }
    // 端末の AI から任された会話の出どころ（⇄ 端末の AI。リモートのバッジと同じ差しの青。docs/specs/remote-relay.md）
    if (s.delegation?.remote) meta.push(el("span", "row-remote", t("session.remoteOrigin.badge", { device: s.delegation.remote.deviceName || "" })));
    if (markState.waiting) meta.push(markNode(markState, { waiting: 'text', waitingLabel: waitingLabel(s.id) }));
    if (pendingRow?.visible) meta.push(pendingLabel(pendingRow.text, pendingRow.queued));
    const when = whenText == null ? null : el("span", "row-when", whenText);
    if (when && !disclosure) meta.push(when);
    if (last.backendLabels && s.backend) meta.push(backendLogo(s.backend, agentTitle(s.backend)));
    const cwd = el("span", "row-cwd");
    // worktree の中の会話は、元の場所の名前に枝分かれの印
    if (s.worktree) { const mark = el("span", "wt-ic"); mark.innerHTML = branchIcon; mark.setAttribute("aria-hidden", "true"); cwd.append(mark); }
    cwd.append(shortDir(s.worktree?.origin ?? s.cwd));
    if (s.cwd) cwd.title = s.worktree ? `${s.worktree.origin} · ${s.cwd}` : s.cwd;
    meta.push(cwd);
    // Pleiad の外で作った会話の作成元（場所だけ。docs/specs/web.md）。cwd の後ろの弱い字で、押せない。Pleiad で作った会話には付けない
    const place = externalPlace(s);
    if (place) {
      r.classList.add("has-origin");
      if (s.cwd) meta.push(quietMark("row-sep", "·"));
      const origin = quietMark("row-origin", placeLabel(place), false);
      origin.title = placeTip(agentTitle(s.backend), place);
      origin.setAttribute("aria-label", origin.title);
      meta.push(origin);
    }
    if (s.unsent) meta.push(el("span", "row-unsent", s.hasDraft ? t("sidebar.unsentDraft") : t("sidebar.unsent")));
    const summary = disclosure?.summary;
    if (summary?.childElementCount) meta.push(summary);
    if (when && disclosure) meta.push(when);
    r.setAttribute("aria-label", [
      titleOf(s) || t("session.untitled"),
      spoken(meta.flatMap(node => node === summary ? [...node.children] : [node])),
    ].filter(Boolean).join(", "));
    const parts = [rowPart("div", "row-title", ...title), rowPart("div", "row-meta", ...meta)];
    if (disclosure) {
      const toggle = el("button", "fam-toggle");
      const label = disclosure.open ? t("sidebar.family.collapse") : t("sidebar.family.expand");
      toggle.type = "button";
      toggle.tabIndex = -1;
      toggle.title = disclosure.here && !disclosure.open ? t("sidebar.family.hereInside") : label;
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("aria-expanded", String(disclosure.open));
      toggle.setAttribute("aria-controls", "fam-" + s.id);
      toggle.append(chevron());
      toggle.onclick = (e) => { e.stopPropagation(); disclosure.setOpen(!disclosure.open); };
      parts.push(toggle);
    }
    rowContents(r, parts);

    r.onclick = event => { if (!event?.target?.closest?.('button')) openConversation(); };
    r.oncontextmenu = (e) => { if (!menu) return; e.preventDefault(); menu(e.clientX, e.clientY); };
    if (!interactive || (s.bot && !s.thread)) return r;   // bot の会話は状態を持たないので、つかんで状態へ落とせない（スレッドは状態を持つ）

    // つかんで別の状態へ落とすと状態が変わる（グループの中の行はそこで外れる）。
    // 同じ状態の空きへ落とせば、状態はそのままグループから外れるだけ。
    // キーボードからは右クリックのメニューで同じことができる
    r.draggable = true;
    r.addEventListener("dragstart", (e) => {
      dragId = s.id;
      dragKind = disclosure ? "group" : "row";
      dragHost = null;
      e.dataTransfer.setData("text/plain", s.id);
      e.dataTransfer.effectAllowed = "move";
      r.classList.add("dragging");
    });
    r.addEventListener("dragend", () => {
      dragId = null;
      dragKind = null;
      dragHost = null;
      r.classList.remove("dragging");
      for (const g of root.querySelectorAll(".over")) g.classList.remove("over");
    });
    return r;
  }

  /**
   * ほかのホストの会話の行（U-5-1 β）。印は手元と同じ決め方を、そのホストの稼働状況で描く。ドラッグは付けない。
   * 開くのは検索の結果と同じ道（onOpen → openFromSearch の hostId）。data-session は付けない（この PC の行を引く DOM の検索に混ざらないように）。
   * ホスト名の接尾辞は hostSuffix（2 つ以上のホストで、絞っていないとき）
   */
  function remoteRow(s, level, { disclosure, branch = false } = {}) {
    const key = `session:${level}:${dirKey(s.hostId, s.id)}`;
    const open = isCurrentRow(s);
    const suffix = hostSuffix(s.hostId);
    const snapshot = markSnapshotFor(s);
    const markState = rowMarkState(s, snapshot);
    // 描く字（相対時刻・言語で変わる文言）を鍵に含める。時間や言語が変われば描き直す
    const when = relTime(s.lastModified);
    const dir = shortDir(s.worktree?.origin ?? s.cwd);
    const agent = last.backendLabels && s.backend ? agentTitle(s.backend) : "";
    const label = titleOf(s) || t("session.untitled");
    const signature = JSON.stringify([s, level, open, suffix, agent, when, dir, label, t("session.rowMore", { title: label }),
      markState, waitingLabel(s.id, snapshot), branch,
      disclosure && [disclosure.open, disclosure.here, disclosure.list.map(s => s.id), disclosure.summary?.innerHTML]]);
    const cached = renderedRows.get(key);
    if (cached?.signature === signature && cached.node.isConnected) {
      nextRows.set(key, cached);
      return cached.node;
    }
    const r = rowShell("row side-chat-row" + (open ? " sel" : "") + (disclosure ? " fam-root" : branch ? " fam-branch" : ""), key);
    nextRows.set(key, { signature, node: r });
    const openConversation = () => { if (!open) openRow(s.id, null, s.hostId); };
    const menu = disclosure && remoteWrites
      ? (x, y) => remoteWrites.familyMenu(s, disclosure.list, x, y)
      : onRemoteContext && ((x, y) => onRemoteContext(s, x, y));
    treeItem(r, itemKey(s), level, { open: openConversation, menu, expanded: disclosure?.open, expand: disclosure?.setOpen });
    const famId = famDomId(dirKey(s.hostId, s.id));
    if (disclosure) {
      r.setAttribute("aria-controls", famId);
      if (disclosure.open) r.setAttribute("aria-owns", famId);
    }
    r.setAttribute("aria-selected", String(open));
    if (open) r.setAttribute("aria-current", "page");
    r.dataset.remoteSession = s.id;
    r.dataset.host = s.hostId;
    const title = [];
    if (s.parent?.sessionId && !branch && !disclosure && movableHost(s.hostId)) title.push(forkMark());
    title.push(rowPart("span", "row-t", titleOf(s)));
    if (menu) title.push(rowMenuPart(t("session.rowMore", { title: label }), menu));
    const meta = [];
    if (suffix) meta.push(rowPart("span", "row-src", suffix));
    const activityMark = activityMarkNode(markState);
    if (activityMark) meta.push(activityMark);
    if (markState.stopped && !markState.running && !markState.behind && showsReasonInMeta(markState.stopped)) meta.push(rowPart("span", "row-why", interruptLabel(markState.stopped)));
    if (markState.missed) meta.push(rowPart("span", "row-why", t("schedule.sideMissed")));
    if (markState.waiting) meta.push(markNode(markState, { waiting: 'text', waitingLabel: waitingLabel(s.id, snapshot) }));
    if (!disclosure) meta.push(rowPart("span", "row-when", when));
    if (agent) meta.push(backendLogo(s.backend, agent));
    meta.push(rowPart("span", "row-cwd", dir));
    const summary = disclosure?.summary;
    if (summary?.childElementCount) meta.push(summary);
    if (disclosure) meta.push(rowPart("span", "row-when", when));
    r.setAttribute("aria-label", [label, suffix, activityMark && spoken([activityMark]), markState.waiting && waitingLabel(s.id, snapshot), when, agent, dir].filter(Boolean).join(", "));
    const parts = [rowPart("div", "row-title", ...title), rowPart("div", "row-meta", ...meta)];
    if (disclosure) {
      const toggle = el("button", "fam-toggle");
      const toggleLabel = disclosure.open ? t("sidebar.family.collapse") : t("sidebar.family.expand");
      toggle.type = "button";
      toggle.tabIndex = -1;
      toggle.title = disclosure.here && !disclosure.open ? t("sidebar.family.hereInside") : toggleLabel;
      toggle.setAttribute("aria-label", toggleLabel);
      toggle.setAttribute("aria-expanded", String(disclosure.open));
      toggle.setAttribute("aria-controls", famId);
      toggle.append(chevron());
      toggle.onclick = (e) => { e.stopPropagation(); disclosure.setOpen(!disclosure.open); };
      parts.push(toggle);
    }
    rowContents(r, parts);
    r.onclick = event => { if (!event?.target?.closest?.('button')) openConversation(); };
    r.oncontextmenu = (e) => { if (!menu) return; e.preventDefault(); menu(e.clientX, e.clientY); };
    // 状態を書けるホスト（同じ PC の WSL）の行は、手元の行と同じに別の状態へ落とせる
    if (movableHost(s.hostId)) {
      r.draggable = true;
      r.ondragstart = (e) => {
        dragId = s.id; dragKind = disclosure ? "group" : "row"; dragHost = s.hostId;
        e.dataTransfer.setData("text/plain", s.id);
        e.dataTransfer.effectAllowed = "move";
        r.classList.add("dragging");
      };
      r.ondragend = () => {
        dragId = null; dragKind = null; dragHost = null;
        r.classList.remove("dragging");
        for (const g of root.querySelectorAll(".over")) g.classList.remove("over");
      };
    }
    return r;
  }

  const NONE_STATUS_VALUE = "__none__";
  const drawSidebarFilter = mountSidebarFilter && $("filterMount") ? mountSidebarFilter($("filterMount")) : null;

  function filterConditions() {
    const out = [];
    if (filter.backends.length) out.push({ kind: "agent", values: [...filter.backends] });
    if (filter.dir != null) out.push({ kind: "folder", values: [filter.dir] });
    if (filter.status !== undefined) out.push({ kind: "status", values: [filter.status ?? NONE_STATUS_VALUE] });
    if (filter.period) out.push({ kind: "period", values: [String(filter.period)] });
    if (filter.origin) out.push({ kind: "origin", values: [filter.origin] });
    if (hostFilter() != null) out.push({ kind: "host", values: [hostFilter()] });
    if (fullNames) out.push({ kind: "display", values: ["fullNames"] });
    if (searchBox.value.trim()) {
      if (scope.speaker !== "any") out.push({ kind: "speaker", values: [scope.speaker] });
      const include = [...(scope.delegated ? ["delegated"] : []), ...(scope.tools ? ["tools"] : [])];
      if (include.length) out.push({ kind: "include", values: include });
    }
    return out;
  }

  function applyFilterConditions(next) {
    filter.backends = [];
    filter.dir = null;
    filter.status = undefined;
    filter.period = 0;
    filter.origin = null;
    filter.host = null;             // 条件に host が無ければ「すべて」（ほかの絞り込みを変えても、選んだ値は次の条件で戻る）
    fullNames = false;
    // 語が空のときは、語にだけ効く条件（話者・含む）は出てこない。消さずに前の値を残す
    if (searchBox.value.trim()) {
      scope.speaker = "any";
      scope.delegated = false;
      scope.tools = false;
    }
    for (const condition of next) {
      if (condition.kind === "agent") filter.backends = [...condition.values];
      else if (condition.kind === "folder") filter.dir = condition.values[0] ?? null;
      else if (condition.kind === "status") filter.status = condition.values[0] === NONE_STATUS_VALUE ? null : condition.values[0];
      else if (condition.kind === "period") filter.period = Number(condition.values[0]) || 0;
      else if (condition.kind === "origin") filter.origin = ORIGINS.includes(condition.values[0]) ? condition.values[0] : null;
      else if (condition.kind === "host") filter.host = condition.values[0] ?? null;
      else if (condition.kind === "speaker") scope.speaker = condition.values[0] ?? "any";
      else if (condition.kind === "include") {
        scope.delegated = condition.values.includes("delegated");
        scope.tools = condition.values.includes("tools");
      }
      else if (condition.kind === "display") fullNames = condition.values.includes("fullNames");
    }
    root.classList.toggle("full-names", fullNames);
    save();
    render();
  }

  // 絞り込みの候補は、一覧のデータが変わらない間（面の切り替えなど）は同じ。行ごとに数え直さない。
  let filterKindsCache = null;
  function hostHint(h) {
    // 届かないホストの状態は、ホストを絞り込む選択肢の説明にだけ出す（常に見える一覧には出さない）
    const missed = directory.unreached.find(u => u.hostId === h.id);
    if (!missed && h.askable) return undefined;
    return hostStatusText(missed ? missed.state : h.state);
  }
  function filterKinds() {
    const cache = filterKindsCache;
    const hosts = hostsNow();
    if (cache && cache.face === face && cache.sessions === last.sessions && cache.threads === last.threads && cache.statuses === last.statuses
      && cache.labels === last.backendLabels && cache.hosts === hosts && cache.host === filter.host && cache.origin === filter.origin
      && cache.desktop === Boolean(desktopBridge(globalThis)) && cache.lang === lang) return cache.value;
    const dirs = new Map();
    for (const s of last.sessions) { const dir = s.worktree?.origin ?? s.cwd; if (dir) dirs.set(dir, (dirs.get(dir) ?? 0) + 1); }
    const counts = new Map();
    for (const s of [...last.sessions.filter((s) => !s.bot), ...last.threads]) { const k = statusKey(s); counts.set(k, (counts.get(k) ?? 0) + 1); }
    const agents = new Map(Object.entries(last.backendLabels ?? {}));
    for (const s of last.sessions) if (s.backend && !agents.has(s.backend)) agents.set(s.backend, agentTitle(s.backend));
    const externalCount = last.sessions.filter((s) => externalPlace(s) != null).length;
    const value = [
      { id: "agent", label: t("sidebar.filter.agent"), multi: true, options: [...agents].map(([id, label]) => ({ value: id, label, hint: String(last.sessions.filter(s => s.backend === id).length) })) },
      { id: "folder", label: t("chat.composer.cwd"), allLabel: t("sidebar.filter.all"), options: [...dirs].sort((a, b) => b[1] - a[1]).map(([dir, count]) => ({ value: dir, label: shortDir(dir) || dir, title: dir, hint: String(count) })) },
      { id: "status", label: t("sidebar.filter.status"), allLabel: t("sidebar.filter.all"), options: groupOrder().map((st) => ({ value: st ?? NONE_STATUS_VALUE, label: st ?? t("session.status.none"), hint: String(counts.get(st) ?? 0) })) },
      { id: "period", label: t("sidebar.filter.period"), allLabel: t("sidebar.filter.all"), options: PERIODS.filter(Boolean).map((days) => ({ value: String(days), label: periodLabel(days) })) },
      // 作成元は、Pleiad の外で作った会話が一覧にあるときだけ（無ければ選ぶ意味がない）
      ...(externalCount > 0 || filter.origin ? [{ id: "origin", label: t("session.origin.filter.key"), allLabel: t("sidebar.filter.all"), options: [
        { value: "pleiad", label: t("session.origin.filter.pleiad"), hint: String(last.sessions.length - externalCount) },
        { value: "external", label: t("session.origin.filter.external"), hint: String(externalCount) },
      ] }] : []),
      // ホストの絞り込みは 2 つ以上のホストがあるときだけ。1 つなら出さない（U-4-3）
      ...(hostsNow().length >= 2 ? [{ id: "host", label: t("sidebar.filter.host"), allLabel: t("sidebar.filter.allHosts"),
        options: hostsNow().map((h) => ({ value: h.id, label: hostName(h.id), hint: hostHint(h) })) }] : []),
      { id: "speaker", label: t("sidebar.filter.speaker"), requiresQuery: true, allLabel: t("sidebar.filter.all"), options: [
        { value: "user", label: t("sidebar.filter.speakerUser") },
        { value: "assistant", label: t("sidebar.filter.speakerAssistant") },
      ] },
      { id: "include", label: t("sidebar.filter.include"), requiresQuery: true, multi: true, options: [
        { value: "delegated", label: t("sidebar.filter.includeDelegated") },
        { value: "tools", label: t("sidebar.filter.includeTools") },
      ] },
      // 2 行で切れるチャンネル・フォルダー・スレッドの名前を全部出す。bot の面だけ
      ...(face === "channels" ? [{ id: "display", label: t("sidebar.filter.display"), options: [
        { value: "fullNames", label: t("sidebar.filter.fullNames") },
      ] }] : []),
    ];
    filterKindsCache = { face, sessions: last.sessions, threads: last.threads, statuses: last.statuses, labels: last.backendLabels,
      hosts, host: filter.host, origin: filter.origin, desktop: Boolean(desktopBridge(globalThis)), lang, value };
    return value;
  }

  function renderChips() {
    const current = last.sessions.find(s => s.id === last.currentId);
    const outside = $("filterOutside");
    if (outside) setShownOnChange(outside, Boolean(current) && !matchesFilter(current), { kind: "fast" });
    drawSidebarFilter?.({ kinds: filterKinds(), value: filterConditions(), query: searchBox.value, onChange: applyFilterConditions });
  }

  function periodLabel(days) {
    return days === 1 ? t("sidebar.filter.periodToday") : days === 7 ? t("sidebar.filter.period7") : days === 30 ? t("sidebar.filter.period30") : t("sidebar.filter.all");
  }

  // ---- 検索 --------------------------------------------------------------
  // 語があるときは、状態の木をやめて会話の平らな結果の一覧（role=listbox）にする。題・状態・場所の一致は手元で即座に出し、
  // 120ms 待って sessions.search（本文まで。core/session-search.mjs）の結果が届いたら置き換える。語を消せばいつもの木へ戻る
  // （開閉の状態はそのまま）。

  const searchBox = $("q");
  const scope = { speaker: "any", delegated: false, tools: false };   // 語があるときだけ効く絞り込み。覚えない
  let recentSearches = loadRecentSearches();
  let remote = null;            // 本文まで探した最後の結果 { key, sig, at, result }（result が null なら失敗）
  let wanted = null;            // 問い合わせを予約した・送っているキー
  let remoteTimer = 0, remoteSeq = 0, partialTimer = 0, partialPolls = 0;
  let listSig = "";             // 会話の一覧が動いたことを知る目印（動いたら結果を取り直す）
  let resultNodes = [];         // 結果の行（↑↓ で選べるもの）
  let optionAt = -1;            // 指している結果の位置
  let optionId = null;          // 描き直しても同じ会話を指し続ける
  let recentAt = -1;            // 指している「最近の検索」の位置
  let searchKbd = false;        // 検索欄で ↑↓ を使った（下に操作キーの一行を出す）
  let searchOn = false;         // いま結果の一覧を出している

  searchBox.title = t("sidebar.search.title", { key: searchShortcutLabel() });
  searchBox.setAttribute("aria-keyshortcuts", searchShortcutAria());

  // ワークスペースも入れる（切り替える前に送った問い合わせの答えを、新しいワークスペースの結果として出さない）
  const searchKey = (q) => JSON.stringify([storedWorkspace(statusWorkspace), q, filter.backends, filter.dir, filter.status === undefined ? 0 : [filter.status], filter.period, filter.origin, hostFilter(), scope.speaker, scope.delegated, scope.tools, sortMode]);

  const searchInput = (q) => ({
    query: q,
    filters: {
      ...(filter.backends.length ? { backends: [...filter.backends] } : {}),
      ...(filter.dir != null ? { cwd: filter.dir } : {}),
      ...(filter.status !== undefined ? { status: filter.status } : {}),
      ...(filter.period ? { since: periodSince(filter.period) } : {}),
      ...(filter.origin ? { origin: filter.origin } : {}),
      ...(scope.speaker !== "any" ? { speaker: scope.speaker } : {}),
      ...(scope.delegated ? { includeDelegated: true } : {}),
      ...(scope.tools ? { includeToolInputs: true } : {}),
    },
    sort: sortMode,
    hitsPerSession: 1,
  });

  /** 語を消した・結果の一覧をやめた。待っている問い合わせと結果を捨てる */
  function resetRemote() {
    remoteSeq++;
    clearTimeout(remoteTimer);
    clearTimeout(partialTimer);
    remote = null;
    wanted = null;
    partialPolls = 0;
    optionAt = -1;
    optionId = null;
    resultNodes = [];
    if (searchOn) { searchOn = false; paintMode(false); }
  }

  /** 結果が要るのに、今の条件の答えが無い（または一覧が動いた）ときだけ、少し待ってから問い合わせる */
  function wantRemote(q) {
    if (!onSearch && !channelsLink) return;
    const key = searchKey(q);
    if (remote?.key === key && remote.sig === listSig) return;
    if (wanted === key) return;
    wanted = key;
    clearTimeout(remoteTimer);
    // 同じ条件で一覧だけが動いたときは、問い合わせの間隔に下限を置く
    const same = remote?.key === key;
    const wait = same ? Math.max(SEARCH_WAIT_MS, SORT_POLL_MS - (Date.now() - remote.at)) : SEARCH_WAIT_MS;
    remoteTimer = setTimeout(() => fetchRemote(q, key), wait);
  }

  async function fetchRemote(q, key) {
    const seq = ++remoteSeq;
    const sig = listSig;
    // チャンネルの投稿も同時に探す（channels.search。失敗しても会話の結果は出す）
    const input = searchInput(q);
    const searchSessions = async () => {
      if (!searchHosts) return onSearch ? onSearch(input) : null;
      // ホストで絞っているときは、そのホストにだけ問い合わせる（ほかのホストの当たりを結果に混ぜない。searchKey にも絞り込みが入っている）
      return searchAcrossHosts({ hosts: searchHosts.hosts().filter((h) => hostPass(h.id)), search: searchHosts.search, input });
    };
    const [result, posts, names] = await Promise.all([
      onSearch || searchHosts ? Promise.resolve().then(searchSessions).catch(() => null) : null,
      channelsLink?.searchPosts ? channelsLink.searchPosts(q).catch(() => []) : [],
      channelsLink?.searchNames && !filtering() && scope.speaker === 'any' ? channelsLink.searchNames(q, parseTerms(q)).catch(() => []) : [],
    ]);
    if (seq !== remoteSeq) return;                 // もっと新しい問い合わせが走っている
    wanted = null;
    if (searchBox.value.trim() !== q || searchKey(q) !== key) return;   // 打ち直した（次の問い合わせは予約済み）
    remote = { key, sig, at: Date.now(), result, names, posts: Array.isArray(posts) ? posts : [] };
    clearTimeout(partialTimer);
    if (result?.partial && partialPolls < PARTIAL_POLL_MAX) {
      partialPolls++;
      partialTimer = setTimeout(() => { if (remote) remote.sig = null; render(); }, PARTIAL_POLL_MS);
    } else partialPolls = 0;
    render();
  }

  /** 結果の 1 行分のデータ。手元の照合（題・状態・場所）とサーバーの結果を同じ形にそろえる */
  /**
   * 会話の結果に、チャンネルの当たり（名前の一致・投稿の本文）を混ぜる（脇の 2 タブを横断する検索）。
   * 名前の一致は手元で即座に先頭へ、投稿は会話の本文と同じ問い合わせで届いてから（新しい順なら会話と時刻で混ぜ、関連度順なら会話の後）。
   * Chats の絞り込み（場所・状態・エージェント・期間）をかけている間は会話だけを探す（チャンネルには当てはまらない）
   */
  function resultRows(q) {
    const base = sessionResultRows(q);
    const withChannels = Boolean(channelsLink) && !filtering() && scope.speaker === "any";
    const terms = parseTerms(q);
    const names = withChannels ? channelsLink.matchNames(terms) : [];
    const dmThreads = withChannels ? last.threads.flatMap(s => {
      const c = directory.channels.get(s.thread.channelId);
      const bot = c?.kind === "dm" && [...directory.bots.values()].find(b => b.dmChannelId === c.id);
      return bot && matchLocal(s, terms) ? [{ id: `dm-thread:${s.id}`, channelId: c.id,
        threadId: s.thread.threadId, channelName: bot.name, title: titleOf(s), lastModified: s.lastModified, dmThread: true }] : [];
    }) : [];
    if (withChannels && remote?.key === searchKey(q)) {
      const known = new Set(names.map(r => r.id));
      for (const row of remote.names ?? []) if (!known.has(row.id)) names.push(row);
    }
    names.push(...dmThreads);
    const posts = withChannels && remote?.key === searchKey(q) ? remote.posts ?? [] : [];
    const merged = sortMode === "recent"
      ? [...base.rows, ...posts].sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0))
      : [...base.rows, ...posts];
    return { ...base, total: base.total + names.length + posts.length, rows: [...names, ...merged], mixed: names.length + posts.length > 0,
      sources: withChannels && (directory.channels.size > 0 || names.length > 0 || posts.length > 0) };
  }

  function sessionResultRows(q) {
    const byId = new Map(last.sessions.map((s) => [s.id, s]));
    const terms = parseTerms(q);
    const local = [...last.sessions, ...last.threads.filter(isHomeThread)].flatMap(s => {
      if (!matchesFilter(s)) return [];
      const hit = matchLocal(s, terms);
      return hit ? [{ session: s, ...hit }] : [];
    });
    const rows = localOrder(local, sortMode).map(({ session: s }) => ({
      id: s.id, session: s, title: titleOf(s), status: s.status ?? null, cwd: s.cwd ?? "", backend: s.backend, lastModified: s.lastModified,
      parent: null, count: 0, hit: null,
    }));
    const key = searchKey(q);
    if (remote?.key === key && remote.result) {
      const r = remote.result;
      const known = new Set(r.sessions.map(x => x.sessionId));
      const homeMatches = rows.filter(x => isHomeThread(x.session) && !known.has(x.id));
      return {
        server: true,
        total: r.total + homeMatches.length,
        partial: Boolean(r.partial),
        rows: [...r.sessions.map((x) => ({
          id: x.sessionId, hostId: hostOrOwnOrNull(x.hostId), hostName: r.hostNames?.[hostOrOwnOrNull(x.hostId)] ?? '', session: byId.get(x.sessionId) ?? null, title: x.title === "(no title)" ? "" : x.title, status: x.status,
          cwd: x.cwd, backend: x.backend, lastModified: x.lastModified,
          parent: x.parentSessionId ? { id: x.parentSessionId, title: byId.get(x.parentSessionId)?.title ?? "" } : null,
          count: x.hitCount, hit: x.hits?.[0] ?? null, origin: x.origin,
        })), ...homeMatches],
        unreached: r.unreached ?? [],
        hostNames: r.hostNames ?? {},
      };
    }
    // 本文まで探す口が無い・探すのに失敗したときは、手元の結果が最終
    return { server: !onSearch || remote?.key === key, total: rows.length, partial: false, rows };
  }

  /** 一致の範囲に下線と太字（会話の中の検索と同じ印） */
  function openResult(r) {
    const q = searchBox.value.trim();
    if (q) { recentSearches = pushRecentSearch(recentSearches, q, RECENT_SEARCH_MAX); try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(recentSearches)); } catch { /* 保存できなくても動く */ } }
    if (r.channelId) { channelsLink?.open(r); frame?.closeList(); return; }
    const hit = r.hit?.uuid ? r.hit : null;
    openRow(r.id, hit ? { uuid: hit.uuid, role: hit.role, query: q, speaker: scope.speaker } : null, r.hostId ?? null);
  }

  function resultView(r, index, terms, sources, multiHost = false) {
    const key = `${placeKeyOrId(r.hostId, r.id)}:${index}`;
    const matched = (text) => ({ text, ranges: findRanges(text, terms) });
    const when = r.lastModified ? relTime(r.lastModified) : '';
    const meta = [];
    if (r.channelId) {
      const place = r.dmThread ? r.channelName : r.postId ? `#${r.channelName}` : t("channels:side.sections.channels");
      meta.push({ className: "row-src", text: place });
      if (when) meta.push({ className: "row-when", text: when });
      const title = r.postId ? `${r.who ? `${r.who}: ` : ""}${r.snippet}` : r.dmThread ? r.title : `#${r.title}`;
      return { key, channel: r.channelId, post: r.postId, meta, open: () => openResult(r),
        heading: r.postId ? undefined : { ...matched(r.title), hash: !r.dmThread },
        excerpt: r.postId ? { ...matched(r.snippet), who: r.who } : undefined,
        label: [title, r.dmThread ? r.channelName : `#${r.channelName}`, when].filter(Boolean).join(", ") };
    }
    if (sources) meta.push({ className: "row-src", text: t("channels:side.home") });
    if (multiHost && r.hostName) meta.push({ className: "row-src", text: r.hostName });
    meta.push({ className: "row-when", text: when });
    if (last.backendLabels && r.backend) meta.push({ className: "row-be-slot", text: "", logo: backendLogo(r.backend, agentTitle(r.backend)) });
    if (r.status) meta.push({ className: "row-st", text: r.status });
    if (r.parent) meta.push({ className: "row-from", text: r.parent.title ? t("sidebar.search.delegated", { parent: r.parent.title }) : t("sidebar.search.delegatedNoParent") });
    else meta.push({ className: "row-cwd", text: shortDir(r.session?.worktree?.origin ?? r.cwd), title: r.cwd || undefined });
    const place = externalPlace(r.session ?? r);
    if (place) meta.push({ className: "row-origin", text: placeLabel(place), title: placeTip(agentTitle(r.backend), place) });
    // i18n-dynamic: sidebar.search.who.
    const who = r.hit ? t(`sidebar.search.who.${r.hit.role}`) : "";
    const spoken = r.hit ? t("sidebar.search.rowWho", { who, text: r.hit.excerpt }) : "";
    return { key, session: r.id ?? "", selected: r.id === last.currentId && !isRemoteHost(r.hostId), meta, open: () => openResult(r),
      heading: { ...matched(r.title), count: r.count, countLabel: r.count > 0 ? t("sidebar.search.hits", { count: r.count }) : undefined },
      excerpt: r.hit ? { text: r.hit.excerpt, ranges: r.hit.ranges, who, tool: r.hit.role === "tool", cropped: (r.hit.ranges?.[0]?.[0] ?? 0) >= 16 } : undefined,
      label: [r.title || t("session.untitled"), spoken, r.count > 0 ? t("sidebar.search.rowHits", { count: r.count }) : "", when].filter(Boolean).join(", "),
      context: onContext && r.session ? (x, y) => onContext(r.session, x, y) : undefined };
  }

  function searchResult(index) {
    const node = el("div", "side-search-result");
    node.sidebarSearchIndex = index;
    return node;
  }
  function renderResults(q) {
    if (!searchOn) { searchOn = true; paintMode(true); }
    wantRemote(q);
    const { server, total, partial, rows, mixed, sources, hostNames = {} } = resultRows(q);
    const multiHost = Object.keys(hostNames).length > 1;
    const terms = parseTerms(q);
    wait = null;
    plan = createSidebarTree();
    resultNodes = rows;
    rows.forEach((r, i) => {
      const key = `result:${placeKeyOrId(r.hostId, r.id)}`;
      addTo(plan.tree, deferred(key, 64, () => {
        const signature = JSON.stringify([r, i, terms, sources, document.documentElement.lang, Math.floor(Date.now() / 60000)]);
        const cached = renderedRows.get(key);
        const row = cached?.signature === signature && cached.node.isConnected ? cached : {
          signature, node: searchResult(i),
        };
        nextRows.set(key, row);
        return row.node;
      }));
    });
    const footer = server && total > rows.length ? t("sidebar.search.more", { count: total - rows.length })
      : server && !rows.length ? (sources ? t("channels:side.search.none") : t("sidebar.search.none")) : "";
    setSearchResults(rows.map((r, i) => resultView(r, i, terms, sources, multiHost)), footer);
    if (footer) {
      const note = el("div", "empty", footer);
      note.setAttribute("role", "none");
      addTo(plan.tree, note);
    }
    // 描き直しても、指していた会話を指し続ける
    optionAt = optionId == null ? -1 : resultNodes.findIndex((r) => r.id === optionId);
    showPlan();
    // 件数・弧（写しを読み込み中）・並び替え
    setShownOnChange($("resHead"), true);
    const countText = mixed ? t("channels:side.search.count", { count: total }) : t("sidebar.search.count", { count: total });
    $("resCount").textContent = countText;
    $("resArc").replaceChildren(...(partial ? [runMark(t("sidebar.search.searching"))] : []));
    const sort = $("resSort");
    sort.setAttribute("aria-pressed", String(sortMode === "recent"));
    sort.querySelector("span").textContent = sortMode === "recent" ? t("sidebar.search.sort.recent") : t("sidebar.search.sort.relevance");
    sort.title = sortMode === "recent" ? t("sidebar.search.sort.toRelevance") : t("sidebar.search.sort.toRecent");
    sort.setAttribute("aria-label", sort.title);
    // 読み上げは、本文まで探した結果が届いてから 1 度（手元の結果で 2 度言わない）
    if (server && !partial) $("resLive").textContent = rows.length ? countText : sources ? t("channels:side.search.none") : t("sidebar.search.none");
    renderChips();
    syncSearchHint();
  }

  /** 一覧の入れ物を、結果（listbox・平ら）といつもの木（tree）で切り替える */
  function paintMode(on) {
    if (!on) setSearchResults?.([], "");
    // Channels のタブを見ていても、語がある間は結果の一覧（この #groups）を出す（web/channels-side.css）
    const leavingSearch = !on && root.classList.contains("flat");
    document.documentElement.classList.toggle("side-searching", on);
    if (leavingSearch && face === 'channels') moreChannels?.(true);
    root.setAttribute("role", on ? "listbox" : "tree");
    root.setAttribute("aria-label", on ? t("sidebar.search.results") : t("sidebar.list"));
    root.classList.toggle("flat", on);
    root.tabIndex = on ? -1 : 0;
    if (on) root.removeAttribute("aria-activedescendant");
    setShownOnChange($("resHead"), on);
    if (!on) { $("resArc").replaceChildren(); $("resLive").textContent = ""; searchBox.removeAttribute("aria-activedescendant"); syncSearchHint(); }
  }

  /** 検索欄まわり（消すボタン・展開の状態）を語に合わせる */
  function syncSearchBar(q) {
    setShownOnChange($("qClear"), Boolean(searchBox.value), { kind: "fast" });
    searchBox.setAttribute("aria-expanded", String(Boolean(q) || recentOpen));
  }

  /** ↑↓ で指している結果に印（輪）と aria-activedescendant を付ける */
  function paintOption(scroll = true) {
    const result = resultNodes[optionAt];
    optionId = result?.id ?? null;
    if (result && scroll) viewport.reveal(optionAt);
    const id = `side-opt-${optionAt}`;
    const node = result && $(id);
    for (const n of root.querySelectorAll('[role="option"]')) {
      n.classList.toggle("active", n === node);
      n.setAttribute("aria-selected", String(n === node));
    }
    if (node) searchBox.setAttribute("aria-activedescendant", node.id);
    else if (recentOpen && recentAt >= 0) searchBox.setAttribute("aria-activedescendant", `side-recent-${recentAt}`);
    else searchBox.removeAttribute("aria-activedescendant");
  }

  /** 検索欄に入っていて ↑↓ を使った間だけ、脇の下に操作キーの一行 */
  function syncSearchHint() {
    setShownOnChange($("searchHint"), searchKbd && document.activeElement === searchBox && (searchOn || recentOpen), { kind: "fast" });
  }

  // 最近の検索。空の検索欄に入ったときだけ候補に出す（design-system §2.4「入力する所は選択肢も出す」）
  let recentOpen = false;
  const showRecent = mountRecentSearch(searchBox);
  function closeRecent() {
    if (!recentOpen) return;
    recentOpen = false;
    recentAt = -1;
    showRecent();
    syncSearchBar(searchBox.value.trim());
    paintOption(false);
    syncSearchHint();
  }
  function syncRecent() {
    const show = document.activeElement === searchBox && !searchBox.value && recentSearches.length > 0;
    if (!show) { closeRecent(); return; }
    recentOpen = true;
    showRecent({ words: recentSearches, active: recentAt, label: t("sidebar.search.recent"), select: useRecent, close: closeRecent });
    syncSearchBar(searchBox.value.trim());
    paintOption(false);
    syncSearchHint();
  }

  function useRecent(word) {
    searchBox.value = word;
    recentAt = -1;
    render();
    syncRecent();
  }

  searchBox.addEventListener("focus", syncRecent, listen);
  searchBox.addEventListener("blur", () => {
    searchKbd = false;
    syncSearchHint();
    queueMicrotask(() => { if (!listen.signal.aborted && document.activeElement !== searchBox) closeRecent(); });
  }, listen);
  searchBox.addEventListener("input", () => {
    optionAt = -1;
    optionId = null;
    recentAt = -1;
    render();
    syncRecent();
  }, listen);
  $("qClear").onclick = () => { searchBox.value = ""; optionAt = -1; optionId = null; render(); searchBox.focus(); syncRecent(); };
  $("resSort").onclick = () => { sortMode = sortMode === "recent" ? "relevance" : "recent"; save(); render(); };
  searchBox.addEventListener("keydown", (e) => {
    if (isComposingKey(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const searching = searchBox.value.trim() !== "";
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey) {
      const down = e.key === "ArrowDown";
      if (searching && resultNodes.length) {
        e.preventDefault();
        searchKbd = true;
        optionAt = down ? (optionAt + 1) % resultNodes.length : (optionAt - 1 + resultNodes.length) % resultNodes.length;
        paintOption();
        syncSearchHint();
      } else if (recentOpen) {
        e.preventDefault();
        searchKbd = true;
        if (down && recentAt === recentSearches.length - 1) {
          // 最近の検索の末尾から先は、いつもの一覧（木）へ
          closeRecent();
          enterTree();
          return;
        }
        recentAt = down ? recentAt + 1 : Math.max(-1, recentAt - 1);
        syncRecent();
      } else if (down && !searching) {
        // 検索欄で ↓ を押すと一覧の先頭の行へ入る
        e.preventDefault();
        enterTree();
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (recentOpen && recentAt >= 0) { e.preventDefault(); useRecent(recentSearches[recentAt]); return; }
      const result = searching ? resultNodes[Math.max(0, optionAt)] : null;
      if (result) { e.preventDefault(); openResult(result); }
      return;
    }
    if (e.key === "Escape") {
      // 語があれば消していつもの一覧へ戻る（会話の中の検索・narrow の引き出しの Esc には伝えない）
      if (searchBox.value) { e.preventDefault(); searchBox.value = ""; optionAt = -1; optionId = null; render(); syncRecent(); }
      else if (recentOpen) { e.preventDefault(); closeRecent(); }
      else searchBox.blur();
    }
  }, listen);

  function enterTree() {
    const first = treeItems().find(entry => entry.item.row);
    if (!first) return;
    activeKey = first.item.key;
    keyboard = true;
    root.focus();
    paintActive(true);
  }

  // ---- 浮く面 --------------------------------------------------------------

  const pops = ["iconPop"];
  const closePops = (except) => {
    for (const id of pops) {
      if (id !== except) {
        if (id === "iconPop") closeEmojiPicker();
        else hideEl($(id));
      }
    }
  };
  document.addEventListener("click", (e) => { if (!e.target.closest(".pop")) closePops(); }, listen);
  document.addEventListener("keydown", (e) => { if (!isComposingKey(e) && e.key === "Escape") closePops(); }, listen);

  $("settings").onclick = (e) => {
    e.stopPropagation();
    closePops();
    onSettings();
  };

  function li(label, hint, on, onClick, logo) {
    const b = el("button", "li" + (on ? " on" : ""));
    b.type = "button";
    if (logo) b.append(logo);
    b.append(el("span", "lbl", label));
    if (hint != null) b.append(el("span", "hint", hint));
    b.onclick = onClick;
    return b;
  }

  // ---- アイコン選択（絵文字ピッカー）。既定はフォルダ。人間が選ぶ経路。AI は set_status で同じ値を渡せる ----

  function openIconPicker(st, anchor) {
    if (st == null) return;                                 // 「状態なし」にアイコンは付けない
    closePops("iconPop");
    openEmojiPicker({
      anchor,
      within: $("sidebar"),
      title: t("sidebar.emoji.title", { status: st }),
      current: iconOf(st) ?? "",
      onPick: (e) => onSetIcon?.(st, e),
      onReset: () => onSetIcon?.(st, ""),
    });
  }

  $("clearFilterOutside").onclick = () => { filter.backends = []; filter.dir = null; filter.status = undefined; filter.period = 0; filter.origin = null; filter.host = null; save(); render(); };
  // ワークスペースを切り替えたら、端末ごとの絞り込み（場所・エージェント・期間・作成元・ホスト）を外し、検索の語・結果・追加条件も消す
  // （前のワークスペースの条件や結果を新しい一覧に残さない）。状態の絞り込みはワークスペースごとに持つので外さない
  // （onCurrentWorkspace の applyStatusWorkspace が新しいワークスペースの分を読む。ここで消すと保存した分まで消える）
  document.addEventListener("pleiad:workspace-switched", () => {
    filter.backends = []; filter.dir = null; filter.period = 0; filter.origin = null; filter.host = undefined;
    scope.speaker = "any"; scope.delegated = false; scope.tools = false;
    searchBox.value = "";
    resetRemote();
    closeRecent();
    syncSearchBar("");
    dirty = true;
    save(); render();
  }, listen);
  if ($("newSession")) $("newSession").onclick = newChat;
  // 一覧の空白の右クリック（行や見出しの上は各自のメニュー）
  root.oncontextmenu = (e) => {
    if (!onListContext || e.target.closest(".row,.grp-head")) return;
    e.preventDefault();
    onListContext(e.clientX, e.clientY);
  };

  function connectFrameList(nextFace, props) {
    if (props.active) {
      frame = props;
      queueMicrotask(() => {
        if (frame !== props) return;
        if (face !== nextFace) side.setFace(nextFace);
        else if (dirty) render();
      });
    }
    return () => { if (frame === props) frame = null; };
  }

  const side = {
    refreshChannelExtras() { if (face === 'channels' && !skeletal) render(); },
    connectFrameList,
    frameLists: viewport.createLists(connectFrameList, () => scrollTopNow),
    // 骨組みの間は描き直さない（古い空の一覧で骨組みを消さない）。次の render が置き換える
    // 一覧を開いた（見える）ときは、見えない間だけ小さい一覧だった行を、全部へ広げ直す（onVisible。web/session-list-sync.mjs）
    redraw() {
      if (isVisible()) { onVisible?.(); if (face === 'channels') moreChannels?.(true); }
      if (dirty && isVisible() && !skeletal) render();
    },
    /**
     * 会話一覧が届くまでの骨組み。
     * 見えていなくても置く（数本の行だけで軽い）。次の render が行に置き換える
     */
    skeleton() {
      if (remoteStore.size || hasDirectoryRows()) { this.render([], last); return; }
      if (skeletal) return;
      last.sessions = [];
      skeletal = true;
      setSearchResults?.([], "");
      root.dataset.loading = "1";
      root.setAttribute("aria-busy", "true");
      dirty = true;
      plan = createSidebarTree();
      addTo(plan.tree, sideSkeleton());
      showPlan();
    },
    /** 検索欄へ移る（Ctrl+Shift+F）。語が入っていれば全選択 */
    focusSearch() { searchBox.focus(); searchBox.select(); },
    /** 指定の項目（data-key）を指して一覧へ入る（閉じたレールの「ルーティン」など）。無ければ先頭の項目。見つかったら true */
    focusKey(key) {
      const items = treeItems();
      const item = items.find((n) => n.item.key === key) ?? entryItem(items);
      if (!item) return false;
      activeKey = item.item.key;
      keyboard = true;
      root.focus();
      paintActive(true);
      return item.item.key === key;
    },
    /** この状態で新しいセッション（見出しのメニューから。見出しの ＋ と同じ） */
    newIn(status) { onNew?.({ status }); },
    /** 状態の見出しのメニューからアイコン選択を開く */
    pickIcon(status) {
      const anchor = [...root.querySelectorAll(".status-head .side-disclosure")].find((b) => b.dataset.status === status);
      if (anchor) openIconPicker(status, anchor);
    },
    /**
     * @param {Array} sessions listSessions の行
     * @param {object} o
     * @param {Array} o.statuses listStatuses の行（順序とアイコンの元）
     * @param {string|null} o.currentId
     * @param {Set<string>} o.runningIds
     * @param {Set<string>} o.waitingIds
     * @param {Set<string>} [o.chromeWaitIds]  waitingIds のうち、待っているものが Chrome の操作だけの会話（「Chrome の操作待ち」と言う）
     * @param {Set<string>} [o.answerWaitIds]  waitingIds のうち、待っているものが質問への回答だけの会話（「回答待ち」と言う）
     * @param {Map<string,number>} o.bgWaiting  main は返答済みで裏を待っているセッション -> 待っている本数
     * @param {Set<string>} o.unreadIds
     * @param {Map<string,{at:number,reason:string,unread:boolean}>} [o.interrupted]  中断した会話（web/interrupt.mjs）
     * @param {{status:string|null,cwd:string}|null} o.draft  まだ id の無い新しいセッション
     * @param {object|null} o.backendLabels  バックエンドが 2 つ以上のときだけ
     */
    render(sessions, o = {}) {
      skeletal = false;
      last = {
        sessions: sessions ?? [],
        statuses: o.statuses ?? [],
        currentId: o.currentId ?? null,
        currentHostId: o.currentHostId ?? null,
        runningIds: o.runningIds ?? new Set(),
        waitingIds: o.waitingIds ?? new Set(),
        chromeWaitIds: o.chromeWaitIds ?? new Set(),
        answerWaitIds: o.answerWaitIds ?? new Set(),
        bgWaiting: o.bgWaiting ?? new Map(),
        unreadIds: o.unreadIds ?? new Set(),
        interrupted: o.interrupted ?? new Map(),
        schedules: o.schedules ?? new Map(),
        draft: o.draft ?? null,
        freshCloud: o.freshCloud,
        backendLabels: o.backendLabels ?? null,
        pendingRows: o.pendingRows ?? new Map(),
        pendingStatuses: o.pendingStatuses ?? new Map(),
        // bot のスレッドの行（会話に似た形: id "thread:<チャンネル>:<根>"・thread・bot・title・status・lastModified）
        threads: o.threads ?? [],
        // bot の DM の会話の行（索引に入らない。裏の作業の衛星だけを Bots の行へ渡す。web/sidebar-rows.mjs）
        dmRows: o.dmRows ?? [],
        channelWork: o.channelWork ?? [],
        stoppedRetry: o.stoppedRetry ?? null,
        threadsPending: o.threadsPending ?? false,
        // Pleiad の外で作った古い会話が、まだ読み足せるか・今読んでいるか（一覧の終わりの骨組み）
        unreadCount: o.unreadCount ?? 0, moreRows: o.moreRows ?? false, externalMore: o.externalMore ?? false,
        externalLoading: o.externalLoading ?? false,
        activityForHost: o.activityForHost ?? null,
      };
      // 使われなくなった仮のグループは捨てる。使われ始めたものは statuses 側に移る
      for (const k of made) if (sessions.some((s) => statusKey(s) === k)) made.delete(k);
      // 会話が増えた・更新された（ターンの終わりなど）。語があるなら、本文まで探した結果も取り直す
      listSig = `${last.sessions.length}:${last.sessions.reduce((m, s) => Math.max(m, s.lastModified ?? 0), 0)}`;
      // 同じ入力で何度も呼ばれる（作成・送信の間に、行の公開・状態の公開・既読・見出しの描き直しが続けて呼ぶ）。描いた入力と同じで、隠れて溜めた描き直しも無いなら、組み直さない
      const sameList = painted && painted.face === face && !dirty && isVisible() && frame?.active !== false
        && painted.minute === Math.floor(Date.now() / 60000)
        && Object.keys(last).every(k => k === 'currentId' || sameInput(painted.input[k], last[k]));
      if (!sameList) render();
      else if (painted.input.currentId !== last.currentId) render(true);
      for (const fn of rendered) fn();
    },
    /** 持っている一覧のまま、選んでいる会話だけ替える（Channels の面から Chats の面へ戻るとき、一覧を組み直さずに済む） */
    selectCurrent(id, hostId) {
      last.currentId = id ?? null;
      if (hostId !== undefined) last.currentHostId = hostId ?? null;
    },
    clearThreadIndexWait() {
      last.threadsPending = false;
      if (!skeletal) render();
    },
    /** 一覧を描き直したら呼ぶ（Channels のタブの点を数え直す）。外す関数を返す */
    onRender(fn) { rendered.add(fn); return () => rendered.delete(fn); },
    /** Chats の側に、あなたを待っている会話・未読の会話があるか（脇のタブの点。web/channels/sidebar.mjs） */
    attention() {
      // bot の会話（DM・ルーティンの待ち）は bot の面の印（web/channels/sidebar.mjs の botState）が受け持つ
      const mine = homeRowsOf((s) => hostPass(s.hostId));
      const unread = (s) => last.unreadIds.has(s.id);
      const channelThreads = channelMarkRows().filter((s) => {
        const channel = directory.channels.get(s.thread.channelId);
        return channel && !channel.archivedAt && !channel.home && hostPass(channel.hostId);
      });
      const channelState = combineMarkStates(channelThreads, markStateOf);
      return {
        waiting: mine.some((s) => last.waitingIds.has(s.id)),
        unread: mine.some(unread) || (hostPass(null) && last.unreadCount > 0) || Boolean(hasUnread('home')),
        channelThreadsUnread: channelState.unread || Boolean(hasUnread('unreadThreads')),
        channelThreadsWaiting: channelState.waitingCount > 0,
      };
    },
    /** チャンネルと bot の一覧（bot の会話の行の印・検索のチャンネル名）。Channels の脇が読むたびに渡す */
    setDirectory({ attention = directory.attention, lookupChannel = directory.lookupChannel, cachedChannel = directory.cachedChannel, choosePeer = directory.choosePeer, personFace = directory.personFace, channels = [], bots = [], statusHeadings = directory.statusHeadings ?? [], hosts = directory.hosts ?? [],
      unreached = directory.unreached ?? [], stateOf = directory.stateOf, botMenu = directory.botMenu, selected = directory.selected } = {}) {
      // 個人の PC 版では、チャンネルの読み込み中も検索と同じ最新のホストで絞り込む。
      if (desktopBridge(globalThis) && !statusWorkspace && searchHosts) hosts = searchHosts.hosts();
      // 一時チャット（home: true）の保存の名前は home。脇・行の出どころでは画面の名前で書く。
      // ほかのホストの持ち物は id が重なりうるので鍵にホストを付ける（この PC は素の id。U-4-3）
      directory = { attention, lookupChannel, cachedChannel, choosePeer, personFace, channels: new Map(channels.map((c) => [dirKey(c.hostId, c.id), c.home ? { ...c, name: t("channels:side.home") } : c])),
        bots: new Map(bots.map((b) => [dirKey(b.hostId, b.id), b])),
        hosts, statusHeadings, unreached, stateOf, botMenu, selected: selected ?? null };
      directoryGen += 1;
      filterKindsCache = null;
      for (const id of remoteStore.keys()) {
        const row = hosts.find(h => h.id === id);
        if (!row || hostAccessLost(row.state)) { remoteStore.delete(id); remoteGen++; }
      }
      if (remote) remote.sig = null;   // 検索中ならチャンネルの当たりも取り直す
      render();
      noteHosts();
    },
    /**
     * チャンネルごとの通話と不在着信。mark は印を描く口。
     * 中身が同じなら描き直さない
     */
    setCalls(rooms, mark) {
      const sig = JSON.stringify([...rooms].sort(([a], [b]) => (a < b ? -1 : 1)));
      if (sig === calls.sig && mark === calls.mark) return;
      calls = { rooms, mark, sig, nodes: calls.nodes };
      render();
    },
    /** 脇の下の通話の札の置き場（#callCardHost） */
    callCardHost: () => $("callCardHost"),
    callStripHost: () => $("callStrip"),
    /** 脇の面（'chats' = チャット、'channels' = bot。web/channels/side-tabs.mjs が切り替えのたびに渡す） */
    setFace(next, { repaint } = {}) {
      if (next === face) return;
      offsets.set(face, { scrollTop: scrollTopNow, activeKey });
      face = next;
      if ($("newSession")) setShownOnChange($("newSession"), face !== "channels", { kind: "fast" });
      const saved = offsets.get(face);
      activeKey = saved?.activeKey ?? null;
      lastSelection = saved ? last.currentId && (currentIsRemote() ? `s:${dirKey(last.currentHostId, last.currentId)}` : `s:${last.currentId}`) : null;
      renderedRows.clear();
      // 面の切り替えで一覧を 1 回だけ描く。repaint があれば render の代わりに呼ぶ（続けて render すると 2 回描く）
      // repaint は、いま持っている一覧（last）でこの面を描いてよいなら false を返す（選んでいる行が変わっていないとき）
      if (!repaint || repaint(skeletal ? undefined : last.currentId) === false) render();
      if (saved) {
        root.scrollTop = saved.scrollTop;
        scrollTopNow = saved.scrollTop ? root.scrollTop : 0;
        // 下端に詰まったときだけ、末尾の行を実測してから同じ保存位置を戻す。
        if (scrollTopNow < saved.scrollTop) {
          viewport.syncScroll?.(scrollTopNow, true);
          root.scrollTop = saved.scrollTop;
          scrollTopNow = root.scrollTop;
        }
        viewport.syncScroll?.(scrollTopNow);
      }
      // 戻ってきたら選択行を見える所へ（位置の復元で、render の中の reveal は打ち消される）
      let revealed;
      if (saved && repaint && !dirty) {
        const selection = logicalItems.find(entry => entry.item.selected);
        if (selection) revealed = reveal(selection);
      }
      // reveal が動かしたときは、その位置を写しにする。動かした位置が分からない（外部の行）ときも、
      // 古い保存位置は渡さない。保存位置が無い面（初めて開く面）は、直前の面の位置を引き継がず一番上から始める。
      if (typeof revealed === "number") scrollTopNow = revealed;
      else if (!saved) {
        if (scrollTopNow) root.scrollTop = 0;
        scrollTopNow = 0;
        viewport.syncScroll?.(0);
      }
      if (face === "chats") onShown?.();
    },
    get face() { return face; },
    channelHeight() { return face === 'channels' && !searchBox.value.trim() && isVisible() ? root.clientHeight : 0; },
    onMoreChannels(fn) { moreChannels = fn; return () => { moreChannels = null; }; },
    remoteActivityChanged(hostId) {
      if (!last.activityForHost || !hostPass(hostId) || skeletal || !painted) return;
      if (!isVisible() || frame?.active === false || $("q")?.value.trim()) { dirty = true; return; }
      // 畳んだ見出しは複数のホストを集計する。絞り込み中は行が増減することもある。
      if (face === 'channels' ? filtering() || chCollapsed.has('section:channels') || chCollapsed.has('section:bots') : remoteStore.get(hostId)?.some(row => collapsed.has(statusKey(row) ?? ''))) {
        render();
        return;
      }
      if (face === 'channels') {
        const rows = remoteChannelRows(hostId);
        for (const c of directory.channels.values()) {
          if (c.hostId === hostId) channelMarks.get(dirKey(hostId, c.id))?.(rows.get(c.id) ?? []);
        }
      }
      paintPlan();
    },
    /**
     * ほかのホストの会話の行を、ホスト別に差し替える（null・空で消す。web/remote-session-lists.mjs が渡す）。
     * この PC の行（render の sessions）とは別の入れ物。自分のホストの hostId は受けない
     */
    setRemoteRows(hostId, rows) {
      if (!isRemoteHost(hostId)) return;
      const source = hostsNow().find(h => h.id === hostId);
      if (rows && (!source || hostAccessLost(source.state))) return;
      const next = (rows ?? []).filter((s) => s && s.id != null && !s.bot).map((s) => ({ ...s, hostId }));
      const prev = remoteStore.get(hostId) ?? [];
      if (prev.length === next.length && JSON.stringify(prev) === JSON.stringify(next)) return;
      if (next.length) remoteStore.set(hostId, next); else remoteStore.delete(hostId);
      remoteGen++;
      if (skeletal && next.length) skeletal = false;
      if ($("q")?.value.trim()) { dirty = true; return; }   // 検索中は結果の一覧を描き直さない（終わったときに描く）
      render();
    },
    /** 脇の一覧が持つ、ほかのホストの会話の行（無ければ null）。開いている会話の見出しの題など、読むだけの用 */
    remoteRow: (hostId, id) => (remoteStore.get(hostId) ?? []).find((r) => r.id === id) ?? null,
    /** そのホストの脇の行（手元と同じに扱うホストのメニューが、親子・枝を引くのに使う） */
    remoteRowsOf: (hostId) => remoteStore.get(hostId) ?? [],
    /** ほかのホストの会話を取ってよいかの材料（web/remote-session-lists.mjs の門）。一覧が見えていて検索中でないか・ホストの一覧・絞り込み */
    listView() {
      return {
        face,
        visible: isVisible() && frame?.active !== false,
        searching: Boolean($("q")?.value.trim()),
        hosts: hostsNow(),
        hostPass,
      };
    },
    /**
     * 検索をチャンネルへ広げる口（web/channels/sidebar.mjs）:
     *   matchNames(terms) → 行（名前の一致。手元で即座に）、searchPosts(q) → Promise<行>（channels.search）、open(行)、
     * 行は { id, channelId, channelName, title, postId?, threadId?, who?, snippet?, lastModified? }
     */
    connectChannels(link) {
      channelsLink = link;
      return () => { if (channelsLink === link) channelsLink = null; };
    },
    /** 新しいチャット（Ctrl+Shift+O。web/client.mjs）。一時チャットの見出しの ＋ と同じ */
    newChat,
    /** この画面で作った、まだ誰も付いていない状態を一覧に出す */
    keep(status) { if (status) made.add(status); },
    /**
     * 「状態を変更」「グループを移動」の候補。絞り込まないときに一時チャットに出る状態の見出しと同じもの・同じ順
     * （groupOrder。付いている状態と、人が作って残している器・この画面で作ったもの）。「状態なし」は含めない。
     * 子や bot の会話・一時チャットでないチャンネルのスレッドにしか付いていない状態は、見出しに出ないので候補にもしない
     */
    statusChoices() { return groupOrder(homeRowsOf()).filter((k) => k != null); },
    get filter() { return { ...filter }; },
    get filteredHost() { return hostFilter(); },
    /** その行のホストが今のホストの絞り込みに入っているか（U-4-3。レールの点・検索の行を同じ絞り込みで数える） */
    hostPass,
    /** 状態を削除したとき、ほかのホストにも及ぶ影響（台数と、読めたホストごとの今の件数。U-4-3 修正 4） */
    statusDeleteImpact(status) {
      const others = (directory.hosts ?? []).filter((h) => h?.id && !isOwnHost(h.id));
      if (!others.length) return { otherHosts: 0, counts: [] };
      const unreachedIds = new Set((directory.unreached ?? []).map((u) => u.hostId));
      const heading = (directory.statusHeadings ?? []).find((x) => x.name === status);
      const counts = [];
      for (const h of others) {
        if (h.askable === false || unreachedIds.has(h.id)) continue;
        const name = h.name || h.id;
        if (heading && Number.isFinite(heading.hostCounts?.[h.id])) {
          counts.push({ hostId: h.id, name, count: heading.hostCounts[h.id] });
        } else if (!heading || !heading.hosts?.includes(h.id)) {
          counts.push({ hostId: h.id, name, count: 0 });
        }
      }
      return { otherHosts: others.length, counts };
    },
    /**
     * 直前の操作を取り消す一行。状態が黙って動く操作（グループの出入り・移動）でだけ出す。
     * 押すか、閉じるか、次の操作か、しばらく経つと消える
     */
    showUndo(text, fn, { retry = false } = {}) {
      const box = $("sideUndo");
      const hide = () => { clearTimeout(undoTimer); hideEl(box); };
      clearTimeout(undoTimer);
      box.replaceChildren();
      if (!text) { hideEl(box); return; }
      box.append(el("span", "side-undo-text", text));
      if (fn) {
        box.append(noticeButton(retry ? t('pending.retry') : t("sidebar.undo"), () => { hide(); fn(); }));
      }
      box.classList.toggle('failed', retry);
      // 待たずに消したい人のための×。取り消しはせず、この一行を閉じるだけ
      const close = el("button", "btn btn-icon side-undo-close");
      close.type = "button";
      close.title = t("sidebar.undoClose");
      close.setAttribute("aria-label", t("sidebar.undoCloseLabel"));
      close.append(icon("M6 6l12 12M18 6L6 18"));
      close.onclick = hide;
      box.append(close);
      showEl(box);
      undoTimer = setTimeout(() => { hideEl(box); }, UNDO_MS);
    },
    closePops,
    /** 脇の行に出る会話の名前（題が無ければ「新しいセッション」）。履歴の一覧も同じ名前で出す */
    sessionName: (s) => titleOf(s) || t("session.untitled"),
    dispose() {
      listeners.abort();
      offCurrentWorkspace();
      offStatusPrefsChanged();
      remoteSeq++;
      clearTimeout(remoteTimer);
      clearTimeout(partialTimer);
      clearTimeout(undoTimer);
      frame = null;
      channelsLink = null;
      rendered.clear();
      viewport.destroy();
    },
  };
  return side;
}
