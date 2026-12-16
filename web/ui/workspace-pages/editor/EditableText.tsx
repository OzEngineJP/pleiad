import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { wholeUrl } from '../../../url-detect.mjs';
import { type Block, type Segment, safeTextLink, textSplice } from '../model';

export type Highlight = { id: string; from: number; to: number };
export type TextField = Segment & { leaf: number; element: HTMLElement };
export type InputChange = { before: string; solo: boolean; pasted: boolean };

export function offsets(field: HTMLElement, range: Range) {
  const before = range.cloneRange();
  before.selectNodeContents(field);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  return { from, to: from + range.toString().length };
}

/** The text node, and the place in it, `offset` characters into the field */
export function locate(field: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (offset <= length) return [node, offset];
    offset -= length;
  }
  return [field, field.childNodes.length];
}

/** The text field a node of the page is in (the blocks carry their place in data-wp-*) */
export function fieldFor(node: Node): TextField | undefined {
  const parent = node instanceof HTMLElement ? node : node.parentElement;
  const element = parent?.closest<HTMLElement>('[data-wp-leaf]');
  const blockId = element?.closest<HTMLElement>('[data-wp-block]')?.dataset.wpBlock;
  if (!element || !blockId) return;
  return {
    blockId, path: element.dataset.wpPath?.split('.').filter(Boolean).map(Number) ?? [],
    segment: Number(element.dataset.wpSegment), leaf: Number(element.dataset.wpLeaf), element,
  };
}

