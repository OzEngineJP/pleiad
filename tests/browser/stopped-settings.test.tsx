// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createHostRouter } from '../../web/host-router.mjs';
import { t } from '../../web/i18n.mjs';
import { createSettingsTargets } from '../../web/ui/data/settings-target.mjs';
import { createStoppedSettings } from '../../web/ui/data/stopped-settings.mjs';
import { SettingSaves } from '../../web/ui/patterns/SettingSave';
import { SettingRow } from '../../web/ui/patterns/SettingRow';
import { AgentChip } from '../../web/ui/patterns/AgentStrip';
import { ScopeContext, type SettingScopeValue } from '../../web/ui/frame/settings-scope';

afterEach(cleanup);

function fixture() {
  const host = { state: 'cloud-stopped' };
  let finish: () => void;
  const settle = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const send = vi.fn(async (_command: string, args: any) => args);
  const connection = createStoppedSettings({ host, settle, send });
  const complete = (state: string) => {
    host.state = state;
    connection.sync();
    finish();
  };
  return { host, complete, send, settle, connection, request: connection.forSection('notify') };
}

test('three rows share one wake, keep their last choice across navigation and ignore the old read', async () => {
  const { request, connection, complete, send, settle } = fixture();
  const saves: Promise<unknown>[] = [];
  function Rows() {
    return <SettingSaves connection={connection} id="notify">
      {['done', 'reply', 'failed'].map(key =>
        <SettingRow key={key} saveKey={key} label={key}
          toggle={{ checked: false, onChange: next => saves.push(request('setNotifyPc', { [key]: next })) }} />)}
    </SettingSaves>;
  }
  const page = render(<Rows />);
  const row = (name: string) => screen.getByRole('switch', { name });
  for (const key of ['done', 'reply', 'failed', 'reply']) fireEvent.click(row(key));
  expect(settle).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  page.rerender(<div />);
  page.rerender(<Rows />);
  expect(row('reply').getAttribute('aria-checked')).toBe('false');
  expect(row('failed').getAttribute('aria-checked')).toBe('true');
  expect(row('done').getAttribute('aria-busy')).toBe('true');
  let release!: () => void;
  send.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({}); }));
  await act(async () => complete('ready'));
  expect(row('done').getAttribute('aria-checked')).toBe('true');
  await act(async () => { release(); await Promise.all(saves); });
  expect(send.mock.calls.map(call => call[1])).toEqual([{ done: true }, { reply: false }, { failed: true }]);
  expect(row('done').hasAttribute('aria-busy')).toBe(false);
});

test('failed wake rolls back and the same row can retry after remount', async () => {
  const { request, connection, complete, send } = fixture();
  const rows = <SettingSaves connection={connection} id="notify">
    <SettingRow label="done" saveKey="done" toggle={{ checked: true, onChange: done => {
      void request('setNotifyPc', { done }).catch(() => {});
    } }} />
  </SettingSaves>;
  const page = render(rows);
  fireEvent.click(screen.getByRole('switch'));
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  await act(async () => complete('cloud-stopped'));
  page.rerender(<div />);
  page.rerender(rows);
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('alert').querySelector('button')!);
  await act(async () => complete('ready'));
  expect(send).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('failed addition keeps the draft in memory only and never exposes the payload or server details', async () => {
  const { connection, complete, send } = fixture();
  const marker = crypto.randomUUID();
  const args = { op: 'secrets.save', args: { name: 'example', value: marker } };
  send.mockRejectedValueOnce(new Error(marker));
  const saving = connection.forSection('apiKeys')('invoke', args);
  complete('ready');
  await waitFor(() => expect(connection.getSnapshot().jobs[0]?.error).toBeTruthy());
  expect(JSON.stringify(connection.getSnapshot()).includes(marker)).toBe(false);
  connection.getSnapshot().jobs[0].retry();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][1] === args && await saving === args).toBe(true);
});

