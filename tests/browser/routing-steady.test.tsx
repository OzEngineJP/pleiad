// @vitest-environment jsdom
// 委譲の設定: 読み込み前は場所取りの骨組み（文字なし）・使えない候補は消さず薄く印と理由・古い版の画面からの保存は断られて読み直す
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoutingCandidateUsage } from '../../web/ui/channels/RoutingCandidateUsage';
import { createDelegationPageOperations } from '../../web/ui/data/delegation-page-settings.mjs';

const slots: HTMLElement[] = [];
afterEach(() => { for (const slot of slots.splice(0)) slot.remove(); });

function mountUsage() {
  const slot = document.createElement('div');
  document.body.append(slot);
  slots.push(slot);
  return { slot, usage: createRoutingCandidateUsage(createRoot, slot) };
}

test('a candidate that is not read yet shows a skeleton with an accessible name and no visible text', () => {
  const { slot, usage } = mountUsage();
  usage.paint([{ text: 'reading', pending: true }], ' · ');
  const skeleton = slot.querySelector('small.rt-pending > .rm-skel');
  expect(skeleton).not.toBeNull();
  expect(skeleton!.getAttribute('aria-label')).toBe('reading');
  expect(slot.textContent).toBe('');
  usage.unmount();
});

test('an unusable candidate keeps its row, fades with a mark, and gives the reason by hover and text', () => {
  const { slot, usage } = mountUsage();
  usage.paint([{ text: 'not installed', off: true }, { text: 'week 40%' }], ' · ');
  const [off, normal] = Array.from(slot.querySelectorAll('small'));
  expect(off.classList.contains('rt-off')).toBe(true);
  expect(off.getAttribute('title')).toBe('not installed');
  expect(off.querySelector('svg.rt-off-ic')).not.toBeNull();
  expect(off.textContent).toBe('not installed');
  expect(normal.classList.contains('rt-off')).toBe(false);
  expect(normal.querySelector('svg')).toBeNull();
  expect(normal.getAttribute('title')).toBeNull();
  usage.unmount();
});


test('a recheck in progress keeps the action name and shows a spinner instead of waiting text', () => {
  const { slot, usage } = mountUsage();
  usage.paint([{ text: 'check failed', check: { label: 'Check again', accessibleName: 'Check again for endpoint', checking: true, run: () => {} } }], ' · ');
  const action = slot.querySelector('button')!;
  expect(action.getAttribute('aria-label')).toBe('Check again for endpoint');
  expect(action.getAttribute('aria-busy')).toBe('true');
  expect(action.querySelector('svg.rm-spin')).not.toBeNull();
  expect(slot.textContent).toBe('check failed · ');
  expect(slot.textContent).not.toContain('Checking');
  usage.unmount();
});

const defaults = {
  enabled: true, judge: 'x', avoidPercent: 80, paceLimit: 1.2,
  levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
  table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] }, efforts: {},
};
const read = (version: string, avoidPercent: number) => ({ settings: { ...defaults, avoidPercent }, defaults, candidates: [], key: {}, version });

test('saving sends the version the screen read; a stale rejection re-reads the latest and returns the notice', async () => {
  const stale = Object.assign(new Error('changed in another window'), { code: 'STALE_SETTINGS', commandRejected: true });
  const reads = [read('v1', 80), read('v3', 75)];
  const request = vi.fn(async (command: string, args: Record<string, unknown>) => {
    if (command === 'delegationRouting') return reads.shift()!;
    if (command === 'setDelegationRouting') throw stale;
    throw new Error(command);
  });
  const editor = createDelegationPageOperations({ request, subscribe: () => () => {} }).createEditor();
  await editor.read();
  const result = await editor.update({ avoidPercent: 60 });
  expect(request).toHaveBeenCalledWith('setDelegationRouting', { settings: { avoidPercent: 60 }, version: 'v1' });
  expect(result).toEqual({ stale: 'changed in another window' });
  // 古い画面の上書きは捨て、読み直した最新（v3・75）を確定した値にする
  const confirmed = editor.store.getState().confirmed as ReturnType<typeof read>;
  expect(confirmed.version).toBe('v3');
  expect(confirmed.settings.avoidPercent).toBe(75);
});

