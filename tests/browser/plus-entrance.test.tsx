// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import ja from '../../web/locales/ja/ui.json';
import { mountPlusEntrance, PlusEntrance, type EntranceScreen } from '../../web/ui/frame/PlusEntrance';

afterEach(() => { cleanup(); document.body.replaceChildren(); document.documentElement.className = ''; });

// 実際の日本語の文言で確かめる（旧画面と同じ文言: services/api/web/shell/app.mjs）
const translate = (key: string) => key.split('.').reduce<any>((value, part) => value?.[part], ja) ?? key;

test('each entrance kind shows the old screen wording; the login button and the back link appear only where they apply', () => {
  const login = async () => {};
  const messages: [EntranceScreen, string, { button: boolean; back: boolean }][] = [
    [{ kind: 'loading' }, '', { button: false, back: false }],
    [{ kind: 'login', login }, 'Pleiad Plus にログイン', { button: true, back: false }],
    [{ kind: 'expired', login }, 'セッションの期限が切れました。もう一度ログインしてください。', { button: true, back: false }],
    [{ kind: 'join', login }, '組織のシングルサインオンでログイン', { button: true, back: false }],
    [{ kind: 'inviteOnly' }, 'Pleiad Plus に申し込むと、ブラウザー版を使えます。', { button: false, back: false }],
    [{ kind: 'seatLimit', login }, '組織の席が埋まっています。組織の管理者に連絡してください。', { button: true, back: false }],
    [{ kind: 'failed', login }, 'ログインを完了できませんでした。もう一度お試しください。', { button: true, back: false }],
    [{ kind: 'mismatch', login, back: true }, 'デスクトップで使っているアカウントでログインしてください。', { button: true, back: true }],
    [{ kind: 'sso', login, back: true }, '組織の認証でログインしてください。', { button: true, back: true }],
    [{ kind: 'denied', login, back: true }, 'この設定を開けません。アカウントとワークスペースの権限を確認してください。', { button: true, back: true }],
  ];
  for (const [entrance, message, shown] of messages) {
    const view = render(<PlusEntrance screen={entrance} translate={translate} />);
    expect(screen.getByRole('heading').textContent).toBe('Pleiad');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(message);
    if (entrance.kind === 'loading') expect(status.getAttribute('aria-label')).toBe('読み込み中…');
    expect(Boolean(screen.queryByRole('button'))).toBe(shown.button);
    expect(Boolean(screen.queryByRole('link'))).toBe(shown.back);
    if (shown.back) expect(screen.getByRole('link').getAttribute('href')).toBe('/');
    view.unmount();
  }
});

test('expired contracts offer resumption and logout, while first-time visitors can subscribe', () => {
  for (const kind of ['ended', 'inviteOnly'] as const) {
    const logout = vi.fn(async () => {});
    const view = render(<PlusEntrance screen={{ kind, plans: '/billing/plans', logout }} translate={translate} />);
    expect(screen.getAllByRole('button').map(button => button.textContent))
      .toEqual([kind === 'ended' ? ja.plusEntrance.resume : ja.plusEntrance.subscribe, ja.plusEntrance.logout]);
    fireEvent.click(screen.getByRole('button', { name: ja.plusEntrance.logout }));
    expect(logout).toHaveBeenCalledOnce();
    view.unmount();
  }
});

test('the login button is disabled while starting, and a failed start shows the old failure message and gives the button back', async () => {
  let reject: (error: Error) => void = () => {};
  const login = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  render(<PlusEntrance screen={{ kind: 'login', login }} translate={translate} />);
  const button = screen.getByRole('button') as HTMLButtonElement;
  fireEvent.click(button);
  expect(login).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(button.disabled).toBe(true));
  await act(async () => reject(new Error('could not start')));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('ログインを開始できませんでした。'));
  expect(button.disabled).toBe(false);
});

test('a workspace missing from the account shows its message and one button that reopens without ?workspace=, and no login button', () => {
  const open = vi.fn();
  render(<PlusEntrance screen={{ kind: 'workspaceMissing', open }} translate={translate} />);
  expect(screen.getByRole('status').textContent).toBe('このワークスペースに入っていません');
  expect(document.body.textContent).toContain('開くには、ワークスペースの管理者に招待を頼んでください。');
  expect(screen.queryByRole('button', { name: ja.plusEntrance.loginButton })).toBeNull();
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['自分のワークスペースを開く']);
  fireEvent.click(screen.getByRole('button'));
  expect(open).toHaveBeenCalledOnce();
});

test('mountPlusEntrance overlays the body, hides the rest while open, and a new screen replaces the old one', () => {
  const show = mountPlusEntrance({ translate, createRoot });
  const host = document.body.querySelector('.plus-entrance') as HTMLElement;
  expect(host.hidden).toBe(true);
  show({ kind: 'loading' });
  expect(host.hidden).toBe(false);
  expect(document.documentElement.classList.contains('plus-entrance-open')).toBe(true);
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('読み込み中…');
  show({ kind: 'inviteOnly' });
  expect(host.textContent).toContain('Pleiad Plus に申し込むと、ブラウザー版を使えます。');
  expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBeNull();
  show(null);
  expect(host.hidden).toBe(true);
  expect(document.documentElement.classList.contains('plus-entrance-open')).toBe(false);
});
