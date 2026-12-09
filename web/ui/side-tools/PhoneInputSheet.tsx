import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { useShownMotion } from '../components/useShownMotion';

type Message =
  | { type: 'dialog'; dialogType: string; message: string; defaultPrompt?: string }
  | { type: 'select'; id: string; multiple?: boolean; options?: { index: number; label: string; disabled?: boolean; selected?: boolean }[] }
  | { type: 'file'; multiple?: boolean };

type Answer =
  | { type: 'dialog'; accept: boolean; text?: string }
  | { type: 'select'; id: string; selected: number[] }
  | { type: 'files'; files: { name: string; data: string }[] };

export type PhoneInputSheetProps = {
  message: Message;
  onAnswer: (answer: Answer) => Promise<unknown>;
  onCancel: () => void;
};

function encodeFile(file: File) {
  return new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function PhoneInputSheet({ message, onAnswer, onCancel }: PhoneInputSheetProps) {
  const done = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const choices = useRef(new Map<number, HTMLInputElement>());
  const [error, setError] = useState('');
  const cancelHidden = message.type === 'dialog' && message.dialogType === 'alert';
  useShownMotion<HTMLButtonElement>(!cancelHidden, { kind: 'fast', ref: cancel });
  const [busy, setBusy] = useState<'done' | 'cancel' | null>(null);
  const submitting = useRef(false);
  useLayoutEffect(() => { done.current?.focus(); }, []);

  async function answer(action: 'done' | 'cancel') {
    if (submitting.current) return;
    if (action === 'cancel' && message.type === 'select') { onCancel(); return; }
    const files = message.type === 'file' && action === 'done' ? Array.from(field.current?.files ?? []) : [];
    if (files.length > 10 || files.reduce((size, file) => size + file.size, 0) > 8 * 1024 * 1024) {
      setError(t('control:fileLimit'));
      return;
    }
    submitting.current = true;
    setBusy(action);
    setError('');
    try {
      if (message.type === 'dialog') {
        await onAnswer(action === 'cancel' ? { type: 'dialog', accept: false }
          : { type: 'dialog', accept: true, text: field.current?.value ?? message.defaultPrompt ?? '' });
      } else if (message.type === 'select') {
        const selected = (message.options ?? []).filter(option => choices.current.get(option.index)?.checked).map(option => option.index);
        await onAnswer({ type: 'select', id: message.id, selected });
      } else {
        const payload = [];
        for (const file of files) payload.push(await encodeFile(file));
        await onAnswer({ type: 'files', files: payload });
      }
    } catch {
      setError(t('control:failed'));
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      (cancelHidden ? done.current : cancel.current)?.click();
    }
    if (event.key === 'Tab') {
      const ordered = [field.current, ...(message.type === 'select' ? (message.options ?? []).map(option => choices.current.get(option.index)) : []),
        cancelHidden ? null : cancel.current, done.current].filter(node => node && !node.hidden && !node.disabled);
      const end = event.shiftKey ? ordered[0] : ordered.at(-1);
      if (document.activeElement === end) {
        event.preventDefault();
        (event.shiftKey ? ordered.at(-1) : ordered[0])?.focus();
      }
    }
  }

  const title = message.type === 'select' ? t('control:select') : message.type === 'file' ? t('control:file') : t('control:dialog');
  const choiceType = message.type === 'select' && message.multiple ? 'checkbox' : 'radio';
  return <div className="b2-sheet-body" onKeyDown={onKeyDown}>
    <Button ref={cancel} className="btn btn-icon dialog-close dialog-close-corner" aria-label={t('dialog.close')} title={t('dialog.closeEsc')}
      disabled={busy === 'cancel'} onClick={() => void answer('cancel')}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </Button>
    <h2 className="b2-sheet-title">{title}</h2>
    {message.type === 'dialog' && <>
      <p className="b2-sheet-message">{message.message}</p>
      {message.dialogType === 'prompt' && <Input ref={field} type="text" defaultValue={message.defaultPrompt} aria-label={t('control:keyboardInput')} />}
    </>}
    {message.type === 'select' && (message.options ?? []).map(option => {
      const ref = (node: HTMLInputElement | null) => {
        if (node) choices.current.set(option.index, node);
        else choices.current.delete(option.index);
      };
      const props = { ref, name: 'browser-select', defaultChecked: option.selected, disabled: option.disabled };
      return <label className="b2-sheet-option" key={option.index}>
        <Input {...props} type={choiceType} />
        <span>{option.label}</span>
      </label>;
    })}
    {message.type === 'file' && <>
      <Input ref={field} type="file" multiple={message.multiple} aria-label={t('control:file')} />
      <p className="b2-sheet-message">{t('control:fileLimit')}</p>
    </>}
    <p className="b2-sheet-error">{error}</p>
    <div className="b2-actions">
      <Button ref={done} className="b2-action primary" disabled={busy === 'done'} onClick={() => void answer('done')}>{t('control:done')}</Button>
    </div>
  </div>;
}
