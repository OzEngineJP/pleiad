// i18n-dynamic: app.frame.profile
// i18n-dynamic: app.frame.consumption
// i18n-dynamic: app.frame.management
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
    ['billing', 'billingTab', 'billingPanel', 'app.frame.consumption'],
  ]],
  ['organization', 'app.frame.organization', [
    ['organization', 'organizationTab', 'organizationPanel', 'app.frame.organization'],
    ['organization-billing', 'organization-billingTab', 'organizationBillingPanel', 'app.frame.consumption'],
    ['integrations', 'integrationsTab', 'integrationsPanel', 'app.frame.connections'],
  ]],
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
    ['plus', 'plusTab', 'plusPanel', 'settings.nav.plus'],
    ['updates', 'updatesTab', 'updatesPanel', 'settings.nav.about'],
  ]],
  ['operator', 'app.frame.management', [
    ['operator', 'operatorTab', 'operatorPanel', 'app.frame.operator'],
  ]],
];

export const settingsPages = settingsGroups.flatMap(([, , rows]) => rows);
export const frameSettings = ['local-account', 'profile', 'billing', 'organization', 'organization-billing', 'integrations', 'operator'];
export const accountSettings = new Set([...frameSettings, 'plus']);
export const plusSettings = new Set(frameSettings.filter(id => id !== 'local-account'));

/** @param {string} id @param {import('./ui/frame/types').FrameState['plus']} plus @param {import('./ui/frame/types').SettingsEntry} [entry] */
export function plusSettingVisible(id, plus, entry) {
  if (!plus.connected || entry?.visible === false) return false;
  if (id === 'operator') return plus.operator;
  if (id === 'integrations') return Boolean(entry);
  if (id === 'billing') return plus.settings?.personalBilling !== false;
  if (id === 'organization-billing') return Boolean(entry && (plus.settings?.organizationBilling ?? true));
  if (id === 'organization') return plus.settings?.organizationName !== '';
  return true;
}
