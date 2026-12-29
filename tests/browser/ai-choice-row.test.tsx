// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AiChoiceRow, type AiChoiceRowProps } from '../../web/ui/patterns/AiChoiceRow';

vi.mock('../../web/i18n.mjs', () => ({
  lang: 'ja',
  fmt: { dateTime: () => '10/7' },
  t: (key: string, args?: Record<string, unknown>) => args ? `${key}(${Object.values(args).join(',')})` : key,
}));

const KEY = { id: 'k1', label: '仕事用', provider: 'openrouter', lastCheck: { ok: true, at: '2026-10-07T00:00:00Z' } };
const FAILED = { id: 'k2', label: '古いキー', provider: 'openrouter', lastCheck: { ok: false, at: '2026-10-07T00:00:00Z', code: 'invalid' } };
const PLUS = { available: true, state: 'on', signedIn: true, status: 'plus', email: 'user@example.com', profileUrl: 'https://account.example.com' };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(props: Partial<AiChoiceRowProps> = {}) {
  const handlers = { onChoose: vi.fn(async () => {}), onRegister: vi.fn(async () => true), onLogin: vi.fn(), openKeys: vi.fn() };
  const all = { item: 'voice', label: '使う AI', what: '依頼文', value: null, keys: [KEY], ...handlers, ...props } as AiChoiceRowProps;
  const view = render(<AiChoiceRow {...all} />);
  return { ...handlers, view, rerender: (next: Partial<AiChoiceRowProps>) => view.rerender(<AiChoiceRow {...all} {...next} />) };
}
const button = () => screen.getByRole('button', { name: /^使う AI:/ });
const open = () => { fireEvent.click(button()); return screen.getByRole('menu', { name: '使う AI' }); };
const names = () => [...open().querySelectorAll('.lbl')].map(node => node.textContent);
const line = () => document.querySelector('.setting-row-desc')!;

test('one menu holds Plus, the registered keys and registration; "don\'t use" appears only where it is allowed', () => {
  const { rerender } = mount({ plus: PLUS });
  expect(names()).toEqual(['Pleiad Plus', '仕事用', 'apiKeys.choice.register']);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  rerender({ plus: PLUS, none: { note: '待ちます' } });
  expect(names()).toEqual(['Pleiad Plus', '仕事用', 'apiKeys.select.none', 'apiKeys.choice.register']);
});

test('what is sent and where stays on screen for each choice', () => {
  const { rerender } = mount({ plus: PLUS });
  expect(line().textContent).toBe('apiKeys.choice.sentAfter(依頼文,OpenRouter)');
  rerender({ plus: PLUS, value: 'plus' });
  expect(line().textContent).toBe('apiKeys.choice.sentPlus(依頼文,OpenRouter)');
  rerender({ plus: PLUS, value: 'k1' });
  expect(line().textContent).toBe('apiKeys.choice.sent(依頼文,OpenRouter) · apiKeys.choice.manage');
  expect(line().classList.contains('setting-row-strong')).toBe(false);
});

test('a chosen Plus that this Pleiad does not offer counts as nothing chosen, and never says it is sent', () => {
  const { rerender } = mount({ plus: { ...PLUS, state: 'off' }, value: 'plus' });
  expect(button().textContent).toBe('apiKeys.choice.unset');
  expect(line().textContent).toBe('apiKeys.choice.sentAfter(依頼文,OpenRouter)');
  expect(names()).toEqual(['仕事用', 'apiKeys.choice.register']);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  rerender({ plus: { available: false }, value: 'plus', keys: null });
  expect(button().textContent).toBe('apiKeys.choice.unset');
  // まだ状態が届いていない間は、選んだものの名前のまま
  rerender({ plus: null, value: 'plus' });
  expect(button().textContent).toBe('Pleiad Plus');
});

test('choosing a key saves it once and keeps focus on the button', async () => {
  const { onChoose } = mount({ plus: PLUS, value: 'plus' });
  open();
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: /仕事用/ })); });
  expect(onChoose.mock.calls).toEqual([['k1']]);
  expect(document.activeElement).toBe(button());
  open();
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: /Pleiad Plus/ })); });
  expect(onChoose).toHaveBeenCalledTimes(1);
});

test('a second choice is ignored while the first one is being saved', async () => {
  let finish!: () => void;
  const onChoose = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  mount({ keys: [KEY, FAILED], onChoose });
  open();
  fireEvent.click(screen.getByRole('menuitemradio', { name: /仕事用/ }));
  expect(button().getAttribute('aria-busy')).toBe('true');
  fireEvent.click(button());
  expect(screen.queryByRole('menu')).toBeNull();
  await act(async () => finish());
  expect(button().getAttribute('aria-busy')).toBeNull();
  expect(onChoose).toHaveBeenCalledTimes(1);
});

