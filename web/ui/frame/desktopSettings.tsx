import { lazy, Suspense } from 'react';
import type { SettingsEntry, Translate } from './types';
import type { createInputSettings, createNotificationSettings } from '../data/desktop-settings.mjs';
import type { UsageSettingsOptions } from './settings/UsageSettings';
import type { BrowserSettingsOptions } from './settings/BrowserSettings';
import type { PlusSettingsOptions } from './settings/PlusSettings';
import type { PluginsSource } from './settings/plugins/shared';
import type { SecretsSettingsOptions } from './settings/SecretsSettings';
import type { RemoteSettingsSource } from './settings/RemoteSettings';
import type { SetupSettingsOptions } from './settings/SetupSettings';
import type { createDeviceSettings } from '../data/device-settings.mjs';
import type { createUpdateSettings } from '../data/update-settings.mjs';
import type { createAutoCompactionSettings } from '../data/auto-compaction-settings.mjs';
import type { MemorySettingsSource } from './settings/MemorySettings';
import type { DelegationSettingsSource } from './settings/DelegationSettings';
import type { SettingsScopeSource } from './settings-scope';
import type { ChatDefaultsSource } from './settings/ChatDefaultsSettings';
import type { SharingSettingsSource } from './settings/SharingSettings';

const PlaceStatus = lazy(() => import('./settings/plugins/PlaceStatus').then(module => ({ default: module.PlaceStatus })));

