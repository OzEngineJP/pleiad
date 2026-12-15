// ワークスペースを切り替えている間の画面（承認済みの ToBe-A。docs/design-system.md）。
// 押した次のコマで、ワークスペースに属する所（左の一覧・ルーティン・右の会話とチャンネル）を、index.html に置いた読み込み中の帯
// （.ws-sw-veil の中の .side-skeleton・.history-line）に替え、前のワークスペースのものを 1 コマも見せない。
// 替えるのは CSS（web/workspace-switch.css）で、ここは <html data-ws-veil="chat|channels"> の印を付け外しするだけ。
// 下の画面は壊さず見えなくするだけなので、切り替えに失敗したら印を外すだけで元の画面（スクロールの位置も）に戻る。
// 受け手（web/client-wire/session.mjs・web/channels/index.mjs）は、切り替えの知らせ（pleiad:workspace-switched）を受けたら holdWorkspaceSwitch() で
// 自分の読み直しを数に入れ、終わったら返された関数で外す。全部が外れたら一度に印を外し、sk-arrive で少しずつずらして出す。
// 遅いホストは数に入れない（切り替え中だけ、ほかのホストの一覧の待ちを短くして先に出し、行は読めたら後から足す。web/channels/sidebar.mjs）。
// 画面の文字は出さない（待ちの文字は wait-text-lint が止める）。レールの弧・粒・弾みは web/ui/frame/WorkspaceRail.tsx。

/** 切り替え中に、ほかのホストの一覧を待つ長さ（ミリ秒）。越えたホストの行は後から足す */
export const SWITCH_HOST_WAIT_MS = 2000;

/**
 * 切り替えを始めてから、揃うのを待つ上限（ミリ秒）。越えたら残りの受け手を待たずに出す（受け手の読み直しが止まっても、画面を帯のままにしない）。
 * 受け手のいちばん長い待ち（会話の一覧の sessions.search の打ち切り 10 秒。web/client-wire/session.mjs）に合わせる
 */
export const SWITCH_SETTLE_LIMIT_MS = 10000;

/** @typedef {'idle'|'asking'|'loading'|'closing'|'failed'} SwitchPhase */

let doc = typeof document === 'undefined' ? null : document;
let snapshot = Object.freeze({ phase: /** @type {SwitchPhase} */ ('idle'), to: /** @type {string|null} */ (null), seq: 0 });
let seq = 0;
let holds = new Set();
let connection;
let settleTimer = 0;
let limitTimer = 0;
const listeners = new Set();

function publish(next) {
  snapshot = Object.freeze({ ...snapshot, ...next });
  for (const listener of [...listeners]) listener();
}

/** 今の切り替えの様子（レールが読む）。phase: idle・asking（ホストの答え待ち）・loading（読み直し中）・closing（揃った）・failed（戻した） */
export const workspaceSwitchSnapshot = () => snapshot;
export function onWorkspaceSwitch(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 覆っている間だけ、ほかのホストの一覧を待つ長さ。覆っていないときは null（ふだんの待ちに従う） */
export const switchHostWaitMs = () => (snapshot.phase === 'asking' || snapshot.phase === 'loading' ? SWITCH_HOST_WAIT_MS : null);

/** 試験用: 描く先の document を差し替え、状態を最初に戻す */
export function resetWorkspaceSwitch(nextDoc = typeof document === 'undefined' ? null : document) {
  connection = undefined;
  clearTimeout(settleTimer);
  clearTimeout(limitTimer);
  unmount();
  doc = nextDoc;
  holds = new Set();
  seq += 1;
  publish({ phase: 'idle', to: null, seq });
}

// ---------------------------------------------------------------- 印
/** 設定・アプリの面を開いている間は、左の一覧も右の画面もワークスペースのものではないので覆わない */
function mount() {
  if (!doc?.body) return;
  const body = doc.body;
  if (body.classList.contains('settings') || body.classList.contains('app-area-open')) return;
  doc.documentElement.dataset.wsVeil = body.classList.contains('channels') ? 'channels' : 'chat';
}

function unmount() {
  if (doc?.documentElement) delete doc.documentElement.dataset.wsVeil;
}

/** 揃った所を、少しずつずらして出す（sk-arrive。ずらし方は CSS）。終わったら印を外す */
function arrive(mine) {
  const root = doc.documentElement;
  root.dataset.wsArrive = '';
  const running = doc.getAnimations?.().filter((animation) => animation.animationName === 'sk-arrive') ?? [];
  Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
    if (mine === seq) delete root.dataset.wsArrive;
  });
}

