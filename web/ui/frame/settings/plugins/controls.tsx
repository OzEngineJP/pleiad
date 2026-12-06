import type { ComponentPropsWithRef } from 'react';
import { Button } from '../../../components/Button';

/*
 * プラグインの画面の中だけで使う、ボタンの見た目の選択部品。
 * 共通の部品には足さず、共通の Button に aria-pressed を付けるだけで作る
 * （aria-pressed は true・false・mixed の 3 つを読み上げに伝えられる）。
 */
type PlainButton = Omit<ComponentPropsWithRef<typeof Button>, 'role' | 'aria-pressed' | 'aria-checked'>;

/** 一部だけオン（mixed）を持つ 3 値のスイッチ。行の全体のスイッチに使う */
export function TriSwitch({ state, className, ...props }: PlainButton & { state: 'true' | 'mixed' | 'false' }) {
  return <Button {...props} className={className ? `cx-sw ${className}` : 'cx-sw'} aria-pressed={state} />;
}

/** 並べた選択肢の 1 つ。ボタンの見た目のまま、選んでいるかを伝える */
export function ChoiceButton({ checked, ...props }: PlainButton & { checked: boolean }) {
  return <Button {...props} aria-pressed={checked} />;
}
