import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SettingsBody } from './SettingsBody';
import { SettingsNavigation } from './SettingsNavigation';
import { desktopSettingsEntries, type DesktopSettingsSources } from './desktopSettings';
import { AccountMenu } from './AccountMenu';
import { NavHistoryOverlays } from './NavHistory';
import { WorkspaceRail } from './WorkspaceRail';
import { registeredCategory, settingsPageList, settingsPlace } from '../../settings-pages.mjs';
import { useShows } from '../patterns/useShows';
import { shortcutAria, shortcutLabel } from '../../keyboard.mjs';
import { personName } from '../../plus-profile.mjs';
import { Button } from '../components/Button';
import { TabList, TabPanel } from '../components/Tabs';
import { useShownMotion } from '../components/useShownMotion';
import { BackIcon, BellIcon, BrandIcon, ChannelIcon, ChatIcon, CloseIcon, ListIcon, MenuIcon, RoutineIcon, SearchIcon, SolidRailIcon } from './icons';
import { frameHash } from '../../frame-routes.mjs';
import './settings-frame.css';
import type { AppRoute, FrameArea, FrameSectionProps, FrameState, SettingsEntry, Translate } from './types';
import type { WorkspaceSwitcher, WorkspaceSwitcherState } from '../workspace-pages/workspaces';
import { isPersonalKind } from '../../workspace-key.mjs';

export type { AppRoute, FrameArea, FrameSectionProps, SettingsEntry } from './types';
export type FrameOutlets = Record<'rail' | 'header' | 'list' | 'body' | 'settingsNav' | 'settingsHeader' | 'settingsBody', HTMLElement>;

export interface AppFrameProps extends FrameState {
  outlets: FrameOutlets;
  translate: Translate;
  onNavigate: (route: AppRoute, target?: { hostId?: string }) => void;
  onListChange: (open: boolean) => void;
  onExternal: (url: string) => void;
  nativeRailTabs?: boolean;
  desktopSettings?: DesktopSettingsSources;
  /** ワークスペースの一覧と切り替え。Plus のページに届く画面だけが渡す。無ければアイコンの列にワークスペースのボタンを出さない */
  workspaces?: WorkspaceSwitcher;
  /** 画面の下の短い知らせ（ワークスペースを切り替えられなかったときに出す） */
  notify?: (text: string) => void;
}

const nativeTabs = {
  chats: { id: 'faceChats', wrap: 'faceChatsWrap', panel: 'logFrame' },
  channels: { id: 'faceChannels', wrap: 'faceChannelsWrap', panel: 'channelsView' },
};

