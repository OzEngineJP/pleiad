import type { ComponentType, ReactNode } from 'react';

export interface AppRoute {
  area: string;
  path: readonly string[];
}

export interface FrameSectionProps {
  path: readonly string[];
  active: boolean;
  navigate: (path: readonly string[]) => void;
  closeList: () => void;
  listOpener?: ReactNode;
}

export interface FrameArea {
  id: string;
  label: string;
  icon: ReactNode;
  List?: ComponentType<FrameSectionProps>;
  Body?: ComponentType<FrameSectionProps>;
  providesHeader?: boolean;
  /** Pleiad Plus にログインしていないときは、左のアイコンの列に出さない（ページとデータベースは Plus に置く） */
  requiresPlus?: boolean;
}

export type SettingsGroup = 'profile' | 'account' | 'consumption' | 'organization' | 'connections' | 'application' | 'operator';

export interface SettingsEntry {
  id: string;
  label: string;
  group: SettingsGroup;
  Body?: ComponentType<FrameSectionProps>;
  requiresPlus?: boolean;
}

export type NativeLists = Record<'chats' | 'channels', ComponentType<FrameSectionProps>>;

export interface FrameState {
  nativeLists?: NativeLists;
  route: AppRoute;
  areas: readonly FrameArea[];
  settings: readonly SettingsEntry[];
  plus: { available: boolean; connected: boolean; email: string; operator: boolean };
  /** True once this screen has a way to reach the Plus pages. Until then Pages stay out of the rail, even when signed in. */
  pagesReady: boolean;
  listOpen: boolean;
  narrow: boolean;
}
