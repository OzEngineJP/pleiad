import { Dialog } from '../components/Dialog';
import { FolderBrowser } from '../composer/WorkspacePlacePop';
import { HostView, useSettingsHost } from './SettingsHost';
import { SelectedHostKind } from '../patterns/useShows';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LazySettingBody } from './LazySettingBody';
import { ScopedSection, scopeOfPage, useScopeFolders, type ScopeChoice, type SettingsScopeSource } from './settings-scope';
import { SettingsPageSlotsContext } from './settings-page-slots';
import { showSettingField } from './settings-target';
import { SettingsSectionJumpContext } from './PlusSettingsEntry';
import { PlusBrowserPage, PlusPageContext, PlusWorkspacePage } from './settings/plus-page';
import { Tabs } from '../components/Tabs';
import type { AppRoute, FrameSectionProps, FrameState, SettingsPage, Translate } from './types';
import type { WorkspaceItem } from '../workspace-pages/workspaces';

/** 開いているページ・タブ（web/settings-pages.mjs の settingsPlace） */
export interface SettingsPlace { page: SettingsPage; tab?: string; rest: readonly string[] }

interface Props extends Pick<FrameState, 'plus' | 'plusSections'> {
  hostId?: string;
  place?: SettingsPlace;
  scopeSource?: SettingsScopeSource;
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
  onExternal: (url: string) => void;
  onListChange: (open: boolean) => void;
  narrow: boolean;
  currentWorkspace?: WorkspaceItem;
  /** 検索で選んだ欄と、それがあるページ・タブ（at）。n は同じ欄を選び直したときにも示し直すための通し番号 */
  field?: { at: string; label: string; n: number };
  /** 節を並べる古い Plus の本文で、左の列の節を押した・押し直したとき */
  jump?: { id: string; n: number };
}