function Rail({ areas, route, plus, plusSections, settings, accountActions, translate: t, onNavigate, onExternal, listOpen, onListChange, nativeRailTabs, workspaces, notify, notificationMark }: AppFrameProps) {
  const tablist = useRef<HTMLDivElement>(null);
  const plate = useRef<HTMLSpanElement>(null);
  const tabs = useRef(new Map<string, HTMLButtonElement>());
  const [focused, setFocused] = useState<string>();
  const position = focused ?? route.area;

  useLayoutEffect(() => {
    const group = tablist.current;
    const active = tabs.current.get(route.area);
    const marker = plate.current;
    if (!group || !active || !marker) return;
    const place = () => { marker.style.transform = `translateY(${active.offsetTop}px)`; };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(group);
    return () => observer.disconnect();
  }, [route.area, areas]);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const keys = [...areas.map(area => area.id), 'settings'];
    const index = keys.indexOf((event.target as HTMLElement).dataset.area ?? '');
    const nextByKey: Record<string, number> = {
      ArrowDown: (index + 1) % keys.length, ArrowRight: (index + 1) % keys.length,
      ArrowUp: (index - 1 + keys.length) % keys.length, ArrowLeft: (index - 1 + keys.length) % keys.length,
      Home: 0, End: keys.length - 1,
    };
    const next = keys[nextByKey[event.key]];
    if (index < 0 || !next) return;
    event.preventDefault();
    tabs.current.get(next)?.focus();
  }

  function tab(area: FrameArea, extras: ComponentProps<typeof Button> & { 'data-face'?: string } = {}) {
    return <Button key={area.id} {...extras} data-area={area.id} role="tab" aria-selected={route.area === area.id}
      tabIndex={position === area.id ? 0 : -1}
      ref={node => { if (node) tabs.current.set(area.id, node); else tabs.current.delete(area.id); }}
      onFocus={() => setFocused(area.id)}
      onClick={area.activate ?? (extras['data-face'] && nativeRailTabs ? undefined : () => onNavigate({ area: area.id, path: [] }))}>
      {extras.children ?? area.icon}<span className="frame-label">{area.label}</span>
    </Button>;
  }

  return <nav className="side-rail" id="sideRail" aria-label={t('channels:side.face.label')}>
    <Button className="side-pm" id="sideMark" aria-controls="sidebar" aria-expanded={listOpen}
      aria-keyshortcuts={shortcutAria('B')} aria-label="Pleiad" onClick={() => onListChange(!listOpen)}>
      <BrandIcon /><ListIcon className="pm-op" />
    </Button>
    <WorkspaceRail switcher={workspaces} translate={t} notify={notify} plusSections={plusSections} onExternal={onExternal} />
    <TabList className="side-face" id="sideFace" ref={tablist} aria-orientation="vertical"
      aria-label={t('app.frame.navigation')} onKeyDown={move}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}>
      <span className="side-face-plate" ref={plate} aria-hidden="true" />
      {areas.map(area => {
        const native = Object.hasOwn(nativeTabs, area.id) ? nativeTabs[area.id as keyof typeof nativeTabs] : undefined;
        // 通知: 待ちがあれば ◆、なければ未読の丸。名前（aria-label）に状態を足す
        if (area.id === 'notifications') {
          const status = notificationMark ? (notificationMark === 'wait' ? t('inbox.railWait') : t('inbox.railUnread')) : '';
          return tab(area, {
            id: 'faceNotifications', 'aria-controls': 'sidebar', title: area.label,
            'aria-label': status ? `${area.label} · ${status}` : area.label,
            children: <>
              <span className={`side-face-ico-wrap${notificationMark === 'wait' ? ' has-wait' : ''}`}>{area.icon}{notificationMark === 'unread' && <svg className="unread-mark" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="currentColor" /></svg>}</span>
            </>,
          });
        }
        return tab(area, native ? {
          id: native.id, 'data-face': area.id, 'aria-controls': area.Body ? 'appAreaView' : native.panel,
          children: <span className="side-face-ico-wrap" id={native.wrap}>{area.icon}</span>,
        } : {
          id: area.id === 'pages' ? 'facePages' : undefined, 'aria-controls': area.activate ? undefined : 'appAreaView', title: area.label,
        });
      })}
      <span id="railGap" aria-hidden="true" />
      {tab({ id: 'settings', label: t('app.settings'), icon: <><SolidRailIcon name="settings" /><span className="auth-dot" id="settingsAuthDot" hidden /></> },
        { id: 'settings', 'aria-controls': 'settingsView', title: t('app.settings') })}
    </TabList>
    <AccountMenu plus={plus} translate={t} onNavigate={onNavigate} onExternal={onExternal}
      accountEntry={settings.find(entry => entry.contract && entry.loadBody && registeredCategory(entry) === 'account')?.id}
      operatorEntry={settings.find(entry => entry.contract && entry.loadBody && entry.group === 'operator')?.id}
      signIn={accountActions?.signIn} signOut={accountActions?.signOut} avatar={accountActions?.avatar} />
    <div className="rail-tools" id="railTools">
      <Button className="btn btn-icon" id="railSearch" title={t('app.searchTitle', { key: shortcutLabel('F', { shift: true }) })}
        aria-label={t('app.search')}><SearchIcon /></Button>
      <Button className="btn btn-icon" id="railRoutines" title={t('channels:side.sections.routines')} aria-label={t('channels:side.sections.routines')}><RoutineIcon /></Button>
    </div>
  </nav>;
}

function ListHeader({ label, title, translate: t, onListChange }: { label: string; title?: ReactNode } & AppFrameProps) {
  return <header>
    {title ?? <h2 id="sideAreaTitle">{label}</h2>}
    <Button className="btn btn-icon side-toggle" id="closeSidebar" data-shortcut="B"
      aria-label={t('app.closeSidebar')} title={t('app.closeSidebarTitle', { key: shortcutLabel('B') })} aria-controls="sidebar"
      aria-keyshortcuts={shortcutAria('B')} onClick={() => onListChange(false)}>
      <ListIcon className="ic-side" /><CloseIcon />
    </Button>
  </header>;
}

