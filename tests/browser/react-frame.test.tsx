// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets, type FrameSectionProps } from '../../web/ui/frame/AppFrame';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function renderFrame(changes: Partial<AppFrameProps> = {}) {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const props: AppFrameProps = {
    outlets, route: { area: 'chats', path: [] }, areas: [], settings: [],
    plus: { available: true, connected: false, email: '', operator: false }, pagesReady: true, listOpen: true, narrow: true,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(), ...changes,
  };
  const view = render(<AppFrame {...props} />);
  return { props, update: (state: Partial<AppFrameProps>) => view.rerender(<AppFrame {...props} {...state} />) };
}

const signedIn = { available: true, connected: true, email: 'test@example.invalid', operator: false };

test('the rail shows Pages only while signed in to Pleiad Plus', () => {
  const { update } = renderFrame();
  const names = () => within(screen.getByRole('tablist')).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  expect(names()).toEqual(['chats', 'channels', 'settings', 'account']);
  update({ plus: signedIn });
  expect(names()).toEqual(['chats', 'channels', 'pages', 'settings', 'account']);
  update({ plus: { ...signedIn, connected: false, email: '' } });
  expect(names()).toEqual(['chats', 'channels', 'settings', 'account']);
});

test('the rail keeps Pages out, even signed in, until this screen can reach the Plus pages', () => {
  const { update } = renderFrame({ pagesReady: false });
  const names = () => within(screen.getByRole('tablist')).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  update({ plus: signedIn });
  expect(names()).toEqual(['chats', 'channels', 'settings', 'account']);
  update({ plus: signedIn, pagesReady: true });
  expect(names()).toEqual(['chats', 'channels', 'pages', 'settings', 'account']);
});

test('the rail uses one Tab stop and arrows move focus before activation', () => {
  const { props } = renderFrame({ plus: signedIn });
  const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
  expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  fireEvent.keyDown(tabs[0], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  expect(props.onNavigate).not.toHaveBeenCalled();
  fireEvent.click(tabs[1]);
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'channels', path: [] });
});

test('the registered list and body share the route and the list can close the narrow drawer', () => {
  const { props } = renderFrame({
    route: { area: 'pages', path: ['first'] },
    areas: [{ id: 'pages', label: 'Pages', icon: null,
      List: ({ navigate, closeList }: FrameSectionProps) => <button onClick={() => { navigate(['second']); closeList(); }}>Open second</button>,
      Body: ({ path }: FrameSectionProps) => <p>{path[0]}</p>,
    }],
  });
  expect(screen.getByRole('tabpanel').textContent).toContain('first');
  fireEvent.click(screen.getByRole('button', { name: 'Open second' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'pages', path: ['second'] });
  expect(props.onListChange).toHaveBeenCalledWith(false);
});

test('organization and billing depend on Plus and billing uses the shared external link handler', () => {
  const { props, update } = renderFrame({ route: { area: 'account', path: ['billing'] } });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  expect(within(menu).queryByRole('button', { name: 'app.frame.billing' })).toBeNull();
  expect(within(menu).queryByRole('button', { name: 'app.frame.organization' })).toBeNull();
  update({ plus: { available: true, connected: true, email: 'test@example.invalid', operator: false } });
  expect(within(menu).getByRole('button', { name: 'app.frame.organization' })).toBeDefined();
  expect(within(menu).queryByRole('button', { name: 'app.frame.operator' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'app.frame.openBilling' }));
  expect(props.onExternal).toHaveBeenCalledWith('https://app.pleiad.dev/settings/billing');
});

test('existing settings keep their controller state when the frame changes', () => {
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['setup'] } });
  const settings = props.outlets.settingsBody.querySelector('#setupPanel')!;
  const auth = settings.querySelector('#authSec')!;
  auth.textContent = 'Connection status from the settings controller';
  update({ listOpen: false, route: { area: 'settings', path: ['appearance'] } });
  expect(props.outlets.settingsBody.querySelector('#setupPanel')).toBe(settings);
  expect(auth.textContent).toBe('Connection status from the settings controller');
});
