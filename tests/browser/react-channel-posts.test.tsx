// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createChannelPosts } from '../../web/ui/channels/ChannelPosts';

// flushSync の呼び出し回数を数える（ChannelPosts が 1 件ずつ同期描画に戻っていないこと。Issue #468）
const counted = vi.hoisted(() => ({ flushSync: 0 }));
vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  return { ...actual, flushSync: (fn: () => void) => { counted.flushSync += 1; return actual.flushSync(fn); } };
});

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

test('a channel call stays a card at the thread root without a reply summary', () => {
  const room = { kind: 'channel', channelId: 'dev' } as const;
  const start = { kind: 'callStarted', call: 'a', room, startedAt: 1 } as const;
  const end = { kind: 'callEnded', call: 'a', startId: 'p0', startedAt: 1, endedAt: 1080001, count: 5, keep: true } as const;
  const live = { room, joined: false, count: 2, startedAt: 1 };
  let ended = false;
  const rows = createChannelPosts<P>(createRoot, host, vi.fn(), p => {
    if (p.id === 'p1') return { text: '', call: { end } };
    return { text: '', call: { start, replies: 4, ...(ended ? { end, run: vi.fn() } : { live }) } };
  });
  rows.show({ posts: posts(1) });
  expect(host.querySelector('.conversation-call[data-live]')).toBeTruthy();
  expect(host.querySelector('.thread-summary')).toBeNull();
  ended = true;
  rows.show({ posts: posts(2) });
  expect(host.querySelector('[data-post-id="p0"] .conversation-call button')).toBeTruthy();
  expect(host.querySelector('.thread-summary')).toBeNull();
  expect(host.querySelector('[data-post-id="p1"] .conversation-line')).toBeTruthy();
  rows.show();
});

test('rows painted with a nested synchronous React render keep the whole list', () => {
  const rows = createChannelPosts<P>(createRoot, host, nestedRootPaint());
  rows.show({ posts: posts(3) });
  expect([...host.querySelectorAll('.mark')].map((n) => n.textContent)).toEqual(['p0', 'p1', 'p2']);
  // 古いページが前に足されるときも、新しい行が描かれ、既存の行も残る
  rows.show({ posts: [...posts(5)] });
  expect(host.querySelectorAll('.mark')).toHaveLength(5);
});

test('rows are painted in one synchronous batch, not one commit per row', () => {
  counted.flushSync = 0;
  const rows = createChannelPosts<P>(createRoot, host, (node, post) => { node.textContent = post.id; });
  rows.show({ posts: posts(51) });
  expect(host.textContent).toBe(posts(51).map((p) => p.id).join(''));
  // 行を並べるコミット 1 回 + 描くコミット 1 回まで（直す前は 51 件で 52 回）
  expect(counted.flushSync).toBeLessThanOrEqual(2);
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