test('registration: the field takes focus, a failure keeps the form, success closes it and returns focus', async () => {
  const onRegister = vi.fn(async (key: string) => key === 'sk-or-good');
  mount({ onRegister, storage: { encrypted: false } });
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'apiKeys.choice.register' }));
  const field = () => screen.queryByLabelText('使う AI', { selector: 'input' }) as HTMLInputElement;
  expect(document.activeElement).toBe(field());
  expect(field().type).toBe('password');
  expect(document.querySelector('.ak-warn')?.textContent).toContain('apiKeys.notEncrypted');
  fireEvent.change(field(), { target: { value: 'sk-or-bad' } });
  await act(async () => { fireEvent.submit(field().closest('form')!); });
  expect(field().value).toBe('');
  fireEvent.change(field(), { target: { value: 'sk-or-good' } });
  await act(async () => { fireEvent.submit(field().closest('form')!); });
  expect(onRegister.mock.calls).toEqual([['sk-or-bad'], ['sk-or-good']]);
  expect(field()).toBeNull();
  expect(document.activeElement).toBe(button());
});

test('registration: Escape closes the form without registering, and choosing Plus closes it too', async () => {
  const { onRegister, onChoose } = mount({ plus: PLUS });
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'apiKeys.choice.register' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.querySelector('form')).toBeNull();
  expect(document.activeElement).toBe(button());
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'apiKeys.choice.register' }));
  open();
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: /Pleiad Plus/ })); });
  expect(document.querySelector('form')).toBeNull();
  expect(onChoose.mock.calls).toEqual([['plus']]);
  expect(onRegister).not.toHaveBeenCalled();
});

test('Plus: an account that is not read yet never says "not using"; unread, unused, limited and maintenance each say why', () => {
  const { rerender } = mount({ value: 'plus', plus: { ...PLUS, status: null, reachable: true } });
  expect(line().textContent).toBe('');
  rerender({ value: 'plus', plus: { ...PLUS, status: null, reachable: false } });
  expect(line().textContent).toContain('settings.plus.loadFailed');
  rerender({ value: 'plus', plus: { ...PLUS, status: 'free' } });
  expect(line().textContent).toContain('apiKeys.delegation.plusNotUsing');
  rerender({ value: 'plus', plus: { ...PLUS, limitReached: true, resetAt: '2026-11-01T00:00:00Z' }, whenUnusable: '待ちます' });
  expect(line().textContent).toMatch(/apiKeys\.delegation\.plusLimit\(11月1日\) · 待ちます · settings\.plus\.manage/);
  expect(line().classList.contains('setting-row-strong')).toBe(true);
  expect(screen.getByRole('alert')).toBeTruthy();
  rerender({ value: 'plus', plus: { ...PLUS, state: 'maintenance' } });
  expect(line().textContent).toContain('settings.plus.maintenance');
});

test('Plus: signing in starts from the menu, and from the line when Plus is already chosen', () => {
  const signedOut = { ...PLUS, signedIn: false, status: null };
  const { onLogin, rerender } = mount({ plus: signedOut });
  expect(names()).toEqual(['apiKeys.choice.signIn', '仕事用', 'apiKeys.choice.register']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'apiKeys.choice.signIn' }));
  expect(onLogin).toHaveBeenCalledTimes(1);
  rerender({ plus: signedOut, value: 'plus' });
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.signIn' }));
  expect(onLogin).toHaveBeenCalledTimes(2);
  // Plus を使わない起動（PLEIAD_PLUS=0）では行ごと出さない
  rerender({ plus: { ...signedOut, state: 'off' } });
  expect(names()).toEqual(['仕事用', 'apiKeys.choice.register']);
});

test('a key whose check failed says so on the line, next to the way to manage it', () => {
  const { openKeys } = mount({ keys: [KEY, FAILED], value: 'k2' });
  expect(line().textContent).toContain('apiKeys.status.failed');
  fireEvent.click(screen.getByRole('button', { name: 'apiKeys.choice.manage' }));
  expect(openKeys).toHaveBeenCalledOnce();
});

test('while the old keys are waiting to move, keys cannot be chosen or registered and the key in use is still shown', () => {
  mount({ deferred: { inUse: true }, plus: PLUS });
  expect(button().textContent).toBe('OpenRouter');
  expect(line().textContent).toBe('apiKeys.deferredInUse');
  expect(names()).toEqual(['Pleiad Plus', 'OpenRouter']);
  expect((screen.getByRole('menuitemradio', { name: /OpenRouter/ }) as HTMLButtonElement).disabled).toBe(true);
});

test('the button waits until something can be chosen', async () => {
  const { rerender } = mount({ keys: null });
  expect((button() as HTMLButtonElement).disabled).toBe(true);
  rerender({ keys: [] });
  await waitFor(() => expect((button() as HTMLButtonElement).disabled).toBe(false));
});
