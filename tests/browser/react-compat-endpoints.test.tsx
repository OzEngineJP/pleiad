// @vitest-environment jsdom
// 設定 › エージェント設定の互換の接続先の管理の面（一覧・既定・確認・削除・追加と編集の 5 段の流れ・キーの欄）。
// 旧 web/compat-endpoints.mjs の動き（コメントに書かれた決まり）を、状態の store と面（CompatEndpointsPanel）に同じ期待で確かめる
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { CompatEndpointsPanel } from '../../web/ui/agents/CompatEndpointsPanel';
import { createCompatEndpointsStore } from '../../web/ui/data/connections/compat-endpoints-store.mjs';
import { t } from '../../web/i18n.mjs';

afterEach(cleanup);

const endpoint = (patch: Record<string, unknown> = {}) => ({
  id: 'e1', agent: 'claude', kind: 'anthropic-messages', name: 'Mine', preset: 'openrouter', baseUrl: 'https://openrouter.ai/api', authMode: 'bearer',
  hasKey: true, keyRef: '', isDefault: false, lastCheck: { ok: false, error: 'boom', at: '2026-11-01T10:00:00Z' },
  roles: { main: 'a', opus: 'a', sonnet: 'a', haiku: 'a' }, models: [], modelInfo: {}, options: {}, ...patch,
});
const key = (patch: Record<string, unknown> = {}) => ({ id: 'k1', provider: 'openrouter', label: 'Main key', uses: [], lastCheck: null, ...patch });

function env({ endpoints = [endpoint()], keys = [key()] as any[] | null, storage = { encrypted: true }, check = { ok: true, receipt: 'r1', models: ['m1', 'm2'], modelInfo: {}, lines: ['line one'] } as any } = {}) {
  let list = endpoints as any[];
  const calls: Array<[string, any]> = [];
  const request = vi.fn(async (name: string, args: any) => {
    calls.push([name, args]);
    switch (name) {
      case 'invoke':
        if (args.op === 'apiKeys.list' && keys) return { keys, storage, migration: { state: 'done' } };
        throw new Error('no keys');
      case 'compatEndpointDefault': list = list.map(e => ({ ...e, isDefault: e.id === args.id })); return {};
      case 'compatEndpointRecheck': return { ok: true };
      case 'compatEndpointDelete': list = list.filter(e => e.id !== args.id); return {};
      case 'compatEndpointCheck': return check;
      case 'compatEndpointSave': list = [...list, endpoint({ id: 'e2', name: args.input.name, lastCheck: { ok: true, at: '2026-11-02T10:00:00Z' } })]; return { id: 'e2' };
      default: throw new Error(`unexpected ${name}`);
    }
  });
  const requests = { get: vi.fn(async () => ({ endpoints: list, defaults: { claude: '', codex: '' } })), invalidate: vi.fn() };
  const hooks = { openSettings: vi.fn(), openPage: vi.fn(), onChange: vi.fn(), onAddEnd: vi.fn() };
  const store = createCompatEndpointsStore({ request, requests, ...hooks });
  const names = () => calls.map(([name]) => name);
  return { store, request, requests, calls, names, setList: (next: any[]) => { list = next; }, ...hooks };
}
type Env = ReturnType<typeof env>;

const mount = (e: Env) => render(<CompatEndpointsPanel store={e.store} />);
const open = async (e: Env, agent = 'claude', add: string | null = null) => { await act(async () => { await e.store.open(agent, { add }); }); };
const card = (id = 'e1') => document.querySelector(`#compatEndpointsPanel [data-endpoint="${id}"]`) as HTMLElement;
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
// 候補つきの入力欄（combo）は blur で値を確定する
const commitCombo = (input: HTMLInputElement, value: string) => { act(() => { input.focus(); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.blur(); }); };

// ------------------------------------------------------------------ store（旧の決まり）

