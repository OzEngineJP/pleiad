import { createPortal } from 'react-dom';
import { useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import { MORE_PATH } from '../../icons.mjs';
import type { createUiStore } from '../data/ui-store.mjs';
import { setShownOnChange } from '../shown-state.mjs';
import { Shown, ShownButton } from '../components/Shown';
import { DelayedWait } from '../components/DelayedWait';
import type { SurfaceRoot } from '../components/MessageOverlays';
import { TabCountOutline } from '../side-tools/BrowserIcon';

export interface HeaderActions {
  todo: () => void;
  toc: (button: HTMLButtonElement) => void;
  browser: (button: HTMLButtonElement) => void;
  more: (button: HTMLButtonElement) => void;
}

export interface HeaderTranslations {
  subscribe: (listener: () => void) => () => void;
  todoLabel: () => string;
  tocLabel: () => string;
  moreLabel: () => string;
  changedLabel: () => string;
  forkLabel: () => string;
}

export function RunArc() {
  return <svg viewBox="0 0 14 14"><path d="M7.00,2.00 A5,5 0 1 1 2.00,7.00" /></svg>;
}

type BrowserVisual = { count: number; mark: string; expanded: boolean };

function BrowserEntryContents({ count, mark, expanded }: BrowserVisual) {
  return <>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4ZM3 9.5h18M10.5 4v5.5" /></svg>
    <span className={`entry-tabn tabn-badge${count > 99 ? ' sym' : count >= 10 ? ' two' : ''}`} aria-hidden="true">
      <TabCountOutline />
      <span className="tabn-value">{count > 99 ? '∞' : count}</span>
    </span>
    {mark && <Shown as="span" key={mark} className={`entry-browser-mark ${mark === 'working' ? 'entry-run run' : `entry-${mark}`}`}
      aria-hidden="true" shown={!expanded} kind="fast">{mark === 'working' && <RunArc />}</Shown>}
  </>;
}

type BrowserView = { hidden: true } | ({ hidden: false; title: string; label: string; shortcut: string } & BrowserVisual);

// The work dialog moves the same button between its header and the holding area.
export function presentBrowserEntry(root: SurfaceRoot, button: HTMLButtonElement) {
  return (view: BrowserView) => {
    // Repeated updates do not restart a fade (only a change of state does).
    void setShownOnChange(button, !view.hidden, { kind: 'fast' });
    if (view.hidden) return;
    button.title = view.title;
    button.setAttribute('aria-label', view.label);
    button.setAttribute('aria-expanded', String(view.expanded));
    button.setAttribute('aria-keyshortcuts', view.shortcut);
    root.render(<BrowserEntryContents {...view} />);
  };
}

// The chat uses the default ids. The channel thread mounts a second copy with its own ids and no subtitle.
export type HeaderIds = { todo: string; toc: string; browser: string; more: string };
const CHAT_HEADER_IDS: HeaderIds = { todo: 'todoEntry', toc: 'tocEntry', browser: 'browserEntry', more: 'sessionMore' };

export function ConversationHeader({ store, header, subtitle, actions, translations, ids = CHAT_HEADER_IDS }: {
  store: ReturnType<typeof createUiStore>;
  header: HTMLElement;
  subtitle?: HTMLElement;
  actions: HeaderActions;
  translations: HeaderTranslations;
  ids?: HeaderIds;
}) {
  const origin = useStore(store, state => state.origin);
  const todo = useStore(store, state => state.todo);
  const toc = useStore(store, state => state.toc);
  const browser = useStore(store, state => state.browser);
  const more = useStore(store, state => state.more);
  const forkPending = useStore(store, state => state.forkPending);
  const defaultTodo = useSyncExternalStore(translations.subscribe, translations.todoLabel);
  const tocLabel = useSyncExternalStore(translations.subscribe, translations.tocLabel);
  const moreLabel = useSyncExternalStore(translations.subscribe, translations.moreLabel);
  const changedLabel = useSyncExternalStore(translations.subscribe, translations.changedLabel);
  const forkLabel = useSyncExternalStore(translations.subscribe, translations.forkLabel);
  const todoLabel = todo.label || defaultTodo;
  const moreIcon = <>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={MORE_PATH} strokeWidth="2.6" /></svg>
    {more.changed && <span className="entry-dot" aria-hidden="true" />}
  </>;
  return <>
    {subtitle && createPortal(<Shown as="span" className="remote-origin" id="remoteOriginLine" shown={Boolean(origin)} title={origin || undefined}>{origin}</Shown>, subtitle)}
    {createPortal(<>
      <ShownButton id={ids.todo} className={todo.expanded ? 'btn btn-icon on' : 'btn btn-icon'} shown={!todo.hidden} kind="fast"
        aria-expanded={todo.expanded} aria-label={todoLabel} title={todoLabel} onClick={actions.todo}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7l2.2 2.2L9.5 5M13 7.5h7.5M3.5 16.5l2.2 2.2 3.8-4.2M13 17h7.5" /></svg>
        <Shown as="span" className="entry-dot" shown={Boolean(todo.unread && !todo.mark)} kind="fast" />
        {todo.mark && <span className="entry-mark" aria-hidden="true">◆</span>}
      </ShownButton>
      <ShownButton id={ids.toc} className="btn btn-icon" shown={!toc.hidden} kind="fast" aria-controls="filePreview"
        aria-expanded={toc.expanded} aria-keyshortcuts="Control+F" data-shortcut="F" aria-label={tocLabel} title={tocLabel}
        onClick={event => actions.toc(event.currentTarget)}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.3-4.3" /></svg>
      </ShownButton>
      <ShownButton id={ids.browser} className="btn btn-icon" shown={!browser.hidden} kind="fast" aria-controls="filePreview"
        aria-expanded={browser.expanded} aria-keyshortcuts={browser.shortcut} aria-label={browser.label} title={browser.title}
        onClick={event => actions.browser(event.currentTarget)}>
        <BrowserEntryContents {...browser} />
      </ShownButton>
      <ShownButton id={ids.more} className="btn btn-icon more-btn" shown={!more.hidden} kind="fast" aria-haspopup="menu"
        title={moreLabel} aria-label={more.changed ? `${moreLabel} · ${changedLabel}` : moreLabel}
        disabled={forkPending !== null} onClick={event => actions.more(event.currentTarget)}>
        {forkPending === null ? moreIcon : <DelayedWait key={forkPending} as="span" startedAt={forkPending} label={forkLabel} fallback={moreIcon}>
          <span className="run" aria-hidden="true"><RunArc /></span> {forkLabel}
        </DelayedWait>}
      </ShownButton>
    </>, header)}
  </>;
}
