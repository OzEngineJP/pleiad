import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { type Block, type Segment, safeMediaUrl } from '../model';

export type Highlight = { id: string; from: number; to: number };
export type TextField = Segment & { leaf: number; element: HTMLElement };

export function offsets(field: HTMLElement, range: Range) {
  const before = range.cloneRange();
  before.selectNodeContents(field);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  return { from, to: from + range.toString().length };
}

export function restore(field: HTMLElement, from: number, to = from) {
  const range = document.createRange();
  const locate = (offset: number): [Node, number] => {
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (offset <= length) return [node, offset];
      offset -= length;
    }
    return [field, field.childNodes.length];
  };
  range.setStart(...locate(from));
  range.setEnd(...locate(to));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function markedText(part: Block, value: string, thread?: string) {
  let node: Node = document.createTextNode(value);
  for (const { type, attrs } of part.marks ?? []) {
    const tag = ({ bold: 'strong', strong: 'strong', italic: 'em', em: 'em',
      code: 'code', underline: 'u', strike: 's', mention: 'span', link: 'a' } as Record<string, string>)[type];
    if (!tag) continue;
    const element = document.createElement(tag);
    if (type === 'mention') element.className = 'wp-mention';
    if (type === 'link') {
      const href = safeMediaUrl(attrs?.href);
      if (href) element.setAttribute('href', href);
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

export function EditableText({ target, leaf, parts, highlights, label, placeholder, focus, multiline, menuId, readOnly, onValue, onKey, onThread }: {
  target: Segment; leaf: number; parts: Block[]; highlights: Highlight[]; label: string; placeholder?: string;
  focus: boolean; multiline?: boolean; menuId?: string; readOnly?: boolean;
  onValue: (field: TextField, value: string) => void;
  onKey: (event: KeyboardEvent<HTMLSpanElement>, field: TextField) => void;
  onThread: (id: string, anchor: HTMLElement) => void;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const draft = useRef<string | null>(null);
  const painting = useRef<string | null>(null);
  const composing = useRef(false);
  const text = parts.map(part => part.text ?? '').join('');
  const signature = JSON.stringify([parts, highlights]);
  useLayoutEffect(() => {
    const element = node.current!;
    if (composing.current || (draft.current !== null && draft.current !== text)) return;
    draft.current = null;
    if (painting.current === signature && element.textContent === text) return;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    const position = range && element.contains(range.startContainer) && element.contains(range.endContainer)
      ? offsets(element, range) : undefined;
    paint(element, parts, highlights);
    painting.current = signature;
    if (position && document.activeElement === element) restore(element, position.from, position.to);
  }, [signature, text, parts, highlights]);
  useLayoutEffect(() => {
    if (!focus || !node.current) return;
    node.current.focus();
    restore(node.current, node.current.textContent?.length ?? 0);
  }, [focus]);

  function changed(element: HTMLElement) {
    const value = element.textContent ?? '';
    draft.current = value;
    onValue({ ...target, leaf, element }, value);
  }
  function insertPlain(element: HTMLElement, value: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) return;
    const { from } = offsets(element, range);
    range.deleteContents();
    range.insertNode(document.createTextNode(value));
    restore(element, from + value.length);
    changed(element);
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
      insertPlain(event.currentTarget, event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
    }}
    onKeyDown={event => {
      if (readOnly || event.nativeEvent.isComposing || composing.current) return;
      if (event.key === 'Enter' && (event.shiftKey || multiline)) {
        event.preventDefault();
        insertPlain(event.currentTarget, '\n');
      } else onKey(event, { ...target, leaf, element: event.currentTarget });
    }}
    onClick={event => {
      const marker = (event.target as HTMLElement).closest<HTMLElement>('[data-wp-comment]');
      if (marker?.dataset.wpComment && window.getSelection()?.isCollapsed) onThread(marker.dataset.wpComment, marker);
    }} />;
}
