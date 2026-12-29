import { SettingSection } from '../../patterns/SettingSection';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { loginItemView } from '../../../login-item-view.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';

export function GeneralSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['general']; t: Translate }) {
  const { resident, login } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void source.refreshLogin(); }, [source]);
  const view = loginItemView(login);

  async function change(save: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await save(); }
    catch (error) { setError(String((error as Error).message)); }
    finally { setBusy(false); }
  }
  if (!resident?.available) return null;
  return <SettingSection title={t('settings.notify.pc.title')}>
    {view.visible && <SettingRow item="launchAtLogin" label={t('settings.updates.resident.launchAtLogin')}
      help={t('settings.updates.resident.launchAtLoginNote')}
      description={view.blocked
        ? (source.platform === 'darwin' ? t('settings.updates.resident.launchAtLoginBlockedMac') : t('settings.updates.resident.launchAtLoginBlockedWin'))
        : undefined}
      toggle={{ checked: view.checked, disabled: busy, onChange: () => void change(() => source.setLogin(!view.checked)) }} />}
    <SettingRow item="general.sleep" label={t('settings.updates.resident.sleep')}
      toggle={{ checked: resident.sleep === 'working', disabled: busy,
        onChange: () => void change(() => source.saveResident({ sleep: resident.sleep === 'working' ? 'off' : 'working' })) }} />
    {error && <p className="mp-state" role="alert">{error}</p>}
  </SettingSection>;
}
