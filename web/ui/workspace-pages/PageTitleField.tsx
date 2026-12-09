import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { isComposingKey } from '../../keyboard.mjs';
import { Input } from '../components/Input';

export type TitleCommitEnd = 'enter' | 'blur';

/**
 * A page/database/row title typed in place: the heading itself is the input, without a box around it.
 * Enter and blur commit, Escape restores the saved value, and IME composition keys never finish it.
 * While a committed value is not visible in `value` yet (or could not be saved), the typed text is kept.
 */
export function PageTitleField({ value, label, placeholder, heading: Heading = 'h1', compact = false, readOnly = false,
  id, inputRef, autoFocus = false, maxLength = 256, className, onCommit, onEnter, onCancel, onBlur, children }: {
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
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
  onCommit?: (value: string, end: TitleCommitEnd) => void | Promise<unknown>;
  onEnter?: () => void;
  onCancel?: () => void;
  onBlur?: () => void;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState(value);
  const [dirty, setDirty] = useState(false);
  const committed = useRef<{ value: string } | null>(null);
  const composing = useRef(false);
  const skipBlur = useRef(false);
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

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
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
      onCancel?.();
    }
  }

  return <Heading id={id} className={headingClass}>
    <Input ref={inputRef} className="wp-title-input" aria-label={label} placeholder={placeholder} value={draft}
      maxLength={maxLength ?? undefined} autoComplete="off" autoFocus={autoFocus}
      onFocus={() => { skipBlur.current = false; }}
      onChange={event => { skipBlur.current = false; setDraft(event.currentTarget.value); setDirty(true); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={keyDown}
      onBlur={() => { if (!composing.current && !skipBlur.current) void commit('blur'); onBlur?.(); }} />
    {children}
  </Heading>;
}
