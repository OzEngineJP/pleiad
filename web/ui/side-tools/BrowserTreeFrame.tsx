import { t } from '../../i18n.mjs';
import { browserIconPaths } from '../../browser-icon-paths.mjs';
import { Button } from '../components/Button';
import { mountContent, type CreateRoot } from './mountContent';

type Parts = {
  title: HTMLSpanElement;
  close: HTMLButtonElement;
  locate: HTMLButtonElement;
  collapse: HTMLButtonElement;
  list: HTMLDivElement;
  failed: HTMLDivElement;
  retry: HTMLButtonElement;
  resize: HTMLDivElement;
};
type Actions = { close: () => void; locate: () => void; collapse: () => void; retry: () => void };

function TreeFrame({ parts, actions }: { parts: Parts; actions: Actions }) {
  const locate = t('filePreview.treeLocate');
  const collapse = t('filePreview.treeCollapseAll');
  const close = t('tabs:tree.close');
  return <>
    <div className="bu-explorer-head">
      <span ref={node => { if (node) parts.title = node; }} />
      <Button ref={node => { if (node) parts.locate = node; }} className="bu-icon" title={locate} aria-label={locate} onClick={actions.locate}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="1.6" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" /></svg>
      </Button>
      <Button ref={node => { if (node) parts.collapse = node; }} className="bu-icon" title={collapse} aria-label={collapse} onClick={actions.collapse}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l5 5 5-5M7 20l5-5 5 5" /></svg>
      </Button>
      <Button ref={node => { if (node) parts.close = node; }} className="bu-icon" title={close} aria-label={close} onClick={actions.close}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={browserIconPaths.close} /></svg>
      </Button>
    </div>
    <div className="tree bu-explorer-list" aria-label={t('tabs:address.tree')} ref={node => { if (node) parts.list = node; }} />
    <div className="bu-explorer-failed" hidden ref={node => { if (node) parts.failed = node; }}>
      <p id="browser-explorer-failed">{t('filePreview.treeLoadFailed')}</p>
      <Button className="btn btn-quiet" aria-describedby="browser-explorer-failed" onClick={actions.retry}
        ref={node => { if (node) parts.retry = node; }}>{t('filePreview.treeRetry')}</Button>
    </div>
    <div className="bu-tree-resize" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t('tabs:tree.width')}
      ref={node => { if (node) parts.resize = node; }} />
  </>;
}

export function mountBrowserTreeFrame(createRoot: CreateRoot, element: HTMLElement, actions: Actions) {
  const parts = {} as Parts;
  const { dispose } = mountContent(createRoot, element, TreeFrame, { parts, actions }, true);
  return { ...parts, dispose };
}
