import type { ComponentType } from 'react';
import { shows } from '../../setting-shows.mjs';
import { inMobileShell } from '../../remote-shell.mjs';
import { remoteBridge } from '../../shell-bridge.mjs';
import type { FrameSectionProps, SettingsEntry, Translate } from './types';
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

export interface DesktopSettingsSources {
  location?: import('../data-location/location').DataLocation;
  /** 範囲つきの設定の読み書き。あれば、範囲を持つページの見出しに範囲の切り替えが出る */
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
  /** 設定 › リモート接続 › 組織と共有（PC の同意と、組織ワークスペースごとの作業フォルダー・秘密情報） */
  sharing?: SharingSettingsSource;
}

/** この PC を組織に使ってもらう設定（同意・ワークスペースの一覧・ワークスペースの設定への行）が 1 つでもあるか */
function shareable({ remote, sharing }: DesktopSettingsSources) {
  if (sharing?.visible()) return true;
  const state = remote?.getSnapshot();
  const host = state?.plusStatus?.signedIn ? state.plusStatus.host : undefined;
  return Boolean(state?.hostScreen && ((host?.state === 'registered' && host.hostId) || remote?.workspaceHosts?.available()));
}

/** ほかの PC につなぐ操作があるか（PC のアプリの一覧・スマホのアプリの追加） */
const reachesOthers = ({ remote }: DesktopSettingsSources) =>
  Boolean(remote?.hasOtherPcs || (inMobileShell() && typeof remoteBridge(window)?.openPair === 'function'));

/** シェルの実行方法を選べるエージェントがあるか */
const shellChoices = ({ setup }: DesktopSettingsSources) =>
  shows('shellTool') && Boolean(setup?.shell?.agents().some(agent => agent.capabilities?.nativeShellOff));

/**
 * PC のアプリ・ブラウザー版が持つ設定のページ（1 つの項目 = 左の列の 1 行）。並び・名前・タブは web/frame-settings.mjs。
 * 本文は、開いたタブ（tab）と道筋の残り（path）を受け取る 1 つの部品で、開いたときに読み込む
 */
