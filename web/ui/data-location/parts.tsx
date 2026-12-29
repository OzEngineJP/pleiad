import type { ReactNode } from 'react';
import { fmt, t } from '../../i18n.mjs';
import { cloudIcon, replyIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { DeviceIcon } from '../frame/settings/DeviceIcon';
import { GearIcon, PagesIcon, SettingsIcon } from '../frame/icons';
import { formatJaSpacing } from '../patterns/jaSpacing';
import type { DataLocation } from './location';
import type { Contents, DataLocationState, Place } from './model';

/** 差し込んだ名前が英字の時だけ、日本語との間を空ける（保存先は Pleiad Plus に…・保存先は自分のサーバーに…） */
export const spaced = (text: string) => formatJaSpacing(text.replace(/(は|を)([!-~])/g, '$1 $2'));

/** 行や題に単独で出す名前 */
export function placeName(place: Place) {
  if (place.kind === 'plus') return t('settings.remote.groups.plus');
  return place.kind === 'this-pc' ? t('dataLocation.place.thisPc') : place.name;
}
/** 文の中に差し込む名前（英語では this PC と小さく始まる） */
export function nameInText(place: Place) {
  if (place.kind === 'this-pc') return t('dataLocation.place.thisPcInText');
  if (place.kind === 'server' && !place.name) return t('dataLocation.place.serverInText');
  if (place.kind === 'pc' && !place.name) return t('sessionContext.remote.otherPc');
  return placeName(place);
}
export const dayText = (day: string | null) => day ? fmt.dateTime(day, { month: 'long', day: 'numeric' }) : '';

/** 隅と入力欄で同じ期限・移行先と再開の操作を案内する。 */
export function graceNotice({ account, device, pc }: DataLocationState, location: DataLocation) {
  const browser = device === 'browser';
  return {
    id: 'placeGrace', title: account.paymentFailed ? t('dataLocation.notice.paymentFailed')
      : account.readableUntil ? t('dataLocation.notice.planEnded', { date: dayText(account.readableUntil) }) : t('dataLocation.row.planOver'),
    text: '', action: 'move', actionLabel: browser ? t('plusEntrance.export') : t('dataLocation.notice.move'),
    run: () => browser ? location.actions.openLink('export') : location.show({ type: 'choose', choice: pc ? 'pc' : 'server', go: false }),
    secondary: account.paymentFailed
      ? { label: t('dataLocation.action.updatePayment'), run: () => location.actions.openLink('billing') }
      : { label: t('dataLocation.action.resume'), run: () => location.actions.openLink('resume') },
  };
}

export function sizeText({ sessions, pages }: Contents) {
  const values = { sessions: fmt.number(sessions), pages: fmt.number(pages) };
  return pages ? t('dataLocation.contents.size', values) : t('dataLocation.contents.sizeSessions', values);
}

export function PlaceIcon({ place }: { place: Place }) {
  return <DeviceIcon name={{ 'this-pc': 'monitor', pc: 'laptop', server: 'server', plus: 'plus' }[place.kind]} />;
}

const HASH_PATH = 'M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16';
export function ContentIcon({ name }: { name: keyof Contents | 'cloud' | 'settings' }) {
  switch (name) {
    case 'sessions': return <Glyph markup={replyIcon} />;
    case 'channels': return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={HASH_PATH} /></svg>;
    case 'bots': return <SettingsIcon name="connections" />;
    case 'pages': return <PagesIcon />;
    case 'cloud': return <Glyph markup={cloudIcon} />;
    case 'settings': return <GearIcon />;
  }
}

/** ［今すぐ確かめる］。確かめている間は押せない */
export function CheckButton({ location, state }: { location: DataLocation; state: DataLocationState }) {
  const checking = state.current.link === 'checking';
  return <Button className="btn btn-quiet" disabled={checking} onClick={() => location.actions.check()}>
    {checking ? t('dataLocation.action.checking') : t('dataLocation.action.check')}
  </Button>;
}

/** 折り返しの途中で切らない語を「 · 」でつなぐ */
export function Details({ parts }: { parts: (string | false | null)[] }) {
  return parts.filter(Boolean).map((part, index, all): ReactNode => {
    const more = index < all.length - 1;
    return <span key={index}><span className="dl-nowrap">{part}{more && ' ·'}</span>{more && ' '}</span>;
  });
}
