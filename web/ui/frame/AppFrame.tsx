import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ExistingSettingsPanels } from './ExistingSettingsPanels';
import { LazySettingBody } from './LazySettingBody';
import { desktopSettingsEntries, type DesktopSettingsSources } from './desktopSettings';
import { shortcutAria, shortcutLabel } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { TabList, TabPanel } from '../components/Tabs';
import { BackIcon, BellIcon, BotIcon, BrandIcon, ChatIcon, CloseIcon, ListIcon, MenuIcon, RoutineIcon, SearchIcon, SettingsIcon, SolidRailIcon } from './icons';
import { accountSettings, frameSettings, plusSettings, settingsGroups, settingsPages } from '../../frame-settings.mjs';
import type { AppRoute, FrameArea, FrameSectionProps, FrameState, SettingsEntry } from './types';

export type { AppRoute, FrameArea, FrameSectionProps, SettingsEntry } from './types';
export type FrameOutlets = Record<'rail' | 'header' | 'list' | 'body' | 'settingsNav' | 'settingsHeader' | 'settingsBody', HTMLElement>;

export interface AppFrameProps extends FrameState {
  outlets: FrameOutlets;
  translate: (key: string, values?: Record<string, string>) => string;
  onNavigate: (route: AppRoute) => void;
  onListChange: (open: boolean) => void;
  onExternal: (url: string) => void;
  legacyNativeTabs?: boolean;
  desktopSettings?: DesktopSettingsSources;
}

const nativeTabs = {
  chats: { id: 'faceChats', wrap: 'faceChatsWrap', panel: 'logFrame' },
  channels: { id: 'faceChannels', wrap: 'faceChannelsWrap', panel: 'channelsView' },
};

const migratedDesktopPages = new Set(['input', 'notify', 'usage', 'browser', 'plus', 'context', 'apiKeys', 'remote', 'setup']);

function Rail({ areas, route, translate: t, onNavigate, listOpen, onListChange, legacyNativeTabs }: AppFrameProps) {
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
    const keys = [...areas.map(area => area.id), 'settings', 'account'];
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
      onClick={extras['data-face'] && legacyNativeTabs ? undefined : () => onNavigate({ area: area.id, path: [] })}>
      {extras.children ?? area.icon}<span className="frame-label">{area.label}</span>
    </Button>;
  }

  return <nav className="side-rail" id="sideRail" aria-label={t('channels:side.face.label')}>
    <Button className="side-pm" id="sideMark" aria-controls="sidebar" aria-expanded={listOpen}
      aria-keyshortcuts={shortcutAria('B')} aria-label="Pleiad" onClick={() => onListChange(!listOpen)}>
      <BrandIcon /><span className="pm-op"><ListIcon /></span>
    </Button>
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
          id: area.id === 'pages' ? 'facePages' : undefined, 'aria-controls': 'appAreaView', title: area.label,
        });
      })}
      <span id="railGap" aria-hidden="true" />
      {tab({ id: 'settings', label: t('app.settings'), icon: <><SolidRailIcon name="settings" /><span className="auth-dot" id="settingsAuthDot" hidden /></> },
        { id: 'settings', 'aria-controls': 'settingsView', title: t('app.settings') })}
      {tab({ id: 'account', label: t('app.frame.account'), icon: <SolidRailIcon name="account" /> },
        { id: 'sideAvatar', 'aria-controls': 'settingsView', title: t('app.frame.account') })}
    </TabList>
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
      <span className="ic-side"><ListIcon /></span><CloseIcon />
    </Button>
  </header>;
}

function Opener({ id, listOpen, translate: t, onListChange }: { id: string } & AppFrameProps) {
  return <Button className="btn btn-icon side-toggle side-opener" id={id} title={t('app.openSidebarTitle', { key: shortcutLabel('B') })}
    aria-controls="sidebar" aria-expanded={listOpen} aria-label={t('app.openSidebar')} aria-keyshortcuts={shortcutAria('B')}
    onClick={() => onListChange(true)}><MenuIcon /></Button>;
}

function SettingsNavigation({ route, settings, plus, translate: t, onNavigate, legacyNativeTabs }: AppFrameProps) {
  const [query, setQuery] = useState('');
  const matches = (label: string) => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  return <nav className="settings-menu" id="settingsNav" aria-label={t('app.settings')}>
    <label className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')} />
    </label>
    {settingsGroups.map(([group, heading, rows]) => <section className="settings-group" key={group}>
      <h3>{t(heading)}</h3>
      {rows.map(([id, button, panel, key]) => {
        const extension = settings.find(entry => entry.id === id);
        const label = extension?.label ?? t(key);
        const hostControlled = ['general', 'browser', 'plus'].includes(id);
        const plusHidden = plusSettings.has(id) && (!plus.connected || (id === 'operator' && !plus.operator));
        const legacy = legacyNativeTabs && !frameSettings.includes(id) && !(migratedDesktopPages.has(id) && extension?.loadBody);
        return <Button key={id} id={button} aria-controls={panel}
          aria-pressed={route.path[0] === id && ['settings', 'account'].includes(route.area)}
          hidden={plusHidden || (id === 'plus' && extension?.loadBody && !plus.available) || (extension?.requiresPlus && !plus.connected)
            || (extension?.visible === false) || (hostControlled && (legacy || !extension))} className={matches(label) ? undefined : 'setting-mismatch'}
          onClick={legacy ? undefined : () => onNavigate({ area: accountSettings.has(id) ? 'account' : 'settings', path: [id] })}>
          <SettingsIcon name={id} />{label}
        </Button>;
      })}
      {settings.filter(entry => entry.group === group && !settingsPages.some(([id]) => id === entry.id)).map(entry =>
        <Button key={entry.id} id={`frame-setting-${entry.id}`} aria-controls="frameSettingBody"
          aria-pressed={route.path[0] === entry.id && ['settings', 'account'].includes(route.area)}
          hidden={entry.visible === false || !matches(entry.label) || (entry.requiresPlus && !plus.connected)}
          onClick={() => onNavigate({ area: ['profile', 'account', 'organization', 'operator'].includes(group) ? 'account' : 'settings', path: [entry.id] })}>
          <SettingsIcon name={entry.id} />{entry.label}
        </Button>)}
    </section>)}
  </nav>;
}

