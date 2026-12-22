import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { ShownButton } from '../components/Shown';
import { Input } from '../components/Input';
import { ChevronIcon, SearchIcon, SettingsCategoryIcon } from './icons';
import { settingsGroups } from '../../frame-settings.mjs';
import { categoryOf, entryHidden, isRegistered, registeredCategory, rowHidden, settingsNavId, settingsNavPath } from './settings-categories';
import type { AppRoute, FrameState, SettingsCategory, Translate } from './types';

interface Props extends Pick<FrameState, 'route' | 'settings' | 'plus' | 'settingsHost'> {
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
  /** 本文で今読んでいる項目（下へ送ると変わる）。2 段目の行に印を付ける。無ければ開いている項目 */
  current?: string;
  /** 2 段目の行を押したとき（本文の中のその項目へ移る）。無ければ onNavigate でその項目を開く */
  onJump?: (id: string) => void;
  /** 幅が狭い（左の列が引き出し）。分類を押しても引き出しを閉じず、項目を選ばせる */
  narrow?: boolean;
  onListChange?: (open: boolean) => void;
  /** 今開いているワークスペースの名前（下の段の見出し。個人は「個人」） */
  workspaceName?: string;
}

interface Link {
  id: string; entryId: string; sectionId?: string; button: string; panel: string;
  label: string; keywords: string[]; hidden: boolean; warning?: string; sub?: string;
}

const entryFirstSection = (settings: readonly { id: string; sections?: ReadonlyArray<{ id: string }> }[], id?: string) =>
  id ? settings.find(entry => entry.id === id)?.sections?.[0]?.id : undefined;

/**
 * 設定の左の列。1 段目は分類、2 段目はその分類の項目。開いている分類だけ 2 段目を広げる（開いている分類を押すとたたむ）。
 * 検索すると、名前が合う項目のある分類をすべて広げ、合わない項目と分類を隠す。
 */
