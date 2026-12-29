import { useHostView, useShownSources } from './SettingsHost';
import { useMemo, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { shows } from '../../setting-shows.mjs';
import { SettingSaves } from '../patterns/SettingSave';
import { useShows } from '../patterns/useShows';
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
  // ここで取り出すのは、手元の画面・OS のもの（見た目・入力・起動・通知・更新・データの場所・Plus）だけ。
  // PC ごとの設定の口は、本文の中で useShown() から取る
  const { input, notifications, plus, location, device, updates, scope } = sources;
  // i18n-dynamic: settings.nav.
  const page = (id: string, loadBody: () => Promise<ComponentType<FrameSectionProps>>, more: Partial<SettingsEntry> = {}) =>
    entries.push(Object.defineProperties({ id, group: 'application', loadBody } as SettingsEntry,
      { label: { enumerable: true, get: () => t(`settings.nav.${id}`) }, ...Object.getOwnPropertyDescriptors(more) }));

  // 1 ページに、保存の口（requestFor の名前）が違う本文が並ぶ。クラウドが止まっているときの待ち・失敗・取り直すは、口ごとに出す
  const saves = (id: string, body: ReactNode, source = scope) => <SettingSaves connection={source?.stopped} id={id}>{body}</SettingSaves>;
  /** 見出しに出している PC の口と、その口で本文を描く関数。別の PC にその口が無ければ、本文の代わりに読めないことを出す */
  const useShown = () => {
    const host = useHostView();
    const shown = useShownSources(sources);
    const draw = <T,>(id: string, source: T | undefined, body: (source: T) => ReactNode) => source ? saves(id, body(source), shown.scope)
      : host.remote && !host.blocked && <p className="setting-note">{t('settingsHost.failed', { name: host.name ?? '' })}</p>;
    return { host, shown, draw };
  };

  if (device || input || sources.memory) page('general', async () => {
    const [{ AppearanceSettings }, { InputSettings }, { GeneralSettings }, { MemorySettings }] = await Promise.all([
      import('./settings/AppearanceSettings'), import('./settings/InputSettings'), import('./settings/GeneralSettings'), import('./settings/MemorySettings'),
    ]);
    return () => {
      const { host, shown, draw } = useShown();
      const power = shown.memory;
      return <>
        {device && saves('appearance', <AppearanceSettings source={device.appearance} t={t} />)}
        {input && saves('input', <InputSettings source={input} t={t} />)}
        {host.remote && device
          ? <GeneralSettings source={device.general} t={t}>
              {!host.blocked && draw('general', power, source => <MemorySettings source={source} t={t} />)}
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
      const { shown, draw } = useShown();
      return draw('voice', shown.device, source => <VoiceSettings source={source.voice} t={t} focusReply={path[0] === 'reply'} />);
    };
  });
  if (updates) page('about', async () => {
    const { UpdateSettings } = await import('./settings/UpdateSettings');
    return () => <UpdateSettings source={updates} t={t} />;
  });
  if (sources.setup || sources.usage) page('connections', async () => {
    const [{ SetupSettings }, { UsageSettings }] = await Promise.all([import('./settings/SetupSettings'), import('./settings/UsageSettings')]);
    // エージェントの一覧は後から届く（止まっているクラウドでは、覚えた分）
    const Usage = ({ data, setup }: { data: UsageSettingsOptions; setup?: SetupSettingsOptions }) => {
      const backends = useSyncExternalStore(setup?.connections.subscribe ?? unwatched, () => data.backends);
      return <UsageSettings {...data} backends={backends} t={t} />;
    };
    return ({ tab, path }) => {
      const { shown, draw } = useShown();
      return tab === 'usage'
        ? draw('setup', shown.usage, data => <Usage data={data} setup={shown.setup} />)
        : draw('setup', shown.setup, agents => <SetupSettings options={agents} agent={path[0]} account={path[1] === 'account' ? path[2] : undefined} toUpdate={path[1] === 'update'} t={t} />);
    };
  }, { tabVisible: tab => Boolean(tab === 'usage' ? sources.usage : sources.setup) });
  if (sources.chatDefaults || sources.autoCompaction) page('chat', async () => {
    const [{ ChatDefaultsSettings }, { AutoCompactionSettings }, { useSettingScope }] = await Promise.all([
      import('./settings/ChatDefaultsSettings'), import('./settings/AutoCompactionSettings'), import('./settings-scope'),
    ]);
    return () => {
      const place = useSettingScope();
      const { shown, draw } = useShown();
      return <>
        {draw('chatDefaults', shown.chatDefaults, source => <ChatDefaultsSettings source={source} t={t} />)}
        {/* 自動の圧縮は、フォルダーごとには持てない */}
        {place?.scope !== 'folder' && draw('autoCompaction', shown.autoCompaction, source => <AutoCompactionSettings source={source} t={t} />)}
      </>;
    };
  }, scope ? { scopes: ['account', 'host', 'folder'] } : {});
  if (sources.delegation) page('delegation', async () => {
    const { DelegationSettings } = await import('./settings/DelegationSettings');
    return ({ tab, navigate }) => {
      const { shown, draw } = useShown();
      return draw('delegation', shown.delegation, source => <DelegationSettings source={source} tab={tab} openTab={next => navigate([next])} t={t} />);
    };
    // 委譲の候補は、この PC のエージェントと、この PC に登録した接続先を指す。アカウントの範囲では持たない
  }, {
    ...(scope && { scopes: ['host', 'folder'] }),
    // 難しさの判定はフォルダーごとに持てず、使用量の方針はクラウドに無い。両方とも出ないときは「詳細」が空になる
    tabVisible: (tab, place) => tab !== 'detail' || place !== 'folder' || shows('delegation.usagePolicy'),
  });
  if (sources.browser || device || sources.setup?.shell) page('access', async () => {
    const [{ BrowserSettings }, { ComputerSettings }, { ShellToolSettings }] = await Promise.all([
      import('./settings/BrowserSettings'), import('./settings/ComputerSettings'), import('./settings/ShellToolSettings'),
    ]);
    return ({ tab, path }) => {
      const { shown, draw } = useShown();
      return <>
        {tab === 'browser' && draw('browser', shown.browser, source => <BrowserSettings {...source} focusConfirmation={path[0] === 'confirmation'} focusProfile={path[0] === 'profile'} t={t} />)}
        {tab === 'computer' && shown.device && <ComputerSettings source={shown.device.computer} t={t} />}
        {tab === 'shell' && draw('setup', shown.setup?.shell, source => <ShellToolSettings source={source} t={t} />)}
      </>;
    };
  }, { tabVisible: tab => tab === 'browser' ? Boolean(sources.browser) : tab === 'computer' ? Boolean(device) && shows('computerUse') : shellChoices(sources) });
  if (sources.context) page('plugins', async () => {
    const [{ InstructionsSettings }, { SkillsSettings }, { McpSettings }, { HooksSettings }, { ExternalCli }, { PluginsPlace }] = await Promise.all([
      import('./settings/plugins/InstructionsSettings'), import('./settings/plugins/SkillsSettings'), import('./settings/plugins/McpSettings'),
      import('./settings/plugins/HooksSettings'), import('./settings/plugins/ServicesSettings'), import('./settings/plugins/PlaceStatus'),
    ]);
    return ({ tab }) => {
      const { shown, draw } = useShown();
      const active = shown.context;
      const at = useMemo(() => {
        if (!active) return undefined;
        const source = (section: string) => active.requestFor ? { ...active, request: active.requestFor(section) } : active;
        return { instructions: source('instructions'), skills: source('skills'), mcp: source('mcp'),
          hooks: source('hooks'), services: source('services') };
      }, [active]);
      const plugin = (id: keyof NonNullable<typeof at>, Settings: ComponentType<{ source: PluginsSource }>) =>
        draw(id, at?.[id], source => <><PluginsPlace source={source} /><Settings source={source} /></>);
      return <>
        {tab === 'instructions' && plugin('instructions', InstructionsSettings)}
        {tab === 'skills' && plugin('skills', SkillsSettings)}
        {tab === 'mcp' && plugin('mcp', McpSettings)}
        {tab === 'hooks' && plugin('hooks', HooksSettings)}
        {tab === 'outside' && plugin('services', ExternalCli)}
      </>;
    };
  }, { scopes: ['account', 'host', 'folder'] });
  if (sources.apiKeys) page('secrets', async () => {
    const { SecretsSettings } = await import('./settings/SecretsSettings');
    return () => {
      const { shown, draw } = useShown();
      return draw('apiKeys', shown.apiKeys, options => <SecretsSettings options={options} t={t} />);
    };
  }, {
    scopes: ['account', 'host'],
    get warning() { return sources.apiKeys?.storage?.getSnapshot()?.encrypted === false; },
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
  if (sources.remote) page('remote', async () => {
    const [{ RemoteSettings }, { SharingSettings }] = await Promise.all([import('./settings/RemoteSettings'), import('./settings/SharingSettings')]);
    return ({ tab, path }) => {
      const { host, shown, draw } = useShown();
      const offered = useShows();
      // 共有は、その PC の前でだけ変えられる。別の PC では、どこで変えるかだけを出す
      if (tab === 'share' && !offered('sharing')) return <p className="setting-note">{t('settingsHost.sharing', { name: host.name ?? '' })}</p>;
      return <>
        {draw('remote', shown.remote, source => <RemoteSettings source={source} tab={tab} t={t} focusWorkspace={path[0] === 'workspaces' ? path[1] : undefined} />)}
        {tab === 'share' && shown.sharing?.visible() && <SharingSettings source={shown.sharing} t={t} />}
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
