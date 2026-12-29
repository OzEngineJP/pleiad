import { SettingSection } from '../../patterns/SettingSection';
import { Button } from '../../components/Button';
import { PlusIcon } from '../icons';
import { PlusPageContext } from './plus-page';
import { useContext, useEffect, useSyncExternalStore } from 'react';
import { lastSentText, phoneState } from '../../../notify-settings.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { useShows } from '../../patterns/useShows';
import type { createNotificationSettings } from '../../data/desktop-settings.mjs';
import type { Translate } from '../types';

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
  const page = useContext(PlusPageContext);
  const add = shows('notify.addPhone') && page && <Button className="btn nf-add" onClick={() => page.openSettings('remote')}>
    <PlusIcon />{t('settings.notify.phone.add')}
  </Button>;
  function toggle(key: 'done' | 'reply' | 'failed', label: string) {
    return { name: t('settings.notify.pc.switch', { label }), checked: pc?.[key] !== false, disabled: saving || !pc,
      onChange: (next: boolean) => void source.changePc(key, next) };
  }
  return <>
    <SettingSection item="notify.events" title={t('settings.notify.pc.title')} help={t('settings.notify.pc.viewing')}>
      <SettingRow item="notify.events" saveKey="done" label={t('settings.notify.pc.done')} toggle={toggle('done', t('settings.notify.pc.done'))} />
      <SettingRow item="notify.events" saveKey="reply" label={t('settings.notify.pc.reply')} toggle={toggle('reply', t('settings.notify.pc.reply'))} />
      <SettingRow item="notify.events" saveKey="failed" label={t('settings.notify.pc.failed')} toggle={toggle('failed', t('settings.notify.pc.failed'))} />
    </SettingSection>
    {(devices.length > 0 || shows('notify.addPhone')) && <SettingSection item="notify.phones" title={t('settings.notify.phone.title')} actions={add}>
      {!stopped && devices.length > 0 && status?.relayConnected === false && <p className="setting-error" role="alert">{t('settings.notify.phone.noRelay')}</p>}
      {devices.length ? devices.map(device => {
        const state = phoneState(device);
        const name = device.name || t('settings.remote.devices.unnamed');
        const description = [state.hint, lastSentText(device.notify?.lastSentAt)].filter(Boolean).join(' · ');
        return <SettingRow item="notify.phones" saveKey={device.id} unlisted key={device.id} label={name} description={description}
          toggle={{ name: t('settings.notify.phone.switch', { name }), checked: state.on, disabled: saving || !state.switchable,
            onChange: next => void source.changeDevice(device.id, !next) }} />;
      }) : status && <p className="setting-note">{t('settings.notify.phone.empty')}</p>}
    </SettingSection>}
    {error && <p className="setting-error" role="alert">{error}</p>}
  </>;
}