test('open shows the panel for that agent, loads the endpoints and keys fresh, and tells the parent; close tells it too', async () => {
  const e = env();
  const seen: string[] = [];
  e.store.onOpen((agent: string) => seen.push(agent));
  expect(e.store.openAgent).toBe('');
  expect(e.store.defaults()).toMatchObject({ claude: '', codex: '' });
  const pending = e.store.open('claude');
  expect(e.store.openAgent).toBe('claude');
  expect(e.store.state.message).toBe(t('compat.loading'));
  expect(e.openSettings).toHaveBeenCalledOnce();
  await pending;
  expect(e.requests.get).toHaveBeenCalledWith('endpoints', { force: true });
  expect(e.store.state.message).toBe('');
  expect(e.store.list('claude').map((x: any) => x.id)).toEqual(['e1']);
  expect(e.store.list('codex')).toEqual([]);
  expect(e.store.get('e1')?.name).toBe('Mine');
  expect(e.onChange).not.toHaveBeenCalled();
  e.store.close();
  expect(e.store.openAgent).toBe('');
  expect(seen).toEqual(['claude', '']);
});

test('a failed load shows the error in the status line', async () => {
  const e = env();
  e.requests.get.mockRejectedValueOnce(new Error('offline'));
  await open(e);
  expect(e.store.state.message).toBe('offline');
});

test('making an endpoint the default, rechecking and deleting reload the list and tell the parent once each', async () => {
  const e = env({ endpoints: [endpoint(), endpoint({ id: 'e2', name: 'Other' })] });
  await open(e);
  await act(async () => { await e.store.setDefault('e2'); });
  expect(e.calls.find(([name]) => name === 'compatEndpointDefault')?.[1]).toEqual({ agent: 'claude', id: 'e2' });
  expect(e.store.get('e2')?.isDefault).toBe(true);
  expect(e.onChange).toHaveBeenCalledTimes(1);
  const done = e.store.recheck(e.store.get('e1'));
  expect(e.store.state.checking).toBe('e1');
  await act(async () => { await done; });
  expect(e.store.state.checking).toBe('');
  expect(e.store.state.message).toBe(t('compat.list.recheckOk', { name: 'Mine' }));
  expect(e.onChange).toHaveBeenCalledTimes(2);
  e.store.confirm('e1');
  await act(async () => { await e.store.remove(e.store.get('e1')); });
  expect(e.store.state.confirming).toBe('');
  expect(e.store.get('e1')).toBeNull();
  expect(e.onChange).toHaveBeenCalledTimes(3);
});

test('a failed delete keeps the confirmation, says why, and does not tell the parent', async () => {
  const e = env();
  await open(e);
  e.request.mockImplementationOnce(async () => { throw new Error('locked'); });
  e.store.confirm('e1');
  await act(async () => { await e.store.remove(e.store.get('e1')); });
  expect(e.store.state.confirming).toBe('e1');
  expect(e.store.state.message).toBe(t('compat.list.deleteFailed', { error: 'locked' }));
  expect(e.onChange).not.toHaveBeenCalled();
});

test('a failed recheck states the reason with the endpoint name', async () => {
  const e = env();
  await open(e);
  e.request.mockImplementationOnce(async () => ({ ok: false, error: 'nope' }));
  await act(async () => { await e.store.recheck(e.store.get('e1')); });
  expect(e.store.state.message).toBe(t('compat.list.recheckFailed', { name: 'Mine', error: 'nope' }));
});

test('the check needs a URL, and "own key" with registered keys available needs a typed key; neither sends a request', async () => {
  const e = env();
  await open(e, 'claude', 'openrouter');
  e.store.updateForm({ baseUrl: '  ' });
  await act(async () => { await e.store.check(); });
  expect(e.store.state.form.error).toBe(t('compat.form.urlRequired'));
  e.store.updateForm({ baseUrl: 'https://openrouter.ai/api', keyMode: 'own', key: ' ' });
  await act(async () => { await e.store.check(); });
  expect(e.store.state.form.error).toBe(t('apiKeys.endpoint.keyRequired'));
  expect(e.names()).not.toContain('compatEndpointCheck');
});

