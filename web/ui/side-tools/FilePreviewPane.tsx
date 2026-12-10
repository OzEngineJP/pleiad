import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { useExchangeMotion, useShownMotion } from '../components/useShownMotion';
import { ToolIcon } from './ToolIcon';

export type FilePreviewPaneActions = {
  toggleTree: () => void;
  more: () => void;
  widen: () => void;
  popout: () => void;
  dock: () => void;
  close: () => void;
  view: (source: boolean) => void;
  location: () => void;
  reload: () => void;
  reloadGit: () => void;
  copyPath: () => void;
  locate: () => void;
  collapse: () => void;
  reveal: () => void;
  use: () => void;
};

export type FilePreviewPaneLayout = {
  kind: string;
  views: boolean;
  toolbarVisible: boolean;
  treeVisible: boolean;
  footerVisible: boolean;
  browser: boolean;
};

export type FilePreviewPaneSize = { expanded: boolean; narrow: boolean };
export type FilePreviewPaneText = {
  title?: string | Node;
  subtitle?: string;
  note?: string;
  status?: string;
  statusTitle?: string;
  reloadTitle?: string;
};

function PreviewTitle({ title }: { title?: string | Node }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || !title || typeof title === 'string') return;
    host.append(title);
    return () => { if (title.parentNode === host) host.removeChild(title); };
  }, [title]);
  return <span className="file-preview-name" ref={ref}>{typeof title === 'string' ? title : null}</span>;
}

function PreviewIconButton({ icon, label, ...props }: ComponentProps<typeof Button> & {
  icon: ComponentProps<typeof ToolIcon>['name'];
  label: string;
}) {
  return <Button className="btn btn-icon" aria-label={label} title={label} {...props}><ToolIcon name={icon} /></Button>;
}

// The slot controller moves action nodes between these stable hosts. Mount this frame once.
export function FilePreviewPane({ actions, translate: t, layout, size, text }: {
  actions: FilePreviewPaneActions;
  translate: (key: string) => string;
  layout?: FilePreviewPaneLayout;
  size?: FilePreviewPaneSize;
  text?: FilePreviewPaneText;
}) {
  const kind = useShownMotion<HTMLSpanElement>(Boolean(layout?.kind), { kind: 'fast' });
  const toolbar = useShownMotion<HTMLDivElement>(Boolean(layout?.toolbarVisible));
  const views = useShownMotion<HTMLDivElement>(Boolean(layout?.views), { kind: 'fast' });
  const note = useShownMotion<HTMLDivElement>(Boolean(text?.note));
  const tree = useShownMotion<HTMLDivElement>(Boolean(layout?.treeVisible));
  const [content, browserContent] = useExchangeMotion<HTMLDivElement, HTMLDivElement>(!layout?.browser);
  const foot = useShownMotion<HTMLElement>(Boolean(layout?.footerVisible));
  return <>
    <div className="file-preview-resize" tabIndex={0} role="separator" aria-label={t('filePreview.width')}
      aria-orientation="vertical" aria-valuemin={30} aria-valuemax={65} />
    <header className="file-preview-head">
      <div className="file-preview-title">
        <h2><PreviewTitle title={text?.title} /><span className="file-preview-kind" ref={kind}>{layout?.kind}</span></h2>
        <div className="file-preview-path">{text?.subtitle}</div>
      </div>
      <div className="file-preview-actions" />
    </header>
    <div className="file-preview-toolbar" ref={toolbar}>
      <div className="file-preview-switch" aria-label={t('filePreview.viewMode')} ref={views}>
        <Button className="btn" data-file-control="rendered" onClick={() => actions.view(false)}>{t('filePreview.preview')}</Button>
        <Button className="btn" data-file-control="original" onClick={() => actions.view(true)}>{t('filePreview.original')}</Button>
      </div>
      <div className="file-preview-tools" />
    </div>
    <div className="file-preview-location" hidden>
      <Input readOnly aria-label={t('filePreview.fullPath')} />
      <PreviewIconButton icon="copy" label={t('filePreview.copyPath')} data-file-control="copy" onClick={actions.copyPath} />
    </div>
    <div className="file-preview-note" role="status" ref={note}>{text?.note}</div>
    <div className="file-preview-body-layout">
      <div className="file-preview-tree-pane collapsed" ref={tree}>
        <div className="file-preview-tree-header">
          <span>{t('filePreview.explorer')}</span>
          <div className="file-preview-tree-tools">
            <PreviewIconButton icon="locate" label={t('filePreview.treeLocate')} onClick={actions.locate} />
            <PreviewIconButton icon="collapseAll" label={t('filePreview.treeCollapseAll')} onClick={actions.collapse} />
          </div>
        </div>
        <div className="tree file-preview-tree" />
      </div>
      <div className="file-preview-content" aria-label={t('filePreview.contents')} tabIndex={0} ref={content} />
      <div className="file-preview-content file-preview-browser-content" ref={browserContent} />
    </div>
    <footer className="file-preview-foot" ref={foot}><span role="status" title={text?.statusTitle}>{text?.status}</span><div className="file-preview-foot-actions" /></footer>
    <div hidden>
      <PreviewIconButton icon="folder" label={t('filePreview.tree')} data-file-control="tree" aria-expanded={false} onClick={actions.toggleTree} />
      <PreviewIconButton icon="more" label={t('files.currentActions')} data-file-control="more" aria-haspopup="menu" onClick={actions.more} />
      <PreviewIconButton icon={size?.expanded ? 'collapse' : 'expand'}
        label={size?.expanded ? t('filePreview.besideChat') : t('filePreview.expand')}
        data-file-control="wide" className="btn btn-icon btn-wide" onClick={actions.widen} />
      <PreviewIconButton icon="popout" label={t('filePreview.popout')} data-file-control="popout" onClick={actions.popout} />
      <PreviewIconButton icon="dock" label={t('filePreview.dock')} data-file-control="dock" onClick={actions.dock} />
      <PreviewIconButton icon={size?.narrow ? 'back' : 'close'}
        label={size?.narrow ? t('filePreview.backToChat') : size ? t('filePreview.closePreview') : t('filePreview.close')}
        data-file-control="close" onClick={actions.close} />
      <PreviewIconButton icon="refresh" label={t('git.reload')} title={text?.reloadTitle || t('git.reload')}
        data-file-control="reloadGit" onClick={actions.reloadGit} />
      <Button className="btn" data-file-control="path" aria-expanded={false} onClick={actions.location}>{t('filePreview.path')}</Button>
      <Button className="btn" data-file-control="reload" onClick={actions.reload}>{t('filePreview.reload')}</Button>
      <Button className="btn" data-file-control="reveal" onClick={actions.reveal}>{t('files.menu.revealFile')}</Button>
      <a className="btn" data-file-control="save" download="" title={t('filePreview.saveFile')}>{t('filePreview.save')}</a>
      <Button className="btn" data-file-control="use" onClick={actions.use}>{t('filePreview.use')}</Button>
    </div>
  </>;
}
