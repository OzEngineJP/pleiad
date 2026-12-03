// デスクトップ版の画面の共同編集の口（client.live）。束ねる側（vite）だけが読む（web/transport.mjs は素のまま配るので、core を読めない）。
// ページの複製の同期はホストが Plus へ中継し（POST /workspace-data/pageSync）、collab の知らせはホストの SSE（GET /workspace-data/pageEvents）で受ける。
// ホストが Plus の中継を持たない（ローカルの試験の器など）ときは、最初の pageSyncScope が断り、画面は今までの道に戻る。
import { createLivePages } from '../../../core/plus/live-page.mjs';

/**
 * デスクトップ版の画面の client.liveDatabases: 開いているデータベースの変更の知らせを、ホストの SSE（GET /workspace-data/databaseEvents）で受ける。
 * ホストとの間が切れて EventSource がつなぎ直したら、間の知らせを取りこぼしているので { type: 'reconnected' } を渡す。
 * ホストが Plus の中継を持たない（ローカルのストア）ときは 404 で閉じ、何も届かない
 * @param {{ EventSource?: typeof EventSource }} [options]
 */
export function hostLiveDatabases({ EventSource: Events = globalThis.EventSource } = {}) {
  if (!Events) return undefined;
  return {
    /** @param {string} databaseId @param {(notice: { type: string }) => void} onNotice */
    watch(databaseId, onNotice) {
      const events = new Events(`/workspace-data/databaseEvents?database=${encodeURIComponent(databaseId)}`);
      let opened = false;
      events.addEventListener('open', () => { if (opened) onNotice({ type: 'reconnected' }); opened = true; });
      events.addEventListener('message', event => {
        try { onNotice(JSON.parse(event.data)); } catch { /* 読めない知らせは捨てる */ }
      });
      return () => events.close();
    },
  };
}

/**
 * @param {{ requestWorkspace: (operation: string, input: Record<string, unknown>) => Promise<any> }} transport
 * @param {{ EventSource?: typeof EventSource }} [options]
 */
export function hostLivePages(transport, { EventSource: Events = globalThis.EventSource } = {}) {
  if (!Events) return undefined;
  return createLivePages({
    loadScope: () => transport.requestWorkspace('pageSyncScope', {}),
    request: (action, body) => transport.requestWorkspace('pageSync', { action, body }),
    subscribe: ({ pageId, generation }, { onOpen, onMessage, onStop, onPresence }) => {
      const events = new Events(`/workspace-data/pageEvents?page=${encodeURIComponent(pageId)}&generation=${generation}`);
      let done = false;
      let stream; // ホストの、この接続の名前（ready で届く）。自分のカーソルはこれを付けてホストへ送る
      let sending = Promise.resolve();
      const finish = reason => {
        if (done) return;
        done = true;
        events.close();
        onStop(reason);
      };
      const data = event => { try { return JSON.parse(event.data); } catch { return {}; } };
      let last = null; // 最後に知らせようとした自分のカーソル。接続（stream）が決まる前の分は、ready で送る（つなぎ直しの直後に動かした分を落とさない）
      events.addEventListener('ready', event => {
        if (done) return;
        stream = data(event).stream;
        onOpen();
        if (last) announce(last);
      });
      events.addEventListener('message', event => { if (!done) onMessage(data(event)); });
      // 在席（自分以外の人）。ホストが collab の awareness を畳んだもの
      events.addEventListener('presence', event => {
        const { peers } = data(event);
        if (!done) onPresence?.(Array.isArray(peers) ? peers : []);
      });
      events.addEventListener('stop', event => finish(data(event).reason ?? 'UNAVAILABLE'));
      // ホストとの間が切れた。EventSource の自動のつなぎ直しには任せず、複製の側が同期で確かめてから聞き直す
      events.addEventListener('error', () => finish('UNAVAILABLE'));
      const close = () => { done = true; events.close(); };
      // 自分のカーソル。順番を守って 1 つずつ送る（遅れて着いた古い位置が新しい位置を上書きしない）。失敗は捨てる（次の位置か、つなぎ直しで送り直す）
      const announce = cursor => {
        last = cursor;
        if (done || !stream) return;
        const name = stream;
        sending = sending.then(() => done ? undefined : transport.requestWorkspace('pagePresence', { stream: name, cursor })).catch(() => {});
      };
      return Object.assign(close, { announce });
    },
  });
}
