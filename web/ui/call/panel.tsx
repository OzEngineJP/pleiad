// 通話の窓の脇のパネル（書き起こし・チャット・参加者）と、bot を足す小窓。
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { View } from '../../call/contract';
import { Button } from '../components/Button';
import { DialogPanel } from '../components/Dialog';
import { Input } from '../components/Input';
import { TabPanel, Tabs } from '../components/Tabs';
import { useOverlay } from '../components/useOverlay';
import { t } from '../../i18n.mjs';
import {
  BotAv, botReason, callTitle, clock, Icon, Level, PersonAv, RowAv, rowName, rowClock, send, shownRows, TaskIcon, taskStatus, TileAv,
  type Dispatch, type Panel, type Row as TranscriptRow,
} from './parts';

const NEAR_BOTTOM = 24;

/** 書き起こしの流れに置く作業の札。開く先ができる前に失敗したときは、状態だけを出す */
function TaskCard({ row, dispatch }: { row: TranscriptRow; dispatch: Dispatch }) {
  const task = row.task;
  if (!task) return null;
  const target = task.target;
  return <div className="cv-task" data-status={task.status}>
    <span className="cv-task-ic"><TaskIcon status={task.status} /></span>
    <span className="cv-task-b">{task.title && <b>{task.title}</b>}<span>{taskStatus(task.status)}</span></span>
    {target && <Button className="cv-pill cv-sm" onClick={() => send(dispatch, 'openTask', target)}>
      {t('channels:call.v2.task.openThread')}</Button>}
  </div>;
}

/** 書き起こし。下にいる間は新しい行に付いていき、読み返している間は「最新へ」を出す */
function Transcript({ view, dispatch }: { view: View; dispatch: Dispatch }) {
  const rows = shownRows(view.rows);
  const scroller = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const last = rows.at(-1);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && follow) node.scrollTop = node.scrollHeight;
  }, [follow, rows.length, last?.id, last?.text]);
  const { status } = view.transcription;
  const note = {
    starting: null,
    active: null,
    partial: t('channels:call.v2.transcript.partialNote'),
    off: t('channels:call.v2.transcript.offNote'),
    error: t('channels:call.v2.transcript.errorNote'),
  }[status];
  return <div className="cv-pn-b">
    <div className="cv-scroll" ref={scroller} onScroll={event => {
      const node = event.currentTarget;
      setFollow(node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM);
    }}>
      {note && <p className="cv-note" role="status">{note}</p>}
      {/* 準備の間は字を出さず、空の案内の 1 行が出る場所に、同じ大きさの光る帯だけを置く。言葉は読み上げにだけ */}
      {status === 'starting' && !rows.length && <p className="cv-note" role="status"
        aria-label={t('channels:call.v2.transcript.startingNote')}><span className="cv-band" aria-hidden="true" /></p>}
      {!rows.length && (status === 'active' || status === 'partial') && <p className="cv-note">{t('channels:call.v2.transcript.empty')}</p>}
      <div className="cv-txl" role="log" aria-label={t('channels:call.v2.tab.transcript')}>
        {rows.map(row => row.task ? <TaskCard key={row.id} row={row} dispatch={dispatch} />
          : <div key={row.id} className="cv-txr" data-partial={row.phase === 'partial' ? '' : undefined}>
            <RowAv view={view} row={row} />
            <div>
              <div className="cv-txh"><b>{rowName(view, row)}</b><span className="cv-tm">{rowClock(view, row)}</span></div>
              {row.text ? <div className="cv-txt">{row.text}</div>
                : <span className="cv-band" role="img" aria-label={t('channels:call.v2.transcript.speaking')} />}
              {row.interrupted && <div className="cv-tm">{t('channels:call.v2.bot.interrupted')}</div>}
            </div>
          </div>)}
      </div>
    </div>
    {!follow && <Button className="cv-latest" onClick={() => setFollow(true)}>
      <Icon name="down" />{t('channels:call.v2.transcript.latest')}</Button>}
  </div>;
}

