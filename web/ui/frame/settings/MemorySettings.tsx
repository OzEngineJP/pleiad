import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';

export interface MemorySettingsSource {
  /** この PC 全体の bot の電源（設定 › ホストと端末 › bot） */
  power: ReturnType<typeof createDeviceSettings>['general'];
}

/** 設定 › ホストと端末 › bot。この PC 全体で bot を使うかの電源。bot ごとの記憶の整理は bot のページが持つ */
export function MemorySettings({ source, t }: { source: MemorySettingsSource; t: Translate }) {
  const { power } = source;
  const { botEnabled } = useSyncExternalStore(power.subscribe, power.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void power.refreshBot(); }, [power]);

  async function change(enabled: boolean) {
    setBusy(true);
    setError('');
    try { await power.setBot(enabled); }
    catch (e) { setError(String((e as Error).message)); }
    finally { setBusy(false); }
  }

  return <section className="hs-section">
    <SettingRow item="botEnabled" label={t('settings.memory.botEnabled')}
      toggle={{ checked: botEnabled === true, disabled: busy || typeof botEnabled !== 'boolean', onChange: () => void change(botEnabled !== true) }} />
    {error && <p className="mp-state" role="alert">{error}</p>}
  </section>;
}
