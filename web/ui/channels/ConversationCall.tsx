import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Notice, RoomRef, View } from '../../call/contract';
import { t } from '../../i18n.mjs';
import { callMinutes } from '../../call/conversations.mjs';
import { fileIcon } from '../../icons.mjs';
import { Glyph } from '../components/Glyph';
import { ThreadFoot } from './ThreadFoot';
import { Button } from '../components/Button';
import { CallCard } from '../call/compact';
import { clock, elapsed, HostUpdateNotice, Icon, PersonAv, useNarrow, useNow, type Dispatch } from '../call/parts';
import './conversation-call.css';

type Start = Extract<Notice, { kind: 'callStarted' }>;
type Live = { people?: NonNullable<Start['by']>[]; joined: boolean; count: number; startedAt: number; room: RoomRef };
export type Entry = { update?: boolean; live?: Live; run?: () => void };
export type HistoryLine = Entry & {
  start?: Start;
  end?: Extract<Notice, { kind: 'callEnded' }>;
  missed?: { from: { name: string }; unread: boolean; at: number; read?: () => void };
  reply?: () => void;
  lastAt?: number;
  replies?: number;
};
const label = (live?: Live) => live?.joined ? t('channels:call.v2.control.restore')
  : live ? t('channels:call.join') : t('channels:call.start');

function Faces({ live }: { live: Live }) {
  return live.people?.length ? <span className="cv-stack" aria-hidden="true">
    {live.people.slice(0, 3).map((person, index) => <PersonAv key={index} {...person} />)}
  </span> : null;
}

function MissedIcon() {
  return <svg className="i call-missed" viewBox="0 0 24 24" aria-hidden="true">
    <path d="m4 4 6 6 7-7m-5 0h5v5M2 17q10-8 20 0l-3 3-4-2v-3m-6 0v3l-4 2-3-3" />
  </svg>;
}

export function CallEntry({ entry }: { entry?: Entry | null }) {
  if (!entry) return null;
  if (entry.update) return <HostUpdateNotice />;
  const title = label(entry.live);
  return <Button className={entry.live ? 'btn conversation-entry' : 'btn btn-icon'} title={title} aria-label={title} onClick={entry.run}>
    {entry.live ? <><Faces live={entry.live} />{entry.live.joined ? title : t('channels:call.history.join')}</> : <Icon name="phone" />}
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
  const minutes = end && callMinutes(end.startedAt, end.endedAt);
  const time = minutes ? t('channels:call.history.minutes', { count: minutes }) : t('channels:call.history.short');
  const started = start?.by?.name ? t('channels:call.history.started', { name: start.by.name }) : t('channels:call.v2.incoming.startedPlain');
  const card = start?.room?.kind === 'channel';
  const record = end && run && <Button className={card ? 'btn' : 'conversation-link'} onClick={run}>
    <Glyph markup={fileIcon} />{t('channels:call.history.record')}
  </Button>;
  if (!card) return <div className="conversation-line" ref={row}>
    {missed ? <><MissedIcon />{missed.from.name ? t('channels:call.history.missed', { name: missed.from.name }) : t('channels:call.history.unread')} · {clock(missed.at)}
      {run && <Button className="btn" onClick={run}><Icon name="phone" />{t('channels:call.history.back')}</Button>}</>
      : <><Icon name="phone" />{end ? t('channels:call.history.ended', { time }) : started}
        {end ? record && <> · {record}</> : start && <> · {clock(start.startedAt)}</>}</>}
  </div>;
  return <div className="post conversation-post">
    {start?.by ? <PersonAv {...start.by} /> : <span />}
    <div className="post-main">
      {start?.by && <div className="post-head"><span className="post-name">{start.by.name}</span>
        <span className="post-kind">{clock(start.startedAt)}</span></div>}
      <div className="conversation-call" data-live={live ? '' : undefined}>
        <Icon name="phone" />
        <div className="conversation-call-text">
          <b>{end ? t('channels:call.history.card', { time }) : live ? t('channels:call.v2.people.inCall') : started}</b>
          {live ? <span><Faces live={live} /><LiveTime live={live} /></span>
            : end && <span>{clock(end.startedAt)} – {clock(end.endedAt)} · {t('channels:call.v2.people.count', { count: end.count })}</span>}
        </div>
        {record}
        {live && run && <Button className="btn btn-primary" onClick={run}><Icon name="phone" />
          {live.joined ? label(live) : t('channels:call.history.join')}</Button>}
      </div>
      {reply && <ThreadFoot count={replies ?? 0} unread={null} chip={null} onOpen={reply} onChip={() => {}} showEmpty={Boolean(live) && !end}
        status={line.lastAt ? { kind: 'last', when: clock(line.lastAt), marks: [] } : null} />}
    </div>
  </div>;
}

export function RoomMarks({ calls, missed }: { calls: (Live & { run: () => void })[]; missed: boolean }) {
  return <>
    {missed && <span className="call-missed" role="img" aria-label={t('channels:call.history.unread')}><MissedIcon /></span>}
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
