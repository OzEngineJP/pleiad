import { createPortal, flushSync } from 'react-dom';
import { hide as hideMotion, show as showMotion } from '../../motion.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import type { SurfaceRoot } from '../components/MessageOverlays';

type Mark = 'strong' | 'em' | 'code' | 'link';
type Action = { type: Mark; text: string; className: string; label: string };
type LinkEditor = { label: string; finish: (url?: string) => void };
type ToolbarProps = {
  label: string;
  actions: Action[];
  applyMark: (mark: Mark) => void;
};

export function mountMarkdownToolbar(root: SurfaceRoot, target: HTMLElement, props: ToolbarProps) {
  let toolbar: HTMLDivElement | null = null;
  let input: HTMLInputElement | null = null;
  let marks: ReadonlySet<string> = new Set();
  let link: LinkEditor | null = null;
  let shown = false;

  function render() {
    flushSync(() => root.render(createPortal(
      <div className="md-bar" role="toolbar" aria-label={props.label} ref={node => { toolbar = node; }}
        onMouseDown={event => { if (event.target !== input) event.preventDefault(); }}>
        {props.actions.map(action => <Button key={action.type} className={action.className}
          data-mark={action.type} aria-label={action.label} aria-pressed={marks.has(action.type)}
          hidden={link !== null} onClick={() => props.applyMark(action.type)}>{action.text}</Button>)}
        {link && <Input type="url" className="md-bar-input" placeholder="https://" aria-label={link.label}
          ref={node => { input = node; }} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            const finish = link?.finish;
            const url = event.key === 'Enter' ? event.currentTarget.value.trim() : undefined;
            link = null;
            render();
            finish?.(url);
          }} />}
      </div>, target,
    )));
  }

  return {
    hide() {
      if (!toolbar || !shown) return;
      shown = false;
      void hideMotion(toolbar, { kind: 'fast' });
    },
    editingLink: () => link !== null,
    openLink(next: LinkEditor) { link = next; render(); input?.focus(); },
    show(next: ReadonlySet<string>, range: DOMRect) {
      marks = next;
      render();
      if (!toolbar) return;
      // 選びなおすたびに出し直さない（出ていないときだけ、現れる動きを付ける）
      if (!shown) { shown = true; void showMotion(toolbar, { kind: 'fast' }); }
      const host = target.getBoundingClientRect();
      const width = toolbar.offsetWidth;
      toolbar.style.left = `${Math.max(4, Math.min(range.left - host.left + range.width / 2 - width / 2, host.width - width - 4))}px`;
      toolbar.style.top = `${range.top - host.top - toolbar.offsetHeight - 6}px`;
    },
    destroy() { root.unmount(); },
  };
}
