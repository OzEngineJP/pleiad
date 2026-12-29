// @vitest-environment jsdom
// 設定 › 秘密情報と変数。範囲の帯と書き込む層が同じこと・アカウントからこの PC へ移す確認・上書きをやめる確認・値が画面に残らないこと。
// 値はすべて偽物（fake-…）。サーバーの代わりに、invoke の呼び出しを記録する偽のホストを使う。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { ScopedSection } from '../../web/ui/frame/settings-scope';
import { SecretsSettings, type SecretsSettingsOptions } from '../../web/ui/frame/settings/SecretsSettings';
import { CHOOSE } from '../../web/ui/frame/settings/SecretsDialogs';
import { MASK, arrangeRows, type Row } from '../../web/ui/frame/settings/secrets-view';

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
const KEYS = [{ id: 'key-1', provider: 'openrouter', label: 'Fake provider', uses: [] as unknown[] }];

function host(handler: (call: Call) => unknown = () => ({}), rows: unknown[] = rowsOf(), keys: unknown[] = KEYS) {
  const calls: Call[] = [];
  const request = vi.fn(async (command: string, params?: { op: string; args?: Record<string, unknown> }) => {
    if (command !== 'invoke') return { id: 'key-9' };
    const call = { op: params!.op, args: params!.args ?? {} };
    if (call.op === 'secrets.list') return { rows, broken: false, account: { broken: false, otherOwner: false } };
    if (call.op === 'apiKeys.list') {
      return { keys, migration: { state: 'done' }, guide: null };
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
// 上書きをやめるボタンの名前は「（名前）をアカウントの値に戻す（値）」（行の部品の既定の言い方）
const RESET = 'pattern.settingRow.resetNamed';
const SCOPE = /^secrets\.uses\.scope(?!Hint)/;

async function ready() { await waitFor(() => expect(document.querySelector('.secrets-row')).not.toBeNull()); }

test('the band scope is the layer that is written: this PC by default, the account after switching', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  // 既定はこの PC: この PC の行と、アカウントから継いだ行。API キーは次の節。上書きしたアカウントの行は、上書きした行にまとめる
  expect(names()).toEqual(['API_TOKEN', 'LOCAL_TOKEN', 'NODE_ENV', 'Fake provider']);
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_ONE' } });
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.value'), { target: { value: FAKE_VALUE } });
  expect((within(dialog()).getByLabelText('secrets.layer.label') as HTMLSelectElement).value).toBe('host');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(calls.find(call => call.op === 'secrets.save')).toBeDefined());
  expect(calls.find(call => call.op === 'secrets.save')!.args).toMatchObject({ kind: 'secret', label: 'FAKE_ONE', layer: 'host', env: { name: 'FAKE_ONE', scope: 'all' } });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());

  // アカウントへ切り替えると、アカウントの行だけ。追加の既定の保存先もアカウント
  toAccount();
  expect(names()).toEqual(['API_TOKEN', 'NODE_ENV']);
  expect(screen.getByText('secrets.layer.apiKeyHostOnly')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.envName'), { target: { value: 'FAKE_TWO' } });
  fireEvent.change(within(dialog()).getByLabelText('secrets.fields.value'), { target: { value: FAKE_VALUE } });
  expect((within(dialog()).getByLabelText('secrets.layer.label') as HTMLSelectElement).value).toBe('account');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(calls.filter(call => call.op === 'secrets.save')).toHaveLength(2));
  expect(calls.filter(call => call.op === 'secrets.save')[1].args).toMatchObject({ label: 'FAKE_TWO', layer: 'account' });
});

test('an inherited account row leads to the account scope to be edited, and API keys are not shown in the account', async () => {
  const { request } = host();
  mount(request);
  await ready();
  // この PC の範囲では編集を開けない。押すと範囲がアカウントに替わり、そこで編集する
  expect(screen.queryByRole('button', { name: 'secrets.actions.editAria:API_TOKEN' })).toBeNull();
  expect(rowOf('API_TOKEN').textContent).toContain('secrets.layer.account');
  expect(screen.getByRole('button', { name: 'secrets.actions.editAria:LOCAL_TOKEN' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editInAccountAria:API_TOKEN' }));
  expect(screen.getByRole('button', { name: 'pattern.scope.account' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'secrets.actions.editAria:API_TOKEN' })).toBeDefined();
  expect(names()).not.toContain('Fake provider');
});

test('each section adds its own kind, and the kind can still be changed in the dialog', async () => {
  const { request } = host();
  mount(request);
  await ready();
  const kind = () => (within(dialog()).getByLabelText('secrets.add.kind') as HTMLSelectElement);
  for (const [button, value] of [['secrets.add.title', 'secret'], ['secrets.add.apiKeyAria', 'apiKey'], ['secrets.add.loginAria', 'login']]) {
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(kind().value).toBe(value);
    expect([...kind().options].map(option => option.value)).toEqual(['secret', 'var', 'apiKey', 'login']);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
    await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  }
  // アカウントには API キーを置けないので、その節には追加も無い
  toAccount();
  expect(screen.queryByRole('button', { name: 'secrets.add.apiKeyAria' })).toBeNull();
});

test('an account row stays listed while it is still used outside the overriding folder', () => {
  const env = (scope: 'all' | { folders: string[] }) => ({ name: 'NODE_ENV', scope });
  const row = (id: string, layer: 'host' | 'account', scope: 'all' | { folders: string[] }, extra: Partial<Row>): Row =>
    ({ id, kind: 'var', layer, label: 'NODE_ENV', note: '', by: 'human', env: env(scope), ...extra });
  const shown = (scope: 'all' | { folders: string[] }) => arrangeRows([
    row('h', 'host', scope, { overrides: ['a'] }), row('a', 'account', 'all', { overriddenBy: ['h'] }),
  ], 'host', item => item.label).map(item => `${item.row.id}:${item.state}`);
  expect(shown('all')).toEqual(['h:own']);
  expect(shown({ folders: ['D:\\work'] })).toEqual(['h:own', 'a:overridden']);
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
  // 名前も場所も変えていないので、env は送らない（サーバーが層の移動に合わせて置き直す）
  expect(Object.keys(saves()[0].args).sort()).toEqual(['id', 'layer']);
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
  // 編集に戻る（入れた内容のまま）。もう送らない
  await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'secrets.edit.save' })).toBeDefined());
  expect((within(dialog()).getByLabelText(/^secrets\.layer\.label/) as HTMLSelectElement).value).toBe('host');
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
  fireEvent.click(within(overriding as HTMLElement).getByRole('button', { name: RESET }));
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
  fireEvent.click(screen.getByRole('button', { name: RESET }));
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

  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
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
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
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

test('a scope error echoing a credential never reaches the dialog', async () => {
  const value = crypto.randomUUID();
  const { request } = host(call => call.op === 'secrets.save'
    ? Object.assign(new Error(value), { code: 'INVALID_SCOPE' }) : {});
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  type('secrets.fields.envName', 'EXAMPLE_TOKEN');
  type('secrets.fields.value', value);
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  const alert = await within(dialog()).findByRole('alert');
  expect(alert.textContent?.includes(value)).toBe(false);
  expect(document.body.textContent?.includes(value)).toBe(false);
});

test('a rejected scope is shown in the dialog and the dialog stays open', async () => {
  const { request } = host(call => (call.op === 'secrets.save' ? Object.assign(new Error('bad scope text'), { code: 'INVALID_SCOPE' }) : {}));
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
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
  expect(row.querySelector('.setting-row-desc')!.textContent).toBe('secrets.row.secret · D:\\');
  fireEvent.click(screen.getByRole('button', { name: 'secrets.actions.editAria:LOCAL_TOKEN' }));
  const place = within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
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

// ---- 渡さない・表示名・ログイン情報・送る内容

const sentSaves = (calls: Call[]) => calls.filter(call => call.op === 'secrets.save');
const rowOf = (name: string) => [...document.querySelectorAll('.secrets-row')].find(item => item.querySelector('.secrets-name')?.textContent === name) as HTMLElement;
const edit = (name: string) => fireEvent.click(screen.getByRole('button', { name: `secrets.actions.editAria:${name}` }));
const type = (label: string | RegExp, value: string) => fireEvent.change(within(dialog()).getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.edit.save' }));

const memo = { ...base, id: 'h-memo', kind: 'secret', layer: 'host', label: 'MEMO', env: null };
const login = {
  ...base, id: 'h-login', kind: 'login', layer: 'host', label: 'example.test', username: 'fake-user', env: null,
  sites: ['a.example.test', 'b.example.test', 'c.example.test'], lastUse: { at: '2026-01-02T03:04:05Z', site: 'a.example.test' },
};

test('"don\'t pass" can be chosen, is the only choice while the name is empty, and the dialog keeps its shape', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  expect(place().disabled).toBe(true);
  expect([...place().options].map(option => option.value)).toEqual(['\u0000none']);
  const fieldCount = dialog().querySelectorAll('label').length;
  type('secrets.fields.envName', 'FAKE_NONE');
  // 名前を入れても欄は増えない。選べるようになり、すべてのフォルダーが入る
  expect(dialog().querySelectorAll('label').length).toBe(fieldCount);
  expect(place().disabled).toBe(false);
  expect(place().value).toBe('all');
  fireEvent.change(place(), { target: { value: '\u0000none' } });
  type('secrets.fields.value', FAKE_VALUE);
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toMatchObject({ kind: 'secret', label: 'FAKE_NONE', env: null });
});

test('an item with no delivery can be saved with only the note changed, without widening where it is passed', async () => {
  const { request, calls } = host(undefined, [...rowsOf(), memo]);
  mount(request);
  await ready();
  expect(rowOf('MEMO').textContent).toContain('secrets.row.noEnv');
  edit('MEMO');
  const place = within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  expect(place.value).toBe('\u0000none');
  expect(place.disabled).toBe(true);
  type('secrets.fields.note', 'fake note');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-memo', note: 'fake note' });
});

test('saving without any change sends nothing', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  edit('LOCAL_TOKEN');
  save();
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  expect(sentSaves(calls)).toEqual([]);
});

test('the list shows the display name and the variable name when they differ', async () => {
  const rows = [
    ...rowsOf(),
    { ...base, id: 'h-lab', kind: 'secret', layer: 'host', label: 'Shown name', env: { name: 'NAME_X', scope: 'all' } },
    { ...login, env: { name: 'LOGIN_PASS', scope: 'all' } },
  ];
  const { request } = host(undefined, rows);
  mount(request);
  await ready();
  expect(rowOf('NAME_X').textContent).toContain('secrets.row.label:Shown name');
  // 見出しが同じ名前の行には、同じことを繰り返さない
  expect(rowOf('LOCAL_TOKEN').textContent).not.toContain('secrets.row.label');
  expect(rowOf('example.test').textContent).toContain('secrets.row.envName:LOGIN_PASS');
});

test('the last use shows the year when it is not this year, and the site when it differs from the only registered one', async () => {
  const one = { ...login, sites: ['example.test'] };
  const { request } = host(undefined, [...rowsOf(),
    { ...one, id: 'h-old', label: 'old.test', lastUse: { at: '2001-06-15T03:04:05Z', site: 'www.example.test' } },
    { ...one, id: 'h-now', label: 'now.test', lastUse: { at: new Date().toISOString(), site: 'example.test' } },
  ]);
  mount(request);
  await ready();
  expect(rowOf('old.test').textContent).toMatch(/secrets\.uses\.lastUseAt:[^|]*2001[^|]*\|www\.example\.test/);
  expect(rowOf('now.test').textContent).toContain('secrets.uses.lastUse:');
  expect(rowOf('now.test').textContent).not.toContain(String(new Date().getFullYear()));
});

test('a login item shows the last use and keeps extra sites when only the note changes', async () => {
  const { request, calls } = host(undefined, [...rowsOf(), login]);
  mount(request);
  await ready();
  const row = rowOf('example.test').textContent!;
  expect(row).toContain('secrets.uses.lastUseAt:');
  expect(row).toContain('|a.example.test');
  edit('example.test');
  type('secrets.fields.note', 'fake note');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-login', note: 'fake note' });
});

test('editing the first site of a login keeps the others; the autofill toggle clears them all', async () => {
  const { request, calls } = host(undefined, [...rowsOf(), login]);
  mount(request);
  await ready();
  edit('example.test');
  type('secrets.fields.site', 'https://z.example.test/path');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-login', sites: ['z.example.test', 'b.example.test', 'c.example.test'] });

  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  edit('example.test');
  fireEvent.click(within(dialog()).getByRole('checkbox', { name: /^secrets\.uses\.sitesOn/ }));
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(2));
  expect(sentSaves(calls)[1].args).toEqual({ id: 'h-login', sites: [] });
});

test('a login item gets a delivery place added, changed and removed in the same form', async () => {
  const { request, calls } = host(undefined, [...rowsOf(), login]);
  mount(request);
  await ready();
  edit('example.test');
  expect((within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement).disabled).toBe(true);
  type('secrets.fields.envName', 'FAKE_LOGIN');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-login', env: { name: 'FAKE_LOGIN', scope: 'all' } });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
});

test('the delivery of an existing login can be changed and removed', async () => {
  const delivered = { ...login, env: { name: 'LOGIN_PASS', scope: 'all' } };
  const { request, calls } = host(undefined, [...rowsOf(), delivered]);
  mount(request);
  await ready();
  edit('example.test');
  type(SCOPE, 'D:\\');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-login', env: { name: 'LOGIN_PASS', scope: { folders: ['D:\\'] } } });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  edit('example.test');
  type('secrets.fields.envName', '');
  expect((within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement).disabled).toBe(true);
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(2));
  expect(sentSaves(calls)[1].args).toEqual({ id: 'h-login', env: null });
});

test('choosing a folder with an empty path cannot be added until a path is entered', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  type('secrets.fields.envName', 'FAKE_CHOSEN');
  type('secrets.fields.value', FAKE_VALUE);
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  const submit = () => within(dialog()).getByRole('button', { name: 'secrets.add.submit' }) as HTMLButtonElement;
  fireEvent.change(place(), { target: { value: CHOOSE } });
  expect(place().value).toBe(CHOOSE);
  expect((within(dialog()).getByLabelText('secrets.scope.pathAria') as HTMLInputElement).value).toBe('');
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(sentSaves(calls)).toEqual([]);
  type('secrets.scope.pathAria', 'D:\\fake');
  expect(submit().disabled).toBe(false);
  fireEvent.click(submit());
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toMatchObject({ env: { name: 'FAKE_CHOSEN', scope: { folders: ['D:\\fake'] } } });
});

