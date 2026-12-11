// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountMenu } from '../../web/ui/frame/AccountMenu';
import { AccountFace } from '../../web/ui/frame/AccountFace';
import { AvatarControls } from '../../web/ui/frame/AvatarFlow';
import { AvatarError } from '../../web/plus-avatar.mjs';
import type { AvatarActions, FrameState } from '../../web/ui/frame/types';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

const t = (key: string) => key;
const signedIn: FrameState['plus'] = { available: true, connected: true, email: 'test@example.invalid', operator: false };
const withImage: FrameState['plus'] = { ...signedIn, uid: 'u1', avatarVersion: 3, googlePhoto: true };

function actions(overrides: Partial<AvatarActions> = {}): AvatarActions {
  return {
    url: (uid, version) => `/plus-avatar/${uid}?v=${version}`,
    set: vi.fn(async () => {}), google: vi.fn(async () => {}), remove: vi.fn(async () => {}), ...overrides,
  };
}

function renderMenu(plus: FrameState['plus'], avatar?: AvatarActions) {
  return render(<AccountMenu plus={plus} translate={t} onNavigate={vi.fn()} onExternal={vi.fn()} signOut={vi.fn()} avatar={avatar} />);
}

test('the rail badge puts the image over the initial once Plus has one, and the menu gets a change-image row', async () => {
  const avatar = actions();
  renderMenu(withImage, avatar);
  const badge = screen.getByRole('button', { name: 'test' });
  // 1 字はいつも描き、画像はその上（読めるまで見せない）
  expect(badge.querySelector('.side-av')?.textContent).toContain('T');
  const img = badge.querySelector('img.account-face-img')!;
  expect(img.getAttribute('src')).toBe('/plus-avatar/u1?v=3');
  expect(img.hasAttribute('data-pending')).toBe(true);
  fireEvent.click(badge);
  const menu = await screen.findByRole('menu', { name: 'app.frame.account' });
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.frame.avatar.change', 'app.settings', 'settings.plus.signOut']);
});

test('an older Plus (no avatarVersion) or no image actions shows neither the row nor the image', async () => {
  const avatar = actions();
  const old = renderMenu(signedIn, avatar);
  expect(old.container.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'test' }));
  expect(within(await screen.findByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.settings', 'settings.plus.signOut']);
  cleanup();
  renderMenu(withImage, undefined);
  expect(document.querySelector('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'test' }));
  expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'app.frame.avatar.change' })).toBeNull();
});

test('no image yet (version null) keeps the initial and still offers the row', async () => {
  renderMenu({ ...signedIn, uid: 'u1', avatarVersion: null }, actions());
  const badge = screen.getByRole('button', { name: 'test' });
  expect(badge.querySelector('img')).toBeNull();
  fireEvent.click(badge);
  expect(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'app.frame.avatar.change' })).toBeTruthy();
});

