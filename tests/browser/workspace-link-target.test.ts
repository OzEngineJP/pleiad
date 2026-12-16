// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest';
import { linkTargetName, showLinkTarget } from '../../web/ui/workspace-pages/editor/target-highlight';

// jsdom has no CSS Custom Highlight API: a small stand-in that keeps what was registered
class FakeHighlight extends Set<Range> {
  constructor(...ranges: Range[]) { super(ranges); }
}
const registry = new Map<string, FakeHighlight>();

beforeEach(() => {
  (globalThis as unknown as { Highlight: unknown }).Highlight = FakeHighlight;
  (globalThis as unknown as { CSS: unknown }).CSS = { highlights: registry };
  document.body.innerHTML = '<p id="a">リンクを付ける文字です</p><p id="b">二つ目の<strong>欄</strong>です</p>';
});
afterEach(() => {
  registry.clear();
  delete (globalThis as { Highlight?: unknown }).Highlight;
  delete (globalThis as { CSS?: unknown }).CSS;
});

const painted = () => [...(registry.get(linkTargetName) ?? [])].map(range => range.toString());

test('the selected text is painted while the link window is open, and the paint goes with it', () => {
  const a = document.getElementById('a')!;
  const stop = showLinkTarget([{ element: a, from: 7, to: 9 }]);
  expect(painted()).toEqual(['文字']);
  // only a look: the text and the elements of the page are as they were
  expect(a.innerHTML).toBe('リンクを付ける文字です');
  stop();
  expect(painted()).toEqual([]);
});

test('a selection over several fields (and marked text) is painted in each', () => {
  const stop = showLinkTarget([
    { element: document.getElementById('a')!, from: 9, to: 11 },
    { element: document.getElementById('b')!, from: 0, to: 5 },
  ]);
  expect(painted()).toEqual(['です', '二つ目の欄']);
  stop();
  expect(painted()).toEqual([]);
});

test('a newer paint is not taken away by an older one closing late', () => {
  const a = document.getElementById('a')!;
  const first = showLinkTarget([{ element: a, from: 0, to: 2 }]);
  const second = showLinkTarget([{ element: a, from: 7, to: 9 }]);
  first();
  expect(painted()).toEqual(['文字']);
  second();
  expect(painted()).toEqual([]);
});

test('without the highlight API nothing happens', () => {
  delete (globalThis as { CSS?: unknown }).CSS;
  expect(() => showLinkTarget([{ element: document.getElementById('a')!, from: 0, to: 2 }])()).not.toThrow();
});
