import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Menu, type MenuItem } from './Menu';
import type { OverlayAnchor } from './Popover';

type SurfaceRoot = { render: (children: ReactNode) => void; unmount: () => void };

export function createMessageOverlays(createSurfaceRoot: () => SurfaceRoot) {
  let menuRoot: SurfaceRoot | undefined;
  let afterMenu: (() => void) | undefined;
  let sourceRoot: SurfaceRoot | undefined;
  function closeMenu() {
    menuRoot?.unmount();
    menuRoot = undefined;
    afterMenu?.();
    afterMenu = undefined;
  }
  return {
    closeMenu,
    menu(anchor: OverlayAnchor, items: MenuItem[], title: string | undefined,
      opener: HTMLElement | null, onClose: () => void) {
      closeMenu();
      afterMenu = onClose;
      menuRoot = createSurfaceRoot();
      const root = menuRoot;
      flushSync(() => root.render(<Menu label={opener?.getAttribute('aria-label') ?? undefined}
        anchor={anchor} items={items} title={title} opener={opener} container={opener?.closest('dialog[open]')}
        onClose={closeMenu} />));
    },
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
