import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useStore } from 'zustand';
import type { createUiStore } from '../data/ui-store.mjs';
import type { SurfaceRoot } from '../components/MessageOverlays';

type MarkedText = { text: string; ranges?: [number, number][] };
type Result = {
  key: string; session?: string; channel?: string; post?: string; selected?: boolean; label: string;
  heading?: MarkedText & { hash?: boolean; count?: number; countLabel?: string };
  excerpt?: MarkedText & { who?: string; cropped?: boolean; tool?: boolean };
  meta: { className: string; text: string; title?: string; logo?: Node }[];
  open: () => void; context?: (x: number, y: number) => void;
};
export type SearchResultsView = { rows: Result[]; footer: string };
type Store = ReturnType<typeof createUiStore>;

function Marked({ text, ranges = [] }: MarkedText) {
  let offset = 0;
  const pieces: ReactNode[] = [];
  for (const [start, end] of ranges) {
    if (start < offset || end > text.length) continue;
    pieces.push(<Fragment key={start}>{text.slice(offset, start)}<mark className="searchhit">{text.slice(start, end)}</mark></Fragment>);
    offset = end;
  }
  return <>{pieces}{text.slice(offset)}</>;
}

function Logo({ className, node }: { className: string; node: Node }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current!.append(node);
    return () => { node.parentNode?.removeChild(node); };
  }, [node]);
  return <span className={className} style={{ display: 'contents' }} ref={ref} />;
}

function SearchResults({ store }: { store: Store }) {
  const { rows, footer } = useStore(store, state => state.sidebarSearch);
  return <>
    {rows.map((row, index) => <SearchResultRow key={row.key} row={row} index={index} />)}
    {footer && <div className="empty" role="none">{footer}</div>}
  </>;
}

function SearchResultRow({ row, index }: { row: Result; index: number }) {
  const { session, channel, post, selected, label, heading, excerpt, meta, open, context } = row;
  return <div id={`side-opt-${index}`} className={`row res${channel ? ' ch-res' : ''}${selected ? ' sel' : ''}`}
        data-session={session} data-channel={channel} data-post={post} role="option" aria-selected="false" aria-label={label}
        onClick={open} onContextMenu={context && (event => { event.preventDefault(); context(event.clientX, event.clientY); })}>
        {heading && <div className="row-title">
          {heading.hash && <span className="hash">#</span>}
          <span className="row-t"><Marked {...heading} /></span>
          {!!heading.count && <span className="hitc" title={heading.countLabel}>{heading.count}</span>}
        </div>}
        {excerpt && <div className={`snip${excerpt.tool ? ' tool' : ''}`}>
          <span className="snip-flow">{excerpt.who && <span className="snip-who">{excerpt.who}</span>}
            {excerpt.cropped && '…'}<Marked {...excerpt} />
          </span>
        </div>}
        <div className="row-meta">{meta.map(({ className, title, text, logo }, index) => logo
          ? <Logo key={index} className={className} node={logo} />
          : <span key={index} className={className} title={title}>{text}</span>)}</div>
      </div>;
}

export function SidebarSearchResult({ store, index }: { store: Store; index: number }) {
  const row = useStore(store, state => state.sidebarSearch.rows[index]);
  return row ? <SearchResultRow row={row} index={index} /> : null;
}

export function createSearchResultsPresentation(root: SurfaceRoot, store: Store, resultNodes: () => HTMLElement[]) {
  let mounted = false;
  return {
    draw(rows: Result[], footer: string) {
      flushSync(() => {
        store.setState({ sidebarSearch: { rows, footer } });
        if (!mounted) { root.render(<SearchResults store={store} />); mounted = true; }
      });
      return resultNodes();
    },
    clear() { root.unmount(); store.setState({ sidebarSearch: { rows: [], footer: '' } }); },
  };
}
