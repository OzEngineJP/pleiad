// スレッドの作業ログ（web/channels/thread-tools.mjs の createToolSource）が、走っている bot の会話を 2.5 秒ごとに全部読み直さないこと。
// サーバーの切り方（web/history-sync.mjs の serveHistory。core/server.mjs の loadSession と同じ関数）を相手にして、
// 2 回目からの読みが続き・末尾の窓だけで済み、それでも作業ログ（ターンごとの道具の行）が全部読んだときと同じになるかを見る。
import { createToolSource, turnWindows, logInWindow, signatureOf } from '../../web/channels/thread-tools.mjs';
import { serveHistory, WINDOW_MESSAGES, WINDOW_BYTES } from '../../web/history-sync.mjs';

export const name = 'thread-tool-reads';
export const title = 'スレッドの作業ログ: 走っている bot の会話は続き・末尾の窓だけを読み、古いターン・長いターンの道具の行は全部読んだときと同じ';

const RESULT = 'x'.repeat(3000);   // 結果の大きい道具（窓の容量 WINDOW_BYTES を数十件で超える）

/** 会話の写し。turns は保存済みのターン、live は走っているターン（畳んだ発言は live: true の印付き） */
function conversation() {
  const messages = [];
  let seq = 0;
  const at = (n) => 1_000_000 + n * 1000;
  const user = (t) => messages.push({ uuid: `u${seq++}`, role: 'user', at: at(t), text: `頼み ${t}` });
  const tool = (t, live = false) => messages.push({
    uuid: `a${seq++}`, role: 'assistant', at: at(t), text: '',
    toolCalls: [{ id: `c${seq}`, name: 'Bash', input: { command: `step ${seq}` }, result: { text: RESULT } }],
    ...(live ? { live: true } : {}),
  });
  // ターンが終わる: 畳んだ発言を保存済みの形（live の印が無い、別のオブジェクト）に置き換える。サーバーは読むたびに新しい発言を作るので、
  // 同じオブジェクトを書き換えない（署名 messageSig はオブジェクトごとに覚えている）
  const settle = () => messages.splice(0, messages.length, ...messages.map(({ live, ...m }) => m));
  return { messages, at, user, tool, settle };
}

/** loadSession の代わり: 今の会話を serveHistory で切って、JSON を通した形で返す。頼みと応答の大きさを残す */
function fakeServer(conv) {
  const reads = [];
  const loadToolSession = async (sessionId, args = {}) => {
    const body = { messages: conv.messages, presents: [], stream: { events: [] } };
    const reply = JSON.parse(JSON.stringify(serveHistory(body, { sessionId, live: true, lazy: true, ...args })));
    reads.push({ args, served: reply.messages.length, chars: JSON.stringify(reply.messages).length, from: reply.from ?? null, base: reply.base ?? null });
    return reply;
  };
  return { reads, loadToolSession };
}

/** 投稿ごとの作業ログの姿（道具の行の並び）。全部読んだ履歴と比べる */
const logsOf = (messages, posts) => {
  const windows = turnWindows(posts);
  return posts.filter((p) => windows.has(p.id)).map((p) => logInWindow(messages, windows.get(p.id), p.text)
    .map((i) => (i.kind === 'calls' ? signatureOf(i.calls) : `t:${i.text}`)).join('/'));
};

