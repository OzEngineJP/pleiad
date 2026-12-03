// 開いているページの本文を、画面の手元に Yjs の複製として持ち続ける（共同編集）。ブラウザー版もデスクトップ版の画面も、これを使う。
// - 打った内容はすぐ複製に入れ（edit）、少しまとめて HTTP のページ同期（exchange）で Plus に送る。ifRevision は付けない（Yjs が合わせる）
// - Plus の collab の知らせ（collab-feed.mjs）で届いた差分は、すぐ複製に入れる。つながるたびに 1 回同期し、途切れていた間の差分も取る
// - 認可が read なら書かない（edit は FORBIDDEN）。権限が無くなった・ページが作り直された（FORBIDDEN・NOT_FOUND・GENERATION・SCOPE）は止める
// node の機能は使わない（ブラウザーでも読める）。Plus への口は呼んだ側が渡す:
//   loadScope()                    -> Promise<{ scope: { tenantId, workspaceId } }>
//   request('authorize'|'exchange', body) -> Plus の workspace-page-sync/<action> の答え
//   subscribe(target, { onOpen, onMessage, onStop, onPresence }) -> 止める関数（target は scope + pageId + generation）。
//     止める関数に announce(cursor) があれば、自分のカーソル（Yjs の相対位置）を collab に知らせ、onPresence には自分以外の人が届く（在席とカーソル）
import { createPageDocument, makeCursor, resolveCursor } from '../workspace-data/document.mjs';
import { PAGE_SYNC_VERSION, pageSync } from '../workspace-data/sync.mjs';
import { collabDocumentName, collabFeed, databaseDocumentName } from './collab-feed.mjs';
import { applyPageEdits, pageBlocks, WorkspaceRelayError } from './workspace-operations.mjs';

const stoppedStates = new Set(['blocked', 'closed']);

/**
 * collab に直接つなぐ購読（ブラウザー版と、デスクトップのホスト）。認証券は同期と同じ authorize で取る
 * @param {{ request: (action: string, body: object) => Promise<any>, connect: () => WebSocket }} o
 */
export function collabSubscriber({ request, connect, ...options }) {
  return (target, handlers) => {
    const feed = collabFeed({ ...options, ...handlers, name: collabDocumentName(target), connect,
      authorize: () => request('authorize', { version: PAGE_SYNC_VERSION, scope: target }) });
    return Object.assign(() => feed.close(), { announce: cursor => feed.setLocal(cursor) });
  };
}

// Plus の collab がデータベースについて知らせるもの（包まない JSON）。行が変わった・列やビューが変わった・つないだ先が変わった
const databaseNotices = new Set(['database_row', 'database_schema', 'database_linked']);

/**
 * 1 つのデータベースの変更の知らせを collab で聞く（ブラウザー版と、デスクトップのホスト）。
 * 券は Plus の POST .../databases/{id}/connection-ticket（ticket(databaseId) -> { token }）。
 * 途切れた後につなぎ直したら、間の知らせを取りこぼしているので { type: 'reconnected' } を渡す（読み直しの合図。券の取り直しでは渡さない）
 * @param {{ ticket: (databaseId: string) => Promise<{ token: string }>, connect: () => WebSocket }} o
 * @returns {(target: { tenantId: string, workspaceId: string, databaseId: string }, onNotice: (notice: { type: string }) => void) => () => void}
 */
export function databaseSubscriber({ ticket, connect, ...options }) {
  return (target, onNotice) => {
    let opened = false;
    let gap = false;
    const feed = collabFeed({ ...options, name: databaseDocumentName(target), connect,
      authorize: async () => ({ ticket: (await ticket(target.databaseId)).token }),
      onOpen: () => { if (opened && gap) onNotice({ type: 'reconnected' }); opened = true; gap = false; },
      onState: state => { if (opened && state !== 'open') gap = true; },
      onMessage: message => { if (databaseNotices.has(message?.type)) onNotice(message); } });
    return () => feed.close();
  };
}

/** 画面の client.liveDatabases: 開いているデータベースの変更の知らせを聞く口。watch は止める関数を返す */
export function createLiveDatabases({ loadScope, subscribe }) {
  return {
    watch(databaseId, onNotice) {
      let stop;
      let closed = false;
      loadScope().then(({ scope }) => { if (!closed) stop = subscribe({ ...scope, databaseId }, onNotice); }, () => {});
      return () => { closed = true; stop?.(); };
    },
  };
}

