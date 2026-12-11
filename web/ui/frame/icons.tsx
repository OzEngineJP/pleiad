import { useId } from 'react';
import { brandLogoUrl } from '../../brand-marks.mjs';

export function ChatIcon() {
  return <svg className="side-face-ico side-face-chat" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path className="sf-body" d="M3.4 2.5h9.2A2.9 2.9 0 0 1 15.5 5.4v4.2a2.9 2.9 0 0 1-2.9 2.9H7.6l-3.3 2.4c-.5.35-1.1 0-1.1-.6v-1.8A2.9 2.9 0 0 1 .5 9.6V5.4A2.9 2.9 0 0 1 3.4 2.5Z"/><circle className="sf-dot" cx="4.9" cy="7.5" r="1.15"/><circle className="sf-dot" cx="8" cy="7.5" r="1.15"/><circle className="sf-dot" cx="11.1" cy="7.5" r="1.15"/></svg>;
}

export function BotIcon() {
  return <svg className="side-face-ico side-face-bot" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path className="sf-body" d="M1.18 7.3A3.13 3.13 0 0 1 5.2 3.21A3.1 3.1 0 0 1 10.8 3.21A3.13 3.13 0 0 1 14.82 7.3A7.5 5.13 0 1 1 1.18 7.3Z"/><g className="sf-eyes"><path className="sf-eye" fill="var(--bot-eye, #FFFFFF)" d="M4.6 6H5.4A1.6 1.6 0 0 1 7 7.6V10.4A1.6 1.6 0 0 1 5.4 12H4.6A1.6 1.6 0 0 1 3 10.4V7.6A1.6 1.6 0 0 1 4.6 6ZM10.6 6H11.4A1.6 1.6 0 0 1 13 7.6V10.4A1.6 1.6 0 0 1 11.4 12H10.6A1.6 1.6 0 0 1 9 10.4V7.6A1.6 1.6 0 0 1 10.6 6Z"/><path className="sf-pupil" fill="var(--bot-pupil, #1C2247)" d="M5 7H5A1 1 0 0 1 6 8V10A1 1 0 0 1 5 11H5A1 1 0 0 1 4 10V8A1 1 0 0 1 5 7ZM11 7H11A1 1 0 0 1 12 8V10A1 1 0 0 1 11 11H11A1 1 0 0 1 10 10V8A1 1 0 0 1 11 7Z"/></g></svg>;
}

const gearOutline = 'm9.5 3-.5 2a8 8 0 0 0-1.5.9l-2-.6-2.5 4.4 1.5 1.4a8 8 0 0 0 0 1.8L3 14.3l2.5 4.4 2-.6A8 8 0 0 0 9 19l.5 2h5l.5-2a8 8 0 0 0 1.5-.9l2 .6 2.5-4.4-1.5-1.4a8 8 0 0 0 0-1.8L21 9.7l-2.5-4.4-2 .6A8 8 0 0 0 15 5l-.5-2z';

const solidRailPaths = {
  settings: `${gearOutline}M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z`,
  account: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 3.4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm-5.5 10.4a6.8 6.8 0 0 0 11 0c-.9-1.8-2.8-2.9-5.5-2.9s-4.6 1.1-5.5 2.9z',
};

/**
 * ページの札のアイコン。形は従来の 1 本のパス（外形・折り返しの角・文字の 2 行を穴にしたもの）と同じで、穴を mask にして
 * 角（.sf-flap）と行（.sf-line）を別々に動かせるようにした。穴なので背景（札の面・hover）がそのまま透けるのも従来どおり。
 * 動き（選ばれたときの 1 回）は web/channels-side.css の side-face-fold / side-face-write
 */
const pagesOutline = 'M7 3h6.4c.6 0 1.2.2 1.6.7l4.3 4.4c.5.5.7 1 .7 1.6V18a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z';