/** 通知の印（待ちは差し色、未読は青い丸）。狭い画面の ≡ の上に重ねる。名前は付けず、読み上げは呼ぶ側の aria-label が受け持つ */
function NotificationDot({ mark, className }: { mark: 'wait' | 'unread'; className: string }) {
  return <span className={`${className} ${mark}`} aria-hidden="true" />;
}

function Opener({ id, listOpen, translate: t, onListChange, narrow, notificationMark }: { id: string } & AppFrameProps) {
  const mark = narrow && notificationMark ? notificationMark : null;
  return <Button className="btn btn-icon side-toggle side-opener" id={id} title={t('app.openSidebarTitle', { key: shortcutLabel('B') })}
    aria-controls="sidebar" aria-expanded={listOpen} aria-label={t('app.openSidebar')} aria-keyshortcuts={shortcutAria('B')}
    onClick={() => onListChange(true)}><MenuIcon />{mark && <NotificationDot mark={mark} className="menu-dot" />}</Button>;
}

const noStorage = { subscribe: () => () => {}, getSnapshot: () => undefined };
const noWorkspaceState: WorkspaceSwitcherState = { status: 'unavailable', items: [], failed: false };
const noWorkspaceSubscribe = () => () => {};
const getNoWorkspaceState = () => noWorkspaceState;

