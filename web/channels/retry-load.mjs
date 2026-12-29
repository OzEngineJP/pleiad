import { t } from '../i18n.mjs';
import { retryBeforeRead } from '../host-router.mjs';

/** 自動復帰とボタンの両方から読み直さない。待っている間に別の画面へ移ったら破棄する。 */
export function failedLoad({ host, state, error, pane, loading, message, read }) {
  const seq = state.seq;
  let waiting = false;
  const current = () => state.seq === seq;
  const retry = async () => {
    if (waiting || !current()) return;
    waiting = true;
    const reconnecting = error?.hostId && retryBeforeRead(host.hostConnections?.hostConnection(error.hostId));
    if (reconnecting) {
      pane.show(loading);
      await reconnecting;
    }
    if (current()) read();
  };
  const paint = () => {
    if (!waiting && current()) pane.show({ error: { message: message(), retryLabel: t('channels:feed.retry'), retry } });
  };
  paint();
  return { paint, ready() { if (!waiting && current()) read(); } };
}