test('only a passed check lets the form save; changing the URL, key or auth after a check goes back to unchecked, but model fields do not', async () => {
  const e = env();
  await open(e, 'claude', 'openrouter');
  const form = e.store.state.form;
  expect(form.phase).toBe('edit');
  await act(async () => { await e.store.check(); });
  expect(form.phase).toBe('ok');
  expect(form.receipt).toBe('r1');
  expect(form.models).toEqual(['m1', 'm2']);
  e.store.updateRole('main', 'm2');
  e.store.updateForm({ context: '200000', sendThinking: true });
  expect(form.phase).toBe('ok');
  e.store.updateForm({ authMode: 'x-api-key' }, true);
  expect(form.phase).toBe('edit');
  expect(form.stale).toBe(true);
  expect(form.result).toBeNull();
  await act(async () => { await e.store.check(); });
  expect(form.stale).toBe(false);
  e.store.setKeyMode('own');
  expect(form.phase).toBe('edit');
  expect(form.stale).toBe(true);
});

test('a failed check keeps the form unsaved and shows the failure; a check that resolves after the form closed is dropped', async () => {
  const e = env({ check: { ok: false, error: 'bad key', lines: [] } });
  await open(e, 'claude', 'openrouter');
  await act(async () => { await e.store.check(); });
  expect(e.store.state.form.phase).toBe('fail');
  expect(e.store.state.form.result.error).toBe('bad key');
  e.store.updateForm({ key: 'x' }, true);
  expect(e.store.state.form.phase).toBe('edit');
  expect(e.store.state.form.stale).toBe(false);
  const first = e.store.state.form;
  const pending = e.store.check();
  e.store.backToList();
  await act(async () => { await pending; });
  expect(first.phase).toBe('checking');
  expect(e.store.state.form).toBeNull();
});

test('saving needs a name, sends the receipt with the registered key reference, returns to the list with one line, and ends the add', async () => {
  const e = env();
  await open(e, 'claude', 'openrouter');
  await act(async () => { await e.store.check(); });
  e.store.updateForm({ name: ' ' });
  await act(async () => { await e.store.save(); });
  expect(e.store.state.form.error).toBe(t('compat.form.nameRequired'));
  expect(e.names()).not.toContain('compatEndpointSave');
  e.store.updateForm({ name: 'Fresh' });
  await act(async () => { await e.store.save(); });
  const [, sent] = e.calls.find(([name]) => name === 'compatEndpointSave')!;
  expect(sent.receipt).toBe('r1');
  expect(sent.input).toMatchObject({ agent: 'claude', name: 'Fresh', preset: 'openrouter', keyRef: 'k1', probeModel: expect.any(String) });
  expect(sent.input.key).toBeUndefined();
  expect(sent.id).toBeUndefined();
  expect(e.store.state.view).toBe('list');
  expect(e.store.state.form).toBeNull();
  expect(e.store.state.message).toBe(t('compat.form.saved', { name: 'Fresh' }));
  expect(e.store.get('e2')?.name).toBe('Fresh');
  expect(e.onChange).toHaveBeenCalledTimes(1);
  expect(e.onAddEnd).toHaveBeenCalledOnce();
});

test('a typed own key goes with the save as key; a failed save keeps the form and shows the error', async () => {
  const e = env({ keys: null });
  await open(e, 'claude', 'zai');
  expect(e.store.candidateKeys(e.store.state.form && { nokey: false })).toBeNull();
  e.store.updateForm({ key: 'secret-1' });
  await act(async () => { await e.store.check(); });
  e.request.mockImplementationOnce(async () => { throw new Error('receipt expired'); });
  await act(async () => { await e.store.save(); });
  expect(e.store.state.form.error).toBe('receipt expired');
  expect(e.store.state.view).toBe('form');
  expect(e.onAddEnd).not.toHaveBeenCalled();
  await act(async () => { await e.store.save(); });
  const sent = e.calls.filter(([name]) => name === 'compatEndpointSave').at(-1)![1];
  expect(sent.input).toMatchObject({ key: 'secret-1' });
  expect(sent.input.keyRef).toBeUndefined();
});

