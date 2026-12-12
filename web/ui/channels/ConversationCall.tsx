import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Notice, RoomRef, View } from '../../call/contract';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { CallCard } from '../call/compact';
import { clock, elapsed, HostUpdateNotice, Icon, useNarrow, useNow, type Dispatch } from '../call/parts';
import './conversation-call.css';

type Live = { joined: boolean; count: number; startedAt: number; room: RoomRef };
export type Entry = { update?: boolean; live?: Live; run?: () => void };
export type HistoryLine = Entry & {
  start?: Extract<Notice, { kind: 'callStarted' }>;
  end?: Extract<Notice, { kind: 'callEnded' }>;
  missed?: { from: { name: string }; unread: boolean; at: number; read?: () => void };
  reply?: () => void;
  replies?: number;
};
const label = (live?: Live) => live?.joined ? t('channels:call.v2.control.restore')
  : live ? t('channels:call.join') : t('channels:call.start');

export function CallEntry({ entry }: { entry?: Entry | null }) {
  if (!entry) return null;
  if (entry.update) return <HostUpdateNotice />;
  const title = label(entry.live);
  return <Button className={entry.live ? 'btn btn-primary' : 'btn btn-icon'} title={title} aria-label={title} onClick={entry.run}>
    <Icon name="phone" />{entry.live && <>{entry.live.count} {entry.live.joined ? null : t('channels:call.history.join')}</>}
  </Button>;
}

function LiveTime({ live }: { live: Live }) {
  const now = useNow();
  return <span>{t('channels:call.meta', { count: live.count, time: elapsed(now - live.startedAt) })}</span>;
}

export function CallLine({ line }: { line: HistoryLine }) {
  const { start, end, missed, live, run, reply, replies } = line;
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!missed?.unread || !row.current || !missed.read) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && !document.hidden) {
        observer.disconnect();
        missed.read?.();
      }
    });
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [missed]);
  const title = missed ? t('channels:call.history.missed', { name: missed.from.name })
    : end ? t('channels:call.history.ended', { time: elapsed(end.endedAt - end.startedAt) })
    : live ? t('channels:call.v2.people.inCall') : t('channels:call.v2.incoming.startedPlain');
  const action = missed ? t('channels:call.history.back') : end ? t('channels:call.history.record') : live?.joined ? label(live) : t('channels:call.history.join');
  return <>
    <div ref={row} className="conversation-call" data-card={reply ? '' : undefined} data-live={live ? '' : undefined}
      data-missed={missed ? '' : undefined} data-unread={missed?.unread || undefined}>
      <Icon name="phone" />
      <div className="conversation-call-text"><b>{title}</b>
        {live ? <LiveTime live={live} /> : end ? <span>{clock(end.startedAt)} – {clock(end.endedAt)} · {t('channels:call.v2.people.count', { count: end.count })}</span>
          : <span>{clock(missed?.at ?? start?.startedAt ?? 0)}</span>}
      </div>
      {run && <Button className={live ? 'btn btn-primary' : 'btn'} onClick={run}>{action}</Button>}
      {reply && <Button className="btn conversation-replies" onClick={reply}>{t('channels:thread.replies', { count: replies ?? 0 })}</Button>}
    </div>
  </>;
}

export function RoomMarks({ calls, missed }: { calls: (Live & { run: () => void })[]; missed: boolean }) {
  return <>
    {missed && <span className="call-missed" role="img" aria-label={t('channels:call.history.unread')}>●</span>}
    {calls.map((live, i) => {
      const title = [label(live), live.room.kind === 'thread' ? t('channels:call.history.thread') : '', clock(live.startedAt),
        t('channels:call.v2.people.count', { count: live.count }), i + 1].filter(Boolean).join(' · ');
      return <Button key={live.room.kind === 'thread' ? live.room.threadId : live.room.kind} className={live.joined ? 'chc-mark on' : 'chc-mark'}
        aria-label={title} title={title} onClick={event => { event.stopPropagation(); live.run(); }}>
        <Icon name="phone" />{live.count}
      </Button>;
    })}
  </>;
}

export function ContinuedCall({ view, dispatch, strip }: { view: View; dispatch: Dispatch; strip: Element }) {
  const narrow = useNarrow();
  const card = <CallCard view={view} dispatch={dispatch} />;
  return narrow ? createPortal(<div className="conversation-strip">{card}</div>, strip) : card;
}
