import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Switch } from '../components/Switch';
import type { createUiStore } from '../data/ui-store.mjs';
import type { createNotificationInbox, InboxFilter, InboxItem } from '../data/notification-inbox.mjs';
import { searchTerms } from '../data/notification-inbox.mjs';
import { describeNotification } from '../../notification-inbox.mjs';
import { fmt } from '../../i18n.mjs';
import { PHONE_PATH } from '../../voice/view.mjs';
import './notification-list.css';

// i18n-dynamic: inbox.filter.
const filters: readonly InboxFilter[] = ['all', 'wait', 'mention', 'done'];
const rowId = (notice: InboxItem) => `notif-${notice.id}`;
/** 骨組みの行（帯の幅の割合）。読み込み中は 7 行と 6 行の 2 つの日付のまとまり、続きを読む間は 3 行 */
const SKELETON: readonly (readonly [number, number])[] = [
  [68, 62], [80, 48], [58, 70], [74, 52], [64, 58], [86, 44], [60, 66], [72, 50], [66, 60], [78, 46], [62, 64], [70, 54], [76, 50],
];
const MORE_SKELETON = SKELETON.slice(0, 3);
const FIRST_GROUP = 7;

type Translate = (key: string, params?: Record<string, unknown>) => string;

export type NotificationListProps = {
  store: ReturnType<typeof createUiStore>;
  actions: ReturnType<typeof createNotificationInbox>;
  t: Translate;
  relTime: (at: number) => string;
  titleOf: (id: string) => string;
  /** ほかのホストの行の場所に出す、そのホストの名前（分からなければ null） */
  hostName?: (hostId: string) => string | null;
};

/** 語に一致した所を <mark> で囲む（大文字小文字を区別しない。どの語にも一致しなければそのまま） */
function highlight(text: string, terms: readonly string[]): ReactNode {
  if (!terms.length || !text) return text;
  const low = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const term of terms.map(word => word.toLowerCase())) {
    for (let at = low.indexOf(term); at >= 0; at = low.indexOf(term, at + term.length)) marked.fill(true, at, at + term.length);
  }
  const parts: ReactNode[] = [];
  for (let start = 0; start < text.length;) {
    let end = start;
    while (end < text.length && marked[end] === marked[start]) end++;
    const piece = text.slice(start, end);
    parts.push(marked[start] ? <mark key={start} className="searchhit">{piece}</mark> : piece);
    start = end;
  }
  return parts;
}

function dayKey(at: number) {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(at: number, t: Translate) {
  const now = Date.now();
  if (dayKey(at) === dayKey(now)) return t('inbox.day.today');
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday.getTime())) return t('inbox.day.yesterday');
  return fmt.dateTime(at, { month: 'long', day: 'numeric' });
}

function SkeletonRow({ widths: [title, place] }: { widths: readonly [number, number] }) {
  return <div className="row skel" aria-hidden="true">
    <div className="sk1"><i className="history-line" style={{ width: 14 }} /><i className="history-line" style={{ width: `${title}%` }} /></div>
    <div className="sk2"><i className="history-line s" style={{ width: `${place}%` }} /><i className="history-line s" style={{ width: 28 }} /></div>
  </div>;
}

function SkeletonGroup({ rows }: { rows: readonly (readonly [number, number])[] }) {
  return <>
    <div className="dhead" aria-hidden="true"><i className="history-line s" style={{ width: 28 }} /></div>
    <div className="rows">{rows.map((widths, index) => <SkeletonRow key={index} widths={widths} />)}</div>
  </>;
}

