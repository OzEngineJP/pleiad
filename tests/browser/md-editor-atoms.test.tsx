// @vitest-environment jsdom
// 入力欄の添付の札（web/md-editor.mjs）は札ごとに React の root を持つ。札を描き直す・置き換える・外す・入力欄を閉じるたびに、
// 捨てた札の root が残らない（旧の DOM の版と同じく、捨てた札は何も残さない）
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { mountMarkdownAttachment as present } from '../../web/ui/conversation-support/MarkdownAttachment';

const live = vi.hoisted(() => ({ count: 0, mounts: 0 }));

vi.mock('../../web/generated/react.mjs', () => ({
  createMarkdownToolbar: () => ({ destroy() {}, show() {}, hide() {}, update() {} }),
  mountMarkdownAttachment: () => {
    const atom = present(createRoot(document.createDocumentFragment()));
    live.count++; live.mounts++;
    let gone = false;
    return { render: atom.render, unmount: () => { if (!gone) { gone = true; live.count--; } atom.unmount(); } };
  },
}));

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('redrawing attachment cards does not pile up React roots', async () => {
  const { createMarkdownEditor } = await import('../../web/md-editor.mjs');
  const pending = new Map<string, { name: string; state: string; percent?: number; error?: string }>();
  const root = document.createElement('div');
  document.body.append(root);
  const editor = createMarkdownEditor(root, { pending: (pid: string) => pending.get(String(pid)) ?? null });

  pending.set('1', { name: 'a.png', state: 'sending', percent: 0 });
  pending.set('2', { name: 'b.png', state: 'sending', percent: 0 });
  editor.insertAttachment({ pid: '1' });
  editor.insertAttachment({ pid: '2' });
  await settle();
  expect(live.count).toBe(2);
  const cards = () => root.querySelectorAll('.md-att').length;
  expect(cards()).toBe(2);

  for (let i = 0; i < 5; i++) {
    // 進み具合だけ変わる（同じ root で描き直す）
    pending.set('1', { name: 'a.png', state: 'sending', percent: i * 10 });
    editor.updatePending('1');
    // 状態が変わる（札の div を作り直す）
    pending.set('2', { name: 'b.png', state: i % 2 ? 'sending' : 'failed', percent: 0, error: 'x' });
    editor.updatePending('2');
    // 言語が変わった（札を全部描き直す）
    editor.refresh();
    await settle();
    expect(live.count).toBe(cards());
  }
  expect(live.mounts).toBeGreaterThan(10);
  expect(live.count).toBe(2);

  // 札を外すと、その札の root も外れる
  expect(editor.removeAttachment('i:1')).toBe(true);
  expect(editor.removeAttachment('i:2')).toBe(true);
  await settle();
  expect(cards()).toBe(0);
  expect(live.count).toBe(0);

  // 入力欄を閉じると、残っている札の root も外れる
  pending.set('3', { name: 'c.png', state: 'sending', percent: 0 });
  editor.insertAttachment({ pid: '3' });
  await settle();
  expect(live.count).toBe(1);
  editor.destroy();
  expect(live.count).toBe(0);
});
