import { useHostView } from './SettingsHost';
import { useMemo, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { shows } from '../../setting-shows.mjs';
import { SettingSaves } from '../patterns/SettingSave';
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

const unwatched = () => () => {};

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

  // 1 ページに、保存の口（requestFor の名前）が違う本文が並ぶ。クラウドが止まっているときの待ち・失敗・取り直すは、口ごとに出す
  const saves = (id: string, body: ReactNode, source = scope) => <SettingSaves connection={source?.stopped} id={id}>{body}</SettingSaves>;

  if (device || input || memory) page('general', async () => {
    const [{ AppearanceSettings }, { InputSettings }, { GeneralSettings }, { MemorySettings }] = await Promise.all([
      import('./settings/AppearanceSettings'), import('./settings/InputSettings'), import('./settings/GeneralSettings'), import('./settings/MemorySettings'),
    ]);
    return () => {
      const host = useHostView();
      const power = host.remote ? host.sources?.memory : memory;
      return <>
        {device && saves('appearance', <AppearanceSettings source={device.appearance} t={t} />)}
        {input && saves('input', <InputSettings source={input} t={t} />)}
        {host.remote && device
          ? <GeneralSettings source={device.general} t={t}>
              {power && !host.blocked && saves('general', <MemorySettings source={power} t={t} />, host.sources?.scope)}
            </GeneralSettings>
          : saves('general', device ? <GeneralSettings source={device.general} t={t}>{power && <MemorySettings source={power} t={t} />}</GeneralSettings>
            : power && <MemorySettings source={power} t={t} />)}
      </>;
    };
  });
  if (notifications) page('notify', async () => {
    const { NotificationSettings } = await import('./settings/NotificationSettings');
    return () => saves('notify', <NotificationSettings source={notifications} t={t} />);
  });
  if (device) page('voice', async () => {
    const { VoiceSettings } = await import('./settings/VoiceSettings');
    return ({ path }) => {
      const { sources } = useHostView();
      return saves('voice', <VoiceSettings source={(sources?.device ?? device).voice} t={t} focusReply={path[0] === 'reply'} />, sources?.scope);
    };
  });
  if (updates) page('about', async () => {
    const { UpdateSettings } = await import('./settings/UpdateSettings');
    return () => <UpdateSettings source={updates} t={t} />;
  });
  if (setup || usage) page('connections', async () => {
    const [{ SetupSettings }, { UsageSettings }] = await Promise.all([import('./settings/SetupSettings'), import('./settings/UsageSettings')]);
    // エージェントの一覧は後から届く（止まっているクラウドでは、覚えた分）
    const Usage = () => {
      const { sources } = useHostView();
      const data = sources?.usage ?? usage!;
      const backends = useSyncExternalStore((sources?.setup ?? setup)?.connections.subscribe ?? unwatched, () => data.backends);
      return saves('setup', <UsageSettings {...data} backends={backends} t={t} />, sources?.scope);
    };
    return ({ tab, path }) => {
      const { sources } = useHostView();
      const agents = sources?.setup ?? setup;
      return tab === 'usage'
        ? usage && <Usage />
        : agents && saves('setup', <SetupSettings options={agents} agent={path[0]} account={path[1] === 'account' ? path[2] : undefined} toUpdate={path[1] === 'update'} t={t} />, sources?.scope);
    };
  }, { tabVisible: tab => Boolean(tab === 'usage' ? usage : setup) });
  if (chatDefaults || autoCompaction) page('chat', async () => {
    const [{ ChatDefaultsSettings }, { AutoCompactionSettings }, { useSettingScope }] = await Promise.all([
      import('./settings/ChatDefaultsSettings'), import('./settings/AutoCompactionSettings'), import('./settings-scope'),
    ]);
    return () => {
      const place = useSettingScope();
      const { sources } = useHostView();
      return <>
        {chatDefaults && saves('chatDefaults', <ChatDefaultsSettings source={sources?.chatDefaults ?? chatDefaults} t={t} />, sources?.scope)}
        {/* 自動の圧縮は、フォルダーごとには持てない */}
        {autoCompaction && place?.scope !== 'folder' && saves('autoCompaction', <AutoCompactionSettings source={sources?.autoCompaction ?? autoCompaction} t={t} />, sources?.scope)}
      </>;
    };
  }, scope ? { scopes: ['account', 'host', 'folder'] } : {});
  if (delegation) page('delegation', async () => {
    const { DelegationSettings } = await import('./settings/DelegationSettings');
    return ({ tab, navigate }) => {
      const { sources } = useHostView();
      return saves('delegation', <DelegationSettings source={sources?.delegation ?? delegation} tab={tab} openTab={next => navigate([next])} t={t} />, sources?.scope);
    };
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
    return ({ tab, path }) => {
      const selected = useHostView().sources;
      const { browser, device, setup } = selected ?? sources;
      return <>
        {tab === 'browser' && browser && saves('browser', <BrowserSettings {...browser} focusConfirmation={path[0] === 'confirmation'} focusProfile={path[0] === 'profile'} t={t} />, selected?.scope)}
        {tab === 'computer' && device && <ComputerSettings source={device.computer} t={t} />}
        {tab === 'shell' && setup?.shell && saves('setup', <ShellToolSettings source={setup.shell} t={t} />, selected?.scope)}
      </>;
    };
  }, { tabVisible: tab => tab === 'browser' ? Boolean(browser) : tab === 'computer' ? Boolean(device) && shows('computerUse') : shellChoices(sources) });
  if (context) page('plugins', async () => {
    const [{ InstructionsSettings }, { SkillsSettings }, { McpSettings }, { HooksSettings }, { ExternalCli }, { PluginsPlace }] = await Promise.all([
      import('./settings/plugins/InstructionsSettings'), import('./settings/plugins/SkillsSettings'), import('./settings/plugins/McpSettings'),
      import('./settings/plugins/HooksSettings'), import('./settings/plugins/ServicesSettings'), import('./settings/plugins/PlaceStatus'),
    ]);
    return ({ tab }) => {
      const { sources } = useHostView();
      const active = sources?.context ?? context;
      const at = useMemo(() => {
        const source = (section: string) => active.requestFor ? { ...active, request: active.requestFor(section) } : active;
        return { instructions: source('instructions'), skills: source('skills'), mcp: source('mcp'),
          hooks: source('hooks'), services: source('services') };
      }, [active]);
      const plugin = (id: keyof typeof at, body: ReactNode) => saves(id, <><PluginsPlace source={at[id]} />{body}</>, sources?.scope);
      return <>
        {tab === 'instructions' && plugin('instructions', <InstructionsSettings source={at.instructions} />)}
        {tab === 'skills' && plugin('skills', <SkillsSettings source={at.skills} />)}
        {tab === 'mcp' && plugin('mcp', <McpSettings source={at.mcp} />)}
        {tab === 'hooks' && plugin('hooks', <HooksSettings source={at.hooks} />)}
        {tab === 'outside' && plugin('services', <ExternalCli source={at.services} />)}
      </>;
    };
  }, { scopes: ['account', 'host', 'folder'] });
  if (apiKeys) page('secrets', async () => {
    const { SecretsSettings } = await import('./settings/SecretsSettings');
    return () => {
      const { sources } = useHostView();
      return saves('apiKeys', <SecretsSettings options={sources?.apiKeys ?? apiKeys} t={t} />, sources?.scope);
    };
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
    return ({ tab, path }) => {
      const host = useHostView();
      // 組織と共有の宛先は手元の PC だけ。別の PC を選んでいるときは、操作を出さない
      if (tab === 'share' && host.away) return <p className="setting-note">{t('settingsHost.sharing', { name: host.name ?? '' })}</p>;
      return <>
        <RemoteSettings source={host.sources?.remote ?? remote} tab={tab} t={t} focusWorkspace={path[0] === 'workspaces' ? path[1] : undefined} />
        {tab === 'share' && sharing?.visible() && <SharingSettings source={sharing} t={t} />}
      </>;
    };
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
