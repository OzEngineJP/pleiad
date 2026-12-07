// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { VoiceSettings } from '../../web/ui/frame/settings/VoiceSettings';
import { SyncSettings } from '../../web/ui/frame/settings/SyncSettings';
import { UpdateSettings } from '../../web/ui/frame/settings/UpdateSettings';
import { createUpdateSettings } from '../../web/ui/data/update-settings.mjs';
import { inputPrefs } from '../../web/composer/input-prefs.mjs';
import { GeneralSettings } from '../../web/ui/frame/settings/GeneralSettings';
import { settingsGroups } from '../../web/frame-settings.mjs';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';

// 実物の日本語辞書で引く。無い鍵は例外にして、鍵のまま画面に出る不具合を見逃さない
type Dictionary = { [key: string]: Dictionary | string };
const ja = JSON.parse(readFileSync(join(process.cwd(), 'web/locales/ja/ui.json'), 'utf8')) as Dictionary;
const translate = (key: string, args: Record<string, unknown> = {}) => {
  let node: Dictionary | string | undefined = ja;
  for (const part of key.split('.')) node = typeof node === 'object' ? node[part] : undefined;
  if (typeof node !== 'string') throw new Error(`missing key ${key}`);
  return node.replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name] ?? ''));
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function voiceSource(overrides: Record<string, unknown> = {}) {
  const save = vi.fn(async () => ({}));
  const source = {
    unavailable: undefined,
    read: async () => ({
      via: 'plus', keyRef: undefined, hasKey: false, storage: undefined,
      plus: { state: 'on', available: true, signedIn: true, status: 'plus', email: 'plus@example.com' },
      settings: normalizeVoiceSettings({}),
      ...overrides,
    }),
    save, listKeys: async () => ({ keys: [], uses: {}, plus: undefined }),
    choose: vi.fn(async () => ({})), register: vi.fn(async () => ({})), loginPlus: vi.fn(async () => ({})), openKeys: vi.fn(),
    onChange: () => () => {},
  };
  return { source: source as unknown as Parameters<typeof VoiceSettings>[0]['source'], save };
}

test('voice settings name every field in words and show Plus as the chosen key while signed in', async () => {
  const { source, save } = voiceSource();
  render(<VoiceSettings source={source} t={translate} />);
  for (const label of ['声', '文字起こしモデル', '予備の文字起こしモデル', '読み上げモデル', '聞き取りの言語']) {
    expect(await screen.findByText(label)).toBeDefined();
  }
  expect(document.body.textContent).not.toMatch(/voice\.settings\./);
  expect(screen.getByRole('radio', { name: /Pleiad Plus/ }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('radio', { name: /OpenRouter/ }).getAttribute('aria-checked')).toBe('false');
  // retired explanations are gone from the page
  expect(screen.queryByText(/製品で決めた動き/)).toBeNull();
  const voice = screen.getByRole('textbox', { name: '声' }) as HTMLInputElement;
  fireEvent.change(voice, { target: { value: 'nova' } });
  fireEvent.blur(voice);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ttsVoice: 'nova' }));
  const language = screen.getByRole('combobox', { name: '聞き取りの言語' });
  fireEvent.change(language, { target: { value: 'en' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ language: 'en' }));
});

test('voice settings show the OpenRouter key row as chosen when the person picked a key', async () => {
  const { source } = voiceSource({ via: 'key', keyRef: 'k1', hasKey: true });
  render(<VoiceSettings source={source} t={translate} />);
  await waitFor(() => expect(screen.getByRole('radio', { name: /OpenRouter/ }).getAttribute('aria-checked')).toBe('true'));
  expect(screen.getByRole('radio', { name: /Pleiad Plus/ }).getAttribute('aria-checked')).toBe('false');
});

test('settings sync lives on its own page: the switch with Plus, a note without it', () => {
  const view = (status: unknown) => {
    const snapshot = { status, sync: { enabled: true, busy: false } };
    return {
      subscribe: () => () => {},
      refresh: async () => {},
      getSnapshot: () => snapshot,
    } as unknown as Parameters<typeof SyncSettings>[0]['source'];
  };
  const withPlus = render(<SyncSettings source={view({ account: { status: 'plus' } })} t={translate} />);
  expect(withPlus.container.querySelector('.mp-note')).toBeNull();
  withPlus.unmount();
  render(<SyncSettings source={view({ account: { status: 'free' } })} t={translate} />);
  expect(screen.getByText('設定の同期は Pleiad Plus にログインすると使えます。')).toBeDefined();
});

test('the distribution channel is a pair of buttons that sends only the channel', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '1.0.0', releases: [] }) })));
  const base = { phase: 'current', enabled: true, version: '1.0.0', channel: 'stable' };
  const update = vi.fn(async (name: string, value?: unknown) => name === 'preferences' ? { ...base, channel: (value as { channel: string }).channel } : base);
  const source = createUpdateSettings({ desktop: { update }, open: vi.fn(), hasUpdate: vi.fn(), lock: vi.fn(), presentNotices: vi.fn(), focusSettings: vi.fn() });
  render(<UpdateSettings source={source} t={translate} />);
  const stable = await screen.findByRole('button', { name: '正式版' });
  expect(stable.getAttribute('aria-pressed')).toBe('true');
  // 配布チャネルは 2 つのボタン。スイッチは試験的な機能（α 版）の 1 つだけ
  expect(screen.queryAllByRole('switch')).toHaveLength(1);
  expect(screen.getByRole('switch', { name: 'α 版を受け取る' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'ベータ' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith('preferences', { channel: 'beta' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'ベータ' }).getAttribute('aria-pressed')).toBe('true'));
  source.dispose();
});

test('input suggestions and history recall default to on and turn off only when set to false', () => {
  expect(inputPrefs(undefined)).toEqual({ historyRecall: true, suggestions: true });
  expect(inputPrefs({})).toEqual({ historyRecall: true, suggestions: true });
  expect(inputPrefs({ composerHistoryRecall: false })).toEqual({ historyRecall: false, suggestions: true });
  expect(inputPrefs({ composerSuggestions: false })).toEqual({ historyRecall: true, suggestions: false });
});

test('the "This PC" section is gone: hosts start at remote and the general page has no bot power switch', async () => {
  const hosts = settingsGroups.find(([id]) => id === 'hosts');
  expect(hosts?.[2].map(([id]) => id)).toEqual(['remote', 'memory']);
  expect(desktopSettingsEntries({}, key => key).some(entry => entry.id === 'general')).toBe(false);
  const snapshot = { resident: { available: true, keepRunning: true, sleep: 'off' }, login: null };
  const source = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    refreshLogin: async () => {},
    platform: 'win32',
    setLogin: vi.fn(async () => ({ supported: true, enabled: false })),
    saveResident: vi.fn(async () => {}),
  } as unknown as Parameters<typeof GeneralSettings>[0]['source'];
  render(<GeneralSettings source={source} t={translate} />);
  expect(screen.getByRole('group', { name: 'スリープ' })).toBeDefined();
  expect(screen.queryByRole('switch', { name: 'bot をオンにする' })).toBeNull();
});