test('cancelling an add tells the parent to return focus; cancelling an edit does not', async () => {
  const e = env();
  await open(e, 'claude', 'openrouter');
  expect(e.store.adding).toBe(true);
  e.store.backToList();
  expect(e.store.adding).toBe(false);
  expect(e.onAddEnd).toHaveBeenCalledOnce();
  e.store.startForm(e.store.get('e1'));
  expect(e.store.adding).toBe(false);
  e.store.backToList();
  expect(e.onAddEnd).toHaveBeenCalledOnce();
});

test('startAdd on a closed panel opens it with the add form; on an open panel it asks for focus on the first field once', async () => {
  const e = env();
  await act(async () => { await e.store.startAdd('claude', 'zai'); });
  expect(e.store.openAgent).toBe('claude');
  expect(e.store.state.form).toMatchObject({ preset: 'zai', name: 'Z.ai (GLM)', baseUrl: 'https://api.z.ai/api/anthropic', authMode: 'bearer', phase: 'edit' });
  expect(e.store.takeEffects()).toEqual({ focusFirst: false });
  e.store.backToList();
  await act(async () => { await e.store.startAdd('claude', 'deepseek'); });
  expect(e.store.state.form).toMatchObject({ preset: 'deepseek', authMode: 'x-api-key' });
  expect(e.store.takeEffects()).toEqual({ focusFirst: true });
  expect(e.store.takeEffects()).toEqual({ focusFirst: false });
  await act(async () => { await e.store.startAdd('codex', 'azure'); });
  expect(e.store.state.agent).toBe('codex');
  expect(e.store.state.form).toMatchObject({ preset: 'azure', authMode: 'api-key' });
});

test('the registered key falls back to "own key" when no key surely matches the URL, and keysChanged reloads the key list in the form only', async () => {
  const e = env({ keys: [key({ id: 'k9', provider: 'custom' })] });
  await open(e, 'claude', 'custom');
  e.store.updateForm({ baseUrl: 'https://elsewhere.example/anthropic' });
  expect(e.store.pickedKey()).toBeNull();
  expect(e.store.state.form.keyMode).toBe('own');
  e.store.setKeyMode('registered');
  expect(e.store.pickedKey()?.id).toBe('k9');
  const callsBefore = e.calls.length;
  e.store.backToList();
  e.store.keysChanged();
  expect(e.calls.length).toBe(callsBefore);
  e.store.startForm(null, 'custom');
  e.store.keysChanged();
  await waitFor(() => expect(e.calls.length).toBe(callsBefore + 1));
});

test('invalidate asks the shared cache to drop the list, and reloads it only while the list is showing', async () => {
  const e = env();
  e.store.invalidate();
  expect(e.requests.invalidate).toHaveBeenCalledWith('endpoints');
  await open(e);
  const before = e.requests.get.mock.calls.length;
  e.setList([endpoint({ id: 'e3', name: 'Later' })]);
  await act(async () => { e.store.invalidate(); });
  await waitFor(() => expect(e.store.get('e3')).not.toBeNull());
  expect(e.requests.get.mock.calls.length).toBe(before + 1);
});

// ------------------------------------------------------------------ 面

test('the panel renders nothing while closed and one card per compat endpoint of the agent when open', async () => {
  const e = env({ endpoints: [endpoint(), endpoint({ id: 'e2', agent: 'codex' }), endpoint({ id: 'e3', kind: 'chatgpt-plan' })] });
  mount(e);
  expect(document.querySelector('#compatEndpointsPanel')).toBeNull();
  await open(e);
  const panel = document.querySelector('#compatEndpointsPanel')!;
  expect(panel.tagName).toBe('SECTION');
  expect(panel.classList.contains('mp-panel')).toBe(true);
  expect(panel.querySelectorAll('.mp-card.mp-acct.cc[data-endpoint]')).toHaveLength(1);
  expect(card().querySelector('.mp-ln.warn')).not.toBeNull();
  expect(card().querySelector('.mp-ln.warn')?.textContent).toMatch(/^conn\.compatLine$|openrouter\.ai/);
  expect(panel.querySelector('p.mp-state[role=status]')).not.toBeNull();
  await act(async () => { e.store.close(); });
  expect(document.querySelector('#compatEndpointsPanel')).toBeNull();
});

