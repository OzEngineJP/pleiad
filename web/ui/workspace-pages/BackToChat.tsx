// 「‹ 会話に戻る」: 会話の中のリンク・カードからページを開いたときだけ、ページの頭（題の後・⋯ の前）に出る。
// 部品と字は設定の画面の「会話に戻る」と同じ（.back-chat・BackIcon・app.backToChat）。押すと元の会話へ戻り、元の発言が光る。
// 戻る先は web/message-refs.mjs が覚える（ページの画面を離れたら消える）。Alt+← とマウスの「戻る」は、画面全体の戻るが受け持つ
import { useSyncExternalStore } from 'react';
import { t } from '../../i18n.mjs';
import { backToChat, getReturn, subscribeReturn } from '../../message-refs.mjs';
import { Button } from '../components/Controls';
import { BackIcon } from '../frame/icons';

export function BackToChat() {
  const address = useSyncExternalStore(subscribeReturn, getReturn, getReturn);
  if (!address) return null;
  return <Button className="back-chat" onClick={() => backToChat()}><BackIcon />{t('app.backToChat')}</Button>;
}
