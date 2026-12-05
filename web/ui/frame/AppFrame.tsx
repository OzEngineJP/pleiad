import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { LazySettingBody } from './LazySettingBody';
import { SettingsNavigation } from './SettingsNavigation';
import { desktopSettingsEntries, type DesktopSettingsSources } from './desktopSettings';
import { AccountMenu } from './AccountMenu';
import { WorkspaceRail } from './WorkspaceRail';
import { PlusBrowserPage, PlusPageContext } from './settings/plus-page';
import { shortcutAria, shortcutLabel } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { TabList, TabPanel } from '../components/Tabs';
import { BackIcon, BellIcon, BotIcon, BrandIcon, ChatIcon, CloseIcon, ListIcon, MenuIcon, RoutineIcon, SearchIcon, SolidRailIcon } from './icons';
import { settingsPages } from '../../frame-settings.mjs';
import type { AppRoute, FrameArea, FrameSectionProps, FrameState, SettingsEntry, Translate } from './types';
import type { WorkspaceSwitcher } from '../workspace-pages/workspaces';

export type { AppRoute, FrameArea, FrameSectionProps, SettingsEntry } from './types';
export type FrameOutlets = Record<'rail' | 'header' | 'list' | 'body' | 'settingsNav' | 'settingsHeader' | 'settingsBody', HTMLElement>;