export function AppFrame(props: AppFrameProps) {
  // 秘密情報の保存の状態が読めたら、設定の一覧の ⚠（暗号化できていないとき）を描き直す
  const secretStorage = props.desktopSettings?.apiKeys?.storage ?? noStorage;
  useSyncExternalStore(secretStorage.subscribe, secretStorage.getSnapshot);
  const workspaceState = useSyncExternalStore(
    props.workspaces?.subscribe ?? noWorkspaceSubscribe,
    props.workspaces?.getState ?? getNoWorkspaceState,
  );
  const currentWorkspace = workspaceState.status === 'ready'
    ? workspaceState.items.find(item => item.id === workspaceState.current) : undefined;
  const desktopEntries = useMemo(() => props.desktopSettings
    ? desktopSettingsEntries(props.desktopSettings, props.translate) : [],
  [props.desktopSettings, props.translate]);
  const settings = [...props.settings, ...desktopEntries.filter(entry => !props.settings.some(setting => setting.id === entry.id))];
  const workspaceEntrySub = settings.find(entry => entry.id === 'plus-workspace' && entry.contract)?.sub;
  const workspaceName = currentWorkspace
    ? (currentWorkspace.name || (isPersonalKind(currentWorkspace.kind) ? personName({ displayName: workspaceState.displayName, email: workspaceState.email }) : ''))
    : workspaceEntrySub;
  // 設定の左の列の、ワークスペースのまとまりの見出し。個人は「個人」（アカウントの名前はその上の「アカウント」と紛れる）。ページの上の帯は workspaceName のまま
  const navWorkspaceName = isPersonalKind(currentWorkspace?.kind) ? props.translate('settings.remote.workspaces.personal') : workspaceName;
  const { route, translate: t, outlets, onNavigate, onListChange, narrow } = props;
  // 通知はチャンネルとページの間。登録（props.areas）があるときだけ出す
  const notified = props.areas.some(entry => entry.id === 'notifications');
  const areas = [
    { id: 'chats', label: t('channels:side.face.chats'), icon: <ChatIcon /> },
    { id: 'channels', label: t('channels:side.face.channels'), icon: <ChannelIcon /> },
    ...(notified ? [{ id: 'notifications', label: t('inbox.panel'), icon: <BellIcon /> }] : []),
    { id: 'pages', label: t('app.frame.pages'), icon: <SolidRailIcon name="pages" />, requiresPlus: true },
  ].map<FrameArea>(area => ({ ...area, ...props.areas.find(entry => entry.id === area.id) }))
    .concat(props.areas.filter(entry => !['chats', 'channels', 'notifications', 'pages'].includes(entry.id)));
  const area = areas.find(item => item.id === route.area);
  const label = area?.label ?? t('app.settings');
  // 出す・出さないは、画面とホストの種類でも決まる。種類が分かった・変わったら描き直す
  useShows();
  const pages = settingsPageList({ settings, plus: props.plus, t, hosts: (props.settingsScope ?? props.desktopSettings?.scope)?.hosts, hostId: route.area === 'settings' ? route.hostId : undefined });
  const found = route.area === 'settings' ? settingsPlace(route.path, pages) : undefined;
  const place = found && !found.page.hidden ? found : undefined;
  // 左の列で押したもの。n は同じものを押し直したときにも効かせるための通し番号
  const [picked, setPicked] = useState<{ id: string; field?: string; n: number }>();
  const open = (path: readonly string[], field?: string) => {
    onNavigate({ area: 'settings', path });
    setPicked(prev => ({ id: path.join('/'), field, n: (prev?.n ?? 0) + 1 }));
    if (narrow) onListChange(false);
  };
  const field = useMemo(() => picked?.field ? { at: picked.id, label: picked.field, n: picked.n } : undefined, [picked]);
  const section: FrameSectionProps = {
    path: route.path, active: true,
    face: route.area === 'chats' || route.area === 'channels' ? route.area : undefined,
    navigate: (path, target) => target ? onNavigate({ area: route.area, path }, target) : onNavigate({ area: route.area, path }),
    closeList: () => { if (narrow) onListChange(false); },
  };
  const opener = <Opener {...props} id="appAreaOpener" />;
  // 通知のように右が会話・チャンネルの本物の画面（nativeBody）の領域は、右の面（#appAreaView）を使わない
  const pageArea = area && !Object.hasOwn(nativeTabs, area.id) && !area.nativeBody;
  const List = area?.List ?? (route.area === 'chats' || route.area === 'channels' ? props.nativeLists?.[route.area] : undefined);
  const Body = area?.Body;
  const Title = area?.ListTitle;
  const empty = t('app.frame.emptyPages');
  const areaView = useShownMotion<HTMLDivElement>(Boolean(Body) || Boolean(pageArea));
  return <>
    {createPortal(<Rail {...props} areas={areas.filter(item => (!item.requiresPlus || props.plus.connected) && (item.id !== 'pages' || props.pagesReady))} />, outlets.rail)}
    {createPortal(<ListHeader {...props} label={label} title={Title && <Title {...section} label={label} />} />, outlets.header)}
    {createPortal(<SettingsNavigation pages={pages} current={place?.page.id} translate={t} onOpen={open} narrow={narrow} workspaceName={navWorkspaceName || undefined} />, outlets.settingsNav)}
    {createPortal((List || pageArea) && <section className="app-area-list" id={`${area?.id}List`} aria-label={label}>
      {List ? <List {...section} /> : <p>{empty}</p>}
    </section>, outlets.list)}
    {createPortal(<TabPanel as="section" id="appAreaView" aria-label={label} ref={areaView}>
      {!area?.providesHeader && <div className="settings-top">{opener}<h2>{label}</h2></div>}
      {/* data-route: 描いた場所の住所（戻る・進むの履歴が、移った直後に前の場所の見出しを読まないため） */}
      <div id="appAreaBodies" className="frame-body" data-route={frameHash(route)}>
        {Body ? <Body {...section} listOpener={area?.providesHeader ? opener : undefined} />
          : pageArea && <p className="ch-empty" id="pagesBody">{empty}</p>}
      </div>
    </TabPanel>, outlets.body)}
    {createPortal(<div className="settings-top">
      <Opener {...props} id="settingsOpener" />
      {place?.page.group === 'workspace' && workspaceName && <span className="settings-top-workspace">{workspaceName}</span>}
      <Button id="backToChat" className="back-chat"><BackIcon />{t('app.backToChat')}</Button>
    </div>, outlets.settingsHeader)}
    {createPortal(<SettingsBody hostId={props.route.hostId} place={place} plus={props.plus} plusSections={props.plusSections} scopeSource={props.settingsScope ?? props.desktopSettings?.scope}
      translate={t} onNavigate={onNavigate} onExternal={props.onExternal} onListChange={onListChange} narrow={narrow}
      currentWorkspace={currentWorkspace} field={field} jump={picked} />, outlets.settingsBody)}
    <NavHistoryOverlays />
  </>;
}