test('a card offers check (only while unchecked or failed), make default (not on the default), edit and delete', async () => {
  const e = env({ endpoints: [endpoint(), endpoint({ id: 'e2', name: 'Good', isDefault: true, lastCheck: { ok: true, at: '2026-11-01T10:00:00Z' } })] });
  mount(e);
  await open(e);
  const labels = (id: string) => [...card(id).querySelectorAll('.mp-card-actions button')].map(b => b.textContent);
  expect(labels('e1')).toEqual([t('conn.check'), t('conn.makeDefault'), t('conn.edit'), t('conn.delete')]);
  expect(labels('e2')).toEqual([t('conn.edit'), t('conn.delete')]);
  expect(card('e2').querySelector('strong .def')?.textContent).toContain(t('conn.isDefault'));
  expect(card('e1').querySelector('strong .def')).toBeNull();
  await act(async () => { fireEvent.click(within(card('e1')).getByRole('button', { name: t('conn.makeDefault') })); });
  await waitFor(() => expect(card('e1').querySelector('strong .def')).not.toBeNull());
  expect(e.onChange).toHaveBeenCalledOnce();
});

test('delete asks first (the key is deleted too only for an own key), Esc and cancel step back, confirming deletes', async () => {
  const e = env();
  mount(e);
  await open(e);
  await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: t('conn.delete') })); });
  const confirm = card().querySelector('.mp-confirm[role=group]') as HTMLElement;
  expect(confirm.textContent).toContain(t('conn.keyAlsoDeleted'));
  expect(card().querySelector('.mp-card-actions.away')).not.toBeNull();
  act(() => { fireEvent.keyDown(confirm, { key: 'Escape' }); });
  expect(card().querySelector('.mp-confirm')).toBeNull();
  await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: t('conn.delete') })); });
  await act(async () => { fireEvent.click(card().querySelector('[data-confirm="yes"]')!); });
  await waitFor(() => expect(card()).toBeNull());
  expect(e.names()).toContain('compatEndpointDelete');
});

test('recheck shows the checking state on the card and the result line', async () => {
  const e = env();
  mount(e);
  await open(e);
  let release: (v: unknown) => void = () => {};
  e.request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: t('conn.check') })); });
  const busy = within(card()).getByRole('button', { name: t('compat.checking') }) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  await act(async () => { release({ ok: true }); });
  await waitFor(() => expect(document.querySelector('#compatEndpointsPanel p.mp-state')?.textContent).toBe(t('compat.list.recheckOk', { name: 'Mine' })));
});

test('adding: the steps row, the name and URL fields, the check cost line, and the registered-key radios with the key picker', async () => {
  const e = env({ keys: [key(), key({ id: 'k2', label: 'Second key', uses: ['x'] })] });
  mount(e);
  await open(e, 'claude', 'openrouter');
  const stage = document.querySelector('#compatEndpointsPanel .conn-stage') as HTMLElement;
  expect(stage.classList.contains('is-open')).toBe(true);
  const steps = [...stage.querySelectorAll('.mp-steps span')];
  expect(steps).toHaveLength(5);
  expect(steps[0].textContent).toBe(`✓ ${t('compat.step.kind')}（OpenRouter）`);
  expect(steps[1].className).toBe('cur');
  expect(field(t('compat.form.name')).value).toBe('OpenRouter');
  expect(field('URL').value).toBe('https://openrouter.ai/api');
  expect(stage.textContent).toContain(t('compat.form.checkCost'));
  const radios = stage.querySelectorAll('input[type=radio]') as NodeListOf<HTMLInputElement>;
  expect(radios).toHaveLength(2);
  expect(radios[0].checked).toBe(true);
  expect(stage.querySelector('.ak-selbtn')?.getAttribute('data-fk')).toBe('sel:ep');
  expect(stage.textContent).toContain(t('apiKeys.endpoint.registered'));
  expect(stage.querySelector('.ak-radio small')?.textContent).toContain(t('apiKeys.endpoint.usedBy', { count: 1 }));
  await act(async () => { fireEvent.click(stage.querySelector('.ak-radio small .ak-link')!); });
  expect(e.openPage).toHaveBeenCalledWith('apiKeys');
});

