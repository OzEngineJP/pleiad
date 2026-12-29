import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SettingSection } from '../patterns/SettingSave';
import { LazySettingBody } from './LazySettingBody';
import { SettingsNavigation } from './SettingsNavigation';
import { desktopSettingsEntries, type DesktopSettingsSources } from './desktopSettings';
import { AccountMenu } from './AccountMenu';
import { NavHistoryOverlays } from './NavHistory';
import { WorkspaceRail } from './WorkspaceRail';
import { PlusBrowserPage, PlusPageContext, PlusWorkspacePage } from './settings/plus-page';
import { SettingsSectionJumpContext } from './PlusSettingsEntry';
import { ScopedSection, ScopeRun, useScopeFolders, useScopePages } from './settings-scope';
import { categoryOf, hasContract, registeredCategory, rowHidden, settingsNavPath } from './settings-categories';
import { useShows } from '../patterns/useShows';
import { shortcutAria, shortcutLabel } from '../../keyboard.mjs';
import { personName } from '../../plus-profile.mjs';
import { Button } from '../components/Button';
import { TabList, TabPanel } from '../components/Tabs';
import { useShownMotion } from '../components/useShownMotion';
import { BackIcon, BellIcon, BrandIcon, ChannelIcon, ChatIcon, CloseIcon, ListIcon, MenuIcon, RoutineIcon, SearchIcon, SettingsIcon, SolidRailIcon } from './icons';
import { settingsGroups, settingsPages } from '../../frame-settings.mjs';
import { frameHash } from '../../frame-routes.mjs';
import './settings-frame.css';
import type { AppRoute, FrameArea, FrameSectionProps, FrameState, SettingsEntry, Translate } from './types';
import type { WorkspaceItem, WorkspaceSwitcher, WorkspaceSwitcherState } from '../workspace-pages/workspaces';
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

/** 左の列の 2 段目の行で移る先。n は同じ項目を押し直したときにも移り直すための通し番号 */
interface SettingsJump { id: string; smooth: boolean; n: number }

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// 項目の見出しを、本文の上の端から少し下げて置く（.settings-content の上の余白と同じ）
const SECTION_GAP = 14;
// 読んでいる項目は、本文の上の端からこの位置を越えた見出しの項目
const READING_EDGE = 36;
// 押した項目へ動いている間は、読んでいる項目を送りで変えない
const JUMP_LOCK_MS = 650;
// 押した項目の位置を、後から読み込まれる本文に合わせて置き直す時間（本文の大きさが変わるたびに延びる。ただし最長まで）
const FOLLOW_MS = 1500;
const FOLLOW_MAX_MS = 6000;
/** 節が入っている連なりの、貼りつく帯の高さ（帯の無い節は 0）。見出しを帯の下に置くために、置く位置から引く */
const slotOf = (run: Element | null | undefined) =>
  run?.classList.contains('settings-scope-run') && run.firstElementChild?.classList.contains('settings-scope-slot') ? run.firstElementChild as HTMLElement : undefined;
const bandHeightOf = (section: HTMLElement) => slotOf(section.parentElement)?.offsetHeight ?? 0;
/** 本文の上の端に貼りついている帯の高さ（無ければ 0）。読んでいる項目を、帯の下の見出しで決めるために足す */
const stuckBandHeight = (lane: HTMLElement, scrollerTop: number) => {
  for (const run of Array.from(lane.children)) {
    const slot = slotOf(run);
    if (!slot) continue;
    const rect = slot.getBoundingClientRect();
    if (rect.height > 0 && rect.top <= scrollerTop + 1 && run.getBoundingClientRect().bottom > scrollerTop) return rect.height;
  }
  return 0;
};
/** 項目ごとの節・見出しを Map に入れる ref（描かれたら入れ、外れたら除く） */
const keep = <T extends HTMLElement>(nodes: Map<string, T>, id: string) => (node: T | null) => {
  if (node) nodes.set(id, node);
  else nodes.delete(id);
};

