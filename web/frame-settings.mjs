import { ANYWHERE, DESKTOP_SCREEN, PC_HOST } from './shows-rule.mjs';

// i18n-dynamic: settings.group.
// i18n-dynamic: settings.tab.
// i18n-dynamic: app.frame.operatorGroup
/**
 * 設定のページ。左の列は見出しで区切った 1 段の一覧で、1 行が 1 ページ。まとまり（見出し）ごとに、上から並ぶ順に書く。
 * 各行は [ページの ID, 左の列の行のボタンの id, 本文の id, 名前の鍵, shows（出す画面とホスト。web/shows-rule.mjs）, タブ]。
 * タブは [タブの ID, 名前の鍵, shows]。2 種類以上の中身があるページだけに書く（出せるタブが 1 つなら、枠はタブの列を出さない）。
 * 出す・出さないは web/setting-shows.mjs の shows('page.<ID>')・shows('page.<ID>/<タブ>') で引く。
 * 道筋（URL）は settings/<ID>/<タブ>/<残り>。前の項目の名前からの読み替えは web/frame-routes.mjs。
 * 運営者のページは固定では持たない（Plus の設定の契約が返した項目だけが入る。web/ui/frame/settings-pages.ts）。
 * @typedef {readonly [string, string, import('./shows-rule.mjs').Shows]} SettingsTabRow
 * @typedef {readonly [string, string, string, string, import('./shows-rule.mjs').Shows, (readonly SettingsTabRow[])?]} SettingsPageRow
 * @type {readonly (readonly [import('./ui/frame/types').SettingsCategory, string, readonly SettingsPageRow[]])[]}
 */
export const settingsGroups = [
  ['app', 'settings.group.app', [
    ['general', 'generalTab', 'generalPanel', 'settings.nav.general', ANYWHERE],
    ['notify', 'notifyTab', 'notifyPanel', 'settings.nav.notify', ANYWHERE],
    ['voice', 'voiceTab', 'voicePanel', 'settings.nav.voice', ANYWHERE],
    ['about', 'aboutTab', 'aboutPanel', 'settings.nav.about', ANYWHERE],
  ]],
  ['agents', 'settings.group.agents', [
    ['connections', 'connectionsTab', 'connectionsPanel', 'settings.nav.connections', ANYWHERE, [
      ['agents', 'settings.tab.agents', ANYWHERE],
      ['usage', 'settings.tab.usage', ANYWHERE],
    ]],
    ['chat', 'chatTab', 'chatPanel', 'settings.nav.chat', ANYWHERE],
    ['delegation', 'delegationTab', 'delegationPanel', 'settings.nav.delegation', ANYWHERE, [
      ['candidates', 'settings.tab.candidates', ANYWHERE],
      ['kinds', 'settings.tab.kinds', ANYWHERE],
      ['detail', 'settings.tab.detail', ANYWHERE],
    ]],
    ['access', 'accessTab', 'accessPanel', 'settings.nav.access', ANYWHERE, [
      ['browser', 'settings.tab.browser', ANYWHERE],
      ['computer', 'settings.tab.computer', ANYWHERE],
      ['shell', 'settings.tab.shell', ANYWHERE],
    ]],
    ['plugins', 'pluginsTab', 'pluginsPanel', 'settings.nav.plugins', ANYWHERE, [
      ['instructions', 'settings.tab.instructions', ANYWHERE],
      ['skills', 'settings.tab.skills', ANYWHERE],
      ['mcp', 'settings.tab.mcp', ANYWHERE],
      ['hooks', 'settings.tab.hooks', ANYWHERE],
      // 外の AI から使う設定。クラウドでは使えないので、タブごと出さない
      ['outside', 'settings.tab.outside', PC_HOST],
    ]],
    ['secrets', 'secretsTab', 'secretsPanel', 'settings.nav.secrets', ANYWHERE],
  ]],
  // Plus の設定の契約（web/plus-settings-contract.mjs）があるときは、profile・links と workspace の固定の行の代わりに、Plus が返した節を並べる
  ['account', 'settings.group.account', [
    ['profile', 'profileTab', 'profilePanel', 'settings.nav.profile', ANYWHERE],
    ['links', 'linksTab', 'linksPanel', 'settings.nav.links', ANYWHERE],
    // 本文は PC のアプリの登録だけが持つ（ブラウザー版では空なので出さない）
    ['remote', 'remoteTab', 'remotePanel', 'settings.nav.remote', DESKTOP_SCREEN, [
      ['allow', 'settings.tab.allow', ANYWHERE],
      ['hosts', 'settings.tab.hosts', ANYWHERE],
      ['share', 'settings.tab.share', ANYWHERE],
    ]],
    ['data', 'dataTab', 'dataPanel', 'settings.nav.data', ANYWHERE],
  ]],
  ['workspace', 'settings.group.workspace', [
    ['workspace', 'workspaceTab', 'workspacePanel', 'settings.group.workspace', ANYWHERE],
  ]],
  ['operator', 'app.frame.operatorGroup', []],
];

export const settingsPages = settingsGroups.flatMap(([, , rows]) => rows);

/** 設定の歯車・行き先の指定が無いときに開くページ */
export const DEFAULT_SETTINGS_PAGE = 'connections';

/**
 * Pleiad Plus のページの中の入口（使用状況と請求・ストレージ・組織・運営者）を、今のアカウントの状態で出すか決める。
 * 旧設定の「請求」「組織」「組織の請求」「運営者」を出す条件をそのまま持ち込んでいる。
 * ストレージは Plus の account.storageEnabled が true のときだけ出す（ブラウザー版は GET /session、デスクトップ版は GET /v1/account から読む）。
 * 権限では絞らない（ゲストを除く全員に出す。組織全体の一覧は Plus の画面の中で管理者にだけ出る）。
 * 古い Plus（storageEnabled が無い）・false・まだ読めていないときは出さない。
 * Plus の設定の契約があるブラウザー版は、この固定の行ではなく契約の項目が左の列に並ぶ。
 * @param {'billing' | 'storage' | 'organization' | 'organization-billing' | 'operator'} section
 * @param {import('./ui/frame/types').FrameState['plus']} plus
 */
export function plusSectionVisible(section, plus) {
  if (!plus.connected) return false;
  if (section === 'storage') return plus.settings?.storageEnabled === true;
  if (section === 'operator') return plus.operator;
  if (section === 'billing') return plus.settings?.personalBilling !== false;
  if (section === 'organization-billing') return plus.settings?.organizationBilling ?? true;
  return plus.settings?.organizationName !== '';
}