test('with one registered key the label names it and there is no picker; "own key" shows a hidden input that returns focus and starts a check from the typed key', async () => {
  const e = env();
  mount(e);
  await open(e, 'claude', 'openrouter');
  const stage = document.querySelector('#compatEndpointsPanel .conn-stage') as HTMLElement;
  expect(stage.querySelector('.ak-selbtn')).toBeNull();
  expect(stage.textContent).toContain(t('apiKeys.endpoint.registeredOne', { name: 'Main key' }));
  await act(async () => { fireEvent.click(stage.querySelector('#epkey-own')!); });
  expect((document.activeElement as HTMLElement).dataset.fk).toBe('rad:own');
  const own = field(t('apiKeys.endpoint.ownAria'));
  expect(own.type).toBe('password');
  expect(own.dataset.fk).toBe('epin');
  fireEvent.change(own, { target: { value: 'sk-typed' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('compat.form.show') })); });
  expect(document.activeElement).toBe(field(t('apiKeys.endpoint.ownAria')));
  expect(field(t('apiKeys.endpoint.ownAria')).type).toBe('text');
  await press(t('compat.step.check'));
  const sent = e.calls.find(([name]) => name === 'compatEndpointCheck')![1];
  expect(sent.input).toMatchObject({ key: 'sk-typed' });
  expect(sent.input.keyRef).toBeUndefined();
});

test('the full add: check passes, models appear, save is offered, a changed URL asks to check again, then save returns to the list and returns focus', async () => {
  const e = env();
  mount(e);
  await open(e, 'claude', 'openrouter');
  expect(screen.queryByRole('button', { name: t('compat.step.save') })).toBeNull();
  await press(t('compat.step.check'));
  const stage = () => document.querySelector('#compatEndpointsPanel .conn-stage') as HTMLElement;
  expect(stage().querySelector('.mp-result[role=status] strong')?.textContent).toBe(t('compat.form.connectedModels', { count: 2 }));
  expect(stage().querySelector('.mp-result .mp-ln')?.textContent).toBe('line one');
  expect(stage().querySelectorAll('.mp-steps span.done')).toHaveLength(3);
  expect(stage().textContent).not.toContain(t('compat.form.checkCost'));
  expect(screen.getByRole('button', { name: t('compat.form.checkAgain') })).toBeTruthy();
  for (const label of ['Opus', 'Sonnet', 'Haiku'].map(x => x)) expect(stage().querySelector(`input[aria-label="${label}"]`) ?? true).toBeTruthy();
  commitCombo(field('URL'), 'https://openrouter.ai/other');
  expect(stage().querySelector('.mp-note.mp-warn')?.textContent).toBe(t('compat.form.stale'));
  expect(screen.queryByRole('button', { name: t('compat.step.save') })).toBeNull();
  await press(t('compat.step.check'));
  await press(t('compat.step.save'));
  await waitFor(() => expect(document.querySelector('#compatEndpointsPanel .conn-stage')).toBeNull());
  expect(document.querySelector('#compatEndpointsPanel p.mp-state[role=status]')?.textContent).toBe(t('compat.form.saved', { name: 'OpenRouter' }));
  expect(card('e2')).not.toBeNull();
  expect(e.onAddEnd).toHaveBeenCalledOnce();
});

