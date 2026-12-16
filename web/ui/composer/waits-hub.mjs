// 入力欄の上の「あなた待ち」の操作の口（承認済みのモック temporary/mockups/waiting-for-you）。
// 元はサーバーの開いた待ちの一覧（uiStore.openWaits。web/ui/data/open-waits.mjs）。ここは DOM の札を描かず、操作だけを持つ:
//   answer(id)   … 文字の質問: その場所の入力欄へ（ほかの場所なら移ってから）質問した発言のリンクを入れる。承認・フォーム: カードへ移る
//   dismiss(id)  … 「答えずに外す」（notifications.dismiss。押したらすぐ一覧から外す）
//   openDetail(id, host) / closeDetail() … 詳細（PC は入力欄の右上の小窓、スマホは上から下りるシート。✕ を押すまで消えない）
// 入力欄（会話・bot の DM・チャンネルのスレッド・チャンネルの投稿）は registerWaitsHost で自分の場所を名乗る。
// 部品（web/ui/composer/WaitsBar.tsx・入力欄の札 web/ui/history/MessageRefs.tsx）は subscribeWaits / waitsSnapshot で読む。
import { messageLink, parseMessageLink } from '../../message-refs.mjs';
import { isOwnHost, ownHostId, ownHostIdOrNull } from '../../host-ref.mjs';
import { todoBody } from '../../todo-title.mjs';

/** 移った先の入力欄が名乗り出るのを待つコマ数（画面の切り替えは数コマで終わる。それより長ければ入れずにあきらめる） */
const HOST_WAIT_FRAMES = 90;
/** 入力欄の札を光らせておく時間（--dur-flash と同じ長さ。光は CSS の note-flash） */
const FLASH_MS = 1200;

export const UNDO_MS = 6000;
const sending = new Set();
// 一覧を閉じても、入力欄が付け替わっても、取り消し期限は質問ごとに残す。
const pending = new Map();
const ports = {
  /** @type {null | ((hostId: string, args: object) => Promise<any>)} */ send: null,
  /** @type {null | { getState: () => any, subscribe: (fn: () => void) => () => void }} */ store: null,
  /** @type {null | ((op: string, args?: object) => Promise<any>)} */ invoke: null,
  /** @type {null | ((hostId: string, op: string, args?: object) => Promise<any>)} 待ちの行を読んだホストへ送る口（手元以外のホストの行用） */ invokeOn: null,
  /** @type {(target: object) => (boolean | Promise<boolean>)} */ open: () => false,
  /** @type {(id: string, outcome?: string | null) => void} */ drop: () => {},
  /** @type {(sessionId: string) => string} */ titleOf: () => '',
  /** @type {() => string} 今見ている会話・スレッドのホスト（自分のホストの ID か空。ほかの PC は、リンクにそのホストを載せる） */ hostId: () => ownHostIdOrNull() ?? '',
};

/** 画面の口をつなぐ（web/client-wire/panels.mjs） */
export function configureWaitsHub(next) {
  const storeChanged = next.store && next.store !== ports.store;
  Object.assign(ports, next);
  if (storeChanged) {
    unsubscribeStore?.();
    unsubscribeStore = ports.store.subscribe(() => {
      const s = ports.store.getState();
      // 開いている会話が替わったら、入力欄の上に出す待ち（その場所の分だけ）を選び直す
      if (s.openWaits !== lastWaits || s.current !== lastCurrent) changed();
    });
  }
  changed();
}
/** @type {null | (() => void)} */
let unsubscribeStore = null;
let lastWaits = null;
let lastCurrent = null;

/**
 * @typedef {{ place: () => string | null, input: HTMLTextAreaElement, form: HTMLElement, visible: () => boolean }} WaitsHost
 */
/** @type {Set<WaitsHost>} */
const hosts = new Set();
/** 詳細: 待ちの行（id・row）か、入力欄の札のリンクだけ（id は null。待ちでない発言） @type {{ id: string | null, host: WaitsHost, row: any, href: string | null } | null} */
let detail = null;
const listeners = new Set();
let snapshot = null;
function changed() { snapshot = null; for (const fn of [...listeners]) fn(); }