/** 通話のスレッドのチャット（手書きの書き込みだけ。書き起こしは混ぜない） */
function Chat({ view, dispatch }: { view: View; dispatch: Dispatch }) {
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const count = view.chatRows.length;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [count]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError('');
    try {
      const result = await send(dispatch, 'chatSend', text);
      if (result && typeof result === 'object' && 'ok' in result && result.ok) {
        setDraft(current => current === draft ? '' : current);
        return;
      }
    } catch { /* 接続が切れた場合も下書きを残す */ }
    finally { setSending(false); }
    setError(text.length > 20_000 ? t('channels:call.v2.chat.tooLong') : t('channels:call.v2.chat.failed'));
  };
  return <>
    <div className="cv-pn-sub">
      <Icon name="hash" />
      <span><b>{callTitle(view.label)}</b> · {t('channels:call.v2.chat.thread')}</span>
      <Button className="cv-ib" aria-label={t('channels:call.v2.chat.openMain')} title={t('channels:call.v2.chat.openMain')}
        onClick={() => send(dispatch, 'openChat', null)}><Icon name="openWin" /></Button>
    </div>
    <div className="cv-pn-b">
      <div className="cv-scroll" ref={scroller}>
        {!count && <p className="cv-note">{t('channels:call.v2.chat.empty')}</p>}
        <div className="cv-cmsgs" role="log" aria-label={t('channels:call.v2.tab.chat')}>
          {view.chatRows.map(row => <div key={row.id} className="cv-msg">
            <PersonAv uid={row.author.uid} name={row.author.name} avatarVersion={row.author.avatarVersion} />
            <div className="cv-mh"><b>{row.author.name}</b><span className="cv-tm">{clock(row.at)}</span></div>
            <div className="cv-mt">{row.text}</div>
          </div>)}
        </div>
      </div>
    </div>
    {error && <div role="alert">{error}</div>}
    <form className="cv-cmp" onSubmit={event => { event.preventDefault(); submit(); }}>
      <Input className="cv-cmp-in" value={draft} onChange={event => setDraft(event.target.value)}
        placeholder={t('channels:call.v2.chat.placeholder')} aria-label={t('channels:call.v2.chat.placeholder')}
        enterKeyHint="send" />
      <Button type="submit" className="cv-send" aria-label={t('channels:call.v2.chat.send')} disabled={sending || !draft.trim()}>
        <Icon name="send" /></Button>
    </form>
  </>;
}