test('clearing the typed path keeps the chosen folder empty and cannot be saved until all folders is chosen', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  edit('LOCAL_TOKEN');
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  const saveButton = () => within(dialog()).getByRole('button', { name: 'secrets.edit.save' }) as HTMLButtonElement;
  fireEvent.change(place(), { target: { value: CHOOSE } });
  expect(place().value).toBe(CHOOSE);
  expect(saveButton().disabled).toBe(true);
  type('secrets.scope.pathAria', 'D:\\fake');
  expect(saveButton().disabled).toBe(false);
  type('secrets.scope.pathAria', '');
  expect(place().value).toBe(CHOOSE);
  expect(saveButton().disabled).toBe(true);
  expect(sentSaves(calls)).toEqual([]);
  fireEvent.change(place(), { target: { value: 'all' } });
  expect(place().value).toBe('all');
  expect(saveButton().disabled).toBe(false);
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toMatchObject({ env: { name: 'LOCAL_TOKEN', scope: 'all' } });
});

test('the import dialog cannot import while a chosen folder has an empty path', async () => {
  const { request, calls } = host(call => (call.op === 'secrets.import' ? { created: ['x'], updated: [], skipped: [] } : {}));
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.import.open' }));
  fireEvent.change(within(dialog()).getByLabelText('secrets.import.text'), { target: { value: `FAKE_SEVEN=${FAKE_VALUE}` } });
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  const submit = () => within(dialog()).getByRole('button', { name: 'secrets.import.submit:1' }) as HTMLButtonElement;
  fireEvent.change(place(), { target: { value: CHOOSE } });
  expect(place().value).toBe(CHOOSE);
  expect(submit().disabled).toBe(true);
  type('secrets.scope.pathAria', 'D:\\fake');
  expect(submit().disabled).toBe(false);
  type('secrets.scope.pathAria', '');
  expect(place().value).toBe(CHOOSE);
  expect(submit().disabled).toBe(true);
  expect(calls.find(call => call.op === 'secrets.import')).toBeUndefined();
  fireEvent.change(place(), { target: { value: 'all' } });
  expect(submit().disabled).toBe(false);
  fireEvent.click(submit());
  await waitFor(() => expect(calls.find(call => call.op === 'secrets.import')).toBeDefined());
  expect(calls.find(call => call.op === 'secrets.import')!.args).toMatchObject({ scope: 'all' });
});

