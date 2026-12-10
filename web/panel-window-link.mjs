// 右パネルを別ウィンドウへ切り出したときの、メインの画面と別ウィンドウのやり取り（docs/specs/web.md「右パネルの別ウィンドウ」）。
// 2 つは同じオリジンの別の窓なので、BroadcastChannel('pleiad-panel:<pairId>') で話す。pairId は切り出すたびに作り、
// メインの側は sessionStorage に置く（読み直したメインが、開いたままの別ウィンドウにつなぎ直す）。
//
// メイン → 別ウィンドウ: hello（読み直したメインの呼びかけ）・select（今の会話と持ち物）・open（ファイルを開く）・focus・main-gone
// 別ウィンドウ → メイン: hello（立ち上がった・呼びかけへの返事）・useFile・useText・jump・dock（元のウィンドウに戻す）・closed（窓が閉じた）
//
// ここは窓を作らない・DOM を触らない。窓を開く・前に出すのは呼ぶ側（web: window.open、デスクトップ: 主プロセス）

export const PANEL_WINDOW_STORE = 'pleiad-panel-window';
export const PANEL_WINDOW_PARAM = 'panelWindow';
// 窓が消えたと主プロセスが知らせてから、窓の最後の知らせ（closed と持ち物）を待つ長さ
const CLOSED_GRACE_MS = 500; // wait: 別ウィンドウが閉じる直前に送った closed が BroadcastChannel で届くまで
const PAIR = /^[A-Za-z0-9_-]{8,64}$/;

/** 切り出しの組の名前として使えるか（URL に載せるので字を絞る。主プロセスも同じ形で確かめる） */
export const isPairId = value => typeof value === 'string' && PAIR.test(value);

