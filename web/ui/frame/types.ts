import type { ComponentType, ReactNode } from 'react';
import type { SettingScope } from '../patterns/ScopeHeaderBar';
import type { SettingsScopeSource } from './settings-scope';

/** 設定を書く先のホストの選択肢（左の列の上の切り替え） */
export interface SettingsHostChoice {
  hosts: readonly { id: string; name: string }[];
  current: string;
  choose: (id: string) => void;
}

export interface AppRoute {
  area: string;
  path: readonly string[];
}

export interface FrameSectionProps {
  path: readonly string[];
  active: boolean;
  /** 左の一覧の面（'chats' か 'channels'）。一覧の部品を面の間で共有するため、どちらの面かを渡す */
  face?: 'chats' | 'channels';
  /** target.hostId は、会話の行を開くとき持ち主のホストを決めて渡す（無ければ会話の持ち主の表で決まる） */
  navigate: (path: readonly string[], target?: { hostId?: string }) => void;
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
  /**
   * 右の面を自分では持たず、会話・チャンネルの本物の画面をそのまま出す領域（通知）。住所は `#pleiad/<id>/<chats|channels>/…` で、
   * 左は List、右は path の 2 つ目以降が指す会話・チャンネル。Body は持たない。
   */
  nativeBody?: boolean;
}

/**
 * 登録された項目の出どころ。左の列の分類（SettingsCategory）は、固定の行（web/frame-settings.mjs）に無い項目だけこれで決める:
 * 運営者は運営者、organization はワークスペース、application は一般、hosts はホストと端末、ほか（plus・profile・account）はアカウント
 * （web/ui/frame/settings-categories.ts）。Plus 側が古い名前（profile・account・organization）で登録した項目も、型は受け付ける。
 */
export type LegacySettingsGroup = 'profile' | 'account' | 'organization';
export type SettingsGroup = 'plus' | 'operator' | 'application' | 'hosts' | LegacySettingsGroup;
/** 設定の左の列の 1 段目。運営者は、Plus の設定の契約が運営者の項目を返したときだけ出る */
export type SettingsCategory = 'general' | 'agents' | 'plugins' | 'secrets' | 'hosts' | 'account' | 'workspace' | 'operator';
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
  /** Plus の設定の契約が指定した分類。古い Plus は付けない */
  category?: 'account' | 'workspace';
  /** Plus の設定の契約が返した、分類の中の節。左の列は項目自身ではなく節を並べる */
  sections?: ReadonlyArray<{ id: string; label: string }>;
  /** 行の右に ⚠ を出す（色だけにしない）。warningLabel は読み上げる名前（状態を含める） */
  warning?: boolean;
  warningLabel?: string;
  /**
   * 値を範囲（アカウント・この PC・フォルダー）ごとに持てる項目。本文が useSettingScope で選んだ範囲の値を読み書きするときだけ書く。
   * 本文が useSettingScope を呼ぶと、見出しが範囲を切り替える帯になる（呼ばない本文には帯を出さない。web/ui/frame/settings-scope.tsx）。
   */
  scopes?: readonly SettingScope[];
  /** 帯の右に出すもの（今の範囲と、フォルダーならその絶対パスが渡る）。帯を出す項目のものだけが使われる */
  bandActions?: (current: { scope: SettingScope; folder?: string }) => ReactNode;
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
export interface AccountActions { signIn?: () => void; signOut?: () => void; avatar?: AvatarActions }

/**
 * Plus のアカウントのプロフィール画像の口（web/plus-avatar.mjs）。デスクトップ版は core の WS と /plus-avatar/、
 * ブラウザー版は Plus の /session/account/avatar と /session/avatars/ を使う。失敗は AvatarError（code）で投げる。
 */
export interface AvatarActions {
  /** 見せる画像の URL（版付き。同じ版のあいだは覚えておける） */
  url: (uid: string, version: number) => string;
  /** 切り抜いた画像（256×256 の WebP か JPEG、100 KB まで）を自分の画像にする */
  set: (image: Blob) => Promise<void>;
  /** ログインに使った Google の写真を写す */
  google: () => Promise<void>;
  remove: () => Promise<void>;
}

/**
 * Plus のアカウントの表示名の口（web/plus-profile.mjs の desktopProfileActions）。デスクトップ版だけ（core の WS の plusProfileSet）。
 * 失敗は ProfileError（code）で投げる。
 */
export interface ProfileActions {
  /** 名前を変える。空・空白だけなら初期値（Google のアカウント名、無ければメールの @ より前）に戻す */
  setName: (value: string) => Promise<void>;
}

export interface FrameState {
  nativeLists?: NativeLists;
  route: AppRoute;
  areas: readonly FrameArea[];
  settings: readonly SettingsEntry[];
  /**
   * displayName: the name the person chose (or Plus's default). Absent for an older Plus; then the frame shows the email's part
   * before the @ (personName in web/plus-profile.mjs), never the whole address.
   * avatarVersion: the profile image's version (null: none). Absent when this Plus has no profile images; then no image entry shows.
   * googlePhoto: the sign-in carries a Google photo that can be copied.
   */
  plus: { available: boolean; connected: boolean; email: string; displayName?: string; operator: boolean; settings?: PlusSettingsNavigation;
    uid?: string; avatarVersion?: number | null; googlePhoto?: boolean };
  /** True once this screen has a way to reach the Plus pages. Until then Pages stay out of the rail, even when signed in. */
  pagesReady: boolean;
  /** 登録されていれば、Pleiad Plus のページの「使用状況と請求」「組織」がこれで開く。無ければ既定の外部リンクを開く。 */
  plusSections?: PlusSectionOpen;
  /** 登録されていれば、アカウントのメニューに「ログイン」「ログアウト」が出る。無ければ「設定」（と運営の画面）だけ。 */
  accountActions?: AccountActions;
  /** 登録されていれば、範囲を持つ設定の項目が、帯で選んだ範囲の値を読み書きする口（settings.get・settings.set・settings.reset）。 */
  settingsScope?: SettingsScopeSource;
  /**
   * 設定を書く先のホスト（同じ PC の WSL があるときだけ）。hosts の先頭はこの PC。choose で切り替えると、
   * そのホストで変えられる項目だけが並ぶ（web/ui/data/client-settings.mjs）
   */
  settingsHost?: SettingsHostChoice;
  /** 左のアイコン（と狭い画面の ≡）に付ける通知の印。wait は「あなた待ち」（◆）、unread は未読（青い点）。無ければ印なし */
  notificationMark?: 'wait' | 'unread' | null;
  /** 会話・チャンネルの未読の点が残っているか（通知の一覧に出ないものも含む）。「すべて既読」を押せるかの判断に使う */
  attentionUnread?: boolean;
  listOpen: boolean;
  narrow: boolean;
}