test('AccountFace keeps the initial while loading, shows the image once it loads, and goes back to the initial when it fails', () => {
  const { container, rerender } = render(<AccountFace name="花子" src="/a?v=1" className="side-av" />);
  const face = container.querySelector('.account-face')!;
  expect(face.textContent).toBe('花');
  const first = face.querySelector('img')!;
  expect(first.hasAttribute('data-pending')).toBe(true);
  fireEvent.load(first);
  expect(face.querySelector('img')!.hasAttribute('data-pending')).toBe(false);
  // 新しい版: 読めるまで前の画像を出しておく
  rerender(<AccountFace name="花子" src="/a?v=2" className="side-av" />);
  expect([...face.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/a?v=1', '/a?v=2']);
  fireEvent.error(face.querySelectorAll('img')[1]);
  expect(face.querySelector('img')).toBeNull();
  // 読めなかったら 1 字のまま。最初から読めない画像も同じ
  const broken = render(<AccountFace name="Taro" src="/b?v=1" className="side-av" />);
  fireEvent.error(broken.container.querySelector('img')!);
  expect(broken.container.querySelector('img')).toBeNull();
  expect(broken.container.querySelector('.account-face')!.textContent).toBe('T');
});

test('the settings controls offer file, Google photo (only when Plus says there is one) and delete (only when there is an image)', async () => {
  const none = render(<AvatarControls actions={actions()} hasImage={false} googlePhoto={false} name="Taro" src={undefined} t={t} />);
  expect(none.container.querySelector('[data-fk="avatarDelete"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'app.frame.avatar.changeShort' }));
  expect(within(await screen.findByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.frame.avatar.chooseFile']);
  cleanup();
  const avatar = actions();
  render(<AvatarControls actions={avatar} hasImage googlePhoto name="Taro" src="/plus-avatar/u1?v=3" t={t} />);
  fireEvent.click(screen.getByRole('button', { name: 'app.frame.avatar.changeShort' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.frame.avatar.chooseFile', 'app.frame.avatar.useGoogle']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'app.frame.avatar.useGoogle' }));
  await waitFor(() => expect(avatar.google).toHaveBeenCalledTimes(1));
});

function mobileRemote(state: Record<string, unknown>, avatar?: Record<string, unknown>, profile?: Record<string, unknown>) {
  const remote = {
    shell: 'mobile',
    account: {
      state: vi.fn(async () => state), onState: () => () => {}, signIn: vi.fn(), signOut: vi.fn(), openAccount: vi.fn(),
      billingAction: vi.fn(), openBilling: vi.fn(),
      ...(avatar ? { avatar } : {}),
      ...(profile ? { profile } : {}),
    },
  };
  vi.stubGlobal('plyRemote', remote);
  return remote;
}
const mobileIn = { plus: 'on', login: 'in', status: 'plus', uid: 'u1', email: 'test@example.invalid' };

test('inside the phone app the badge and the account sheet show the image read through the shell, with the same change/delete controls', async () => {
  const avatar = {
    image: vi.fn(async (version: number) => ({ src: `data:image/webp;base64,V${version}` })),
    set: vi.fn(), google: vi.fn(), remove: vi.fn(async () => ({ avatarVersion: null })),
  };
  mobileRemote({ ...mobileIn, avatarVersion: 3, googlePhoto: false }, avatar);
  renderMenu({ available: true, connected: false, email: '', operator: false });
  const badge = await screen.findByRole('button', { name: 'test' });
  await waitFor(() => expect(badge.querySelector('img')?.getAttribute('src')).toBe('data:image/webp;base64,V3'));
  expect(avatar.image).toHaveBeenCalledWith(3);
  fireEvent.click(badge);
  const menu = await screen.findByRole('menu');
  expect(within(menu).getByRole('menuitem', { name: 'app.frame.avatar.change' })).toBeTruthy();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'settings.plus.manage' }));
  const dialog = await screen.findByRole('dialog', { name: 'app.frame.account' });
  expect(dialog.querySelector('img')?.getAttribute('src')).toBe('data:image/webp;base64,V3');
  expect(within(dialog).getByRole('button', { name: 'app.frame.avatar.changeShort' })).toBeTruthy();
  fireEvent.click(dialog.querySelector('[data-fk="avatarDelete"]')!);
  const confirm = await screen.findByRole('dialog', { name: 'app.frame.avatar.deleteTitle' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'app.frame.avatar.delete' }));
  await waitFor(() => expect(avatar.remove).toHaveBeenCalledTimes(1));
  // 消したら殻の知らせを待たずに 1 字へ戻す
  await waitFor(() => expect(badge.querySelector('img')).toBeNull());
});

test('inside the phone app an older shell (no avatar bridge) or an older Plus (no avatarVersion) keeps the initial and offers nothing', async () => {
  mobileRemote({ ...mobileIn, avatarVersion: 3 });
  const first = renderMenu({ available: true, connected: false, email: '', operator: false });
  const badge = await screen.findByRole('button', { name: 'test' });
  expect(badge.querySelector('img')).toBeNull();
  fireEvent.click(badge);
  expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'app.frame.avatar.change' })).toBeNull();
  first.unmount();
  cleanup();
  const image = vi.fn(async () => ({ src: 'data:image/webp;base64,V1' }));
  mobileRemote({ ...mobileIn }, { image, set: vi.fn(), google: vi.fn(), remove: vi.fn() });
  renderMenu({ available: true, connected: false, email: '', operator: false });
  fireEvent.click(await screen.findByRole('button', { name: 'test' }));
  expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: 'app.frame.avatar.change' })).toBeNull();
  expect(image).not.toHaveBeenCalled();
});

