import { createPortal, flushSync } from 'react-dom';
import { mountContent, type CreateRoot } from './mountContent';
import { FilePreviewPane, type FilePreviewPaneActions, type FilePreviewPaneLayout, type FilePreviewPaneSize, type FilePreviewPaneText } from './FilePreviewPane';
import { FileTreeRow, type FileTreeRowProps } from './FileTreeRow';
import { PreviewConfirmationNotice, type PreviewConfirmationNoticeProps } from './PreviewConfirmationNotice';
import { VisualizationFrame, type VisualizationFrameProps } from './VisualizationFrame';

type FilePreviewStateProps = { title: string; description?: string };

function FilePreviewState({ title, description }: FilePreviewStateProps) {
  return <div className="file-preview-state"><h3>{title}</h3>{description && <p>{description}</p>}</div>;
}

export function mountFilePreviewState(createRoot: CreateRoot, element: HTMLElement, props: FilePreviewStateProps) {
  return mountContent(createRoot, element, FilePreviewState, props);
}

export function mountPreviewConfirmationNotice(createRoot: CreateRoot, element: HTMLElement, props: PreviewConfirmationNoticeProps) {
  return mountContent(createRoot, element, PreviewConfirmationNotice, props);
}

export function mountVisualizationFrame(createRoot: CreateRoot, element: HTMLElement, props: VisualizationFrameProps) {
  return mountContent(createRoot, element, VisualizationFrame, props, true);
}

export function createFilePreviewPane(createRoot: CreateRoot, actions: FilePreviewPaneActions, translate: (key: string) => string) {
  const element = document.createElement('aside');
  element.className = 'file-preview';
  element.id = 'filePreview';
  element.hidden = true;
  element.tabIndex = -1;
  element.setAttribute('aria-label', translate('filePreview.panel'));
  return { element, ...mountFilePreviewPane(createRoot, element, actions, translate) };
}

export function mountFilePreviewPane(createRoot: CreateRoot, element: HTMLElement, actions: FilePreviewPaneActions, translate: (key: string) => string) {
  let layout: FilePreviewPaneLayout | undefined;
  let size: FilePreviewPaneSize | undefined;
  let text: FilePreviewPaneText = {};
  const props = () => ({ actions, translate, layout, size, text });
  const view = mountContent(createRoot, element, FilePreviewPane, props(), true);
  const updateText = ({ title = text.title, subtitle = text.subtitle, note = text.note, status = text.status, statusTitle = text.statusTitle, reloadTitle = text.reloadTitle }: FilePreviewPaneText) => {
    text = { title, subtitle, note, status, statusTitle, reloadTitle };
    view.update(props());
  };
  return {
    updateLayout(next: FilePreviewPaneLayout, labels: FilePreviewPaneText) {
      layout = next;
      updateText(labels);
    },
    updateText,
    updateSize(next: FilePreviewPaneSize) {
      if (size?.expanded === next.expanded && size.narrow === next.narrow) return;
      size = next;
      view.update(props());
    },
    dispose: view.dispose,
  };
}

export function createFileTreePresentation(createRoot: CreateRoot) {
  let root: ReturnType<CreateRoot> | undefined;
  return (rows: { row: HTMLElement; props: FileTreeRowProps; key: string }[]) => {
    if (rows.length === 0) {
      root?.unmount();
      root = undefined;
      return;
    }
    const view = root ??= createRoot(document.createDocumentFragment());
    flushSync(() => view.render(rows.map(({ row, props, key }) => createPortal(<FileTreeRow {...props} />, row, key))));
  };
}
