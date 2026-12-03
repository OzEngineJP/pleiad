import { createPortal, flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import type { CreateRoot } from './mountContent';

export type BrowserPageState = { loading: boolean; failed: boolean };
type Options = { bar: HTMLElement; page: HTMLElement; reload: () => void };

export function mountBrowserPageStatus(createRoot: CreateRoot, { bar, page, reload }: Options) {
  const root = createRoot(bar);
  let pending = false;
  let plane: BrowserPageState = { loading: false, failed: false };
  function render() {
    flushSync(() => root.render(<>
      <span role="status">{pending && t('tabs:display.updated')}</span>
      <Button className="bu-page-update" hidden={!pending} onClick={reload}>{t('tabs:display.update')}</Button>
      {createPortal(<>
        <div className="bu-page-sk" hidden={!plane.loading} aria-hidden="true"><span className="history-line" /></div>
        <p className="bu-page-failed" hidden={!plane.failed} role="alert">{plane.failed && t('pages:errors.read-failed')}</p>
      </>, page)}
    </>));
  }
  render();
  return {
    updatePending(next: boolean) {
      if (pending === next) return;
      pending = next;
      render();
    },
    updatePlane(next: BrowserPageState) {
      if (plane.loading === next.loading && plane.failed === next.failed) return;
      plane = next;
      render();
    },
    dispose() { root.unmount(); },
  };
}
