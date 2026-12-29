import type { ComponentType, ReactNode } from 'react';
import type { SettingScope } from '../patterns/ScopeHeaderBar';
import type { SettingsScopeSource } from './settings-scope';

export interface AppRoute {
  hostId?: string;
  area: string;
  path: readonly string[];
}

export interface FrameSectionProps {
  path: readonly string[];
  /** 設定のページで開いているタブ（タブを持つページだけ）。path はタブの後ろの残り */
  tab?: string;
  /** Plus の設定の契約の項目で、開いた節（1 節 = 1 ページのときだけ） */
  section?: string;
  active: boolean;
  /** 左の一覧の面（'chats' か 'channels'）。一覧の部品を面の間で共有するため、どちらの面かを渡す */
  face?: 'chats' | 'channels';
  /** target.hostId は、会話の行を開くとき持ち主のホストを決めて渡す（無ければ会話の持ち主の表で決まる） */
  navigate: (path: readonly string[], target?: { hostId?: string; replace?: boolean }) => void;
  closeList: () => void;
  listOpener?: ReactNode;
}

export interface FrameArea {
  id: string;
  label: string;
  icon: ReactNode;
  List?: ComponentType<FrameSectionProps>;
  ListTitle?: ComponentType<FrameSectionProps & { label: string }>;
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
 * 登録された項目の出どころ。左の列のまとまり（SettingsCategory）は、固定のページ（web/frame-settings.mjs）に無い項目だけこれで決める:
 * 運営者は運営者、organization はワークスペース、application は Pleiad、ほか（plus・profile・account）はアカウント
 * （web/settings-pages.mjs の registeredCategory）。Plus 側が古い名前（profile・account・organization）で登録した項目も、型は受け付ける。
 */
export type LegacySettingsGroup = 'profile' | 'account' | 'organization';
export type SettingsGroup = 'plus' | 'operator' | 'application' | LegacySettingsGroup;
/** 設定の左の列のまとまり（見出し）。運営者は、Plus の設定の契約が運営者の項目を返したときだけ出る */
export type SettingsCategory = 'app' | 'agents' | 'account' | 'workspace' | 'operator';
export type Translate = (key: string, values?: Record<string, string | number>) => string;

export interface SettingsTab { id: string; label: string }

/** 設定の左の列の 1 行 = 本文の 1 ページ（web/settings-pages.mjs が、固定の表と登録された項目から作る） */
export interface SettingsPage {
  /** 固定のページは表の ID、Plus の節は <項目>/<節> */
  id: string;
  entryId: string;
  sectionId?: string;
  group: SettingsCategory;
  /** 左の列の行のボタンの id と、本文の id */
  button: string;
  panel: string;
  /** 左の列の名前 */
  label: string;
  /** 本文の見出し（古い Plus の節だけ、名前と違う） */
  title: string;
  icon: string;
  sub?: string;
  /** 行の右に注意の印を出す。読み上げる名前（状態を含める） */
  warning?: string;
  hidden: boolean;
  /** 出せるタブ。1 つだけなら、枠はタブの列を出さない */
  tabs: readonly SettingsTab[];
  /** 今は出せないものも含めた、このページのタブの ID */
  tabIds: readonly string[];
  scopes?: readonly SettingScope[];
  entry?: SettingsEntry;
  /** 本文に全部の節が並ぶ（1 節 = 1 ページでない、古い Plus） */
  stacked?: boolean;
}

/** 検索に載る欄の名前（web/settings-index.generated.mjs と、Plus の契約の fields） */
export interface SettingsField { label: string; section: string; tab?: string; words?: string }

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
  /** Plus の設定の契約が返した節。左の列は項目自身ではなく節を並べる。layout: 2 なら 1 節が 1 ページで、節はタブを持てる */
  sections?: ReadonlyArray<{ id: string; label: string; tabs?: readonly SettingsTab[] }>;
  layout?: 2;
  /** Plus の本文の欄の名前（検索に載せる） */
  fields?: readonly SettingsField[];
  /** タブを出すか（中身が無いときに消すもの）。scope はページで選んでいる範囲（ページの一覧を作るときは渡らない）。画面とホストの種類で決まるものは web/frame-settings.mjs に書く */
  tabVisible?: (tab: string, scope?: SettingScope) => boolean;
  /** 行の右に注意の印を出す（色だけにしない）。warningLabel は読み上げる名前（状態を含める） */
  warning?: boolean;
  warningLabel?: string;
  /**
   * 値を範囲（アカウント・この PC・フォルダー）ごとに持つページ。書くと、見出しの右に範囲の切り替えが 1 つ出る。
   * 本文は useSettingScope で選んだ範囲の値を読み書きする（web/ui/frame/settings-scope.tsx）。
   */
  scopes?: readonly SettingScope[];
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
 * payment は請求の画面の支払いのタブ（分かれていない古い Plus では請求と同じ画面）。
 * tenantId は、画面が今開いているワークスペース（ストレージのように、開く先をその場の所に合わせたいときに渡す）。
 * tab は、organization で開く節（その節を知らない古い Plus では、組織の設定の先頭が開く）。
 */
export type PlusSectionOpen = (section: 'organization' | 'billing' | 'payment' | 'storage', kind: 'personal' | 'organization' | undefined,
  tenantId?: string, tab?: OrganizationTab) => Promise<unknown>;
export type OrganizationTab = 'members' | 'hosts' | 'policy';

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
  /** 左のアイコン（と狭い画面の ≡）に付ける通知の印。wait は「あなた待ち」（◆）、unread は未読（青い点）。無ければ印なし */
  notificationMark?: 'wait' | 'unread' | null;
  /** 会話・チャンネルの未読の点が残っているか（通知の一覧に出ないものも含む）。「すべて既読」を押せるかの判断に使う */
  attentionUnread?: boolean;
  listOpen: boolean;
  narrow: boolean;
}