test('typing a folder path with spaces keeps the spaces in the field and in the saved scope', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'secrets.add.title' }));
  type('secrets.fields.envName', 'FAKE_SPACED');
  type('secrets.fields.value', FAKE_VALUE);
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  const pathField = () => within(dialog()).getByLabelText('secrets.scope.pathAria') as HTMLInputElement;
  fireEvent.change(place(), { target: { value: CHOOSE } });
  const typed = 'C:/My Folder';
  for (const char of typed) fireEvent.change(pathField(), { target: { value: pathField().value + char } });
  expect(pathField().value).toBe(typed);
  expect(place().value).toBe(typed);
  fireEvent.click(within(dialog()).getByRole('button', { name: 'secrets.add.submit' }));
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toMatchObject({ env: { name: 'FAKE_SPACED', scope: { folders: ['C:/My Folder'] } } });
});

test('choosing the folder option again after another choice starts with an empty field', async () => {
  const { request } = host();
  mount(request);
  await ready();
  edit('LOCAL_TOKEN');
  const place = () => within(dialog()).getByLabelText(SCOPE) as HTMLSelectElement;
  const pathField = () => within(dialog()).getByLabelText('secrets.scope.pathAria') as HTMLInputElement;
  fireEvent.change(place(), { target: { value: CHOOSE } });
  fireEvent.change(pathField(), { target: { value: 'D:\\fake' } });
  expect(pathField().value).toBe('D:\\fake');
  fireEvent.change(place(), { target: { value: 'all' } });
  expect(within(dialog()).queryByLabelText('secrets.scope.pathAria')).toBeNull();
  fireEvent.change(place(), { target: { value: CHOOSE } });
  expect(pathField().value).toBe('');
  fireEvent.change(pathField(), { target: { value: 'D:\\fake\\another' } });
  fireEvent.change(place(), { target: { value: 'D:\\' } });
  expect(within(dialog()).queryByLabelText('secrets.scope.pathAria')).toBeNull();
  fireEvent.change(place(), { target: { value: CHOOSE } });
  expect(pathField().value).toBe('');
});