test('inside the phone app the account sheet offers the same name change as the desktop row, and an empty name goes back to the default', async () => {
  const set = vi.fn(async (name: string | null) => ({ displayName: name ?? 'Hanako Example' }));
  const avatar = { image: vi.fn(async () => ({ src: 'data:image/webp;base64,V1' })), set: vi.fn(), google: vi.fn(), remove: vi.fn() };
  mobileRemote({ ...mobileIn, displayNameEditable: true, avatarVersion: 1 }, avatar, { set });
  renderMenu({ available: true, connected: false, email: '', operator: false });
  fireEvent.click(await screen.findByRole('button', { name: 'test' }));
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'settings.plus.manage' }));
  const sheet = await screen.findByRole('dialog', { name: 'app.frame.account' });
  // 画像の操作と同じ並び（.avatar-controls）の先頭に「名前を変える」
  const controls = sheet.querySelector('.avatar-controls')!;
  expect([...controls.querySelectorAll('button')].map(b => b.getAttribute('data-fk'))[0]).toBe('nameChange');
  const field = () => within(screen.getByRole('dialog', { name: 'app.frame.name.title' })).getByRole('textbox', { name: 'app.frame.name.label' }) as HTMLInputElement;
  fireEvent.click(within(sheet).getByRole('button', { name: 'app.frame.name.change' }));
  let dialog = await screen.findByRole('dialog', { name: 'app.frame.name.title' });
  fireEvent.change(field(), { target: { value: 'a'.repeat(41) } });
  expect((within(dialog).getByRole('button', { name: 'app.frame.name.save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(field(), { target: { value: '  Taro Example ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.name.save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'app.frame.name.title' })).toBeNull());
  expect(set).toHaveBeenLastCalledWith('Taro Example');
  // 殻の知らせを待たずに、返った名前を出す
  await waitFor(() => expect(within(sheet).getByText('Taro Example')).toBeTruthy());
  fireEvent.click(within(sheet).getByRole('button', { name: 'app.frame.name.change' }));
  dialog = await screen.findByRole('dialog', { name: 'app.frame.name.title' });
  expect(field().value).toBe('Taro Example');
  fireEvent.change(field(), { target: { value: '' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.name.save' }));
  await waitFor(() => expect(set).toHaveBeenLastCalledWith(null));
  await waitFor(() => expect(within(sheet).getByText('Hanako Example')).toBeTruthy());
});

test('inside the phone app the name change shows alone without image controls, and not at all for a Plus that cannot change names or an older shell', async () => {
  const set = vi.fn(async () => ({ status: 400 }));
  mobileRemote({ ...mobileIn, displayNameEditable: true }, undefined, { set });
  const first = renderMenu({ available: true, connected: false, email: '', operator: false });
  fireEvent.click(await screen.findByRole('button', { name: 'test' }));
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'settings.plus.manage' }));
  let sheet = await screen.findByRole('dialog', { name: 'app.frame.account' });
  expect(sheet.querySelector('[data-fk="avatarChange"]')).toBeNull();
  fireEvent.click(within(sheet).getByRole('button', { name: 'app.frame.name.change' }));
  const dialog = await screen.findByRole('dialog', { name: 'app.frame.name.title' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'app.frame.name.label' }), { target: { value: 'Taro' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.name.save' }));
  // Plus が断ったら閉じずに理由を出す
  await waitFor(() => expect(within(dialog).getByText('app.frame.name.errors.invalid')).toBeTruthy());
  first.unmount();
  cleanup();
  for (const [state, profile] of [[{ ...mobileIn }, { set }], [{ ...mobileIn, displayNameEditable: true }, undefined]] as const) {
    mobileRemote(state, undefined, profile);
    const view = renderMenu({ available: true, connected: false, email: '', operator: false });
    fireEvent.click(await screen.findByRole('button', { name: 'test' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'settings.plus.manage' }));
    sheet = await screen.findByRole('dialog', { name: 'app.frame.account' });
    expect(within(sheet).queryByRole('button', { name: 'app.frame.name.change' })).toBeNull();
    view.unmount();
    cleanup();
  }
});

test('deleting asks first, shows the before/after, deletes only on confirm, and a failure stays in the dialog with its own message', async () => {
  const remove = vi.fn().mockRejectedValueOnce(new AvatarError('busy')).mockResolvedValue(undefined);
  const avatar = actions({ remove });
  render(<AvatarControls actions={avatar} hasImage googlePhoto={false} name="Taro" src="/plus-avatar/u1?v=3" t={t} />);
  fireEvent.click(document.querySelector('[data-fk="avatarDelete"]')!);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('app.frame.avatar.deleteTitle')).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
  expect(dialog.querySelectorAll('.account-face')).toHaveLength(2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.avatar.delete' }));
  await waitFor(() => expect(within(dialog).getByText('app.frame.avatar.errors.busy')).toBeTruthy());
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.avatar.delete' }));
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
