import type { ComponentPropsWithRef } from 'react';
import { Button } from './Button';

export type SwitchProps = Omit<ComponentPropsWithRef<typeof Button>, 'role' | 'aria-checked'> & {
  checked: boolean;
};

export function Switch({ checked, className, ...props }: SwitchProps) {
  return <Button {...props} className={className ? `cx-sw ${className}` : 'cx-sw'} role="switch" aria-checked={checked} />;
}

/** 一部だけオン（mixed）を持つ 3 値のスイッチ。行の全体のスイッチに使う */
export function TriSwitch({ state, className, ...props }: Omit<ComponentPropsWithRef<typeof Button>, 'role' | 'aria-checked'> & {
  state: 'true' | 'mixed' | 'false';
}) {
  return <Button {...props} className={className ? `cx-sw ${className}` : 'cx-sw'} role="checkbox" aria-checked={state} />;
}

/** 並べた選択肢の 1 つ（ラジオグループの中で使う）。ボタンの見た目のまま、選んでいるかを伝える */
export function ChoiceButton({ checked, ...props }: Omit<ComponentPropsWithRef<typeof Button>, 'role' | 'aria-checked'> & {
  checked: boolean;
}) {
  return <Button {...props} role="radio" aria-checked={checked} />;
}