export default async function (t) {
  const conv = conversation();
  const post = (id, n) => ({ id, threadId: 'p_root', author: { kind: 'bot', botId: 'b' }, text: '', at: conv.at(n), turn: { botId: 'b', sessionId: 's' } });
  // 古いターン 2 つ（それぞれ窓より長い 80 件の道具）
  conv.user(0); for (let i = 1; i <= 80; i++) conv.tool(i);
  conv.user(100); for (let i = 101; i <= 180; i++) conv.tool(i);
  const posts = [{ id: 'p_root', threadId: null, author: { kind: 'human' }, text: '根', at: conv.at(-1) }, post('p1', 0), post('p2', 100)];
  const server = fakeServer(conv);
  const tools = createToolSource({ loadToolSession: server.loadToolSession });

  await tools.refresh('s', { force: true });
  t.ok('最初の 1 回は全部を読む（古いターンの作業ログ・件数にも要る）', server.reads.length === 1 && server.reads[0].args.tail === undefined
    && server.reads[0].served === conv.messages.length);

  // 走っているターン: 1 回の更新ごとに 3 件ずつ増え、全部で窓より長い 90 件の道具になる
  conv.user(200);
  posts.push(post('p3', 200));
  let n = 201;
  const after = [];
  for (let step = 0; step < 30; step++) {
    for (let k = 0; k < 3; k++) conv.tool(n++, true);
    await tools.refresh('s', { force: true });
    after.push(server.reads.at(-1));
  }
  t.ok('2 回目からは末尾の窓の指定（tail・tailBytes）を付けて頼む', after.every((r) => r.args.tail === WINDOW_MESSAGES && r.args.tailBytes === WINDOW_BYTES));
  t.ok('走っている間の 1 回の読みは続きだけ（増えた分と取り直す末尾の 2 件。最初はターンを始めた人の発言も）で、全部を読み直さない',
    after.every((r) => r.from !== null && r.served <= 6) && server.reads.length === 31);
  const full = conv.messages;
  t.ok('走っているターンの道具が窓（50 件）より多くなっても、ターンの頭から全部が作業ログに残る',
    logsOf(tools.messagesOf('s'), posts).join('\n') === logsOf(full, posts).join('\n')
    && logInWindow(tools.messagesOf('s'), turnWindows(posts).get('p3')).reduce((c, i) => c + (i.calls?.length ?? 0), 0) === 90);
  t.ok('古いターンの作業ログ（それぞれ 80 件）も、更新を重ねた後に欠けない',
    logInWindow(tools.messagesOf('s'), turnWindows(posts).get('p1')).reduce((c, i) => c + (i.calls?.length ?? 0), 0) === 80
    && logInWindow(tools.messagesOf('s'), turnWindows(posts).get('p2')).reduce((c, i) => c + (i.calls?.length ?? 0), 0) === 80);

  // 2 回の更新の間に窓より多く増えた（一度に大量の道具）: サーバーは窓を返す。持っている分に届かないので、窓を外して続きだけを頼む
  for (let k = 0; k < 120; k++) conv.tool(n++, true);
  await tools.refresh('s', { force: true });
  const [burst, rest] = server.reads.slice(31);
  t.ok('続きが窓に収まらないときの最初の応答は、窓の大きさまで（全部ではない）', server.reads.length === 33 && burst.from === null && burst.base > 0
    && burst.served <= WINDOW_MESSAGES + 20 && burst.chars <= 2 * WINDOW_BYTES);
  t.ok('窓が届かない分は、続きだけを窓の指定なしで頼む（増えた 120 件と末尾の 2 件。全部は読まない）',
    rest.args.tail === undefined && rest.from !== null && rest.served === 122);
  t.ok('つないだ作業ログは全部読んだときと同じ', logsOf(tools.messagesOf('s'), posts).join('\n') === logsOf(conv.messages, posts).join('\n'));

  // ターンが終わる: 畳んだ発言（live）が保存済みの形に置き換わる。窓の手前に置き換わった発言があるので、1 回だけ全部を読み直す
  conv.settle();
  const before = server.reads.length;
  await tools.refresh('s', { force: true });
  const reread = server.reads.slice(before);
  t.ok('ターンが終わって、窓の手前の発言が保存済みの形に替わったら、全部を 1 回読み直して合わせる',
    reread.length === 2 && reread[1].args.tail === undefined
    && tools.messagesOf('s').every((m) => !m.live) && logsOf(tools.messagesOf('s'), posts).join('\n') === logsOf(conv.messages, posts).join('\n'));
  await tools.refresh('s', { force: true });
  t.ok('読み直した後は、また続きだけを読む', server.reads.at(-1).from !== null && server.reads.at(-1).served <= 2);

  // 窓に収まる短いターンが終わる: 替わった発言は窓の中だけなので、窓の応答を持っている分につなぎ、全部は読まない
  conv.user(600);
  posts.push(post('p4', 600));
  for (let i = 601; i <= 605; i++) conv.tool(i, true);
  await tools.refresh('s', { force: true });
  conv.settle();
  const shortEnd = server.reads.length;
  await tools.refresh('s', { force: true });
  const endRead = server.reads.slice(shortEnd);
  t.ok('短いターンが終わったときは、窓の応答 1 回で保存済みの形に替わる（全部を読み直さない）',
    endRead.length === 1 && endRead[0].base > 0 && endRead[0].served <= WINDOW_MESSAGES + 20
    && tools.messagesOf('s').every((m) => !m.live) && logsOf(tools.messagesOf('s'), posts).join('\n') === logsOf(conv.messages, posts).join('\n'));

  // 手前の発言が書き換わった（圧縮・編集）: 続きの照合が合わず、窓の頭も合わないので全部を読み直す
  conv.messages.splice(0, 40, { uuid: 'compact', role: 'user', at: conv.at(0), text: '要約' });
  await tools.refresh('s', { force: true });
  t.ok('手前が書き換わったら、古い履歴を使い回さずに読み直す', server.reads.at(-1).args.tail === undefined
    && tools.messagesOf('s').length === conv.messages.length && tools.messagesOf('s')[0].uuid === 'compact');

  // スレッドを替えた（forget）後に返ってきた読みは、新しい持ち分に混ぜない
  let release;
  const slow = createToolSource({ loadToolSession: () => new Promise((r) => { release = r; }) });
  const pending = slow.refresh('s', { force: true });
  slow.forget();
  release({ messages: [{ role: 'assistant', at: 1, toolCalls: [] }], presents: [] });
  await pending;
  t.ok('読んでいる間にスレッドを替えたら、古い読みを持たない', slow.messagesOf('s') === null);
}
