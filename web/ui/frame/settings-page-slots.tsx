import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** 見出しの中の、本文が中身を入れられる場所（SettingsBody が置く）。付くまでの一瞬は null */
export interface SettingsPageSlots { actions: HTMLElement | null; lead: HTMLElement | null }

export const SettingsPageSlotsContext = createContext<SettingsPageSlots | null>(null);

function Slot({ name, children }: { name: keyof SettingsPageSlots; children: ReactNode }) {
  const slots = useContext(SettingsPageSlotsContext);
  // 枠の外（部品だけを描く試験など）では、その場に出す
  if (!slots) return <>{children}</>;
  const target = slots[name];
  return target ? createPortal(children, target) : null;
}

/** ページの見出しの右に、本文の操作を出す（メンバーの「招待」など） */
export const SettingsPageActions = ({ children }: { children: ReactNode }) => <Slot name="actions">{children}</Slot>;

/** 見出しとタブの間に、全部のタブに共通のものを出す（委譲の「自動で選ぶ」・プラグインのフォルダーの状態など） */
export const SettingsPageLead = ({ children }: { children: ReactNode }) => <Slot name="lead">{children}</Slot>;