export interface DesktopSettingsSources {
  location?: import('../data-location/location').DataLocation;
  /** 範囲つきの設定の読み書き。あれば、範囲を持つ項目の見出しが範囲を切り替える帯になる */
  scope?: SettingsScopeSource;
  input?: ReturnType<typeof createInputSettings>;
  notifications?: ReturnType<typeof createNotificationSettings>;
  usage?: UsageSettingsOptions;
  browser?: BrowserSettingsOptions;
  plus?: PlusSettingsOptions;
  context?: PluginsSource;
  apiKeys?: SecretsSettingsOptions;
  remote?: RemoteSettingsSource;
  setup?: SetupSettingsOptions;
  device?: ReturnType<typeof createDeviceSettings>;
  updates?: ReturnType<typeof createUpdateSettings>;
  memory?: MemorySettingsSource;
  autoCompaction?: ReturnType<typeof createAutoCompactionSettings>;
  chatDefaults?: ChatDefaultsSource;
  delegation?: DelegationSettingsSource;
  /** 設定 › ホストと端末 › 共有（PC の同意と、組織ワークスペースごとの作業フォルダー・秘密情報） */
  sharing?: SharingSettingsSource;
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
  }, {
    id: 'workspace', group: 'organization', requiresPlus: true, get label() { return t('settings.category.workspace'); },
    loadBody: async () => {
      const { PlusWorkspaceSettings } = await import('./settings/PlusSettings');
      return () => <PlusWorkspaceSettings {...plus} t={t} />;
    },
  });
  if (remote) entries.push({
    id: 'remote', group: 'application', get label() { return t('settings.nav.remote'); },
    loadBody: async () => {
      const { RemoteSettings } = await import('./settings/RemoteSettings');
      const { GeneralSettings } = await import('./settings/GeneralSettings');
      const deviceSource = sources.device;
      return ({ path }) => <>
        <RemoteSettings source={remote} t={t} focusWorkspace={path[0] === 'workspaces' ? path[1] : undefined} />
        {deviceSource && <GeneralSettings source={deviceSource.general} t={t} />}
      </>;
    },
  });
  if (notifications) entries.push({
    id: 'notify', group: 'application', get label() { return t('settings.nav.notify'); },
    loadBody: async () => {
      const { NotificationSettings } = await import('./settings/NotificationSettings');
      return () => <NotificationSettings source={notifications} t={t} />;
    },
  });
  const location = sources.location;
  if (location) entries.push({
    id: 'sync', group: 'application', get label() { return t('settings.nav.sync'); },
    loadBody: async () => {
      const { DataLocationSettings } = await import('../data-location/DataLocationSettings');
      return () => <DataLocationSettings location={location} />;
    },
  });
  if (setup) entries.push({
    id: 'setup', group: 'application', get label() { return t('settings.nav.connections'); },
    loadBody: async () => {
      const { SetupSettings } = await import('./settings/SetupSettings');
      return ({ path }) => <SetupSettings options={setup} usage={usage} agent={path[0]} toUpdate={path[1] === 'update'} t={t} />;
    },
  });
  if (apiKeys) entries.push({
    id: 'apiKeys', group: 'application', get label() { return t('settings.nav.apiKeys'); }, scopes: ['account', 'host'],
    get warning() { return apiKeys.storage?.getSnapshot()?.encrypted === false; },
    get warningLabel() { return t('settings.nav.apiKeysUnencrypted'); },
    loadBody: async () => {
      const { SecretsSettings } = await import('./settings/SecretsSettings');
      return () => <SecretsSettings options={apiKeys} t={t} />;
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
  const pluginSource = (section: string) => context?.requestFor
    ? { ...context, request: context.requestFor(section) } : context!;
  if (context) entries.push({
    id: 'instructions', group: 'application', get label() { return t('settings.nav.instructions'); }, scopes: ['account', 'host', 'folder'], bandActions,
    loadBody: async () => {
      const { InstructionsSettings } = await import('./settings/plugins/InstructionsSettings');
      const source = pluginSource('instructions');
      return () => <InstructionsSettings source={source} />;
    },
  }, {
    id: 'skills', group: 'application', get label() { return t('settings.nav.skills'); }, scopes: ['account', 'host', 'folder'], bandActions,
    loadBody: async () => {
      const { SkillsSettings } = await import('./settings/plugins/SkillsSettings');
      const source = pluginSource('skills');
      return () => <SkillsSettings source={source} />;
    },
  }, {
    id: 'mcp', group: 'application', get label() { return t('settings.nav.mcp'); }, scopes: ['account', 'host', 'folder'], bandActions,
    loadBody: async () => {
      const { McpSettings } = await import('./settings/plugins/McpSettings');
      const source = pluginSource('mcp');
      return () => <McpSettings source={source} />;
    },
  }, {
    id: 'hooks', group: 'application', get label() { return t('settings.nav.hooks'); }, scopes: ['account', 'host', 'folder'], bandActions,
    loadBody: async () => {
      const { HooksSettings } = await import('./settings/plugins/HooksSettings');
      const source = pluginSource('hooks');
      return () => <HooksSettings source={source} />;
    },
  }, {
    id: 'services', group: 'application', get label() { return t('settings.nav.services'); },
    loadBody: async () => {
      const { ServicesSettings } = await import('./settings/plugins/ServicesSettings');
      const source = pluginSource('services');
      return () => <ServicesSettings source={source} />;
    },
  });
  const { device, updates } = sources;
  if (browser || device) entries.push({
    id: 'browser', group: 'application', get label() { return t('settings.nav.operationAccess'); },
    loadBody: async () => {
      if (browser) {
        const { BrowserSettings } = await import('./settings/BrowserSettings');
        return ({ path }) => <BrowserSettings {...browser} computer={device?.computer} focusConfirmation={path[0] === 'confirmation'} focusProfile={path[0] === 'profile'} t={t} />;
      }
      const { ComputerSettings } = await import('./settings/ComputerSettings');
      return () => <ComputerSettings source={device!.computer} t={t} />;
    },
  });
  if (device) entries.push({
    id: 'appearance', group: 'application', get label() { return t('settings.nav.appearance'); },
    loadBody: async () => {
      const { AppearanceSettings } = await import('./settings/AppearanceSettings');
      return () => <AppearanceSettings source={device.appearance} t={t} />;
    },
  }, {
    id: 'voice', group: 'application', get label() { return t('settings.nav.voice'); },
    loadBody: async () => {
      const { VoiceSettings } = await import('./settings/VoiceSettings');
      return ({ path }) => <VoiceSettings source={device.voice} t={t} focusReply={path[0] === 'reply'} />;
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
  if (sources.sharing) {
    const source = sources.sharing;
    entries.push({
      // PC だけ（組織のクラウドには同意も絞りも無い）。出す・出さないは読んだ中身で決まる
      id: 'sharing', group: 'hosts', get label() { return t('settings.nav.sharing'); },
      get visible() { return source.visible(); },
      loadBody: async () => {
        const { SharingSettings } = await import('./settings/SharingSettings');
        return () => <SharingSettings source={source} t={t} />;
      },
    });
  }
  if (sources.chatDefaults) {
    const source = sources.chatDefaults;
    entries.push({
      id: 'chatDefaults', group: 'application', get label() { return t('settings.nav.chatDefaults'); },
      ...(sources.scope ? { scopes: ['account', 'host', 'folder'] as const } : {}),
      loadBody: async () => {
        const { ChatDefaultsSettings } = await import('./settings/ChatDefaultsSettings');
        return () => <ChatDefaultsSettings source={source} t={t} />;
      },
    });
  }
  if (sources.autoCompaction) {
    const source = sources.autoCompaction;
    entries.push({
      id: 'autoCompaction', group: 'application', get label() { return t('settings.nav.autoCompaction'); },
      ...(sources.scope ? { scopes: ['account', 'host'] as const } : {}),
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
      // 委譲の候補は、この PC のエージェントと、この PC に登録した接続先を指す。アカウントの範囲では持たない
      ...(sources.scope ? { scopes: ['host', 'folder'] as const } : {}),
      loadBody: async () => {
        const { DelegationSettings } = await import('./settings/DelegationSettings');
        return () => <DelegationSettings source={source} t={t} />;
      },
    });
  }
  return entries;
}