function PagesRailIcon() {
  const mask = useId().replace(/:/g, '');
  return <svg className="side-face-ico side-face-pages" viewBox="2 2 20 20" aria-hidden="true" focusable="false">
    <mask id={`pages-rail-${mask}`} maskUnits="userSpaceOnUse" x="2" y="2" width="20" height="20">
      <path d={pagesOutline} fill="#fff" />
      <path className="sf-flap" d="M13.8 5.7V9h3.3z" fill="#000" />
      <rect className="sf-line" x="7.2" y="12.3" width="9.6" height="1.6" rx=".8" fill="#000" />
      <rect className="sf-line" x="7.2" y="15.7" width="7.6" height="1.6" rx=".8" fill="#000" />
    </mask>
    <path className="sf-body" d={pagesOutline} mask={`url(#pages-rail-${mask})`} />
  </svg>;
}

export function SolidRailIcon({ name }: { name: 'pages' | keyof typeof solidRailPaths }) {
  if (name === 'pages') return <PagesRailIcon />;
  return <svg className="side-face-ico" viewBox="2 2 20 20" aria-hidden="true" focusable="false">
    <path className="sf-body" fillRule="evenodd" d={solidRailPaths[name]} />
  </svg>;
}

export function GearIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={gearOutline}/><circle cx="12" cy="12" r="3"/></svg>;
}

/** アカウントのメニューの行用。戸口から出る向きの矢印（ログアウト）・戸口へ入る向きの矢印（ログイン）・運営者の画面 */
export function LogoutIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>;
}

export function LoginIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>;
}

export function OperatorIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>;
}

/** 更新の促しと「入れて再起動」のそば。今更新すると引き継げない会話が動いている印（三角に !）。説明は包む要素の title と aria-label に置く */
export function UpdateStopsIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>;
}

/** UpdateStopsIcon に説明を添えた印。説明が空なら何も出さない（待ちの文字は出さない。説明は title と aria-label にだけ置く） */
export function UpdateStops({ label, id }: { label: string; id?: string }) {
  if (!label) return null;
  return <span className="update-stops" id={id} role="img" aria-label={label} title={label}><UpdateStopsIcon /></span>;
}

export function PlanIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>;
}

export function SearchIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/></svg>;
}

export function RoutineIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 1.8"/></svg>;
}

export function BrandIcon({ src = brandLogoUrl('pleiad-icon.svg') }: { src?: string } = {}) {
  return <svg className="pm-mk" viewBox="0 0 96 96" aria-hidden="true"><use href={src + '#mark'}/></svg>;
}

/** className はボタンの直下に置く印の切り替え用（例: ic-side）。span で包むと字の行の下の線に乗って上へずれる */
export function ListIcon({ className }: { className?: string } = {}) {
  return <svg className={className ? `i ${className}` : 'i'} viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="M9.5 4v16"/></svg>;
}

export function BellIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>;
}

export function CloseIcon() {
  return <svg className="i ic-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>;
}

export function BackIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>;
}

export function MenuIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>;
}

export function PagesIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10z"/><path d="M13 3v7h7M8 14h8m-8 3h6"/></svg>;
}

export function AccountIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5.5 19c1.2-3.2 3.6-4.8 6.5-4.8s5.3 1.6 6.5 4.8"/></svg>;
}

/** プロフィール画像の部品用。カメラ（顔の角の札）・画像・ファイル・ごみ箱・小さく・大きく・→（削除の絵）・▾（開くボタン） */
export function CameraIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>;
}

export function ImageIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>;
}

export function FileIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8m8 4H8m8 4H8"/></svg>;
}

export function TrashIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>;
}

export function MinusIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>;
}

export function PlusIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>;
}

export function ArrowRightIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>;
}

/** 表示名を変える（鉛筆） */
export function PenIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/></svg>;
}

/** Google の写真を使う（人の輪郭） */
export function UserIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>;
}

export function DownIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>;
}

/** この PC・ホスト（画面と台） */
export function HostIcon() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.2"/><path d="M6 14h4M8 11v3"/></svg>;
}

