// @vitest-environment jsdom
import { act, fireEvent, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { mountWorkSupport, type WorkOptions } from '../../web/ui/conversation-support/mountWorkSupport';

vi.mock('../../web/plus-host-transport.mjs', () => ({ createPlusHostTransport: () => ({}) }));

test.each([[0, 1], [800, 6]])('the work dialog switches the history, composer, panel and modal watch together at %ipx', async (height, tail) => {
  const dialog = document.createElement('dialog');
  const content = document.createElement('div');
  dialog.append(content);
  document.body.append(dialog);
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  const timeline = vi.fn(async (id: string) => ({ messages: [id] }));
  const watchModal = vi.fn(async () => ({}));
  const historyDisposed = vi.fn();
  const composerDisposed = vi.fn();
  const panelDisposed = vi.fn();
  const releaseIndex = vi.fn();
  const composerEvent = vi.fn();
  const items = ['one', 'two'].map(id => ({ key: id, group: 'agent', title: id, childId: id, live: true }));
  const options: WorkOptions = {
    dialog, content, createRoot,
    labels: { openListTitle: 'Open list', closeListTitle: 'Close list', closeList: 'Close list', list: 'List' },
    operations: {
      childTimeline: timeline, watchModal, instructions: async () => ({ instructions: [] }),
      loadSubagent: async () => ({}), hostTaskView: async () => ({}), taskStatus: async () => ({}),
    },
    side: { width: () => 1200, steps: () => false, duration: () => 0, store: { get: () => null, set: () => {} } },
    currentSession: () => 'parent',
    hostInfo: () => undefined,
    items: () => items,
    watchIndex: () => releaseIndex,
    row: item => ({ ...item, depth: 0, elapsed: '', command: false, details: [], mark: null, logo: null, host: null }),
    head: (item, controls) => ({
      ...controls, title: item.title, request: '', mark: null, model: null, host: null,
      status: '', elapsed: '', command: false, waiting: false, backLabel: 'Back', remote: null, stop: null,
    }),
    mountHistory: (host, { item }) => {
      Object.defineProperty(host, 'clientHeight', { value: height, configurable: true });
      return {
        setSnapshot(data) { host.textContent = data.messages?.join(',') ?? ''; },
        update() {}, onEvent() {},
        dispose() { host.textContent = ''; historyDisposed(item.key); },
      };
    },
    mountComposer: (_host, { sessionId }) => ({
      adopt() {}, update() {}, onEvent: composerEvent, dispose() { composerDisposed(sessionId); },
    }),
    mountRightPanel: ({ sessionId }) => ({ dispose() { panelDisposed(sessionId); } }),
    mountCommand: () => { throw new Error('unexpected command'); },
  };
  let work!: ReturnType<typeof mountWorkSupport>;
  try {
    await act(async () => { work = mountWorkSupport(options); work.open('one'); });
    expect(timeline).toHaveBeenCalledWith('one', { window: true, bulk: true, exact: true, tail });
    expect(content.querySelector('#workBody')?.textContent).toBe('one');
    expect(watchModal).toHaveBeenCalledWith('one');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'two' })); });
    expect(timeline).toHaveBeenCalledWith('two', { window: true, bulk: true, exact: true, tail });
    expect(content.querySelector('#workBody')?.textContent).toBe('two');
    expect(historyDisposed.mock.calls).toEqual([['one']]);
    expect(composerDisposed.mock.calls).toEqual([['one']]);
    expect(panelDisposed.mock.calls).toEqual([['one']]);
    work.onEvent({ type: 'outboxChanged', sessionId: 'one' });
    work.onEvent({ type: 'outboxChanged', sessionId: 'two' });
    expect(composerEvent.mock.calls).toEqual([[{ type: 'outboxChanged', sessionId: 'two' }]]);
    await act(async () => { dialog.close(); });
    expect(watchModal.mock.calls).toEqual([['one'], ['two'], [null]]);
    expect(historyDisposed.mock.calls).toEqual([['one'], ['two']]);
    expect(composerDisposed.mock.calls).toEqual([['one'], ['two']]);
    expect(panelDisposed.mock.calls).toEqual([['one'], ['two']]);
    expect(releaseIndex).toHaveBeenCalledOnce();
  } finally {
    act(() => work?.dispose());
    dialog.remove();
  }
});
