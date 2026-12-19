import { waitFor } from '@testing-library/dom';
import { createHostRouter } from '../../web/host-router.mjs';
import { withChannel } from '../lib/channels-page.mjs';
// チャンネル・スレッドの投稿を、止まっているクラウドを起こしながら送る間の「送信中」の行（web/ui/channels/SendingRow.tsx）の配線。
// 描画は tests/browser/react-sending-row.test.tsx。ここは、流れ・スレッドの両方の投稿が行を出し、
// 届いても失敗しても必ず外すことと、ルーターが投稿の前に起こす対象にチャンネルの投稿が入っていることを見る。

export const name = 'channels-sending-row';
export const title = 'チャンネルの投稿の「送信中」: 流れ・スレッドの両方が出し、成否・移動・投稿の到着にかかわらず外す。ルーターは投稿の前に起こす';


export default async function (t) {
  for (const op of ['channels.post', 'channels.resend', 'channels.branchThread']) {
    const order = [];
    const connection = {
      state: 'cloud-stopped', cloud: true, hostId: 'remotezzzzzzzzzzzzzzzzzzzz',
      async wake() { order.push('wake'); this.state = 'ready'; return true; },
      async command(command, args) { order.push(command, args.op); return {}; },
    };
    const router = createHostRouter({ localHostId: () => 'hostownzzzzzzzzzzzzl56od73', hostConnections: { hostConnection: () => connection } });
    await router.requestHost('invoke', { hostId: 'remotezzzzzzzzzzzzzzzzzzzz', op, args: {} });
    t.ok(op + ' は起動してから送る', order.join() === 'wake,invoke,' + op);
  }

  await withChannel(async ({ composers, host }) => {
    for (const [index, { options, view }] of composers.entries()) {
      for (const fail of [false, true]) {
        const pending = Promise.withResolvers();
        const text = (index ? '返信' : '投稿') + (fail ? '失敗' : '成功');
        const invoke = host.invoke;
        host.invoke = (op, args) => op === 'channels.post' ? pending.promise : invoke(op, args);
        const sending = options.onSend({ text });
        await waitFor(() => {
          if (!view.el.previousElementSibling?.matches('.ch-sending')) throw new Error(text);
        }, { container: view.el.parentElement });
        const row = view.el.previousElementSibling;
        t.ok(text + 'の応答待ちに本文を表示', row?.matches('.ch-sending') && row.textContent.includes(text));
        if (fail) pending.reject(new Error('offline'));
        else pending.resolve({});
        t.ok(text + 'の結果を伝える', await sending.then(() => !fail, e => { if (!fail) throw e; return e.message === 'offline'; }));
        t.ok(text + '後に送信中の行を外す', !document.querySelector('.ch-sending'));
        host.invoke = invoke;
      }
    }
  });

  await withChannel(async ({ composers, host, pane }) => {
    const { options } = composers[1];
    const pending = Promise.withResolvers();
    const invoke = host.invoke;
    host.invoke = (op, args) => op === 'channels.post' ? pending.promise : invoke(op, args);
    const sending = options.onSend({ text: '移動前の返信', answerTo: 'P' });
    host.viewHostId = () => 'bbbbbbbbbbbbbbbbbbbbbbbbbb';
    await pane.openThread('c1', 'P');
    document.querySelector('#chThread [data-post-id="P"] .post-tool.reply').click();
    t.ok('移動先で同じ ID の投稿を返信先に選べる', options.replyTo() === 'P');
    pending.resolve({ id: 'p-old', channelId: 'c1', threadId: 'P', author: { kind: 'human' }, text: '移動前の返信', at: 2 });
    await sending;
    t.ok('前のホストの返信を移動先に表示しない', !document.querySelector('#chThread [data-post-id="p-old"]'));
    t.ok('前のホストの返信が届いても移動先の返信先は外れない', options.replyTo() === 'P');
  }, { posts: [{ id: 'P', channelId: 'c1', author: { kind: 'human' }, text: '親投稿', at: 1 }] });

  // 送信中の行は常駐の入力欄の直前に挿さる。応答を待つ間に別のスレッド・チャンネルへ移っても、
  // 前の送信の行が移った先の入力欄の前に残らないこと。同じ投稿（clientId）の知らせが届いたら外すこと。
  for (const leave of ['switch', 'close', 'post']) {
    await withChannel(async ({ composers, host, pane }) => {
      const { options, view } = composers[1];   // スレッドの入力欄
      const pending = Promise.withResolvers();
      const invoke = host.invoke;
      host.invoke = (op, args) => op === 'channels.post' ? pending.promise : invoke(op, args);
      const clientId = 'th-cid-' + leave;
      const sending = options.onSend({ text: '移動中に送った返信', clientId });
      await waitFor(() => {
        if (!view.el.previousElementSibling?.matches('.ch-sending')) throw new Error('送信中の行が出ない');
      }, { container: view.el.parentElement });
      t.ok('スレッド: ' + leave + ' の前に送信中の行がある', !!document.querySelector('.ch-sending'));
      if (leave === 'switch') await pane.openThread('c1', 'P2');
      else if (leave === 'close') pane.show(null);
      else pane.onEvent({ type: 'channelPost', op: 'add', channelId: 'c1', post: { id: 'p-new', threadId: 'P', clientId, at: Date.now(), author: { kind: 'human' }, text: '移動中に送った返信' } });
      t.ok('スレッド: ' + leave + ' で前の送信の行を外す', !document.querySelector('.ch-sending'));
      pending.resolve({});
      await sending;
      t.ok('スレッド: ' + leave + ' の後も送信中の行は無い', !document.querySelector('.ch-sending'));
      host.invoke = invoke;
    });
  }
  for (const leave of ['switch', 'post']) {
    await withChannel(async ({ composers, host, feed }) => {
      const { options, view } = composers[0];   // 流れの入力欄
      const pending = Promise.withResolvers();
      const invoke = host.invoke;
      host.invoke = (op, args) => op === 'channels.post' ? pending.promise : invoke(op, args);
      const clientId = 'feed-cid-' + leave;
      const sending = options.onSend({ text: '移動中に送った投稿', clientId });
      await waitFor(() => {
        if (!view.el.previousElementSibling?.matches('.ch-sending')) throw new Error('送信中の行が出ない');
      }, { container: view.el.parentElement });
      t.ok('流れ: ' + leave + ' の前に送信中の行がある', !!document.querySelector('.ch-sending'));
      if (leave === 'switch') await feed.show({ kind: 'channel', id: 'c2' });
      else feed.onEvent({ type: 'channelPost', op: 'add', channelId: 'c1', post: { id: 'p-new', threadId: null, clientId, at: Date.now(), author: { kind: 'human' }, text: '移動中に送った投稿' } });
      t.ok('流れ: ' + leave + ' で前の送信の行を外す', !document.querySelector('.ch-sending'));
      pending.resolve({});
      await sending;
      t.ok('流れ: ' + leave + ' の後も送信中の行は無い', !document.querySelector('.ch-sending'));
      host.invoke = invoke;
    });
  }
}