/** 画面の client.live: ページを開く口 */
export function createLivePages({ loadScope, request, subscribe, ...options }) {
  return { open: (meta, handlers = {}) => openLivePage({ ...options, ...handlers, meta, loadScope, request, subscribe }) };
}

/**
 * @param {object} o
 * @param {{ id: string, generation: number, databaseViews?: object[] }} o.meta getPage の答え
 * @param {() => void} [o.onChange] 複製が変わった（自分の編集も、届いた変更も）
 * @param {(state: { status: string, dirty: boolean, code?: string }) => void} [o.onState]
 * @param {(structure: { type: string, id: string, version?: number }) => void} [o.onStructure] 題名・コメントなど、本文の外が変わった知らせ
 * @param {(peers: Peer[]) => void} [o.onPresence] このページを開いている自分以外の人が変わった（カーソルは複製の上の画面の位置。ほかの人の編集で動いたときも呼ぶ）
 *   Peer = { uid, name, color, cursor?: { anchor, head } }（anchor・head は {blockId, path, segment, offset}）
 */
export function openLivePage({ meta, loadScope, request, subscribe, onChange = () => {}, onState = () => {}, onStructure = () => {}, onPresence = () => {},
  delay = 120, renewAfter = 45_000, maxDelay = 30_000, cursorDelay = 100, timers = globalThis, now = () => Date.now() }) {
  const doc = createPageDocument();
  let sync;
  let target;
  let access;
  let grantedAt = 0;
  let closed = false;
  let unsubscribe;
  let timer;
  let timerAt = Infinity;
  let pumping;
  let forced = false;
  let failures = 0;
  let stops = 0;
  let lastError;
  // 在席。collab から届いた人（カーソルは Yjs の相対位置）を、複製の上の画面の位置に直して出す。複製が変わるたびに直し直す（位置は文字に付いてくる）
  let peers = [];
  let shown = [];
  let shownJson = '[]';
  // 自分のカーソル。collab へは 100ms に 1 回までにまとめて送り、接続が作り直されても引き継ぐ
  let cursor = null;
  let cursorTimer;
  let cursorSentAt = -Infinity;

  const closedError = () => new WorkspaceRelayError('UNAVAILABLE', 'Page is closed');
  const stopped = () => !sync || stoppedStates.has(sync.status().status);

  function schedule(wait, force = false) {
    if (force) forced = true;
    if (closed || !sync) return;
    if (timer !== undefined) {
      if (now() + wait >= timerAt) return;
      timers.clearTimeout(timer);
    }
    timerAt = now() + wait;
    timer = timers.setTimeout(() => { timer = undefined; timerAt = Infinity; void pump(); }, wait);
  }

  /** 送るものが無くなるまで同期を続ける。失敗したら間隔を延ばして送り直す（券の取り直しは pageSync がする） */
  function pump() {
    if (pumping) return pumping;
    pumping = (async () => {
      while (!closed && !stopped()) {
        if (!forced && !sync.status().dirty) break;
        forced = false;
        try {
          await sync.sync({ reconnect: now() - grantedAt > renewAfter });
          failures = 0;
          lastError = undefined;
        } catch (error) {
          lastError = error;
          if (closed || stopped()) break;
          if (error?.code !== 'QUOTA_EXCEEDED') {
            failures += 1;
            schedule(Math.min(maxDelay, 250 * 2 ** failures), true);
          }
          break;
        }
      }
    })().finally(() => { pumping = undefined; });
    return pumping;
  }

  function showPresence() {
    if (closed) return;
    const next = peers.map(({ cursor: sent, ...person }) => {
      const place = sent && resolveCursor(doc, sent);
      return place ? { ...person, cursor: place } : person;
    });
    const json = JSON.stringify(next);
    if (json === shownJson) return;
    shown = next;
    shownJson = json;
    onPresence(next);
  }

  function changed() {
    if (closed) return;
    onChange();
    if (peers.some(peer => peer.cursor)) showPresence();
    if (sync.status().dirty) schedule(delay);
  }

  function sendCursor() {
    cursorTimer = undefined;
    cursorSentAt = now();
    unsubscribe?.announce?.(cursor);
  }

  function listen() {
    unsubscribe = subscribe(target, {
      onOpen: () => schedule(0, true),
      onPresence: next => { peers = next; showPresence(); },
      onMessage: message => {
        if (closed) return;
        if (typeof message.update === 'string') {
          try { sync.receive(message); } catch { /* 範囲の違う知らせは捨てる（止めるべきものは receive が止めた） */ }
        }
        if (message.structure && typeof message.structure === 'object') onStructure(message.structure);
      },
      onStop: () => {
        // 権限が変わった・ページが作り直された。同期で確かめ（無くなっていれば止まる）、まだ読めるなら新しい券でまた聞く
        unsubscribe = undefined;
        if (closed) return;
        forced = true;
        void pump().then(() => {
          if (closed || stopped()) return;
          timers.setTimeout(() => { if (!closed && !stopped() && !unsubscribe) listen(); }, Math.min(maxDelay, 2_000 * 2 ** stops++));
        });
      },
    });
    if (cursor) unsubscribe?.announce?.(cursor);
  }

  const ready = (async () => {
    const { scope } = await loadScope();
    if (closed) throw closedError();
    target = { tenantId: scope.tenantId, workspaceId: scope.workspaceId, pageId: meta.id, generation: meta.generation };
    sync = pageSync({ doc, scope: target, onState, transport: {
      authorize: async body => {
        const received = await request('authorize', body);
        access = received?.access;
        grantedAt = now();
        return received;
      },
      exchange: body => request('exchange', body),
    } });
    doc.on('update', changed);
    await sync.sync();
    if (closed) throw closedError();
    if ([...doc.share.keys()].some(name => name !== 'default')) throw new WorkspaceRelayError('FORBIDDEN', 'Unsupported page document');
    listen();
  })();
  ready.catch(() => close());

  function close() {
    if (closed) return;
    closed = true;
    timers.clearTimeout(timer);
    timers.clearTimeout(cursorTimer);
    unsubscribe?.();
    sync?.close({ discard: true });
    doc.destroy();
  }

  return {
    ready,
    doc,
    access: () => access,
    status: () => sync?.status() ?? { status: 'disconnected', dirty: false },
    blocks: () => pageBlocks(doc, meta.databaseViews),
    /** このページを開いている自分以外の人（同じ人の 2 台は 1 人）。カーソルは、いまの複製の上の画面の位置 */
    presence: () => shown,
    /**
     * 自分のカーソル（選択）を知らせる。{ anchor, head }（どちらも {blockId, path, segment, offset}）か、外れたら null。
     * 書ける人だけ送る（読むだけの人のカーソルは出さない。collab も捨てる）。本文は載らず、Yjs の相対位置だけが collab を通る
     */
    setCursor(selection) {
      if (closed || !sync || access !== 'edit') return;
      cursor = selection ? makeCursor(doc, selection) : null;
      if (cursorTimer !== undefined) return;
      cursorTimer = timers.setTimeout(sendCursor, Math.max(0, cursorSentAt + cursorDelay - now()));
    },
    /** 画面の編集を複製へ入れる（同期で）。送るのは少し後。ほかの人が先に消したブロックへの編集は飛ばす */
    edit(edits) {
      if (closed || !sync) throw closedError();
      const status = sync.status();
      if (status.status === 'blocked') throw new WorkspaceRelayError(status.code ?? 'FORBIDDEN', 'Page is no longer available');
      if (access !== 'edit') throw new WorkspaceRelayError('FORBIDDEN', 'Page is read-only');
      return applyPageEdits(doc, edits, { skipMissing: true });
    },
    /** 届いていない変更を取りに行く（送るものがあれば送る） */
    async refresh() {
      await ready;
      forced = true;
      await pump();
    },
    /** 手元の変更を Plus へ送り切る。送れなければ最後の誤りを投げる */
    async flush() {
      await ready;
      for (let round = 0; sync.status().dirty && round < 3; round += 1) {
        if (closed || stopped()) break;
        await pump();
        if (lastError) break;
      }
      if (sync.status().dirty) throw lastError ?? closedError();
    },
    close,
  };
}
