// AI のブラウザー（会話の Chrome）の映像を、プレビューの OS の窓のタブ（kind: 'chrome'）へ中継する。docs/specs/desktop.md
// サーバーにつながっているのはタブを開いた画面（手元の主の画面か、つなぎ先の画面）だけ。窓のタブの頼み（映し始める・届いた印・入力・行き先・
// 引き継ぐ・AI に戻す）をその画面の操作に直し、届いた映像・状態を窓へ回す（その画面 → Electron main → 窓。desktop/preview-windows.cjs）。
// main は、その画面が開いたタブとだけやり取りさせる（ほかの画面のタブには届かない）。
// サーバーは 1 つの接続が同じ会話を見る口を 1 つだけ持つ（core/browser-screencast.mjs の hub）ので、窓へ移した会話は右パネルから外れる
// （移動。複製ではない）。別の会話なら、窓と右パネルで同時に見られる。
// 窓を閉じる・タブの ✕・「右パネルに入れる」で右パネルへ戻り、右パネルがその会話の映像を開き直すと窓のタブは外れる。

const SOURCE = 'chrome';
const FORWARD = new Set(['frame', 'mark', 'video', 'ended']);
const TRAVEL = new Set(['back', 'forward', 'reload']);
const size = (value, low, high, fallback) => Number.isFinite(value) ? Math.min(high, Math.max(low, Math.round(value))) : fallback;
const failure = error => ({ ok: false, error: String(error?.message ?? error ?? 'failed').slice(0, 200), code: typeof error?.code === 'string' ? error.code : null });

/**
 * @param {object} o
 * @param {object} o.bridge  画面の preload の previewWindows（onChromeRequest・chromeSend・chromeDrop・chromeSync・chromeHeld。主の窓とつなぎ先の窓）
 * @param {object} [o.operations]  映像の操作（startScreencast・acknowledgeScreencast・inputScreencast・navigate・pinWindow・takeOver・resume）
 * @param {(sessionId:string, current:boolean) => object} [o.createView]
 * @param {(sessionId: string, state: object | null, view?:object, current?:boolean) => { viewOnly: boolean, badge: object, url: string, title: string }} o.describe
 *   見出しに出すもの（右パネルの札と同じ決まり。web/browser-unify.mjs）
 * @param {(sessionId: string, tabId: string | null) => void} [o.refused]  サーバーが「見るだけ」と断った（持ち手が古かった）
 * @param {(sessionId: string) => void} [o.onHold]  窓が持った（右パネルはその会話の映像を外す）
 * @param {() => void} [o.onChange]  持っている会話が替わった（右パネルのタブの列を描き直す）
 * @param {(sessionId: string, state: object | null) => void} [o.openPanel]  窓から戻ってきた（右パネルでその会話の映像を開く。state は窓が見ていたタブ）
 * @param {(hostId: string | null) => object} [o.operationsFor]
 * @param {(sessionId: string) => string | null | undefined} [o.otherHostOf]
 * @param {Array<string | {hostId:string,sessionId:string}>} [o.held]
 */
export function createChromeWindowRelay(o) {
  if (!o?.bridge?.onChromeRequest || !o.bridge.chromeSend) return null;
  // 手元と別ホストが同じ会話番号を使える。接続ごとに映像・操作・最後の 1 枚を分ける。
  const hosts = new Map();
  function forHost(hostId = null) {
    if (!hosts.has(hostId)) {
      const operations = o.operationsFor ? o.operationsFor(hostId) : o.operations;
      hosts.set(hostId, relay({ ...o, hostId, operations }));
    }
    return hosts.get(hostId);
  }
  const local = forHost();
  const off = o.bridge.onChromeRequest(req => forHost(req?.hostId).request(req));
  // 読み直す前から窓にあった会話を、映し直しを頼む前に持っておく。
  for (const ref of Array.isArray(o.held) ? o.held : []) {
    if (typeof ref === 'string') local.hold(ref);
    else if (ref?.hostId) forHost(ref.hostId).hold(ref.sessionId);
  }
  o.bridge.chromeSync?.();
  return Object.assign(local, { forHost,
    syncWindows() { for (const host of hosts.values()) host.syncAll(); },
    dispose() {
      off?.();
      for (const host of hosts.values()) host.clear();
      hosts.clear();
    },
  });
}

