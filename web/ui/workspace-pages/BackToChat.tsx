// 「‹ 会話に戻る」: 会話の中のリンク・カードからページを開いたときだけ、ページの頭（題の後・⋯ の前）に出る。
// 部品と字は設定の画面の「会話に戻る」と同じ（.back-chat・BackIcon・app.backToChat）。押すと元の会話へ戻り、元の発言が光る。
// 出ている間は Alt+← とマウスの「戻る」ボタンでも戻る。戻る先は web/message-refs.mjs が覚える（ページの画面を離れたら消える）
import { useEffect, useSyncExternalStore } from 'react';
import { t } from '../../i18n.mjs';
import { isComposingKey, isMac } from '../../keyboard.mjs';
import { backToChat, getReturn, subscribeReturn } from '../../message-refs.mjs';
import { Button } from '../components/Controls';
import { BackIcon } from '../frame/icons';

/** マウスの「戻る」ボタン（MouseEvent.button） */
const MOUSE_BACK = 3;

const editable = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));

export function BackToChat() {
  const address = useSyncExternalStore(subscribeReturn, getReturn, getReturn);
  useEffect(() => {
    if (!address) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingKey(e) || e.key !== 'ArrowLeft' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // macOS の Option+← は字の中を語ごとに動く操作なので、書いている途中の欄の中では受けない
      if (isMac() && editable(e.target)) return;
      if (backToChat()) e.preventDefault();
    };
    // ブラウザーは「戻る」ボタンを離したときに前の住所へ戻るので、離したときに受けて止める
    const mouse = (e: MouseEvent) => {
      if (e.button === MOUSE_BACK && backToChat()) e.preventDefault();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('mouseup', mouse);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('mouseup', mouse);
    };
  }, [address]);
  if (!address) return null;
  return <Button className="back-chat" onClick={() => backToChat()}><BackIcon />{t('app.backToChat')}</Button>;
}
