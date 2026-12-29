// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LOCAL_STT_2B, LOCAL_STT_NANO, normalizeVoiceSettings, QWEN_VOICES } from '../../core/voice/settings.mjs';
import { VoiceSettings } from '../../web/ui/frame/settings/VoiceSettings';
import { UpdateSettings } from '../../web/ui/frame/settings/UpdateSettings';
import { createUpdateSettings } from '../../web/ui/data/update-settings.mjs';
import { inputPrefs } from '../../web/composer/input-prefs.mjs';
import { GeneralSettings } from '../../web/ui/frame/settings/GeneralSettings';
import { MemorySettings } from '../../web/ui/frame/settings/MemorySettings';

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
  const language = await screen.findByRole('combobox', { name: '言語' });
  expect(screen.queryByRole('combobox', { name: '読み上げの品質' })).toBeNull();
  const voice = screen.getByRole('combobox', { name: '声' });
  const license = screen.getByRole('link', { name: '利用制限（Attachment A）' });
  expect(license.getAttribute('href')).toContain('/LICENSE#');
  expect(screen.getByRole('switch', { name: '通話の記録を残す' })).toBeDefined();
  expect(document.body.textContent).not.toMatch(/voice\.settings\./);
  expect(screen.queryByText(/製品で決めた動き/)).toBeNull();
  fireEvent.change(voice, { target: { value: 'F1' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ttsVoice: 'F1' }));
  fireEvent.change(language, { target: { value: 'en' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ language: 'en' }));
});

test('shows both downloads before selecting high quality playback', async () => {
  const read = async () => ({ settings: normalizeVoiceSettings({}), tts: {
    supported: true, phase: 'idle', preparing: false, downloadBytes: 2300000000, fallbackBytes: 120500000,
  } });
  render(<VoiceSettings source={{ keys, unavailable: undefined, read, save: vi.fn(), onChange: () => () => {} }} t={translate} />);
  expect(await screen.findByRole('option', { name: '高い（初回 約 2.3 GB）' })).toBeDefined();
  expect(screen.getByText(/代読用.*121 MB/)).toBeDefined();
});

test('voice settings offer the cloud call voices and save them apart from the PC voice', async () => {
  const save = vi.fn(async () => ({}));
  const read = async () => ({ settings: normalizeVoiceSettings({ cloudVoice: 'sohee', ttsVoice: 'F2' }),
    tts: { supported: false, phase: 'idle', preparing: false, cloud: true } });
  render(<VoiceSettings source={{ keys, unavailable: undefined, read, save, onChange: () => () => {} }} t={translate} />);
  const voice = await screen.findByRole('combobox', { name: '声' }) as HTMLSelectElement;
  expect(voice.value).toBe('sohee');
  expect([...voice.options].map(option => option.value)).toEqual([...QWEN_VOICES]);
  fireEvent.change(voice, { target: { value: 'aiden' } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ cloudVoice: 'aiden' }));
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
  const engine = screen.getByRole('combobox', { name: '読み上げの品質' });
  fireEvent.change(engine, { target: { value: 'supertone/supertonic-3' } });
  expect(save).toHaveBeenCalledWith({ ttsModel: 'supertone/supertonic-3' });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.queryByRole('combobox', { name: '読み上げの品質' })).toBeNull();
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
  expect(screen.getByRole('combobox', { name: '読み上げの品質' })).toBeDefined();
  expect(screen.getByRole('option', { name: 'ono_anna' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Apache License 2.0' })).toBeDefined();
  const retry = await screen.findByRole('button', { name: translate('pending.retry') }, { timeout: 3000 });
  expect(read).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ttsModel }));
});

