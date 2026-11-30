import type { SettingsEntry, Translate } from './types';
import type { createInputSettings, createNotificationSettings } from '../data/desktop-settings.mjs';
import type { createDeviceSettings } from '../data/device-settings.mjs';
import type { createUpdateSettings } from '../data/update-settings.mjs';

export interface DesktopSettingsSources {
  input?: ReturnType<typeof createInputSettings>;
  notifications?: ReturnType<typeof createNotificationSettings>;
  device?: ReturnType<typeof createDeviceSettings>;
  updates?: ReturnType<typeof createUpdateSettings>;
}

export function desktopSettingsEntries(sources: DesktopSettingsSources, t: Translate): SettingsEntry[] {
  const entries: SettingsEntry[] = [];
  const { input, notifications } = sources;
  const { device, updates } = sources;
  if (device) entries.push({
    id: 'general', group: 'application', get label() { return t('settings.nav.general'); },
    get visible() { return device.general.getSnapshot().resident?.available === true; },
    loadBody: async () => {
      const { GeneralSettings } = await import('./settings/GeneralSettings');
      return () => <GeneralSettings source={device.general} t={t} />;
    },
  }, {
    id: 'appearance', group: 'application', get label() { return t('settings.nav.appearance'); },
    loadBody: async () => {
      const { AppearanceSettings } = await import('./settings/AppearanceSettings');
      return () => <AppearanceSettings source={device.appearance} t={t} />;
    },
  }, {
    id: 'computer', group: 'application', get label() { return t('settings.nav.computer'); },
    loadBody: async () => {
      const { ComputerSettings } = await import('./settings/ComputerSettings');
      return () => <ComputerSettings source={device.computer} t={t} />;
    },
  }, {
    id: 'voice', group: 'application', get label() { return t('settings.nav.voice'); },
    loadBody: async () => {
      const { VoiceSettings } = await import('./settings/VoiceSettings');
      return () => <VoiceSettings source={device.voice} t={t} />;
    },
  });
  if (updates) entries.push({
    id: 'updates', group: 'application', get label() { return t('settings.nav.about'); },
    loadBody: async () => {
      const { UpdateSettings } = await import('./settings/UpdateSettings');
      return () => <UpdateSettings source={updates} t={t} />;
    },
  });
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