export function restore(field: HTMLElement, from: number, to = from) {
  const range = document.createRange();
  range.setStart(...locate(field, from));
  range.setEnd(...locate(field, to));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function markedText(part: Block, value: string, thread?: string) {
  let node: Node = document.createTextNode(value);
  for (const { type, attrs } of part.marks ?? []) {
    const tag = ({ bold: 'strong', strong: 'strong', italic: 'em', em: 'em',
      code: 'code', underline: 'u', strike: 's', mention: 'span', page: 'span', link: 'a' } as Record<string, string>)[type];
    if (!tag) continue;
    const element = document.createElement(tag);
    if (type === 'mention') element.className = 'wp-mention';
    if (type === 'link') {
      const href = safeTextLink(attrs?.href);
      if (href) element.setAttribute('href', href);
      element.setAttribute('tabindex', '-1');
      element.className = 'wp-link';
    }
    if (type === 'page') {
      element.className = 'wp-page-ref';
      element.setAttribute('data-wp-page', attrs?.pageId ?? '');
      element.setAttribute('contenteditable', 'false');
      element.setAttribute('tabindex', '-1');
    }
    element.append(node);
    node = element;
  }
  if (thread) {
    const mark = document.createElement('mark');
    mark.className = 'wp-comment-mark';
    mark.dataset.wpComment = thread;
    mark.append(node);
    node = mark;
  }
  return node;
}

function paint(field: HTMLElement, parts: Block[], highlights: Highlight[]) {
  const fragment = document.createDocumentFragment();
  let offset = 0;
  for (const part of parts) {
    const value = part.text ?? '';
    const end = offset + value.length;
    const boundaries = new Set([offset, end]);
    for (const marker of highlights) {
      if (marker.from < end && marker.to > offset) {
        boundaries.add(Math.max(offset, marker.from));
        boundaries.add(Math.min(end, marker.to));
      }
    }
    const points = [...boundaries].sort((a, b) => a - b);
    for (let i = 0; i + 1 < points.length; i++) {
      const [from, to] = [points[i], points[i + 1]];
      fragment.append(markedText(part, value.slice(from - offset, to - offset),
        highlights.find(marker => marker.from <= from && marker.to >= to)?.id));
    }
    offset = end;
  }
  field.textContent = '';
  field.append(fragment);
}

const REWRITTEN = 'wp-rewritten';

/**
 * The editor takes a field's text out of the typing itself (a command's "/h" removed, a page reference put in, a line split).
 * The field must go on showing that text until the page catches up with it: the page's answer to the earlier typing, arriving
 * after this, is older than what the field shows and must not be painted back over it (the removed "/h" would come back).
 */
export function rewriteField(element: HTMLElement, value: string) {
  element.textContent = value;
  element.dispatchEvent(new CustomEvent<string>(REWRITTEN, { detail: value }));
}

/** Where a caret at `position` in `before` ends up once the field shows `after` (others' edits move it, not jump it). */
function follow(before: string, after: string, position: number) {
  const { at, remove, insert } = textSplice(before, after);
  if (position <= at) return position;
  if (position >= at + remove) return position - remove + insert.length;
  return at + insert.length;
}

/** Repaints the field and keeps the caret on the same characters. */
function repaint(element: HTMLElement, parts: Block[], highlights: Highlight[]) {
  const before = element.textContent ?? '';
  const after = parts.map(part => part.text ?? '').join('');
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  const position = range && element.contains(range.startContainer) && element.contains(range.endContainer)
    ? offsets(element, range) : undefined;
  paint(element, parts, highlights);
  if (position && document.activeElement === element) {
    restore(element, follow(before, after, position.from), follow(before, after, position.to));
  }
}

export function EditableText({ target, leaf, parts, highlights, label, placeholder, focus, multiline, menuId, readOnly, live, saving, onValue, onKey, onThread, onPage, onLink, onUrl }: {
  target: Segment; leaf: number; parts: Block[]; highlights: Highlight[]; label: string; placeholder?: string;
  focus: boolean; multiline?: boolean; menuId?: string; readOnly?: boolean;
  /**
   * Saves of the page are still on their way. An earlier save's answer can agree with the typing by chance (the same text typed
   * twice) and must not end the draft: the answers of the saves before it, still to come, would paint the older text back.
   */
  saving?: boolean;
  /** Co-editing: others' edits arrive while the person types, so the field is repainted whenever it differs from the page */
  live?: boolean;
  /**
   * `base` is the text the field showed before this input. Returns the field's text after the write when it differs (co-editing).
   * `change`: what the person did to the field (its text just before, whether it is a step of its own: a paste or a line break, and
   * whether it was a paste), for Ctrl+Z and for the menus.
   */
  onValue: (field: TextField, value: string, base?: string, change?: InputChange) => string | void;
  onKey: (event: KeyboardEvent<HTMLSpanElement>, field: TextField) => void;
  onThread: (id: string, anchor: HTMLElement) => void;
  /** A page reference in the text was clicked */
  onPage?: (pageId: string, anchor: HTMLElement) => void;
  /** A link in the text was clicked (its href as saved) */
  onLink: (href: string) => void;
  /** An address was pasted: `length` characters from `at` in the field are to be that link */
  onUrl: (field: TextField, at: number, length: number, href: string) => void;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const draft = useRef<string | null>(null);
  const painting = useRef<string | null>(null);
  const composing = useRef(false);
  const text = parts.map(part => part.text ?? '').join('');
  // the page's text the field last agreed with: what the next input is a change of
  const shown = useRef(text);
  // what the field showed before the input being handled (the page's text lags behind the typing when it is saved later)
  const previous = useRef(text);
  const signature = JSON.stringify([parts, highlights]);
  useLayoutEffect(() => {
    const element = node.current!;
    // (a field the editor itself rewrote, such as a pasted link, no longer shows the draft: it takes the page's text)
    if (composing.current || (!live && draft.current !== null && draft.current !== text && element.textContent === draft.current)) return;
    if (!(saving && !live && draft.current === text)) draft.current = null;
    shown.current = previous.current = text;
    if (painting.current === signature && element.textContent === text) return;
    repaint(element, parts, highlights);
    painting.current = signature;
  }, [signature, text, parts, highlights, live, saving]);
  useLayoutEffect(() => {
    const element = node.current!;
    // the same agreement as a field the handler rewrote while the input was handled (changed): the field now agrees with that text
    const rewritten = (event: Event) => {
      shown.current = draft.current = previous.current = (event as CustomEvent<string>).detail;
      painting.current = null;
    };
    element.addEventListener(REWRITTEN, rewritten);
    return () => element.removeEventListener(REWRITTEN, rewritten);
  }, []);
  useLayoutEffect(() => {
    if (!focus || !node.current) return;
    node.current.focus();
    restore(node.current, node.current.textContent?.length ?? 0);
  }, [focus]);

  function changed(element: HTMLElement, solo = false, pasted = false) {
    const value = element.textContent ?? '';
    draft.current = value;
    const before = previous.current;
    previous.current = value;
    const result = onValue({ ...target, leaf, element }, value, shown.current, { before, solo: solo || pasted, pasted });
    // the handler rewrote the field itself (a Markdown mark turned into formatting): the field now agrees with that text
    const rewritten = element.textContent ?? '';
    if (rewritten !== value) { shown.current = draft.current = previous.current = rewritten; painting.current = null; return; }
    if (typeof result !== 'string') return;
    shown.current = draft.current = previous.current = result;
    // someone else's edit came in during the typing (or the composition): show both now
    if (result !== value) {
      repaint(element, result === text ? parts : [{ type: 'text', text: result }], result === text ? highlights : []);
      painting.current = null;
    }
  }
  function insertPlain(element: HTMLElement, value: string, pasted = false) {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) return;
    const { from } = offsets(element, range);
    range.deleteContents();
    range.insertNode(document.createTextNode(value));
    restore(element, from + value.length);
    changed(element, true, pasted);
  }
  /** A pasted address (and nothing else) becomes a link: the text is kept as it is, and a selected text takes the address as its link instead. */
  function pasteText(element: HTMLElement, value: string) {
    const url = element.closest('pre') ? null : wholeUrl(value.trim());
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    if (!url || !range || !element.contains(range.commonAncestorContainer)) return insertPlain(element, value, true);
    const { from, to } = offsets(element, range);
    if (to > from && !/\n/.test(range.toString())) {
      onUrl({ ...target, leaf, element }, from, to - from, url);
      return;
    }
    insertPlain(element, value, true);
    onUrl({ ...target, leaf, element }, from + value.indexOf(url), url.length, url);
  }

  return <span ref={node} className="wp-editable" contentEditable={readOnly ? undefined : 'plaintext-only'} role={readOnly ? undefined : 'textbox'}
    aria-label={readOnly ? undefined : label} aria-multiline={readOnly ? undefined : true}
    aria-controls={menuId} aria-haspopup={menuId ? 'listbox' : undefined}
    data-wp-path={target.path.join('.')} data-wp-segment={target.segment} data-wp-leaf={leaf}
    data-placeholder={placeholder} spellCheck={false}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={event => { composing.current = false; changed(event.currentTarget); }}
    onInput={event => {
      if (!composing.current) changed(event.currentTarget);
    }}
    onPaste={event => {
      if (readOnly) return;
      event.preventDefault();
      pasteText(event.currentTarget, event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
    }}
    onKeyDown={event => {
      if (readOnly || event.nativeEvent.isComposing || composing.current) return;
      if (event.key === 'Enter' && (event.shiftKey || multiline)) {
        event.preventDefault();
        insertPlain(event.currentTarget, '\n');
      } else onKey(event, { ...target, leaf, element: event.currentTarget });
    }}
    onClick={event => {
      // A link in the text opens on a plain click, unless the click ends a drag that selected text (or is part of a double click).
      // The editable field never follows a link by itself, and a read-only one would leave the app, so the browser's own step is always stopped.
      const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href]');
      if (anchor && event.currentTarget.contains(anchor)) {
        event.preventDefault();
        if (window.getSelection()?.isCollapsed !== false && event.detail <= 1) onLink(anchor.getAttribute('href') ?? '');
        return;
      }
      const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-wp-comment]');
      if (marker?.dataset.wpComment && window.getSelection()?.isCollapsed) return onThread(marker.dataset.wpComment, marker);
      const reference = (event.target as HTMLElement).closest<HTMLElement>('[data-wp-page]');
      if (reference?.dataset.wpPage && window.getSelection()?.isCollapsed) onPage?.(reference.dataset.wpPage, reference);
    }} />;
}