export function SettingsNavigation({ route, settings, plus, settingsHost, translate: t, onNavigate, current, onJump, narrow, onListChange, workspaceName }: Props) {
  const [query, setQuery] = useState('');
  const [collapsedFor, setCollapsedFor] = useState<SettingsCategory>();
  const nav = useRef<HTMLElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const term = query.trim().toLocaleLowerCase();
  const matches = (labels: readonly string[]) => labels.some(label => label.toLocaleLowerCase().includes(term));
  const open = route.area === 'settings' ? (route.path[0] === 'computer' ? 'browser' : route.path[0]) : undefined;
  const openSection = route.area === 'settings' ? route.path[1] : undefined;
  const active = categoryOf(open, settings);
  const openFirstSection = entryFirstSection(settings, open);
  const openLinkId = open ? settingsNavId(open, openSection ?? openFirstSection) : undefined;
  // 設定を開いたとき、焦点は開いた項目の行へ（開く前はその行がたたまれていて、web/onboarding.mjs の open が焦点を置けない）
  const opened = useRef(false);
  useLayoutEffect(() => {
    const was = opened.current;
    opened.current = Boolean(open);
    if (!openLinkId || was || narrow || nav.current?.contains(document.activeElement)) return;
    buttons.current.get(openLinkId)?.focus();
  }, [open, openLinkId, narrow]);
  const jump = (id: string) => onJump ? onJump(id) : onNavigate({ area: 'settings', path: settingsNavPath(id) });
  const categories = settingsGroups.map(([category, heading, rows]) => {
    const links: Link[] = rows.map(([id, button, panel, key]) => {
      const extension = settings.find(entry => entry.id === id);
      const label = extension?.label ?? t(key);
      // 契約が無いときは、アカウントはアカウント、ワークスペースは請求・ストレージ・組織・各節の名前でも見つかるようにする
      // （契約があるときは、固定の行ごと隠れ、Plus が返した項目・節が自分の名前で並ぶ）
      // 「使用量」はエージェントのページの中にあるので、その名前でも見つかるようにする
      const keywords = id === 'plus'
        ? [label, t('settings.plus.account')]
        : id === 'workspace'
          ? [label, t('app.frame.consumption'), t('app.frame.storage'), t('app.frame.organization'),
            t('settings.workspace.overview'), t('settings.workspace.members'), t('settings.workspace.hosts'),
            t('settings.workspace.policy'), t('settings.workspace.usage'), t('settings.workspace.storage'), t('settings.workspace.admin')]
          : id === 'setup' ? [label, t('settings.nav.usage')] : [label];
      return { id, entryId: id, button, panel, label, keywords, hidden: rowHidden(id, settings, plus),
        warning: extension?.warning === true ? extension.warningLabel ?? label : undefined };
    });
    for (const entry of settings) if (isRegistered(entry) && registeredCategory(entry) === category) {
      const hidden = entryHidden(entry, plus);
      if (!entry.sections?.length) {
        links.push({ id: entry.id, entryId: entry.id, button: `frame-setting-${entry.id}`, panel: 'frameSettingBody',
          label: entry.label, sub: entry.sub, keywords: [entry.label, ...(entry.sub ? [entry.sub] : [])], hidden });
        continue;
      }
      // 分類で並べる Plus の項目は、項目自身でなく節を 2 段目に並べる。開くと同じ本文のその節へ移る
      for (const section of entry.sections) {
        const id = settingsNavId(entry.id, section.id);
        links.push({ id, entryId: entry.id, sectionId: section.id, button: `frame-setting-${entry.id}-${section.id}`,
          panel: 'frameSettingBody', label: section.label,
          keywords: [entry.label, section.label, ...(entry.sub ? [entry.sub] : [])], hidden });
      }
    }
    const shown = links.filter(link => !link.hidden);
    const found = shown.filter(link => matches(link.keywords));
    return { category, label: t(heading), links, first: shown[0]?.id, empty: !shown.length, found: found.length > 0 };
  });
  // 左の列は 2 段。上の段はアカウントとこの PC に保存する分類（運営者も上に入る）、下の段は今のワークスペースの分類だけ。
  // 段の見出しは今の見出しの部品（.settings-workspace-name）で、区切りは間だけ（線・地の色は使わない）
  const upper = categories.filter(entry => entry.category !== 'workspace');
  const lower = categories.filter(entry => entry.category === 'workspace');
  const showing = (entry: typeof categories[number]) => !entry.empty && (!term || entry.found);
  const renderCategory = ({ category, label, links, first, empty, found }: typeof categories[number]) => {
    const expanded = term ? found : category === active && collapsedFor !== category;
    const linksId = `settings-category-${category}-links`;
    return <div className="settings-category" key={category} hidden={empty || (Boolean(term) && !found)}>
      {/* 開いている分類の印は aria-current。aria-pressed にすると、設定を開いたときの焦点（web/onboarding.mjs）が分類へ行く */}
      <Button id={`settings-category-${category}`} className="settings-category-button"
        aria-current={category === active ? 'true' : undefined} aria-expanded={expanded} aria-controls={linksId}
        onClick={() => {
          if (category === active) { setCollapsedFor(collapsedFor === category ? undefined : category); return; }
          if (!first) return;
          setCollapsedFor(undefined);
          onNavigate({ area: 'settings', path: settingsNavPath(first) });
          // 引き出しでは、分類を選んだら閉じずに中の項目を選ばせる
          if (narrow) onListChange?.(true);
        }}>
        <SettingsCategoryIcon name={category} /><span className="settings-category-name">{label}</span>
        <ChevronIcon className="settings-category-arrow" />
      </Button>
      <div className={expanded ? 'settings-links' : 'settings-links shut'} id={linksId} inert={!expanded}>
        <div>
          {links.map(link => {
            const pressed = open === link.entryId && (!link.sectionId || (openSection ?? openFirstSection) === link.sectionId);
            const isCurrent = current ? current === link.id : pressed;
            return <ShownButton key={link.id} id={link.button} aria-controls={link.panel} className={matches(link.keywords)
              ? 'settings-link' : 'settings-link setting-mismatch'}
              aria-pressed={pressed} aria-current={isCurrent ? 'location' : undefined}
              aria-label={link.warning} shown={!link.hidden} kind="fast"
              ref={node => { if (node) buttons.current.set(link.id, node); else buttons.current.delete(link.id); }}
              onClick={() => jump(link.id)}>
              {link.sub ? <span className="settings-entry-text">{link.label}<small>{link.sub}</small></span> : link.label}
              {link.warning && <span className="settings-warn" aria-hidden="true">⚠</span>}
            </ShownButton>;
          })}
        </div>
      </div>
    </div>;
  };
  return <nav className="settings-menu" id="settingsNav" ref={nav} aria-label={t('app.settings')}>
    {/* 設定を書く先のホスト（同じ PC の WSL があるときだけ）。選んだホストで変えられる項目だけが下に並ぶ */}
    {settingsHost && settingsHost.hosts.length > 1 && <div className="seg settings-host-seg" role="group" aria-label={t('app.frame.settingsHost')}>
      {settingsHost.hosts.map(host => {
        const selected = host.id === settingsHost.current;
        return <Button key={host.id} className={selected ? 'btn on' : 'btn'} aria-pressed={selected}
          onClick={() => { if (!selected) settingsHost.choose(host.id); }}>{host.name}</Button>;
      })}
    </div>}
    <label className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')} />
    </label>
    {/* 同じ PC の WSL を選んでいる間の項目はそのホストのもの。「アカウントとこの PC」の見出しは出さない（上の切り替えが示す） */}
    {upper.some(showing) && !settingsHost?.current && <div className="settings-workspace-name" data-settings-group="account">{t('app.frame.settingsAccountGroup')}</div>}
    {upper.map(renderCategory)}
    {/* 名前がまだ読めないときは、空の見出しで間（列の gap 2 つぶん = 24px）だけを残す（中身が空なので読み上げにも出ない） */}
    {lower.some(showing) && <div className={workspaceName ? 'settings-workspace-name settings-group-gap' : 'settings-workspace-name'}
      data-settings-group="workspace">{workspaceName}</div>}
    {lower.map(renderCategory)}
  </nav>;
}
