import { useEffect, useId } from 'react';
import { t } from '../../i18n.mjs';
import { ensureLockTips } from '../../lock-tip.mjs';
import { Button } from '../components/Button';
import { formatJaSpacing } from './jaSpacing';
import './patterns.css';

/**
 * 名前のすぐ右に置く「？」。説明は名前の上に浮かべて出す（鍵の理由と同じ吹き出し: web/lock-tip.mjs）。
 *   - マウスは乗せて少し待つ・キーボードは焦点・タッチは押すと開く。Esc か外を押すと閉じる
 *   - text は 2 文まで。料金・外へ送るもの・警告・操作できない理由は「？」に入れず、行の説明（description）に出す
 */
export function HelpTip({ name, text }: { name: string; text: string }) {
  const id = useId();
  useEffect(() => { ensureLockTips(); }, []);
  return <>
    <Button className="help-tip" data-tip={text} data-tip-help="" aria-describedby={id}
      aria-label={formatJaSpacing(t('pattern.help.aria', { name }))}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9.2 9.3a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.3-2.8 4M12 17.6v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />
      </svg>
    </Button>
    <span id={id} hidden>{text}</span>
  </>;
}
