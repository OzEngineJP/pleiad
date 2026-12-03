import { createPortal, flushSync } from 'react-dom';
import { mountContent, type CreateRoot } from './mountContent';
import { FilePreviewPane, type FilePreviewPaneActions } from './FilePreviewPane';
import { FileTreeRow, type FileTreeRowProps } from './FileTreeRow';
import { PreviewConfirmationNotice, type PreviewConfirmationNoticeProps } from './PreviewConfirmationNotice';

export function mountPreviewConfirmationNotice(createRoot: CreateRoot, element: HTMLElement, props: PreviewConfirmationNoticeProps) {
  return mountContent(createRoot, element, PreviewConfirmationNotice, props);
}

export function createFilePreviewPane(createRoot: CreateRoot, actions: FilePreviewPaneActions, translate: (key: string) => string) {
  const element = document.createElement('aside');
  element.className = 'file-preview';
  element.id = 'filePreview';
  element.hidden = true;
  element.tabIndex = -1;
  element.setAttribute('aria-label', translate('filePreview.panel'));
  const root = createRoot(element);
  flushSync(() => root.render(<FilePreviewPane actions={actions} translate={translate} />));
  return { element, dispose: () => root.unmount() };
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
