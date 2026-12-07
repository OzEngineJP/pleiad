import { useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import type { MountRoot } from '../entry';
import { ConfirmDialog } from './ConfirmDialog';

/**
 * 入力欄の「中断」を押したときの確かめ（チャットとスレッドで共通）。
 * 共通の ConfirmDialog をそのまま使う。見た目・動きは変えない:
 * - 文字の「キャンセル」ボタンは置かない設計なので、「続ける」は ✖・Esc・幕の外を押すこと
 * - 危険色のダイアログは実行ボタンに初期フォーカスを置かないが、ここは Enter 1 回で止められるよう実行ボタンに置く
 */
export type AbortRequest = {
  /** 押された「中断」ボタン（閉じたときにフォーカスを返す先）。 */
  opener: HTMLElement | null;
  /** 一緒に止まる、動いている委譲の子の数。0 なら一文を出さない。 */
  children?: number;
  /** 「中断する」を押したとき（ダイアログを閉じてから呼ぶ）。 */
  confirm: () => void;
};

export type AbortConfirmation = {
  /** 確かめを出す。すでに出していれば何もしない。 */
  ask: (request: AbortRequest) => void;
  /** 応答が自然に終わったなど、止めるものが無くなったとき。出していれば閉じる。 */
  close: () => void;
  readonly open: boolean;
  dispose: () => void;
};

function AbortConfirmDialog({ request, close, confirm }: { request: AbortRequest; close: () => void; confirm: () => void }) {
  // ConfirmDialog の実行ボタン（フォームのただ 1 つの submit）を、初期フォーカスの先として見つける
  const marker = useRef<HTMLSpanElement>(null);
  const confirmButton = useMemo(() => ({
    get current(): HTMLElement | null {
      const controls = Array.from(marker.current?.closest('form')?.elements ?? []);
      return controls.find((control): control is HTMLButtonElement => control instanceof HTMLButtonElement && control.type === 'submit') ?? null;
    },
    set current(_node: HTMLElement | null) {},
  }), []);
  const children = request.children ?? 0;
  return <ConfirmDialog
    className="abort-confirm"
    title={t('interrupt.confirm.title')}
    message={<>
      {t('interrupt.confirm.body')}
      {children > 0 && <><br />{t('interrupt.confirm.children', { count: children })}</>}
    </>}
    confirmLabel={t('interrupt.confirm.yes')}
    danger
    opener={request.opener}
    initialFocus={confirmButton}
    onClose={close}
    onConfirm={confirm}>
    <span ref={marker} hidden />
  </ConfirmDialog>;
}

export function createAbortConfirmation(createRoot: MountRoot): AbortConfirmation {
  let root: ReturnType<MountRoot> | null = null;
  let current: AbortRequest | null = null;
  const paint = () => {
    if (!root) return;
    const request = current;
    flushSync(() => root!.render(request
      ? <AbortConfirmDialog request={request} close={close} confirm={confirm} />
      : null));
  };
  function close() {
    if (!current) return;
    current = null;
    paint();
  }
  function confirm() {
    const request = current;
    close();
    request?.confirm();
  }
  return {
    ask(request) {
      if (current) return;
      current = request;
      root ??= createRoot(new DocumentFragment());
      paint();
    },
    close,
    get open() { return Boolean(current); },
    dispose() {
      current = null;
      root?.unmount();
      root = null;
    },
  };
}