function relay({ bridge, operations, describe, refused = () => {}, onHold = () => {}, onChange = () => {}, openPanel = () => {}, hostId, otherHostOf, createView }) {
  const held = new Map();   // sessionId -> { state, size, last }
  let offline = false;
  const dest = hostId ? { hostId } : {};
  const matches = id => !otherHostOf || otherHostOf(id) === hostId;
  const send = (sessionId, message) => bridge.chromeSend({ ...dest, sessionId, message });

  function hold(sessionId) {
    if (held.has(sessionId)) return held.get(sessionId);
    const entry = { state: null, size: null, last: '', frame: null, view: createView?.(sessionId, matches(sessionId)) };
    held.set(sessionId, entry);
    if (matches(sessionId)) onHold(sessionId);
    onChange();
    return entry;
  }
  function acceptState(entry, next) {
    if (!next || typeof next !== 'object') return false;
    if (Number.isSafeInteger(entry.state?.sequence) && (!Number.isSafeInteger(next.sequence) || next.sequence <= entry.state.sequence)) return false;
    entry.state = next;
    return true;
  }
  /** 見出し（URL・題・操作中の札）を窓へ。変わったときだけ */
  function sync(sessionId) {
    const entry = held.get(sessionId);
    if (!entry || offline || (entry.stale && !entry.state)) return;
    const current = matches(sessionId);
    const shown = entry.view || current ? describe(sessionId, entry.state, entry.view, current) ?? {} : { viewOnly: true };
    const message = { type: 'control', viewOnly: shown.viewOnly === true, badge: shown.badge ?? { visible: false, mode: 'human' }, url: String(shown.url ?? ''), title: String(shown.title ?? ''),
      suspended: entry.state?.suspended === true };
    const key = JSON.stringify(message);
    if (key === entry.last) return;
    entry.last = key;
    send(sessionId, message);
  }

  async function start(sessionId, args) {
    // 右パネルへ戻した後に届いた、外したタブからの start は受けない（main の窓にもうそのタブが無い）。
    // 受けると hold し直して、右パネルが映し始めた同じ会話の映像の行き先を窓へ移してしまう
    if (!held.has(sessionId) && typeof bridge.chromeHeld === 'function') {
      const ids = await Promise.resolve(bridge.chromeHeld()).catch(() => null);
      if (Array.isArray(ids) && !ids.some(ref => hostId ? ref?.hostId === hostId && ref.sessionId === sessionId : ref === sessionId)) throw Object.assign(new Error('not-held'), { code: 'not-held' });
    }
    // 窓のタブが先に start を送っても、主の画面が先に hold しても（openEntry の drop と入れ違っても）、最初の start は 1 回だけタブを合わせる
    const entry = hold(sessionId);
    const first = !entry.size;
    entry.paused = false;
    entry.size = { width: size(args.width, 160, 7680, 880), height: size(args.height, 120, 4320, 640), scale: Number.isFinite(args.scale) && args.scale > 0 && args.scale <= 4 ? args.scale : 1 };
    if (offline) return null;
    const requested = entry.size;
    const active = () => held.get(sessionId) === entry && !entry.paused && !offline && entry.size === requested;
    let result;
    try { result = await operations.startScreencast({ sessionId, source: SOURCE, ...requested, device: 'pc' }); }
    catch (error) {
      if (!active()) return null;
      if (!entry.stale) throw error;
      send(sessionId, { type: 'ended' });
      return null;
    }
    if (!active()) return null;
    acceptState(entry, result?.state);
    if (entry.frame) {
      // 窓のタブが描き直された（別の窓へ移した・読み直した）か、タブが聞き始める前に 1 枚届いていた。サーバーは同じ 1 枚を送り直さないので
      // 最後の 1 枚を渡し、返事を待っているかもしれない 1 枚を手放す（3 秒の途切れ扱いを待たない。印の返事は送らないので遅れの測りには入らない。
      // 返事の済んだ番号の返事はサーバーが捨てる）
      send(sessionId, entry.frame);
      void Promise.resolve(operations.acknowledgeScreencast({ sessionId, source: SOURCE, seq: entry.frame.seq })).catch(() => {});
    }
    // 右パネルで選んでいた Chrome のタブを映す（AI のタブなら固定を外して AI を追う）
    const target = typeof args.target === 'string' ? args.target : null;
    if (first && target) {
      const pinned = await operations.pinWindow({ sessionId, windowId: null, tabId: target === entry.state?.agentTabId ? null : target }).catch(() => null);
      if (held.has(sessionId)) acceptState(entry, pinned?.state);
    }
    entry.last = '';
    sync(sessionId);
    return null;
  }
  function refuse(sessionId, tabId) {
    if (matches(sessionId)) refused(sessionId, tabId);
    if (tabId) update({ type: 'tab:holder', sessionId, targetId: tabId, holder: 'ai' });
  }
  function update(event) {
    const view = held.get(event.sessionId)?.view;
    if (!view) return;
    view.event(event);
    sync(event.sessionId);
  }
  async function input(sessionId, args) {
    const tabId = held.get(sessionId)?.state?.tabId ?? null;
    // 結果（コピーした文字・カーソルの形など）は窓へ返す（web/screencast-frame.mjs が使う）
    try { return { result: await operations.inputScreencast({ sessionId, source: SOURCE, tabId: tabId ?? undefined, input: args.input }) ?? null }; }
    catch (error) {
      if (error?.code !== 'view-only') throw error;
      refuse(sessionId, tabId);   // 引き継ぐ・AI への返しが入れ違った: 札を AI の形へ戻して [引き継ぐ] を促す
      return { blocked: true };
    }
  }
  /** アドレス欄の URL（args.url）か、戻る・進む・再読み込み（args.action）。右パネルのアドレス欄と同じ操作 */
  async function navigate(sessionId, args) {
    const travel = TRAVEL.has(args.action) ? args.action : null;
    if (!travel && (typeof args.url !== 'string' || !args.url)) return null;
    const tabId = held.get(sessionId)?.state?.tabId ?? null;
    try { await operations.navigate({ sessionId, targetId: tabId ?? undefined, ...(travel ? { action: travel } : { action: 'navigate', input: args.url }) }); return null; }
    catch (error) {
      if (error?.code !== 'view-only') throw error;
      refuse(sessionId, tabId);
      return { blocked: true };
    }
  }
  const methods = {
    start,
    stop(sessionId) {
      const entry = held.get(sessionId);
      if (!entry || entry.paused) return;
      entry.paused = true;
      if (!offline) return operations.stopScreencast({ sessionId, source: SOURCE });
    },
    input,
    navigate,
    ack: (sessionId, args) => operations.acknowledgeScreencast({ sessionId, source: SOURCE, seq: args.seq, ...(args.mark === true ? { mark: true } : {}) }),
    takeOver: (sessionId) => operations.takeOver({ sessionId, by: 'screen', tabId: held.get(sessionId)?.state?.agentTabId ?? undefined }),
    resume: (sessionId) => operations.resume({ sessionId }),
  };

  function request(request) {
    const { sessionId, method, args = {}, reqId = null } = request ?? {};
    const run = methods[method];
    if (typeof sessionId !== 'string' || !run) return;
    // 窓が持っていない会話へは start（窓のタブが映し始める）だけ受ける
    const work = Promise.resolve().then(() => {
      const entry = held.get(sessionId);
      if (method !== 'start' && (!entry || entry.paused || (offline && method !== 'stop'))) {
        throw Object.assign(new Error('not-held'), { code: 'not-held' });
      }
      return run(sessionId, args);
    });
    work.then(result => {
      if (reqId) send(sessionId, { type: 'reply', reqId, ok: true, ...(result?.blocked ? { blocked: true } : {}), ...(method === 'input' && result && 'result' in result ? { result: result.result } : {}) });
      if (method === 'takeOver' || method === 'resume') sync(sessionId);
    }, error => { if (reqId) send(sessionId, { type: 'reply', reqId, ...failure(error) }); });
  }

  return {
    request, update,
    /** WS の screencast（source: 'chrome'）。窓が持っている会話なら窓へ回して true（右パネルへは渡さない） */
    onMessage(event) {
      const entry = held.get(event?.sessionId);
      if (!entry || event.source !== SOURCE) return false;
      if (offline || entry.paused) return true;
      if (event.type === 'state') { if (acceptState(entry, event.state)) sync(event.sessionId); }
      else if (event.type === 'interaction') {
        const tabId = event.interaction?.tabId;
        if (event.interaction && (!tabId || tabId === entry.state?.tabId)) send(event.sessionId, { type: 'interaction', interaction: event.interaction });
      }
      else if (event.type === 'frame') {
        if (entry.stale) {
          entry.stale = false;
          send(event.sessionId, { type: 'video', stale: false });
        }
        entry.frame = { type: 'frame', data: event.data, seq: event.seq, metadata: event.metadata ?? null, tabId: event.tabId ?? null };
        send(event.sessionId, entry.frame);
      }
      else if (event.type === 'video' && entry.stale) return true;
      else if (FORWARD.has(event.type)) send(event.sessionId, event);
      return true;
    },
    holds: sessionId => held.has(sessionId),
    get sessions() { return [...held.keys()]; },
    /** 右パネルのタブを窓へ移した（窓が開いた・落とした）。窓のタブが映し始めるまでの映像も窓へ回す */
    hold(sessionId) { if (sessionId) hold(sessionId); },
    /** 窓から戻ってきた（窓を閉じた・✕・右パネルに入れる）。右パネルで開く */
    release(sessionId) {
      const entry = held.get(sessionId);
      if (!entry) return false;
      held.delete(sessionId);
      onChange();
      const opened = !offline && matches(sessionId) && openPanel(sessionId, entry.state) !== false;
      if (!opened && !offline && !entry.paused) {
        void operations.stopScreencast({ sessionId, source: SOURCE }).catch(() => {});
      }
      return true;
    },
    /** 右パネルがその会話の映像を開き直す: 窓のタブを外す */
    drop(sessionId) {
      if (!held.delete(sessionId)) return;
      bridge.chromeDrop?.({ ...dest, sessionId });
      onChange();
    },
    sync, syncAll() { for (const id of held.keys()) sync(id); },
    /**
     * サーバーの chromeWindow（会話の Chrome の窓が開いた・閉じた）。
     * 窓のタブが映している会話の窓が開いたら、そのタブの大きさで映し直す。サーバーは新しい映し口に 1 枚も送らないので、
     * 窓を閉じて「終わりました」のカーテンが出た後に開き直しても、これが無いと映像が戻らない（右パネルは自分で startScreencast し直す）
     */
    windowEvent(event) {
      if (event?.type !== 'chromeWindow' || !(event.windows > 0)) return false;
      const entry = held.get(event.sessionId);
      if (!entry?.size || entry.paused || offline) return false;
      entry.state = null; entry.last = ''; entry.frame = null;
      void start(event.sessionId, entry.size).catch(() => {});
      return true;
    },
    disconnected() {
      offline = true;
      for (const [sessionId, entry] of held) {
        entry.frame = null;
        entry.stale = true;
        send(sessionId, { type: 'video', stale: true });
      }
    },
    /** つなぎ直した: サーバーは切れた接続を外しているので、窓のタブの大きさで映し直す */
    reconnected() {
      offline = false;
      for (const [sessionId, entry] of held) {
        entry.state = null; entry.last = ''; entry.frame = null;
        if (entry.size && !entry.paused) void start(sessionId, entry.size).catch(() => {});
      }
    },
    clear() { held.clear(); },
  };
}

/**
 * 右パネル（web/chrome-panel.mjs）に渡す映像の操作。窓が持っている会話を右パネルが映し始めたら、窓のタブを外して右パネルへ戻す。
 * 窓へ移した後の右パネルの「映像を止める」は送らない（窓のタブが同じ接続で受けている）
 * @param {object} operations
 * @param {(hostId?: string) => ReturnType<typeof createChromeWindowRelay> | null} getRelay
 */
export function guardChromeOperations(operations, getRelay) {
  const guarded = Object.create(operations);
  guarded.startScreencast = args => {
    const current = getRelay(args?.hostId);
    if (args?.source === SOURCE && current?.holds(args.sessionId)) current.drop(args.sessionId);
    return operations.startScreencast(args);
  };
  guarded.stopScreencast = args => {
    if (args?.source === SOURCE && getRelay(args?.hostId)?.holds(args.sessionId)) return Promise.resolve(null);
    return operations.stopScreencast(args);
  };
  return guarded;
}
