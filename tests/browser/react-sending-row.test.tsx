// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mountSendingRow, SENDING_ROW_DELAY } from '../../web/ui/channels/SendingRow';

// チャンネル・スレッドの投稿を、止まっているクラウドを起こしながら送る間の「送信中」の行（SendingRow.tsx）。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

let parent: HTMLElement;
let anchor: HTMLElement;
const rows = () => [...parent.querySelectorAll<HTMLElement>('[data-sending="true"]')];
beforeEach(() => {
  vi.useFakeTimers();
  parent = document.createElement('div');
  anchor = document.createElement('div');
  anchor.className = 'composer';
  parent.append(anchor);
  document.body.append(parent);
});
afterEach(() => { vi.useRealTimers(); parent.remove(); });

test('shows the sent text with the sending status above the composer once the wait is long', () => {
  const hide = mountSendingRow(createRoot, { anchor, text: '起きてますか' });
  expect(rows()).toHaveLength(0);
  vi.advanceTimersByTime(SENDING_ROW_DELAY + 1);
  const [row] = rows();
  expect(row).toBeTruthy();
  expect(row.textContent).toContain('起きてますか');
  // 文言は Chats の送信待ちの吹き出しと同じ（chat.delivery.sending = 「送信中」）。試験では翻訳を読み込まないので鍵が出る
  expect(row.querySelector('.outbox-status')?.textContent).toBe('chat.delivery.sending');
  // 入力欄より前（上）に並ぶ。リアクションや返信の道具は付かない
  expect(parent.children[0].contains(row)).toBe(true);
  expect(parent.children[parent.children.length - 1]).toBe(anchor);
  expect(row.querySelector('.post-tools')).toBeNull();
  hide();
  expect(rows()).toHaveLength(0);
});

test('a post that lands before the delay never shows the row', () => {
  const hide = mountSendingRow(createRoot, { anchor, text: 'はやい' });
  vi.advanceTimersByTime(SENDING_ROW_DELAY - 10);
  hide();
  vi.advanceTimersByTime(1000);
  expect(rows()).toHaveLength(0);
});
