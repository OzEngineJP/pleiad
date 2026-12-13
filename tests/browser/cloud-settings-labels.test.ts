import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test.each([true, false])('設定のホストの表示（Plus ブラウザー版 %s）', async browser => {
  vi.stubGlobal('document', {
    querySelector: (selector: string) => browser && selector === 'meta[name="pleiad-plus-startup"]' ? {} : null,
  });
  const { t, setLanguage } = await import('../../web/i18n.mjs');
  await setLanguage('ja');
  const host = browser ? 'クラウド' : 'この PC';
  expect(t('app.frame.settingsAccountGroup')).toBe('アカウントと' + host);
  expect(t('pattern.scope.host')).toBe(host);
  expect(t('settings.scopeTitle.host', { name: 'チャットの既定値' })).toBe(browser ? 'クラウドのチャットの既定値' : 'この PC のチャットの既定値');
  expect(t('settings.plugins.skillLayer.host')).toBe(host);
  expect(t('secrets.layer.host')).toBe(host);
  expect(t('contextRebuild.hostOnly')).toContain('「' + host + '」');
  expect(t('secrets.release.message', { name: 'この PC' })).toContain(browser ? 'クラウドの この PC を' : 'この PC の この PC を');
  expect(t('upload.thisPc')).toBe('（この PC）');

  await setLanguage('en');
  expect(t('app.frame.settingsAccountGroup')).toBe(browser ? 'Account and Cloud' : 'Account and this PC');
  expect(t('pattern.scope.host')).toBe(browser ? 'Cloud' : 'This PC');
  expect(t('settings.scopeTitle.host', { name: 'Chat defaults' })).toBe(browser ? 'Chat defaults · Cloud' : 'Chat defaults · This PC');
  expect(t('settings.plugins.fromHost')).toBe(browser ? 'Cloud setting' : "This PC's setting");
  expect(t('secrets.leave.message', { name: 'Example' })).toContain(browser ? 'in the cloud' : 'to this PC');
  expect(t('settings.nav.remote')).toBe(browser ? 'Connections to the cloud' : 'Connections to this PC');
});