test('a list reload while the dialog is open does not bring back old values for fields that were not changed', async () => {
  let notify: (event: object) => void = () => {};
  const rows = rowsOf();
  const { request, calls } = host(undefined, rows);
  mount(request, { subscribe: listener => { notify = listener; return () => {}; } });
  await ready();
  edit('LOCAL_TOKEN');
  type('secrets.fields.note', 'fake note');
  // 開いている間に、ほかから名前が変わって一覧が読み直される
  rows[3] = { ...(rows[3] as object), env: { name: 'CHANGED_ELSEWHERE', scope: { folders: ['D:\\'] } } };
  await act(async () => notify({ type: 'secretsChanged' }));
  expect(dialog()).not.toBeNull();
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-sec', note: 'fake note' });
});

test('the move confirmation cannot be sent twice, and a failure returns to the dialog with the typed note and the reason', async () => {
  let finish: (error: Error) => void = () => {};
  const { request, calls } = host(call => {
    if (call.op !== 'secrets.save') return {};
    if (!call.args.leaveAccount) return Object.assign(new Error('leaves'), { code: 'LEAVES_ACCOUNT' });
    return new Promise((_resolve, reject) => { finish = reject; });
  });
  mount(request);
  await ready();
  toAccount();
  edit('API_TOKEN');
  type(/^secrets\.layer\.label/, 'host');
  type('secrets.fields.note', 'fake note');
  save();
  await screen.findByRole('dialog', { name: 'secrets.leave.title' });
  const confirm = within(dialog()).getByRole('button', { name: 'secrets.leave.confirm' }) as HTMLButtonElement;
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm.disabled).toBe(true));
  expect(sentSaves(calls)).toHaveLength(2);
  await act(async () => finish(new Error('fake failure')));
  expect((await within(dialog()).findByRole('alert')).textContent).toBe('fake failure');
  expect((within(dialog()).getByLabelText('secrets.fields.note') as HTMLInputElement).value).toBe('fake note');
  expect((within(dialog()).getByLabelText(/^secrets\.layer\.label/) as HTMLSelectElement).value).toBe('host');
  expect(sentSaves(calls)).toHaveLength(2);
});

