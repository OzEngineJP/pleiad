import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Popover } from '../components/Popover';
import type { createUiStore } from '../data/ui-store.mjs';
import type { createNotificationInbox, InboxFilter, InboxItem } from '../data/notification-inbox.mjs';
import { badgeState, describeNotification } from '../../notification-inbox.mjs';
import { PHONE_PATH } from '../../voice/view.mjs';
import './notification-surface.css';

const filters: readonly InboxFilter[] = ['all', 'wait', 'mention'];
const panelId = 'notifPanel';
const rowId = (notice: InboxItem) => `notif-${notice.id}`;

export type NotificationInboxProps = {
  store: ReturnType<typeof createUiStore>;
  actions: ReturnType<typeof createNotificationInbox>;
  bell: HTMLButtonElement;
  narrow: MediaQueryList;
  anchor: () => HTMLElement | null;
  t: (key: string, params?: Record<string, unknown>) => string;
  relTime: (at: number) => string;
  titleOf: (id: string) => string;
};

export function NotificationInbox({ store, actions, bell, narrow, anchor, t, relTime, titleOf }: NotificationInboxProps) {
  const state = useStore(store, value => value.notificationInbox);
  const sheet = useSyncExternalStore(callback => {
    narrow.addEventListener('change', callback);
    return () => narrow.removeEventListener('change', callback);
  }, () => narrow.matches);
  const badge = badgeState(state, t);
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const [activeId, setActive] = useState<string | null>(null);
  const [position, setPosition] = useState({ x: 8, y: 8 });
  const active = state.items.findIndex(row => row.id === activeId);
  const index = Math.max(active, 0);
  useLayoutEffect(() => {
    bell.setAttribute('aria-label', badge.label);
    bell.setAttribute('aria-expanded', String(state.open));
    bell.setAttribute('aria-haspopup', 'dialog');
    bell.title = t('inbox.bell');
  }, [bell, badge.label, state.open, t]);
  useLayoutEffect(() => {
    const toggle = () => {
      if (actions.isOpen) actions.close();
      else { setActive(null); actions.show(); }
    };
    bell.addEventListener('click', toggle);
    return () => bell.removeEventListener('click', toggle);
  }, [actions, bell]);
  useLayoutEffect(() => {
    if (!state.open || sheet) return;
    function place() {
      const from = bell.getBoundingClientRect();
      setPosition({ x: (anchor()?.getBoundingClientRect().left ?? from.left) + 10, y: from.bottom + 8 });
    }
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, bell, sheet, state.open]);
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || !state.items.length) return;
    if (event.key === 'Enter') { event.preventDefault(); actions.visit(state.items[index]); return; }
    const size = state.items.length;
    const nextIndex: Record<string, number> = {
      ArrowUp: (index + size - 1) % size, ArrowDown: (index + 1) % size, Home: 0, End: size - 1,
    };
    const next = state.items[nextIndex[event.key]];
    if (!next) return;
    event.preventDefault();
    setActive(next.id);
    rows.current.get(next.id)?.scrollIntoView({ block: 'nearest' });
  }
  const contents = <>
    <div className="nhead">
      <div className="nseg" role="group" aria-label={t('inbox.filter.label')}>
        {filters.map(filter => <Button key={filter} aria-pressed={filter === state.filter}
          onClick={() => { setActive(null); actions.selectFilter(filter); }}>{t(`inbox.filter.${filter}`)}</Button>)}
      </div>
      <span className="grow" />
      <Button className="btn" onClick={actions.markAllRead} disabled={!state.unread}>{t('inbox.readAll')}</Button>
    </div>
    <div className="nlist" ref={list} tabIndex={0} role="listbox" aria-label={t('inbox.list')}
      aria-activedescendant={state.items[index] && rowId(state.items[index])} onKeyDown={navigate}>
      {!state.items.length && <div className="nempty">{t('inbox.empty')}</div>}
      {state.items.map((notice, position) => {
        const description = describeNotification(notice, t, titleOf);
        const time = relTime(notice.at);
        const label = [notice.unread ? t('inbox.unreadMark') : '', description.line, description.place, time, description.outcome].filter(Boolean).join(' · ');
        return <div key={notice.id} id={rowId(notice)} data-n={notice.id} role="option" aria-label={label}
          aria-selected={index === position} className={`nrow${notice.unread ? ' unread' : ''}${index === position ? ' on' : ''}`}
          ref={node => { if (node) rows.current.set(notice.id, node); else rows.current.delete(notice.id); }}
          onClick={() => actions.visit(notice)} onPointerMove={() => setActive(notice.id)}>
          <span className="nd">{notice.unread && <span className="udot" />}</span>
          <NotificationIcon kind={description.icon} />
          <span className="nb"><span className="nt">{description.line}</span>
            <span className="nm">{[description.place, time].filter(Boolean).join(' · ')}</span></span>
          {description.outcome && <span className="ns">{description.outcome}</span>}
        </div>;
      })}
    </div>
    {state.hasMore && <Button className="nmore" onClick={actions.loadMore}>{t('inbox.more')}</Button>}
  </>;
  const common = { id: panelId, label: t('inbox.panel'), opener: bell, initialFocus: list, onClose: actions.close };
  return <>
    {badge.show && createPortal(<span className="bell-badge" aria-hidden="true">
      {badge.wait && <span className="mark">◆</span>}{badge.text}
    </span>, bell)}
    {state.open && (sheet
      ? <Dialog {...common} className="npop sheet notification-sheet">{contents}</Dialog>
      : <Popover {...common} className="npop notification-popover" role="dialog" anchor={position}>{contents}</Popover>)}
  </>;
}

function NotificationIcon({ kind }: { kind: string }) {
  const path = kind === 'done' ? 'M5 12.5 9.5 17 19 7.5'
    : kind === 'failed' ? 'M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5'
    : kind === 'call' ? PHONE_PATH : null;
  return <span aria-hidden="true" className={`nk${kind === 'wait' ? ' ask' : kind === 'mention' ? ' at' : ''}`}>
    {path ? <svg className="i" viewBox="0 0 24 24"><path d={path} /></svg>
      : kind === 'wait' ? '◆' : kind === 'closed' ? '◇' : kind === 'mention' ? '@' : null}
  </span>;
}
