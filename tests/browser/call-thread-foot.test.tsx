// @vitest-environment jsdom
// 通話の開始のカードの足元（web/ui/channels/ConversationCall.tsx の CallLine と ThreadFoot）。
// 進行中の通話は返信 0 件でも「スレッドを開く」を出す。返信があれば「n 件の返信」、終わった通話・ふつうの投稿は 0 件では何も出さない。
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { t } from '../../web/i18n.mjs';
import { ThreadFoot } from '../../web/ui/channels/ThreadFoot';
import { CallLine, type HistoryLine } from '../../web/ui/channels/ConversationCall';

afterEach(cleanup);

const room = { kind: 'channel', channelId: 'c1' } as const;
const start = { kind: 'callStarted', call: 'k1', room, startedAt: 1_000, by: { name: '花子' } } as unknown as NonNullable<HistoryLine['start']>;
const live = { joined: false, count: 1, startedAt: 1_000, room } as unknown as NonNullable<HistoryLine['live']>;
const end = { kind: 'callEnded', call: 'k1', startId: 'p1', startedAt: 1_000, endedAt: 61_000, keep: false, count: 1 } as unknown as NonNullable<HistoryLine['end']>;
const foot = (container: HTMLElement) => container.querySelector('.thread-summary');
const base = { count: 0, unread: null, status: null, chip: null, onChip: () => {} };

test('ThreadFoot: 返信 0 件は既定では何も出さず、showEmpty のときだけ「スレッドを開く」を出す', () => {
  const quiet = render(<ThreadFoot {...base} onOpen={() => {}} />);
  expect(foot(quiet.container)).toBeNull();
  quiet.unmount();
  const open = vi.fn();
  const shown = render(<ThreadFoot {...base} showEmpty onOpen={open} />);
  const button = foot(shown.container) as HTMLElement;
  expect(button.textContent).toContain(t('channels:feed.openThreadEmpty'));
  fireEvent.click(button);
  expect(open).toHaveBeenCalledTimes(1);
  shown.unmount();
  const replied = render(<ThreadFoot {...base} count={2} showEmpty onOpen={() => {}} />);
  expect(foot(replied.container)?.textContent).toContain(t('channels:feed.replies', { count: 2 }));
});

test('進行中の通話のカード: 返信 0 件でも足元を出して押すとスレッドを開く・返信があれば n 件の返信', () => {
  const reply = vi.fn();
  const zero = render(<CallLine line={{ start, live, reply, replies: 0 }} />);
  const button = foot(zero.container) as HTMLElement;
  expect(button.textContent).toContain(t('channels:feed.openThreadEmpty'));
  fireEvent.click(button);
  expect(reply).toHaveBeenCalledTimes(1);
  zero.unmount();
  const some = render(<CallLine line={{ start, live, reply, replies: 3 }} />);
  expect(foot(some.container)?.textContent).toContain(t('channels:feed.replies', { count: 3 }));
});

test('終わった通話のカードは返信 0 件では足元を出さない（リカップが返信として付く）', () => {
  const done = render(<CallLine line={{ start, end, reply: () => {}, replies: 0 }} />);
  expect(foot(done.container)).toBeNull();
});
