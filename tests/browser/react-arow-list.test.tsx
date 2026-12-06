// @vitest-environment jsdom
// エージェントの行（web/ui/agents/ArowList.tsx）の試験。初回の案内・「使えるエージェントがありません」・送れなかった行が使う同じ部品。
// 旧 web/agent-row.mjs（DOM を組み立てる版）の動きを、移し先で同じ期待に固定する:
//   行の印（data-row・data-sig）・段の文言と操作・SDK の道（取得中・失敗・規約）・SDK だけの行・選べる行（radiogroup の矢印・Space/Enter）・段が変わった行だけ flash
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ArowList } from '../../web/ui/agents/ArowList';
import { createRowKit } from '../../web/agent-row-core.mjs';

// jsdom では辞書（web/locales）を読めないので、鍵をそのまま並べる
vi.mock('../../web/i18n.mjs', () => ({
  t: (key: string, values: Record<string, string> = {}) => Object.keys(values).length ? `${key} ${JSON.stringify(values)}` : key,
  fmt: { number: (n: number) => String(n) },
}));

type Loose = Record<string, any>;
const claude = { id: 'claude', label: 'Claude Code', description: 'Claude の説明', capabilities: {}, installUrl: 'https://example.com/claude', installCommand: 'npm i -g claude' };
const codex = { id: 'codex', label: 'Codex', description: 'Codex の説明', capabilities: {} };
const base = { supported: true, installed: true, loggedIn: true };
const sdkReady = { ready: true, version: '0.3.288' };

function kitOf(auth: Record<string, Loose>, over: Loose = {}) {
  const calls: string[] = [];
  const kit = createRowKit({
    getAuth: (id: string) => auth[id], getEndpoints: () => null, isRemote: () => Boolean(over.remote), termsUrl: 'https://example.com/terms',
    actions: { login: (a: Loose) => calls.push(`login:${a.id}`), sdk: (a: Loose) => calls.push(`sdk:${a.id}`), check: (a: Loose) => calls.push(`check:${a.id}`) },
    onChange() {},
  });
  return { kit, calls };
}
const row = (id: string) => document.querySelector(`[data-row="${id}"]`) as HTMLElement;

afterEach(() => cleanup());

test('a row carries its agent id and signature, and shows the body state with its operation', () => {
  const { kit, calls } = kitOf({ claude: { ...base, loggedIn: false }, codex: { ...base } });
  render(<ArowList agents={[claude, codex]} kit={kit} desc />);
  expect(row('claude').dataset.sig).toBe('nologin/');
  expect(row('claude').textContent).toContain('Claude Code');
  expect(row('claude').textContent).toContain('settings.agents.loggedOut');
  expect(row('claude').textContent).toContain('Claude の説明');
  expect(row('codex').dataset.sig).toBe('ok/');
  expect(row('codex').textContent).toContain('settings.agents.stateOn');
  const op = row('claude').querySelector('.ar2-a button') as HTMLElement;
  expect(op).toBeTruthy();
  fireEvent.click(op);
  expect(calls).toEqual(['login:claude']);
});

test('without a logo the row takes the nologo form; without desc the description is left out', () => {
  const { kit } = kitOf({ claude: { ...base } });
  render(<ArowList agents={[claude]} kit={kit} logo={false} />);
  expect(row('claude').classList.contains('nologo')).toBe(true);
  expect(row('claude').textContent).not.toContain('Claude の説明');
});

test('an agent waiting for install shows the command with a copy button; a remote window does not', () => {
  const noinst = { supported: true, installed: false };
  const first = kitOf({ claude: noinst });
  first.kit.on.install(claude);   // 開いて待つ → waiting-install
  const view = render(<ArowList agents={[claude]} kit={first.kit} desc />);
  expect(row('claude').dataset.sig).toBe('waiting-install/');
  expect(row('claude').querySelector('.ar2-cmd code')!.textContent).toBe('npm i -g claude');
  expect(row('claude').querySelector('[data-act="copy"]')!.textContent).toBe('settings.agents.copyCommand');
  view.unmount();
  const second = kitOf({ claude: noinst }, { remote: true });
  second.kit.on.install(claude);
  render(<ArowList agents={[claude]} kit={second.kit} desc />);
  expect(row('claude').querySelector('.ar2-cmd')).toBeNull();
});