test('after a successful save the next save carries the new version; other errors still reach the caller', async () => {
  const request = vi.fn(async (command: string, args: Record<string, unknown>) => {
    if (command === 'delegationRouting') return read('v1', 80);
    if (command === 'setDelegationRouting') {
      if ((args.settings as { avoidPercent: number }).avoidPercent === 50) throw new Error('disk full');
      return read('v2', (args.settings as { avoidPercent: number }).avoidPercent);
    }
    throw new Error(command);
  });
  const editor = createDelegationPageOperations({ request, subscribe: () => () => {} }).createEditor();
  await editor.read();
  expect(await editor.update({ avoidPercent: 70 })).toBeUndefined();
  await editor.update({ avoidPercent: 65 });
  expect(request).toHaveBeenNthCalledWith(2, 'setDelegationRouting', { settings: { avoidPercent: 70 }, version: 'v1' });
  expect(request).toHaveBeenNthCalledWith(3, 'setDelegationRouting', { settings: { avoidPercent: 65 }, version: 'v2' });
  await expect(editor.update({ avoidPercent: 50 })).rejects.toThrow('disk full');
});

// 設定の画面は、選んだ範囲の層を settings.get / settings.set（範囲つきの口）で読み書きする。版はその層のもの
const layer = (version: string, avoidPercent: number) => ({ value: { ...defaults, avoidPercent }, default: defaults, source: 'host', version });

test('on the scoped path, the save carries the version settings.get returned and a stale rejection re-reads that layer', async () => {
  const stale = Object.assign(new Error('changed in another window'), { code: 'STALE_SETTINGS', commandRejected: true });
  const layers = [layer('s1', 80), layer('s3', 75)];
  const settingsScope = {
    get: vi.fn(async () => layers.shift()),
    set: vi.fn(async () => { throw stale; }),
  };
  const request = vi.fn(async (command: string) => {
    if (command === 'delegationRouting') return { settings: defaults, defaults, candidates: [], key: {} };
    throw new Error(command);
  });
  const editor = createDelegationPageOperations({ request, subscribe: () => () => {} }).createEditor(settingsScope);
  await editor.read();
  const result = await editor.update({ avoidPercent: 60 });
  expect(settingsScope.set).toHaveBeenCalledWith('delegationRouting', { avoidPercent: 60 }, { version: 's1' });
  expect(result).toEqual({ stale: 'changed in another window' });
  const confirmed = editor.store.getState().confirmed as ReturnType<typeof read> & { version: string };
  expect(confirmed.version).toBe('s3');
  expect(confirmed.settings.avoidPercent).toBe(75);
});

test('on the scoped path, a successful save hands its new version to the next save', async () => {
  const settingsScope = {
    get: vi.fn(async () => layer('s1', 80)),
    set: vi.fn(async (_key: string, patch: { avoidPercent: number }) => layer(`s${patch.avoidPercent}`, patch.avoidPercent)),
  };
  const request = vi.fn(async () => ({ settings: defaults, defaults, candidates: [], key: {} }));
  const editor = createDelegationPageOperations({ request, subscribe: () => () => {} }).createEditor(settingsScope);
  await editor.read();
  expect(await editor.update({ avoidPercent: 70 })).toBeUndefined();
  await editor.update({ avoidPercent: 65 });
  expect(settingsScope.set).toHaveBeenNthCalledWith(1, 'delegationRouting', { avoidPercent: 70 }, { version: 's1' });
  expect(settingsScope.set).toHaveBeenNthCalledWith(2, 'delegationRouting', { avoidPercent: 65 }, { version: 's70' });
});
