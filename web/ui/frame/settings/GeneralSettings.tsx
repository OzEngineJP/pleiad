import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { loginItemView } from '../../../login-item-view.mjs';
import { Button } from '../../components/Button';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';
import './remote-settings.css';

/** 設定 › ホストと端末 › この PC。スリープ・ログイン時の起動はデスクトップ版だけ（常駐できるとき）、bot を使うかはどの画面にも出す */
export function GeneralSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['general']; t: Translate }) {
  const { resident, login, botEnabled } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void source.refreshLogin(); void source.refreshBot(); }, [source]);
  const view = loginItemView(login);

  async function change(save: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await save(); }
    catch (error) { setError(String((error as Error).message)); }
    finally { setBusy(false); }
  }
  const launch = t('settings.updates.resident.launchAtLogin');
  const sleep = t('settings.updates.resident.sleep');
  const bots = t('settings.memory.botEnabled');
  return <section className="hs-section">
    {resident?.available && <SettingRow label={sleep}>
      <div className="seg sec" role="group" aria-label={sleep}>
        {(['working', 'off'] as const).map(value => <Button key={value} className={resident.sleep === value ? 'on' : undefined}
          aria-pressed={resident.sleep === value} disabled={busy}
          onClick={() => { if (resident.sleep !== value) void change(() => source.saveResident({ sleep: value })); }}>
          {value === 'working' ? t('settings.updates.resident.sleepWorking') : t('settings.updates.resident.sleepOff')}
        </Button>)}
      </div>
    </SettingRow>}
    {resident?.available && view.visible && <SettingRow label={launch}
      description={view.blocked
        ? (source.platform === 'darwin' ? t('settings.updates.resident.launchAtLoginBlockedMac') : t('settings.updates.resident.launchAtLoginBlockedWin'))
        : t('settings.updates.resident.launchAtLoginNote')}
      toggle={{ checked: view.checked, disabled: busy, onChange: () => void change(() => source.setLogin(!view.checked)) }} />}
    <SettingRow label={bots}
      toggle={{ checked: botEnabled === true, disabled: busy || typeof botEnabled !== 'boolean', onChange: () => void change(() => source.setBot(botEnabled !== true)) }} />
    {error && <p className="mp-state" role="alert">{error}</p>}
  </section>;
}
