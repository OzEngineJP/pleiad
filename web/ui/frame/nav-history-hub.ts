import { useSyncExternalStore } from 'react';

/** 一覧の 1 行（web/frame-nav-history.mjs の groupsOf） */
export type NavRow = { hash: string; title: string; kind: string; kindLabel: string; age: string; current: boolean };
export type NavGroup = { label: string; rows: NavRow[] };
export type NavSnapshot = {
  desktop: boolean; canBack: boolean; canForward: boolean;
  popOpen: boolean; popFocus: boolean; focusList: number;
  groups: NavGroup[];
};
/** 戻る・進む・履歴の記録（web/frame-nav-history.mjs の createFrameNavHistory）のうち、画面の部品が使う口 */
export interface NavHistoryStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): NavSnapshot;
  back(): void;
  forward(): void;
  openPop(focus?: boolean): void;
  closePop(returnFocus?: boolean): void;
  togglePop(focus?: boolean): void;
  choose(hash: string): void;
}

// 記録は 1 つの窓に 1 つ。画面枠（mountAppFrame）が渡す
let nav: NavHistoryStore | null = null;
let unsubscribe: (() => void) | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };

export function provideNavHistory(next: NavHistoryStore | null) {
  if (next === nav) return;
  unsubscribe?.();
  nav = next;
  unsubscribe = next ? next.subscribe(emit) : null;
  emit();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => nav?.getSnapshot() ?? null;

export function useNavHistory() {
  const snap = useSyncExternalStore(subscribe, snapshot, snapshot);
  return snap && nav ? { nav, snap } : null;
}
