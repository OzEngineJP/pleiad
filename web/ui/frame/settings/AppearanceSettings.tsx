import { useState, useSyncExternalStore } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { languageName, lang as uiLanguage } from '../../../i18n.mjs';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

export function AppearanceSettings({ source, t }: { source: ReturnType<typeof createDeviceSettings>['appearance']; t: Translate }) {
  const { theme, locale } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [error, setError] = useState('');
  const themes = [
    ['auto', t('settings.appearance.theme.auto')],
    ['light', t('settings.appearance.theme.light')],
    ['dark', t('settings.appearance.theme.dark')],
  ] as const;
  return <>
    <p>{t('settings.appearance.theme.description')}</p>
    <div className="seg sec">
      {themes.map(([value, label]) => <Button key={value} className={theme === value ? 'on' : undefined} data-theme={value}
        aria-pressed={theme === value} onClick={() => source.setTheme(value)}>{label}</Button>)}
    </div>
    <h3>{t('settings.appearance.language.title')}</h3>
    <p>{t('settings.appearance.language.description')}</p>
    <div className="seg sec" role="group" aria-label={t('settings.appearance.language.title')}>
      {(['auto', 'ja', 'en'] as const).map(value => <Button key={value} className={locale.setting === value ? 'on' : ''}
        data-locale={value} aria-pressed={locale.setting === value} onClick={() => {
          if (value === locale.setting) return;
          setError('');
          void source.setLanguage(value).catch(error => setError(error.message));
        }}>{value !== 'auto' ? languageName(value) : locale.setting === 'auto'
          ? t('settings.appearance.language.autoResolved', { lang: languageName(locale.lang) })
          : t('settings.appearance.language.auto')}</Button>)}
    </div>
    <p className="locale-now" role="status" aria-live="polite">{error
      ? t('settings.appearance.language.saveFailed', { error })
      : t('settings.appearance.language.current', { lang: languageName(uiLanguage) })}</p>
  </>;
}
