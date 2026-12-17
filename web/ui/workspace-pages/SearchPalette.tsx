import { t } from '../../i18n.mjs';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Button, Input } from '../components/Controls';
import { Popover } from '../components/Popover';
import { Icon } from './Icon';
import { placeName } from './tree/PlaceDialogs';
import { pageName, type Place, type SearchResult } from './model';
import type { PagesStore } from './pages-store';

// 一致の前に残す文字数（それより前は「…」で省く。一致が行の右端で切れて見えなくならないように）
const LEAD = 14;

/**
 * 一致した本文の行で、打った語と同じ所を <mark>（太字）にする。検索と同じに、大文字小文字だけを区別せず、全角半角はそのまま比べる。
 * 一致が右の方にあるときは、その少し前から見せる。
 */
function marked(line: string, term: string): ReactNode {
  if (!term) return line;
  const at = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(line);
  if (!at) return line;
  const from = Math.max(0, at.index - LEAD);
  return <>{from > 0 && '…'}{line.slice(from, at.index)}<mark>{at[0]}</mark>{line.slice(at.index + at[0].length)}</>;
}

/** The page search window shared by Ctrl+K/Ctrl+P and the tree's search entry. */
export function SearchPalette({ store, open, onClose, opener }: {
  store: PagesStore; open: (path: string[]) => void; onClose: () => void; opener?: HTMLElement | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [ searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const pages = useStore(store, state => state.pages);
  const states = useStore(store, state => state.placeStates);
  const sections = Boolean(states?.pc && states.plus !== 'none');
  const searched = sections ? [states?.pc && 'pc', states?.plus === 'ready' && 'plus'].filter(Boolean) as Place[] : [undefined];
  const searchKey = searched.join();

  useEffect(() => {
    const text = query.trim();
    setFailed(false);
    setIndex(0);
    if (!text) { setResults([]); setSearching(false); return; }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      void Promise.allSettled(searched.map(place => store.client.request<SearchResult[]>('search', { text, ...(place && { place }) },
        { signal: controller.signal }))).then(answers => {
        if (controller.signal.aborted) return;
        const hits = answers.flatMap(answer => answer.status === 'fulfilled' ? answer.value : []);
        const all = [...hits, ...localHits(text, hits)];
        if (all.length || answers.some(answer => answer.status === 'fulfilled')) setResults(all);
        else setFailed(true);
        setSearching(false);
      });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, store, searchKey]);

  /**
   * 置き場所の検索は保存した題の文字で照らし合わせるので、題が空のまま画面に既定の名前（「新規データベース」など）で出ている
   * ページは答えに入らない。Plus の検索は行も対象にしない。ツリーや画面に出ている名前（保存中の題を含む）でも照らし合わせ、
   * 置き場所の答えに題で入っていないページを足す（同じページを二重に出さない）。
   */
  function localHits(text: string, hits: SearchResult[]): SearchResult[] {
    const term = text.toLocaleLowerCase();
    const { pages: listed, titles } = store.getState();
    const found = new Set(hits.filter(hit => hit.blockId === null && hit.source === 'title').map(hit => hit.pageId));
    return listed
      .filter(page => !page.inline && searched.some(place => place === undefined || page.place === place))
      .filter(page => !found.has(page.id))
      .map(page => ({ page, title: titles[page.id] ?? page.title }))
      .filter(({ page, title }) => pageName({ kind: page.kind, title }).toLocaleLowerCase().includes(term))
      .map(({ page, title }) => ({ pageId: page.id, blockId: null, title, text: pageName({ kind: page.kind, title }), source: 'title' }));
  }

  function kindOf(pageId: string) {
    return pages.find(item => item.id === pageId)?.kind ?? 'page';
  }

  function pathOf(pageId: string) {
    // 「この PC / 公開準備」: 置かれている場所（保存先が 1 つの画面では無し）と、上の親ページ
    const page = pages.find(item => item.id === pageId);
    const names: string[] = [];
    for (let at = page?.parentId; at;) {
      const parent = pages.find(item => item.id === at);
      if (!parent || names.includes(pageName(parent))) break;
      names.unshift(pageName(parent));
      at = parent.parentId;
    }
    return [...(sections && page?.place ? [placeName(page.place)] : []), ...names].join(' / ');
  }

  function choose(result: SearchResult) {
    onClose();
    // 本文の中の一致は、その段落へ移る（題にはフォーカスしない）。題の一致だけ、開いたページの題へ
    if (result.blockId) open([result.pageId, result.blockId]);
    else {
      open([result.pageId]);
      store.setState({ focusTitle: result.pageId });
    }
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!results.length) return;
      event.preventDefault();
      setIndex(current => (current + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
    } else if (event.key === 'Enter' && results[index]) {
      event.preventDefault();
      choose(results[index]);
    }
  }

  // Popover は x を左端として置く（幅は pages.css の .wp-search-pop と同じ。狭い画面でも左右の余白を残して中央に出す）
  const width = Math.min(560, window.innerWidth - 24);
  const anchor = { x: Math.round((window.innerWidth - width) / 2), y: 72 };
  return <Popover anchor={anchor} role="dialog" label={t('workspacePages.searchPalette.title')} opener={opener} onClose={onClose}
    initialFocus={input} className="wp-search-pop">
    <label className="wp-search-pop-input"><Icon name="search" />
      <Input ref={input} type="search" value={query} placeholder={t('workspacePages.pages.search')}
        aria-label={t('workspacePages.pages.search')} onChange={event => setQuery(event.target.value)} onKeyDown={keys} />
    </label>
    {query.trim() !== '' && <div className="wp-search-pop-results" role="listbox" aria-label={t('workspacePages.searchPalette.results')}>
      {failed ? <p>{t('workspacePages.pages.searchFailed')}</p>
        : searching && !results.length ? <p>{t('workspacePages.actions.searching')}</p>
        : results.length ? results.map((result, at) => {
          const kind = kindOf(result.pageId);
          return <Button type="button" role="option" aria-selected={at === index} key={`${result.pageId}-${result.blockId}-${at}`}
            className={at === index ? 'wp-search-hit current' : 'wp-search-hit'}
            onPointerEnter={() => setIndex(at)} onClick={() => choose(result)}>
            <Icon name={kind === 'database' ? 'table' : 'page'} />
            <span className="wp-search-hit-title"><strong>{pageName({ title: result.title, kind })}</strong>
              {pathOf(result.pageId) && <small>{pathOf(result.pageId)}</small>}</span>
            {result.source !== 'title' && result.text && <small className="wp-search-hit-line">{marked(result.text, query.trim())}</small>}
          </Button>;
        }) : <p>{t('workspacePages.pages.noMatches')}</p>}
    </div>}
  </Popover>;
}
