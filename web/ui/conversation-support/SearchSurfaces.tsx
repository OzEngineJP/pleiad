import { flushSync } from 'react-dom';
import type { SurfaceRoot as Root } from '../components/MessageOverlays';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Popover } from '../components/Popover';
import { NotionFilter, type NotionFilterProps } from '../patterns/NotionFilter';

export function openTocSheet(root: Root, body: HTMLElement, input: HTMLInputElement, opener: HTMLElement | null,
  title: string, closeLabel: string, close: () => void) {
  flushSync(() => root.render(<Dialog label={title} className="toc-sheet-dialog" opener={opener}
    initialFocus={{ current: input }} onClose={close}>
    <section className="toc-sheet">
      <div className="toc-grip" />
      <header className="toc-sheet-head"><b>{title}</b><Button className="toc-sheet-close" title={closeLabel}
        aria-label={closeLabel} onClick={close} ><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></Button></header>
      <div className="support-host" ref={node => node?.append(body)} />
    </section>
  </Dialog>));
  return () => root.unmount();
}

type Recent = { words: string[]; active: number; label: string; select: (word: string) => void; close: () => void };
/** 脇の検索欄の Notion 型フィルター。旧モジュールは描かず、条件の並びと検索語だけを渡す。 */
export function mountSidebarFilter(root: Root) {
  return (props: NotionFilterProps | null) => {
    flushSync(() => root.render(props ? <NotionFilter {...props} className="sidebar-notion-filter" /> : null));
  };
}

export function mountRecentSearch(root: Root, input: HTMLInputElement) {
  return (recent?: Recent) => {
    const bounds = input.getBoundingClientRect();
    flushSync(() => root.render(recent ? <Popover id="recentPop" className="pop recent" role="listbox" opener={input}
      anchor={{ x: bounds.left, y: bounds.bottom + 4 }} label={recent.label}
      focusOnOpen={false} dismissOutside={false} onClose={recent.close}>
      <div className="head">{recent.label}</div>
      {recent.words.map((word, index) => <Button key={word} className={`li${index === recent.active ? ' kb' : ''}`}
        id={`side-recent-${index}`} tabIndex={-1} role="option" aria-selected={index === recent.active}
        onMouseDown={event => event.preventDefault()} onClick={() => recent.select(word)}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7.5V12l3 2M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0" /></svg>
        <span className="lbl">{word}</span>
      </Button>)}
    </Popover> : null));
  };
}
