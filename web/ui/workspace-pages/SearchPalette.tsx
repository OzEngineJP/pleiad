import { t } from '../../i18n.mjs';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import { Button, Input } from '../components/Controls';
import { Popover } from '../components/Popover';
import { Icon } from './Icon';
import { placeName } from './tree/PlaceDialogs';
import { pageName, type Place, type SearchResult } from './model';
import type { PagesStore } from './pages-store';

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
        if (hits.length || answers.some(answer => answer.status === 'fulfilled')) setResults(hits);
        else setFailed(true);
        setSearching(false);
      });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, store, searchKey]);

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
        : results.length ? results.map((result, at) => <Button type="button" role="option" aria-selected={at === index} key={`${result.pageId}-${result.blockId}-${at}`}
          className={at === index ? 'wp-search-hit current' : 'wp-search-hit'}
          onPointerEnter={() => setIndex(at)} onClick={() => choose(result)}>
          <Icon name="page" />
          <span className="wp-search-hit-title"><strong>{pageName({ title: result.title, kind: 'page' })}</strong>
            {pathOf(result.pageId) && <small>{pathOf(result.pageId)}</small>}</span>
          {result.source !== 'title' && result.text && <small className="wp-search-hit-line">{result.text}</small>}
        </Button>) : <p>{t('workspacePages.pages.noMatches')}</p>}
    </div>}
  </Popover>;
}
