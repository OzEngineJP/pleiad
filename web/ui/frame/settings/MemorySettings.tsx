import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import type { Translate } from '../types';

export interface MemorySettingsSource {
  /** この PC 全体の bot の電源（設定 › 一般） */
  power: ReturnType<typeof createDeviceSettings>['general'];
}

/** 設定 › 一般 › この PC の節の行。この PC 全体で bot を使うかの電源。bot ごとの記憶の整理は bot のページが持つ */
export function MemorySettings({ source, t }: { source: MemorySettingsSource; t: Translate }) {
  const { power } = source;
  const { botEnabled } = useSyncExternalStore(power.subscribe, power.getSnapshot);
  const { stopped, revision } = useSettingChanges();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void power.refreshBot(); }, [power, stopped, revision]);

  async function change(enabled: boolean) {
    setBusy(true);
    setError('');
    try { await power.setBot(enabled); }
    catch (e) { if (!(e as { settingFailed?: boolean }).settingFailed) setError(String((e as Error).message)); }
    finally { setBusy(false); }
  }

  return <>
    <SettingRow item="botEnabled" label={t('settings.memory.botEnabled')}
      toggle={{ checked: botEnabled === true, disabled: busy || typeof botEnabled !== 'boolean', onChange: next => void change(next) }} />
    {error && <p className="setting-error" role="alert">{error}</p>}
  </>;
}
