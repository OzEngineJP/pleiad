import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { elementScroll, observeElementOffset, useVirtualizer, type VirtualItem } from '@tanstack/react-virtual';
import { createPortal, flushSync } from 'react-dom';
import { SidebarSearchResult } from './conversation-support/SearchResults';
import type { createUiStore } from './data/ui-store.mjs';
import { DelayedWait } from './components/DelayedWait';
import type { FrameSectionProps } from './frame/types';
import { SidebarRow, type RowPart } from './SidebarRow';
import './sidebar-viewport.css';

type Entry = { key: string; size: number };
type Row = HTMLElement & { sidebarSearchIndex?: number; sidebarParts?: RowPart[]; sidebarContent?: HTMLElement & { sidebarParts?: RowPart[] } };
type Layout = {
  entries: Entry[];
  paint: (items: VirtualItem[], total: number) => Row[];
  afterPaint?: () => void;
  wait?: { target: HTMLElement; label: string; count: number };
};

export function createSidebarListSections(scroll: HTMLElement, connect: (face: 'chats' | 'channels', props: FrameSectionProps) => () => void, scrollTop: () => number = () => scroll.scrollTop) {
  let hadFocus = false;
  // 両方の面で同じ部品を使う。面ごとに別の部品にすると、切り替えのたびに一覧の要素（scroll）を
  // ホストの div へ入れ直すことになり、その移動とスクロール位置の書き戻しがレイアウトを確定させる。
  function SidebarList(props: FrameSectionProps) {
    const host = useRef<HTMLDivElement>(null);
    const face = props.face ?? 'chats';
    const lastFace = useRef(face);
    useLayoutEffect(() => {
      const parent = scroll.parentNode;
      const next = scroll.nextSibling;
      const offset = scrollTop();
      if (scroll.parentNode !== host.current) {
        host.current?.append(scroll);
        scroll.scrollTop = offset;
      }
      if (hadFocus) scroll.focus({ preventScroll: true });
      return () => {
        hadFocus = scroll.contains(document.activeElement);
        const top = scrollTop();
        parent?.insertBefore(scroll, next?.parentNode === parent ? next : null);
        scroll.scrollTop = top;
      };
    }, []);
    useLayoutEffect(() => {
      const changed = lastFace.current !== face;
      lastFace.current = face;
      const focused = changed && scroll.contains(document.activeElement);
      const stop = connect(face, props);
      if (focused) scroll.focus({ preventScroll: true });
      return stop;
    }, [props]);
    return <div className="sidebar-frame-list" ref={host} />;
  }
  return { chats: SidebarList, channels: SidebarList };
}

const skeletonWidths = [[62, 30], [46, 26], [70, 34], [54, 28], [60, 32], [44, 24], [66, 30], [52, 28]];

