import { lazy, Suspense } from 'react';
import type { SettingsEntry, Translate } from './types';
import type { createInputSettings, createNotificationSettings } from '../data/desktop-settings.mjs';
import type { UsageSettingsOptions } from './settings/UsageSettings';
import type { BrowserSettingsOptions } from './settings/BrowserSettings';
import type { PlusSettingsOptions } from './settings/PlusSettings';
import type { PluginsSource } from './settings/plugins/shared';
import type { ApiKeysSettingsOptions } from './settings/ApiKeysSettings';
import type { RemoteSettingsSource } from './settings/RemoteSettings';
import type { SetupSettingsOptions } from './settings/SetupSettings';
import type { createDeviceSettings } from '../data/device-settings.mjs';
import type { createUpdateSettings } from '../data/update-settings.mjs';
import type { createAutoCompactionSettings } from '../data/auto-compaction-settings.mjs';
import type { MemorySettingsSource } from './settings/MemorySettings';
import type { DelegationSettingsSource } from './settings/DelegationSettings';
import type { SettingsScopeSource } from './settings-scope';

const PlaceStatus = lazy(() => import('./settings/plugins/PlaceStatus').then(module => ({ default: module.PlaceStatus })));

export interface DesktopSettingsSources {
  /** 範囲つきの設定の読み書き。あれば、範囲を持つ項目の見出しが範囲を切り替える帯になる */
  scope?: SettingsScopeSource;
  input?: ReturnType<typeof createInputSettings>;
  notifications?: ReturnType<typeof createNotificationSettings>;
  usage?: UsageSettingsOptions;
  browser?: BrowserSettingsOptions;
  plus?: PlusSettingsOptions;
  context?: PluginsSource;
  apiKeys?: ApiKeysSettingsOptions;
  remote?: RemoteSettingsSource;
  setup?: SetupSettingsOptions;
  device?: ReturnType<typeof createDeviceSettings>;
  updates?: ReturnType<typeof createUpdateSettings>;
  memory?: MemorySettingsSource;
  autoCompaction?: ReturnType<typeof createAutoCompactionSettings>;
  delegation?: DelegationSettingsSource;
}

export function desktopSettingsEntries(sources: DesktopSettingsSources, t: Translate): SettingsEntry[] {
  const entries: SettingsEntry[] = [];
  const { input, notifications, usage, browser, plus, context, apiKeys, remote, setup } = sources;
  if (plus) entries.push({
    id: 'plus', group: 'plus', get label() { return t('settings.nav.plus'); },
    loadBody: async () => {
      const { PlusSettings } = await import('./settings/PlusSettings');
      return () => <PlusSettings {...plus} t={t} />;
    },
  });
  if (usage) entries.push({
    id: 'usage', group: 'application', get label() { return t('settings.nav.usage'); },
    loadBody: async () => {
      const { UsageSettings } = await import('./settings/UsageSettings');
      return () => <UsageSettings {...usage} t={t} />;
    },
  });
  if (remote) entries.push({
    id: 'remote', group: 'application', get label() { return t('settings.nav.remote'); },
    loadBody: async () => {
      const [{ RemoteSettings }] = await Promise.all([import('./settings/RemoteSettings'), remote.prepare()]);
      return () => <RemoteSettings source={remote} />;
    },
  });
  if (notifications) entries.push({
    id: 'notify', group: 'application', get label() { return t('settings.nav.notify'); },
    loadBody: async () => {
      const { NotificationSettings } = await import('./settings/NotificationSettings');
      return () => <NotificationSettings source={notifications} t={t} />;
    },
  });
  if (plus) entries.push({
    id: 'sync', group: 'application', get label() { return t('settings.nav.sync'); },
    loadBody: async () => {
      const { SyncSettings } = await import('./settings/SyncSettings');
      return () => <SyncSettings source={plus.source} t={t} />;
    },
  });
  if (setup) entries.push({
    id: 'setup', group: 'application', get label() { return t('settings.nav.agents'); },
    loadBody: async () => {
      const { SetupSettings } = await import('./settings/SetupSettings');
      return ({ path }) => <SetupSettings options={setup} agent={path[0]} t={t} />;
    },
  });
  if (apiKeys) entries.push({
    id: 'apiKeys', group: 'application', get label() { return t('settings.nav.apiKeys'); },
    get warning() { return apiKeys.storage?.getSnapshot()?.encrypted === false; },
    get warningLabel() { return t('settings.nav.apiKeysUnencrypted'); },
    loadBody: async () => {
      const { ApiKeysSettings } = await import('./settings/ApiKeysSettings');
      return () => <ApiKeysSettings options={apiKeys} t={t} />;
    },
  });
  if (input) entries.push({
    id: 'input', group: 'application', get label() { return t('settings.nav.input'); },
    loadBody: async () => {
      const { InputSettings } = await import('./settings/InputSettings');
      return () => <InputSettings source={input} t={t} />;
    },
  });
  // 帯の右: フォルダーの範囲の「変更 n 件・戻す」。4 画面で同じもの（帯は 1 つ）
  const bandActions = context ? ({ scope, folder }: { scope: string; folder?: string }) => scope === 'folder' && folder
    ? <Suspense fallback={null}><PlaceStatus source={context} folder={folder} /></Suspense> : null : undefined;
  if (context) entries.push({
    id: 'instructions', group: 'application', get label() { return t('settings.nav.instructions'); }, scopes: ['host', 'folder'], bandActions,
    loadBody: async () => {
      const { InstructionsSettings } = await import('./settings/plugins/InstructionsSettings');
      return () => <InstructionsSettings source={context} />;
    },
  }, {
    id: 'skills', group: 'application', get label() { return t('settings.nav.skills'); }, scopes: ['host', 'folder'], bandActions,
    loadBody: async () => {
      const { SkillsSettings } = await import('./settings/plugins/SkillsSettings');
      return () => <SkillsSettings source={context} />;
    },
  }, {
    id: 'mcp', group: 'application', get label() { return t('settings.nav.mcp'); }, scopes: ['host', 'folder'], bandActions,
    loadBody: async () => {
      const { McpSettings } = await import('./settings/plugins/McpSettings');
      return () => <McpSettings source={context} />;
    },
  }, {
    id: 'hooks', group: 'application', get label() { return t('settings.nav.hooks'); }, scopes: ['host', 'folder'], bandActions,
    loadBody: async () => {
      const { HooksSettings } = await import('./settings/plugins/HooksSettings');
      return () => <HooksSettings source={context} />;
    },
  }, {
    id: 'services', group: 'application', get label() { return t('settings.nav.services'); },
    loadBody: async () => {
      const { ServicesSettings } = await import('./settings/plugins/ServicesSettings');
      return () => <ServicesSettings source={context} />;
    },
  });
  if (browser) entries.push({
    id: 'browser', group: 'application', get label() { return t('settings.nav.browser'); },
    loadBody: async () => {
      const { BrowserSettings } = await import('./settings/BrowserSettings');
      return ({ path }) => <BrowserSettings {...browser} focusConfirmation={path[0] === 'confirmation'} focusProfile={path[0] === 'profile'} t={t} />;
    },
  });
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
      ...(sources.scope ? { scopes: ['account', 'host', 'folder'] as const } : {}),
      loadBody: async () => {
        const { DelegationSettings } = await import('./settings/DelegationSettings');
        return () => <DelegationSettings source={source} t={t} />;
      },
    });
  }
  return entries;
}
