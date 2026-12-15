// 通話を続けながらほかの作業をするときの小さな形（小窓・脇のカード・スマホの帯）と、着信のカード。
import { useId } from 'react';
import type { Ring, View } from '../../call/contract';
import { Button } from '../components/Button';
import { DialogPanel } from '../components/Dialog';
import { t } from '../../i18n.mjs';
import { Aurora } from './CallWindow';
import {
  callName, callTitle, cameraProps, Ctrl, Elapsed, Icon, lastRow, micProps, PersonAv, RowAv, rowName, send, shareProps, Stack,
  useNarrow, useNow, type Dispatch,
} from './parts';
import { PersonTile, type StreamSource } from './stage';
import './call-view.css';

type Props = { view: View; dispatch: Dispatch; now?: number };

/** 話している人（いなければ自分以外の最初の人、1 人なら自分） */
function speakerTile(view: View) {
  return view.tiles.find(tile => tile.talking && tile.media.audio && tile.id !== view.self)
    ?? view.tiles.find(tile => tile.id !== view.self)
    ?? view.tiles[0];
}

/** 最新の 1 行（名前と本文）。行が無ければ何も出さない */
function LastLine({ view, className }: { view: View; className: string }) {
  const row = lastRow(view);
  return <div className={className} aria-live="polite">
    {row && <><RowAv view={view} row={row} />
      <div className={`${className}-x`} data-partial={row.phase === 'partial' ? '' : undefined}>
        <span className="cv-cap-w">{rowName(view, row)}</span>{row.text}</div></>}
  </div>;
}

/**
 * 小窓（最小化した通話。ほかのアプリの上に浮かぶ）。
 * 狭い画面では、話している人の小さい枠だけにする（押すと窓に戻る。マイクと退出は頭の下の帯で操作する）
 */
export function MiniWindow({ view, dispatch, now: fixed, stream, frame }: Props & { stream?: StreamSource; frame?: 'os' | 'page' }) {
  const now = useNow(fixed);
  const narrow = useNarrow();
  const tile = speakerTile(view);
  const title = callTitle(view.label);
  const restore = t('channels:call.v2.control.restore');
  if (narrow && frame !== 'os') {
    return <div className="cv-root cv-mtile" role="region" aria-label={callName(view.label)}>
      {tile && <PersonTile view={view} tile={tile} stream={stream} />}
      <span className="cv-mt-tm"><Icon name="phone" /><Elapsed view={view} now={now} /></span>
      <Button className="cv-mt-open" aria-label={restore} title={restore} onClick={() => send(dispatch, 'restore', null)} />
    </div>;
  }
  return <div className="cv-root cv-mini" data-vc-glow="" data-vc-call="" role="region" aria-label={callName(view.label)}>
    <Aurora />
    <div className="cv-mini-h">
      <Icon name="phone" />
      <b>{title}</b>
      <Elapsed view={view} now={now} />
      <Button className="cv-ib" aria-label={restore} title={restore}
        onClick={() => send(dispatch, 'restore', null)}><Icon name="expand" /></Button>
    </div>
    {tile && <PersonTile view={view} tile={tile} stream={stream} />}
    <LastLine view={view} className="cv-cap1" />
    <div className="cv-mini-op" role="toolbar" aria-label={t('channels:call.v2.control.bar')}>
      <Ctrl {...micProps(view, dispatch)} tip={false} />
      <Ctrl {...cameraProps(view, dispatch)} tip={false} />
      {view.permissions.chat && <Ctrl icon="chat" label={t('channels:call.v2.tab.chat')} tip={false}
        onClick={() => send(dispatch, 'openChat', null)} />}
      <Button className="cv-leave" onClick={() => send(dispatch, 'leave', null)}>
        <Icon name="phone" className="cv-rot" />{t('channels:call.leaveShort')}</Button>
    </div>
  </div>;
}

