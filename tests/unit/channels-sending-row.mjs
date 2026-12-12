// チャンネル・スレッドの投稿を、止まっているクラウドを起こしながら送る間の「送信中」の行（web/ui/channels/SendingRow.tsx）の配線。
// 描画は tests/browser/react-sending-row.test.tsx。ここは、流れ・スレッドの両方の投稿が行を出し、
// 届いても失敗しても必ず外すことと、ルーターが投稿の前に起こす対象にチャンネルの投稿が入っていることを見る。
import { readFileSync } from 'node:fs';

export const name = 'channels-sending-row';
export const title = 'チャンネルの投稿の「送信中」: 流れ・スレッドの両方が出し、成否にかかわらず外す。ルーターは投稿の前に起こす';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

export default async function (t) {
  const thread = read('web/channels/thread.mjs');
  const feed = read('web/channels/feed.mjs');
  const entry = read('web/ui/entry.tsx');
  const router = read('web/host-router.mjs');
  t.ok('スレッドの投稿は「送信中」の行を出し、成否にかかわらず外す',
    thread.includes('showSendingRow({ anchor: composer.el, text })') && /finally \{ hideSending\(\); \}/.test(thread));
  t.ok('流れの投稿は「送信中」の行を出し、届いても失敗しても外す（ボードの行はカードが示す）',
    feed.includes('fromBoard ? () => {} : showSendingRow({ anchor: composer.el, text })') && (feed.match(/hideSending\(\);/g) ?? []).length >= 2);
  t.ok('「送信中」の行は束ねた React から読む', entry.includes('export const showSendingRow = mountSendingRow.bind(null, createRoot)'));
  t.ok('ルーターはチャンネルの投稿・再送・分岐の前に、止まったクラウドを起こす',
    router.includes("const SENDING_OPS = new Set(['channels.post', 'channels.resend', 'channels.branchThread'])"));
}
