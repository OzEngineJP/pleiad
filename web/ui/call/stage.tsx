// 通話の窓の舞台（人の枠・bot・呼び出し中の人・画面の共有・直近の書き起こし）。
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { View } from '../../call/contract';
import { Button } from '../components/Button';
import { t } from '../../i18n.mjs';
import { BotAv, botReason, Icon, Level, PersonAv, RowAv, rowName, send, shownRows, TaskIcon, taskStatus, TileAv, type Dispatch, type Tile } from './parts';

/** つなぐ側が渡す、映像の流れを引く口（streamKey と種類から MediaStream）。無ければ顔で出す */
export type StreamSource = (streamKey: string, kind: 'camera' | 'screen') => MediaStream | null | undefined;

/** 映像だけを出す（音はつなぐ側が別に鳴らす）。自分のカメラは CSS で左右を返す */
function Video({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} className="cv-vid" autoPlay playsInline muted />;
}

function cameraOf(tile: Tile, stream?: StreamSource) {
  return tile.media.camera && tile.streamKey && stream ? stream(tile.streamKey, 'camera') ?? null : null;
}

type Status = { label: string; wait?: 'ringing' | 'noAnswer' };

/** 右上の印のうち、bot が考えている間の印。字は出さず、縁を点が 1 つ回る（声の会話の「考え中」と同じ形）。言葉は読み上げにだけ */
function Thinking({ label }: { label: string }) {
  return <span className="cv-ts" data-think="" role="status" aria-label={label}>
    <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" /><circle cx="8" cy="2" r="2" /></svg>
  </span>;
}

/** 1 つの枠の外側（名前の札・右上の印・話している青枠） */
function Frame({ kind, self, talk, mute, status, think, name, float, style, children }: {
  kind?: 'bot'; self?: boolean; talk: boolean; mute: boolean; status?: Status; think?: string; name: string; float?: boolean;
  style?: CSSProperties; children: ReactNode;
}) {
  return <div className="cv-tile" role="group" aria-label={status ? `${name} ${status.label}` : name} style={style}
    data-kind={kind} data-self={self ? '' : undefined} data-talk={talk ? '' : undefined}
    data-wait={status?.wait} data-float={float ? '' : undefined}>
    {children}
    <span className="cv-tn"><span>{name}</span>{status && <span className="cv-tn-st">{status.label}</span>}</span>
    {think ? <Thinking label={think} /> : !status?.wait && (mute
      ? <span className="cv-ts" role="img" aria-label={t('channels:call.v2.tile.muted')}><Icon name="micOff" /></span>
      : <span className="cv-ts" data-lv="" aria-hidden="true"><Level /></span>)}
  </div>;
}

export function PersonTile({ view, tile, stream, float, style }: {
  view: View; tile: Tile; stream?: StreamSource; float?: boolean; style?: CSSProperties;
}) {
  const self = tile.id === view.self;
  const video = cameraOf(tile, stream);
  const mute = !tile.media.audio;
  return <Frame self={self} talk={tile.talking && !mute} mute={mute} float={float} style={style}
    name={self ? t('channels:call.you') : tile.name}>
    {video ? <Video stream={video} /> : <div className="cv-tc"><TileAv view={view} tile={tile} /></div>}
  </Frame>;
}

export function BotTile({ bot, style }: { bot: View['bots'][number]; style?: CSSProperties }) {
  if (bot.status === 'ringing') {
    const label = t('channels:call.v2.ring.ringing');
    return <Frame kind="bot" talk={false} mute={false} name={bot.name} status={{ label, wait: 'ringing' }} style={style}>
      <div className="cv-tc">
        <span className="cv-ring"><BotAv name={bot.name} /></span>
        <span className="cv-tl" aria-hidden="true">{label}</span>
      </div>
    </Frame>;
  }
  const label = bot.silent === 'owner' ? t('channels:call.v2.bot.ownerAway')
    : bot.status === 'error' ? (bot.reason && bot.reason !== 'prepare' ? botReason(bot.reason) : t('channels:call.v2.bot.error'))
    : bot.status === 'speaking' ? t('channels:call.v2.bot.speaking')
    : bot.status === 'thinking' ? t('channels:call.v2.bot.thinking')
    : bot.status === 'hearing' ? t('channels:call.v2.bot.hearing') : t('channels:call.v2.bot.listening');
  return <Frame kind="bot" talk={bot.status === 'speaking'} mute={false} name={bot.name}
    status={label ? { label, wait: bot.reason === 'prepare' ? 'noAnswer' : undefined } : undefined} think={bot.status === 'thinking' ? t('channels:call.v2.bot.thinking') : undefined} style={style}>
    <div className="cv-tc"><BotAv name={bot.name} /></div>
  </Frame>;
}