/** 開いて閉じる行の印（右向き。開いているときは CSS で下へ回す） */
export function ChevronIcon({ className }: { className?: string } = {}) {
  return <svg className={className ? `i ${className}` : 'i'} viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>;
}

const settingsPaths = new Map([
  ['setup', 'M12 7V4m-8 9H2m20 0h-2M9 11v2m6-2v2M7 7h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3z'],
  ['chatDefaults', 'M4 5h16v11h-8l-5 4v-4H4zm4 4h8m-8 3h5'],
  ['usage', 'M4 17a8 8 0 0 1 16 0H4zm8 0 3-5'],
  ['organization', 'M15 19v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m16 0v-2a4 4 0 0 0-2.5-3.7M13 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zm3-3a3 3 0 0 1 0 6'],
  ['remote', 'M10 13a4 4 0 0 0 5.7 0l4-4a4 4 0 0 0-5.7-5.7l-2 2m2 5.7a4 4 0 0 0-5.7 0l-4 4a4 4 0 0 0 5.7 5.7l2-2'],
  ['appearance', 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm-4-9v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4'],
  ['apiKeys', 'm12 3 7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6zm-3 9 2 2 4-4'],
  ['input', 'M4 7h16M4 12h16M4 17h9'],
  ['autoCompaction', 'M4 5h16v4H4zm2 4v10h12V9m-8 4h4'],
  ['computer', 'M3 5h18v12H3zm9 12v4m-4 0h8'],
  ['voice', 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm-6 9a6 6 0 0 0 12 0m-6 6v3'],
  ['updates', 'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0zm-9-1v5m0-9v.1'],
  ['instructions', 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7'],
  ['skills', 'm12 3 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z'],
  ['mcp', 'M9 3v5m6-5v5M7 8h10v4a5 5 0 0 1-10 0zm5 9v4'],
  ['hooks', 'M12 4v8a4 4 0 1 1-4-4M12 4a2 2 0 1 0 0 .01'],
  ['services', 'M4 6h16v5H4zm0 7h16v5H4zM8 8.5h.1M8 15.5h.1'],
  ['sync', 'M20 11a8 8 0 0 0-14.9-3M4 5v4h4m-4 4a8 8 0 0 0 14.9 3M20 19v-4h-4'],
]);
const settingsIconAliases = new Map([
  ['integrations', 'remote'], ['delegation', 'organization'], ['workspace', 'organization'], ['browser', 'computer'], ['sharing', 'organization'],
  // Plus の設定の契約の項目（web/plus-settings-contract.mjs）。知らない ID は歯車
  ['plus-account', 'plus'], ['plus-workspace', 'organization'], ['plus-billing', 'usage'], ['plus-organization', 'organization'], ['plus-organization-billing', 'usage'],
  ['operator-accounts', 'organization'], ['operator-usage', 'usage'], ['operator-tenant-billing', 'usage'],
  ['operator-audit', 'apiKeys'], ['operator-admins', 'apiKeys'],
]);

export function SettingsIcon({ name: id }: { name: string }) {
  const name = id.startsWith('plus-') || id.startsWith('operator-') ? settingsIconAliases.get(id) ?? id : id;
  if (name === 'plus') return <AccountIcon />;
  if (name === 'notify') return <BellIcon />;
  if (name === 'memory') return <PagesIcon />;
  if (name === 'general') return <HostIcon />;
  if (name === 'context') return <ListIcon />;
  const key = settingsIconAliases.get(name) ?? name;
  const path = settingsPaths.get(key);
  return path ? <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg> : <GearIcon />;
}

const categoryIcons: Record<string, string> = { agents: 'setup', secrets: 'apiKeys', workspace: 'organization', plugins: 'skills', account: 'plus' };

/** 設定の分類（左の列の 1 段目）のアイコン */
export function SettingsCategoryIcon({ name }: { name: string }) {
  if (name === 'general') return <GearIcon />;
  if (name === 'hosts') return <HostIcon />;
  if (name === 'operator') return <OperatorIcon />;
  return <SettingsIcon name={categoryIcons[name] ?? name} />;
}
