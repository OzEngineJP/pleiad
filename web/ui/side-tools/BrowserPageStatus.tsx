import { createPortal, flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import type { CreateRoot } from './mountContent';

export type BrowserPageState = { loading: boolean; failed: boolean; message?: string };
type Options = { bar: HTMLElement; page: HTMLElement; reload: () => void };

function PagePlane({ plane }: { plane: BrowserPageState }) {
  const loading = useShownMotion<HTMLDivElement>(plane.loading);
  const failed = useShownMotion<HTMLParagraphElement>(plane.failed);
  return <>
    <div className="bu-page-sk" ref={loading} aria-hidden="true"><span className="history-line" /></div>
    <p className="bu-page-failed" ref={failed} role="alert">{plane.failed && (plane.message ?? t('pages:errors.read-failed'))}</p>
  </>;
}

function PageStatus({ pending, plane, page, reload }: { pending: boolean; plane: BrowserPageState; page: HTMLElement; reload: () => void }) {
  const update = useShownMotion<HTMLButtonElement>(pending);
  return <>
    <span role="status">{pending && t('tabs:display.updated')}</span>
    <Button className="bu-page-update" ref={update} onClick={reload}>{t('tabs:display.update')}</Button>
    {createPortal(<PagePlane plane={plane} />, page)}
  </>;
}

export function mountBrowserPageStatus(createRoot: CreateRoot, { bar, page, reload }: Options) {
  const root = createRoot(bar);
  let pending = false;
  let plane: BrowserPageState = { loading: false, failed: false };
  function render() {
    flushSync(() => root.render(<PageStatus pending={pending} plane={plane} page={page} reload={reload} />));
  }
  render();
  return {
    updatePending(next: boolean) {
      if (pending === next) return;
      pending = next;
      render();
    },
    updatePlane(next: BrowserPageState) {
      if (plane.loading === next.loading && plane.failed === next.failed && plane.message === next.message) return;
      plane = next;
      render();
    },
    dispose() { root.unmount(); },
  };
}