export function RingTile({ ring, dispatch, canInvite, style }: {
  ring: View['rings'][number]; dispatch: Dispatch; canInvite: boolean; style?: CSSProperties;
}) {
  const ringing = ring.status === 'ringing';
  const label = ringing ? t('channels:call.v2.ring.ringing') : t('channels:call.v2.ring.noAnswer');
  const face = <PersonAv uid={ring.uid} name={ring.name} avatarVersion={ring.avatarVersion} />;
  return <Frame talk={false} mute={false} name={ring.name} status={{ label, wait: ring.status }} style={style}>
    <div className="cv-tc">
      {ringing ? <span className="cv-ring">{face}</span> : face}
      <span className="cv-tl" aria-hidden="true">{label}</span>
      {!ringing && canInvite && <Button className="cv-pill cv-sm cv-paper" onClick={() => send(dispatch, 'invite', ring.uid)}>
        {t('channels:call.v2.ring.again')}</Button>}
    </div>
  </Frame>;
}

const GAP = 8;
const WIDEST = 760;
const WIDE_ASPECT = 16 / 9;
const NARROW_ASPECT = 1.3;
const NARROW_TALL = 1.25;
type Box = { width: number; height: number };

/** 枠を舞台に合わせて並べる（いちばん大きく見える列の数。狭い画面は 1 か 2 列で形が 1.3 に近い方） */
export function layoutTiles(count: number, box: Box, narrow: boolean): Box[] {
  const { width: W, height: H } = box;
  if (!count || !W || !H) return [];
  if (narrow) {
    let pick = { cw: W, ch: H, d: Infinity, c: 1 };
    for (let c = 1; c <= Math.min(2, count); c++) {
      const r = Math.ceil(count / c);
      const cw = (W - GAP * (c - 1)) / c;
      const ch = (H - GAP * (r - 1)) / r;
      const d = Math.abs(Math.log(cw / ch / NARROW_ASPECT));
      if (d < pick.d) pick = { cw, ch, d, c };
    }
    const height = Math.floor(Math.min(pick.ch, pick.cw * NARROW_TALL));
    return Array.from({ length: count }, (_, i) => ({
      width: Math.floor(pick.c === 2 && count % 2 === 1 && i === count - 1 ? W : pick.cw), height,
    }));
  }
  let best = { w: 0, area: -1 };
  for (let c = 1; c <= count; c++) {
    const r = Math.ceil(count / c);
    const w = Math.min((W - GAP * (c - 1)) / c, ((H - GAP * (r - 1)) / r) * WIDE_ASPECT, WIDEST);
    const area = w * (w / WIDE_ASPECT);
    if (area > best.area + 1) best = { w, area };
  }
  return Array.from({ length: count }, () => ({ width: Math.floor(best.w), height: Math.floor(best.w / WIDE_ASPECT) }));
}

function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<Box>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setBox(prev => (prev.width === node.clientWidth && prev.height === node.clientHeight
      ? prev : { width: node.clientWidth, height: node.clientHeight }));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

/** 画面の共有の大きな枠 */
function Shared({ view, stream }: { view: View; stream?: StreamSource }) {
  const tile = view.tiles.find(item => item.id === view.sharing);
  const name = !tile ? '' : tile.id === view.self ? t('channels:call.you') : tile.name;
  const screen = tile?.streamKey && stream ? stream(tile.streamKey, 'screen') ?? null : null;
  const label = tile?.id === view.self ? t('channels:call.v2.share.yours') : t('channels:call.v2.share.whose', { name });
  return <div className="cv-shr" role="group" aria-label={label}>
    {screen ? <Video stream={screen} /> : <span className="cv-shr-ph"><Icon name="share" />{label}</span>}
    <span className="cv-tn"><Icon name="share" /><span>{label}</span></span>
  </div>;
}