test('the SDK path: fetching shows the bar and its percentage, failure shows the reason, none shows the terms link', () => {
  const fetching = kitOf({ claude: { ...base, sdk: { ready: false, fetching: { received: 1000, total: 4000 }, version: '0.3.288' } } });
  const view = render(<ArowList agents={[claude]} kit={fetching.kit} />);
  expect(row('claude').dataset.sig).toBe('ok/fetching');
  const bar = row('claude').querySelector('[role="progressbar"]') as HTMLElement;
  expect(bar.getAttribute('aria-valuenow')).toBe('25');
  expect(row('claude').querySelector('.st.fetching')).toBeTruthy();
  view.unmount();

  const failed = kitOf({ claude: { ...base, sdk: { ready: false, error: { kind: 'network', message: 'ネットワークに届かない' }, version: '0.3.288' } } });
  const second = render(<ArowList agents={[claude]} kit={failed.kit} />);
  expect(row('claude').querySelector('.ar2-sub .st.fail')!.textContent).toContain('⚠');
  const retry = row('claude').querySelector('.ar2-sub-a button') as HTMLElement;
  expect(retry).toBeTruthy();
  fireEvent.click(retry);
  expect(failed.calls).toEqual(['sdk:claude']);
  second.unmount();

  const none = kitOf({ claude: { ...base, sdk: { ready: false, version: '0.3.288' } } });
  render(<ArowList agents={[claude]} kit={none.kit} />);
  const terms = row('claude').querySelector('.ar2-d a') as HTMLAnchorElement;
  expect(terms.getAttribute('href')).toBe('https://example.com/terms');
  expect(terms.getAttribute('target')).toBe('_blank');
});

test('an SDK-only row (a failed send) holds just the SDK path, not the agent name', () => {
  const { kit } = kitOf({ claude: { ...base, sdk: { ready: false, version: '0.3.288' } } });
  render(<ArowList agents={[claude]} kit={kit} logo={false} sdkOnly near={{ id: 'claude', step: 'sdk' }} />);
  expect(row('claude').querySelector('.arow-n')).toBeNull();
  expect(row('claude').querySelector('[data-path="sdk"]')).toBeTruthy();
});

test('a pickable list is a radiogroup: click selects, arrows wrap and move focus, Space and Enter select, only the chosen row is in the tab order', () => {
  const { kit } = kitOf({ claude: { ...base }, codex: { ...base } });
  const picked: string[] = [];
  function Host() {
    return <ArowList agents={[claude, codex]} kit={kit} pick={{ ids: ['claude', 'codex'], selected: picked.at(-1) ?? 'claude', onSelect: id => picked.push(id) }} />;
  }
  const view = render(<Host />);
  expect(row('claude').getAttribute('role')).toBe('radio');
  expect(row('claude').getAttribute('aria-checked')).toBe('true');
  expect(row('claude').tabIndex).toBe(0);
  expect(row('codex').tabIndex).toBe(-1);
  expect(row('claude').classList.contains('sel')).toBe(true);
  fireEvent.click(row('codex'));
  expect(picked).toEqual(['codex']);
  view.rerender(<Host />);
  expect(row('codex').getAttribute('aria-checked')).toBe('true');
  expect(row('codex').tabIndex).toBe(0);
  fireEvent.keyDown(row('codex'), { key: 'ArrowDown' });
  expect(picked.at(-1)).toBe('claude');     // 末尾から先頭へ巻く
  expect(document.activeElement).toBe(row('claude'));
  view.rerender(<Host />);
  fireEvent.keyDown(row('claude'), { key: 'ArrowUp' });
  expect(picked.at(-1)).toBe('codex');      // 先頭から末尾へ巻く
  view.rerender(<Host />);
  fireEvent.keyDown(row('codex'), { key: ' ' });
  expect(picked.at(-1)).toBe('codex');
  const count = picked.length;
  fireEvent.keyDown(row('codex'), { key: 'Enter' });
  expect(picked.length).toBe(count + 1);
});

test('a row that is not pickable stays outside the radiogroup', () => {
  const { kit } = kitOf({ claude: { ...base }, codex: { ...base, loggedIn: false } });
  render(<ArowList agents={[claude, codex]} kit={kit} pick={{ ids: ['claude'], selected: 'claude', onSelect() {} }} />);
  expect(row('codex').getAttribute('role')).toBeNull();
  expect(row('codex').classList.contains('pickable')).toBe(false);
});

test('only a row whose signature changed gets the flash, and the row stays the same element (focus stays)', () => {
  const auth: Record<string, Loose> = { claude: { ...base, loggedIn: false }, codex: { ...base } };
  const { kit } = kitOf(auth);
  const view = render(<ArowList agents={[claude, codex]} kit={kit} />);
  expect(row('claude').classList.contains('flash')).toBe(false);
  const before = row('claude');
  auth.claude = { ...base };
  act(() => { view.rerender(<ArowList agents={[claude, codex]} kit={kit} />); });
  expect(row('claude')).toBe(before);
  expect(row('claude').dataset.sig).toBe('ok/');
  expect(row('claude').classList.contains('flash')).toBe(true);
  expect(row('codex').classList.contains('flash')).toBe(false);
  act(() => { view.rerender(<ArowList agents={[claude, codex]} kit={kit} />); });
  expect(row('claude').classList.contains('flash')).toBe(false);
});
