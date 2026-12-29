import { ANYWHERE, DESKTOP_SCREEN, PC_HOST } from './shows-rule.mjs';

// i18n-dynamic: settings.category.general
// i18n-dynamic: settings.category.agents
// i18n-dynamic: settings.category.plugins
// i18n-dynamic: settings.category.secrets
// i18n-dynamic: settings.category.hosts
// i18n-dynamic: settings.category.account
// i18n-dynamic: settings.category.workspace
// i18n-dynamic: app.frame.operatorGroup
/**
 * 設定の分類。左の列は分類を 1 段目、その中の項目を 2 段目に並べ、本文は選んだ分類の項目を上から順に重ねる。
 * 各行は [項目の ID, 左の列の行のボタンの id, 本文の節の id, 名前の鍵, shows（出す画面とホスト。web/shows-rule.mjs）]。
 * 出す・出さないは web/setting-shows.mjs の shows('page.<ID>') で引く。
 * 運営者とワークスペースの行は固定では持たない（Plus の設定の契約が返した項目だけが入る。web/ui/frame/settings-categories.ts）。
 * @type {readonly (readonly [import('./ui/frame/types').SettingsCategory, string, readonly (readonly [string, string, string, string, import('./shows-rule.mjs').Shows])[]])[]}
 */
export const settingsGroups = [
  ['general', 'settings.category.general', [
    ['appearance', 'appearanceTab', 'appearancePanel', 'settings.nav.appearance', ANYWHERE],
    ['input', 'inputTab', 'inputPanel', 'settings.nav.input', ANYWHERE],
    ['notify', 'notifyTab', 'notifyPanel', 'settings.nav.notify', ANYWHERE],
    ['sync', 'syncTab', 'syncPanel', 'settings.nav.sync', ANYWHERE],
    ['voice', 'voiceTab', 'voicePanel', 'settings.nav.voice', ANYWHERE],
    ['updates', 'updatesTab', 'updatesPanel', 'settings.nav.about', ANYWHERE],
  ]],
  ['agents', 'settings.category.agents', [
    ['chatDefaults', 'chatDefaultsTab', 'chatDefaultsPanel', 'settings.nav.chatDefaults', ANYWHERE],
    ['setup', 'setupTab', 'setupPanel', 'settings.nav.connections', ANYWHERE],
    ['delegation', 'delegationTab', 'delegationPanel', 'settings.nav.delegation', ANYWHERE],
    ['autoCompaction', 'autoCompactionTab', 'autoCompactionPanel', 'settings.nav.autoCompaction', ANYWHERE],
    ['browser', 'browserTab', 'browserPanel', 'settings.nav.operationAccess', ANYWHERE],
  ]],
  ['plugins', 'settings.category.plugins', [
    ['instructions', 'instructionsTab', 'instructionsPanel', 'settings.nav.instructions', ANYWHERE],
    ['skills', 'skillsTab', 'skillsPanel', 'settings.nav.skills', ANYWHERE],
    ['mcp', 'mcpTab', 'mcpPanel', 'settings.nav.mcp', ANYWHERE],
    ['hooks', 'hooksTab', 'hooksPanel', 'settings.nav.hooks', ANYWHERE],
    // 出すのは外部サービスのログインの設定と、外の AI から使う設定。クラウドではどちらも使えないので、ページごと出さない
    ['services', 'servicesTab', 'servicesPanel', 'settings.nav.services', PC_HOST],
  ]],
  ['secrets', 'settings.category.secrets', [
    ['apiKeys', 'apiKeysTab', 'apiKeysPanel', 'settings.nav.apiKeys', ANYWHERE],
  ]],
  ['hosts', 'settings.category.hosts', [
    // 本文は PC のアプリの登録だけが持つ（ブラウザー版では空なので出さない）
    ['remote', 'remoteTab', 'remotePanel', 'settings.nav.remote', DESKTOP_SCREEN],
    ['memory', 'memoryTab', 'memoryPanel', 'settings.nav.memory', ANYWHERE],
  ]],
  // Plus にはアカウントとワークスペースの入口を分けて置く（使用量・ストレージはアカウントから外し、ワークスペースに置く）。
  // Plus の設定の契約（web/plus-settings-contract.mjs）があるときは、この固定の入口の代わりに Plus が返した項目を並べる
  ['account', 'settings.category.account', [
    ['plus', 'plusTab', 'plusPanel', 'settings.nav.plus', ANYWHERE],
  ]],
  ['workspace', 'settings.category.workspace', [
    ['workspace', 'workspaceTab', 'workspacePanel', 'settings.category.workspace', ANYWHERE],
  ]],
  ['operator', 'app.frame.operatorGroup', []],
];

export const settingsPages = settingsGroups.flatMap(([, , rows]) => rows);

/**
 * Pleiad Plus のページの中の入口（使用状況と請求・ストレージ・組織・運営者）を、今のアカウントの状態で出すか決める。
 * 旧設定の「請求」「組織」「組織の請求」「運営者」を出す条件をそのまま持ち込んでいる。
 * ストレージは Plus の account.storageEnabled が true のときだけ出す（ブラウザー版は GET /session、デスクトップ版は GET /v1/account から読む）。
 * 権限では絞らない（ゲストを除く全員に出す。組織全体の一覧は Plus の画面の中で管理者にだけ出る）。
 * 古い Plus（storageEnabled が無い）・false・まだ読めていないときは出さない。
 * Plus の設定の契約があるブラウザー版は、この固定の行ではなく契約の項目（plus-storage）が左の列に並ぶ。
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
