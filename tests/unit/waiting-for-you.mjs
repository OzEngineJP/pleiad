// 入力欄の上の「あなた待ち」の 1 つの元（サーバーの開いた待ちの一覧）と、その決まり。
// サーバー: 待ちの行の形（wait: ask・place・askedIn・source・outcome・answeredIn）・notifications.waits / dismiss・文字の質問の決着
//   （同じ場所で人が発言・リンクを含む発言・「答えずに外す」・後の項目が始まる。承認・フォームはカードで答えたときだけ）・走っている間は載せない・
//   決着させたら ToDo の返事待ちも外す（双方向）。画面: 写し（open-waits）・場所で分ける・リンクの鍵・答える（リンクを入れる・カードへ）・外す。
// 前の作り（ベルだけが待ちを集める・文字の質問は時間や場所で消えない）に戻すと落ちる。保存は一時のデータ置き場、会話・チャンネルは身代わり。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNotifications, inboxForRecipient, waitPlaceId } from '../../core/notifications.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { notificationOps } from '../../core/ops/notifications.mjs';
import { createOpenWaits } from '../../web/ui/data/open-waits.mjs';
import { textWaitSessions } from '../../web/work-status.mjs';
import { configureMessageRefs, messageLink, parseMessageLink } from '../../web/message-refs.mjs';
import {
  configureWaitsHub, waitsSnapshot, subscribeWaits, placesChanged, registerWaitsHost, registerRefPreview, waitsAt, plainKey, askedTarget, placeTarget, linkKeysIn, textWaitOfKey,
  answer, answerTodo, quickReply, dismiss, openDetail, closeDetail, openRefDetail,
} from '../../web/ui/composer/waits-hub.mjs';
import { askMarks } from '../../web/ui/composer/ask-marks.mjs';
import { paintAskMarks as paintMarks } from '../../web/md-decorations.mjs';
import { JSDOM } from 'jsdom';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { app, clientEvents } from '../lib/client-events.mjs';

const OWN = 'ownhostownhostownhoqgp5zic';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt'; // 別のホストの実 ID（/^[a-z2-7]{26}$/）

export const name = 'waiting-for-you';
export const title = 'あなた待ち: サーバーの開いた待ちの一覧が 1 つの元・文字の質問の決着（発言・リンク・外す・後の項目）・入力欄の上の一覧の操作';

const ORIGIN = 'http://127.0.0.1:7777';
const settleTick = () => new Promise((resolve) => setImmediate(resolve));
// サーバーの ops に渡す形（core/server.mjs: 外す口を足した受信箱を、メンバーなら inboxForRecipient で包む）
const inboxForOpsLike = (inbox, uid) => inboxForRecipient({ ...inbox, dismiss: async () => true }, uid);

export default async function (t) {
  try {
    await run(t);
  } finally {
    configureMessageRefs({ linkHost: () => null });
  }
}

