import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { checkIcon } from '../../icons.mjs';
import { coverOutside, textCopy } from '../../text-copy.mjs';
import { Glyph } from './Glyph';
import { Popover } from './Popover';
import { SheetGrab } from './SheetGrab';
import type { OverlayOpener } from './useOverlay';

/** The message bodies to copy, and where the finger was: the body and how far down it (0 to 1). */
export type TextSource = { bodies: readonly HTMLElement[]; at?: { index: number; ratio: number } | null };

const COPIED_MS = 900;
/** The pressed line rests this far down the sheet. */
const PRESSED_AT = 0.4;

/**
 * The sheet that shows the text of a message so that the finger can select part of it with the system's own long press.
 * On a message itself a long press opens the menu. Copying (the system's button) closes the sheet.
 */
export function TextSheet({ title, copied: copiedLabel, source, opener, container, onClose }: {
  title: string; copied: string; source: TextSource; opener?: OverlayOpener; container?: HTMLElement | null; onClose: () => void;
}) {
  const text = useRef<HTMLDivElement>(null);
  const clear = useRef<ReturnType<typeof setTimeout>>(undefined);
  const close = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => () => { clearTimeout(clear.current); clearTimeout(close.current); }, []);
  // The text of the moment the sheet opened: a reply that keeps streaming does not disturb the selection.
  useLayoutEffect(() => {
    const copies = source.bodies.map(textCopy);
    text.current!.append(...copies);
    const panel = text.current!.closest<HTMLElement>('.menu-sheet')!;
    const pressed = source.at && copies[source.at.index];
    if (pressed) panel.scrollTop = pressed.offsetTop + source.at!.ratio * pressed.offsetHeight - panel.clientHeight * PRESSED_AT;
    const uncover = coverOutside(panel);
    return () => { uncover(); for (const copy of copies) copy.remove(); };
  }, [source]);
  function copy() {
    if (!String(getSelection() ?? '').trim()) return;
    setCopied(true);
    clearTimeout(clear.current);
    clearTimeout(close.current);
    // The browser writes the selection to the clipboard after this event, so clear it on the next task.
    clear.current = setTimeout(() => getSelection()?.removeAllRanges(), 0);
    close.current = setTimeout(onClose, COPIED_MS);
  }
  return <Popover role="dialog" className="pop menu menu-sheet text-sheet" label={title} anchor={{ x: 0, y: 0 }}
    opener={opener} container={container} onClose={onClose}>
    <SheetGrab onClose={onClose}>
      <div className={copied ? 'head done' : 'head'} role="status">{copied && <Glyph markup={checkIcon} />}{copied ? copiedLabel : title}</div>
    </SheetGrab>
    <div ref={text} className="text-sheet-body" onCopy={copy} />
  </Popover>;
}