/** 設定の本文。1 ページを、見出し（名前・範囲・操作）とタブの下に描く。開いていないページは描かない */
export function SettingsBody({ hostId, place, plus, plusSections, scopeSource, translate: t, onNavigate, onExternal, onListChange, narrow, currentWorkspace, field, jump }: Props) {
  const lane = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ actions, lead }), [actions, lead]);
  const plusPage = useMemo(() => ({
    plus, plusSections, workspace: currentWorkspace, onExternal,
    openSettings: (path: string) => onNavigate({ area: 'settings', path: path.split('/') }),
  }), [plus, plusSections, currentWorkspace, onExternal, onNavigate]);

  // 範囲は設定の画面に 1 つ。ページやタブを替えても、選んだ範囲とフォルダーのまま
  const [choice, setChoice] = useState<ScopeChoice>({});
  const choose = (next: ScopeChoice) => setChoice(prev => ({ ...prev, ...next }));
  const page = place?.page;
  const scopes = page?.id === 'plugins' && place?.tab === 'outside' && (scopeSource?.hosts?.list().length ?? 0) > 1 ? undefined : page?.scopes;
  // 選んだ範囲では中身が無いタブは出さない。開いていたタブが消えたら先頭のタブを出す（道筋は変えないので、範囲を戻せば元のタブに戻る）。
  // 扱う PC は出すタブで決まるので、PC と範囲で変わる分（on）は、PC が決まった後に見る
  const tabsOn = (on?: Pick<ReturnType<typeof useSettingsHost>, 'remote' | 'kind' | 'sources'>) => (page?.tabs ?? []).filter(item => {
    if (page?.id === 'access' && !on) return true;
    if (page?.id === 'access' && on?.remote) return item.id === 'browser' || (on.kind === 'pc' &&
      (item.id === 'computer' || on.sources?.setup?.shell?.agents().some(agent => agent.capabilities?.nativeShellOff)));
    return page?.entry?.tabVisible?.(item.id, on && scopes && scopeOfPage(scopes, choice)) !== false;
  });
  const tabOf = (items: ReturnType<typeof tabsOn>) => !items.length || items.some(item => item.id === place?.tab) ? place?.tab : items[0].id;
  const host = useSettingsHost(page ? scopeSource?.hosts : undefined, page?.id ?? '', tabOf(tabsOn()), scopes && scopeOfPage(scopes, choice), hostId, onNavigate,
    () => choose({ scope: 'host' }));
  const source = host.remote ? host.sources?.scope : scopeSource;
  const folders = useScopeFolders(scopes?.includes('folder') && (choice.scope !== 'account' || !hostId || hostId === host.id) ? source : undefined, hostId);
  const [owner, setOwner] = useState(hostId);
  if (owner !== hostId) {
    setOwner(hostId);
    setChoice({});
  }
  const [picker, setPicker] = useState<{ finish(path: string | null): void }>();
  const [error, setError] = useState('');
  const selected = useMemo(() => {
    const sources = host.sources;
    if (!sources?.scope?.listFolders) return sources;
    const chooseFolder = () => new Promise<string | null>(resolve => {
      setError('');
      setPicker({ finish(path) { setPicker(undefined); resolve(path); } });
    });
    return { ...sources, scope: { ...sources.scope, chooseFolder },
      apiKeys: sources.apiKeys && { ...sources.apiKeys, chooseFolder } };
  }, [host.sources]);
  useLayoutEffect(() => () => setPicker(undefined), [selected]);
  const mixed = host.position === 'section';
  // 右の欄などから「フォルダーの範囲で」開かれたとき（道筋の残りが ['folder', 符号化したパス]）、範囲をそのフォルダーに合わせる（開かれるたびに 1 度）
  const asked = place?.rest[0] === 'folder' ? place.rest[1] : undefined;
  const addFolder = folders.add;
  useEffect(() => {
    if (!asked) return;
    let path = asked;
    try { path = decodeURIComponent(asked); } catch { /* 符号化されていない文字列はそのまま */ }
    addFolder(path);
    setChoice({ scope: 'folder', folderId: path });
  }, [asked, page?.id, addFolder, hostId]);

  // 別のページ・タブへ移ったら、本文は先頭から。古い Plus の節は同じ本文の中なので、節へ送るのに任せる
  const view = page && (page.stacked ? page.entryId : `${page.id}/${place?.tab ?? ''}`);
  const before = useRef<{ view?: string; page?: string }>({});
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { view, page: page?.id };
    if (!view || was.view === view) return;
    const scroller = lane.current?.closest<HTMLElement>('.settings-content');
    if (scroller) scroller.scrollTop = 0;
    if (was.page === page?.id) return;
    // ページが替わったら見出しへ焦点を移し、読み上げに名前を伝える。左の列の行を押したとき・設定を開いたとき（広い画面）は、焦点は左の行に置く
    const focused = document.activeElement;
    const kept = focused instanceof HTMLElement && focused.tabIndex >= 0 && !lane.current?.contains(focused);
    if (narrow || (was.page && !kept)) heading.current?.focus({ preventScroll: true });
  }, [view, page?.id, narrow]);

  // 検索で選んだ欄を示す（同じ欄を選び直したときも）。前のページに同じ名前の欄があっても、選んだページが開くまでは探さない
  const wanted = page && field && (field.at === page.id || field.at === `${page.id}/${place?.tab ?? ''}`) ? field : undefined;
  useEffect(() => wanted && view && body.current ? showSettingField(body.current, wanted.label) : undefined, [wanted, view]);

  if (!place || !page) return null;
  const { entry } = page;
  const tabs = tabsOn(host).map(item => page.id === 'remote' && item.id === 'allow' && host.picked
    ? { ...item, label: t('settingsHost.connect', { name: host.picked }) } : item);
  const tab = tabOf(tabs);
  const details: FrameSectionProps = {
    // 全部の節を並べる本文（古い Plus）は、道筋の先頭で節を受け取り、自分で送る
    ...(page.stacked && page.sectionId ? { path: [page.sectionId, ...place.rest] } : { path: place.rest, section: page.sectionId }),
    tab, active: true,
    closeList: () => { if (narrow) onListChange(false); },
    navigate: next => onNavigate({ area: 'settings', path: [...page.id.split('/'), ...next] }),
  };
  function content() {
    if (entry?.loadBody) return <LazySettingBody key={JSON.stringify([page!.stacked ? page!.entryId : page!.id, mixed ? undefined : host.id])} load={entry.loadBody} section={details} translate={t} />;
    if (entry?.Body) return <entry.Body {...details} />;
    // ブラウザー版で Plus の契約が無いとき（古い Plus・読めなかったとき）は、枠が組み立てるページ
    if (page!.id === 'profile') return <PlusBrowserPage t={t} />;
    return page!.id === 'workspace' ? <PlusWorkspacePage t={t} /> : null;
  }
  const tabbed = tabs.length > 1;
  const head = (bar?: ReactNode) => <div className="settings-page-head">
    <div className={bar ? 'settings-page-title scoped' : 'settings-page-title'}>
      <h3 id="settingsTitle" className="settings-heading" tabIndex={-1} ref={heading}>{page.title}</h3>
      {bar}
      {host.position === 'heading' && host.button}
      <div className="settings-page-actions" ref={setActions} />
    </div>
    {host.pending}
    {!mixed && host.status}
    <div className="settings-page-lead" inert={host.frozen || undefined} ref={setLead} />
    {tabbed && <Tabs className="settings-tabs" tabClassName="settings-tab" label={page.title} items={tabs} selected={tab ?? ''} panelId={page.panel}
      onSelect={tab => onNavigate({ area: 'settings', path: [...page.id.split('/'), tab] })} />}
  </div>;
  const main = <div className="settings-page-body" inert={!mixed && host.frozen || undefined} id={page.panel} ref={body} data-page={page.id} data-tab={tab}
    {...(tabbed ? { role: 'tabpanel', 'aria-labelledby': `${page.panel}-tab-${tab}` } : { role: 'region', 'aria-labelledby': 'settingsTitle' })}>
    <HostView.Provider value={{ ...host, sources: selected }}>
      <SelectedHostKind.Provider value={host.kind}>
        {(mixed || !host.blocked) && content()}
      </SelectedHostKind.Provider>
    </HostView.Provider>
  </div>;
  return <PlusPageContext.Provider value={plusPage}>
    <SettingsSectionJumpContext.Provider value={jump}>
      <SettingsPageSlotsContext.Provider value={slots}>
        <div className="settings-lane" ref={lane}>
          {picker && source?.listFolders && <Dialog label={host.name ?? ''} onClose={() => picker.finish(null)}>
            <h2>{host.name}</h2>
            {error && <p role="alert">{error}</p>}
            <FolderBrowser start="" listFolders={source.listFolders} onChoose={picker.finish} onError={setError} />
          </Dialog>}
          {scopes
            ? <ScopedSection key={host.id} scopes={scopes} source={selected?.scope ?? source} hostButton={host.button} folders={folders} choice={choice} onChoose={choose} head={head}>{main}</ScopedSection>
            : <>{head()}{main}</>}
        </div>
      </SettingsPageSlotsContext.Provider>
    </SettingsSectionJumpContext.Provider>
  </PlusPageContext.Provider>;
}
