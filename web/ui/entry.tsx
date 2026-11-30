import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays } from './components/MessageOverlays';
import type { ComponentType } from 'react';
import { FilePreviewContent } from './side-tools/FilePreviewContent';
import { FilePreviewPane, type FilePreviewPaneActions } from './side-tools/FilePreviewPane';
import { PdfPreview, type PdfPreviewProps } from './side-tools/PdfPreview';
import { GitDiffContent } from './side-tools/GitDiffContent';
import { GitDiffView, type GitDiffViewProps } from './side-tools/GitDiffView';
import { GitCommitGraph, type GitCommitGraphProps } from './side-tools/GitCommitGraph';
import { GitChangeBox, type GitChangeBoxProps } from './side-tools/GitChangeBox';
import { GitBranch, GitTabs, type GitBranchProps, type GitTabsProps } from './side-tools/GitPanelHeader';
import { ImageLightbox, type ImageLightboxProps } from './side-tools/ImageLightbox';
import { WorktreeList, type WorktreeListProps } from './side-tools/WorktreeList';
import { ChromeSurface, type ChromeSurfaceProps } from './side-tools/ChromeSurface';
import { DownloadRows, type DownloadRowsProps } from './side-tools/DownloadRows';
import { BrowserOverview, type BrowserOverviewProps } from './side-tools/BrowserOverview';
import { ContextChanges, type ContextChangesProps } from './side-tools/ContextChanges';
import { ContextAmount, type ContextAmountProps } from './side-tools/ContextAmount';
import { ContextPlace, type ContextPlaceProps } from './side-tools/ContextPlace';
import { BrowserTab, type BrowserTabProps } from './side-tools/BrowserTab';
import { BrowserControlBadge, type BrowserControlBadgeProps } from './side-tools/BrowserControlBadge';
import { FileTreeRow, type FileTreeRowProps } from './side-tools/FileTreeRow';

export { createConversationTitleSaves } from './data/conversation-title.mjs';
export { createSideToolOperations } from './data/side-tools.mjs';
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
}

export async function mountReadOnlyPage(container: HTMLElement) {
  const { mount } = await import('./read-only-pages/entry');
  return mount(container, createRoot, gitPanelViews);
}

export function mountConversation(title: HTMLElement, wait: HTMLElement, header: HTMLElement, subtitle: HTMLElement,
  store: ReturnType<typeof createUiStore>, translations: Translations & TitleTranslations & HeaderTranslations,
  actions: TitleActions & HeaderActions) {
  const root = createRoot(title);
  flushSync(() => root.render(<>
    <ConversationTitle store={store} translations={translations} actions={actions} />
    {createPortal(<HistoryWait store={store} translations={translations} />, wait)}
    <ConversationHeader store={store} header={header} subtitle={subtitle} actions={actions} translations={translations} />
  </>));
  return () => root.unmount();
}

export function createThreadPresentation(thread: HTMLElement) {
  const bodies = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  return {
    ...bodies,
    tips(target: HTMLElement, tips: BranchTip[], selected: string, pick: (id: string) => void,
      navigate: (event: KeyboardEvent, id: string) => void) {
      bodies.project(target, <BranchTips tips={tips} selected={selected} pick={pick} navigate={navigate} />);
    },
  };
}

function mountContent<Props extends object>(container: HTMLElement, View: ComponentType<Props>, props: Props, synchronous = false) {
  const root = createRoot(container);
  const update = (next: Props) => {
    const render = () => root.render(<View {...next} />);
    if (synchronous) flushSync(render);
    else render();
  };
  update(props);
  return { update, dispose: () => root.unmount() };
}

export const mountFilePreviewContent = (container: HTMLElement, props: Parameters<typeof FilePreviewContent>[0]) =>
  mountContent(container, FilePreviewContent, props);

export function mountFilePreviewPane(container: HTMLElement, actions: FilePreviewPaneActions, translate: (key: string) => string) {
  const root = createRoot(container);
  flushSync(() => root.render(<FilePreviewPane actions={actions} translate={translate} />));
}

export const mountPdfPreview = (container: HTMLElement, props: PdfPreviewProps) =>
  mountContent(container, PdfPreview, props, true);

export const mountGitDiffContent = (container: HTMLElement, props: Parameters<typeof GitDiffContent>[0]) =>
  mountContent(container, GitDiffContent, props);

export const mountGitDiffView = (container: HTMLElement, props: GitDiffViewProps) =>
  mountContent(container, GitDiffView, props, true);
export const mountGitCommitGraph = (container: HTMLElement, props: GitCommitGraphProps) =>
  mountContent(container, GitCommitGraph, props, true);
export const mountGitChangeBox = (container: HTMLElement, props: GitChangeBoxProps) =>
  mountContent(container, GitChangeBox, props, true);
export const mountGitBranch = (container: HTMLElement, props: GitBranchProps) =>
  mountContent(container, GitBranch, props, true);
export const mountGitTabs = (container: HTMLElement, props: GitTabsProps) =>
  mountContent(container, GitTabs, props, true);

export const mountWorktreeList = (container: HTMLElement, props: WorktreeListProps) =>
  mountContent(container, WorktreeList, props);

export const gitPanelViews = {
  mountGitBranch, mountGitTabs, mountGitCommitGraph, mountGitChangeBox, mountGitDiffView, mountWorktreeList,
};

export const mountContextPlace = (container: HTMLElement, props: ContextPlaceProps) =>
  mountContent(container, ContextPlace, props, true);

export const mountChromeSurface = (container: HTMLElement, props: ChromeSurfaceProps) =>
  mountContent(container, ChromeSurface, props, true);

export const mountDownloadRows = (container: HTMLElement, props: DownloadRowsProps) =>
  mountContent(container, DownloadRows, props, true);

export const mountBrowserOverview = (container: HTMLElement, props: BrowserOverviewProps) =>
  mountContent(container, BrowserOverview, props, true);

export const mountBrowserControlBadge = (container: HTMLElement, props: BrowserControlBadgeProps) =>
  mountContent(container, BrowserControlBadge, props, true);

export const mountContextChanges = (container: HTMLElement, props: ContextChangesProps) =>
  mountContent(container, ContextChanges, props);

export const mountContextAmount = (container: HTMLElement, props: ContextAmountProps) =>
  mountContent(container, ContextAmount, props);

export function createBrowserTabPresentation() {
  let root: ReturnType<typeof createRoot> | undefined;
  return {
    render(entries: { el: HTMLElement; props: BrowserTabProps; key: number }[]) {
      if (!root && entries.length === 0) return;
      const view = root ??= createRoot(document.createDocumentFragment());
      flushSync(() => view.render(entries.map(({ el, props, key }) => createPortal(<BrowserTab {...props} />, el, key))));
    },
    dispose() { root?.unmount(); root = undefined; },
  };
}

export function createFileTreePresentation() {
  let root: ReturnType<typeof createRoot> | undefined;
  return (rows: { row: HTMLElement; props: FileTreeRowProps; key: string }[]) => {
    if (!root && rows.length === 0) return;
    const view = root ??= createRoot(document.createDocumentFragment());
    flushSync(() => view.render(rows.map(({ row, props, key }) => createPortal(<FileTreeRow {...props} />, row, key))));
  };
}

export function createImageLightbox() {
  let root: ReturnType<typeof createRoot> | undefined;
  let generation = 0;
  return (props: Omit<ImageLightboxProps, 'onClose'>) => {
    const surface = root ??= createRoot(document.createDocumentFragment());
    surface.render(<ImageLightbox key={++generation} {...props} onClose={() => flushSync(() => surface.render(null))} />);
  };
}