export interface AppFrameProps extends FrameState {
  outlets: FrameOutlets;
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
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

function Rail({ areas, route, plus, plusSections, settings, accountActions, translate: t, onNavigate, onExternal, listOpen, onListChange, nativeRailTabs, workspaces, notify }: AppFrameProps) {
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
      operatorEntry={settings.find(entry => entry.contract && entry.loadBody && entry.group === 'operator')?.id}
      signIn={accountActions?.signIn} signOut={accountActions?.signOut} />
    <div className="rail-tools" id="railTools">
      <Button className="btn btn-icon" id="railSearch" title={t('app.searchTitle', { key: shortcutLabel('F', { shift: true }) })}
        aria-label={t('app.search')}><SearchIcon /></Button>
      <Button className="btn btn-icon" id="railRoutines" title={t('channels:side.sections.routines')} aria-label={t('channels:side.sections.routines')}><RoutineIcon /></Button>
    </div>
  </nav>;
}

function ListHeader({ label, translate: t, onListChange }: { label: string } & AppFrameProps) {
  return <header>
    <h2 id="sideAreaTitle">{label}</h2>
    <Button className="btn btn-icon" id="notifBell" aria-controls="notifPanel"><BellIcon /></Button>
    <Button className="btn btn-icon side-toggle" id="closeSidebar" data-shortcut="B"
      aria-label={t('app.closeSidebar')} title={t('app.closeSidebarTitle', { key: shortcutLabel('B') })} aria-controls="sidebar"
      aria-keyshortcuts={shortcutAria('B')} onClick={() => onListChange(false)}>
      <ListIcon className="ic-side" /><CloseIcon />
    </Button>
  </header>;
}

function Opener({ id, listOpen, translate: t, onListChange }: { id: string } & AppFrameProps) {
  return <Button className="btn btn-icon side-toggle side-opener" id={id} title={t('app.openSidebarTitle', { key: shortcutLabel('B') })}
    aria-controls="sidebar" aria-expanded={listOpen} aria-label={t('app.openSidebar')} aria-keyshortcuts={shortcutAria('B')}
    onClick={() => onListChange(true)}><MenuIcon /></Button>;
}

function SettingsPanels({ route, settings, plus, plusSections, translate: t, onNavigate, onExternal, onListChange, narrow }: AppFrameProps) {
  const id = route.path[0];
  const available = id !== 'plus' || plus.available || !settings.some(entry => entry.id === id && entry.loadBody);
  const active = available && route.area === 'settings' ? id : '';
  const entry = settings.find(setting => setting.id === active);
  const allowed = entry?.visible !== false && (!entry?.requiresPlus || plus.connected);
  const Body = allowed ? entry?.Body : undefined;
  const loadBody = allowed ? entry?.loadBody : undefined;
  const details = { path: route.path.slice(1), active: true,
    navigate: (path: readonly string[]) => onNavigate({ area: route.area, path: [active, ...path] }),
    closeList: () => { if (narrow) onListChange(false); } };
  const body = loadBody ? <LazySettingBody key={active} load={loadBody} section={details} translate={t} /> : Body && <Body {...details} />;
  // Pleiad Plus のページ。デスクトップ版は PlusSettings（loadBody）、ブラウザー版（Plus が配る画面）は枠が組み立てる同じ並びのページ。
  // Plus の設定の契約（web/plus-settings-contract.mjs）の項目があるときは、その項目が左の列に並ぶので、この入口のページは出さない
  const contract = settings.some(setting => setting.contract && setting.loadBody);
  const browserPlus = active === 'plus' && !body && !contract;
  const desktopRow = (body || browserPlus) && settingsPages.find(([rowId]) => rowId === active);
  const page = useMemo(() => ({ plus, plusSections, onExternal, openSettings: (setting: string) => onNavigate({ area: 'settings', path: [setting] }) }),
    [plus, plusSections, onExternal, onNavigate]);
  return <PlusPageContext.Provider value={page}>
    {desktopRow && <section id={desktopRow[2]} aria-label={entry?.label ?? t(desktopRow[3])}>
      {body || <PlusBrowserPage t={t} />}
    </section>}
    <section id="frameSettingBody" hidden={!body || Boolean(desktopRow)}>
      {body && !desktopRow && body}
    </section>
  </PlusPageContext.Provider>;
}

const noStorage = { subscribe: () => () => {}, getSnapshot: () => undefined };

export function AppFrame(props: AppFrameProps) {
  // 秘密情報の保存の状態が読めたら、設定の一覧の ⚠（暗号化できていないとき）を描き直す
  const secretStorage = props.desktopSettings?.apiKeys?.storage ?? noStorage;
  useSyncExternalStore(secretStorage.subscribe, secretStorage.getSnapshot);
  const desktopEntries = useMemo(() => props.desktopSettings
    ? desktopSettingsEntries(props.desktopSettings, props.translate) : [],
  [props.desktopSettings, props.translate]);
  const settings = [...props.settings, ...desktopEntries.filter(entry => !props.settings.some(setting => setting.id === entry.id))];
  const { route, translate: t, outlets, onNavigate, onListChange, narrow } = props;
  const areas = [
    { id: 'chats', label: t('channels:side.face.chats'), icon: <ChatIcon /> },
    { id: 'channels', label: t('channels:side.face.channels'), icon: <BotIcon /> },
    { id: 'pages', label: t('app.frame.pages'), icon: <SolidRailIcon name="pages" />, requiresPlus: true },
  ].map<FrameArea>(area => ({ ...area, ...props.areas.find(entry => entry.id === area.id) }))
    .concat(props.areas.filter(entry => !['chats', 'channels', 'pages'].includes(entry.id)));
  const area = areas.find(item => item.id === route.area);
  const label = area?.label ?? t('app.settings');
  const settingId = route.path[0];
  const setting = settings.find(entry => entry.id === settingId);
  const settingRow = settingsPages.find(([id]) => id === settingId);
  const settingLabel = setting?.label ?? (settingRow ? t(settingRow[3]) : t('app.settings'));
  const section: FrameSectionProps = {
    path: route.path, active: true,
    navigate: path => onNavigate({ area: route.area, path }),
    closeList: () => { if (narrow) onListChange(false); },
  };
  const opener = <Opener {...props} id="appAreaOpener" />;
  const pageArea = area && !Object.hasOwn(nativeTabs, area.id);
  const List = area?.List ?? (route.area === 'chats' || route.area === 'channels' ? props.nativeLists?.[route.area] : undefined);
  const Body = area?.Body;
  const empty = t('app.frame.emptyPages');
  return <>
    {createPortal(<Rail {...props} areas={areas.filter(item => !item.requiresPlus || (props.plus.connected && (item.id !== 'pages' || props.pagesReady)))} />, outlets.rail)}
    {createPortal(<ListHeader {...props} label={label} />, outlets.header)}
    {createPortal(<SettingsNavigation {...props} settings={settings} />, outlets.settingsNav)}
    {createPortal((List || pageArea) && <section className="app-area-list" id={`${area?.id}List`} aria-label={label}>
      {List ? <List {...section} /> : <p>{empty}</p>}
    </section>, outlets.list)}
    {createPortal(<TabPanel as="section" id="appAreaView" aria-label={label} hidden={!Body && !pageArea}>
      {!area?.providesHeader && <div className="settings-top">{opener}<h2>{label}</h2></div>}
      <div id="appAreaBodies" className="frame-body">
        {Body ? <Body {...section} listOpener={area?.providesHeader ? opener : undefined} />
          : pageArea && <p className="ch-empty" id="pagesBody">{empty}</p>}
      </div>
    </TabPanel>, outlets.body)}
    {createPortal(<div className="settings-top">
      <Opener {...props} id="settingsOpener" />
      <h2>{settingLabel}</h2>
      <Button id="backToChat" className="back-chat"><BackIcon />{t('app.backToChat')}</Button>
    </div>, outlets.settingsHeader)}
    {createPortal(<SettingsPanels {...props} settings={settings} />, outlets.settingsBody)}
  </>;
}
