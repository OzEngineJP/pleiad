import { useHostView } from '../SettingsHost';
import { SettingSection } from '../../patterns/SettingSection';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { loginItemView } from '../../../login-item-view.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';

/** 設定 › 一般 › この PC。起動とスリープはデスクトップ版だけ（常駐できるとき）。children は同じ節に続ける行（bot の電源） */
export function GeneralSettings({ source, t, children }: { source: ReturnType<typeof createDeviceSettings>['general']; t: Translate; children?: ReactNode }) {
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
  const host = useHostView();
  if (!resident?.available && !children && !host.button) return null;
  return <SettingSection title={t('settings.notify.pc.title')} heading={host.button}>
    {host.status}
    {!host.remote && <>
      {resident?.available && view.visible && <SettingRow item="launchAtLogin" label={t('settings.updates.resident.launchAtLogin')}
        help={t('settings.updates.resident.launchAtLoginNote')}
        description={view.blocked
          ? (source.platform === 'darwin' ? t('settings.updates.resident.launchAtLoginBlockedMac') : t('settings.updates.resident.launchAtLoginBlockedWin'))
          : undefined}
        strong={view.blocked}
        toggle={{ checked: view.checked, disabled: busy, onChange: () => void change(() => source.setLogin(!view.checked)) }} />}
      {resident?.available && <SettingRow item="general.sleep" label={t('settings.updates.resident.sleep')}
        toggle={{ checked: resident.sleep === 'working', disabled: busy,
          onChange: () => void change(() => source.saveResident({ sleep: resident.sleep === 'working' ? 'off' : 'working' })) }} />}
      {error && <p className="setting-error" role="alert">{error}</p>}
    </>}
    {host.frozen ? <div inert>{children}</div> : children}
  </SettingSection>;
}
