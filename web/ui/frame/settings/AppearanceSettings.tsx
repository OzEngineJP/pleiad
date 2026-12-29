import { useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { languageName } from '../../../i18n.mjs';
import { SaveResult, useSettingChanges } from '../../patterns/SettingSave';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

export function AppearanceSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['appearance']; t: Translate }) {
  const { theme, locale } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [error, setError] = useState('');
  const job = useSettingChanges().jobs.find(item => item.row === 'locale');
  const selected = job?.value ?? locale.setting;
  const themes = [
    ['auto', t('settings.appearance.theme.auto')],
    ['light', t('settings.appearance.theme.light')],
    ['dark', t('settings.appearance.theme.dark')],
  ] as const;
  return <>
    <div className="seg sec" role="group" aria-label={t('settings.appearance.theme.title')}>
      {themes.map(([value, label]) => <Button key={value} className={theme === value ? 'on' : undefined} data-theme={value}
        aria-pressed={theme === value} onClick={() => source.setTheme(value)}>{label}</Button>)}
    </div>
    <h3>{t('settings.appearance.language.title')}</h3>
    <div className="seg sec" role="group" aria-label={t('settings.appearance.language.title')}>
      {(['auto', 'ja', 'en'] as const).map(value => <Button key={value} className={selected === value ? 'on' : ''}
        data-locale={value} aria-pressed={selected === value} onClick={() => {
          if (value === selected) return;
          setError('');
          void source.setLanguage(value).catch(error => { if (!error.settingFailed) setError(error.message); });
        }}>{job?.value === value && <SaveResult job={job} />}{value !== 'auto' ? languageName(value) : locale.setting === 'auto'
          ? t('settings.appearance.language.autoResolved', { lang: languageName(locale.lang) })
          : t('settings.appearance.language.auto')}</Button>)}
    </div>
    <p className="locale-now" role="status" aria-live="polite">{job?.error && <SaveResult job={job} />}{error && t('settings.appearance.language.saveFailed', { error })}</p>
  </>;
}
