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
}

export type SettingsGroup = 'profile' | 'account' | 'organization' | 'application' | 'operator';
export type Translate = (key: string, values?: Record<string, string>) => string;

export interface SettingsEntry {
  id: string;
  label: string;
  group: SettingsGroup;
  Body?: ComponentType<FrameSectionProps>;
  loadBody?: () => Promise<ComponentType<FrameSectionProps>>;
  visible?: boolean;
  requiresPlus?: boolean;
}

export type NativeLists = Record<'chats' | 'channels', ComponentType<FrameSectionProps>>;

export interface PlusSettingsNavigation {
  organizationName: string;
  personalBilling: boolean;
  organizationBilling: boolean;
}

export interface FrameState {
  nativeLists?: NativeLists;
  route: AppRoute;
  areas: readonly FrameArea[];
  settings: readonly SettingsEntry[];
  plus: { available: boolean; connected: boolean; email: string; operator: boolean; settings?: PlusSettingsNavigation };
  listOpen: boolean;
  narrow: boolean;
}
