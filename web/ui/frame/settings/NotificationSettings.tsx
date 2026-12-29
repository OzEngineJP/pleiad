import { useEffect, useSyncExternalStore } from 'react';
import { lastSentText, phoneState } from '../../../notify-settings.mjs';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingRow } from '../../patterns/SettingRow';
import { useShows } from '../../patterns/useShows';
import type { createNotificationSettings } from '../../data/desktop-settings.mjs';
import type { Translate } from '../types';

// i18n-dynamic: settings.notify.pc.
const pcKeys = ['done', 'reply', 'failed'] as const;

export function NotificationSettings({ source, t }: {
  source: ReturnType<typeof createNotificationSettings>;
  t: Translate;
}) {
  const { revision, stopped } = useSettingChanges();
  const shows = useShows();
  const { status, saving, error } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  useEffect(() => { void source.refresh(); }, [source, revision]);
  const pc = status?.pc;
  const devices = status?.devices ?? [];
  return <>
    <section className="nf-section nf-pc">
      <h4>{t('settings.notify.pc.title')}</h4>
      <div className="nf-card">{pcKeys.map(key => {
        const label = t(`settings.notify.pc.${key}`);
        return <SettingRow item="notify.events" saveKey={key} key={key} className="nf-row" label={label}
          toggle={{ name: t('settings.notify.pc.switch', { label }), checked: pc?.[key] !== false, disabled: saving || !pc,
            onChange: next => { void source.changePc(key, next); } }} />;
      })}</div>
      <small className="nf-note">{t('settings.notify.pc.viewing')}</small>
    </section>
    {(devices.length > 0 || shows('notify.addPhone')) && <section className="nf-section nf-phones">
      <h4>{t('settings.notify.phone.title')}</h4>
      {devices.length ? <div className="nf-card">{devices.map(device => {
        const state = phoneState(device);
        const name = device.name || t('settings.remote.devices.unnamed');
        const description = [lastSentText(device.notify?.lastSentAt), state.hint].filter(Boolean).join(' · ');
        return <SettingRow item="notify.phones" saveKey={device.id} key={device.id} className="nf-row" label={name}
          description={description}
          toggle={{ name: t('settings.notify.phone.switch', { name }), checked: state.on, disabled: saving || !state.switchable,
            onChange: next => { void source.changeDevice(device.id, !next); } }}
          status={<span className={state.on ? 'nf-state nf-on' : 'nf-state'}>
            {state.on ? t('settings.notify.phone.on') : t('settings.notify.phone.off')}
          </span>} />;
      })}</div> : <p className="mp-note">{t('settings.notify.phone.empty')}</p>}
      {!stopped && devices.length > 0 && status?.relayConnected === false && <small className="nf-note">{t('settings.notify.phone.noRelay')}</small>}
    </section>}
    <p className="mp-state" role="status">{error}</p>
  </>;
}
