import { apiKeyList } from '../../api-key-ui.mjs';

/**
 * 秘密情報の保存の状態（暗号化できているか）を、画面で 1 つだけ持つ。
 * 設定の左の列の ⚠ と、秘密情報と変数のページ先頭の警告が、同じ値を読む。
 * 状態は起動のときに決まるので、読むのは最初の 1 回と、読めなかったときのつながった知らせ（ready）・キーや秘密の変更の知らせ。
 * @param {{ request: (command: string, args?: object) => Promise<any>, subscribe: (listener: (frame: any) => void) => () => void }} source
 *   subscribe は通信の枠（transport.subscribe。ready と event が流れる）
 */
export function createSecretStorageWatch({ request, subscribe }) {
  /** @type {{ encrypted: boolean, backend?: string, reason?: string, cause?: string } | null} */
  let storage = null;
  let loading = false;
  const listeners = new Set();
  async function load() {
    if (loading || storage) return;
    loading = true;
    try {
      const next = (await apiKeyList(request)).storage;
      if (next && typeof next.encrypted === 'boolean') {
        storage = next;
        for (const listener of listeners) listener();
      }
    } catch { /* ホストにまだつながっていない。つながった知らせ（ready）で読み直す */ } finally { loading = false; }
  }
  const dispose = subscribe(frame => {
    if (storage) return;
    if (frame?.kind === 'ready' || (frame?.kind === 'event' && (frame.event?.type === 'apiKeysChanged' || frame.event?.type === 'secretsChanged'))) void load();
  });
  void load();
  return {
    dispose,
    getSnapshot: () => storage,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
