import { withChannel } from '../lib/channels-page.mjs';
import { createShellHistory } from '../../web/shell-history.mjs';
// チャンネル・スレッドの入力欄を Chats の入力欄に揃えた部分の、画面を持たない判定:
// 送る本文（文中の添付の印・文末に付く添付・順番）・書きかけの保存の形と上限・添付つきの投稿の本文の描き方・配線。
// 画面の打鍵（貼り付け・ドロップ・一覧・下書きの復元・スレッド）は tests/browser/channels-composer.cjs（実ブラウザー）。
import { JSDOM } from 'jsdom';
import { renderOutbox } from '../../web/generated/react.mjs';
import { t as tr } from '../../web/i18n.mjs';
import { attachedKey, orderAttachments, composeBody, parseDrafts, pruneDrafts, serializeDrafts, DRAFT_LIMIT, feedDraftKey, threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { attachedBodyHtml, wireAttachmentZoom } from '../../web/channels/post.mjs';

export const name = 'channels-composer-ui';
export const title = 'チャンネルの入力欄（Chats に揃えた分）: 送る本文と添付の印・書きかけの保存・添付つきの投稿の描き方・配線';


export default async function (t) {
  const thread = { threadId: 'P', sessions: { owl: 's1' } };
  const history = createShellHistory({ currentSession: () => null, atBottom: () => false });
  await withChannel(async ({ pane }) => {
    const visible = () => [...document.querySelectorAll('.th-shell:not([hidden]) code')].map(node => node.textContent).join();
    pane.onEvent({ type: 'shell.start', sessionId: 's1', runId: 'r1', command: 'first' });
    t.ok('実行したスレッドにシェルの行が出る', visible() === 'first');
    pane.onEvent({ type: 'channelThread', channelId: 'c1', threadId: 'P', thread: { ...thread, sessions: { owl: 's2' } } });
    t.ok('同じスレッドで bot の会話が替わっても前の行が残る', visible() === 'first');
    thread.threadId = 'Q';
    const opening = pane.openThread('c1', 'Q');
    t.ok('別のスレッドを読み込んでいる間も前の行が出ない', visible() === '');
    await opening;
    t.ok('元の会話と同じ ID を持つ分岐先にも前の行が出ない', visible() === '');
    history.receive({ type: 'shell.output', sessionId: 's1', runId: 'r1', stream: 'stderr', text: 'error' });
    history.receive({ type: 'shell.done', sessionId: 's1', runId: 'r1', exitCode: 127 });
    pane.onEvent({ type: 'shell.start', sessionId: 's1', runId: 'r2', command: 'second' });
    t.ok('移動先ではそこで実行した行だけが出る', visible() === 'second');
    Object.assign(thread, { threadId: 'P', sessions: { owl: 's2' } });
    await pane.openThread('c1', 'P');
    t.ok('元のスレッドに戻ると元のシェルの行だけが出る', visible() === 'first');
    t.ok('別のスレッドを見ていた間の出力と終了も元の行に反映される',
      document.querySelector('.th-shell code')?.title === 'error 127');
  }, { thread, posts: ['P', 'Q'].map(id => ({ id, channelId: 'c1', author: { kind: 'human' }, text: id, at: 1 })),
    services: { shellRow(message) {
      const node = document.createElement('code');
      node.textContent = message.command;
      history.register(message, node, () => { node.title = `${message.stderr} ${message.exitCode}`; });
      return node;
    } } });

  // ---- 送る本文（web/client.mjs の submit と同じ決まり）
  const a = { path: 'C:\\up\\a.png', name: 'a.png', mime: 'image/png' }, b = { path: '/up/b.txt', name: 'b.txt' }, c = { path: '/up/c.pdf', name: 'c.pdf', mime: 'application/pdf' };
  t.ok('文中の印はそのまま。文中に無い添付だけ、末尾に印の行を足す（日本語の印）', (() => {
    const r = composeBody('見て\n[添付] C:\\up\\a.png\n以上', [a, b], [attachedKey(a.path)], 'ja');
    return r.text === '見て\n[添付] C:\\up\\a.png\n以上\n\n[添付] /up/b.txt' && r.attachments.map((x) => x.name).join() === 'a.png,b.txt';
  })());
  t.ok('印の言語は画面の言語（英語は [Attachment]）。mime が無ければ空', composeBody('x', [b], [], 'en').text === 'x\n\n[Attachment] /up/b.txt' && composeBody('x', [b], [], 'en').attachments[0].mime === '');
  t.ok('本文が空でも添付があれば印だけの本文になる。どちらも無ければ空', composeBody('  ', [b], [], 'ja').text === '[添付] /up/b.txt' && composeBody('  ', [], [], 'ja').text === '' && composeBody('  ', [], [], 'ja').attachments.length === 0);
  t.ok('添付は字の欄の中の並び順（位置の順）。文中に無いものは後ろ（もとの順）', orderAttachments([a, b, c], [attachedKey(c.path), attachedKey(a.path)]).map((x) => x.name).join() === 'c.pdf,a.png,b.txt');
  t.ok('同じパスは大小・区切りの違いを吸収して同じキー（Windows のドライブの大小）', attachedKey('C:\\Up\\a.png') === attachedKey('c:/Up/a.png') && attachedKey('/x/y') === 'p:/x/y');

  // ---- 書きかけ
  const drafts = new Map([
    ['ch:c_a', { text: '下書き', attached: [], at: 3 }],
    ['th:c_a:p_1', { text: '', attached: [{ path: '/up/a.png', name: 'a.png' }], at: 2 }],
    ['ch:c_empty', { text: '  ', attached: [], at: 9 }],
  ]);
  pruneDrafts(drafts);
  t.ok('空の書きかけは持たない（字も添付も無いもの）', [...drafts.keys()].join() === 'ch:c_a,th:c_a:p_1');
  const round = parseDrafts(serializeDrafts(drafts));
  t.ok('保存の形を往復できる（字・添付・時刻）', round.get('ch:c_a').text === '下書き' && round.get('th:c_a:p_1').attached[0].path === '/up/a.png' && round.get('ch:c_a').at === 3);
  t.ok('壊れた保存・形の違うものは空・不正な行だけ捨てる', parseDrafts('{') .size === 0 && parseDrafts(null).size === 0 && parseDrafts('{"a":1}').size === 0
    && parseDrafts(JSON.stringify([['k', { text: 'ok' }], [1, {}], ['z', null], ['p', { text: 1, attached: [{ path: 2 }, { path: '/x' }] }]])).get('p').attached.length === 1);
  // スレッドの入力欄の「編集中」も下書きと一緒に残す（字も添付も空のまま編集中でも捨てない。id の無い壊れたものは持たない）
  const editing = new Map([
    ['th:c_a:p_9', { text: '', attached: [], at: 5, edit: { v: 1, id: 'p_4', time: '10:02', base: { text: 'x', paths: [] }, stash: { text: '', attached: [] } } }],
    ['th:c_a:p_8', { text: '', attached: [], at: 6, edit: { id: '' } }],
  ]);
  const savedEdit = parseDrafts(serializeDrafts(editing));
  pruneDrafts(savedEdit);
  t.ok('編集中の状態は下書きに載る（空の入力欄でも残る）。id の無いものは持たない', savedEdit.get('th:c_a:p_9')?.edit?.id === 'p_4' && !savedEdit.has('th:c_a:p_8'));
  const many = new Map(Array.from({ length: DRAFT_LIMIT + 5 }, (_, i) => [`ch:c_${i}`, { text: `t${i}`, attached: [], at: i }]));
  pruneDrafts(many);
  t.ok(`上限（${DRAFT_LIMIT} 件）を超えたら古い方から捨てる`, many.size === DRAFT_LIMIT && !many.has('ch:c_0') && many.has(`ch:c_${DRAFT_LIMIT + 4}`));
  t.ok('持ち主の key: 流れはチャンネルごと・スレッドはスレッドごと', feedDraftKey('c_a') === 'ch:c_a' && threadDraftKey('c_a', 'p_1') === 'th:c_a:p_1');

  // ---- 添付つきの投稿の描き方（本文の印の位置に、画像は縮小・ほかは札。Chats の自分の発言と同じ部品）
  const md = (s) => `<p>${s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`;
  const img = { path: 'C:\\up\\a.png', name: 'a.png', kind: 'image', mime: 'image/png', size: 4, origin: 'device' };
  const file = { path: '/up/b.txt', name: 'b.txt', kind: 'file', mime: 'text/plain', size: 3, origin: 'host' };
  const html = attachedBodyHtml('見て\n[添付] C:\\up\\a.png\n続き\n[添付] /up/b.txt', [img, file], md);
  t.ok('印の位置に添付が入る（本文 → 画像 → 本文 → 札の順）', html.indexOf('見て') < html.indexOf('msg-att-img') && html.indexOf('msg-att-img') < html.indexOf('続き') && html.indexOf('続き') < html.indexOf('msg-att-file'), html);
  t.ok('画像はホストが配る /local-file で（パスは URL に入れ、本文の字としては出さない）。札は押すと右パネル（data-file-path）', html.includes('/local-file?path=C%3A%5Cup%5Ca.png') && html.includes('data-file-path="/up/b.txt"') && !html.includes('[添付]'));
  const trailing = attachedBodyHtml('印の無い本文', [file], md);
  t.ok('印の無い添付は本文の後ろに並ぶ', trailing.indexOf('印の無い本文') < trailing.indexOf('msg-att-file'));
  const fenced = attachedBodyHtml('```\n[添付] /up/b.txt\n```', [file], md);
  t.ok('コードブロックの中の印は置き換えない（添付は後ろに並ぶ）', fenced.indexOf('[添付] /up/b.txt') >= 0 && fenced.indexOf('[添付] /up/b.txt') < fenced.indexOf('msg-att-file'));
  t.ok('一致しない印は本文のまま残す（消さない）', attachedBodyHtml('[添付] /elsewhere.txt', [file], md).includes('[添付] /elsewhere.txt'));

  // ---- 投稿の本文の画像を押す
  const dom = new JSDOM(`<link rel="stylesheet" href="${new URL('../../web/style.css', import.meta.url)}"><div class="ch-log"><div class="post-body"><p><img class="md-img" src="/local-file?path=x" alt="図" data-file-path="D:/work/logo.png"></p><figure><button class="msg-att-zoom"><img src="/att.png" alt="添付" data-file-path="D:/work/att.png"></button></figure><a class="md-link" href="#linked"><img class="md-img" src="/linked.png" alt="リンク画像"></a></div></div>`, { url: 'http://127.0.0.1/', resources: 'usable' });
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  const log = dom.window.document.querySelector('.ch-log');
  const calls = [];
  wireAttachmentZoom(log, { openImage: (...args) => calls.push(args) });
  const mdImg = dom.window.document.querySelector('.md-img');
  mdImg.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('Channels の投稿の本文の画像を押すと openImage が呼ばれる', calls.length === 1 && calls[0][0] === mdImg.src && calls[0][1] === '図' && calls[0][2] === 'D:/work/logo.png' && calls[0][3] === mdImg, JSON.stringify(calls.map((c) => c.slice(0, 3))));
  dom.window.document.querySelector('.msg-att-zoom img').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('添付の画像も今までどおり openImage が呼ばれる', calls.length === 2 && calls[1][1] === '添付' && calls[1][2] === 'D:/work/att.png');
  const linkedImg = dom.window.document.querySelector('a .md-img');
  t.ok('本文の画像は拡大、リンク内の画像はリンクのカーソルになる',
    dom.window.getComputedStyle(mdImg).cursor === 'zoom-in' && dom.window.getComputedStyle(linkedImg).cursor === 'pointer');
  linkedImg.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('リンクの中の画像の扱いは Chats の今の動きに合わせる', calls.length === 3 && calls[2][3] === linkedImg);

  dom.window.close();

  await withChannel(async ({ composers, calls, feed, pane, host }) => {
    for (const [index, { view }] of composers.entries()) {
      const text = index ? '返信' : '投稿';
      view.input.value = text;
      view.attach.restore([file]);
      view.saveDraft();
      if (index) {
        host.viewHostId = () => 'bbbbbbbbbbbbbbbbbbbbbbbbbb';
        await pane.openThread('c1', 'P');
        t.ok('同じ ID のスレッドでも別のホストには返信の下書きと添付を出さない', !view.input.value && !view.attach.items.length);
        host.viewHostId = () => null;
        await pane.openThread('c1', 'P');
        t.ok('元のホストに戻ると返信の下書きと添付が戻る', view.input.value.includes(text) && view.attach.items[0]?.path === file.path);
        await pane.openThread('c1', 'other');
        t.ok(text + 'の下書きと添付を別の場所に出さない', !view.input.value && !view.attach.items.length);
        await pane.openThread('c1', 'P');
      } else {
        await feed.show({ kind: 'channel', id: 'other' });
        t.ok(text + 'の下書きと添付を別の場所に出さない', !view.input.value && !view.attach.items.length);
        await feed.show({ kind: 'channel', id: 'c1' });
      }
      t.ok(text + 'の下書きと添付が戻る', view.input.value.includes(text) && view.attach.items[0]?.path === file.path);
      const enter = modifiers => view.input.dispatchEvent(new window.KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true, ...modifiers,
      }));
      enter({});
      t.ok(text + 'は Enter だけでは送らない', calls.filter(c => c.op === 'channels.post').length === index);
      enter(index ? { metaKey: true } : { ctrlKey: true });
      await new Promise(resolve => setImmediate(resolve));
      const sent = calls.filter(c => c.op === 'channels.post')[index]?.args;
      t.ok(text + 'の本文と添付を元の場所へ送る', sent?.channelId === 'c1' && sent.threadId === (index ? 'P' : undefined)
        && sent.text.includes(text) && sent.attachments?.[0]?.path === file.path, JSON.stringify(sent));
    }
  });

  const schedule = { kind: 'post', channelId: 'c1', id: 'planned', threadId: 'P', at: Date.now() + 60000, args: { prompt: '予約した返信' } };
  await withChannel(async ({ composers, calls, pane }) => {
    for (const [index, { options }] of composers.entries()) {
      await options.onSend({ text: '予約', at: schedule.at });
      const sent = calls.filter(c => c.op === 'channels.schedulePost')[index]?.args;
      t.ok('予約先と添付の保存先は開いている場所に合わせる', sent?.channelId === 'c1'
        && sent.threadId === (index ? 'P' : undefined) && sent.at === schedule.at && options.bucket() === 'c1');
      t.ok('履歴から呼び戻すのは人の投稿だけ', options.recall().map(p => p.id).join() === 'P');
    }
    for (const key of ['sendNow', 'rowCancel', 'rowEdit']) {
      schedule.id = key;
      pane.schedulesChanged();
      const rows = composers[1].view.el.querySelectorAll('[data-schedule-id]');
      t.ok('このスレッドの予約だけを表示する', rows.length === 1 && rows[0].dataset.scheduleId === key);
      const button = [...rows[0].querySelectorAll('button')].find(b => b.textContent === tr('ui:schedule.' + key));
      button.click();
      await new Promise(resolve => setImmediate(resolve));
      const op = key === 'sendNow' ? 'sessions.sendScheduledNow' : 'sessions.cancelSchedule';
      t.ok(button.textContent + 'は選んだ予約に作用する', calls.at(-1)?.op === op && calls.at(-1).args.id === key);
      if (key === 'rowCancel') t.ok('取消では本文を入力欄に戻さない', !composers[1].view.input.value);
    }
    t.ok('編集で本文が戻る', composers[1].view.input.value.includes(schedule.args.prompt));
  }, { services: {
    schedules: () => [schedule, { ...schedule, id: 'other', threadId: 'Q' }],
    renderOutbox,
  }, posts: [{ id: 'P', channelId: 'c1', author: { kind: 'human' }, text: '本文', at: 1 },
    { id: 'b', threadId: 'P', channelId: 'c1', author: { kind: 'bot', id: 'owl' }, text: '返答', at: 2 }] });

}
