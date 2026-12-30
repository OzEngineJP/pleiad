import { useHostView, usePermissionConfirmation } from '../SettingsHost';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { appLocation } from '../../../computer-settings.mjs';
import { DEFAULT_COMPUTER_USE, computerAppRow } from '../../../computer-prefs.mjs';
import { closeIcon, plusIcon } from '../../../icons.mjs';
import { computerAccessFlags, computerAccessOf } from '../../../operation-access.mjs';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { Input, Select } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow } from '../../patterns/SettingRow';
import { SettingSection } from '../../patterns/SettingSection';
import { useShows } from '../../patterns/useShows';
import type { Translate } from '../types';
import { ScreenAiSettings, useDeviceSettingsPage } from './OpenRouterSettings';
import './operation-access.css';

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
  const host = useHostView();
  const { confirm, dialog } = usePermissionConfirmation();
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
    confirm(access === 'off' || nextAccess === 'always', () => void save(value => ({ ...value, ...flags })));
  };

  const access = computerAccessOf(computer);
  const accessCustom = access !== DEFAULT_COMPUTER_ACCESS;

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

  // クラウドのホストには操作する画面が無いので、節ごと出さない（許可したアプリ・画面の待ち方も）
  if (!shows('computerUse')) return null;

  return <>
    {dialog}
    <SettingSection>
      <SettingRow item="computerUse" wide label={t('settings.computer.access')} help={t('settings.computer.accessHelp')}
        // 使えない PC では理由を、使えるときは確認なしで動くエージェントの注意を、名前の下に出す
        // i18n-dynamic: settings.computer.unsupported.
        description={!supported ? <span role="status">{t(`settings.computer.unsupported.${capabilities?.computerUse?.reason ?? 'desktop'}`)}</span>
          : access !== 'off' ? t('settings.computer.antigravity') : undefined}
        strong={!supported} locked={!supported}
        reset={accessCustom && supported ? {
          onReset: () => saveAccess(DEFAULT_COMPUTER_ACCESS),
          targetValue: t(`settings.accessLevel.${DEFAULT_COMPUTER_ACCESS}`),
        } : undefined}>
        <Select className="oa-select" aria-label={t('settings.computer.access')} value={access} disabled={!supported}
          onChange={event => saveAccess(event.currentTarget.value)}>
          {(['always', 'ask', 'off'] as const).map(level => <option key={level} value={level}>{t(`settings.accessLevel.${level}`)}</option>)}
        </Select>
      </SettingRow>
      {supported && access !== 'off' && <>
        {access === 'ask' && <div className="oa-sub">
          <div className="oa-subbar">
            <h4 className="oa-subhead" id={allowedTitle} data-setting-label={t('settings.computer.allowedTitle')}>{t('settings.computer.allowedTitle')}</h4>
            {shows('computer.addApp') && <Button ref={addAppOpener} className="btn oa-add" onClick={() => setAddAppOpen(true)}>
              <Glyph markup={plusIcon} />{t('settings.operationAccess.addApp')}
            </Button>}
          </div>
          {!shows('computer.addApp') && <p className="setting-note">{t('settingsHost.app', { name: host.name ?? '' })}</p>}
          {!computer.alwaysAllowed.length && <p className="oa-lead">{t('settings.computer.empty')}</p>}
          <div role="list" aria-labelledby={allowedTitle}>
            {computer.alwaysAllowed.map(row => {
              const remove = t('settings.computer.removeApp', { name: row.name });
              return <div className="oa-ent" key={row.id} role="listitem">
                <svg className="oa-app-ic" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M1.5 5.5h13" /></svg>
                <span className="oa-name">{row.name}<code className="oa-path">{appLocation(row)}</code></span>
                <div className="oa-acts"><Button className="btn btn-icon oa-remove" aria-label={remove} title={remove}
                  onClick={() => void save(value => ({
                    ...value, alwaysAllowed: value.alwaysAllowed.filter(app => app.id !== row.id),
                  }))}><Glyph markup={closeIcon} /></Button></div>
              </div>;
            })}
          </div>
        </div>}
        <ScreenAiSettings source={source} t={t} keys={keys ?? null} refresh={refresh} />
      </>}
    </SettingSection>
    {addAppOpen && <ConfirmDialog
      title={t('settings.operationAccess.addApp')}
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
