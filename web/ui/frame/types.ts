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
  activate?: () => void;
  /** Pleiad Plus にログインしていないときは、左のアイコンの列に出さない（ページとデータベースは Plus に置く） */
  requiresPlus?: boolean;
}

/**
 * 設定の左のまとまりは「Pleiad Plus」「運営者」「アプリ」の 3 つ。運営者は、Plus の設定の契約（web/plus-settings-contract.mjs）が
 * 運営者の項目を返したときだけ出る。Plus 側が古い名前（profile・account・organization）で登録した項目は、型は受け付け、
 * 実行時に Plus のまとまりへ寄せて出す（SettingsNavigation）。
 */
export type LegacySettingsGroup = 'profile' | 'account' | 'organization';
export type SettingsGroup = 'plus' | 'operator' | 'application' | LegacySettingsGroup;
export type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface SettingsEntry {
  id: string;
  label: string;
  group: SettingsGroup;
  Body?: ComponentType<FrameSectionProps>;
  loadBody?: () => Promise<ComponentType<FrameSectionProps>>;
  visible?: boolean;
  requiresPlus?: boolean;
  /** Plus の設定の契約（settingsEntries）が返した項目。これがあるとき、左の列は固定の「Pleiad Plus」の行の代わりにこの項目を並べる。 */
  contract?: boolean;
  /** 行の補足（組織名など。契約の項目の sub） */
  sub?: string;
  /** 行の右に ⚠ を出す（色だけにしない）。warningLabel は読み上げる名前（状態を含める） */
  warning?: boolean;
  warningLabel?: string;
}

export type NativeLists = Record<'chats' | 'channels', ComponentType<FrameSectionProps>>;

export interface PlusSettingsNavigation {
  organizationName: string;
  personalBilling: boolean;
  organizationBilling: boolean;
  /** Plus が保存容量の管理を出している（GET /session の account.storageEnabled が true）かつ、ゲスト以外のワークスペースがある。無い・古い Plus は false。 */
  storageEnabled: boolean;
}

/**
 * Plus の組織・請求・ストレージの画面を開く（ブラウザー版は Plus が配る別の画面へ移る）。
 * tenantId は、画面が今開いているワークスペース（ストレージのように、開く先をその場の所に合わせたいときに渡す）。
 */
export type PlusSectionOpen = (section: 'organization' | 'billing' | 'storage', kind: 'personal' | 'organization' | undefined,
  tenantId?: string) => Promise<unknown>;

/**
 * アイコンの列のいちばん下の丸（アカウントのメニュー）の「ログイン」「ログアウト」。
 * デスクトップ版は両方、Plus が配る画面（ブラウザー版）はログアウトだけを登録する（ログインは入口の画面が受け持つ）。
 */
export interface AccountActions { signIn?: () => void; signOut?: () => void }

export interface FrameState {
  nativeLists?: NativeLists;
  route: AppRoute;
  areas: readonly FrameArea[];
  settings: readonly SettingsEntry[];
  /** displayName: the name the person chose (or Plus's default). Absent for an older Plus; then the email is what the frame shows. */
  plus: { available: boolean; connected: boolean; email: string; displayName?: string; operator: boolean; settings?: PlusSettingsNavigation };
  /** True once this screen has a way to reach the Plus pages. Until then Pages stay out of the rail, even when signed in. */
  pagesReady: boolean;
  /** 登録されていれば、Pleiad Plus のページの「使用状況と請求」「組織」がこれで開く。無ければ既定の外部リンクを開く。 */
  plusSections?: PlusSectionOpen;
  /** 登録されていれば、アカウントのメニューに「ログイン」「ログアウト」が出る。無ければ「設定」（と運営の画面）だけ。 */
  accountActions?: AccountActions;
  listOpen: boolean;
  narrow: boolean;
}
