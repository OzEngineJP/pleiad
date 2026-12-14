import { waitFor } from '@testing-library/dom';
import { createHostRouter } from '../../web/host-router.mjs';
import { withChannel } from '../lib/channels-page.mjs';
// チャンネル・スレッドの投稿を、止まっているクラウドを起こしながら送る間の「送信中」の行（web/ui/channels/SendingRow.tsx）の配線。
// 描画は tests/browser/react-sending-row.test.tsx。ここは、流れ・スレッドの両方の投稿が行を出し、
// 届いても失敗しても必ず外すことと、ルーターが投稿の前に起こす対象にチャンネルの投稿が入っていることを見る。

export const name = 'channels-sending-row';
export const title = 'チャンネルの投稿の「送信中」: 流れ・スレッドの両方が出し、成否にかかわらず外す。ルーターは投稿の前に起こす';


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
}
