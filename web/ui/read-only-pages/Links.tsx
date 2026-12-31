import type { ComponentPropsWithoutRef, MouseEvent, PointerEvent, ReactNode } from 'react';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { moreIcon } from '../../icons.mjs';
import { browserIconPath } from '../../tab-strip.mjs';
import { followPageLink, pageUrl, request, text } from '../../pages/bridge.mjs';

export { Glyph };

export function ShortcutGlyph({ kind, className }: { kind: string; className: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={browserIconPath(kind)} />
  </svg>;
}

export function PageLink({ href, onClick, ...props }: ComponentPropsWithoutRef<'a'> & { href: string }) {
  return <a {...props} href={href} onClick={event => {
    onClick?.(event);
    followPageLink(event, href);
  }} onAuxClick={event => followPageLink(event, href)} />;
}

type MenuTarget = { path?: string; kind?: string; viz?: { hash: string; entry: string; title: string }; missing?: boolean };
const preparedMenus = new WeakMap<HTMLDivElement, string>();
const prepareToken = () => globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2)}`;
export function MenuRow({ className, target, children }: { className: string; target?: MenuTarget; children: ReactNode }) {
  function prepare(event: PointerEvent<HTMLDivElement>) {
    if (!target?.path) return;
    const button = event.target instanceof Element && event.target.closest('button.more');
    if (event.button !== 2 && event.pointerType !== 'touch' && !button) return;
    const token = prepareToken();
    preparedMenus.set(event.currentTarget, token);
    request('file-menu', { ...target, x:event.clientX, y:event.clientY, prepare:token, prepareOnly:true });
  }
  function open(event: MouseEvent) {
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget.closest('div')!;
    const rect = row.getBoundingClientRect();
    const prepare = preparedMenus.get(row as HTMLDivElement);
    preparedMenus.delete(row as HTMLDivElement);
    request('file-menu', { ...target,
      ...(prepare ? { prepare } : {}),
      x:target.viz ? event.clientX || rect.right - 8 : event.clientX,
      y:target.viz ? event.clientY || rect.top + rect.height / 2 : event.clientY });
  }
  return <div className={className} onPointerDown={target ? prepare : undefined}
    onKeyDown={target ? event => { preparedMenus.delete(event.currentTarget); } : undefined} onContextMenu={target ? open : undefined}>
    {children}
    {target && <Button className="more" title={text('fileMenu')} aria-label={text('fileMenu')} onClick={open}>
      <Glyph markup={moreIcon} />
    </Button>}
  </div>;
}

export function fileHref(path: string, kind?: string) {
  return pageUrl(kind === 'directory' ? 'dir' : 'file', path);
}