/** 窓を閉じた後の、脇の通話のカード（広い画面）。狭い画面では会話の上の帯 */
export function CallCard({ view, dispatch, now: fixed }: Props) {
  const now = useNow(fixed);
  const narrow = useNarrow();
  const title = callTitle(view.label);
  const mic = micProps(view, dispatch);
  const leave = t('channels:call.leaveShort');
  if (narrow) {
    return <div className="cv-root cv-pstrip" role="region" aria-label={callName(view.label)}>
      <Stack view={view} />
      <Button className="cv-ptl" aria-label={t('channels:call.v2.control.restore')} onClick={() => send(dispatch, 'restore', null)}>
        <b><Icon name="phone" /><span>{title}</span></b>
        <span><Elapsed view={view} now={now} /> · {t('channels:call.v2.people.count', { count: view.tiles.length })}</span>
      </Button>
      <Ctrl {...mic} className="cv-chc" tip={false} />
      <Button className="cv-chc-leave" aria-label={leave} onClick={() => send(dispatch, 'leave', null)}>
        <Icon name="phone" className="cv-rot" /></Button>
    </div>;
  }
  const row = lastRow(view);
  return <div className="cv-root cv-ccard" role="region" aria-label={callName(view.label)}>
    <div className="cv-cc-h"><Icon name="phone" /><b>{title}</b><Elapsed view={view} now={now} /></div>
    <div className="cv-cc-cap">
      <Stack view={view} />
      <span className="cv-ln" aria-live="polite">{row && <><b>{rowName(view, row)}</b>{row.text}</>}</span>
    </div>
    <div className="cv-cc-op" role="toolbar" aria-label={t('channels:call.v2.control.bar')}>
      <Ctrl {...mic} className="cv-chc" tip={false} />
      <Ctrl {...cameraProps(view, dispatch)} className="cv-chc" tip={false} />
      <Ctrl {...shareProps(view, dispatch)} className="cv-chc" tip={false} />
      <span className="cv-sp" />
      <Ctrl icon="openWin" label={t('channels:call.v2.control.restore')} className="cv-chc" tip={false}
        onClick={() => send(dispatch, 'restore', null)} />
      <Button className="cv-chc-leave" onClick={() => send(dispatch, 'leave', null)}>
        <Icon name="phone" className="cv-rot" />{leave}</Button>
    </div>
  </div>;
}

/** 着信のカードを右上に縦に積む。同時に何件来ても重ならない（置く場所はここで決め、カード自身は位置を持たない） */
export function IncomingCards({ items, dispatch }: { items: { ring: Ring; hostId: string }[]; dispatch: Dispatch }) {
  if (!items.length) return null;
  return <div className="cv-incs">
    {items.map(({ ring, hostId }) => <IncomingCard key={`${hostId}:${ring.ringId}`} ring={ring} hostId={hostId} dispatch={dispatch} />)}
  </div>;
}

/** 別の画面にいるときの着信（右上のカード）。拒否と参加だけを押し分ける */
export function IncomingCard({ ring, hostId, dispatch }: { ring: Ring; hostId: string; dispatch: Dispatch }) {
  // 外部の人の着信はラベルが空。場所を言わずに「通話を始めました」
  const started = ring.label
    ? t('channels:call.v2.incoming.started', { place: ring.label })
    : t('channels:call.v2.incoming.startedPlain');
  const value = { hostId, ringId: ring.ringId };
  // 共通部品に alertdialog の部品が無いので、持ち主が置く非モーダルの DialogPanel（role=dialog）にする
  const describedBy = useId();
  return <DialogPanel className="cv-root cv-inc" aria-label={t('channels:call.v2.incoming.title', { name: ring.from.name })}
    aria-describedby={describedBy}>
    <div className="cv-inc-top">
      <span className="cv-ring"><PersonAv uid={ring.from.uid} name={ring.from.name} avatarVersion={ring.from.avatarVersion} /></span>
      <div className="cv-inc-t"><b>{ring.from.name}</b><span id={describedBy}>{started}</span></div>
    </div>
    <div className="cv-inc-b">
      <Button className="cv-pill" onClick={() => send(dispatch, 'decline', value)}>
        <Icon name="phone" className="cv-rot" />{t('channels:call.v2.incoming.decline')}</Button>
      <Button className="cv-pill cv-pri" onClick={() => send(dispatch, 'accept', value)}>
        <Icon name="phone" />{t('channels:call.v2.incoming.accept')}</Button>
    </div>
  </DialogPanel>;
}
