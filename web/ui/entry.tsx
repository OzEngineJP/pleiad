import { createPortal, flushSync } from 'react-dom';
import { ConversationTitle, type TitleActions, type TitleTranslations } from './history/ConversationTitle';
import { createRoot } from 'react-dom/client';
import type { createUiStore } from './data/ui-store.mjs';
import { HistoryWait, type Translations } from './history/HistoryWait';
import { createHistoryBodies } from './history/HistoryBodies';
import { BranchTips, type BranchTip } from './history/BranchTips';
import { ConversationHeader, type HeaderActions, type HeaderTranslations } from './history/ConversationHeader';
import { createMessageOverlays as configureMessageOverlays, createMenuPresentation as configureMenuPresentation } from './components/MessageOverlays';
import type { MenuLabels } from './components/Menu';
import { NotificationInbox, type NotificationInboxProps } from './conversation-support/NotificationInbox';
import { ChangeLog, type ChangeLogProps } from './conversation-support/ChangeLog';
import { NoAgent, type NoAgentView } from './conversation-support/NoAgent';
import { WorkList, type WorkListProps } from './conversation-support/WorkList';
import { ResumeStrip, type ResumeStripProps } from './conversation-support/ResumeStrip';
import { TocRows, type TocRow } from './conversation-support/TocRows';
import { ConnectionNotice, type ConnectionNoticeProps } from './conversation-support/ConnectionNotice';
import { WorkDialog, type WorkDialogLabels } from './conversation-support/WorkDialog';
import { openMountedDialog } from './components/Dialog';
import { WorkDetailHead, type WorkDetailHeadProps } from './conversation-support/WorkDetailHead';
import { DelegateOutcome, type DelegateOutcomeProps } from './conversation-support/DelegateOutcome';
import { WorkCommandDetail } from './conversation-support/WorkCommandDetail';
import { UpdateNotices, type UpdateNoticesProps } from './conversation-support/UpdateNotices';
import { mountVoiceControls as presentVoiceControls } from './conversation-support/VoiceControls';
import { createSearchResultsPresentation as presentSearchResults } from './conversation-support/SearchResults';
import { mountTodoRow as presentTodoRow } from './conversation-support/TodoRow';
import { mountTodoControls as presentTodoControls } from './conversation-support/TodoControls';
import { createTodoMenu as presentTodoMenu } from './conversation-support/TodoMenu';
import { TaskChrome, type TaskChromeProps } from './conversation-support/TaskChrome';
import * as todoPresentation from './conversation-support/TodoPresentation';
import * as searchSurfaces from './conversation-support/SearchSurfaces';
import * as routingRetry from './conversation-support/RoutingRetry';

export function mountVoiceControls(...args: Parameters<typeof presentVoiceControls> extends [unknown, ...infer Args] ? Args : never) {
  return presentVoiceControls(createRoot(document.createDocumentFragment()), ...args);
}

export function createSearchResultsPresentation(host: HTMLElement, store: ReturnType<typeof createUiStore>) {
  return presentSearchResults(createRoot(host), store, () => [...host.querySelectorAll<HTMLElement>('.res')]);
}

export function mountTodoRow(host: HTMLElement, labels: Parameters<typeof presentTodoRow>[1]) {
  return presentTodoRow(createRoot(host), labels);
}

export function mountTodoControls(host: HTMLElement, hosts: Parameters<typeof presentTodoControls>[1], t: Parameters<typeof presentTodoControls>[2]) {
  presentTodoControls(createRoot(host), hosts, t);
}

export function createTodoMenu(host: HTMLElement, onClose: () => void) {
  return presentTodoMenu(createRoot(document.createDocumentFragment()), host, onClose);
}

export function mountWorkDialog(host: HTMLDialogElement, labels: WorkDialogLabels) {
  const root = createRoot(host);
  flushSync(() => root.render(<WorkDialog labels={labels} close={() => host.close()} />));
  return () => openMountedDialog(host);
}

export function mountConnectionNotice(props: ConnectionNoticeProps) {
  const root = createRoot(document.createDocumentFragment());
  root.render(<ConnectionNotice {...props} />);
}

export function createUpdateNoticesPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: UpdateNoticesProps) => root.render(<UpdateNotices {...props} />);
}

export function createTocRowsPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (rows: TocRow[], empty: string) => flushSync(() => root.render(<TocRows rows={rows} empty={empty} />));
}

export function mountResumeStrip(host: HTMLElement, props: ResumeStripProps) {
  const root = createRoot(host);
  root.render(<ResumeStrip {...props} />);
}