export function NotificationList({ store, actions, t, relTime, titleOf, hostName }: NotificationListProps) {
  const state = useStore(store, value => value.notificationInbox);
  const attentionUnread = useStore(store, value => value.frame.attentionUnread === true);
  const list = useRef<HTMLDivElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const rowEls = useRef(new Map<string, HTMLElement>());
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const terms = useMemo(() => searchTerms(state.query), [state.query]);
  const items = state.items;
  const cursorIndex = Math.max(items.findIndex(row => row.id === cursor), 0);

  // この画面が出ている間だけ一覧を読む（出ていない間は件数だけ追う）
  useEffect(() => {
    actions.setActive(true);
    return () => actions.setActive(false);
  }, [actions]);
  // 末尾が見えたら次の分を読む。読み終えて、まだ見えているときのために、件数が変わるたびに見張り直す
  useEffect(() => {
    const node = tail.current;
    if (!node || !state.hasMore || !state.loaded) return;
    const watcher = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) actions.loadMore();
    }, { root: list.current, rootMargin: '0px 0px 120px 0px' });
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [actions, state.hasMore, state.loaded, items.length]);

  const groups = useMemo(() => {
    const result: { key: string; label: string; rows: InboxItem[] }[] = [];
    for (const notice of items) {
      const key = dayKey(notice.at);
      const last = result.at(-1);
      if (last?.key === key) last.rows.push(notice);
      else result.push({ key, label: dayLabel(notice.at, t), rows: [notice] });
    }
    return result;
  }, [items, t]);

  // 枠（kbd）はキーで動かしているときだけ。マウスで押したときは、選んだ行の白い地（sel）だけを見せる
  function visit(notice: InboxItem, byKey = false) {
    setSelected(notice.id);
    setCursor(byKey ? notice.id : null);
    void actions.visit(notice);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || !items.length) return;
    if (event.key === 'Enter') { event.preventDefault(); visit(items[cursorIndex], true); return; }
    const size = items.length;
    const nextIndex: Record<string, number> = {
      ArrowUp: (cursorIndex + size - 1) % size, ArrowDown: (cursorIndex + 1) % size, Home: 0, End: size - 1,
    };
    const next = items[nextIndex[event.key]];
    if (!next) return;
    event.preventDefault();
    setCursor(next.id);
    rowEls.current.get(next.id)?.scrollIntoView({ block: 'nearest' });
  }

  const filtered = state.filter !== 'all' || state.unreadOnly;
  const empty = state.loaded && !items.length;
  const canMarkAll = state.loaded && (state.unread > 0 || attentionUnread);
  let body: ReactNode;
  if (!state.loaded && state.failed) {
    body = <div className="nempty">{t('inbox.loadFailed')}<br />
      <Button className="btn btn-quiet" onClick={() => { void actions.reload(); }}>{t('inbox.retry')}</Button></div>;
  } else if (!state.loaded) {
    body = <><SkeletonGroup rows={SKELETON.slice(0, FIRST_GROUP)} /><SkeletonGroup rows={SKELETON.slice(FIRST_GROUP)} /></>;
  } else if (empty && terms.length) {
    body = <div className="nempty">{t('inbox.emptySearch')}<br />
      <Button className="btn btn-quiet" onClick={() => actions.setQuery('')}>{t('inbox.clearSearch')}</Button></div>;
  } else if (empty && filtered) {
    body = <div className="nempty">{state.filter === 'all' ? t('inbox.emptyUnread') : t('inbox.emptyFiltered')}<br />
      <Button className="btn btn-quiet" onClick={actions.clearFilters}>{t('inbox.clearFilters')}</Button></div>;
  } else if (empty) {
    body = <div className="nempty">{t('inbox.empty')}</div>;
  } else {
    body = <>
      {groups.map(group => <Fragment key={group.key}>
        <div className="dhead">{group.label}</div>
        <div className="rows" role="group" aria-label={group.label}>
          {group.rows.map(notice => {
            const description = describeNotification(notice, t, titleOf, hostName);
            const time = relTime(notice.at);
            const meta = [description.outcome, time].filter(Boolean).join(' · ');
            const label = [notice.unread ? t('inbox.unreadMark') : '', description.line, description.place, time, description.outcome].filter(Boolean).join(' · ');
            const classes = ['row', notice.unread && 'unread', selected === notice.id && 'sel', items[cursorIndex]?.id === notice.id && cursor && 'kbd'];
            return <div key={notice.id} id={rowId(notice)} data-n={notice.id} role="option"
              ref={el => { if (el) rowEls.current.set(notice.id, el); else rowEls.current.delete(notice.id); }} aria-label={label} aria-selected={selected === notice.id}
              className={classes.filter(Boolean).join(' ')} onClick={() => visit(notice)}>
              {notice.unread && <span className="udot" aria-hidden="true" />}
              <div className="rt"><NotificationGlyph kind={description.icon} />
                <span className="tt">{highlight(description.line, terms)}</span></div>
              <div className="rm"><span className="pl">{highlight(description.place, terms)}</span><span className="tm">{meta}</span></div>
              {notice.unread && <Button className="rtg" tabIndex={-1} title={t('inbox.markOne')} aria-label={t('inbox.markOne')}
                onClick={event => { event.stopPropagation(); actions.markOne(notice.id); }}><ReadIcon /></Button>}
            </div>;
          })}
        </div>
      </Fragment>)}
      {state.hasMore && <div ref={tail} className="ntail" aria-hidden="true" />}
      {state.loadingMore && <div className="rows ntail-more"><SkeletonGroupRows rows={MORE_SKELETON} /></div>}
    </>;
  }

  return <>
    <div className="nsearch" role="search">
      <Input type="search" value={state.query} placeholder={t('inbox.search')} aria-label={t('inbox.search')} enterKeyHint="search"
        autoComplete="off" onChange={event => actions.setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape' && state.query) { event.preventDefault(); actions.setQuery(''); } }} />
      {state.query && <Button className="tail" title={t('inbox.clearSearch')} aria-label={t('inbox.clearSearch')} onClick={() => actions.setQuery('')}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" /></svg></Button>}
    </div>
    <div className="nseg" role="group" aria-label={t('inbox.filter.label')}>
      {filters.map(filter => <Button key={filter} aria-pressed={filter === state.filter}
        onClick={() => { setCursor(null); actions.selectFilter(filter); }}>{t(`inbox.filter.${filter}`)}</Button>)}
    </div>
    <div className="ntools">
      <label className="uo"><span>{t('inbox.unreadOnly')}</span>
        <Switch checked={state.unreadOnly} aria-label={t('inbox.unreadOnly')} onClick={() => { setCursor(null); actions.setUnreadOnly(!state.unreadOnly); }} /></label>
      <span className="grow" />
      <Button className="btn" onClick={() => { void actions.markAllRead(); }} disabled={!canMarkAll}>{t('inbox.readAll')}</Button>
    </div>
    <div className="nlist" ref={list} tabIndex={0} role="listbox" aria-label={t('inbox.list')} aria-busy={!state.loaded}
      aria-activedescendant={cursor && items[cursorIndex] ? rowId(items[cursorIndex]) : undefined} onKeyDown={navigate}>
      {body}
    </div>
  </>;
}

function SkeletonGroupRows({ rows }: { rows: readonly (readonly [number, number])[] }) {
  return <>{rows.map((widths, index) => <SkeletonRow key={index} widths={widths} />)}</>;
}

function ReadIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M8.6 12.2l2.4 2.4 4.6-4.8" /></svg>;
}

function NotificationGlyph({ kind }: { kind: string }) {
  const path = kind === 'done' ? 'M5 12.5 9.5 17 19 7.5'
    : kind === 'reply' ? 'M19 12H8.8l3.8-3.8L11.2 7 5.6 12.6l5.6 5.6 1.4-1.2-3.8-3.8H19z'
    : kind === 'failed' ? 'M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5'
    : kind === 'warn' ? 'M12 4 21 19.5H3zM12 9.5v4.5M12 17v.2'
    : kind === 'report' ? 'M12 6.5V13.5M12 17v.5'
    : kind === 'call' ? PHONE_PATH : null;
  return <span aria-hidden="true" className={`rk${kind === 'wait' ? ' ask' : kind === 'mention' ? ' at' : ''}`}>
    {path ? <svg className="i" viewBox="0 0 24 24"><path d={path} /></svg>
      : kind === 'wait' ? '◆' : kind === 'closed' ? '◇' : kind === 'mention' ? '@' : null}
  </span>;
}
