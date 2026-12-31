// @vitest-environment jsdom
// モバイル版の殻の戻る（plyremote:back）を受けた画面の閉じる順と、常に取り消す約束。
import { afterEach, expect, test, vi } from 'vitest';
import { watchShellBack } from '../../web/client-keyboard.mjs';

let stop: (() => void) | null = null;

afterEach(() => {
  stop?.();
  stop = null;
  document.body.replaceChildren();
});

function start(options: Partial<Parameters<typeof watchShellBack>[0]> = {}) {
  const controls = {
    isPreviewOpen: () => false,
    isSettingsOpen: () => false,
    isDrawerOpen: () => false,
    closeDrawer: vi.fn(),
    goBack: vi.fn(() => false),
    ...options,
  };
  stop = watchShellBack(controls);
  return controls;
}

function backEvent() {
  const event = new Event('plyremote:back', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

test('a back event is cancelled even when nothing is open and the place cannot go back', () => {
  const controls = start();
  const event = backEvent();
  expect(event.defaultPrevented).toBe(true);
  expect(controls.goBack).toHaveBeenCalledOnce();
  expect(controls.closeDrawer).not.toHaveBeenCalled();
});

test('a dialog closes before the other surfaces and the event is still cancelled', () => {
  const controls = start();
  const dialog = document.createElement('dialog');
  dialog.open = true;
  const requestClose = vi.fn();
  Object.defineProperty(dialog, 'requestClose', { value: requestClose });
  document.body.append(dialog);
  const event = backEvent();
  expect(event.defaultPrevented).toBe(true);
  expect(requestClose).toHaveBeenCalledOnce();
  expect(controls.goBack).not.toHaveBeenCalled();
});

test('the drawer closes before going back and the event is cancelled', () => {
  const controls = start({ isDrawerOpen: () => true });
  const event = backEvent();
  expect(event.defaultPrevented).toBe(true);
  expect(controls.closeDrawer).toHaveBeenCalledOnce();
  expect(controls.goBack).not.toHaveBeenCalled();
});

test('a menu on top of a dialog closes first, and the dialog on the next back', () => {
  start();
  const dialog = document.createElement('dialog');
  dialog.open = true;
  const requestClose = vi.fn();
  Object.defineProperty(dialog, 'requestClose', { value: requestClose });
  const pop = document.createElement('div');
  pop.className = 'pop menu';
  pop.addEventListener('keydown', event => { if (event.key === 'Escape') pop.remove(); });
  dialog.append(pop);
  document.body.append(dialog);
  expect(backEvent().defaultPrevented).toBe(true);
  expect(pop.isConnected).toBe(false);
  expect(requestClose).not.toHaveBeenCalled();
  backEvent();
  expect(requestClose).toHaveBeenCalledOnce();
});
