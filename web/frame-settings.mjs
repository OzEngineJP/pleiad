// i18n-dynamic: app.frame.profile
// i18n-dynamic: app.frame.consumption
// i18n-dynamic: app.frame.billing
// i18n-dynamic: app.frame.organization
// i18n-dynamic: app.frame.connections
// i18n-dynamic: app.frame.application
// i18n-dynamic: app.frame.operator
/** @type {readonly (readonly [import('./ui/frame/types').SettingsGroup, string, readonly (readonly [string, string, string, string])[]])[]} */
export const settingsGroups = [
  ['profile', 'app.frame.profile', [
    ['profile', 'profileTab', 'profilePanel', 'app.frame.profile'],
  ]],
  ['account', 'app.frame.account', [
    ['local-account', 'local-accountTab', 'localAccountPanel', 'app.frame.account'],
    ['plus', 'plusTab', 'plusPanel', 'settings.nav.plus'],
  ]],
  ['consumption', 'app.frame.consumption', [
    ['usage', 'usageTab', 'usagePanel', 'settings.nav.usage'],
    ['billing', 'billingTab', 'billingPanel', 'app.frame.billing'],
  ]],
  ['organization', 'app.frame.organization', [
    ['organization', 'organizationTab', 'organizationPanel', 'app.frame.organization'],
  ]],
  ['connections', 'app.frame.connections', [
    ['remote', 'remoteTab', 'remotePanel', 'settings.nav.remote'],
  ]],
  ['application', 'app.frame.application', [
    ['general', 'generalTab', 'generalPanel', 'settings.nav.general'],
    ['appearance', 'appearanceTab', 'appearancePanel', 'settings.nav.appearance'],
    ['notify', 'notifyTab', 'notifyPanel', 'settings.nav.notify'],
    ['setup', 'setupTab', 'setupPanel', 'settings.nav.agents'],
    ['apiKeys', 'apiKeysTab', 'apiKeysPanel', 'settings.nav.apiKeys'],
    ['input', 'inputTab', 'inputPanel', 'settings.nav.input'],
    ['context', 'openContext', 'contextPanel', 'settings.nav.context'],
    ['delegation', 'delegationTab', 'delegationPanel', 'settings.nav.delegation'],
    ['memory', 'memoryTab', 'memoryPanel', 'settings.nav.memory'],
    ['autoCompaction', 'autoCompactionTab', 'autoCompactionPanel', 'settings.nav.autoCompaction'],
    ['browser', 'browserTab', 'browserPanel', 'settings.nav.browser'],
    ['computer', 'computerTab', 'computerPanel', 'settings.nav.computer'],
    ['voice', 'voiceTab', 'voicePanel', 'settings.nav.voice'],
    ['updates', 'updatesTab', 'updatesPanel', 'settings.nav.about'],
  ]],
  ['operator', 'app.frame.operator', [
    ['operator', 'operatorTab', 'operatorPanel', 'app.frame.operator'],
  ]],
];

export const settingsPages = settingsGroups.flatMap(([, , rows]) => rows);
export const frameSettings = ['local-account', 'profile', 'billing', 'organization', 'operator'];
export const accountSettings = new Set(['local-account', 'plus', 'profile', 'organization', 'billing', 'operator']);
export const plusSettings = new Set(['profile', 'billing', 'organization', 'operator']);