export function Stage({ view, dispatch, narrow, stream }: {
  view: View; dispatch: Dispatch; narrow: boolean; stream?: StreamSource;
}) {
  const [ref, box] = useBox<HTMLDivElement>();
  const self = view.tiles.find(tile => tile.id === view.self);
  const others = view.tiles.filter(tile => tile.id !== view.self);
  const sharing = view.sharing !== null && view.tiles.some(tile => tile.id === view.sharing);
  const choice = self && !sharing && !others.length && !view.bots.length && !view.rings.length && view.permissions.bots
    ? view.botChoices?.find(bot => bot.available) : undefined;
  const total = view.tiles.length + view.bots.length + view.rings.length;
  const float = narrow && !sharing && total <= 2 && !!self;
  type Item = { key: string; render: (style?: CSSProperties) => ReactNode };
  const items: Item[] = [
    ...(choice ? [{ key: 'invite-bot', render: (style?: CSSProperties) =>
      <Frame kind="bot" talk={false} mute={false} name={choice.name} style={style}>
        <div className="cv-tc cv-callable">
          <BotAv name={choice.name} />
          <Button className="cv-pill cv-sm cv-paper" onClick={() => send(dispatch, 'botAdd', choice.botId)}>
            {t('channels:call.v2.people.call')}
          </Button>
        </div>
      </Frame> }] : []),
    ...others.map(tile => ({ key: `t-${tile.id}`, render: (style?: CSSProperties) => <PersonTile view={view} tile={tile} stream={stream} style={style} /> })),
    ...view.bots.map(bot => ({ key: `b-${bot.botId}`, render: (style?: CSSProperties) => <BotTile bot={bot} style={style} /> })),
    ...view.rings.map(ring => ({ key: `r-${ring.ringId}`, render: (style?: CSSProperties) => <RingTile ring={ring} dispatch={dispatch} canInvite={view.permissions.invite} style={style} /> })),
    ...(self && !float ? [{ key: `t-${self.id}`, render: (style?: CSSProperties) => <PersonTile view={view} tile={self} stream={stream} style={style} /> }] : []),
  ];
  if (sharing) {
    return <div className="cv-stage" data-share="" ref={ref}>
      <Shared view={view} stream={stream} />
      <div className="cv-strip">{items.map(item => <Fragment key={item.key}>{item.render()}</Fragment>)}</div>
    </div>;
  }
  const sizes = layoutTiles(items.length, box, narrow);
  return <div className="cv-stage" ref={ref}>
    {items.map((item, i) => <Fragment key={item.key}>{item.render(sizes[i])}</Fragment>)}
    {float && self && <PersonTile view={view} tile={self} stream={stream} float />}
  </div>;
}

/** パネルを閉じているときの、直近 2 行の書き起こし */
export function Captions({ view }: { view: View }) {
  const rows = shownRows(view.rows).slice(-2);
  if (!rows.length) return null;
  return <div className="cv-caps" role="log" aria-label={t('channels:call.v2.tab.transcript')} aria-live="polite">
    {rows.map(row => <div key={row.id} className="cv-cap" data-partial={row.phase === 'partial' ? '' : undefined}>
      <RowAv view={view} row={row} />
      <div>{!row.task && <span className="cv-cap-w">{rowName(view, row)}</span>}
        {row.task ? <span className="cv-cap-x"><span className="cv-task-in"><TaskIcon status={row.task.status} />{row.task.title && `${row.task.title} · `}{taskStatus(row.task.status)}</span></span>
          : row.text ? <span className="cv-cap-x">{row.text}</span>
            : <span className="cv-band" role="img" aria-label={t('channels:call.v2.transcript.speaking')} />}</div>
    </div>)}
  </div>;
}
