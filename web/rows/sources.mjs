// 一覧の行の読み元。どれも同じ形で、返す値は relay/rows/contract.mjs の list・changes の返事のまま（hosts を含む）:
//   { list({ cursor, limit }), changes({ epoch, since }), read(reads), watch(onChange) → やめる関数 }
// watch は、変わった時のほかに、つながった時とつなぎ直した時にも onChange を呼ぶ（その間の変化を changes で聞くため）。
// 失敗は code の付いた例外。NO_STORAGE は保存先が無い、UPDATE_REQUIRED はホストの版が古い。ほかは、また試せばよい失敗。
import { createRowsClient } from './client.mjs';

/** 端末に残す控え（web/rows/other-rows.mjs）の鍵。ログアウトで消す */
export const ROWS_CACHE_KEY = 'pleiad-rows';

/**
 * 保存先（自分の中継・Pleiad Plus）の読み元。つながっていなくても、控えの鍵にできるように返す。
 * ホストやログインが変わったら呼び直す。key が同じなら同じ読み元（key は、つなぎ先と、アカウントか読めるホストの組で決まる）
 * @param {{ desktop?: { rowStores?: object } | null, plusHost?: { rowStore?: { key: string, send: Function } | null } | null, mobile?: { rows?: object } | null }} o
 *   desktop: デスクトップの橋（web/shell-bridge.mjs）。plusHost: ブラウザー版の Plus（web/plus-host-transport.mjs）。mobile: アプリの殻（window.pleiadRemote）
 * @returns {Promise<{ key: string, plus: boolean, list: Function, changes: Function, read: Function, watch: Function }[]>}
 */
export async function storedRows({ desktop = null, plusHost = null, mobile = null }) {
  const bridge = desktop?.rowStores;
  if (bridge) return (await bridge.list()).map(({ key, via }) => ({ ...bridged(bridge, key), plus: via === 'plus' }));
  const store = plusHost?.rowStore;
  if (store) return [{ key: store.key, plus: true, ...createRowsClient(store.send) }];
  return (await mobileStores(mobile)).map(({ key, send, via, legacy }) => ({ key, legacy, plus: via === 'plus', ...createRowsClient(send) }));
}

/** 一覧と正本の共通の送信口。旧アプリは key と plus を返す。 */
export async function mobileStores(mobile, target) {
  const rows = mobile?.rows;
  if (typeof rows?.stores === 'function' && typeof rows?.post === 'function' && typeof rows?.events === 'function') {
    return (await rows.stores(target)).map(({ key, items, via, selected, plus }) => ({
      key, items, via: via ?? (plus ? 'plus' : 'own'), legacy: !via && typeof plus === 'boolean', selected, send: mobileSend(rows, key) }));
  }
  return [];
}

/** createRowsClient の Response として足りる形を、アプリの橋の post/events から作る（資格は殻だけが持つ） */
function mobileSend(rows, key) {
  const encode = new TextEncoder();
  const responseOf = (status, text, body) => ({
    ok: status >= 200 && status < 300,
    status,
    body,
    async json() { return JSON.parse(text || '{}'); },
    async text() { return text || ''; },
  });
  return (path, init) => {
    if (path.endsWith('/events')) return mobileEvents(rows, key, path, init.signal, responseOf, encode);
    if (init.signal.aborted) return Promise.reject(init.signal.reason);
    return untilAbort(rows.post(key, path, init.body), init.signal).then(reply => {
      if (!reply?.status) throw new Error('mobile rows unreachable');
      return responseOf(reply.status, reply.body || '', null);
    });
  };
}

/** 殻への依頼は途中でやめられないので、合図が切れたら待つのをやめる（遅れて来た返事は捨てる） */
function untilAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * 合図の線。殻は { event: 'open', status }・'data'・'alive'（置き場の空の行。client.mjs は黙った線を切るので、ここにも流す）・
 * 'end'・'error' を順に知らせる。こちらからやめると、殻はもう何も知らせないので、待っている側はここで終わらせる
 */
function mobileEvents(rows, key, path, signal, responseOf, encode) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    let controller, handle = null, opened = false, closed = false;
    const body = new ReadableStream({
      start(next) { controller = next; },
      cancel() { close(); },
    });
    function close() {
      if (closed) return false;
      closed = true;
      signal?.removeEventListener('abort', abort);
      handle?.close();
      return true;
    }
    function fail(error) {
      if (opened) controller.error(error);
      else reject(error);
    }
    function abort() {
      if (close()) fail(signal.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
    handle = rows.events(key, path, ({ event, status }) => {
      if (closed) return;
      if (event === 'open') {
        opened = true;
        resolve(responseOf(status, '', body));
        if (status < 200 || status >= 300) close();
      } else if (event === 'data' || event === 'alive') {
        controller.enqueue(encode.encode(event === 'data' ? 'data: {}\n\n' : ': \n\n'));
      } else {
        close();
        if (event === 'end' && opened) controller.close();
        else fail(new Error('mobile rows events disconnected'));
      }
    });
    if (closed) handle.close();
  });
}

/** main に 1 回頼む（web/ui/data/screen-items.mjs も使う） */
export const bridgeCall = (bridge, key) => async (name, body) => {
  const reply = await bridge.call(key, name, body);
  if (!reply.ok) throw Object.assign(new Error(`rows: ${reply.code}`), { code: reply.code });
  return reply.result;
};

/** 資格を持つ main（desktop/row-stores.cjs）が送る */
function bridged(bridge, key) {
  const call = bridgeCall(bridge, key);
  return {
    key,
    list: query => call('list', query),
    changes: query => call('changes', query),
    read: async reads => { await call('read', reads); },
    watch: bridgeWatch(bridge, key),
  };
}

/** main に変化の合図を頼む watch。同じ保存先を読む物は、1 本の線を分け合う（web/ui/data/screen-items.mjs も使う） */
export const bridgeWatch = (bridge, key) => (onChange) => {
  const off = bridge.onChange(changed => { if (changed === key) onChange(); });
  void bridge.watch(key, true);
  return () => { off(); void bridge.watch(key, false); };
};

/**
 * つながっているホストに直接聞く読み元（core/ops/rows.mjs）。チームの行を読む。
 * 止まっているクラウドは、起こさずに読めた分を list が返す（web/stopped-cloud-read.mjs）
 * @param {object} connection ホストの口（web/host-connection.mjs の hostConnection）
 * @param {string|null} [workspaceId] 見ているワークスペース（null は個人）
 */
export function hostRows(connection, workspaceId = null) {
  const call = (name, args) => connection.command('invoke', { op: `rows.${name}`, args, workspaceId }).catch(error => {
    throw error?.code === 'NOT_FOUND' ? Object.assign(error, { code: 'UPDATE_REQUIRED' }) : error;
  });
  return {
    list: query => call('list', query),
    changes: query => call('changes', query),
    read: async reads => { await call('read', { reads }); },
    watch(onChange) {
      let ready = false, off = null, stopped = false;
      const follow = () => {
        const now = connection.state === 'ready';
        if (now === ready) return;
        ready = now;
        off?.();
        off = now ? connection.subscribe(frame => { if (frame?.kind === 'event' && frame.event?.type === 'rowsChanged') onChange(); }) : null;
        // 頼めなかった時は、次につながった時に頼み直す（古い版なら list の例外で分かる）
        if (now) call('watch', { on: true }).then(() => { if (!stopped) onChange(); }, () => {});
      };
      const offState = connection.onState(follow);
      follow();
      return () => {
        stopped = true;
        offState();
        off?.();
        if (connection.state === 'ready') call('watch', { on: false }).catch(() => {});
      };
    },
  };
}
