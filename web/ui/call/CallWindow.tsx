// 通話の窓（全体）。View を描き、押されたことを Action にして dispatch へ渡すだけ。
// 購読（subscribe → onView）・送受信・機器・窓の開け閉めはつなぐ側が受け持つ。
import { useRef, useState } from 'react';
import type { View } from '../../call/contract';
import { Button } from '../components/Button';
import { BrandIcon } from '../frame/icons';
import { t } from '../../i18n.mjs';
import { BotPicker, CallPanel } from './panel';
import {
  callName, callTitle, cameraProps, Ctrl, elapsed, Icon, micProps, Rec, send, shareProps, useNarrow, useNow,
  type Dispatch, type Panel,
} from './parts';
import { Captions, Stage, type StreamSource } from './stage';
import './call-view.css';

export type CallWindowProps = {
  view: View;
  dispatch: Dispatch;
  /** 呼び出しの取り消し（cancel）に使う。親の画面で描くときだけ渡す（子の窓からは送れない） */
  hostId?: string;
  /** 映像の流れを引く口。無ければ全員を顔で出す */
  stream?: StreamSource;
  /** 'os' は端末の枠（最小化・閉じるは OS の窓のボタン）、'page' は窓の中に自前のボタンを描く */
  frame?: 'os' | 'page';
  /** 止まった時刻（試験と見本の頁） */
  now?: number;
};

/** 通話の窓の地の光（voice.css の .vc-aurora をそのまま使う） */
export function Aurora() {
  return <div className="vc-aurora" aria-hidden="true"><div className="vc-aurora-in">
    <i className="vc-blob b1" /><i className="vc-blob b2" /><i className="vc-blob b3" />
  </div></div>;
}

export function CallWindow({ view, dispatch, hostId, stream, frame = 'page', now: fixed }: CallWindowProps) {
  const now = useNow(fixed);
  const narrow = useNarrow();
  const [picking, setPicking] = useState(false);
  const botButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const title = callTitle(view.label);
  const fallback = view.bots.find(bot => bot.fallback)?.fallback;
  const date = fallback?.resetAt && new Date(fallback.resetAt).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' });
  const count = view.tiles.length + view.bots.length;
  const ringing = view.rings.filter(ring => ring.status === 'ringing').length;
  const toggle = (tab: Panel) => send(dispatch, 'tab', view.tab === tab ? null : tab);
  const tabButton = (tab: Panel, icon: 'cc' | 'chat' | 'people', label: string, ghost: boolean, badge?: number) =>
    <Ctrl icon={icon} label={label} ghost={ghost} selected={view.tab === tab} tip={ghost}
      aria-pressed={view.tab === tab} badge={badge} onClick={() => toggle(tab)} />;
  const picker = picking && view.permissions.bots
    ? <BotPicker view={view} dispatch={dispatch} opener={narrow ? moreButton : botButton} onClose={() => setPicking(false)} />
    : null;
  return <div className="cv-root cv-win" data-vc-glow="" data-vc-call="" data-panel={view.tab ? '' : undefined}
    role="region" aria-label={callName(view.label)}>
    <Aurora />
    <div>
      {!narrow && <div className="cv-tb" data-frame={frame}>
        <BrandIcon />
        <span className="cv-tb-t">{title}</span>
        {frame === 'page' && <>
          <Button className="cv-tb-b" aria-label={t('channels:call.v2.control.minimize')} title={t('channels:call.v2.control.minimize')}
            onClick={() => send(dispatch, 'minimize', null)}><Icon name="min" /></Button>
          <Button className="cv-tb-b" aria-label={t('channels:call.v2.control.close')} title={t('channels:call.v2.control.close')}
            onClick={() => send(dispatch, 'close', null)}><Icon name="close" /></Button>
        </>}
      </div>}
      {narrow && <div className="cv-phd">
        <Button className="cv-ib" aria-label={t('channels:call.v2.control.minimize')} onClick={() => send(dispatch, 'minimize', null)}>
          <Icon name="down" /></Button>
        <div className="cv-ptl">
          <b><span>{title}</span></b>
          <span><span className="cv-tmr">{elapsed(now - view.startedAt)}</span> · {ringing
            ? t('channels:call.v2.ring.count', { count: ringing })
            : t('channels:call.v2.people.count', { count })}</span>
        </div>
        <Button className="cv-pc" aria-label={t('channels:call.v2.tab.people')} aria-pressed={view.tab === 'people'}
          onClick={() => toggle('people')}><Icon name="people" />{count}</Button>
      </div>}
      {fallback && <div className="cv-fbr">
        <Button className="cv-pill cv-paper cv-fb" title={t('channels:call.v2.bot.choose')} onClick={() => send(dispatch, 'replySettings', null)}>
          <Icon name="alert" />
          <span className="cv-fb-text"><b>{t('channels:call.v2.bot.fallback')}</b>
            <span>{fallback.reason === 'key' ? t('channels:call.v2.bot.noKey')
              : t('channels:call.v2.bot.limit', { date: date || t('apiKeys.call.nextMonth') })}</span>
          </span>
          {!narrow && <span>{t('channels:call.v2.bot.choose')}</span>}<Icon name="right" />
        </Button>
      </div>}
    </div>
    <div className="cv-main">
      <div className="cv-col">
        <Stage view={view} dispatch={dispatch} narrow={narrow} stream={stream} />
        {!view.tab && <Captions view={view} />}
      </div>
      <CallPanel view={view} dispatch={dispatch} hostId={hostId} />
    </div>
    <div className="cv-bar" role="toolbar" aria-label={t('channels:call.v2.control.bar')}>
      {!narrow && <div className="cv-bl">
        <span className="cv-tmr" role="timer" aria-label={t('channels:call.v2.elapsed')}>{elapsed(now - view.startedAt)}</span>
        <span className="cv-sep" aria-hidden="true" />
        <Rec view={view} />
        {ringing > 0 && <><span className="cv-sep" aria-hidden="true" /><span>{t('channels:call.v2.ring.count', { count: ringing })}</span></>}
      </div>}
      <div className="cv-bc">
        <Ctrl {...micProps(view, dispatch)} tip={!narrow} />
        <Ctrl {...cameraProps(view, dispatch)} tip={!narrow} />
        {!narrow && <Ctrl {...shareProps(view, dispatch)} />}
        {!narrow && view.permissions.bots && <span className="cv-popwrap">
          <Ctrl ref={botButton} icon="bot" label={t('channels:call.v2.bot.title')} selected={picking}
            aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(open => !open)} />
          {picker}
        </span>}
        {narrow && tabButton('transcript', 'cc', t('channels:call.v2.tab.transcript'), false)}
        {narrow && view.permissions.chat && tabButton('chat', 'chat', t('channels:call.v2.tab.chat'), false)}
        {narrow && view.permissions.bots && <Ctrl ref={moreButton} icon="more" label={t('channels:call.v2.control.more')} tip={false}
          selected={picking} aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(open => !open)} />}
        <Button className="cv-leave" aria-label={narrow ? t('channels:call.leaveShort') : undefined}
          onClick={() => send(dispatch, 'leave', null)}>
          <Icon name="phone" className="cv-rot" />{!narrow && t('channels:call.leaveShort')}
        </Button>
      </div>
      {!narrow && <div className="cv-br">
        {tabButton('transcript', 'cc', t('channels:call.v2.tab.transcript'), true)}
        {view.permissions.chat && tabButton('chat', 'chat', t('channels:call.v2.tab.chat'), true)}
        {tabButton('people', 'people', t('channels:call.v2.tab.people'), true, count)}
      </div>}
    </div>
    {narrow && picker}
  </div>;
}