function SettingsPanels({ route, settings, plus, translate: t, onNavigate, onExternal, onListChange, narrow, legacyNativeTabs }: AppFrameProps) {
  const id = route.path[0];
  const available = (!plusSettings.has(id) || plus.connected) && (id !== 'operator' || plus.operator)
    && (id !== 'plus' || plus.available || !settings.some(entry => entry.id === id && entry.loadBody));
  const active = available && ['settings', 'account'].includes(route.area) ? id : '';
  const entry = settings.find(setting => setting.id === active);
  const allowed = entry?.visible !== false && (!entry?.requiresPlus || plus.connected);
  const Body = allowed ? entry?.Body : undefined;
  const loadBody = allowed ? entry?.loadBody : undefined;
  const details = { path: route.path.slice(1), active: true,
    navigate: (path: readonly string[]) => onNavigate({ area: route.area, path: [active, ...path] }),
    closeList: () => { if (narrow) onListChange(false); } };
  const body = loadBody ? <LazySettingBody key={active} load={loadBody} section={details} translate={t} /> : Body && <Body {...details} />;
  const usesDesktopPanel = !legacyNativeTabs || (migratedDesktopPages.has(active) && loadBody);
  const desktopRow = body && usesDesktopPanel && !frameSettings.includes(active) && settingsPages.find(([id]) => id === active);
  return <>
    {settingsPages.filter(([id]) => frameSettings.includes(id)).map(([id, , panel]) => {
      return <section key={id} id={panel} hidden={id !== active}>
        {id === active && (body || <SettingFallback id={id} plus={plus} translate={t} onExternal={onExternal} />)}
      </section>;
    })}
    {desktopRow && <section id={desktopRow[2]} aria-label={entry?.label ?? t(desktopRow[3])}>{body}</section>}
    <section id="frameSettingBody" hidden={!body || Boolean(desktopRow) || frameSettings.includes(active)}>
      {body && !desktopRow && !frameSettings.includes(active) && body}
    </section>
  </>;
}

function SettingFallback({ id, plus, translate: t, onExternal }: Pick<AppFrameProps, 'plus' | 'translate' | 'onExternal'> & { id: string }) {
  const destination = {
    organization: { href: 'https://app.pleiad.dev/settings/organization', label: t('app.frame.openOrganization') },
    billing: { href: 'https://app.pleiad.dev/settings/billing', label: t('app.frame.openBilling') },
    operator: { href: 'https://account.pleiad.dev/admin/tenant-billing', label: t('app.frame.openOperator') },
  }[id];
  if (destination) return <a className="btn" href={destination.href} onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onExternal(destination.href);
  }}>{destination.label}</a>;
  if (id === 'profile' || (id === 'local-account' && plus.connected)) return <p>{plus.email}</p>;
  return <p>{t('app.frame.localAccount')}</p>;
}

export function AppFrame(props: AppFrameProps) {
  const desktopEntries = useMemo(() => props.desktopSettings
    ? desktopSettingsEntries(props.desktopSettings, props.translate) : [],
  [props.desktopSettings, props.translate]);
  const settings = [...props.settings, ...desktopEntries.filter(entry => !props.settings.some(setting => setting.id === entry.id))];
  const { route, translate: t, outlets, onNavigate, onListChange, narrow } = props;
  const areas = [
    { id: 'chats', label: t('channels:side.face.chats'), icon: <ChatIcon /> },
    { id: 'channels', label: t('channels:side.face.channels'), icon: <BotIcon /> },
    { id: 'pages', label: t('app.frame.pages'), icon: <SolidRailIcon name="pages" /> },
  ].map<FrameArea>(area => ({ ...area, ...props.areas.find(entry => entry.id === area.id) }))
    .concat(props.areas.filter(entry => !['chats', 'channels', 'pages'].includes(entry.id)));
  const area = areas.find(item => item.id === route.area);
  const label = area?.label ?? (route.area === 'account' ? t('app.frame.account') : t('app.settings'));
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
    {createPortal(<Rail {...props} areas={areas} />, outlets.rail)}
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
    {createPortal(<>
      <SettingsPanels {...props} settings={settings} />
      {props.legacyNativeTabs && <ExistingSettingsPanels
        apiKeys={!settings.some(entry => entry.id === 'apiKeys' && entry.loadBody)}
        browser={!settings.some(entry => entry.id === 'browser' && entry.loadBody)}
        context={!settings.some(entry => entry.id === 'context' && entry.loadBody)}
        plus={!settings.some(entry => entry.id === 'plus' && entry.loadBody)}
        remote={!settings.some(entry => entry.id === 'remote' && entry.loadBody)}
        setup={!settings.some(entry => entry.id === 'setup' && entry.loadBody)}
        usage={!settings.some(entry => entry.id === 'usage' && entry.loadBody)}
        input={!settings.some(entry => entry.id === 'input' && entry.loadBody)}
        notifications={!settings.some(entry => entry.id === 'notify' && entry.loadBody)} />}
    </>, outlets.settingsBody)}
  </>;
}