export function createSidebarViewport(root: { render(node: ReactNode): void; unmount(): void }, scroll: HTMLElement, store?: ReturnType<typeof createUiStore>) {
  let update: (layout: Layout) => void;
  let reveal: (index: number) => number | undefined;
  let revealFrame = 0;
  let revealTop = 0;
  let syncScroll: ((top?: number) => void) | undefined;
  let maxScroll: ((height?: number) => number) | undefined;
  let viewportHeight: (() => number) | undefined;

  // The browser scroll limit (scrollHeight - clientHeight) includes the vertical
  // padding of #groups, but the virtualizer total does not. Read the padding once
  // (never in the switch path) and keep it: it does not change between faces.
  let padding: { start: number; end: number } | undefined;
  const scrollPadding = () => {
    if (!padding) {
      const style = getComputedStyle(scroll);
      padding = { start: parseFloat(style.paddingTop) || 0, end: parseFloat(style.paddingBottom) || 0 };
    }
    return padding;
  };
  scrollPadding();

  function Viewport() {
    const [layout, setLayout] = useState<Layout>();
    const [mountedRows, setMountedRows] = useState<Row[]>([]);
    const entries = layout?.entries;
    const virtual = useVirtualizer({
      count: entries?.length ?? 0,
      getScrollElement: () => scroll,
      // 行の高さを測り直した分も含め、一覧自身が送った位置を覚える。
      scrollToFn(offset, options, instance) {
        revealTop = offset + (options.adjustments ?? 0);
        elementScroll(offset, options, instance);
      },
      observeElementOffset(instance, callback) {
        // tanstack は scrollend を使わず、最後の scroll の後に cb(その時の位置, false) を遅らせて呼ぶ
        // （isScrollingResetDelay）。面を切り替えた後にそれが届くと、前の面（長い一覧）の位置が
        // 短い一覧に渡り、先頭の行を描かず空きだけが残る。終わりの知らせは今の位置で渡し直す
        // （scroll の最中の値はそのまま。syncScroll は下の callback を直に呼ぶ）。
        const stop = observeElementOffset(instance, (offset, isScrolling) => {
          // Home などの後に利用者がスクロールしたら、次のフレームで元の行へ引き戻さない。
          if (isScrolling && Math.abs(offset - revealTop) > 1) cancelAnimationFrame(revealFrame);
          callback(isScrolling ? offset : scroll.scrollTop, isScrolling);
        });
        // Moving the list between faces can reset scrollTop without a scroll event.
        // 一覧が短くなった後は、保存していた位置が下端を超える。ブラウザーに詰められた結果と
        // 写しがずれないよう、virtualizer が持っている全体の高さと窓の高さで詰めてから渡す。
        // The height saved with the offset is passed in: ResizeObserver may not
        // have caught up yet, and clamping with a stale height moves the position.
        const limit = (height = instance.scrollRect?.height ?? 0) => {
          if (!(height > 0)) return Infinity;
          const pad = scrollPadding();
          return Math.max(0, instance.getTotalSize() + instance.options.scrollMargin - height + pad.start + pad.end);
        };
        maxScroll = limit;
        viewportHeight = () => instance.scrollRect?.height ?? 0;
        syncScroll = (top) => callback(Math.max(0, top ?? scroll.scrollTop), false);
        return () => { syncScroll = undefined; maxScroll = undefined; viewportHeight = undefined; stop?.(); };
      },
      getItemKey: useCallback((index: number) => entries?.[index]?.key ?? index, [entries]),
      estimateSize: useCallback((index: number) => entries?.[index]?.size ?? 40, [entries]),
      initialRect: { width: scroll.clientWidth, height: scroll.clientHeight },
      overscan: 6,
      gap: 2,
      scrollPaddingStart: 4,
      scrollPaddingEnd: 16,
    });
    const items = virtual.getVirtualItems();
    const total = virtual.getTotalSize();
    // items は毎回新しい配列なので、依存にすると 2 回目の描画（mountedRows の更新）でもう一度
    // paint してしまう。同じ layout と同じ窓のときは描き直さない。
    const painted = useRef<{ layout?: Layout; signature: string }>({ signature: '' });
    useLayoutEffect(() => {
      update = setLayout;
      reveal = index => {
        cancelAnimationFrame(revealFrame);
        const key = entries?.[index]?.key;
        if (key === undefined) return;
        // 動かした位置を返す。呼び出し元（web/side.mjs の setFace）が、古い保存位置で
        // virtualizer を上書きしないために使う。プログラムから動かした分は写しも更新する。
        let moved: number | undefined;
        function move(attempt: number) {
          const position = virtual.getOffsetForIndex(index, 'auto');
          if (!position || virtual.options.getItemKey(index) !== key) return;
          if (position[1] !== 'auto' && Math.abs(scroll.scrollTop - position[0]) > 1) {
            virtual.scrollToOffset(position[0]);
            syncScroll?.(position[0]);
            moved = position[0];
          }
          if (attempt < 3) revealFrame = requestAnimationFrame(() => move(attempt + 1));
        }
        revealTop = virtual.scrollOffset ?? 0;
        move(0);
        return moved;
      };
    }, [entries, virtual]);
    useLayoutEffect(() => () => cancelAnimationFrame(revealFrame), []);
    useLayoutEffect(() => {
      if (!layout) return;
      const signature = `${total}|${items.map(item => `${item.index}:${item.start}:${item.size}`).join(',')}`;
      if (painted.current.layout === layout && painted.current.signature === signature) return;
      painted.current = { layout, signature };
      const rows = layout.paint(items, total);
      setMountedRows(previous => previous.length === rows.length && previous.every((row, index) => row === rows[index])
        ? previous : rows);
    }, [items, total, layout]);
    useLayoutEffect(() => {
      for (const row of mountedRows) virtual.measureElement(row);
      virtual.measureElement(null);
    }, [mountedRows, virtual]);
    useLayoutEffect(() => { layout?.afterPaint?.(); }, [mountedRows, layout]);
    const wait = layout?.wait;
    return <>
      {mountedRows.map(row => {
        if (store && row.sidebarSearchIndex !== undefined) {
          return createPortal(<SidebarSearchResult store={store} index={row.sidebarSearchIndex} />, row, row.dataset.index);
        }
        const target = row.sidebarContent ?? row;
        return target.sidebarParts && createPortal(<SidebarRow parts={target.sidebarParts} />, target, target.id);
      })}
      {wait && createPortal(<DelayedWait label={wait.label}>
      {skeletonWidths.slice(0, wait.count).map(([title, meta]) => <div className="side-skel-row" key={title}>
        <span className="history-line" style={{ width: `${title}%` }} />
        <span className="history-line" style={{ width: `${meta}%` }} />
      </div>)}
      </DelayedWait>, wait.target)}
    </>;
  }

  flushSync(() => root.render(<Viewport />));
  return {
    update: (layout: Layout) => flushSync(() => update(layout)),
    reveal: (index: number) => reveal(index),
    syncScroll: (top?: number) => syncScroll?.(top),
    maxScroll: (height?: number) => maxScroll?.(height) ?? Infinity,
    height: () => viewportHeight?.() ?? 0,
    destroy: () => root.unmount(),
    createLists: (connect: Parameters<typeof createSidebarListSections>[1], scrollTop?: () => number) => createSidebarListSections(scroll, connect, scrollTop),
  };
}