export function subscribeWaits(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** { items, outcomes, loaded, detail }（変わらない間は同じもの。useSyncExternalStore で読める） */
export function waitsSnapshot() {
  if (snapshot) return snapshot;
  const w = ports.store?.getState().openWaits ?? { items: [], waiting: 0, loaded: false };
  lastWaits = ports.store?.getState().openWaits ?? null;
  lastCurrent = ports.store?.getState().current ?? null;
  snapshot = { pending: new Set(pending.keys()), sending: new Set(sending), items: w.items ?? [], outcomes: w.outcomes ?? {}, loaded: Boolean(w.loaded), detail };
  return snapshot;
}
/** 入力欄の場所が替わった（チャンネルのスレッド・投稿の入力欄が別のスレッド・チャンネルへ移った）。出す待ちを選び直す */
export function placesChanged() { changed(); }

/** 入力欄が自分の場所を名乗る。外すときは返した関数を呼ぶ */
export function registerWaitsHost(host) {
  hosts.add(host);
  return () => {
    hosts.delete(host);
    if (detail?.host === host) { detail = null; changed(); }
  };
}
/** el を中に持つ入力欄（入力欄の札が自分の入力欄を探す） */
export function hostOf(el) {
  for (const h of hosts) if (h.form.contains(el)) return h;
  return null;
}
function hostAt(place) {
  for (const h of hosts) if (h.visible() && h.place() === place) return h;
  return null;
}

// ---------------------------------------------------------------- 鍵とリンク

/** 発言の鍵の頭のワークスペース（`<id>|`）を外す。サーバーの askedIn は頭を付けない */
export const plainKey = (key) => String(key ?? '').replace(/^[^/|]*\|/, '');

/** 発言の鍵（`s/<会話>/<発言>`・`c/<チャンネル>/<スレッド>/<投稿>`）→ リンクの先。読めなければ null */
export function askedTarget(key) {
  const parts = plainKey(key).split('/');
  if (parts[0] === 's' && parts[1]) return { sessionId: parts[1], uuid: parts[2] || null };
  if (parts[0] === 'c' && parts[1]) return { channelId: parts[1], threadId: parts[2] || null, postId: parts[3] || null };
  return null;
}
/** 場所の鍵（`s/<会話>`・`c/<チャンネル>/<スレッド>`）→ 開く先 */
export function placeTarget(place) {
  const parts = String(place ?? '').split('/');
  if (parts[0] === 's' && parts[1]) return { sessionId: parts[1] };
  if (parts[0] === 'c' && parts[1]) return { channelId: parts[1], ...(parts[2] ? { threadId: parts[2] } : {}) };
  return null;
}

/** 文の中の Pleiad のリンクの鍵（頭のワークスペースを外したもの） */
export function linkKeysIn(text) {
  const keys = new Set();
  for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s<>()]+/g)) {
    const ref = parseMessageLink(m[0]);
    if (ref?.here) keys.add(plainKey(ref.key));
  }
  return keys;
}

/** 開いた文字の質問のうち、質問した発言が key のもの（入力欄の札の「詳細を見る」） */
export function textWaitOfKey(items, key) {
  const k = plainKey(key);
  return items.find((r) => r.wait?.ask === 'text' && r.wait.askedIn && plainKey(r.wait.askedIn) === k) ?? null;
}

/** host の場所（今開いている会話・スレッド）の待ちだけ。ほかの場所の待ちは通知の画面の「あなた待ち」で見る（入力欄の上には出さない） */
export function waitsAt(items, place) {
  return place ? items.filter((r) => r.wait?.place?.id === place) : [];
}

/** 入力欄にこの待ちのリンクが入っているか */
export function linkedIn(input, row) {
  const key = row?.wait?.askedIn;
  return Boolean(key && input && linkKeysIn(input.value).has(plainKey(key)));
}

// ---------------------------------------------------------------- 操作

const findRow = (id) => waitsSnapshot().items.find((r) => r.id === id) ?? null;
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

async function hostAfterMove(place) {
  for (let i = 0; i < HOST_WAIT_FRAMES; i += 1) {
    const host = hostAt(place);
    if (host) return host;
    await nextFrame();
  }
  return null;
}

/** 入力欄の札の面（web/ui/history/MessageRefs.tsx の RefPreview が名乗る）→ そのリンク @type {Map<HTMLElement, string>} */
const previews = new Map();
/** 入力欄の札が自分の面とリンクを名乗る。外すときは返した関数を呼ぶ */
export function registerRefPreview(face, href) {
  previews.set(face, href);
  return () => { if (previews.get(face) === href) previews.delete(face); };
}

/** el に note-flash を 1 回付ける（入力欄の札を、もう入っていると知らせる） */
const flashTimers = new WeakMap();
function flashOnce(el) {
  if (!el) return;
  clearTimeout(flashTimers.get(el));
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  flashTimers.set(el, setTimeout(() => { el.classList.remove('flash'); flashTimers.delete(el); }, FLASH_MS));
}

