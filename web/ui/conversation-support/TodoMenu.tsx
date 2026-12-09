import { useLayoutEffect, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Popover } from '../components/Popover';
import type { SurfaceRoot } from '../components/MessageOverlays';

/** `radio` makes a checked item a menuitemradio (one of a set); `mark` puts a ToDo mark (todo/doing/done/wait) before the label. */
type Action = { label: string; run: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; radio?: boolean; mark?: string; key?: string };
type Link = {
  id: string; kind: string; title: string; label: string; name: string; where: string;
  missing: boolean; open: () => void; unlink?: () => void;
  context?: (x: number, y: number) => void;
};
type Menu = {
  title?: string; back?: { label: string; run: () => void };
  actions?: (Action | { separator: true })[];
  links?: Link[]; unlinkLabel?: string; addLabel?: string; add?: (value: string) => void;
  focus?: string; track?: boolean;
};

/** The ToDo state mark, the same shapes as markSvg in web/session-todo.mjs. */
export function TodoMark({ kind }: { kind: string }) {
  if (kind === 'done') return <svg viewBox="0 0 16 16" aria-hidden="true"><path className="ck-path" pathLength="1" d="M3.2 8.6l3.1 3.1 6.5-7.2" /></svg>;
  if (kind === 'doing') return <svg className="spin" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12" /></svg>;
  return <svg viewBox="0 0 16 16" aria-hidden="true"><circle className={kind === 'wait' ? 'dotted' : undefined} cx="8" cy="8" r="6" /></svg>;
}

/** `pr` is a GitHub pull request URL (told apart from the URL; the same shape as prIcon in web/icons.mjs). */
export function LinkIcon({ kind }: { kind: string }) {
  if (kind === 'pr') return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.75" cy="5.4" r="2.4" /><circle cx="6.75" cy="18.6" r="2.4" />
    <circle cx="17.25" cy="18.6" r="2.4" /><path d="M6.75 7.8v8.4M17.25 16.2v-5.85c0-1.95-1.2-3.15-3.15-3.15h-1.8M14.4 4.65 12 7.05l2.4 2.4" /></svg>;
  if (kind === 'url') return <svg viewBox="0 0 16 16" style={{ strokeWidth: 1.1 }} aria-hidden="true"><circle cx="8" cy="8" r="6" />
    <path d="M2 8h12M8 2c-1.8 1.8-1.8 10.2 0 12M8 2c1.8 1.8 1.8 10.2 0 12" /></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true">{kind === 'dir'
    ? <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    : <><path d="M4 4h10l6 6v10H4z" /><path d="M14 4v6h6" /></>}</svg>;
}

function MenuBody({ view }: { view: Menu }) {
  const focusable = new Map<string | number, HTMLElement>();
  const target = (key: string | number) => (node: HTMLElement | null) => {
    if (node) focusable.set(key, node);
  };
  useLayoutEffect(() => {
    if (!view.focus) return;
    (focusable.get(view.focus) ?? focusable.values().next().value)?.focus({ preventScroll: true });
  });
  let content: ReactNode;
  if (view.actions) {
    content = view.actions.map((item, index) => {
      if ('separator' in item) return <div key={index} className="sep" role="separator" />;
      return <Button key={item.key ?? index} className={`li${item.danger ? ' danger' : ''}`}
        role={item.checked === undefined ? 'menuitem' : item.radio ? 'menuitemradio' : 'menuitemcheckbox'} aria-checked={item.checked}
        data-id={item.key} ref={item.disabled ? undefined : target(item.key ?? index)}
        aria-disabled={item.disabled || undefined} onClick={item.disabled ? undefined : item.run}>
        {item.checked !== undefined && <span className="ck" aria-hidden="true">{item.checked ? '✓' : ''}</span>}
        {item.mark && <span className="td-pm" data-kind={item.mark} aria-hidden="true"><TodoMark kind={item.mark} /></span>}
        <span className="lbl">{item.label}</span>
      </Button>;
    });
  } else {
    content = <>
      {view.links?.map(link => <div key={link.id} className="td-lrow">
        <Button className="li td-link" title={link.title} aria-label={link.label} aria-disabled={link.missing || undefined}
          onClick={link.missing ? undefined : link.open} onContextMenu={link.context && (event => {
            event.preventDefault();
            link.context?.(event.clientX, event.clientY);
          })}>
          <span className="td-kind"><LinkIcon kind={link.kind} /></span>
          <span className="nm">{link.name}</span><span className="wh">{link.where}</span>
        </Button>
        {link.unlink && <Button className="td-unlink" title={view.unlinkLabel} aria-label={view.unlinkLabel} onClick={link.unlink}>×</Button>}
      </div>)}
      {view.add && <form className="td-linkadd" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('link') as HTMLInputElement;
        const value = input.value.trim();
        if (value) { input.value = ''; view.add?.(value); }
      }}>
        <Input type="text" name="link" ref={target('link')} className="field" placeholder={view.addLabel} aria-label={view.addLabel} autoComplete="off" />
      </form>}
    </>;
  }
  return <>
    {view.title && <div className="head">
      {view.back && <Button ref={target('back')} className="back" aria-label={view.back.label} onClick={view.back.run}>‹</Button>}
      <span>{view.title}</span>
    </div>}
    {content}
  </>;
}

export function createTodoMenu(root: SurfaceRoot, host: HTMLElement, onClose: () => void) {
  return {
    draw(view: Menu, trigger: HTMLElement) {
      flushSync(() => root.render(<Popover label={view.title} anchor={{ x: 0, y: 0 }}
        within={{ bounds: host, trigger, trackFor: view.track ? 800 : undefined }}
        className={`pop menu td-menu${view.links ? ' td-links' : ''}`} role={view.actions ? 'menu' : 'dialog'}
        opener={trigger} container={host} onClose={onClose} focusOnOpen={false}>
        <MenuBody view={view} />
      </Popover>));
    },
    close() { root.unmount(); },
  };
}
