// @vitest-environment jsdom
// 設定 › 秘密情報と変数。範囲の帯と書き込む層が同じこと・アカウントからこの PC へ移す確認・上書きをやめる確認・値が画面に残らないこと。
// 値はすべて偽物（fake-…）。サーバーの代わりに、invoke の呼び出しを記録する偽のホストを使う。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { ScopedSection } from '../../web/ui/frame/settings-scope';
import { SecretsSettings, type SecretsSettingsOptions } from '../../web/ui/frame/settings/SecretsSettings';
import { MASK } from '../../web/ui/frame/settings/secrets-view';

vi.mock('../../web/i18n.mjs', async importOriginal => ({ ...(await importOriginal<object>()), t: (key: string) => key }));

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
});
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

// 変数名・値を訳文に混ぜて、行ごとの名前（aria-label）を区別できるようにする
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join('|')}` : key);

const FAKE_VALUE = 'fake-secret-value-0001';
const FAKE_KEY = 'fake-api-key-0002';

const base = { note: '', by: 'human' };
const rowsOf = () => [
  { ...base, id: 'h-var', kind: 'var', layer: 'host', label: 'NODE_ENV', env: { name: 'NODE_ENV', scope: 'all' }, value: 'fake-host', overrides: ['a-var'] },
  { ...base, id: 'a-var', kind: 'var', layer: 'account', label: 'NODE_ENV', env: { name: 'NODE_ENV', scope: 'all' }, value: 'fake-account', overriddenBy: ['h-var'] },
  { ...base, id: 'a-sec', kind: 'secret', layer: 'account', label: 'API_TOKEN', env: { name: 'API_TOKEN', scope: 'all' } },
  { ...base, id: 'h-sec', kind: 'secret', layer: 'host', label: 'LOCAL_TOKEN', env: { name: 'LOCAL_TOKEN', scope: { folders: ['D:\\'] } } },
  { ...base, id: 'key-1', kind: 'apiKey', layer: 'host', label: 'Fake provider', provider: 'openrouter', env: null, uses: [] },
];

type Call = { op: string; args: Record<string, unknown> };

/** 偽のホスト。secrets.list・apiKeys.list を返し、それ以外の呼び出しは記録して handler に任せる */
function host(handler: (call: Call) => unknown = () => ({}), rows: unknown[] = rowsOf()) {
  const calls: Call[] = [];
  const request = vi.fn(async (command: string, params?: { op: string; args?: Record<string, unknown> }) => {
    if (command !== 'invoke') return { id: 'key-9' };
    const call = { op: params!.op, args: params!.args ?? {} };
    if (call.op === 'secrets.list') return { rows, broken: false, account: { broken: false, otherOwner: false } };
    if (call.op === 'apiKeys.list') {
      return { keys: [{ id: 'key-1', provider: 'openrouter', label: 'Fake provider', uses: [] }], migration: { state: 'done' }, guide: null };
    }
    calls.push(call);
    const out = handler(call);
    if (out instanceof Error) throw out;
    return out;
  });
  return { request, calls };
}

function mount(request: SecretsSettingsOptions['request'], extra: Partial<SecretsSettingsOptions> = {}) {
  const folders = { folders: [], suggestions: [], add: () => {} };
  const options: SecretsSettingsOptions = { request, subscribe: () => () => {}, ...extra };
  return render(<ScopedSection scopes={['account', 'host']} folders={folders} title="title" icon={null} heading="heading">
    <SecretsSettings options={options} t={t} />
  </ScopedSection>);
}

const toAccount = () => fireEvent.click(screen.getByRole('button', { name: 'pattern.scope.account' }));
const toHost = () => fireEvent.click(screen.getByRole('button', { name: 'pattern.scope.host' }));
const names = () => [...document.querySelectorAll('.secrets-name')].map(node => node.textContent);
const dialog = () => document.querySelector('dialog[open]') as HTMLElement;

async function ready() { await waitFor(() => expect(document.querySelector('.secrets-row')).not.toBeNull()); }

test('the band scope is the layer that is written: this PC by default, the account after switching', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  // 既定はこの PC: この PC の行と、継承したアカウントの行
  expect(names()).toEqual(['Fake provider', 'LOCAL_TOKEN', 'NODE_ENV', 'NODE_ENV', 'API_TOKEN']);
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_ONE' } });
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.value'), { target: { value: FAKE_VALUE } });
  expect((within(dialog()).getByLabelText('secrets.layer.label') as HTMLSelectElement).value).toBe('host');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(calls.find(call => call.op === 'secrets.save')).toBeDefined());
  expect(calls.find(call => call.op === 'secrets.save')!.args).toMatchObject({ kind: 'secret', label: 'FAKE_ONE', layer: 'host' });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());

  // アカウントへ切り替えると、アカウントの行だけ。追加の既定の保存先もアカウント
  toAccount();
  expect(names()).toEqual(['API_TOKEN', 'NODE_ENV']);
  expect(screen.getByText('secrets.layer.apiKeyHostOnly')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_TWO' } });
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.value'), { target: { value: FAKE_VALUE } });
  expect((within(dialog()).getByLabelText('secrets.layer.label') as HTMLSelectElement).value).toBe('account');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(calls.filter(call => call.op === 'secrets.save')).toHaveLength(2));
  expect(calls.filter(call => call.op === 'secrets.save')[1].args).toMatchObject({ label: 'FAKE_TWO', layer: 'account' });
});

test('inherited account rows are not editable on this PC, and API keys are not shown in the account', async () => {
  const { request } = host();
  mount(request);
  await ready();
  expect((screen.getByRole('button', { name: 'secrets.actions.editAria:API_TOKEN' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'secrets.actions.editAria:LOCAL_TOKEN' }) as HTMLButtonElement).disabled).toBe(false);
  toAccount();
  expect(names()).not.toContain('Fake provider');
});

test('moving an account item to this PC asks first, then sends leaveAccount', async () => {
  const { request, calls } = host(call => {
    if (call.op === 'secrets.save' && !call.args.leaveAccount) return Object.assign(new Error('leaves'), { code: 'LEAVES_ACCOUNT' });
    return {};
  });
  mount(request);
  await ready();
  toAccount();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editAria:API_TOKEN' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.layer.label'), { target: { value: 'host' } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.edit.save' }));
  // 1 回目は leaveAccount なし。確認が出る（保存の呼び出しはまだ 1 回）
  expect(await screen.findByRole('dialog', { name: 'secrets.leave.title' })).toBeDefined();
  const saves = () => calls.filter(call => call.op === 'secrets.save');
  expect(saves()).toHaveLength(1);
  expect(saves()[0].args).toMatchObject({ id: 'a-sec', layer: 'host' });
  expect(saves()[0].args.leaveAccount).toBeUndefined();
  // 確認すると、同じ内容に leaveAccount を付けて送り直す
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.leave.confirm' }));
  await waitFor(() => expect(saves()).toHaveLength(2));
  expect(saves()[1].args).toMatchObject({ id: 'a-sec', layer: 'host', leaveAccount: true });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
});

test('closing the move confirmation sends nothing more', async () => {
  const { request, calls } = host(call => (call.op === 'secrets.save' ? Object.assign(new Error('leaves'), { code: 'LEAVES_ACCOUNT' }) : {}));
  mount(request);
  await ready();
  toAccount();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editAria:API_TOKEN' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.layer.label'), { target: { value: 'host' } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.edit.save' }));
  await screen.findByRole('dialog', { name: 'secrets.leave.title' });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(calls.filter(call => call.op === 'secrets.save')).toHaveLength(1);
});

test('stopping an override asks first and deletes only the item on this PC', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  const rows = document.querySelectorAll('.secrets-row');
  const overriding = [...rows].find(row => row.querySelector('.secrets-name')?.textContent === 'NODE_ENV')!;
  // 上書きしている行には、戻す先（アカウントの値）の表示がある
  expect(overriding.textContent).toContain('secrets.row.overridesValue:fake-account');
  fireEvent.click(within(overriding as HTMLElement).getByRole('button', { name: 'secrets.release.aria:NODE_ENV' }));
  expect(await screen.findByRole('dialog', { name: 'secrets.release.title' })).toBeDefined();
  expect(calls).toEqual([]);
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.release.confirm' }));
  await waitFor(() => expect(calls).toHaveLength(1));
  // 消すのはこの PC の項目だけ。アカウントの項目は触らず、保存もしない（墓標も上位の層の写しも作らない）
  expect(calls[0]).toEqual({ op: 'secrets.delete', args: { id: 'h-var' } });
});

test('closing the override confirmation changes nothing', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.release.aria:NODE_ENV' }));
  await screen.findByRole('dialog', { name: 'secrets.release.title' });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(calls).toEqual([]);
});

test('secret values never reach the screen: rows show a mask, the typed value is sent once and dropped', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  const secretRow = [...document.querySelectorAll('.secrets-row')].find(row => row.querySelector('.secrets-name')?.textContent === 'LOCAL_TOKEN')!;
  expect(secretRow.textContent).toContain(MASK);
  expect(within(secretRow as HTMLElement).getByLabelText('secrets.valueHidden')).toBeDefined();
  // 変数の値だけは出す
  expect(document.body.textContent).toContain('fake-host');

  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.open' }));
  const value = within(dialog()).getByLabelText('secrets.fields.value') as HTMLInputElement;
  expect(value.type).toBe('password');
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_THREE' } });
  fireEvent.change(value, { target: { value: FAKE_VALUE } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(calls.find(call => call.op === 'secrets.save')!.args.value).toBe(FAKE_VALUE);
  expect(document.body.innerHTML).not.toContain(FAKE_VALUE);
  // 編集を開いても、入れてある値は戻さない
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editAria:LOCAL_TOKEN' }));
  const again = within(dialog()).getByLabelText('secrets.fields.value') as HTMLInputElement;
  expect(again.value).toBe('');
  expect(document.body.innerHTML).not.toContain(FAKE_VALUE);
});

test('an API key is added from the same dialog; its value is masked and it stays on this PC', async () => {
  const { request } = host();
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.add.kind'), { target: { value: 'apiKey' } });
  const key = within(dialog()).getByLabelText('apiKeys.add.key') as HTMLInputElement;
  expect(key.type).toBe('password');
  expect((within(dialog()).getByLabelText(/^secrets\.layer\.label/) as HTMLSelectElement).disabled).toBe(true);
  fireEvent.change(within(dialog()).getByLabelText('apiKeys.add.provider'), { target: { value: 'openai' } });
  fireEvent.change(key, { target: { value: FAKE_KEY } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('setApiKey', { provider: 'openai', label: '', key: FAKE_KEY }));
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(document.body.innerHTML).not.toContain(FAKE_KEY);
});

test('a rejected scope is shown in the dialog and the dialog stays open', async () => {
  const { request } = host(call => (call.op === 'secrets.save' ? Object.assign(new Error('bad scope text'), { code: 'INVALID_SCOPE' }) : {}));
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_FOUR' } });
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.value'), { target: { value: FAKE_VALUE } });
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  expect((await within(dialog()).findByRole('alert')).textContent).toBe('bad scope text');
  // 打ちかけの値は入力欄（パスワード欄）の中にだけある。文字としては出ない
  expect(document.body.textContent).not.toContain(FAKE_VALUE);
  expect((within(dialog()).getByLabelText('secrets.fields.value') as HTMLInputElement).type).toBe('password');
});

test('a drive root is shown whole as the delivery place, and an empty folder list does not crash', async () => {
  const { request } = host();
  mount(request, { recentFolders: () => [] });
  await ready();
  const row = [...document.querySelectorAll('.secrets-row')].find(item => item.querySelector('.secrets-name')?.textContent === 'LOCAL_TOKEN')!;
  expect(row.textContent).toContain('secrets.row.scope:D:\\');
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editAria:LOCAL_TOKEN' }));
  const place = within(dialog()).getByLabelText('secrets.uses.scope') as HTMLSelectElement;
  expect(place.value).toBe('D:\\');
  expect([...place.options].map(option => option.value)).toContain('D:\\');
});

test('the import dialog previews the lines without showing values and sends the chosen layer', async () => {
  const { request, calls } = host(call => (call.op === 'secrets.import' ? { created: ['x'], updated: [], skipped: [] } : {}));
  mount(request);
  await ready();
  toAccount();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.import.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.import.text'), { target: { value: `FAKE_FIVE=${FAKE_VALUE}\nFAKE_SIX=fake-plain` } });
  const preview = within(dialog()).getByRole('table', { name: 'secrets.import.preview' });
  expect(preview.textContent).not.toContain(FAKE_VALUE);
  expect(preview.querySelectorAll('tr')).toHaveLength(2);
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.import.submit:2' }));
  await waitFor(() => expect(calls.find(call => call.op === 'secrets.import')).toBeDefined());
  expect(calls.find(call => call.op === 'secrets.import')!.args).toMatchObject({ layer: 'account', overwrite: false, scope: 'all' });
});

test('it reloads when the host reports a change, and stops listening on unmount', async () => {
  let notify: (event: object) => void = () => {};
  const stop = vi.fn();
  const { request } = host();
  const view = mount(request, { subscribe: listener => { notify = listener; return stop; } });
  await ready();
  const before = request.mock.calls.length;
  await act(async () => notify({ type: 'secretsChanged' }));
  expect(request.mock.calls.length).toBe(before + 2);
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});