test('a missing own host in the real router is translated at the settings boundary', async () => {
  const router = createHostRouter({ localHostId: () => '', hostConnections: {}, localRequestHost: vi.fn() });
  await expect(router.requestHost('notifyStatus')).rejects.toMatchObject({ code: 'NO_HOST' });
  const connection = createStoppedSettings({ host: null, settle: vi.fn(), send: router.requestHost });
  await expect(connection.forSection('notify')('notifyStatus')).rejects.not.toThrow(/NO_HOST|notifyStatus/);
  expect(connection.getSnapshot().reads.get('notify').missing).toBe(true);
});

test('stopped imports and MCP registrations never copy credentials into pending rows', async () => {
  const { connection, complete } = fixture();
  const value = crypto.randomUUID();
  const importing = connection.forSection('apiKeys')('invoke', { op: 'secrets.import', args: { entries: [{ name: 'EXAMPLE', value, secret: true }] } });
  const mcp = connection.forSection('mcp')('savePlyMcp', { name: 'example', mode: 'add', value: { token: value } });
  const snapshot = connection.getSnapshot();
  expect(snapshot.jobs.length).toBe(2);
  expect(JSON.stringify(snapshot).includes(value)).toBe(false);
  complete('ready');
  await Promise.all([importing, mcp]);
});

test('dated and unavailable reads stay asleep until an explicit refresh', async () => {
  const { request, connection, send, settle, complete } = fixture();
  send.mockResolvedValueOnce({ lastReadAt: 1234, devicesUnknown: true });
  await request('notifyStatus');
  expect(connection.getSnapshot().reads.get('notify')).toEqual({ at: 1234, unknown: true });
  send.mockRejectedValueOnce({ code: 'stopped-unavailable' });
  await expect(request('notifyStatus')).rejects.toThrow();
  expect(settle).not.toHaveBeenCalled();
  const read = connection.refresh('notify');
  complete('ready');
  await read;
  expect(connection.getSnapshot().reads.size).toBe(0);
});