function SettingsPanels({ route, settings, plus, plusSections, desktopSettings, settingsScope, translate: t, onNavigate, onExternal, onListChange, narrow,
  jump, onRead, currentWorkspace }: AppFrameProps & { jump?: SettingsJump; onRead: (id: string) => void; currentWorkspace?: WorkspaceItem }) {
  const id = route.path[0] === 'computer' ? 'browser' : route.path[0];
  const available = id !== 'plus' || plus.available || !settings.some(entry => entry.id === id && entry.loadBody);
  const active = available && route.area === 'settings' ? id : '';
  const lane = useRef<HTMLDivElement>(null);
  // 重ねた項目の節と見出し（項目の ID ごと）。押した項目へ送る・読んでいる項目を見るのに使う
  const sectionNodes = useRef(new Map<string, HTMLElement>());
  const headingNodes = useRef(new Map<string, HTMLHeadingElement>());
  const lockedUntil = useRef(0);
  // Plus の設定の契約（web/plus-settings-contract.mjs）の項目があるときは、その項目が左の列に並ぶので、Pleiad Plus の入口のページは出さない
  const contract = hasContract(settings);
  const shows = useShows();
  const closeList = () => { if (narrow) onListChange(false); };
  function bodyOf(entryId: string, path: readonly string[]) {
    const entry = settings.find(setting => setting.id === entryId);
    const allowed = entry?.visible !== false && (!entry?.requiresPlus || plus.connected);
    const details = { path, active: true, closeList,
      navigate: (next: readonly string[]) => onNavigate({ area: 'settings', path: [entryId, ...next] }) };
    if (allowed && entry?.loadBody) return <LazySettingBody key={entryId} load={entry.loadBody} section={details} translate={t} />;
    const Body = allowed ? entry?.Body : undefined;
    if (Body) return <Body {...details} />;
    // Pleiad Plus・ワークスペースのページ。デスクトップ版は loadBody、ブラウザー版（契約が無いとき）は枠が組み立てる同じ並びのページ
    if (entryId === 'plus' && !contract) return <PlusBrowserPage t={t} />;
    if (entryId === 'workspace' && !contract) return <PlusWorkspacePage t={t} />;
    return undefined;
  }
  // 固定の行（web/frame-settings.mjs）の項目は、同じ分類の項目を上から順に重ねて 1 枚のページにする。登録された項目はその項目だけ
  const category = settingsGroups.find(([, , rows]) => rows.some(([rowId]) => rowId === active));
  const sections = (category?.[2] ?? []).filter(([rowId]) => shows(`page.${rowId}`) && (rowId === active || !rowHidden(rowId, settings, plus)))
    .map(([rowId, , panel, key]) => {
      const entry = settings.find(setting => setting.id === rowId);
      return { id: rowId, panel, label: entry?.label ?? t(key), scopes: entry?.scopes, bandActions: entry?.bandActions,
        body: bodyOf(rowId, rowId === active ? route.path.slice(1) : []) };
    }).filter(section => section.body);
  const solo = category ? undefined : active ? bodyOf(active, route.path.slice(1)) : undefined;
  const soloBody = useShownMotion<HTMLElement>(Boolean(solo));
  const page = useMemo(() => ({
    plus, plusSections, workspace: currentWorkspace, onExternal,
    openSettings: (setting: string) => onNavigate({ area: 'settings', path: [setting] }),
  }), [plus, plusSections, currentWorkspace, onExternal, onNavigate]);
  const stacked = sections.map(section => section.id).join(' ');
  // 帯のフォルダーの一覧は、範囲を持つ項目があるページでだけ読む
  const scopeSource = settingsScope ?? desktopSettings?.scope;
  const folders = useScopeFolders(sections.some(section => section.scopes) ? scopeSource : undefined);
  // 同じ範囲の選択肢を持つ項目は、1 つの範囲と 1 つの帯を分け合う（画面ごとに別の範囲を持たない）
  const scopePages = useScopePages();
  const groupSize = new Map<string, number>();
  for (const section of sections) if (section.scopes) groupSize.set(section.scopes.join(','), (groupSize.get(section.scopes.join(',')) ?? 0) + 1);
  // 範囲の選択肢が同じ項目が続くところを 1 つの連なりにする（範囲を持たない項目は 1 つずつ）。帯はその連なりの間、上に貼りつく
  const runs: { section: (typeof sections)[number]; index: number }[][] = [];
  sections.forEach((section, index) => {
    const last = runs.at(-1);
    const same = last && section.scopes && last[0].section.scopes?.join(',') === section.scopes.join(',');
    if (same) last.push({ section, index }); else runs.push([{ section, index }]);
  });

  // 右の欄などから「フォルダーの範囲で」開かれたとき（道筋 [項目, 'folder', 符号化したパス]）、帯をそのフォルダーに合わせる（開かれるたびに 1 度）
  const asked = route.area === 'settings' && route.path[1] === 'folder' ? route.path[2] : undefined;
  const askedKey = useRef<string>(undefined);
  const { choose: chooseScope } = scopePages;
  const addFolder = folders.add;
  useEffect(() => {
    if (!asked) { askedKey.current = undefined; return; }
    if (askedKey.current === asked) return;
    askedKey.current = asked;
    let path = asked;
    try { path = decodeURIComponent(asked); } catch { /* 符号化されていない文字列はそのまま */ }
    addFolder(path);
    for (const group of groupSize.keys()) if (group.split(',').includes('folder')) chooseScope(group, { scope: 'folder', folderId: path });
  });

  // 項目を開いた・左の列で項目を押したとき、その見出しを本文の上の端に合わせる。後から読み込まれる本文で位置がずれたら置き直す。
  // 押したとき（jump）だけ、同じ分類の中なら滑らかに動かし、見出しに焦点を置く（一度だけ使う）
  const handled = useRef<number>(undefined);
  useLayoutEffect(() => {
    const request = jump && jump.n !== handled.current && jump.id === active ? jump : undefined;
    handled.current = jump?.n;
    const box = lane.current;
    const scroller = box?.closest<HTMLElement>('.settings-content');
    const target = sectionNodes.current.get(active);
    if (!box || !scroller || !target) return;
    const place = () => target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - SECTION_GAP - bandHeightOf(target);
    // 合わせた直後の送りでは、読んでいる項目を変えない（下の端に届いて見出しが上まで来ない項目でも、開いた項目に印を残す）
    const lock = () => { lockedUntil.current = performance.now() + JUMP_LOCK_MS; };
    let placed = place();
    lock();
    if (request?.smooth && !reducedMotion() && typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: placed, behavior: 'smooth' });
    else scroller.scrollTop = placed;
    if (request) headingNodes.current.get(active)?.focus({ preventScroll: true });
    if (typeof ResizeObserver !== 'function') return;
    const started = performance.now();
    let timer = 0;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) scroller.removeEventListener(type, stop);
    };
    const arm = () => { clearTimeout(timer); timer = window.setTimeout(stop, Math.min(FOLLOW_MS, started + FOLLOW_MAX_MS - performance.now())); };
    const observer = new ResizeObserver(() => {
      const next = place();
      if (Math.abs(next - placed) < 1) return;
      placed = next;
      lock();
      scroller.scrollTop = next;
      arm();
    });
    observer.observe(box);
    arm();
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) scroller.addEventListener(type, stop, { passive: true });
    return stop;
    // 移る先が変わったとき（項目を開いた・押した）だけ合わせ直す。並びが変わった（読み込み・表示の切り替え）だけでは動かさない
  }, [active, jump]);

  // 本文を送ると、読んでいる項目（見出しが上の端を越えた項目。いちばん下まで送ったら最後の項目）を左の列に伝える
  useLayoutEffect(() => {
    const box = lane.current;
    const scroller = box?.closest<HTMLElement>('.settings-content');
    if (!box || !scroller) return;
    const read = () => {
      if (performance.now() < lockedUntil.current) return;
      const targets = stacked.split(' ').flatMap(sectionId => {
        const node = sectionNodes.current.get(sectionId);
        return node ? [{ id: sectionId, node }] : [];
      });
      const scrollerTop = scroller.getBoundingClientRect().top;
      const edge = scrollerTop + READING_EDGE + stuckBandHeight(box, scrollerTop);
      const visible = targets.filter(target => target.node.getBoundingClientRect().bottom > edge);
      const passed = visible.find(target => target.node.getBoundingClientRect().top <= edge);
      const bottom = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const reading = bottom ? targets.at(-1) : passed ?? visible[0] ?? targets.at(-1);
      if (reading) onRead(reading.id);
    };
    scroller.addEventListener('scroll', read, { passive: true });
    return () => scroller.removeEventListener('scroll', read);
  }, [stacked, onRead]);

  return <PlusPageContext.Provider value={page}>
    {sections.length > 0 && <div className="settings-lane" ref={lane}>
      {runs.map(run => {
        const nodes = run.map(({ section, index }) => {
          const icon = <SettingsIcon name={section.id} />;
          // 範囲の帯の中では、印は帯が見出しの前に置く
          const heading = (withIcon: boolean) => <h3 className="settings-heading" tabIndex={-1} ref={keep(headingNodes.current, section.id)}>
            {withIcon && icon}{section.label}
          </h3>;
          return <section key={section.id} id={section.panel} className="settings-section" data-section={section.id} aria-label={section.label}
            ref={keep(sectionNodes.current, section.id)}>
            {section.scopes
              ? <ScopedSection scopes={section.scopes} source={scopeSource} folders={folders} pages={scopePages} id={section.id} index={index}
                bandActions={section.bandActions}
                // i18n-dynamic: ui:settings.scopeTitle.
                pageTitle={(groupSize.get(section.scopes.join(',')) ?? 0) > 1 && category
                  ? ({ scope }) => <h3 className="settings-heading">{t(`settings.scopeTitle.${scope}`, { name: t(category[1]) })}</h3> : undefined}
                title={heading(false)} icon={icon} heading={heading(true)}>
                <SettingSection connection={scopeSource?.stopped} id={section.id}>{section.body}</SettingSection>
              </ScopedSection>
              : <>{heading(true)}<SettingSection connection={scopeSource?.stopped} id={section.id}>{section.body}</SettingSection></>}
          </section>;
        });
        // 同じ範囲の項目が続く間は 1 つの連なり。帯は連なりの上端に貼りつく
        return run[0].section.scopes
          ? <ScopeRun key={run[0].section.id}>{nodes}</ScopeRun>
          : nodes;
      })}
    </div>}
    <section id="frameSettingBody" className="settings-lane" ref={soloBody}>
      <SettingsSectionJumpContext.Provider value={jump}>{solo}</SettingsSectionJumpContext.Provider>
    </section>
  </PlusPageContext.Provider>;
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
  // 設定の左の列の下の段の見出し。個人は「個人」（アカウントの名前は上の段の「アカウント」と紛れる）。ページの上の帯は workspaceName のまま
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
  const settingId = route.path[0] === 'computer' ? 'browser' : route.path[0];
  const setting = settings.find(entry => entry.id === settingId);
  // 固定の行の項目は分類ごとに 1 枚のページなので、見出しは分類の名前。登録された項目はその項目の名前
  const settingGroup = settingsGroups.find(([, , rows]) => rows.some(([id]) => id === settingId));
  const settingLabel = settingGroup ? t(settingGroup[1]) : setting?.label ?? t('app.settings');
  const open = route.area === 'settings' ? settingId : undefined;
  const activeCategory = categoryOf(open, settings);
  const [jump, setJump] = useState<SettingsJump>();
  const [reading, setReading] = useState<{ open?: string; id: string }>();
  const current = reading && reading.open === open ? reading.id : undefined;
  const onRead = useCallback((id: string) => setReading(prev => prev && prev.open === open && prev.id === id ? prev : { open, id }), [open]);
  // 2 段目の行を押したとき。同じ分類の項目なら、開いている 1 枚のページの中をその見出しまで送る（開いた項目も移す）
  function onJump(id: string) {
    const scroller = outlets.settingsBody.closest<HTMLElement>('.settings-content');
    if (!scroller || !settingsPages.some(([rowId]) => rowId === id)) {
      onNavigate({ area: 'settings', path: settingsNavPath(id) });
      setJump(prev => ({ id, smooth: true, n: (prev?.n ?? 0) + 1 }));
      if (narrow) onListChange(false);
      return;
    }
    const same = categoryOf(id, settings) === categoryOf(open, settings);
    const from = scroller.scrollTop;
    if (open !== id || route.path.length > 1) onNavigate({ area: 'settings', path: [id] });
    // 開いた項目が変わると、本文は上の端へ戻される（web/onboarding.mjs）。同じページの中では、元の位置から滑らかに動かす
    if (same) scroller.scrollTop = from;
    setJump(prev => ({ id, smooth: same, n: (prev?.n ?? 0) + 1 }));
    if (narrow) onListChange(false);
  }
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
    {createPortal(<SettingsNavigation {...props} settings={settings} current={current} onJump={onJump} workspaceName={navWorkspaceName || undefined} />, outlets.settingsNav)}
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
      <h2>{settingLabel}</h2>
      {activeCategory === 'workspace' && workspaceName && <span className="settings-top-workspace">{workspaceName}</span>}
      <Button id="backToChat" className="back-chat"><BackIcon />{t('app.backToChat')}</Button>
    </div>, outlets.settingsHeader)}
    {createPortal(<SettingsPanels {...props} settings={settings} jump={jump} onRead={onRead} currentWorkspace={currentWorkspace} />, outlets.settingsBody)}
    <NavHistoryOverlays />
  </>;
}
