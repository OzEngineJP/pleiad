import type { ReactNode } from 'react';
import { fmt, t } from '../../i18n.mjs';
import { cloudIcon, linkIcon, replyIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { DeviceIcon } from '../frame/settings/DeviceIcon';
import { GearIcon, PagesIcon, SettingsIcon } from '../frame/icons';
import { formatJaSpacing, SettingRow } from '../patterns/SettingRow';
import type { DataLocation } from './location';
import type { Contents, DataLocationState, Place, ServiceSetup } from './model';

/** 差し込んだ名前が英字の時だけ、日本語との間を空ける（保存先は Pleiad Plus に…・保存先は自分のサーバーに…） */
export const spaced = (text: string) => formatJaSpacing(text.replace(/(は|を)([!-~])/g, '$1 $2'));

/** 行や題に単独で出す名前 */
export function placeName(place: Place) {
  if (place.kind === 'plus') return t('settings.remote.groups.plus');
  return place.kind === 'this-pc' ? t('dataLocation.place.thisPc') : place.name;
}
/** 文の中に差し込む名前（英語では this PC と小さく始まる） */
export const nameInText = (place: Place) => place.kind === 'this-pc' ? t('dataLocation.place.thisPcInText') : placeName(place);
export const dayText = (day: string | null) => day ? fmt.dateTime(day, { month: 'long', day: 'numeric' }) : '';

export function sizeText({ sessions, pages }: Contents) {
  const values = { sessions: fmt.number(sessions), pages: fmt.number(pages) };
  return pages ? t('dataLocation.contents.size', values) : t('dataLocation.contents.sizeSessions', values);
}

export function PlaceIcon({ place }: { place: Place }) {
  return <DeviceIcon name={{ 'this-pc': 'monitor', pc: 'laptop', server: 'server', plus: 'plus' }[place.kind]} />;
}

const HASH_PATH = 'M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16';
export function ContentIcon({ name }: { name: keyof Contents | 'cloud' | 'link' | 'settings' }) {
  switch (name) {
    case 'sessions': return <Glyph markup={replyIcon} />;
    case 'channels': return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={HASH_PATH} /></svg>;
    case 'bots': return <SettingsIcon name="setup" />;
    case 'pages': return <PagesIcon />;
    case 'cloud': return <Glyph markup={cloudIcon} />;
    case 'link': return <Glyph markup={linkIcon} />;
    case 'settings': return <GearIcon />;
  }
}

/** 再設定が要る外部サービスの 1 行。設定と、終わった窓で同じ物を使う */
export function ServiceRow({ service, location }: { service: ServiceSetup; location: DataLocation }) {
  const { id, name, status } = service;
  return <SettingRow icon={<ContentIcon name="link" />} label={name}
    status={status === 'done' ? <span className="dl-done">{t('dataLocation.row.connected')}</span> : undefined}>
    {status !== 'done' && <Button className="btn" disabled={status === 'connecting'} onClick={() => location.actions.connectService(id)}
      aria-label={status === 'connecting' ? undefined : spaced(t('dataLocation.action.connectNamed', { name }))}>
      {status === 'connecting' ? t('dataLocation.action.connecting') : t('dataLocation.action.connect')}
    </Button>}
  </SettingRow>;
}

/** ［今すぐ確かめる］。確かめている間は押せない */
export function CheckButton({ location, state }: { location: DataLocation; state: DataLocationState }) {
  const checking = state.current.link === 'checking';
  return <Button className="btn" disabled={checking} onClick={() => location.actions.check()}>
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