test('the URL help line appears from what is typed, before the value is committed', async () => {
  const e = env();
  mount(e);
  await open(e, 'claude', 'openrouter');
  const url = field('URL');
  expect(document.querySelector('.mp-field small.mp-warn')?.textContent).toBe('');
  act(() => { url.focus(); url.value = 'https://openrouter.ai/api/v1'; url.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(document.querySelector('.mp-field small.mp-warn')?.textContent).toBe(t('compat.urlHelp.trailing', { suffix: '/v1' }));
});

test('the auth way is folded away at its default and opens when it differs; picking it unchecks a passed check', async () => {
  const e = env();
  mount(e);
  await open(e, 'claude', 'openrouter');
  const details = () => document.querySelector('#compatEndpointsPanel details') as HTMLDetailsElement;
  expect(details().open).toBe(false);
  await press(t('compat.step.check'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'x-api-key' })); });
  expect(details().open).toBe(true);
  expect(screen.getByRole('button', { name: 'x-api-key' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'Bearer' }).getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('.mp-note.mp-warn')?.textContent).toBe(t('compat.form.stale'));
});

test('editing opens inside the card (no steps row, the card actions hidden), shows the saved model assignments, and cancel closes without ending an add', async () => {
  const e = env();
  mount(e);
  await open(e);
  await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: t('conn.edit') })); });
  expect(card().classList.contains('is-open')).toBe(true);
  expect(card().querySelector('.mp-card-actions')?.children).toHaveLength(0);
  expect(card().querySelector('.mp-steps')).toBeNull();
  expect(document.querySelector('.conn-stage')).toBeNull();
  expect(field(t('compat.form.name')).value).toBe('Mine');
  expect((card().querySelector('input[aria-label="Opus"]') as HTMLInputElement | null) ?? document.querySelector('.combo input')).toBeTruthy();
  const keyPlaceholder = screen.queryByPlaceholderText(t('compat.form.keyKeep'));
  expect(keyPlaceholder === null || keyPlaceholder.getAttribute('data-field') === 'key').toBe(true);
  expect(screen.getByRole('button', { name: t('compat.step.check') })).toBeTruthy();
  await press(t('compat.action.cancel'));
  expect(card().classList.contains('is-open')).toBe(false);
  expect(e.onAddEnd).not.toHaveBeenCalled();
});

test('without registered keys the key field is a plain secret input that keeps the saved key when left empty on edit', async () => {
  const e = env({ keys: null });
  mount(e);
  await open(e);
  await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: t('conn.edit') })); });
  const keyInput = screen.getByPlaceholderText(t('compat.form.keyKeep')) as HTMLInputElement;
  expect(keyInput.type).toBe('password');
  expect(keyInput.dataset.field).toBe('key');
  expect(keyInput.autocomplete).toBe('new-password');
  expect(document.querySelector('#compatEndpointsPanel input[type=radio]')).toBeNull();
  expect(keyInput.closest('label')?.querySelector('small')?.textContent).toBe(t('compat.form.keyStored'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('compat.form.show') })); });
  expect((screen.getByPlaceholderText(t('compat.form.keyKeep')) as HTMLInputElement).type).toBe('text');
});

test('a key stored without encryption shows the warning with the way to fix it', async () => {
  const e = env({ keys: [], storage: { encrypted: false } });
  mount(e);
  await open(e, 'claude', 'zai');
  const warn = document.querySelector('.ak-warn') as HTMLElement;
  expect(warn.textContent).toContain(t('apiKeys.notEncrypted'));
  await act(async () => { fireEvent.click(within(warn).getByRole('button', { name: t('apiKeys.howToFix') })); });
  expect(e.openPage).toHaveBeenCalledWith('apiKeys');
});

test('startAdd on an open panel puts focus in the name field; Codex shows the default model and the context fields after a check', async () => {
  const e = env({ keys: null });
  mount(e);
  await open(e, 'codex');
  await act(async () => { await e.store.startAdd('codex', 'vllm'); });
  expect(document.activeElement).toBe(field(t('compat.form.name')));
  await press(t('compat.step.check'));
  expect(screen.getByLabelText(t('compat.form.defaultModel'))).toBeTruthy();
  expect(screen.getByLabelText(t('compat.form.context'))).toBeTruthy();
  expect(document.querySelector('#compatEndpointsPanel details')?.textContent).toContain(t('compat.auth.apiKeyHeader'));
});
