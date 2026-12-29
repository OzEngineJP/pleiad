import { useId, useRef, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { appLocation } from '../../../computer-settings.mjs';
import { DEFAULT_COMPUTER_USE, computerAppRow } from '../../../computer-prefs.mjs';
import { computerAccessFlags, computerAccessOf } from '../../../operation-access.mjs';
import { Button } from '../../components/Button';
import { Input, Select } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow } from '../../patterns/SettingRow';
import { useShows } from '../../patterns/useShows';
import type { Translate } from '../types';
import { OpenRouterSettings, useDeviceSettingsPage } from './OpenRouterSettings';
import './operation-access.css';

const forbidden = ['terminal', 'password', 'security', 'system', 'agent'];
const DEFAULT_COMPUTER_ACCESS = computerAccessOf(DEFAULT_COMPUTER_USE);

function buildComputerAppRow(rawName: string, rawLocation: string) {
  const name = rawName.trim();
  const location = rawLocation.trim();
  if (!name || !location) return null;
  let candidate: { id: string; kind: string; name: string; path?: string };
  if (/^aumid:\S/i.test(location)) {
    candidate = { id: `aumid:${location.slice(6)}`, kind: 'aumid', name };
  } else if (/^bundle:\S/i.test(location)) {
    candidate = { id: `bundle:${location.slice(7)}`, kind: 'bundle', name };
  } else if (/^exe:\S/i.test(location)) {
    const path = location.slice(4);
    candidate = { id: `exe:${path.replace(/\\/g, '/').toLowerCase()}`, kind: 'exe', name, path };
  } else if (location.includes('!') && !/[\\/]/.test(location)) {
    candidate = { id: `aumid:${location}`, kind: 'aumid', name };
  } else {
    candidate = { id: `exe:${location.replace(/\\/g, '/').toLowerCase()}`, kind: 'exe', name, path: location };
  }
  return computerAppRow(candidate);
}

export function ComputerSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['computer']; t: Translate }) {
  const shows = useShows();
  const { computer, capabilities } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [error, setError] = useState('');
  const [addAppOpen, setAddAppOpen] = useState(false);
  const [appName, setAppName] = useState('');
  const [appPath, setAppPath] = useState('');
  const [appError, setAppError] = useState('');
  const addAppOpener = useRef<HTMLButtonElement>(null);
  const appNameRef = useRef<HTMLInputElement>(null);
  const allowedTitle = useId();
  const supported = capabilities?.computerUse?.supported !== false;
  const { value: keys, refresh } = useDeviceSettingsPage(source, () => source.listKeys().catch(() => null), supported);

  const save: typeof source.save = change => {
    setError('');
    return source.save(change).catch(err => setError(err.message));
  };

  const saveAccess = (nextAccess: string) => {
    const flags = computerAccessFlags(nextAccess);
    if (!flags) return;
    void save(value => ({ ...value, ...flags }));
  };

  const access = computerAccessOf(computer);
  const accessCustom = access !== DEFAULT_COMPUTER_ACCESS;
  const hostSource = accessCustom
    ? { kind: 'local' as const, scopeName: t('pattern.scope.host') }
    : { kind: 'default' as const };
  const forbiddenTitle = t('settings.computer.forbiddenTitle');

  const closeAddApp = () => {
    setAddAppOpen(false);
    setAppName('');
    setAppPath('');
    setAppError('');
  };

  const confirmAddApp = () => {
    const row = buildComputerAppRow(appName, appPath);
    if (!row) {
      setAppError(t('settings.operationAccess.appInvalid'));
      return;
    }
    void save(value => ({
      ...value,
      alwaysAllowed: [...value.alwaysAllowed.filter(app => app.id !== row.id), row],
    }));
    closeAddApp();
  };

  // クラウドのホストには操作する画面が無いので、節ごと出さない（許可したアプリ・操作できないアプリ・待機判定のキーも）
  if (!shows('computerUse')) return null;

  return <>
    <div className="oa-rows oa-computer">
      <SettingRow item="computerUse" label={t('settings.computer.access')}
        source={hostSource}
        locked={!supported}
        reset={accessCustom && supported ? {
          onReset: () => saveAccess(DEFAULT_COMPUTER_ACCESS),
          targetValue: t(`settings.accessLevel.${DEFAULT_COMPUTER_ACCESS}`),
        } : undefined}>
        <Select className="oa-access" aria-label={t('settings.computer.access')} value={access} disabled={!supported}
          onChange={event => saveAccess(event.currentTarget.value)}>
          {(['always', 'ask', 'off'] as const).map(level => <option key={level} value={level}>{t(`settings.accessLevel.${level}`)}</option>)}
        </Select>
      </SettingRow>
      {!supported && <p className="rm-state rm-strong cu-unsupported" role="status">
        {/* i18n-dynamic: settings.computer.unsupported. */}
        {t(`settings.computer.unsupported.${capabilities?.computerUse?.reason ?? 'desktop'}`)}
      </p>}
      {supported && access !== 'off' && <>
        {access === 'ask' && <div className="oa-allow">
          <div className="oa-subbar">
            <h4 className="oa-subhead" id={allowedTitle}>{t('settings.computer.allowedTitle')}</h4>
            <Button ref={addAppOpener} className="linkbtn oa-sub-action" onClick={() => setAddAppOpen(true)}>
              {t('settings.operationAccess.addApp')}
            </Button>
          </div>
          <div className="oa-allow-rows" role="list" aria-labelledby={allowedTitle}>
            {!computer.alwaysAllowed.length && <div className="oa-empty">{t('settings.computer.empty')}</div>}
            {computer.alwaysAllowed.map(row => <div className="oa-site-row oa-app-row" key={row.id} role="listitem">
              <svg className="cu-appic" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M1.5 5.5h13" /></svg>
              <span className="oa-app-name">{row.name}</span>
              <span className="cu-app-path oa-app-path" title={appLocation(row)}>{appLocation(row)}</span>
              <Button className="btn btn-quiet oa-remove-btn" aria-label={t('settings.computer.removeApp', { name: row.name })}
                onClick={() => void save(value => ({
                  ...value, alwaysAllowed: value.alwaysAllowed.filter(app => app.id !== row.id),
                }))}>{t('settings.computer.remove')}</Button>
            </div>)}
          </div>
        </div>}
        <p className="rm-state">{t('settings.computer.antigravity')}</p>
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
      </>}
    </div>
    {addAppOpen && <ConfirmDialog
      title={t('settings.operationAccess.addAppTitle')}
      confirmLabel={t('settings.operationAccess.add')}
      confirmDisabled={!appName.trim() || !appPath.trim()}
      opener={() => addAppOpener.current}
      initialFocus={appNameRef}
      onClose={closeAddApp}
      onConfirm={confirmAddApp}
      error={appError || undefined}>
      <label className="confirm-dialog-field">
        <span>{t('settings.operationAccess.appName')}</span>
        <Input ref={appNameRef} value={appName} maxLength={200} required
          onChange={event => { setAppName(event.currentTarget.value); setAppError(''); }} />
      </label>
      <label className="confirm-dialog-field">
        <span>{t('settings.operationAccess.appLocation')}</span>
        <Input value={appPath} maxLength={1000} required
          onChange={event => { setAppPath(event.currentTarget.value); setAppError(''); }} />
      </label>
    </ConfirmDialog>}
    {error && <p className="oa-error" role="status">{t('settings.computer.saveFailed', { error })}</p>}
  </>;
}
