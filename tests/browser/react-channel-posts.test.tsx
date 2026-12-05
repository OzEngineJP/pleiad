// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createChannelPosts } from '../../web/ui/channels/ChannelPosts';

// 返信の行の paint は、別の React の根へ flushSync で部品を描き、描かれた要素をその場で使う（作業ログの束など）。
// コミットの中では flushSync が同期に描かれないので、paint は show のコミットが終わってから呼ぶこと。
// 以前はレイアウト効果の中で呼んでいて、paint が落ちると返信の一覧ごと消えた。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type P = { id: string; at: number };
const posts = (n: number): P[] => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, at: i }));
let host: HTMLElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); });
afterEach(() => { host.remove(); vi.restoreAllMocks(); });

function nestedRootPaint() {
  const roots: ReturnType<typeof createRoot>[] = [];
  const paint = (node: HTMLDivElement, post: P) => {
    const slot = document.createElement('div');
    slot.className = 'nested';
    node.replaceChildren(slot);
    const root = createRoot(slot);
    roots.push(root);
    flushSync(() => root.render(<span className="mark">{post.id}</span>));
    // 別の根の描画がその場で済んでいる前提（Bundle の this.hist.addEventListener と同じ使い方）
    slot.querySelector('.mark')!.addEventListener('click', () => {});
  };
  return paint;
}

test('rows painted with a nested synchronous React render keep the whole list', () => {
  const rows = createChannelPosts<P>(createRoot, host, nestedRootPaint());
  rows.show({ posts: posts(3) });
  expect([...host.querySelectorAll('.mark')].map((n) => n.textContent)).toEqual(['p0', 'p1', 'p2']);
  // 古いページが前に足されるときも、新しい行が描かれ、既存の行も残る
  rows.show({ posts: [...posts(5)] });
  expect(host.querySelectorAll('.mark')).toHaveLength(5);
});

test('a row whose paint throws does not remove the other rows', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const paint = (node: HTMLDivElement, post: P) => {
    if (post.id === 'p1') throw new Error('broken row');
    node.textContent = post.id;
  };
  const rows = createChannelPosts<P>(createRoot, host, paint);
  rows.show({ posts: posts(3) });
  expect(host.children).toHaveLength(3);
  expect(host.children[0].textContent).toBe('p0');
  expect(host.children[2].textContent).toBe('p2');
  expect(error).toHaveBeenCalled();
});