export function createWorkListPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: WorkListProps) => flushSync(() => root.render(<WorkList {...props} />));
}

export function createTaskChromePresentation(host: HTMLElement) {
  const root = createRoot(host);
  return { draw: (props: TaskChromeProps) => flushSync(() => root.render(<TaskChrome {...props} />)), destroy: () => root.unmount() };
}

export function createWorkDetailHeadPresentation(host: HTMLElement) {
  const root = createRoot(host);
  return (props: WorkDetailHeadProps | null) => flushSync(() => root.render(props ? <WorkDetailHead {...props} /> : null));
}

export function createWorkCommandDetailPresentation(host: HTMLElement, terminal: HTMLElement) {
  const root = createRoot(host);
  return (status: string, location: string) =>
    flushSync(() => root.render(<WorkCommandDetail status={status} location={location} terminal={terminal} />));
}

export function createDelegateOutcomePresentation(host: HTMLElement) {
  const root = createRoot(host);
  return {
    render: (props: DelegateOutcomeProps) => flushSync(() => root.render(<DelegateOutcome {...props} />)),
    destroy: () => flushSync(() => root.unmount()),
  };
}

export function createNoAgentPresentation(host: HTMLElement, fixed: Pick<NoAgentView, 'renderAgentRows'>) {
  const root = createRoot(host);
  host.classList.add('setup');
  return (view: Omit<NoAgentView, 'renderAgentRows'>) => {
    host.hidden = !view.visible;
    host.classList.toggle('leave', view.leaving);
    root.render(<NoAgent {...view} {...fixed} />);
  };
}

let changeLogRoot: ReturnType<typeof createRoot> | null = null;
export function openChangeLog(props: Omit<ChangeLogProps, 'onClose'>) {
  changeLogRoot?.unmount();
  const root = createRoot(document.createDocumentFragment());
  changeLogRoot = root;
  flushSync(() => root.render(<ChangeLog {...props} onClose={() => {
    root.unmount();
    if (changeLogRoot === root) changeLogRoot = null;
  }} />));
}

export { createConversationTitleSaves } from './data/conversation-title.mjs';
export { createNotificationInbox } from './data/notification-inbox.mjs';
export { createConversationSupportOperations } from './data/conversation-support.mjs';
export function createMessageOverlays() {
  return configureMessageOverlays(() => createRoot(document.createDocumentFragment()));
}

export function createMenuPresentation(labels?: MenuLabels) {
  return configureMenuPresentation(() => createRoot(document.createDocumentFragment()),
    () => [...document.querySelectorAll<HTMLElement>('dialog[open]')].at(-1), labels);
}

export function mountNotificationInbox(props: NotificationInboxProps) {
  const root = createRoot(document.createDocumentFragment());
  flushSync(() => root.render(<NotificationInbox {...props} />));
  return () => root.unmount();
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

function mountAt<Args extends unknown[], Result>(present: (root: ReturnType<typeof createRoot>, ...args: Args) => Result) {
  return (host: Parameters<typeof createRoot>[0], ...args: Args) => present(createRoot(host), ...args);
}

function mountDetached<Args extends unknown[], Result>(present: (root: ReturnType<typeof createRoot>, ...args: Args) => Result) {
  return (...args: Args) => mountAt(present)(document.createDocumentFragment(), ...args);
}

export const mountTodoCanvas = mountAt(todoPresentation.mountTodoCanvas);
export const mountTodoTabs = mountAt(todoPresentation.mountTodoTabs);
export const mountTodoRename = mountAt(todoPresentation.mountTodoRename);
export const mountTodoMap = mountAt(todoPresentation.mountTodoMap);
export const mountTodoEdges = mountAt(todoPresentation.mountTodoEdges);
export const mountTodoStack = mountAt(todoPresentation.mountTodoStack);
export const mountRecentSearch = mountDetached(searchSurfaces.mountRecentSearch);
export const openTocSheet = mountDetached(searchSurfaces.openTocSheet);
export const mountRetryEntry = mountAt(routingRetry.mountRetryEntry);
export const openRoutingRetry = mountDetached(routingRetry.openRoutingRetry);
export const mountRoutingFailure = mountAt(routingRetry.mountRoutingFailure);
export const showRoutingCandidates = mountAt(routingRetry.showRoutingCandidates);
export const showRetriedTasks = (...args: [HTMLElement, Parameters<typeof routingRetry.showRetriedTasks>[2], Parameters<typeof routingRetry.showRetriedTasks>[3]]) =>
  routingRetry.showRetriedTasks(createRoot, ...args);