async function run(t) {
  setOwnHostSource(() => OWN);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'waiting-for-you-'));
  const inbox = createNotifications({ dataDir: dir });
  try {
    // ---- サーバー: 行の形
    const sessions = {
      chat: {}, other: {},
      bot: { bot: { botId: 'b_kit', kind: 'thread', channelId: 'c_dev', threadId: 'p_root' } },
      dmBot: { bot: { botId: 'b_kit', kind: 'thread', channelId: 'd_kit', threadId: null } },
    };
    sessions.oldBot = sessions.bot;
    const busy = new Set();
    const cleared = [];
    let linked = true;
    const channels = {
      get: async ({ channelId }) => (channelId === 'd_kit' ? { id: channelId, kind: 'dm' } : { id: channelId, kind: 'channel', name: 'dev' }),
      getPost: async ({ postId }) => ({ id: postId, text: '根' }),
      read: async ({ channelId }) => ({ posts: linked && channelId === 'c_dev' ? [
        { id: 'p_first', author: { botId: 'b_kit' } },
        { id: 'p_ask', turn: { sessionId: 'bot', botId: 'b_kit' } },
        { id: 'p_deleted', author: { botId: 'b_kit' }, deletedAt: 1 },
        { id: 'p_other', author: { botId: 'b_other' } },
      ] : [] }),
    };
    const sources = createNotificationSources({
      inbox, store: { get: async (id) => sessions[id] ?? {} }, channels: () => channels, bots: () => ({ get: async () => ({ name: 'Kit' }) }),
      isBusy: (id) => busy.has(id), lastUuid: (id) => (!linked ? null : id === 'chat' ? 'u-ask' : id === 'other' ? 'u-other' : null),
      clearTodoWaits: async (refs) => { cleared.push(...refs.map((r) => r.id)); },
    });
    const flush = () => sources.humanSaid({ place: 'nowhere' });
    const rowOf = (pred) => inbox.waits().items.find(pred) ?? null;

    await sources.permissionOpened({ id: 'card-1', sessionId: 'chat', kind: 'tool' });
    const approval = rowOf((r) => r.wait.source.card === 'card-1');
    t.ok('承認の待ち: wait は ask approval・場所（会話 s/<id>）・元のカード', approval && approval.wait.ask === 'approval'
      && approval.wait.place.kind === 'chat' && approval.wait.place.id === 's/chat' && approval.wait.resolvedAt === undefined, JSON.stringify(approval?.wait));
    await sources.permissionOpened({ id: 'card-q', sessionId: 'bot', kind: 'question' });
    const form = rowOf((r) => r.wait.source.card === 'card-q');
    t.ok('質問のカードは ask form。bot のスレッドの場所は c/<チャンネル>/<スレッド>（kind thread）', form?.wait.ask === 'form'
      && form.wait.place.kind === 'thread' && form.wait.place.id === 'c/c_dev/p_root', JSON.stringify(form?.wait));
    t.ok('waitPlaceId: 投稿一覧（スレッドなし）は c/<チャンネル>/', waitPlaceId({ channelId: 'c1' }) === 'c/c1/' && waitPlaceId({ sessionId: 's1' }) === 's/s1');

    // ---- 文字の質問: 走っている間は載せない。止まったら載せ、askedIn は止まったターンの最後の AI の発言
    const w = (id, sessionId, over = {}) => ({ scope: { kind: 'session', id: sessionId }, id, title: `質問 ${id}`, text: '', sessionIds: [sessionId], waitingAt: 1, ...over });
    busy.add('chat');
    await sources.todoWaits([w('todo_a', 'chat')]);
    t.ok('走っている会話の返事待ちは、まだ載せない（AI が止まった時点で出す）', !rowOf((r) => r.wait.ask === 'text'));
    busy.delete('chat');
    await sources.todoWaits([w('todo_a', 'chat')]);
    const text = rowOf((r) => r.wait.ask === 'text');
    t.ok('止まったら文字の質問（ask text）。askedIn は最後の AI の発言、元は ToDo の項目', text && text.wait.askedIn === 's/chat/u-ask'
      && text.wait.source.todo?.id === 'todo_a' && text.wait.source.todo.scope?.id === 'chat' && text.wait.place.id === 's/chat', JSON.stringify(text?.wait));
    t.ok('waits の waiting は items の数で、counts の waiting と同じ', inbox.waits().waiting === inbox.waits().items.length && inbox.waits().waiting === inbox.counts().waiting);
    // 共有ホストのメンバー（inboxForRecipient）: オーナーの待ちは見えず、外せない。uid が分からなければ空
    const member = inboxForOpsLike(inbox, 'u_member_1');
    const nobody = inboxForOpsLike(inbox, '');
    t.ok('メンバーの受信箱の waits・settled はその人宛ての行だけ（オーナーの待ちは出さない）', member.waits().items.length === 0 && member.waits().waiting === 0
      && member.settled([text.id]).length === 0 && nobody.waits().items.length === 0 && inbox.waits().items.length > 0);
    t.ok('メンバーはオーナーの待ちを「答えずに外す」できない', (await member.dismiss(text.id)) === false && (await nobody.dismiss(text.id)) === false
      && inbox.waits().items.some((r) => r.id === text.id));

    // 同じ場所で人が発言 → リンクが無くても答えた。承認のカードは残る
    const n = await sources.humanSaid({ place: 's/chat', text: 'はい、進めてください', answeredIn: 's/chat/m-1' });
    const doneText = inbox.settled([text.id])[0];
    t.ok('同じ場所で人が発言すると、リンクが無くても文字の質問は回答済み（answeredIn は送った発言）', n === 1 && doneText?.wait.outcome === 'answered'
      && doneText.wait.answeredIn === 's/chat/m-1' && !rowOf((r) => r.id === text.id), JSON.stringify(doneText?.wait));
    t.ok('答えたら ToDo の項目の返事待ちも外す（双方向）', cleared.includes('todo_a'));
    t.ok('承認のカードは発言では消えない（カードで答えたときだけ）', Boolean(rowOf((r) => r.id === approval.id)));
    await sources.todoWaits([w('todo_a', 'chat')]);
    t.ok('答えた後、ToDo の返事待ちが同じ時刻のまま残っていても載せ直さない', !rowOf((r) => r.wait.ask === 'text'));
    await sources.todoWaits([w('todo_a', 'chat', { waitingAt: 2 })]);
    t.ok('もう一度返事待ちにされれば（時刻が変わる）新しい行を載せる', Boolean(rowOf((r) => r.wait.ask === 'text' && r.wait.source.todo.id === 'todo_a')));

    // ほかの場所から、質問した発言のリンクを含めて送る → 答えた。リンクの無い発言は答えにならない
    await sources.todoWaits([w('todo_a', 'chat', { waitingAt: 2 }), w('todo_b', 'other')]);
    const textB = rowOf((r) => r.wait.source.todo?.id === 'todo_b');
    await sources.humanSaid({ place: 's/third', text: 'まったく別の話' });
    t.ok('ほかの場所の、リンクの無い発言では消えない', Boolean(rowOf((r) => r.id === textB?.id)));
    const link = `${ORIGIN}/#pleiad/chats/other?msg=u-other`;
    await sources.humanSaid({ place: 's/third', text: `これについて ${link}。`, answeredIn: 's/third/m-9' });
    t.ok('質問した発言のリンクを含む発言を送ると、ほかの場所からでも回答済み', inbox.settled([textB.id])[0]?.wait.outcome === 'answered'
      && inbox.settled([textB.id])[0].wait.answeredIn === 's/third/m-9');
    await sources.todoWaits([w('todo_a', 'chat', { waitingAt: 2 }), w('todo_host', 'other')]);
    const textHost = rowOf((r) => r.wait.source.todo?.id === 'todo_host');
    const hostedLink = `${ORIGIN}/?host=${HOST_B}#pleiad/chats/other?msg=u-other`;
    await sources.humanSaid({ place: 's/third', text: `host 付きでも ${hostedLink}`, answeredIn: 's/third/m-10' });
    t.ok('host 付きのリンクでも同じ発言とみなして回答済み', inbox.settled([textHost.id])[0]?.wait.outcome === 'answered'
      && inbox.settled([textHost.id])[0].wait.answeredIn === 's/third/m-10');

    // 「答えずに外す」: 文字の質問だけ
    const textA = rowOf((r) => r.wait.source.todo?.id === 'todo_a');
    t.ok('「答えずに外す」は承認・フォームのカードには効かない', (await sources.dismiss(approval.id)) === false && (await sources.dismiss(form.id)) === false && Boolean(rowOf((r) => r.id === approval.id)));
    t.ok('「答えずに外す」で文字の質問は dismissed。返事待ちも外す', (await sources.dismiss(textA.id)) === true && inbox.settled([textA.id])[0]?.wait.outcome === 'dismissed');
    t.ok('外したものをもう一度外しても false', (await sources.dismiss(textA.id)) === false);

    // 後の項目が始まった → 取り消し。行の無い項目も返事待ちを外す
    await sources.todoWaits([w('todo_c', 'chat', { waitingAt: 3 })]);
    const textC = rowOf((r) => r.wait.source.todo?.id === 'todo_c');
    cleared.length = 0;
    const released = await sources.releaseTodos([{ scope: { kind: 'session', id: 'chat' }, id: 'todo_c' }, { scope: { kind: 'session', id: 'chat' }, id: 'todo_none' }], 'cancelled');
    t.ok('後の項目が始まると cancelled（◇ 取り消し）。行の無い項目の返事待ちも外す', released === 1 && inbox.settled([textC.id])[0]?.wait.outcome === 'cancelled'
      && cleared.includes('todo_c') && cleared.includes('todo_none'));

    // スレッドの先頭の会話には投稿がなく、次の会話で同じ bot が質問した
    const threadWait = (id) => w(id, 'oldBot', { scope: { kind: 'thread', id: 'b_kit:p_root' }, sessionIds: ['oldBot', 'bot'] });
    const existing = threadWait('todo_existing');
    linked = false;
    await sources.todoWaits([existing]);
    const pending = rowOf((r) => r.wait.source.todo?.id === existing.id);
    t.ok('投稿を取得できない間は質問のリンクがない', pending && !pending.wait.askedIn);
    linked = true;
    const fresh = threadWait('todo_fresh');
    await sources.todoWaits([existing, fresh]);
    t.ok('会話が替わっても新しい行は同じ bot の最後の投稿を指す', rowOf((r) => r.wait.source.todo?.id === fresh.id)?.wait.askedIn === 'c/c_dev/p_root/p_ask');
    t.ok('集め直すと既存の行にも同じ bot の最後の投稿が入る', rowOf((r) => r.id === pending.id)?.wait.askedIn === 'c/c_dev/p_root/p_ask');

    // bot のスレッドの文字の質問は人の投稿（足しただけ）で答えた
    await sources.todoWaits([w('todo_t', 'bot', { scope: { kind: 'bot', id: 'b_kit' } })]);
    const textT = rowOf((r) => r.wait.source.todo?.id === 'todo_t');
    t.ok('bot のスレッドの文字の質問の askedIn は返事の投稿（c/<チャンネル>/<スレッド>/<投稿>）', textT?.wait.askedIn === 'c/c_dev/p_root/p_ask' && textT.wait.place.id === 'c/c_dev/p_root', JSON.stringify(textT?.wait));
    await sources.observe({ type: 'channelPost', op: 'edit', post: { id: 'p_h0', channelId: 'c_dev', threadId: 'p_root', author: { kind: 'human' }, text: '直し' } });
    await flush();
    t.ok('投稿の直しは発言ではない（消えない）', Boolean(rowOf((r) => r.id === textT.id)));
    // 答えた人は受け手本人だけ: 組織のチャンネルのメンバー（uid のある人）の発言では、オーナー宛ての文字の質問は消えず、ToDo の返事待ちも外さない
    await sources.todoWaits([w('todo_t', 'bot', { scope: { kind: 'bot', id: 'b_kit' } }), w('todo_m', 'other', { waitingAt: 4 })]);
    const textM = rowOf((r) => r.wait.source.todo?.id === 'todo_m');
    cleared.length = 0;
    await sources.observe({ type: 'channelPost', op: 'add', post: { id: 'p_m1', channelId: 'c_dev', threadId: 'p_root', author: { kind: 'human', uid: 'u_member_1' }, text: '見ました' } });
    await flush();
    await sources.humanSaid({ place: 's/other', text: 'メンバーの発言', answeredIn: 's/other/m-m1', byUid: 'u_member_1' });
    await sources.humanSaid({ place: 's/third', text: `これ ${ORIGIN}/#pleiad/chats/other?msg=u-other`, answeredIn: 's/third/m-m2', byUid: 'u_member_1' });
    t.ok('メンバーが同じスレッド・同じ会話に発言しても、リンクで指しても、オーナー宛ての文字の質問は残る', Boolean(rowOf((r) => r.id === textT.id)) && Boolean(rowOf((r) => r.id === textM?.id))
      && inbox.settled([textT.id, textM?.id]).length === 0, JSON.stringify(inbox.settled([textT.id, textM?.id]).map((r) => r.wait)));
    t.ok('メンバーの発言では ToDo の返事待ち（humanWaiting）も外さない', !cleared.includes('todo_t') && !cleared.includes('todo_m'), JSON.stringify(cleared));
    await sources.humanSaid({ place: 's/other', text: '了解', answeredIn: 's/other/m-o1' });
    t.ok('オーナーが同じ会話で発言すれば消える', inbox.settled([textM.id])[0]?.wait.outcome === 'answered' && cleared.includes('todo_m'));
    await sources.observe({ type: 'channelPost', op: 'add', post: { id: 'p_h1', channelId: 'c_dev', threadId: 'p_root', author: { kind: 'human' }, text: 'OK です' } });
    await flush();
    t.ok('同じスレッドに人が投稿すると回答済み（answeredIn は投稿）', inbox.settled([textT.id])[0]?.wait.outcome === 'answered' && inbox.settled([textT.id])[0].wait.answeredIn === 'c/c_dev/p_root/p_h1');
    await sources.todoWaits([w('todo_dm', 'dmBot', { scope: { kind: 'bot', id: 'b_kit' } })]);
    t.ok('bot の DM の場所は kind dm', rowOf((r) => r.wait.source.todo?.id === 'todo_dm')?.wait.place.kind === 'dm');

    // カードは答えたときだけ。決着の言葉は approved / rejected
    await sources.permissionSettled({ id: 'card-1', answer: { allow: true } });
    await sources.permissionSettled({ id: 'card-q', answer: { allow: false } });
    t.ok('承認は approved・拒否は rejected で決着（settled）', inbox.settled([approval.id])[0]?.wait.outcome === 'approved' && inbox.settled([form.id])[0]?.wait.outcome === 'rejected');
    t.ok('古い待ちを時間では消さない（決着していない行は残る）', Boolean(rowOf((r) => r.wait.source.todo?.id === 'todo_dm')));

    // ---- 操作（notifications.waits / dismiss）
    const op = (id) => notificationOps.find((o) => o.id === id);
    const ctx = { notifications: { ...inbox, dismiss: (id) => sources.dismiss(id) } };
    const all = await op('notifications.waits').handler(ctx, {});
    t.ok('notifications.waits: 開いた待ちの全部と数。known が無ければ settled は無い', all.items.length === all.waiting && all.waiting >= 1 && all.settled === undefined && all.items.every((r) => r.wait && r.wait.resolvedAt === undefined));
    const withKnown = await op('notifications.waits').handler(ctx, { known: [approval.id, all.items[0].id] });
    t.ok('notifications.waits {known}: 前に見ていて決着した行の決着の言葉を返す（開いている行は返さない）',
      withKnown.settled?.length === 1 && withKnown.settled[0].id === approval.id && withKnown.settled[0].outcome === 'approved');
    const dmRow = rowOf((r) => r.wait.source.todo?.id === 'todo_dm');
    t.ok('notifications.dismiss: 文字の質問を外す', (await op('notifications.dismiss').handler(ctx, { id: dmRow.id })).dismissed === true && !rowOf((r) => r.id === dmRow.id));

    for (const session of ['chat', 'bot']) {
      for (const hasLink of [true, false]) {
        linked = hasLink;
        const prefix = `${session}-${hasLink}`;
        await sources.todoWaits(['a', 'b'].map(key => w(prefix + key, session)));
        const [first, second] = ['a', 'b'].map(key => rowOf(r => r.wait.source.todo?.id === prefix + key));
        t.ok(`${prefix}: 2 件は同じ質問元または両方リンク未確定`, first.wait.askedIn === second.wait.askedIn && Boolean(first.wait.askedIn) === hasLink);
        const path = session === 'chat' ? 'chats/chat?msg=u-ask' : 'channels/channel/c_dev/p_root?msg=p_ask';
        const text = hasLink ? `${ORIGIN}/#pleiad/${path} OK です` : 'OK です';
        const say = async (waitId) => {
          if (session === 'chat') await sources.humanSaid({ place: 's/chat', text, waitId });
          else await sources.observe({ type: 'channelPost', op: 'add', waitId, post: {
            id: prefix, channelId: 'c_dev', threadId: 'p_root', author: { kind: 'human' }, text,
          } });
          await flush();
        };
        await say(second.id);
        await say(second.id);
        t.ok(`${prefix}: OK の再送でも選んだ質問だけ回答済み`, inbox.settled([second.id])[0]?.wait.outcome === 'answered'
          && Boolean(rowOf(r => r.id === first.id)));
        await say(undefined);
        t.ok(`${prefix}: 通常送信では残りも回答済み`, !rowOf(r => r.id === first.id));
      }
    }
  } finally {
    inbox.close();
    await fs.rm(dir, { recursive: true, force: true });
  }

  // ---- 画面: 写し（open-waits）
  const row = (id, over = {}) => ({ id, at: 1, kind: 'wait', target: { sessionId: 'chat' },
    wait: { ask: 'text', place: { kind: 'chat', id: 's/chat' }, askedIn: 's/chat/u-1', source: { todo: { scope: { kind: 'session', id: 'chat' }, id: `todo_${id}` } } }, ...over });
  let state = { openWaits: { items: [], waiting: 0, loaded: false } };
  const subs = new Set();
  const store = { getState: () => state, setState: (fn) => { state = { ...state, ...fn(state) }; for (const s of [...subs]) s(); }, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); } };
  const calls = [];
  let answerOf = () => ({ items: [row('n1'), row('n2', { wait: { ask: 'approval', place: { kind: 'chat', id: 's/other' }, source: { card: 'c9' } }, target: { sessionId: 'other' } })], waiting: 2 });
  const invoke = async (opId, args) => { calls.push([opId, args]); return opId === 'notifications.waits' ? answerOf(args) : { dismissed: true }; };
  let changes = 0;
  const waits = createOpenWaits({ store, invoke, onChange: () => { changes += 1; } });
  await waits.load();
  t.ok('写し: 読むと uiStore.openWaits に items・waiting・loaded。変わったら onChange', state.openWaits.loaded && state.openWaits.items.length === 2 && state.openWaits.waiting === 2 && changes === 1);
  await waits.load();
  t.ok('同じ中身なら描き直さない（onChange を呼ばない）。2 回目は前の行を known に渡す', changes === 1 && calls.at(-1)[1].known?.join() === 'n1,n2');
  answerOf = () => ({ items: [row('n1')], waiting: 1, settled: [{ id: 'n2', outcome: 'approved' }] });
  await waits.load();
  t.ok('決着した行は一覧から外れ、決着の言葉（◇ 承認済み）を outcomes に持つ', state.openWaits.items.length === 1 && state.openWaits.outcomes?.n2 === 'approved');
  waits.drop('n1', 'dismissed');
  t.ok('drop: 押したらすぐ外し、決着の言葉を持つ', state.openWaits.items.length === 0 && state.openWaits.waiting === 0 && state.openWaits.outcomes?.n1 === 'dismissed');
  t.ok('textWaitSessions: 文字の質問の会話と、同じ項目が付く会話（スレッドの持ち主など）。承認は入れない',
    [...textWaitSessions([row('n1'), row('n3', { wait: { ask: 'approval', place: { kind: 'chat', id: 's/x' }, source: { card: 'c' } }, target: { sessionId: 'x' } })],
      [{ itemId: 'todo_n1', scopeKind: 'session', scopeId: 'chat', sessionIds: ['owner'] }])].sort().join() === 'chat,owner');
  waits.dispose();

  // ---- 画面: 操作の口（waits-hub）
  globalThis.location ??= /** @type {any} */ ({ origin: ORIGIN, pathname: '/', search: '', hash: '' });
  configureMessageRefs({ local: () => true, workspace: () => null, linkHost: () => OWN });
  t.ok('plainKey: ワークスペースの頭を外す', plainKey('w1|s/chat/u-1') === 's/chat/u-1' && plainKey('c/a/b/c') === 'c/a/b/c');
  t.ok('askedTarget / placeTarget: 鍵から開く先', JSON.stringify(askedTarget('s/chat/u-1')) === JSON.stringify({ sessionId: 'chat', uuid: 'u-1' })
    && JSON.stringify(askedTarget('c/c1/t1/p1')) === JSON.stringify({ channelId: 'c1', threadId: 't1', postId: 'p1' })
    && JSON.stringify(placeTarget('c/c1/')) === JSON.stringify({ channelId: 'c1' }) && JSON.stringify(placeTarget('s/x')) === JSON.stringify({ sessionId: 'x' }) && placeTarget('settings/sync') === null);
  // 試験の場の住所（runner が location を置く）で作る。入力欄に入れるリンクと同じもの
  const askLink = messageLink({ sessionId: 'chat', uuid: 'u-1' });
  t.ok('linkKeysIn: 文の中の手元の Pleiad のリンクの鍵（別の Pleiad のリンクは入れない）', linkKeysIn(`見て ${askLink} と https://example.com/#pleiad/chats/zz?msg=q`).has('s/chat/u-1')
    && linkKeysIn(`https://other.example/#pleiad/chats/chat?msg=u-1`).size === 0);
  const items = [row('n1'), row('n2', { wait: { ask: 'approval', place: { kind: 'chat', id: 's/other' }, source: { card: 'c9' } }, target: { sessionId: 'other' } })];
  t.ok('waitsAt: 入力欄の上には今開いている場所の待ちだけ（ほかの場所の待ちは出さない。場所が無ければ何も出さない）',
    waitsAt(items, 's/chat').map((r) => r.id).join() === 'n1' && waitsAt(items, 's/other').map((r) => r.id).join() === 'n2'
    && waitsAt(items, 's/none').length === 0 && waitsAt(items, null).length === 0);
  t.ok('textWaitOfKey: 札のリンクの発言が開いた文字の質問なら、その待ち', textWaitOfKey(items, 'w|s/chat/u-1')?.id === 'n1' && textWaitOfKey(items, 's/chat/u-2') === null);

  state = { openWaits: { items, waiting: 2, loaded: true } };
  const opened = [];
  const dropped = [];
  configureWaitsHub({ store, invoke, open: (target) => { opened.push(target); return true; }, drop: (id, outcome) => dropped.push([id, outcome]), titleOf: () => '' });
  t.ok('waitsSnapshot: 写しの行を読む', waitsSnapshot().items.length === 2 && waitsSnapshot().loaded);
  // 場所が替わったら、入力欄の上の札が選び直せるように知らせる（会話は uiStore.current、スレッド・投稿の入力欄は placesChanged）
  {
    let woke = 0;
    const offWake = subscribeWaits(() => { woke += 1; });
    const snapBefore = waitsSnapshot();
    state = { ...state, current: 'other' };
    for (const s of [...subs]) s();
    const byCurrent = woke;
    waitsSnapshot();
    state = { ...state };
    for (const s of [...subs]) s();
    const noChange = woke;
    placesChanged();
    t.ok('開いている会話が替わる・placesChanged で描き直させる（ほかの変化では起こさない）', byCurrent === 1 && noChange === 1 && woke === 2 && waitsSnapshot() !== snapBefore);
    offWake();
  }
  t.ok('承認・フォームの「回答する」はそのカードへ移る', (await answer('n2')) === true && opened.at(-1)?.sessionId === 'other');

  // 文字の質問: この場所の入力欄があれば、そこへ質問した発言のリンクを入れる
  globalThis.document ??= /** @type {any} */ ({ activeElement: null });
  const fakeInput = () => {
    const input = { value: '', focus() {}, setSelectionRange() {}, contains: () => false, dispatchEvent() { return true; },
      setRangeText(s, a, b) { input.value = input.value.slice(0, a) + s + input.value.slice(b); } };
    return input;
  };
  const here = { place: () => 's/chat', input: fakeInput(), form: { contains: () => false, querySelectorAll: () => [] }, visible: () => true };
  const off = registerWaitsHost(/** @type {any} */ (here));
  t.ok('文字の質問の「回答する」: この場所の入力欄に質問した発言のリンクを入れる（移らない）', (await answer('n1')) === true && here.input.value.includes(askLink) && opened.length === 1, JSON.stringify([here.input.value, askLink, opened]));
  const before = here.input.value;
  await answer('n1');
  t.ok('もう入っていれば重ねて入れない', here.input.value === before);
  t.ok('ToDo の ◆ からも同じ口（answerTodo）。待ちの行の無い項目は false', answerTodo('todo_n1') === true && answerTodo('todo_none') === false);
  off();

  // リモートのホストの会話を開いている入力欄: リンクにはホストを載せ、押した先と読み戻した先が同じホストになる
  const remoteRow = row('nr');
  state = { openWaits: { items: [remoteRow], waiting: 1, loaded: true } };
  configureMessageRefs({ local: (target) => !target?.sessionId, workspace: () => null });
  const remote = { place: () => 's/chat', input: fakeInput(), form: { contains: () => false, querySelectorAll: () => [] }, visible: () => true };
  configureWaitsHub({ hostId: () => HOST_B });
  const offRemote = registerWaitsHost(/** @type {any} */ (remote));
  t.ok('リモートの入力欄でも「回答する」は質問した発言のリンクを入れる（ホスト付き）', (await answer('nr')) === true
    && remote.input.value.includes(`host=${HOST_B}`) && parseMessageLink(remote.input.value.trim())?.hostId === HOST_B, remote.input.value);
  const keyRow = row('n1');
  const hostless = `${ORIGIN}/#pleiad/chats/chat?msg=u-1`;
  const hosted = `${ORIGIN}/?host=${HOST_B}#pleiad/chats/chat?msg=u-1`;
  t.ok('host 有り・無しのリンクを同じ発言の鍵として比べる（待ちの詳細・二重入力の判定）',
    linkKeysIn(hostless).has(plainKey(keyRow.wait.askedIn)) && linkKeysIn(hosted).has(plainKey(keyRow.wait.askedIn))
    && textWaitOfKey([keyRow], parseMessageLink(hosted)?.key)?.id === 'n1'
    && textWaitOfKey([keyRow], parseMessageLink(hostless)?.key)?.id === 'n1',
    JSON.stringify([keyRow.wait.askedIn, parseMessageLink(hosted)?.key, parseMessageLink(hostless)?.key]));
  for (const href of [hostless, hosted]) {
    remote.input.value = href;
    let flashed = false;
    const face = { classList: { remove() {}, add(name) { flashed = name === 'flash'; } } };
    remote.form.contains = el => el === face;
    const unregister = registerRefPreview(face, href);
    await answer('nr');
    t.ok('すでに入った質問のリンクは重ねず札を光らせる', flashed && remote.input.value === href, href);
    unregister();
  }
  offRemote();
  configureWaitsHub({ hostId: () => OWN });
  configureMessageRefs({ local: () => true, workspace: () => null });
  state = { openWaits: { items, waiting: 2, loaded: true } };

  // ほかの場所: 移ってから、移った先の入力欄に入れる
  const there = { place: () => 's/chat', input: fakeInput(), form: { contains: () => false, querySelectorAll: () => [] }, visible: () => true };
  const hadFrame = 'requestAnimationFrame' in globalThis;
  if (!hadFrame) globalThis.requestAnimationFrame = /** @type {any} */ ((fn) => setImmediate(fn));
  configureWaitsHub({ open: (target) => { opened.push(target); setImmediate(() => registerWaitsHost(/** @type {any} */ (there))); return true; } });
  t.ok('ほかの場所の文字の質問は、その場所へ移ってからリンクを入れる', (await answer('n1')) === true && opened.at(-1)?.sessionId === 'chat' && there.input.value.includes(askLink));

  openDetail('n1', there);
  t.ok('詳細を開く（✕ を押すまで消えない）', waitsSnapshot().detail?.id === 'n1');
  {
    const deliver = await clientEvents();
    app.openWaits = createOpenWaits({ store, invoke });
    app.sessionTodo = { onEvent() {} };
    try {
      const event = { type: 'todosChanged', scopeKind: 'session', scopeId: 'chat', sessionId: 'chat', rev: 2 };
      deliver(event, false, HOST_B);
      t.ok('別ホストの同名の会話の変更は詳細に届かない', waitsSnapshot().detail?.todoRev === undefined);
      deliver(event, false, OWN);
      t.ok('client の ToDo 変更通知が開いた詳細まで届く', waitsSnapshot().detail?.todoRev === 2);
    } finally {
      app.openWaits.dispose();
      delete app.openWaits;
      delete app.sessionTodo;
    }
  }
  state = { openWaits: { ...state.openWaits } };
  for (const s of [...subs]) s();
  t.ok('一覧が読み直されても詳細は開いたまま', waitsSnapshot().detail?.id === 'n1');
  closeDetail();
  openRefDetail(askLink, there);
  t.ok('入力欄の札の「詳細を見る」: 開いた文字の質問のリンクならその待ちの詳細', waitsSnapshot().detail?.id === 'n1' && waitsSnapshot().detail?.href === askLink);
  closeDetail();
  const sends = [];
  configureWaitsHub({ send: async (hostId, args) => {
    sends.push({ ...args, hostId });
    if (sends.length === 1) throw new Error('offline');
  } });
  openDetail('n1', there);
  there.input.value = '書きかけ';
  await quickReply('n1', 'OK です').catch(() => {});
  t.ok('失敗後は詳細が残り、再試行できる', waitsSnapshot().detail?.id === 'n1' && !waitsSnapshot().sending.size);
  const results = await Promise.all([quickReply('n1', 'OK です'), quickReply('n1', 'OK です')]);
  t.ok('連打は 1 発言。再試行は同じ ID でリンクと OK だけを送り、下書きと詳細は残す',
    results.join() === 'true,false' && sends.length === 2 && sends.every(s => s.hostId === OWN) && sends[0].messageId === sends[1].messageId && sends[1].waitId === 'n1'
    && sends[1].prompt === `${askLink} OK です` && !sends[1].attachments && there.input.value === '書きかけ' && waitsSnapshot().detail?.id === 'n1');
  closeDetail();
  await dismiss('n1');
  t.ok('「答えずに外す」: すぐ一覧から外し（dismissed）、notifications.dismiss を呼ぶ', dropped.at(-1)?.join() === 'n1,dismissed'
    && calls.some(([id, args]) => id === 'notifications.dismiss' && args.id === 'n1'));
  await settleTick();
  if (!hadFrame) delete globalThis.requestAnimationFrame;
  const thread = { kind: 'thread', id: 'c/c1/t1' };
  const threadQuestions = ['n_1', 'n_2'].map(id => row(id, { wait: { ask: 'text', place: thread, askedIn: 'c/c1/t1/p1' } }));
  store.setState(() => ({ openWaits: { items: threadQuestions, waiting: 2, loaded: true } }));
  await quickReply('n_2', 'OK です');
  const [posted, args] = calls.at(-1);
  t.ok('スレッドへの OK は同じ発言を指す 2 件から選んだ ID とリンクを送る', posted === 'channels.post'
    && args.channelId === 'c1' && args.threadId === 't1' && args.waitId === 'n_2'
    && args.text === `${messageLink({ channelId: 'c1', threadId: 't1', postId: 'p1' })} OK です` && !args.attachments);
  store.setState(() => ({ openWaits: { items, waiting: 2, loaded: true } }));

  // ---- 画面: 会話・スレッドの中の質問した発言の ◆／◇ 回答済み（ask-marks）
  const seen = new Map();
  const open = askMarks([row('n1'), row('n2', { wait: { ask: 'approval', place: { kind: 'chat', id: 's/x' }, askedIn: 's/x/u-9', source: { card: 'c' } } }),
    row('n4', { wait: { ask: 'text', place: { kind: 'thread', id: 'c/c1/t1' }, askedIn: 'w|c/c1/t1/p1', source: { todo: { scope: null, id: 't' } } } })], {}, seen);
  t.ok('askMarks: 開いた文字の質問の発言に ◆（承認・フォームには付けない）', open.get('s/chat/u-1') === 'open' && open.get('c/c1/t1/p1') === 'open' && !open.has('s/x/u-9'));
  const after = askMarks([row('n4', { wait: { ask: 'text', place: { kind: 'thread', id: 'c/c1/t1' }, askedIn: 'c/c1/t1/p1', source: { todo: { scope: null, id: 't' } } } })],
    { n1: 'answered', n9: 'answered' }, seen);
  t.ok('askMarks: 答えて決着した質問は ◇ 回答済み。見ていない行の決着は付けない', after.get('s/chat/u-1') === 'answered' && after.size === 2);
  t.ok('askMarks: 答えずに外した質問は印を消す', !askMarks([], { n1: 'dismissed' }, new Map([['n1', 's/chat/u-1']])).size);
  const dom = new JSDOM(`<div id="r"><div class="m ai" data-uuid="u-1"><div class="who"><span class="row-be">◇</span><span>Claude</span><span class="when">9:00</span></div></div>
    <div class="post" data-post-id="p1"><div class="post-main"><div class="post-head"><b class="post-name">kit</b></div></div></div></div>`);
  const root = dom.window.document.getElementById('r');
  const paintAskMarks = (where, marks) => paintMarks(where, marks, askedTarget);
  t.ok('paintAskMarks: 付いた印の数を返す（無ければ行が足されても描き直さない）', paintAskMarks(root, open) === 2);
  const mk = root.querySelector('.m .who > .ask-mark');
  t.ok('paintAskMarks: 発言者の名前の直後に ◆（読み上げの言葉付き）。投稿は名前の後ろ', mk?.textContent === '◆' && mk.previousElementSibling?.textContent === 'Claude'
    && Boolean(mk.getAttribute('aria-label')) && root.querySelector('.post-name + .ask-mark')?.textContent === '◆');
  paintAskMarks(root, open);
  t.ok('同じ印なら重ねない', root.querySelectorAll('.ask-mark').length === 2 && root.querySelector('.ask-mark') === mk);
  paintAskMarks(root, after);
  const done = root.querySelector('.m .who > .ask-mark');
  t.ok('決着したら ◇ 回答済みに変える', done?.dataset.mark === 'answered' && done.textContent.startsWith('◇ ') && done.textContent.length > 2);
  paintAskMarks(root, new Map());
  t.ok('待ちが無くなれば印を外す', root.querySelectorAll('.ask-mark').length === 0);
}
