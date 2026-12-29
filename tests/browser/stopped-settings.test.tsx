// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createHostRouter } from '../../web/host-router.mjs';
import { createStoppedSettings } from '../../web/ui/data/stopped-settings.mjs';
import { SettingSection } from '../../web/ui/patterns/SettingSave';
import { SettingRow } from '../../web/ui/patterns/SettingRow';

afterEach(cleanup);

function fixture() {
  const host = { state: 'cloud-stopped' };
  let finish: () => void;
  const settle = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const send = vi.fn(async (_command: string, args: any) => args);
  const connection = createStoppedSettings({ current: () => host, settle, send });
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
    return <SettingSection connection={connection} id="notify">
      {['done', 'reply', 'failed'].map(key =>
        <SettingRow key={key} saveKey={key} label={key}
          toggle={{ checked: false, onChange: next => saves.push(request('setNotifyPc', { [key]: next })) }} />)}
    </SettingSection>;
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
  const rows = <SettingSection connection={connection} id="notify">
    <SettingRow label="done" saveKey="done" toggle={{ checked: true, onChange: done => {
      void request('setNotifyPc', { done }).catch(() => {});
    } }} />
  </SettingSection>;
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
  const args = { op: 'secrets.save', args: { name: 'example', value: 'private draft' } };
  send.mockRejectedValueOnce(new Error('private draft'));
  const saving = connection.forSection('apiKeys')('invoke', args);
  complete('ready');
  await waitFor(() => expect(connection.getSnapshot().jobs[0]?.error).toBeTruthy());
  expect(JSON.stringify(connection.getSnapshot())).not.toContain('private draft');
  connection.getSnapshot().jobs[0].retry();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][1]).toEqual(args);
  await expect(saving).resolves.toEqual(args);
});

test('a missing own host in the real router is translated at the settings boundary', async () => {
  const router = createHostRouter({ localHostId: () => '', hostConnections: {}, localRequestHost: vi.fn() });
  await expect(router.requestHost('notifyStatus')).rejects.toMatchObject({ code: 'NO_HOST' });
  const connection = createStoppedSettings({ current: () => null, settle: vi.fn(), send: router.requestHost });
  await expect(connection.forSection('notify')('notifyStatus')).rejects.not.toThrow(/NO_HOST|notifyStatus/);
  expect(connection.getSnapshot().reads.get('notify').missing).toBe(true);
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
