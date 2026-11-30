import { useEffect, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { loginItemView } from '../../../login-item-view.mjs';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

export function GeneralSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['general']; t: Translate }) {
  const { resident, login } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void source.refreshLogin(); }, [source]);
  const view = loginItemView(login);
  if (!resident?.available) return null;

  async function change(save: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await save(); }
    catch (error) { setError(String((error as Error).message)); }
    finally { setBusy(false); }
  }
  const keepRunning = t('settings.updates.resident.keepRunning');
  const launch = t('settings.updates.resident.launchAtLogin');
  const sleep = t('settings.updates.resident.sleep');
  return <div id="residentSettings">
    <div className="rm-gh">{t('settings.updates.resident.title')}</div>
    <div className="rm-mrow"><span className="rm-lbl">{keepRunning}</span>
      <Button className="cx-sw" role="switch" aria-label={keepRunning} aria-checked={resident.keepRunning} disabled={busy}
        onClick={() => void change(() => source.saveResident({ keepRunning: !resident.keepRunning }))} />
    </div>
    {view.visible && <>
      <div className="rm-mrow"><span className="rm-lbl">{launch}</span>
        <Button className="cx-sw" role="switch" aria-label={launch} aria-checked={view.checked} disabled={busy}
          onClick={() => void change(() => source.setLogin(!view.checked))} />
      </div>
      {view.blocked && <p className="rm-weak rm-note-row">{source.platform === 'darwin'
        ? t('settings.updates.resident.launchAtLoginBlockedMac') : t('settings.updates.resident.launchAtLoginBlockedWin')}</p>}
    </>}
    <div className="rm-mrow rm-wrap"><span className="rm-lbl">{sleep}</span>
      <div className="seg rm-seg" role="group" aria-label={sleep}>
        {(['working', 'off'] as const).map(value => <Button key={value} className={resident.sleep === value ? 'btn on' : 'btn'}
          aria-pressed={resident.sleep === value} disabled={busy}
          onClick={() => { if (resident.sleep !== value) void change(() => source.saveResident({ sleep: value })); }}>
          {value === 'working' ? t('settings.updates.resident.sleepWorking') : t('settings.updates.resident.sleepOff')}
        </Button>)}
      </div>
    </div>
    {error && <p className="rm-err" role="alert">{error}</p>}
  </div>;
}
