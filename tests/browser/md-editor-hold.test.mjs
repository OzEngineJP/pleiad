// @vitest-environment jsdom
import '../lib/source-read-guard.cjs';
// 欄の中身を預かって戻す口（web/md-editor.mjs の holdDraft）。スレッドの欄が、送る分を取って、送らなかったら戻すのに使う
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../web/generated/react.mjs', () => ({
  createMarkdownToolbar: () => ({ destroy() {}, show() {}, hide() {}, update() {} }),
  mountMarkdownAttachment: () => ({ render() {}, unmount() {} }),
}));

globalThis.CSS ??= {};
const { createMarkdownEditor } = await import('../../web/md-editor.mjs');

let editor = null;
afterEach(() => { editor?.destroy(); editor = null; document.body.replaceChildren(); });

/** 焦点を当てた空の欄。type は戻せる 1 手で末尾に足す */
function field() {
  const root = document.createElement('div');
  root.tabIndex = 0;
  document.body.append(root);
  const removed = [];
  editor = createMarkdownEditor(root, {
    pending: (pid) => ({ name: String(pid), state: 'sending', percent: 0 }),
    resolve: (path) => ({ path, name: path, kind: 'image' }),
    onAtoms: (change) => removed.push(...change.removed),
  });
  root.focus();
  return {
    root,
    removed,
    type: (text) => editor.replaceRange(text, root.value.length, root.value.length),
    cards: () => root.querySelectorAll('.md-att').length,
  };
}

describe('送る分を預かる', () => {
  test('空のまま戻すと、字・札・キャレット・戻す記録が預かる前のとおり', () => {
    const f = field();
    f.type('一つ目。');
    f.type('二つ目。');
    editor.insertAttachment({ path: 'a.png' });
    const before = [f.root.value, f.cards(), f.root.selectionStart];
    const held = editor.holdDraft();
    expect([f.root.value, f.cards()]).toEqual(['', 0]);
    held.restore();
    expect([f.root.value, f.cards(), f.root.selectionStart]).toEqual(before);
    expect(f.removed).toEqual([]);   // 預かる間の出入りは、添付を外したことにしない
    editor.undo();
    expect([f.root.value, f.cards()]).toEqual(['一つ目。二つ目。', 0]);
    editor.undo();
    expect(f.root.value).toBe('一つ目。');
  });

  test('打ち足し・貼り足しがあれば、預かった分を先頭に足し、送っている途中の札も残す', () => {
    const f = field();
    f.type('送る文');
    const held = editor.holdDraft();
    editor.insertAttachment({ pid: 'u1' });
    f.type('あとで打った字');
    held.restore();
    const text = f.root.value;
    expect(text.startsWith('送る文\n')).toBe(true);
    expect(text.endsWith('あとで打った字')).toBe(true);
    expect(f.root.querySelectorAll('.md-att[data-pid="u1"]')).toHaveLength(1);
    expect(f.removed).toEqual([]);
    expect(f.root.selectionStart).toBe(text.length);   // 続きは打っていた所に入る
    editor.undo();
    expect(f.root.value).toBe('送る文');
    editor.undo();
    expect(f.root.value).toBe('');
  });

  test('空の欄を預かって戻しても、後で打った字は変わらない', () => {
    const f = field();
    const held = editor.holdDraft();
    f.type('打った字');
    held.restore();
    expect(f.root.value).toBe('打った字');
  });
});