test('voice settings show the speech recognition model row only when a GPU can run it or it is selected', async () => {
  const nano = LOCAL_STT_NANO;
  const high = LOCAL_STT_2B;
  const save = vi.fn(async () => ({}));
  const view = (status: Record<string, unknown>) => render(<VoiceSettings
    source={{ keys, unavailable: undefined, read: async () => status, save, onChange: () => () => {} }} t={translate} />);
  // GPU が無く既定のまま: 行は出さない
  const hidden = view({ settings: normalizeVoiceSettings({}), stt: { supported: false, phase: 'idle', preparing: false, downloadBytes: 0 } });
  await screen.findByRole('combobox', { name: '言語' });
  expect(screen.queryByRole('combobox', { name: '聞き取りの精度' })).toBeNull();
  hidden.unmount();
  // GPU が無く標準を選んだ: 行は出さない
  const hiddenStandard = view({ settings: normalizeVoiceSettings({ sttModel: nano }), stt: { supported: false, phase: 'idle', preparing: false, downloadBytes: 0 } });
  await screen.findByRole('combobox', { name: '言語' });
  expect(screen.queryByRole('combobox', { name: '聞き取りの精度' })).toBeNull();
  hiddenStandard.unmount();
  // GPU あり・既定: 高精度が選ばれていて、標準と 2B（初回の大きさ付き）から選べる。標準を選ぶと保存する
  view({ settings: normalizeVoiceSettings({}), stt: { supported: true, phase: 'idle', preparing: false, downloadBytes: 1_223_161_888 } });
  const model = await screen.findByRole('combobox', { name: '聞き取りの精度' }) as HTMLSelectElement;
  expect(model.value).toBe(high);
  expect(screen.getByRole('option', { name: '標準' })).toBeDefined();
  expect(screen.getByRole('option', { name: '高い（初回 約 1.2 GB）' })).toBeDefined();
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(model, { target: { value: nano } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ sttModel: nano }));
  expect(document.body.textContent).not.toMatch(/voice\.settings\./);
  cleanup();
  // 標準を選んだまま: 標準が選ばれていて、高精度へ切り替えられる
  save.mockClear();
  view({ settings: normalizeVoiceSettings({ sttModel: nano }), stt: { supported: true, phase: 'idle', preparing: false, downloadBytes: 0 } });
  const standard = await screen.findByRole('combobox', { name: '聞き取りの精度' }) as HTMLSelectElement;
  expect(standard.value).toBe(nano);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(standard, { target: { value: high } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ sttModel: high }));
  cleanup();
  // 2B を選んだまま GPU が使えなくなった: 行を残し、理由と標準で聞き取ることを知らせ、標準へ戻せる
  save.mockClear();
  view({ settings: normalizeVoiceSettings({ sttModel: high }), stt: { supported: false, phase: 'idle', preparing: false, downloadBytes: 0 } });
  expect((await screen.findByRole('alert')).textContent).toContain('対応する GPU が見つかりません');
  expect(screen.getByRole('alert').textContent).toContain('「標準」で聞き取ります');
  fireEvent.change(screen.getByRole('combobox', { name: '聞き取りの精度' }), { target: { value: nano } });
  await waitFor(() => expect(save).toHaveBeenCalledWith({ sttModel: nano }));
});

test('voice settings poll the speech recognition model while it downloads and retry only on request', async () => {
  const sttModel = LOCAL_STT_2B;
  const save = vi.fn(async () => ({}));
  const read = vi.fn(async () => ({
    settings: normalizeVoiceSettings({}),
    stt: { supported: true, phase: 'failed', reason: 'download', preparing: false, downloadBytes: 1_223_161_888 },
  }));
  read.mockResolvedValueOnce({ settings: normalizeVoiceSettings({}),
    stt: { supported: true, phase: 'downloading', preparing: true, percent: 42, downloadBytes: 1_223_161_888 } });
  render(<VoiceSettings source={{ keys, unavailable: undefined, read, save, onChange: () => () => {} }} t={translate} />);
  const progress = await screen.findByText(/取り込み中 42%/);
  expect(progress.textContent).toContain('「標準」で聞き取ります');
  const retry = await screen.findByRole('button', { name: translate('pending.retry') }, { timeout: 3000 });
  expect(read).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ sttModel }));
});

test('the three distribution buttons send only the channel', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ version: '1.0.0', releases: [] }) })));
  const base = { phase: 'current', enabled: true, version: '1.0.0', channel: 'stable' };
  const update = vi.fn(async (name: string, value?: unknown) => name === 'preferences' ? { ...base, channel: (value as { channel: string }).channel } : base);
  const source = createUpdateSettings({ desktop: { update }, open: vi.fn(), hasUpdate: vi.fn(), lock: vi.fn(), presentNotices: vi.fn(), focusSettings: vi.fn(), rowsPrivacy: { openLink: vi.fn(), shown: vi.fn() } });
  render(<UpdateSettings source={source} t={translate} />);
  const stable = await screen.findByRole('button', { name: '正式版' });
  expect(stable.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryAllByRole('switch')).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'アルファ' }).getAttribute('aria-pressed')).toBe('false');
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

test('the sleep choice and the bot power switch are rows of the same section', async () => {
  let snapshot: Record<string, unknown> = { resident: { available: true, keepRunning: true, sleep: 'off' }, login: null, botEnabled: true };
  const source = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    refreshLogin: async () => {},
    refreshBot: async () => {},
    platform: 'win32',
    setLogin: vi.fn(async () => ({ supported: true, enabled: false })),
    saveResident: vi.fn(async () => {}),
  } as unknown as Parameters<typeof GeneralSettings>[0]['source'];
  const page = () => <GeneralSettings source={source} t={translate}><MemorySettings source={{ power: source }} t={translate} /></GeneralSettings>;
  render(page());
  const section = () => screen.getByRole('heading', { name: 'この PC' }).closest('section')!;
  expect([...section().querySelectorAll('.setting-row')].map(row => row.getAttribute('data-setting-label'))).toEqual(['作業中はスリープしない', 'bot を使う']);
  fireEvent.click(screen.getByRole('switch', { name: '作業中はスリープしない' }));
  await waitFor(() => expect(source.saveResident).toHaveBeenCalledWith({ sleep: 'working' }));
  // 常駐できない画面（ブラウザー版）でも、bot の行は見出しの付いた節に残る
  cleanup();
  snapshot = { resident: null, login: null, botEnabled: true };
  render(page());
  expect([...section().querySelectorAll('.setting-row')].map(row => row.getAttribute('data-setting-label'))).toEqual(['bot を使う']);
});