function Section({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  return <section aria-label={label}>
    <div className="cv-ps" aria-hidden="true"><span>{label}</span>{count !== undefined && <span>{count}</span>}</div>
    {children}
  </section>;
}

function Row({ face, name, sub, wait, children }: {
  face: ReactNode; name: string; sub?: string; wait?: 'noAnswer'; children?: ReactNode;
}) {
  return <div className="cv-pr" data-wait={wait}>
    {face}
    <div className="cv-pnm"><b>{name}</b>{sub && <span>{sub}</span>}</div>
    {children}
  </div>;
}

/** 選べる bot の 1 行（通話中なら外す、使えないなら理由の 1 行と押せない追加） */
function BotChoice({ view, dispatch, bot, shared }: {
  view: View; dispatch: Dispatch; bot: NonNullable<View['botChoices']>[number]; shared: boolean;
}) {
  const joined = view.bots.some(item => item.botId === bot.botId);
  // 理由が全員で同じなら、欄の先頭の 1 行にまとめてある（bot ごとには繰り返さない）
  const sub = !bot.available ? (shared ? undefined : botReason(bot.reason)) : joined ? t('channels:call.v2.bot.inCall') : undefined;
  return <Row face={<BotAv name={bot.name} />} name={bot.name} sub={sub}>
    {joined
      ? <Button className="cv-pill cv-sm" onClick={() => send(dispatch, 'botRemove', bot.botId)}>{t('channels:call.v2.bot.remove')}</Button>
      : <Button className="cv-pill cv-sm" disabled={!bot.available} onClick={() => send(dispatch, 'botAdd', bot.botId)}>
        {t('channels:call.v2.bot.add')}</Button>}
  </Row>;
}

const matches = (name: string, query: string) => name.toLocaleLowerCase().includes(query.toLocaleLowerCase());

/** 参加者（通話中・呼び出し中・応答なし・招待できる人・Bots） */
function People({ view, dispatch, hostId }: { view: View; dispatch: Dispatch; hostId?: string }) {
  const [query, setQuery] = useState('');
  const q = query.trim();
  // 自分を先頭に置く（モックの並び）。ほかは枠の並びのまま
  const tiles = view.tiles.filter(tile => matches(tile.name, q))
    .sort((a, b) => Number(b.id === view.self) - Number(a.id === view.self));
  const ringing = view.rings.filter(ring => ring.status === 'ringing' && matches(ring.name, q));
  const missed = view.rings.filter(ring => ring.status === 'noAnswer' && matches(ring.name, q));
  const candidates = view.permissions.invite ? (view.candidates ?? []).filter(person => matches(person.name, q)) : [];
  const choices = view.permissions.bots ? view.botChoices ?? [] : [];
  const extraBots = view.bots.filter(bot => !choices.some(choice => choice.botId === bot.botId));
  const bots = [...extraBots.map(bot => ({ ...bot, available: true })), ...choices].filter(bot => matches(bot.name, q));
  // ホストや通話の事情で使えないときは、bot の数だけ並べず 1 行で知らせる
  const blocked = choices.filter(bot => !bot.available);
  const sharedReason = blocked.length > 0 && blocked.every(bot => bot.reason === blocked[0].reason)
    ? botReason(blocked[0].reason) : undefined;
  return <>
    <label className="cv-psrch">
      <Icon name="search" />
      <Input className="cv-psrch-in" type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={t('channels:call.v2.people.search')} aria-label={t('channels:call.v2.people.search')} />
    </label>
    <div className="cv-pn-b">
      <div className="cv-scroll">
        <Section label={t('channels:call.v2.people.inCall')} count={tiles.length}>
          {tiles.map(tile => {
            const self = tile.id === view.self;
            const mute = !tile.media.audio;
            return <Row key={tile.id} face={<TileAv view={view} tile={tile} />} name={tile.name}
              sub={self ? t('channels:call.you') : undefined}>
              <span className="cv-pst">{mute
                ? <span role="img" aria-label={t('channels:call.v2.tile.muted')}><Icon name="micOff" /></span>
                : <Level still={!tile.talking} />}</span>
            </Row>;
          })}
        </Section>
        {ringing.length > 0 && <Section label={t('channels:call.v2.ring.ringing')} count={ringing.length}>
          {ringing.map(ring => <Row key={ring.ringId} name={ring.name}
            face={<span className="cv-ring"><PersonAv uid={ring.uid} name={ring.name} avatarVersion={ring.avatarVersion} /></span>}>
            {hostId && <Button className="cv-pill cv-sm" onClick={() => send(dispatch, 'cancel', { hostId, ringId: ring.ringId })}>
              {t('channels:call.cancel')}</Button>}
          </Row>)}
        </Section>}
        {missed.length > 0 && <Section label={t('channels:call.v2.ring.noAnswer')} count={missed.length}>
          {missed.map(ring => <Row key={ring.ringId} name={ring.name} wait="noAnswer"
            face={<PersonAv uid={ring.uid} name={ring.name} avatarVersion={ring.avatarVersion} />}>
            {view.permissions.invite && <Button className="cv-pill cv-sm" onClick={() => send(dispatch, 'invite', ring.uid)}>
              {t('channels:call.v2.ring.again')}</Button>}
          </Row>)}
        </Section>}
        {candidates.length > 0 && <Section label={t('channels:call.v2.people.invite')} count={candidates.length}>
          {candidates.map(person => <Row key={person.uid ?? 'owner'} name={person.name}
            face={<PersonAv uid={person.uid} name={person.name} avatarVersion={person.avatarVersion} />}>
            <Button className="cv-pill cv-sm" onClick={() => send(dispatch, 'invite', person.uid)}>{t('channels:call.v2.people.call')}</Button>
          </Row>)}
        </Section>}
        {(bots.length > 0 || view.permissions.bots) && <Section label={t('channels:side.sections.bots')}>
          {sharedReason && <p className="cv-note">{sharedReason}</p>}
          {bots.map(bot => <BotChoice key={bot.botId} view={view} dispatch={dispatch} bot={bot} shared={Boolean(sharedReason)} />)}
          {view.permissions.bots && !bots.length && !q && <p className="cv-note">{t('channels:call.v2.bot.none')}</p>}
        </Section>}
      </div>
    </div>
  </>;
}

export function CallPanel({ view, dispatch, hostId }: { view: View; dispatch: Dispatch; hostId?: string }) {
  const tab = view.tab;
  if (!tab) return null;
  const panelId = `cv-panel-${view.callId}`;
  const items = [
    { id: 'transcript', label: t('channels:call.v2.tab.transcript') },
    ...(view.permissions.chat ? [{ id: 'chat', label: t('channels:call.v2.tab.chat') }] : []),
    { id: 'people', label: <>{t('channels:call.v2.tab.people')} <span className="cv-n">{view.tiles.length + view.bots.length}</span></> },
  ];
  return <aside className="cv-pn" aria-label={t('channels:call.v2.panel')}>
    <i className="cv-grab" aria-hidden="true" />
    <div className="cv-pn-h">
      <Tabs label={t('channels:call.v2.panel')} items={items} selected={tab} panelId={panelId}
        className="cv-tabs" tabClassName="cv-tab"
        onSelect={id => { if (id !== tab) send(dispatch, 'tab', id as Panel); }} />
      <Button className="cv-ib" aria-label={t('channels:call.v2.panelClose')} onClick={() => send(dispatch, 'tab', null)}>
        <Icon name="close" /></Button>
    </div>
    <TabPanel id={panelId} aria-labelledby={`${panelId}-tab-${tab}`} className="cv-pn-tp">
      {tab === 'transcript' && <Transcript view={view} dispatch={dispatch} />}
      {tab === 'chat' && <Chat view={view} dispatch={dispatch} />}
      {tab === 'people' && <People view={view} dispatch={dispatch} hostId={hostId} />}
    </TabPanel>
  </aside>;
}

/** bot を足す小窓（操作の帯の bot のボタンから。狭い画面は下からのシート） */
export function BotPicker({ view, dispatch, opener, onClose }: {
  view: View; dispatch: Dispatch; opener: RefObject<HTMLElement | null>; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOverlay(ref, onClose, () => opener.current);
  const choices = view.botChoices ?? [];
  const extra = view.bots.filter(bot => !choices.some(choice => choice.botId === bot.botId)).map(bot => ({ ...bot, available: true }));
  const list = [...extra, ...choices];
  return <>
    <i className="cv-veil" aria-hidden="true" />
    <DialogPanel className="cv-pop" ref={ref} aria-label={t('channels:call.v2.bot.title')} tabIndex={-1}>
      <i className="cv-grab" aria-hidden="true" />
      <div className="cv-pop-h">{t('channels:call.v2.bot.title')}</div>
      {list.map(bot => <BotChoice key={bot.botId} view={view} dispatch={dispatch} bot={bot} shared={false} />)}
      {!list.length && <p className="cv-note">{t('channels:call.v2.bot.none')}</p>}
    </DialogPanel>
  </>;
}
