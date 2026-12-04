import { useId, useRef, type FormEvent, type ReactNode, type RefObject } from 'react';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Dialog, DialogClose } from '../components/Dialog';
import { Input } from '../components/Input';
import type { OverlayOpener } from '../components/useOverlay';
import './patterns.css';

export type ConfirmDialogInput = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  name?: string;
  type?: 'text' | 'url' | 'email' | 'password';
  placeholder?: string;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  autoComplete?: string;
};

export type ConfirmDialogProps = {
  id?: string;
  title: string;
  message?: ReactNode;
  /** 枠なし単一入力欄（ワークスペースの追加・名前の変更など）。 */
  input?: ConfirmDialogInput;
  /** 独自の枠なし入力欄などを差し込むときに使う。 */
  children?: ReactNode;
  /** 実行ボタンの文言。文字の「閉じる／キャンセル」ボタンは置かない。 */
  confirmLabel: string;
  onConfirm: () => void;
  confirmDisabled?: boolean;
  /** 削除など元に戻せない操作のとき true。 */
  danger?: boolean;
  /** 閉じる操作。closable=false または省略時は ✖ を出さず Esc・幕でも閉じない（M7 の進行中例外）。 */
  onClose?: () => void;
  closable?: boolean;
  opener?: OverlayOpener;
  initialFocus?: RefObject<HTMLElement | null>;
  dismissOutside?: boolean;
  error?: ReactNode;
  className?: string;
};

export function ConfirmDialog({
  id,
  title,
  message,
  input,
  children,
  confirmLabel,
  onConfirm,
  confirmDisabled = false,
  danger = false,
  onClose,
  closable = true,
  opener,
  initialFocus,
  dismissOutside = true,
  error,
  className,
}: ConfirmDialogProps) {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const canClose = Boolean(closable && onClose);
  const isDisabled = confirmDisabled || Boolean(input?.required && !input.value.trim());
  const focusTarget = initialFocus ?? (input ? inputRef : danger ? undefined : confirmRef);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isDisabled) return;
    onConfirm();
  }

  return <Dialog id={id} label={title} labelledBy={titleId}
    onClose={canClose ? onClose : undefined}
    opener={opener}
    initialFocus={focusTarget}
    dismissOutside={canClose && dismissOutside}
    className={className ? `confirm-dialog ${className}` : 'confirm-dialog'}>
    <header className="confirm-dialog-head">
      <h2 id={titleId}>{title}</h2>
      {canClose && onClose && <DialogClose onClose={onClose} />}
    </header>
    <form className="confirm-dialog-form" onSubmit={handleSubmit}>
      {message && <p className="confirm-dialog-message">{message}</p>}
      {input && (
        <label className="confirm-dialog-field">
          <span>{input.label}</span>
          <Input ref={inputRef} type={input.type ?? 'text'} name={input.name}
            value={input.value} placeholder={input.placeholder}
            maxLength={input.maxLength} required={input.required}
            disabled={input.disabled} autoComplete={input.autoComplete}
            onChange={event => input.onChange(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && isComposingKey(event)) event.preventDefault();
            }} />
        </label>
      )}
      {children}
      {error && <p className="confirm-dialog-error" role="alert">{error}</p>}
      <div className="confirm-dialog-actions">
        <Button ref={confirmRef} type="submit"
          className={danger ? 'btn danger' : 'btn btn-primary'}
          disabled={isDisabled}>
          {confirmLabel}
        </Button>
      </div>
    </form>
  </Dialog>;
}