export function desktopSettingsEntries(sources: DesktopSettingsSources, t: Translate): SettingsEntry[] {
  const entries: SettingsEntry[] = [];
  const { input, notifications, usage, browser, plus, context, apiKeys, remote, setup, location, device, updates, memory, sharing,
    chatDefaults, autoCompaction, delegation, scope } = sources;
  // i18n-dynamic: settings.nav.
  const page = (id: string, loadBody: () => Promise<ComponentType<FrameSectionProps>>, more: Partial<SettingsEntry> = {}) =>
    entries.push(Object.defineProperties({ id, group: 'application', loadBody } as SettingsEntry,
      { label: { enumerable: true, get: () => t(`settings.nav.${id}`) }, ...Object.getOwnPropertyDescriptors(more) }));

  if (device || input || memory) page('general', async () => {
    const [{ AppearanceSettings }, { InputSettings }, { GeneralSettings }, { MemorySettings }] = await Promise.all([
      import('./settings/AppearanceSettings'), import('./settings/InputSettings'), import('./settings/GeneralSettings'), import('./settings/MemorySettings'),
    ]);
    return () => <>
      {device && <AppearanceSettings source={device.appearance} t={t} />}
      {input && <InputSettings source={input} t={t} />}
      {device ? <GeneralSettings source={device.general} t={t}>{memory && <MemorySettings source={memory} t={t} />}</GeneralSettings>
        : memory && <MemorySettings source={memory} t={t} />}
    </>;
  });
  if (notifications) page('notify', async () => {
    const { NotificationSettings } = await import('./settings/NotificationSettings');
    return () => <NotificationSettings source={notifications} t={t} />;
  });
  if (device) page('voice', async () => {
    const { VoiceSettings } = await import('./settings/VoiceSettings');
    return ({ path }) => <VoiceSettings source={device.voice} t={t} focusReply={path[0] === 'reply'} />;
  });
  if (updates) page('about', async () => {
    const { UpdateSettings } = await import('./settings/UpdateSettings');
    return () => <UpdateSettings source={updates} t={t} />;
  });
  if (setup || usage) page('connections', async () => {
    const [{ SetupSettings }, { UsageSettings }] = await Promise.all([import('./settings/SetupSettings'), import('./settings/UsageSettings')]);
    return ({ tab, path }) => tab === 'usage'
      ? usage && <UsageSettings {...usage} t={t} />
      : setup && <SetupSettings options={setup} agent={path[0]} toUpdate={path[1] === 'update'} t={t} />;
  }, { tabVisible: tab => Boolean(tab === 'usage' ? usage : setup) });
  if (chatDefaults || autoCompaction) page('chat', async () => {
    const [{ ChatDefaultsSettings }, { AutoCompactionSettings }, { useSettingScope }] = await Promise.all([
      import('./settings/ChatDefaultsSettings'), import('./settings/AutoCompactionSettings'), import('./settings-scope'),
    ]);
    return () => {
      const place = useSettingScope();
      return <>
        {chatDefaults && <ChatDefaultsSettings source={chatDefaults} t={t} />}
        {/* 自動の圧縮は、フォルダーごとには持てない */}
        {autoCompaction && place?.scope !== 'folder' && <AutoCompactionSettings source={autoCompaction} t={t} />}
      </>;
    };
  }, scope ? { scopes: ['account', 'host', 'folder'] } : {});
  if (delegation) page('delegation', async () => {
    const { DelegationSettings } = await import('./settings/DelegationSettings');
    return ({ tab, navigate }) => <DelegationSettings source={delegation} tab={tab} openTab={next => navigate([next])} t={t} />;
    // 委譲の候補は、この PC のエージェントと、この PC に登録した接続先を指す。アカウントの範囲では持たない
  }, {
    ...(scope && { scopes: ['host', 'folder'] }),
    // 難しさの判定はフォルダーごとに持てず、使用量の方針はクラウドに無い。両方とも出ないときは「詳細」が空になる
    tabVisible: (tab, place) => tab !== 'detail' || place !== 'folder' || shows('delegation.usagePolicy'),
  });
  if (browser || device || setup?.shell) page('access', async () => {
    const [{ BrowserSettings }, { ComputerSettings }, { ShellToolSettings }] = await Promise.all([
      import('./settings/BrowserSettings'), import('./settings/ComputerSettings'), import('./settings/ShellToolSettings'),
    ]);
    return ({ tab, path }) => <>
      {tab === 'browser' && browser && <BrowserSettings {...browser} focusConfirmation={path[0] === 'confirmation'} focusProfile={path[0] === 'profile'} t={t} />}
      {tab === 'computer' && device && <ComputerSettings source={device.computer} t={t} />}
      {tab === 'shell' && setup?.shell && <ShellToolSettings source={setup.shell} t={t} />}
    </>;
  }, { tabVisible: tab => tab === 'browser' ? Boolean(browser) : tab === 'computer' ? Boolean(device) && shows('computerUse') : shellChoices(sources) });
  if (context) page('plugins', async () => {
    const [{ InstructionsSettings }, { SkillsSettings }, { McpSettings }, { HooksSettings }, { ExternalCli }, { PluginsPlace }] = await Promise.all([
      import('./settings/plugins/InstructionsSettings'), import('./settings/plugins/SkillsSettings'), import('./settings/plugins/McpSettings'),
      import('./settings/plugins/HooksSettings'), import('./settings/plugins/ServicesSettings'), import('./settings/plugins/PlaceStatus'),
    ]);
    return ({ tab }) => <>
      <PluginsPlace source={context} />
      {tab === 'instructions' && <InstructionsSettings source={context} />}
      {tab === 'skills' && <SkillsSettings source={context} />}
      {tab === 'mcp' && <McpSettings source={context} />}
      {tab === 'hooks' && <HooksSettings source={context} />}
      {tab === 'outside' && <ExternalCli source={context} />}
    </>;
  }, { scopes: ['account', 'host', 'folder'] });
  if (apiKeys) page('secrets', async () => {
    const { SecretsSettings } = await import('./settings/SecretsSettings');
    return () => <SecretsSettings options={apiKeys} t={t} />;
  }, {
    scopes: ['account', 'host'],
    get warning() { return apiKeys.storage?.getSnapshot()?.encrypted === false; },
    get warningLabel() { return t('settings.nav.secretsUnencrypted'); },
  });
  if (plus) {
    page('profile', async () => {
      const { PlusSettings } = await import('./settings/PlusSettings');
      return () => <PlusSettings {...plus} t={t} />;
    }, { group: 'plus' });
    page('workspace', async () => {
      const { PlusWorkspaceSettings } = await import('./settings/PlusSettings');
      return () => <PlusWorkspaceSettings {...plus} t={t} />;
    }, { group: 'organization', requiresPlus: true, get label() { return t('settings.group.workspace'); } });
  }
  if (remote) page('remote', async () => {
    const [{ RemoteSettings }, { SharingSettings }] = await Promise.all([import('./settings/RemoteSettings'), import('./settings/SharingSettings')]);
    return ({ tab, path }) => <>
      <RemoteSettings source={remote} tab={tab} t={t} focusWorkspace={path[0] === 'workspaces' ? path[1] : undefined} />
      {tab === 'share' && sharing?.visible() && <SharingSettings source={sharing} t={t} />}
    </>;
  }, { tabVisible: tab => tab === 'share' ? shareable(sources) : tab === 'hosts' ? reachesOthers(sources) : true });
  if (location) page('data', async () => {
    const [{ DataLocationSettings }, { PlusDataSync }] = await Promise.all([import('../data-location/DataLocationSettings'), import('./settings/PlusSettings')]);
    return () => <><DataLocationSettings location={location} />{plus && <PlusDataSync source={plus.source} />}</>;
  });
  return entries;
}

/** 読んだ中身で決まる、出すタブ（つないだ状態・エージェントの一覧・同意）と左の列の ⚠（秘密情報の保存の状態）が変わったら知らせる。戻り値で止める */
export function watchSettingTabs(sources: DesktopSettingsSources, changed: () => void) {
  const now = () => [shareable(sources), reachesOthers(sources), shellChoices(sources), Boolean(sources.sharing?.visible()),
    sources.apiKeys?.storage?.getSnapshot()?.encrypted].join();
  let last = now();
  const check = () => {
    const next = now();
    if (next === last) return;
    last = next;
    changed();
  };
  const stops = [sources.sharing?.subscribe(check), sources.remote?.subscribe(check), sources.remote?.workspaceHosts?.subscribe(check),
    sources.setup?.connections.subscribe(check), sources.apiKeys?.storage?.subscribe(check)];
  return () => { for (const stop of stops) stop?.(); };
}
