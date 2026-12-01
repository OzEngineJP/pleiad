// デスクトップ版の画面の共同編集の口（client.live）。束ねる側（vite）だけが読む（web/transport.mjs は素のまま配るので、core を読めない）。
// ページの複製の同期はホストが Plus へ中継し（POST /workspace-data/pageSync）、collab の知らせはホストの SSE（GET /workspace-data/pageEvents）で受ける。
// ホストが Plus の中継を持たない（ローカルの試験の器など）ときは、最初の pageSyncScope が断り、画面は今までの道に戻る。
import { createLivePages } from '../../../core/plus/live-page.mjs';

/**
 * @param {{ requestWorkspace: (operation: string, input: Record<string, unknown>) => Promise<any> }} transport
 * @param {{ EventSource?: typeof EventSource }} [options]
 */
export function hostLivePages(transport, { EventSource: Events = globalThis.EventSource } = {}) {
  if (!Events) return undefined;
  return createLivePages({
    loadScope: () => transport.requestWorkspace('pageSyncScope', {}),
    request: (action, body) => transport.requestWorkspace('pageSync', { action, body }),
    subscribe: ({ pageId, generation }, { onOpen, onMessage, onStop }) => {
      const events = new Events(`/workspace-data/pageEvents?page=${encodeURIComponent(pageId)}&generation=${generation}`);
      let done = false;
      const finish = reason => {
        if (done) return;
        done = true;
        events.close();
        onStop(reason);
      };
      const data = event => { try { return JSON.parse(event.data); } catch { return {}; } };
      events.addEventListener('ready', () => { if (!done) onOpen(); });
      events.addEventListener('message', event => { if (!done) onMessage(data(event)); });
      events.addEventListener('stop', event => finish(data(event).reason ?? 'UNAVAILABLE'));
      // ホストとの間が切れた。EventSource の自動のつなぎ直しには任せず、複製の側が同期で確かめてから聞き直す
      events.addEventListener('error', () => finish('UNAVAILABLE'));
      return () => { done = true; events.close(); };
    },
  });
}
