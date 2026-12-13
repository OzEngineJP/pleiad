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

const keys = {
  listKeys: async () => ({ keys: [] }), onChange: () => () => {},
  choose: vi.fn(), register: vi.fn(), openKeys: vi.fn(), loginPlus: vi.fn(),
};

test('voice settings name every field in words and link to the model license', async () => {
  const save = vi.fn(async () => ({}));
  const source = {
    keys, unavailable: undefined,
    read: async () => ({ settings: normalizeVoiceSettings({}) }),
    save,
    onChange: () => () => {},
  };
  render(<VoiceSettings source={source} t={translate} />);
  const language = await screen.findByRole('combobox', { name: '聞き取りと読み上げの言語' });
  expect(screen.queryByRole('combobox', { name: '読み上げ' })).toBeNull();
  const voice = screen.getByRole('combobox', { name: '声' });
  const license = screen.getByRole('link', { name: '利用制限（Attachment A）' });
  expect(license.getAttribute('href')).toContain('/LICENSE#');
  expect(screen.getByRole('switch', { name: '終わった通話をページに残す' })).toBeDefined();
  expect(document.body.textContent).not.toMatch(/voice\.settings\./);
  expect(screen.queryByText(/製品で決めた動き/)).toBeNull();
  fireEvent.change(voice, { target: { value: 'F1' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ttsVoice: 'F1' }));
  fireEvent.change(language, { target: { value: 'en' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ language: 'en' }));
});

test('voice settings allow switching back to Supertonic when the GPU becomes unavailable', async () => {
  let settings = normalizeVoiceSettings({ ttsModel: 'local/qwen3-tts-1.7b-q8_0' });
  const save = vi.fn(async (patch: unknown) => {
    settings = normalizeVoiceSettings(patch);
    return {};
  });
  const read = async () => ({ settings, tts: { supported: false, phase: 'idle', preparing: false } });
  render(<VoiceSettings source={{ keys, unavailable: undefined, read, save, onChange: () => () => {} }} t={translate} />);
  expect((await screen.findByRole('alert')).textContent).toContain('対応する GPU が見つかりません');
  const engine = screen.getByRole('combobox', { name: '読み上げ' });
  fireEvent.change(engine, { target: { value: 'supertone/supertonic-3' } });
  expect(save).toHaveBeenCalledWith({ ttsModel: 'supertone/supertonic-3' });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.queryByRole('combobox', { name: '読み上げ' })).toBeNull();
});

test('voice settings poll during preparation and retry only on request', async () => {
  const ttsModel = 'local/qwen3-tts-1.7b-q8_0';
  const save = vi.fn(async () => ({}));
  const read = vi.fn(async () => ({
    settings: normalizeVoiceSettings({ ttsModel }),
    tts: { supported: true, phase: 'failed', reason: 'download', preparing: false, percent: 0 },
  }));
  read.mockResolvedValueOnce({ settings: normalizeVoiceSettings({ ttsModel }),
    tts: { supported: true, phase: 'downloading', reason: '', preparing: true, percent: 42 } });
  render(<VoiceSettings source={{ keys, unavailable: undefined, read, save, onChange: () => () => {} }} t={translate} />);
  expect(await screen.findByText(/取り込み中 42%/)).toBeDefined();
  expect(screen.getByRole('combobox', { name: '読み上げ' })).toBeDefined();
  expect(screen.getByRole('option', { name: 'ono_anna' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Apache License 2.0' })).toBeDefined();
  const retry = await screen.findByRole('button', { name: translate('pending.retry') }, { timeout: 3000 });
  expect(read).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ttsModel }));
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