test('replacing a key that a connection uses says that it will be checked again', async () => {
  const used = [{ id: 'key-1', provider: 'openrouter', label: 'Fake provider', uses: [{ kind: 'endpoint', id: 'e-1', agent: 'claude', name: 'Fake endpoint' }] }];
  const { request } = host(undefined, rowsOf(), used);
  mount(request);
  await ready();
  edit('Fake provider');
  expect(dialog().textContent).toContain('apiKeys.replace.cost');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  cleanup();
  const none = host();
  mount(none.request);
  await ready();
  edit('Fake provider');
  expect(dialog().textContent).not.toContain('apiKeys.replace.cost');
});

test('an API key can be given a delivery name and a note; only what changed is sent', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  edit('Fake provider');
  type('secrets.fields.envName', 'FAKE_KEY_VAR');
  save();
  await waitFor(() => expect(calls.find(call => call.op === 'secrets.setUses')).toBeDefined());
  expect(calls.find(call => call.op === 'secrets.setUses')!.args).toEqual({ id: 'key-1', env: { name: 'FAKE_KEY_VAR', scope: 'all' } });
});

test('an API key with a delivery name still shows the name it was given; a key with only its provider name does not repeat it', async () => {
  const rows = [
    { ...base, id: 'key-a', kind: 'apiKey', layer: 'host', label: 'Fake LiteLLM', provider: 'custom', env: { name: 'FAKE_KEY_VAR', scope: 'all' }, uses: [] },
    { ...base, id: 'key-b', kind: 'apiKey', layer: 'host', label: 'openrouter', provider: 'openrouter', env: { name: 'FAKE_OR_VAR', scope: 'all' }, uses: [] },
    { ...base, id: 'key-c', kind: 'apiKey', layer: 'host', label: 'SAME_NAME', provider: 'custom', env: { name: 'SAME_NAME', scope: 'all' }, uses: [] },
  ];
  const { request } = host(undefined, rows, []);
  mount(request);
  await ready();
  expect(rowOf('FAKE_KEY_VAR').textContent).toContain('secrets.row.label:Fake LiteLLM');
  expect(rowOf('FAKE_OR_VAR').textContent).not.toContain('secrets.row.label');
  expect(rowOf('SAME_NAME').textContent).not.toContain('secrets.row.label');
});

