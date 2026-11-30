import type { SettingsEntry, Translate } from './types';
import type { createInputSettings, createNotificationSettings } from '../data/desktop-settings.mjs';

export interface DesktopSettingsSources {
  input?: ReturnType<typeof createInputSettings>;
  notifications?: ReturnType<typeof createNotificationSettings>;
}

export function desktopSettingsEntries(sources: DesktopSettingsSources, t: Translate): SettingsEntry[] {
  const entries: SettingsEntry[] = [];
  const { input, notifications } = sources;
  if (input) entries.push({
    id: 'input', group: 'application', get label() { return t('settings.nav.input'); },
    loadBody: async () => {
      const { InputSettings } = await import('./settings/InputSettings');
      return () => <InputSettings source={input} t={t} />;
    },
  });
  if (notifications) entries.push({
    id: 'notify', group: 'application', get label() { return t('settings.nav.notify'); },
    loadBody: async () => {
      const { NotificationSettings } = await import('./settings/NotificationSettings');
      return () => <NotificationSettings source={notifications} t={t} />;
    },
  });
  return entries;
}
