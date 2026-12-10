import { useId, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { appLocation } from '../../../computer-settings.mjs';
import { Button } from '../../components/Button';
import { useShownMotion } from '../../components/useShownMotion';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';

const forbidden = ['terminal', 'password', 'security', 'system', 'agent'];

export function ComputerSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['computer']; t: Translate }) {
  const { computer, capabilities } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [error, setError] = useState('');
  const allowedTitle = useId();
  const enabledControl = useId();
  const allowAllControl = useId();
  const supported = capabilities?.computerUse?.supported !== false;
  const body = useShownMotion<HTMLDivElement>(supported && computer.enabled);
  const { value: keys, refresh } = useDeviceSettingsPage(source, () => source.listKeys().catch(() => null), supported);
  const save: typeof source.save = change => {
    setError('');
    return source.save(change).catch(err => setError(err.message));
  };
  const enabled = t('settings.computer.enable');
  const allowAll = t('settings.computer.allowAll');
  const forbiddenTitle = t('settings.computer.forbiddenTitle');
  return <>
    <div className="rm-switch cu-switch"><label className="rm-switch-label" htmlFor={enabledControl}>{enabled}</label>
      <Button id={enabledControl} className="cx-sw" role="switch" aria-label={enabled} aria-checked={computer.enabled}
        disabled={!supported} onClick={() => void save(value => ({ ...value, enabled: !computer.enabled }))} />
    </div>
    {supported ? <p className="rm-state">{t('settings.computer.enableNote')}</p>
      // i18n-dynamic: settings.computer.unsupported.
      : <p className="rm-state rm-strong cu-unsupported" role="status">{t(`settings.computer.unsupported.${capabilities?.computerUse?.reason ?? 'desktop'}`)}</p>}
    <div className="cu-body" ref={body}>
      <div className="rm-switch cu-switch"><label className="rm-switch-label" htmlFor={allowAllControl}>{allowAll}</label>
        <Button id={allowAllControl} className="cx-sw" role="switch" aria-label={allowAll} aria-checked={computer.allowAllApps}
          onClick={() => void save(value => ({ ...value, allowAllApps: !computer.allowAllApps }))} />
      </div>
      <p className="rm-state">{t('settings.computer.allowAllNote')}</p>
      <p className="rm-state">{t('settings.computer.antigravity')}</p>
      <h4 className="cu-h" id={allowedTitle}>{t('settings.computer.allowedTitle')}
        {computer.allowAllApps && <span className="cu-tag">{t('settings.computer.allowedAll')}</span>}
      </h4>
      <div className={computer.allowAllApps ? 'cu-apps dim' : 'cu-apps'} role="list" aria-labelledby={allowedTitle} aria-disabled={computer.allowAllApps}>
        {!computer.alwaysAllowed.length && <div className="cu-empty">{t('settings.computer.empty')}</div>}
        {computer.alwaysAllowed.map(row => <div className="cu-app" key={row.id} role="listitem">
          <svg className="cu-appic" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M1.5 5.5h13" /></svg>
          <span className="cu-app-name">{row.name}</span>
          <span className="cu-app-path" title={appLocation(row)}>{appLocation(row)}</span>
          <Button className="btn" aria-label={t('settings.computer.removeApp', { name: row.name })}
            disabled={computer.allowAllApps} onClick={() => void save(value => ({
              ...value, alwaysAllowed: value.alwaysAllowed.filter(app => app.id !== row.id),
            }))}>{t('settings.computer.remove')}</Button>
        </div>)}
      </div>
      <details className="cu-deny">
        <summary>{forbiddenTitle}</summary>
        <div className="cu-deny-rows" role="table" aria-label={forbiddenTitle}>
          {forbidden.map(kind => <div className="cu-deny-row" role="row" key={kind}>
            {/* i18n-dynamic: settings.computer.forbidden. */}
            <span className="cu-deny-name" role="rowheader">{t(`settings.computer.forbidden.${kind}.name`)}</span>
            <span className="cu-deny-apps" role="cell">{t(`settings.computer.forbidden.${kind}.apps`)}</span>
          </div>)}
        </div>
      </details>
      <OpenRouterSettings source={source} t={t} keys={keys ?? null} refresh={refresh} />
    </div>
    <p className="rm-state rm-strong" role="status">{error && t('settings.computer.saveFailed', { error })}</p>
  </>;
}
