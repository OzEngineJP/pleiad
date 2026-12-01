// i18n-dynamic: app.frame.application
// i18n-dynamic: app.frame.operatorGroup
/** @type {readonly (readonly [import('./ui/frame/types').SettingsGroup, string, readonly (readonly [string, string, string, string])[]])[]} */
export const settingsGroups = [
  // Plus には入口を 1 つだけ置く。アカウント・使用状況と請求・組織・運営者の入口はこのページの中に並べる。
  // Plus の設定の契約（web/plus-settings-contract.mjs）があるときは、この入口の代わりに Plus が返した項目を左の列に並べる
  ['plus', 'settings.nav.plus', [
    ['plus', 'plusTab', 'plusPanel', 'settings.nav.plus'],
  ]],
  // 運営者のまとまりは、契約が運営者の項目を返したときだけ出る（行は固定では持たない）
  ['operator', 'app.frame.operatorGroup', []],
  ['application', 'app.frame.application', [
    ['general', 'generalTab', 'generalPanel', 'settings.nav.general'],
    ['appearance', 'appearanceTab', 'appearancePanel', 'settings.nav.appearance'],
    ['notify', 'notifyTab', 'notifyPanel', 'settings.nav.notify'],
    ['setup', 'setupTab', 'setupPanel', 'settings.nav.agents'],
    ['apiKeys', 'apiKeysTab', 'apiKeysPanel', 'settings.nav.apiKeys'],
    ['usage', 'usageTab', 'usagePanel', 'settings.nav.usage'],
    ['delegation', 'delegationTab', 'delegationPanel', 'settings.nav.delegation'],
    ['memory', 'memoryTab', 'memoryPanel', 'settings.nav.memory'],
    ['input', 'inputTab', 'inputPanel', 'settings.nav.input'],
    ['context', 'openContext', 'contextPanel', 'settings.nav.context'],
    ['autoCompaction', 'autoCompactionTab', 'autoCompactionPanel', 'settings.nav.autoCompaction'],
    ['browser', 'browserTab', 'browserPanel', 'settings.nav.browser'],
    ['computer', 'computerTab', 'computerPanel', 'settings.nav.computer'],
    ['voice', 'voiceTab', 'voicePanel', 'settings.nav.voice'],
    ['remote', 'remoteTab', 'remotePanel', 'settings.nav.remote'],
    ['updates', 'updatesTab', 'updatesPanel', 'settings.nav.about'],
  ]],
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
