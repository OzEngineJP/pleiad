// チャンネル・スレッドの入力欄を Chats の入力欄に揃えた部分の、画面を持たない判定:
// 送る本文（文中の添付の印・文末に付く添付・順番）・書きかけの保存の形と上限・添付つきの投稿の本文の描き方・配線。
// 画面の打鍵（貼り付け・ドロップ・一覧・下書きの復元・スレッド）は tests/browser/channels-composer.cjs（実ブラウザー）。
import { existsSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { attachedKey, orderAttachments, composeBody, parseDrafts, pruneDrafts, serializeDrafts, DRAFT_LIMIT, feedDraftKey, threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { attachedBodyHtml, wireAttachmentZoom } from '../../web/channels/post.mjs';

export const name = 'channels-composer-ui';
export const title = 'チャンネルの入力欄（Chats に揃えた分）: 送る本文と添付の印・書きかけの保存・添付つきの投稿の描き方・配線';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

export default function (t) {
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
  const dom = new JSDOM(`<div class="ch-log"><div class="post-body"><p><img class="md-img" src="/local-file?path=x" alt="図" data-file-path="D:/work/logo.png"></p><figure><button class="msg-att-zoom"><img src="/att.png" alt="添付" data-file-path="D:/work/att.png"></button></figure><a class="md-link" href="#linked"><img class="md-img" src="/linked.png" alt="リンク画像"></a></div></div>`, { url: 'http://127.0.0.1/' });
  const log = dom.window.document.querySelector('.ch-log');
  const calls = [];
  wireAttachmentZoom(log, { openImage: (...args) => calls.push(args) });
  const mdImg = dom.window.document.querySelector('.md-img');
  mdImg.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('Channels の投稿の本文の画像を押すと openImage が呼ばれる', calls.length === 1 && calls[0][0] === mdImg.src && calls[0][1] === '図' && calls[0][2] === 'D:/work/logo.png' && calls[0][3] === mdImg, JSON.stringify(calls.map((c) => c.slice(0, 3))));
  dom.window.document.querySelector('.msg-att-zoom img').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('添付の画像も今までどおり openImage が呼ばれる', calls.length === 2 && calls[1][1] === '添付' && calls[1][2] === 'D:/work/att.png');
  const linkedImg = dom.window.document.querySelector('a .md-img');
  linkedImg.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  t.ok('リンクの中の画像の扱いは Chats の今の動きに合わせる', calls.length === 3 && calls[2][3] === linkedImg);

  // ---- 配線（文字列で）
  const composer = read('web/composer/composer.mjs') + read('web/ui/channels/ChannelComposer.tsx'), feed = read('web/channels/feed.mjs'), thread = read('web/channels/thread.mjs'), channelsIndex = read('web/channels/index.mjs'), att = read('web/channels/ch-attachments.mjs') + read('web/composer/attachments.mjs');
  t.ok('流れもスレッドも同じ入力欄の部品（createThreadComposer）。流れだけの自前の欄は無い', /prefix: 'chFeed'/.test(feed) && /createThreadComposer/.test(feed) && /createThreadComposer/.test(thread) && !existsSync(new URL('../../web/channels/ch-composer.mjs', import.meta.url)));
  t.ok('字の欄は Chats と同じ編集欄。送信は Ctrl/⌘+Enter（Enter は改行）。伸びる上限は composer-layout の promptMaxHeight', /createMarkdownEditor\(prompt/.test(composer) && /e\.key === 'Enter' && \(e\.ctrlKey \|\| e\.metaKey\)/.test(composer) && /promptMaxHeight\(/.test(composer));
  t.ok('流れの入力欄にはチップ（モデル・エフォート・承認モード）を出さない（走る会話を渡さない）', !/\bsession: |sessionOf: /.test(feed) && !/composer-controls|renderModel|renderMode|effortChip|modelChip/.test(att));
  t.ok('流れにも予約送信（channels.schedulePost）と ↑ の呼び出し。スレッドにも ↑ の呼び出し', /'channels\.schedulePost', \{ channelId, text, at, clientId/.test(feed) && /schedules: \(\) =>/.test(feed) && /recall: \(\) =>/.test(feed) && /recall: \(\) =>/.test(thread));
  t.ok('添付は断片の送り手（attach-upload）・札の描き方を Chats と共有する。入力欄の一覧の面は無い', /from '\.\.\/attach-upload\.mjs'/.test(att) && !/attachment-list\.mjs/.test(att) && /placeTail\(\)/.test(composer) && /createMarkdownEditor/.test(composer) && /import \{[^}]*attachedBodyHtml[^}]*\} from '\.\.\/user-message\.mjs'/.test(read('web/channels/post.mjs')));
  t.ok('流れもスレッドも、投稿は channels.post の attachments で送る（新しい WS コマンドは足さない）', /'channels\.post', \{ channelId, text, \.\.\.\(attachments\?\.length \? \{ attachments \} : \{\}\)/.test(feed)
    && /text, \.\.\.\(attachments\?\.length \? \{ attachments \} : \{\}\)/.test(thread) && !/attach(Start|Chunk|Finish)/.test(feed + thread));
  t.ok('書きかけは持ち主（チャンネル・スレッド）ごと。開くと切り替わり、閉じると残して空に戻す', /setDraftKey\(feedDraftKey\(view\.id\)\)/.test(feed) && /setDraftKey\(threadDraftKey\(channelId, threadId\)\)/.test(thread) && /composer\.setDraftKey\(null\)/.test(thread));
  t.ok('流れもスレッドも、板にファイルを落とせる（落とした先がその入力欄）', /composer\.bindDropZone\(root\)/.test(feed) && /composer\.bindDropZone\(root\)/.test(thread));
  t.ok('Channels と添付の配線: host に whenOnline・openImage を渡す。Chats の受け口は Channels の画面に落としたファイルを取らない', /whenOnline,/.test(channelsIndex) && /openImage: \(src, caption, path, origin\) => (?:ports\.)?openLightbox/.test(channelsIndex) && /closest\?\.\("#channelsView"\)/.test(read('web/composer/chat-attachments.mjs')));
  const openImageLine = channelsIndex.match(/openImage: \(src, caption, path, origin\)[^\n]*/)?.[0] ?? '';
  t.ok('openImage は mountClientChannels から見えない setupChannels 内の viewHostId を参照せず、画像のホストを channelsUi.mediaHost から読む（参照すれば手元でも ReferenceError）',
    /channelsUi\.mediaHost\(\)/.test(openImageLine) && !/viewHostId/.test(openImageLine), openImageLine);
  const chatAttach = read('web/composer/chat-attachments.mjs'), post = read('web/channels/post.mjs'), css = read('web/style.css');
  t.ok('画像を拡大する判定とクリックの受け口は Chats と Channels で共有する', /from '\.\.\/image-zoom\.mjs'/.test(chatAttach) && /from '\.\.\/image-zoom\.mjs'/.test(post) && /wireImageZoom\(ports\.log, openImage\)/.test(chatAttach) && /wireImageZoom\(ports\.\$\("workBody"\), openImage\)/.test(chatAttach) && /wireImageZoom\(log/.test(post));
  t.ok('拡大できる本文画像には zoom-in、リンクの中の画像にはリンクのカーソル', /:is\(#log,#workBody,\.ch-log,\.th-log\) \.md-img\{cursor:zoom-in\}/.test(css) && /:is\(#log,#workBody,\.ch-log,\.th-log\) a \.md-img\{cursor:pointer\}/.test(css));
  t.ok('置き場の分け先はチャンネル（uploads/<チャンネルの id>/）。会話の id は使わない', /const bucketOf = \(u\) => \(bucket \? u\.bucket : u\.owner\)/.test(att) && /sessionId: bucketOf\(u\)/.test(att) && /bucket: \(\) => S\.id/.test(feed) && /bucket: \(\) => S\.channelId/.test(thread));
}