test('an agent chip shows its wait, takes a second press and retries after a failed wake', async () => {
  const { connection, complete, send } = fixture();
  const request = connection.forSection('skills');
  render(<SettingSaves connection={connection} id="skills">
    <AgentChip agent="claude" cell={{ on: true }} name="demo" saveKey="demo/claude"
      onToggle={(next = false) => request('setDocRow', { key: 'demo', agent: 'claude', on: next, place: 'default' }).catch(() => {})} />
  </SettingSaves>);
  const chip = () => screen.getByRole('button');
  fireEvent.click(chip());
  expect(chip().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(chip());
  expect(chip().getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(chip());
  await act(async () => complete('cloud-stopped'));
  expect(chip().getAttribute('aria-pressed')).toBe('true');
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(chip());
  await act(async () => complete('ready'));
  expect(send.mock.calls.map(call => call[1].on)).toEqual([false]);
});

test('a change without a row waits with only a named mark, and fails without room for a missing name', async () => {
  const { connection, complete } = fixture();
  const request = connection.forSection('skills');
  const { container } = render(<SettingSaves connection={connection} id="skills"><i /></SettingSaves>);
  await act(async () => {
    void request('setPlyInstructions', { action: 'save', name: 'Named', body: '' }).catch(() => {});
    void request('setPlyInstructions', { action: 'delete' }).catch(() => {});
    void connection.refresh('skills').catch(() => {});
  });
  const rows = () => [...container.querySelectorAll('.setting-row')];
  expect(rows().map(row => row.textContent)).toEqual(['Named', '', '']);
  const names = screen.getAllByRole('status').map(mark => mark.getAttribute('aria-label'));
  expect(names).toEqual([t('pending.saving'), t('pending.saving'), t('pending.reloading')]);
  await act(async () => complete('cloud-stopped'));
  expect(screen.queryAllByRole('status')).toEqual([]);
  expect(screen.getAllByRole('alert')).toHaveLength(3);
  expect(rows().map(row => row.querySelector('.setting-row-label')?.textContent)).toEqual(['Named', undefined, undefined]);
});

test('a waiting plugin row is shown only in the scope it was changed in', async () => {
  const { connection } = fixture();
  const request = connection.forSection('skills');
  const at = (scope: string, folder?: string) => <ScopeContext.Provider value={{ scope, folder, scopes: ['host', 'folder'] } as unknown as SettingScopeValue}>
    <SettingSaves connection={connection} id="skills">
      {['common', 'one'].map(key => <AgentChip key={key} agent={key} cell={{ on: true }} name={key} saveKey={'demo/' + key} />)}
    </SettingSaves>
  </ScopeContext.Provider>;
  void request('setDocRow', { key: 'demo', agent: 'common', on: false, place: 'default' }).catch(() => {});
  void request('setDocRow', { key: 'demo', agent: 'one', on: false, place: '/work/one' }).catch(() => {});
  const off = () => screen.getAllByRole('button').filter(chip => chip.getAttribute('aria-pressed') === 'false').map(chip => chip.dataset.agent);
  const page = render(at('host'));
  expect(off()).toEqual(['common']);
  page.rerender(at('folder', '/work/one'));
  expect(off()).toEqual(['one']);
  page.rerender(at('folder', '/work/two'));
  expect(off()).toEqual([]);
});

test('the default connection waits with its own agent and keeps the endpoint apart from the account', async () => {
  const { connection, complete, send } = fixture();
  const request = connection.forSection('chatDefaults');
  const saves = [request('compatEndpointDefault', { agent: 'claude', id: 'ep-1' }), request('compatEndpointDefault', { agent: 'codex', account: 'a-1' })];
  expect(connection.getSnapshot().jobs.map((job: any) => [job.row, job.scope, job.backend, job.endpoint, job.value]))
    .toEqual([['account', 'host', 'claude', 'ep-1', undefined], ['account', 'host', 'codex', undefined, 'a-1']]);
  complete('ready');
  await Promise.all(saves);
  expect(send).toHaveBeenCalledTimes(2);
});

test('two hosts keep independent saves, including failures, retries and revoked access', async () => {
  const a = 'a'.repeat(26), b = 'b'.repeat(26);
  const hosts = { [a]: { state: 'cloud-stopped' }, [b]: { state: 'cloud-stopped' } };
  const send = vi.fn(async (_name, args) => args.hostId);
  const wakes = new Map<object, () => void>();
  const pool = createSettingsTargets({ hostConnections: { hostConnection: (id: string) => hosts[id] }, send,
    settle: (host: object) => new Promise<void>(resolve => wakes.set(host, resolve)), reason: () => 'offline', initial: undefined });
  const first = pool.settingsTarget(a), second = pool.settingsTarget(b);
  const save = (id: string) => pool.settingsTarget(id).request('setPref', { key: 'enabled', value: true }).catch(() => false);
  const one = save(a), two = save(b);
  const marker = crypto.randomUUID();
  const edit = second.invoke('secrets.save', { mode: 'edit', name: 'item', value: marker }).catch(() => false);
  expect(JSON.stringify(second.pending.getSnapshot()).includes(marker)).toBe(false);
  expect(pool.pendingCounts()).toEqual({ total: 3, byHost: { [a]: 1, [b]: 2 } });
  hosts[b].state = 'no-access';
  second.pending.sync();
  hosts[b].state = 'ready';
  wakes.get(hosts[b])!();
  expect(await Promise.all([two, edit])).toEqual([false, false]);
  expect(second.pending.getSnapshot().jobs.every((job: any) => job.error)).toBe(true);
  expect(send).not.toHaveBeenCalled();
  wakes.get(hosts[a])!();
  expect(await one).toBe(false);
  hosts[a].state = 'ready';
  first.pending.getSnapshot().jobs[0].retry();
  await waitFor(() => expect(pool.pendingCounts().byHost).toEqual({ [b]: 2 }));
  expect(send.mock.calls.map(([, args]) => args.hostId)).toEqual([a]);
  pool.dispose();
});
