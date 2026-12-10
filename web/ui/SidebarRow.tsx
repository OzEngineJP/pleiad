import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from './components/Button';
import { BRANCH_CIRCLES, BRANCH_PATH } from '../icons.mjs';

export type RowPart = HTMLElement | SVGElement | {
  tag: 'div' | 'span';
  className: string;
  title?: string;
  children: (RowPart | string)[];
} | {
  menu: string;
  title: string;
  open: (button: HTMLButtonElement) => void;
} | {
  folderLabel: string;
  when: string;
  folderIcon: string | null;
  paths?: string;
  worktree: boolean;
};

function ExistingMark({ node }: { node: HTMLElement | SVGElement }) {
  const mount = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    mount.current?.append(node);
    return () => node.remove();
  }, [node]);
  return <span className="sidebar-mark-mount" ref={mount} />;
}

function renderPart(part: RowPart | string, index: number): ReactNode {
  if (typeof part === 'string') return part;
  if (part instanceof Element) return <ExistingMark key={index} node={part} />;
  if ('folderLabel' in part) return <span key={index} className="thread-work" title={part.paths}>
    {part.folderIcon && <>
      <svg className="i thread-work-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={part.folderIcon} /></svg>
      {part.worktree && <span className="wt-ic" aria-hidden="true"><svg className="i" viewBox="0 0 24 24">
        {BRANCH_CIRCLES.map(([cx, cy]) => <circle key={cy} cx={cx} cy={cy} r={2.4} />)}
        <path d={BRANCH_PATH} />
      </svg></span>}
      <span className="thread-work-name">{part.folderLabel}</span>
    </>}
    <span className="thread-work-when">{part.when}</span>
  </span>;
  if ('menu' in part) return <Button key={index} className="btn btn-icon more-btn row-more" tabIndex={-1}
    title={part.title} aria-label={part.menu} aria-haspopup="menu" draggable={false}
    onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
    onClick={event => {
      event.stopPropagation();
      event.preventDefault();
      part.open(event.currentTarget);
    }}>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      {[5, 12, 19].map(y => <circle key={y} cx={12} cy={y} r={1.2} />)}
    </svg>
  </Button>;
  const Tag = part.tag;
  return <Tag key={index} className={part.className} title={part.title}>{part.children.map(renderPart)}</Tag>;
}

export const SidebarRow = memo(function SidebarRow({ parts }: { parts: RowPart[] }) {
  return parts.map(renderPart);
});