function placeCaretEnd(input) {
  input.focus({ preventScroll: true });
  const end = input.value.length;
  input.setSelectionRange?.(end, end);
}

/** 質問した発言へのリンクの先（ほかの PC の会話・スレッドを見ているときは、そのホストを載せる） */
function askedTargetOf(row) {
  const target = row.wait?.askedIn ? askedTarget(row.wait.askedIn) : null;
  const hostId = row.hostId ?? ports.hostId?.() ?? null;
  return target && hostId && !isOwnHost(hostId) ? { ...target, hostId } : target;
}

/** 行を読んだホストを行き先に添える（手元の行は添えない） */
function withRowHost(row, target) {
  return target && row?.hostId && !target.hostId ? { ...target, hostId: row.hostId } : target;
}

/** 質問した発言のリンクを入力欄に入れる。焦点があればカーソルの位置、無ければ頭に。もう入っていれば札を光らせる */
export function insertWaitLink(host, row) {
  const input = host.input;
  const target = askedTargetOf(row);
  const link = target ? messageLink(target) : null;
  if (!link) { placeCaretEnd(input); return false; }
  if (linkedIn(input, row)) {
    const key = plainKey(row.wait.askedIn);
    for (const [face, href] of previews) {
      if (!host.form.contains(face)) continue;
      const ref = parseMessageLink(href);
      if (ref && plainKey(ref.key) === key) flashOnce(face);
    }
    placeCaretEnd(input);
    return true;
  }
  // 入力欄は textarea か、同じ窓口の編集欄（web/md-editor.mjs。焦点は中の要素に来ることもある）
  const active = document.activeElement;
  const focused = Boolean(active && (active === input || input.contains(active)));
  if (focused) {
    const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
    const before = input.value.slice(0, start);
    const text = `${before && !/\s$/.test(before) ? ' ' : ''}${link} `;
    input.setRangeText(text, start, end);
    input.setSelectionRange?.(start + text.length, start + text.length);
  } else {
    input.setRangeText(`${link} `, 0, 0);
    placeCaretEnd(input);
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** 承認・フォームのカードへ移る（移った先で光るのは開く側） */
export function goCard(id) {
  const row = findRow(id);
  if (!row) return false;
  void ports.open(withRowHost(row, row.target ?? placeTarget(row.wait?.place?.id)));
  return true;
}

/** 待ちに答える。文字の質問はリンクを入れ、ほかはカードへ */
export async function answer(id) {
  const row = findRow(id) ?? (detail?.id === id ? detail.row : null);
  if (!row) return false;
  if (row.wait?.ask !== 'text') return goCard(id);
  const place = row.wait.place.id;
  let host = hostAt(place);
  if (!host) {
    const target = withRowHost(row, placeTarget(place) ?? row.target);
    if (!target) return false;
    // 詳細は移った先の入力欄に付け替える（✕ を押すまで消さない）
    const opened = await ports.open(target);
    if (opened === false) return false;
    host = await hostAfterMove(place);
    if (!host) return false;
    if (detail?.id === id) { detail = { ...detail, host }; changed(); }
  }
  return insertWaitLink(host, row);
}

/** ToDo の ◆（項目の返事待ち）: その項目の文字の質問に答える。待ちの行が無ければ false（呼び出し側の今までの動き） */
export function answerTodo(itemId) {
  const row = waitsSnapshot().items.find((r) => r.wait?.ask === 'text' && 'todo' in (r.wait.source ?? {}) && r.wait.source.todo.id === itemId);
  if (!row) return false;
  void answer(row.id);
  return true;
}

/** 入力欄・添付・編集状態を経由せず、再試行でも同じ発言 ID で送る。 */
export async function quickReply(id, text) {
  const row = findRow(id);
  if (row?.wait?.ask !== 'text' || pending.has(id) || sending.has(id)) return false;
  const target = placeTarget(row.wait.place.id);
  if (!target) return false;
  const asked = askedTargetOf(row);
  const href = asked && messageLink(asked);
  const prompt = href ? `${href} ${text}` : text;
  const messageId = `wait-ok-${id.replaceAll('_', '-')}`;
  sending.add(id);
  changed();
  try {
    if (target.sessionId) {
      await ports.send(row.hostId ?? ownHostId(), { ...target, messageId, prompt, waitId: id });
    } else {
      const args = { ...target, clientId: messageId, text: prompt, waitId: id };
      if (row.hostId) await ports.invokeOn(row.hostId, 'channels.post', args);
      else await ports.invoke('channels.post', args);
    }
    ports.drop(id, 'answered');
    return true;
  } finally {
    sending.delete(id);
    changed();
  }
}

/** 連続して外したら、まだ期限の来ていない分をまとめて戻せる。 */
export function deferDismiss(id, failed) {
  if (findRow(id)?.wait?.ask !== 'text' || sending.has(id) || pending.has(id)) return;
  // 通知が別のものに替わっても 6 秒は待つ。ホバー・フォーカス中は「元に戻す」が消えるまで待つ。
  let expired = false;
  let closed = false;
  const commit = async () => {
    if (!expired || !closed || pending.get(id) !== timer) return;
    pending.set(id, null);
    try { await dismiss(id); } catch { failed(); }
    finally { pending.delete(id); changed(); }
  };
  const timer = setTimeout(() => { expired = true; void commit(); }, UNDO_MS);
  pending.set(id, timer);
  if (detail?.id === id) detail = null;
  changed();
  const undo = () => {
    for (const [key, handle] of pending) {
      if (handle === null) continue;
      clearTimeout(handle);
      pending.delete(key);
    }
    changed();
  };
  return { undo, onClose: () => { closed = true; void commit(); } };
}

/** 「答えずに外す」 */
export async function dismiss(id) {
  const row = findRow(id);
  if (row?.wait?.ask !== 'text' || sending.has(id)) return;
  const result = row.hostId
    ? await ports.invokeOn(row.hostId, 'notifications.dismiss', { id })
    : await ports.invoke('notifications.dismiss', { id });
  if (result.dismissed === false) throw new Error('notifications.dismiss');
  ports.drop(id, 'dismissed');
}

export function openDetail(id, host) {
  const row = findRow(id);
  if (!row || !host) return;
  const target = askedTargetOf(row);
  detail = { id, host, row, href: target ? messageLink(target) : null };
  changed();
}

// 題が同じでも説明は変わる。イベントの本文は使わず、開いている詳細だけ読み直す。
export function waitTodoChanged(ev, sourceHost) {
  const row = detail?.row;
  const scope = row?.wait.source?.todo?.scope;
  if (!scope || scope.kind !== ev.scopeKind || scope.id !== ev.scopeId) return;
  if ((row.hostId ?? ownHostIdOrNull()) !== sourceHost) return;
  detail = { ...detail, todoRev: ev.rev };
  changed();
}

/** 通知を読んだホストの会話から、スレッドを含む ToDo の所属を解決する。 */
export async function readWaitTodo(row) {
  const todo = row.wait.source?.todo;
  const scope = todo?.scope;
  const sessionId = row.target?.sessionId;
  if (!scope?.id || !todo.id || !sessionId || row.wait.ask !== 'text') return '';
  const place = row.wait.place.id;
  if (place.startsWith('s/') && place !== `s/${sessionId}`) return '';
  const host = ports.hostId();
  if (host && host !== (row.hostId ?? ownHostIdOrNull())) return '';
  if (scope.kind === 'session' && scope.id !== sessionId) return '';
  const args = { ...(scope.kind === 'bot' ? { botId: scope.id } : { sessionId }), includeDone: false };
  const out = row.hostId
    ? await ports.invokeOn(row.hostId, 'todos.list', args)
    : await ports.invoke('todos.list', args);
  if (out?.scopeKind !== scope.kind || out.scopeId !== scope.id) return '';
  const item = out.items?.find(it => it.id === todo.id);
  if (!item || (scope.kind === 'bot' && item.origin?.sessionId !== sessionId)) return '';
  const body = todoBody(item);
  return body.trim() === row.todoTitle ? '' : body;
}

/** 入力欄の札の「詳細を見る」: 札のリンクの発言を詳細に出す。開いた文字の質問のリンクなら、その待ちの詳細（「答えずに外す」付き） */
export function openRefDetail(href, host) {
  const ref = parseMessageLink(href);
  if (!ref || !host) return;
  const row = textWaitOfKey(waitsSnapshot().items, ref.key);
  detail = { id: row?.id ?? null, host, row, href };
  changed();
}
export function closeDetail() {
  if (!detail) return;
  detail = null;
  changed();
}
/** 札の「詳細を見る」を押したとき（同じ札の詳細が開いていれば閉じる） */
export function toggleRefDetail(href, host) {
  if (detail && detail.href === href && detail.host === host) closeDetail();
  else openRefDetail(href, host);
}

/** 待ちの行の場所の題（describeNotification の titleOf） */
export const titleOf = (sessionId) => ports.titleOf(sessionId);