export function newPairId(random = globalThis.crypto) {
  const bytes = random.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** 組ごとの道。BroadcastChannel が無い環境（試験）は channel を渡す */
export function openPanelChannel(pairId, Channel = globalThis.BroadcastChannel) {
  const channel = new Channel(`pleiad-panel:${pairId}`);
  return {
    post: message => channel.postMessage(message),
    listen(receive) {
      const handler = event => { if (event.data && typeof event.data.type === 'string') receive(event.data); };
      channel.addEventListener('message', handler);
      return () => channel.removeEventListener('message', handler);
    },
    close: () => channel.close(),
  };
}

/** 別ウィンドウを開く URL（web。デスクトップは主プロセスが同じ形で組む） */
export function panelWindowUrl(origin, pairId, token) {
  const url = new URL('/', origin);
  url.searchParams.set(PANEL_WINDOW_PARAM, pairId);
  if (token) url.searchParams.set('token', token);
  return url.href;
}

/**
 * メインの側。state は 'docked'（パネルはこの窓）・'opening'（別ウィンドウの hello を待つ）・'out'（別ウィンドウにある）。
 * 読み直したメインは、sessionStorage に組が残っていれば hello で呼びかけ、返事が来たら 'out' に戻る（返事が無ければ 'docked' のまま）
 * @param {{
 *   storage: Storage, connect?: (pairId: string) => ReturnType<typeof openPanelChannel>, newId?: () => string,
 *   openWindow: (pairId: string) => boolean | void, focusWindow?: (pairId: string) => void,
 *   current: () => { sessionId: string | null, cwd?: string | null },
 *   onOut?: () => void, onReturn: (snapshot: object | null, reason: 'dock' | 'closed') => void,
 *   useFile?: (file: object, sessionId: string) => void, useText?: (text: string, sessionId: string) => void,
 *   jump?: (event: object, sessionId: string) => void,
 * }} options
 */
export function createPanelWindowHost({ storage, connect = openPanelChannel, newId = newPairId, openWindow, focusWindow = () => {},
  current, onOut = () => {}, onReturn, useFile = () => {}, useText = () => {}, jump = () => {},
  later = (run, ms) => setTimeout(run, ms) }) {
  let state = 'docked';
  let pairId = null;
  let link = null;
  let stopListening = null;
  let carry = null;
  let queue = [];

  function attach(id) {
    detach();
    pairId = id;
    link = connect(id);
    stopListening = link.listen(receive);
  }
  function detach() {
    stopListening?.(); link?.close();
    stopListening = null; link = null; pairId = null; queue = [];
  }
  function forget() {
    try { storage.removeItem(PANEL_WINDOW_STORE); } catch { /* 保存できない環境でも切り出しは続ける */ }
  }
  const post = message => link?.post(message);

  function receive(message) {
    switch (message.type) {
      case 'hello': {
        const was = state;
        state = 'out';
        post({ type: 'select', ...current(), ...(carry ? { snapshot: carry } : {}) });
        carry = null;
        for (const queued of queue) post(queued);
        queue = [];
        if (was !== 'out') onOut();
        return;
      }
      case 'useFile': if (message.file) useFile(message.file, message.sessionId); return;
      case 'useText': if (typeof message.text === 'string') useText(message.text, message.sessionId); return;
      case 'jump': if (message.event) jump(message.event, message.sessionId); return;
      case 'dock': case 'closed': back(message.snapshot ?? null, message.type);
    }
  }
  function back(snapshot, reason) {
    if (state === 'docked') return;
    // 窓が立ち上がる前に消えた（開けなかった）ときは、渡すはずだった持ち物で戻す
    const kept = snapshot ?? carry;
    state = 'docked';
    carry = null;
    forget(); detach();
    onReturn(kept, reason);
  }

  /** 起動のとき。前の読み込みで切り出していれば、開いたままの別ウィンドウへ呼びかける */
  function rejoin() {
    let saved = null;
    try { saved = storage.getItem(PANEL_WINDOW_STORE); } catch { /* 無ければ呼びかけない */ }
    if (!isPairId(saved)) return false;
    attach(saved);
    post({ type: 'hello' });
    return true;
  }

  return {
    rejoin,
    get state() { return state; },
    get pairId() { return pairId; },
    /** 右パネルを別ウィンドウへ。snapshot は今のパネルの持ち物（web/ui/side-tools/panel.mjs の snapshot） */
    popout(snapshot) {
      if (state !== 'docked') { this.focus(); return pairId; }
      const id = newId();
      attach(id);
      try { storage.setItem(PANEL_WINDOW_STORE, id); } catch { /* 読み直しでつなぎ直せないだけ */ }
      carry = snapshot ?? null;
      state = 'opening';
      if (openWindow(id) === false) { state = 'docked'; carry = null; forget(); detach(); return null; }
      return id;
    },
    /** メインの会話が替わった */
    select() { if (state === 'out') post({ type: 'select', ...current() }); },
    /** ファイル・パネルを別ウィンドウで開く。hello の前なら届いてから送る */
    open(request) {
      const message = { type: 'open', ...request };
      if (state === 'out') post(message);
      else if (state === 'opening') queue.push(message);
      else return false;
      this.focus();
      return true;
    },
    focus() {
      if (state === 'docked' || !pairId) return;
      post({ type: 'focus' });
      focusWindow(pairId);
    },
    /**
     * 窓が消えた・開けなかった（デスクトップの主プロセスの知らせ）。窓が最後に送る closed を少し待ち、届かなければ手元の持ち物で戻す
     * @param {string} id 消えた窓の組
     */
    windowGone(id) {
      if (state === 'docked' || id !== pairId) return;
      later(() => { if (pairId === id) back(null, 'closed'); }, CLOSED_GRACE_MS);
    },
    /** メインの画面が離れる（読み直し・閉じる）。別ウィンドウは呼びかけを待つ */
    leave() { if (state !== 'docked') post({ type: 'main-gone' }); },
    dispose() { detach(); },
  };
}

/**
 * 別ウィンドウの側。立ち上がったら hello を送り、メインの select を待つ
 * @param {{ pairId: string, connect?: typeof openPanelChannel,
 *   onSelect: (message: { sessionId: string | null, cwd?: string | null, snapshot?: object }) => void,
 *   onOpen: (message: object) => void, onFocus?: () => void, onMainGone?: () => void }} options
 */
export function createPanelWindowGuest({ pairId, connect = openPanelChannel, onSelect, onOpen, onFocus = () => {}, onMainGone = () => {} }) {
  const link = connect(pairId);
  let sessionId = null;
  let mainHere = false;
  let ended = false;
  const stop = link.listen(message => {
    if (ended) return;
    switch (message.type) {
      case 'hello': link.post({ type: 'hello' }); return;
      case 'select':
        mainHere = true;
        sessionId = message.sessionId ?? null;
        onSelect(message);
        return;
      case 'open': onOpen(message); return;
      case 'focus': onFocus(); return;
      case 'main-gone': mainHere = false; onMainGone();
    }
  });
  link.post({ type: 'hello' });
  const send = message => { if (!ended) link.post({ ...message, sessionId: message.sessionId ?? sessionId }); };
  function end(type, snapshot) {
    if (ended) return;
    link.post({ type, snapshot: snapshot ?? null });
    ended = true;
    stop(); link.close();
  }
  return {
    get sessionId() { return sessionId; },
    /** メインの画面が今つながっているか（閉じた・読み直し中なら false） */
    get mainHere() { return mainHere; },
    useFile: (file, id) => send({ type: 'useFile', file, sessionId: id }),
    useText: (text, id) => send({ type: 'useText', text, sessionId: id }),
    jump: (event, id) => send({ type: 'jump', event, sessionId: id }),
    /** 元のウィンドウに戻す（ボタン） */
    dock: snapshot => end('dock', snapshot),
    /** 窓が閉じた（OS の ✕・パネルを閉じた）。メインは snapshot があれば右パネルを開き直す */
    closed: snapshot => end('closed', snapshot),
  };
}
