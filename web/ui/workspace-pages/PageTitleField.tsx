import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { isComposingKey } from '../../keyboard.mjs';
import { Input, Textarea } from '../components/Input';

/** Fits a one-line title area to its text, so a long title wraps and is seen whole. */
function fit(area: HTMLTextAreaElement) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`;
}

export type TitleCommitEnd = 'enter' | 'blur';

/**
 * A page/database/row title typed in place: the heading itself is the input, without a box around it.
 * Enter and blur commit, Escape restores the saved value, and IME composition keys never finish it.
 * While a committed value is not visible in `value` yet (or could not be saved), the typed text is kept.
 */
export function PageTitleField({ value, label, placeholder, heading: Heading = 'h1', compact = false, readOnly = false,
  id, inputRef, autoFocus = false, undoPage = false, maxLength = 256, className, wrap = false, onDraft, onCommit, onEnter, onCancel, onBlur, children }: {
  value: string;
  id?: string;
  label: string;
  placeholder?: string;
  heading?: 'h1' | 'h2' | 'h3' | 'div';
  compact?: boolean;
  readOnly?: boolean;
  /** `null` takes no limit (a ToDo's title has none). */
  maxLength?: number | null;
  /** Extra class on the heading, for a surface that sizes the title itself. */
  className?: string;
  /**
   * 作った直後に自動でフォーカスした欄。まだ何も打っていない（保存されている値のまま）間は、Ctrl+Z をブラウザー自身の
   * 取り消しではなく、親のページの取り消しへ渡す（`data-wp-undo-page` を見る。PageEditor の本文のキー）。
   */
  undoPage?: boolean;
  /**
   * The title wraps over several lines and grows with them instead of scrolling sideways (a ToDo's title has no
   * length limit). Enter still commits, a pasted line break becomes a space, and `inputRef` is not used.
   */
  wrap?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  onDraft?: (text: string | null) => void;
  onCommit?: (value: string, end: TitleCommitEnd) => void | Promise<unknown>;
  onEnter?: () => void;
  onCancel?: () => void;
  onBlur?: () => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState(value);
  const [dirty, setDirty] = useState(false);
  // 親がフォーカスの印を外しても、この欄が作られた直後の自動フォーカスだったことは覚えておく
  const [pageUndo] = useState(Boolean(undoPage));
  const committed = useRef<{ value: string } | null>(null);
  const touched = useRef(false);
  const composing = useRef(false);
  const skipBlur = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (area.current) fit(area.current); }, [draft, readOnly]);
  // A wider or narrower page changes where the title wraps
  useLayoutEffect(() => {
    const node = area.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => { if (node.clientWidth !== width) { width = node.clientWidth; fit(node); } });
    observer.observe(node);
    return () => observer.disconnect();
  }, [wrap, readOnly]);
  useEffect(() => {
    if (committed.current?.value === value.trim()) committed.current = null;
    if (!dirty) setDraft(value);
    else if (draft.trim() === value.trim()) setDirty(false);
  }, [value, dirty, draft]);
  const headingClass = `wp-title-field${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`;
  if (readOnly) return <Heading id={id} className={headingClass}>{value.trim() || placeholder}{children}</Heading>;

  async function commit(end: TitleCommitEnd) {
    const next = draft.trim();
    if (next === value.trim()) setDirty(false);
    else if (next !== committed.current?.value) {
      const attempt = { value: next };
      committed.current = attempt;
      setDirty(true);
      try {
        await onCommit?.(next, end);
      } catch {
        if (committed.current === attempt) committed.current = null;
      }
    }
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    if (event.key === 'Escape') event.stopPropagation();
    if (composing.current || isComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    skipBlur.current = true;
    if (event.key === 'Enter') {
      void commit('enter');
      onEnter?.();
    }
    else {
      committed.current = null;
      setDraft(value);
      setDirty(false);
      onDraft?.(null);
      onCancel?.();
    }
  }

  const field = {
    className: 'wp-title-input', 'aria-label': label, placeholder, value: draft,
    maxLength: maxLength ?? undefined, autoComplete: 'off', autoFocus,
    onFocus: () => { skipBlur.current = false; },
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: () => { composing.current = false; },
    onKeyDown: keyDown,
    onBlur: () => { if (!composing.current && !skipBlur.current) void commit('blur'); onBlur?.(); },
  };
  const change = (text: string) => { touched.current = true; skipBlur.current = false; setDraft(text); setDirty(true); onDraft?.(text); };
  return <Heading id={id} className={headingClass} data-wp-undo-page={pageUndo && !touched.current && draft === value ? '' : undefined}>
    {wrap
      ? <Textarea ref={area} rows={1} {...field} onChange={event => change(event.currentTarget.value.replace(/\r?\n/g, ' '))} />
      : <Input ref={inputRef} {...field} onChange={event => change(event.currentTarget.value)} />}
    {children}
  </Heading>;
}
