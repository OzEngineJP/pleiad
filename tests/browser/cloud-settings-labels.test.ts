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
  expect(t('pattern.scope.host')).toBe(host);
  const { settingsHosts } = await import('../../web/ui/data/settings-hosts.mjs');
  const name = browser ? '会社の PC' : 'クラウド';
  const hosts = settingsHosts({
    cloud: browser, own: () => 'a', connection: {},
    dependencies: { workspace: () => ({ localShared: true, hosts: [{ id: 'b', name, kind: browser ? 'pc' : 'cloud' }] }),
      state: { work: { remoteHosts: { private: { name: '個人の PC' } } } },
      plusHosts: () => [{ id: 'other', name: '別の組織の PC' }],
      hostConnections: { hostStateIfOpen: () => 'ready' } },
  } as any);
  expect(hosts.list().map(row => row.name)).toEqual([host, name]);
  expect(t('settings.plugins.skillLayer.host')).toBe(host);
  expect(t('secrets.layer.host')).toBe(host);
  expect(t('contextRebuild.hostOnly')).toContain('「' + host + '」');
  expect(t('secrets.release.message', { name: 'この PC' })).toContain(browser ? 'クラウドの この PC を' : 'この PC の この PC を');
  expect(t('upload.thisPc')).toBe('（この PC）');

  await setLanguage('en');
  expect(t('pattern.scope.host')).toBe(browser ? 'Cloud' : 'This PC');
  expect(t('settings.plugins.fromHost')).toBe(browser ? 'Cloud setting' : "This PC's setting");
  expect(t('secrets.leave.message', { name: 'Example' })).toContain(browser ? 'in the cloud' : 'to this PC');
});
