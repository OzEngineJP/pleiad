import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import { DelayedWait } from '../../components/DelayedWait';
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
  const { botEnabled, botReadFailed } = useSyncExternalStore(power.subscribe, power.getSnapshot);
  const { jobs, stopped, revision } = useSettingChanges();
  // 読めるまではスイッチを出さない（オフと同じ見た目にしない）。保存を待つ値があれば、それは出せる
  const known = typeof botEnabled === 'boolean' || jobs.some(job => job.row === 'botEnabled' && !job.error && typeof job.value === 'boolean');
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
      toggle={known ? { checked: botEnabled === true, disabled: busy, onChange: next => void change(next) } : undefined}
      status={!known && !botReadFailed ? <DelayedWait as="span" label={t('pending.loading')}><span className="rm-skel cx-sw-wait" /></DelayedWait> : undefined} />
    {!known && botReadFailed && <p className="rm-state rm-strong" role="alert">{t('settings.plus.loadFailed')} <Button className="btn btn-quiet"
      onClick={() => void power.refreshBot()}>{t('stopped.retry')}</Button></p>}
    {error && <p className="setting-error" role="alert">{error}</p>}
  </>;
}
