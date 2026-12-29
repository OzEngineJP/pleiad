import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { ShownButton } from '../components/Shown';
import { useShows } from '../patterns/useShows';
import { WarnMark } from '../patterns/WarnMark';
import { settingsGroups } from '../../frame-settings.mjs';
import { settingsHits } from '../../settings-search.mjs';
import { CloseIcon, SearchIcon, SettingsIcon } from './icons';
import type { SettingsCategory, SettingsPage, Translate } from './types';

interface Props {
  pages: readonly SettingsPage[];
  /** 開いているページの ID（設定を開いていなければ無い） */
  current?: string;
  translate: Translate;
  /** 行・検索の結果を押したとき。field は、開いた後に示す欄の名前 */
  onOpen: (path: readonly string[], field?: string) => void;
  /** 幅が狭い（左の列が引き出し） */
  narrow?: boolean;
  /** 今開いているワークスペースの名前（まとまりの見出し。個人は「個人」） */
  workspaceName?: string;
}

/** 検索に当たった字だけを強める */
function Marked({ text, term }: { text: string; term: string }) {
  const at = text.toLocaleLowerCase().indexOf(term);
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
}

/**
 * 設定の左の列。見出しで区切った 1 段の一覧で、1 行が 1 ページ。
 * 検索すると、ページ・タブ・欄の名前（前の名前でも）を探し、当たったものを場所と一緒に並べる
 */
export function SettingsNavigation({ pages, current, translate: t, onOpen, narrow, workspaceName }: Props) {
  // ホストの種類が分かった・変わったときに描き直す（出さないページは pages の hidden、出さない欄は settingsHits が決める）
  const shows = useShows();
  const [query, setQuery] = useState('');
  const nav = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const term = query.trim().toLocaleLowerCase();
  const groupLabel = (group: SettingsCategory) =>
    group === 'workspace' ? workspaceName ?? '' : t(settingsGroups.find(([id]) => id === group)![1]);
  const hits = term ? settingsHits({ term, pages, t, shows, groupLabel }) : [];
  const order = term ? hits.map(hit => hit.id) : pages.filter(page => !page.hidden).map(page => page.id);

  // 設定を開いたとき、焦点は開いたページの行へ。引き出し（狭い画面）は閉じているので、本文の見出しが受け取る
  const opened = useRef(false);
  useLayoutEffect(() => {
    const was = opened.current;
    opened.current = Boolean(current);
    if (current && !was && !narrow && !nav.current?.contains(document.activeElement)) rows.current.get(current)?.focus();
  }, [current, narrow]);

  /** 上下の矢印で、検索の欄と行の間を移る */
  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    const at = order.findIndex(id => rows.current.get(id) === event.target);
    const searching = event.target === input.current;
    if (at < 0 && !searching) return;
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1
      : searching ? undefined : event.key === 'Home' ? 0 : event.key === 'End' ? order.length - 1 : undefined;
    if (next === undefined || (searching && event.key === 'ArrowUp')) return;
    event.preventDefault();
    if (next < 0) input.current?.focus();
    else rows.current.get(order[next])?.focus();
  }
  function clear() { setQuery(''); input.current?.focus(); }
  const keep = (id: string) => (node: HTMLButtonElement | null) => { if (node) rows.current.set(id, node); else rows.current.delete(id); };

  return <nav className="settings-menu" id="settingsNav" ref={nav} aria-label={t('app.settings')} onKeyDown={move}>
    <div className="settings-search"><SearchIcon />
      <Input type="search" id="settingsSearch" ref={input} value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('app.frame.searchSettings')} placeholder={t('app.frame.searchSettings')}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          // Esc は、字があれば検索をやめるだけ（設定は閉じない）
          if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); }
          else if (event.key === 'Enter' && hits[0]) { event.preventDefault(); onOpen(hits[0].path, hits[0].field); }
        }} />
      {query && <Button className="settings-search-clear" aria-label={t('settings.search.clear')} onClick={clear}><CloseIcon /></Button>}
    </div>
    {!term && <div className="settings-pages">
      {settingsGroups.map(([group]) => {
        const own = pages.filter(page => page.group === group);
        const label = groupLabel(group);
        return <section className="settings-group" key={group} data-settings-group={group} hidden={own.every(page => page.hidden)} aria-label={label || undefined}>
          <h2>{label}</h2>
          {own.map(page => <ShownButton key={page.id} id={page.button} className="settings-link" kind="fast" shown={!page.hidden}
            ref={keep(page.id)} aria-current={page.id === current ? 'page' : undefined} aria-label={page.warning}
            onClick={() => onOpen(page.id.split('/'))}>
            <SettingsIcon name={page.icon} />
            {page.sub ? <span className="settings-entry-text">{page.label}<small>{page.sub}</small></span> : <span>{page.label}</span>}
            {page.warning && <WarnMark />}
          </ShownButton>)}
        </section>;
      })}
    </div>}
    {term && <div className="settings-hits">
      <p className={hits.length ? 'visually-hidden' : 'settings-nohit'} role="status">
        {hits.length ? t('settings.search.count', { count: hits.length }) : t('settings.search.none', { query: query.trim() })}
      </p>
      {hits.map(hit => <Button key={hit.id} className="settings-link settings-hit" ref={keep(hit.id)} onClick={() => onOpen(hit.path, hit.field)}>
        <span><Marked text={hit.label} term={term} /></span><small>{hit.where}</small>
      </Button>)}
    </div>}
  </nav>;
}
