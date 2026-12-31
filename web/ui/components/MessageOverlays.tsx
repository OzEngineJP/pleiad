import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ReactNode } from 'react';
import { Button } from './Button';
import { CopyGlyph } from './CopyGlyph';
import { Dialog } from './Dialog';
import { Menu, type MenuItem, type MenuLabels, type MenuTitle } from './Menu';
import { TextSheet, type TextSource } from './TextSheet';
import type { OverlayOpener } from './useOverlay';

export type SurfaceRoot = { render: (children: ReactNode) => void; unmount: () => void };

export function createMenuPresentation(createSurfaceRoot: () => SurfaceRoot,
  findDialog: () => HTMLElement | undefined = () => undefined, labels?: MenuLabels) {
  let active: { root: SurfaceRoot; opener: OverlayOpener; text?: boolean; onClose?: () => void } | undefined;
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
      opts: { container?: HTMLElement; opener?: OverlayOpener; alignRight?: boolean; onClose?: () => void; sheet?: boolean; reveal?: HTMLElement | null; className?: string } = {}) {
      close();
      const opener = opts.opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      const target = typeof opener === 'function' ? opener() : opener;
      const container = opts.container ?? target?.closest<HTMLElement>('dialog[open]') ?? findDialog();
      const root = createSurfaceRoot();
      active = { root, opener, onClose: opts.onClose };
      // The text sheet takes the place of the menu: same surface, so what the menu marked stays marked until it closes.
      const showText = (heading: string, source: TextSource) => {
        if (active?.root !== root) return;
        active.text = true;
        flushSync(() => root.render(<TextSheet title={heading} copied={labels?.copied ?? ''} source={source}
          opener={opts.opener} container={container} onClose={close} />));
      };
      const paint = (next: MenuItem[], heading: MenuTitle | undefined) => flushSync(() => root.render(<Menu
        label={target?.getAttribute('aria-label') ?? undefined} anchor={{ x, y, alignRight: opts.alignRight }}
        items={next} title={heading} opener={opts.opener} container={container} onClose={close} labels={labels} onText={showText}
        variant={opts.sheet ? 'sheet' : undefined} reveal={opts.reveal} className={opts.className} />));
      paint(items, title);
      return (next: MenuItem[], heading = title) => {
        if (active?.root === root && !active.text && !document.activeElement?.matches('.pop.menu :is(input, textarea, [contenteditable])')) paint(next, heading);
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
  text?: string;
  at?: string;
  variants?: { label: string; text: string; at?: string }[];
  opener: HTMLElement | null;
  labels: { title: string; close: string; closeHint: string; copy: string; copied: string; sourceFor: string };
  copyText: (text: string) => Promise<boolean>;
  copiedDuration: number;
  onClose: () => void;
};

function SourceDialog({ text = '', at = '', variants, opener, labels, copyText, copiedDuration, onClose }: SourceProps) {
  const [selected, select] = useState(0);
  const source = variants?.[selected];
  const shownText = source?.text ?? text;
  const shownAt = source ? source.at : at;
  const body = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!await copyText(shownText) || !body.current) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), copiedDuration);
  }
  return <Dialog label={labels.title} opener={opener} initialFocus={body} className="src-dlg" onClose={onClose}>
    <div className="src-in">
      <div className="src-handle" />
      <div className="src-head">
        <h3>{labels.title}</h3>
        {shownAt && <span className="src-time">{shownAt}</span>}
        <Button className="btn btn-quiet src-btn" onClick={copy}>
          <CopyGlyph copied={copied} />
          {copied ? labels.copied : labels.copy}
        </Button>
        <Button className="btn btn-icon" aria-label={labels.close} title={labels.closeHint} onClick={onClose}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" stroke="currentColor" strokeWidth="1.5">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </Button>
      </div>
      {variants && variants.length > 1 && <div className="src-tabs" role="group" aria-label={labels.sourceFor}>
        {variants.map(({ label }, index) => <Button className="src-tab" key={index} aria-pressed={selected === index}
          onClick={() => select(index)}>{label}</Button>)}
      </div>}
      <pre ref={body} className="src-body" tabIndex={0}>{shownText}</pre>
    </div>
  </Dialog>;
}