// ---------------------------------------------------------------- 状態
/** レールを押した。ホストの答えを待つ間も、押した次のコマから行き先の帯にする。to は行き先のワークスペースの id */
export function beginWorkspaceSwitch(to) {
  if (!doc) return;
  clearTimeout(settleTimer);
  clearTimeout(limitTimer);
  seq += 1;
  holds = new Set();
  if (doc.documentElement) delete doc.documentElement.dataset.wsArrive;
  mount();
  publish({ phase: 'asking', to: to ?? null, seq });
  // 安全弁: 上限を越えても揃わなければ、残りの hold を待たずに出す。次の切り替えに替わっていたら（番号が違えば）何もしない
  const mine = seq;
  limitTimer = setTimeout(() => {
    if (mine !== seq || (snapshot.phase !== 'asking' && snapshot.phase !== 'loading')) return;
    // 接続前は下の会話も投稿もまだ前のもの。上限では失敗を伝え、復帰まで覆いを残す。
    if (connection) {
      connection.expired = true;
      return connection.fail();
    }
    holds = new Set();
    settle();
  }, SWITCH_SETTLE_LIMIT_MS);
}

/** ホストが切り替えを終えて、知らせ（pleiad:workspace-switched）を出す直前。受け手が数に入れ終えたら、読み直しの終わりを待つ */
export function workspaceSwitchAnswered() {
  if (!doc || snapshot.phase !== 'asking') return;
  publish({ phase: 'loading' });
  checkSoon();
}

/**
 * 切り替えの知らせを受けた側が、読み直しの終わりまで覆いを残す。戻り値を呼ぶと外れる（何度呼んでもよい）。
 * 自分の窓で押していない切り替え（ほかの窓・サーバーからの知らせ）でも、ここから覆いを始める
 */
export function holdWorkspaceSwitch(name, to, fail = undefined) {
  if (!doc?.body) return () => {};
  if (snapshot.phase === 'idle' || snapshot.phase === 'closing' || snapshot.phase === 'failed'
    || connection?.expired || (fail && snapshot.phase === 'loading' && snapshot.to !== to)) {
    if (connection) connection.expired = false;
    beginWorkspaceSwitch(to);
    publish({ phase: 'loading' });
  } else if (snapshot.phase === 'asking') {
    publish({ phase: 'loading', ...(to ? { to } : {}) });
  }
  if (fail) {
    const token = { fail, to, expired: false };
    connection = token;
    return () => {
      if (connection !== token) return;
      connection = undefined;
      checkSoon();
    };
  }
  const token = { name, seq };
  holds.add(token);
  return () => {
    if (token.seq !== seq || !holds.delete(token)) return;
    checkSoon();
  };
}

/** 数に入っているものが無くなったら、次のコマで一度に出す（同じコマで受け手が続けて数に入れるのを待つ） */
function checkSoon() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    if (snapshot.phase === 'loading' && !connection && holds.size === 0) settle();
  }, 0);
}

function settle() {
  clearTimeout(settleTimer);
  clearTimeout(limitTimer);
  const mine = seq;
  unmount();
  arrive(mine);
  publish({ phase: 'closing' });
}

/** 切り替えられなかった。印を外して元の画面に戻す（下の画面は壊していない）。知らせは今の「ワークスペースを切り替えられませんでした」が出す */
export function failWorkspaceSwitch() {
  if (!doc || snapshot.phase === 'idle') return;
  if (connection) {
    publish({ phase: 'loading', to: connection.to });
    return;
  }
  clearTimeout(settleTimer);
  clearTimeout(limitTimer);
  seq += 1;
  holds = new Set();
  unmount();
  publish({ phase: 'failed', to: null, seq });
}
