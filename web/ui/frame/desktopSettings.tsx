import type { SettingsEntry, Translate } from './types';
import type { createInputSettings, createNotificationSettings } from '../data/desktop-settings.mjs';
import type { createAutoCompactionSettings } from '../data/auto-compaction-settings.mjs';
import type { MemorySettingsSource } from './settings/MemorySettings';
import type { DelegationSettingsSource } from './settings/DelegationSettings';

export interface DesktopSettingsSources {
  input?: ReturnType<typeof createInputSettings>;
  notifications?: ReturnType<typeof createNotificationSettings>;
  memory?: MemorySettingsSource;
  autoCompaction?: ReturnType<typeof createAutoCompactionSettings>;
  delegation?: DelegationSettingsSource;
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
  if (sources.memory) {
    const source = sources.memory;
    entries.push({
      id: 'memory', group: 'application', get label() { return t('settings.nav.memory'); },
      loadBody: async () => {
        const { MemorySettings } = await import('./settings/MemorySettings');
        return () => <MemorySettings source={source} t={t} />;
      },
    });
  }
  if (sources.autoCompaction) {
    const source = sources.autoCompaction;
    entries.push({
      id: 'autoCompaction', group: 'application', get label() { return t('settings.nav.autoCompaction'); },
      loadBody: async () => {
        const { AutoCompactionSettings } = await import('./settings/AutoCompactionSettings');
        return () => <AutoCompactionSettings source={source} t={t} />;
      },
    });
  }
  if (sources.delegation) {
    const source = sources.delegation;
    entries.push({
      id: 'delegation', group: 'application', get label() { return t('settings.nav.delegation'); },
      loadBody: async () => {
        const { DelegationSettings } = await import('./settings/DelegationSettings');
        return () => <DelegationSettings source={source} t={t} />;
      },
    });
  }
  return entries;
}