test('renaming an item whose display name was the same as its name changes the display name too, and a different display name stays', async () => {
  const rows = [
    ...rowsOf(),
    { ...base, id: 'h-lab', kind: 'secret', layer: 'host', label: 'Shown name', env: { name: 'NAME_X', scope: 'all' } },
  ];
  const { request, calls } = host(undefined, rows);
  mount(request);
  await ready();
  edit('LOCAL_TOKEN');
  type('secrets.fields.envName', 'RENAMED_TOKEN');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-sec', label: 'RENAMED_TOKEN', env: { name: 'RENAMED_TOKEN', scope: { folders: ['D:\\'] } } });
  await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
  edit('NAME_X');
  type('secrets.fields.envName', 'NAME_Y');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(2));
  expect(sentSaves(calls)[1].args).toEqual({ id: 'h-lab', env: { name: 'NAME_Y', scope: 'all' } });
});

test('clearing the name of an item whose display name followed it keeps the old name as the display name', async () => {
  const { request, calls } = host();
  mount(request);
  await ready();
  edit('LOCAL_TOKEN');
  type('secrets.fields.envName', '');
  save();
  await waitFor(() => expect(sentSaves(calls)).toHaveLength(1));
  expect(sentSaves(calls)[0].args).toEqual({ id: 'h-sec', env: null });
});

test('the name field of an item that is not delivered does not show NODE_ENV as an example', async () => {
  const { request } = host(undefined, [...rowsOf(), memo, login]);
  mount(request);
  await ready();
  const field = () => within(dialog()).getByLabelText('secrets.fields.envName') as HTMLInputElement;
  edit('MEMO');
  expect(field().placeholder).toBe('secrets.fields.envNamePlaceholderNone');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
  edit('example.test');
  expect(field().placeholder).toBe('secrets.fields.envNamePlaceholderNone');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'dialog.close' }));
  // 渡している項目と、追加の見本は今までどおり
  edit('LOCAL_TOKEN');
  expect(field().placeholder).toBe('NODE_ENV');
});
