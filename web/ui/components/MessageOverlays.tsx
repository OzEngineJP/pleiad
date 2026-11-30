import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Menu, type MenuItem, type MenuLabels, type MenuTitle } from './Menu';
import type { OverlayOpener } from './useOverlay';

export type SurfaceRoot = { render: (children: ReactNode) => void; unmount: () => void };

export function createMenuPresentation(createSurfaceRoot: () => SurfaceRoot,
  findDialog: () => HTMLElement | undefined = () => undefined, labels?: MenuLabels) {
  let active: { root: SurfaceRoot; opener: OverlayOpener; onClose?: () => void } | undefined;
  function close() {
    const current = active;
    active = undefined;
    current?.root.unmount();
    current?.onClose?.();
  }
  return {
    close,
    isOpenFor: (target: HTMLElement) => active?.opener === target,
    open(x: number, y: number, items: MenuItem[], title?: MenuTitle,
      opts: { opener?: OverlayOpener; alignRight?: boolean; onClose?: () => void } = {}) {
      close();
      const opener = opts.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      const target = typeof opener === 'function' ? opener() : opener;
      const container = target?.closest<HTMLElement>('dialog[open]') ?? findDialog();
      const root = createSurfaceRoot();
      active = { root, opener, onClose: opts.onClose };
      const paint = (next: MenuItem[], heading: MenuTitle | undefined) => flushSync(() => root.render(<Menu
        label={target?.getAttribute('aria-label') ?? undefined} anchor={{ x, y, alignRight: opts.alignRight }}
        items={next} title={heading} opener={opts.opener} container={container} onClose={close} labels={labels} />));
      paint(items, title);
      return (next: MenuItem[], heading = title) => {
        if (active?.root === root && !document.activeElement?.matches('.pop.menu :is(input, textarea, [contenteditable])')) paint(next, heading);
      };
    },
  };
}

export function createMessageOverlays(createSurfaceRoot: () => SurfaceRoot) {
  let sourceRoot: SurfaceRoot | undefined;
  return {
    source(props: Omit<SourceProps, 'onClose'>) {
      sourceRoot?.unmount();
      const root = createSurfaceRoot();
      sourceRoot = root;
      flushSync(() => root.render(<SourceDialog {...props} onClose={() => {
        root.unmount();
        if (sourceRoot === root) sourceRoot = undefined;
      }} />));
    },
  };
}

type SourceProps = {
  text: string;
  at: string;
  opener: HTMLElement | null;
  labels: { title: string; close: string; closeHint: string; copy: string; copied: string };
  copyText: (text: string) => Promise<boolean>;
  copiedDuration: number;
  onClose: () => void;
};

function SourceDialog({ text, at, opener, labels, copyText, copiedDuration, onClose }: SourceProps) {
  const body = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!await copyText(text) || !body.current) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), copiedDuration);
  }
  return <Dialog label={labels.title} opener={opener} initialFocus={body} className="src-dlg" onClose={onClose}>
    <div className="src-in">
      <div className="src-handle" />
      <div className="src-head">
        <h3>{labels.title}</h3>
        {at && <span className="src-time">{at}</span>}
        <Button className="btn btn-quiet src-btn" onClick={copy}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {copied ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <>
              <rect x="8" y="8" width="12" height="12" rx="2.5" />
              <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
            </>}
          </svg>
          {copied ? labels.copied : labels.copy}
        </Button>
        <Button className="btn btn-icon" aria-label={labels.close} title={labels.closeHint} onClick={onClose}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" stroke="currentColor" strokeWidth="1.5">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </Button>
      </div>
      <pre ref={body} className="src-body" tabIndex={0}>{text}</pre>
    </div>
  </Dialog>;
}
