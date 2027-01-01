// 置き換えられた会話（#261。core/bots/supersede.mjs・docs/specs/host.md）。サーバー無し・LLM もネットワークも使わない。
//   候補の切り替えで新しい会話が作られたら、古い会話に supersededBy が残り、スレッドの会話は 1 つのままになる。
//   古い会話あての sessions.send と子の完了の知らせ・古い会話の投稿へのリアクション・切り替えの時点で古い会話に待っていた入力は、今の会話へ届く（#523）。古い会話のターンはスレッドへ投稿せず、スレッドの参照先も書き換えない。
//   古い会話からの明示の channels.post は、置き換えられたスレッドへは断る（今の会話の id を示す）。起動で付け直すターン（restoreTurn）も、ターンの始まり（turnExtras）と同じ判定で投稿しない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { currentSessionOf, supersededByOf, workSessionOf } from '../../core/bots/supersede.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { registry } from '../../core/ops/index.mjs';
import { readAgentTasks } from '../lib/data-store.mjs';
import { sleep } from '../lib/ws-client.mjs';

export const name = 'bot-superseded';
export const title = '置き換えられた会話: 鎖と輪・supersededBy の永続・動いている会話は置き換えない・sessions.send と完了の知らせの転送と子タスクの持ち主・古い会話のターンは投稿も参照先の書き換えもしない・明示の channels.post は置き換えられたスレッドへ断る・起動の付け直しも投稿しない・memory.write の層の断り';

const ASK = { scope: 'workspace', autonomy: 'ask', label: 'ask' };
const until = async (fn, { ms = 20_000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(40); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 600)}`);
};
const tick = () => sleep(60);

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-superseded-'));
  try {
    // ================================================================ 鎖をたどる（supersede.mjs）
    {
      const sidecars = {
        a: { botId: 'b_1', supersededBy: 'b' }, b: { botId: 'b_1', supersededBy: 'c' }, c: { botId: 'b_1' },
        x: { botId: 'b_1', supersededBy: 'y' }, y: { botId: 'b_1', supersededBy: 'x' },
        m: { botId: 'b_1', supersededBy: 'gone' }, e: { botId: 'b_1', supersededBy: '' }, n: { botId: 'b_1', supersededBy: 42 },
      };
      for (let i = 0; i < 700; i++) sidecars[`n${i}`] = { botId: 'b_1', supersededBy: `n${i + 1}` };
      sidecars.n700 = { botId: 'b_1' };
      const read = async (id) => sidecars[id] ?? null;
      t.ok('supersededBy: 文字列だけ。空・数・無しは null', supersededByOf({ supersededBy: 'b' }) === 'b' && supersededByOf({ supersededBy: '' }) === null
        && supersededByOf({ supersededBy: 42 }) === null && supersededByOf({}) === null && supersededByOf(null) === null);
      t.ok('置き換えられていない会話は自分自身', await currentSessionOf('c', read) === 'c');
      t.ok('A → B → C の鎖は末尾（今の会話）までたどる', await currentSessionOf('a', read) === 'c' && await currentSessionOf('b', read) === 'c');
      t.ok('輪（X → Y → X）は末尾が無いので転送せず、渡された会話のまま', await currentSessionOf('x', read) === 'x' && await currentSessionOf('y', read) === 'y');
      t.ok('引き継ぎ先が消えていたら、そこへは進まず今いる会話で止める', await currentSessionOf('m', read) === 'm');
      t.ok('bot の会話でない（sidecar が無い）・空の id・不正な supersededBy は自分のまま', await currentSessionOf('plain', read) === 'plain'
        && await currentSessionOf('', read) === '' && await currentSessionOf(undefined, read) === undefined
        && await currentSessionOf('e', read) === 'e' && await currentSessionOf('n', read) === 'n');
      const resolves = async (start, expected) => {
        const owner = await currentSessionOf(start, read);
        const screen = workSessionOf(start, id => sidecars[id]);
        t.ok(`子の持ち主と画面の一覧は ${start} から ${expected} を指す`, owner === expected && screen === expected, JSON.stringify({ owner, screen }));
      };
      await resolves('n0', 'n700');
      sidecars.n700.supersededBy = 'n1';
      await resolves('n0', 'n0');
      delete sidecars.n700;
      await resolves('n0', 'n699');
    }

    // ================================================================ スレッドの会話（身代わりのサービス・バックエンド。bot-dispatch.mjs の world と同じ形）
    let worlds = 0;
    const world = ({ limited = ['s1'], running = false } = {}) => {
      let dRef = null, postSeq = 0, madeSeq = 1, routeCalls = 0;
      const posts = [
        { id: 'p_root', channelId: 'c_1', threadId: null, author: { kind: 'human' }, text: '@Owl 根', mentions: ['b_1'], at: 1000, reactions: {} },
        { id: 'p_h2', channelId: 'c_1', threadId: 'p_root', author: { kind: 'human' }, text: '@Owl もう一度', mentions: ['b_1'], at: 2000, reactions: {} },
      ];
      const threads = { 'c_1/p_root': { channelId: 'c_1', threadId: 'p_root', sessions: { b_1: 's1' }, state: 'idle', calls: 0, stopped: null } };
      const sidecar = (threadId, postCursor = null) => ({ botId: 'b_1', kind: 'thread', channelId: 'c_1', threadId, memRev: 0, snapshotDue: false, delivered: [], postCursor });
      const sessions = { s1: { bot: sidecar('p_root', 'p_root') } };
      const writes = [], created = [], started = [], limitedIds = new Set(limited);
      const turn = { info: { sessionId: 's1' }, control: {}, ac: { signal: { aborted: false } }, outcome: null, usage: {}, agentLocale: 'ja' };
      const turns = new Map(running ? [['s1', turn]] : []);
      const channel = { id: 'c_1', kind: 'channel', name: 'dev' };
      const channels = {
        dir: path.join(tmp, `stub-${++worlds}`),
        get: async () => channel, getPost: async ({ postId }) => structuredClone(posts.find((x) => x.id === postId) ?? null),
        read: async () => ({ posts: structuredClone(posts) }),
        post: async (a, by) => {
          const post = { id: `p_t${++postSeq}`, channelId: a.channelId, threadId: a.threadId, author: by?.kind === 'system' ? { kind: 'system' } : { kind: 'bot', botId: 'b_1' }, text: a.text, state: a.state, turn: a.turn,
            ...(typeof a.failure === 'string' ? { failure: a.failure } : {}), ...(a.notice ? { notice: a.notice } : {}), mentions: [], at: 4000, reactions: {} };
          posts.push(post); return post;
        },
        edit: async (a) => { const post = posts.find((x) => x.id === a.postId); Object.assign(post, ...[a.text !== undefined && { text: a.text }, a.state && { state: a.state }, a.presents && { presents: a.presents }, a.failedWithBody && { failedWithBody: true }, typeof a.failure === 'string' && { failure: a.failure }].filter(Boolean)); return structuredClone(post); },
        remove: async () => {},
        withdraw: async ({ postIds }) => { for (const id of postIds) { const i = posts.findIndex((x) => x.id === id); if (i >= 0) posts.splice(i, 1); } },
        threads: {
          get: async (c, th) => structuredClone(threads[`${c}/${th}`] ?? null), list: async (c) => structuredClone(Object.values(threads).filter((x) => !c || x.channelId === c)),
          update: async (c, th, patch) => {
            const cur = (threads[`${c}/${th}`] ??= { channelId: c, threadId: th, sessions: {}, state: 'idle', calls: 0, stopped: null });
            const next = typeof patch === 'function' ? patch(structuredClone(cur)) : patch;
            // sessions は bot ごとに重ねる（本物の store と同じ。ほかの bot の参照先を消さない）
            if (next.sessions) Object.assign(cur, { ...next, sessions: { ...cur.sessions, ...next.sessions } }); else Object.assign(cur, next);
            return structuredClone(cur);
          },
        },
      };
      const host = {
        dataDir: tmp,
        store: { get: async (id) => structuredClone(sessions[id] ?? {}), setSessionData: async (id, f, v, opts) => { writes.push({ id, field: f, value: structuredClone(v), opts }); sessions[id] = { ...sessions[id], [f]: v }; } },
        runtime: { turns }, noticeTarget: async () => null, noticeBlocked: async () => false,
        agentLocaleFor: async () => 'ja', currentLocale: () => 'ja', emitSession: () => {}, abortSessions: async () => {},
        // 本物の runTurn と同じく、始まったら turnExtras を呼ぶ（始まったターンは active に載り、onTurnEnd まで動いている）
        runTurn: async (args) => { started.push(args); await dRef.turnExtras({ info: { sessionId: args.sessionId }, agentLocale: 'ja', stream: {} }); return 'ok'; },
        lastReply: async () => '返事',
      };
      const BOT_LIST = [{ id: 'b_1', name: 'Owl', icon: '🦉' }];
      const bots = {
        get: async ({ botId }) => BOT_LIST.find((b) => b.id === botId) ?? null, list: async () => BOT_LIST,
        // 上限の候補に固定された会話は、付け替え（retarget）ができず、次の候補で新しい会話を作らせる
        routeSession: async ({ sessionId }) => { routeCalls++; return limitedIds.has(sessionId) ? { candidate: 'fake:other' } : { keep: true }; },
        createSession: async ({ threadId }) => { const sessionId = `s${++madeSeq}`; sessions[sessionId] = { bot: { ...sidecar(threadId), routingCandidate: 'fake:other' } }; created.push(sessionId); return { sessionId }; },
      };
      const memory = { turnContext: async () => ({ notes: [], memRev: 0, delivered: [], snapshotDue: false }) };
      const d = createDispatcher({ channels, bots, memory, host });
      dRef = d;
      return { d, posts, threads, sessions, writes, created, started, turn, turns, channel, host, limitedIds, routeCalls: () => routeCalls,
        thread: () => threads['c_1/p_root'].sessions.b_1,
        // 置き換え後のターンを終える（新しい会話 s2 の最初のターン）
        finish: async (sessionId, text = '返事です。') => {
          const next = { ...turn, info: { sessionId } };
          d.onTurnEvent(next, { type: 'text.delta', text });
          await d.onTurnEnd(next, { outcome: 'ok' });
          await tick();
        } };
    };
    // 上限の候補の会話 s1 のスレッドへ、人が投稿して s2 に置き換わった後の世界
    const replaced = async () => {
      const w = world();
      await w.d.onPosted(w.posts[0], w.channel);
      await until(() => w.d.activeCount() === 1, { label: '新しい会話 s2 のターンが始まる' });
      await w.finish('s2');
      return w;
    };

    // 明示の channels.post（bot が自分で呼ぶ）を、bot の会話に束縛した主体で呼ぶ（ops の handler は ctx.botOfSession と ctx.supersededThread を使う）
    const postFrom = (w) => {
      const posted = [];
      const deps = {
        locale: 'ja', modeOf: async () => ASK, audit: () => {},
        botOfSession: async (id) => structuredClone(w.sessions[id]?.bot ?? null),
        supersededThread: (id) => w.d.supersededThread(id),
        channels: {
          get: async ({ channelId }) => ({ id: channelId, kind: 'channel' }),
          post: async (args, author) => { posted.push({ args, author }); return { id: `p_x${posted.length}`, threadId: args.threadId ?? null }; },
        },
      };
      const post = (sessionId, args, locale = 'ja') => registry.invoke({ by: 'agent', via: 'mcp', sessionId }, 'channels.post', { text: '書きます', ...args }, { ...deps, locale });
      return { posted, post };
    };

    // ---- 置き換え: 参照先が替わり、古い会話に supersededBy が永続で残る
    {
      const w = await replaced();
      t.ok('上限の候補の会話は、人の投稿で新しい会話 s2 に置き換わり、スレッドの参照先が s2 になる', w.created.join() === 's2' && w.thread() === 's2' && w.started.map((a) => a.sessionId).join() === 's2', JSON.stringify({ created: w.created, thread: w.thread() }));
      t.ok('古い会話 s1 の sidecar に supersededBy: s2 が残る（今の会話 s2 には付かない）', w.sessions.s1.bot.supersededBy === 's2' && w.sessions.s2.bot.supersededBy === undefined, JSON.stringify(w.sessions));
      const mark = w.writes.find((x) => x.id === 's1' && x.value.supersededBy);
      t.ok('印は永続で書く（再起動しても残る）。ほかの項目は消さない', mark?.field === 'bot' && mark.opts?.durable === true && mark.value.botId === 'b_1' && mark.value.threadId === 'p_root' && mark.value.postCursor === 'p_root', JSON.stringify(mark));
      t.ok('currentSessionOf: s1 は s2、s2 は s2 自身', await w.d.currentSessionOf('s1') === 's2' && await w.d.currentSessionOf('s2') === 's2' && await w.d.currentSessionOf('unknown') === 'unknown');
      const replies = w.posts.filter((p) => p.turn);
      t.ok('スレッドの返事は s2 の 1 つだけ', replies.length === 1 && replies[0].turn.sessionId === 's2' && replies[0].text === '返事です。', JSON.stringify(replies));
    }

    // ---- 切り替え後の入力は今の会話へ届く（#523）
    {
      // 古い会話の投稿への答えのリアクション（👍）は、置き換えられた会話ではなく今の会話に配られ、今の会話が起きる
      const w = await replaced();
      const human = { kind: 'human' };
      w.posts.push({ id: 'p_old', channelId: 'c_1', threadId: 'p_root', author: { kind: 'bot', botId: 'b_1' }, text: 'この方針で進めてよいですか？', state: 'done', turn: { botId: 'b_1', sessionId: 's1' }, at: 3000, reactions: { '👍': [human] } });
      const startedBefore = w.started.length;
      await w.d.onReacted(w.posts.at(-1), w.channel, { emoji: '👍', on: true, by: human });
      const items = (await w.d.inbox.list({})).filter((i) => i.postId === 'p_old' && i.reaction?.emoji === '👍');
      t.ok('切り替え後に古い会話 s1 の投稿へ 👍 を付けると、今の会話 s2 に配られる（s1 には積まない）', items.length === 1 && items[0].sessionId === 's2', JSON.stringify(items));
      await until(() => w.started.length > startedBefore, { label: '今の会話 s2 のターンが始まる' });
      t.ok('今の会話 s2 が起きてターンを始める（置き換えられた s1 は始めない）', w.started.slice(startedBefore).every((a) => a.sessionId === 's2'), JSON.stringify(w.started.map((a) => a.sessionId)));
      await w.finish('s2', '了解です。');
      t.ok('返事は s2 の投稿としてスレッドに出る', w.posts.some((p) => p.turn?.sessionId === 's2' && p.text === '了解です。'), JSON.stringify(w.posts.filter((p) => p.turn)));

      // 古い会話に待っていた入力（配る直前に見つかったもの）も、今の会話へ回す
      const w2 = await replaced();
      w2.posts[0].reactions = { '👍': [human] };
      await w2.d.inbox.add({ sessionId: 's1', botId: 'b_1', channelId: 'c_1', threadId: 'p_root', postId: 'p_root', reaction: { emoji: '👍', by: human, byKey: 'human', at: 1 } });
      const before2 = w2.started.length;
      await w2.d.onTurnEnd({ ...w2.turn, info: { sessionId: 's1' }, compactTrigger: true }, { outcome: 'ok' });   // 圧縮のターンの終わりは、たまった入力を pump で配る
      await until(() => w2.started.length > before2, { label: '待っていた入力で今の会話 s2 が始まる' });
      t.ok('置き換えられた s1 に待っていた入力は、配る直前に今の会話 s2 へ回り、s2 のターンで渡る（s1 は始めない）',
        w2.started.slice(before2).every((a) => a.sessionId === 's2') && (await w2.d.inbox.list({ sessionId: 's1' })).length === 0, JSON.stringify({ started: w2.started.map((a) => a.sessionId), inbox: await w2.d.inbox.list({}) }));
      await w2.finish('s2');

      // 切り替えの時点で古い会話に待っていた入力は、新しい会話へ移る
      const w3 = world();
      w3.posts[0].reactions = { '🎉': [human] };
      await w3.d.inbox.add({ sessionId: 's1', botId: 'b_1', channelId: 'c_1', threadId: 'p_root', postId: 'p_root', reaction: { emoji: '🎉', by: human, byKey: 'human', at: 1, quiet: true } });
      await w3.d.onPosted(w3.posts[0], w3.channel);
      await until(() => w3.d.activeCount() === 1, { label: '新しい会話 s2 のターンが始まる' });
      const all = await w3.d.inbox.list({});
      const moved = all.filter((i) => i.reaction?.emoji === '🎉');
      t.ok('切り替え（sessionFor）の時点で s1 に待っていた入力は、新しい会話 s2 に移る（s1 には残らない）',
        w3.created.join() === 's2' && moved.length === 1 && moved[0].sessionId === 's2' && !all.some((i) => i.sessionId === 's1'), JSON.stringify(all));
      await w3.finish('s2');
    }

    // ---- 動いている会話は置き換えない（動いているターンは終わるまで止めない）
    {
      const w = world({ running: true });
      await w.d.onPosted(w.posts[0], w.channel);
      await tick();
      t.ok('s1 のターンが動いている間は、上限の候補でも置き換えない（新しい会話・印・参照先の書き換えなし。動いているターンは止めない）',
        w.created.length === 0 && w.routeCalls() === 0 && !w.sessions.s1.bot.supersededBy && w.thread() === 's1' && !w.writes.some((x) => x.value?.supersededBy), JSON.stringify({ created: w.created, thread: w.thread(), writes: w.writes }));
      w.turns.delete('s1');   // ターンが終わった
      await w.d.onPosted(w.posts[1], w.channel);
      await until(() => w.d.activeCount() === 1, { label: '終わった後の投稿で s2 が始まる' });
      t.ok('動いていないときの次の投稿で、置き換わる', w.created.join() === 's2' && w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2');
    }

    // ---- 要件の順序: 人の投稿 → 古い会話あての sessions.send → 人の投稿。スレッドの会話は 1 つのまま、送信は今の会話へ届く
    {
      const w = await replaced();
      const rows = { s1: { id: 's1', title: 'old' }, s2: { id: 's2', title: 'current' }, caller: { id: 'caller', title: 'caller' }, solo: { id: 'solo', title: 'solo' } };
      const sent = [], refused = [], modesAsked = [];
      const deps = {
        locale: 'ja', modeOf: async () => ASK, botOfSession: async () => null,
        sessions: { get: async (id) => (rows[id] ? { row: rows[id] } : null) },
        conversations: {
          modesOf: async (id) => { modesAsked.push(id); return [ASK]; },
          refused: async (r) => refused.push(r),
          send: async (args) => { sent.push(args); return { id: `msg-${sent.length}`, status: 'queued' }; },
        },
        currentSessionOf: (id) => w.d.currentSessionOf(id),
      };
      const send = (id, from = 'caller') => registry.invoke({ by: 'agent', via: 'mcp', sessionId: from }, 'sessions.send', { sessionId: id, text: '続きをお願いします' }, deps);
      const res = await send('s1');
      t.ok('古い会話 s1 あての送信は、今の会話 s2 へ届く（宛先の検査・強さの比べも s2 で行う）', res.ok && sent.length === 1 && sent[0].sessionId === 's2' && modesAsked.every((id) => id === 's2'), JSON.stringify({ res, sent, modesAsked }));
      t.ok('返り値に転送先を示す（sessionId = 届けた会話、forwardedFrom = 送ろうとした会話、note = 以後の宛先）',
        res.result.sessionId === 's2' && res.result.forwardedFrom === 's1' && res.result.status === 'queued' && res.result.note.includes('s2') && res.result.note.includes('s1'), JSON.stringify(res));
      const direct = await send('s2');
      t.ok('今の会話あての送信は転送せず、forwardedFrom も付かない', direct.ok && sent.at(-1).sessionId === 's2' && direct.result.forwardedFrom === undefined && direct.result.note === undefined, JSON.stringify(direct));
      t.ok('置き換えられていない別の会話への送信は今までどおり', (await send('solo')).ok && sent.at(-1).sessionId === 'solo');
      const self = await send('s1', 's2');
      t.ok('今の会話 s2 が古い s1 へ送ると、転送先は自分自身なので SEND_SELF で断る', self.code === 'SEND_SELF' && sent.length === 3, JSON.stringify(self));

      // 2 回目の人の投稿は、同じ今の会話 s2 に入る（3 つ目の会話を作らない）
      w.posts.push({ ...w.posts[1], id: 'p_h3', text: '@Owl さらにもう一度' });
      await w.d.onPosted(w.posts.at(-1), w.channel);
      await until(() => w.started.length === 2, { label: '2 回目の投稿で s2 のターンが始まる' });
      t.ok('2 回目の人の投稿: 新しい会話を作らず、s2 が受ける（スレッドの会話は 1 つのまま）', w.created.join() === 's2' && w.started.at(-1).sessionId === 's2' && w.thread() === 's2'
        && w.sessions.s2.bot.supersededBy === undefined && w.sessions.s1.bot.supersededBy === 's2', JSON.stringify({ created: w.created, started: w.started.map((a) => a.sessionId), thread: w.thread() }));
      await w.finish('s2', '二つ目の返事です。');
      t.ok('スレッドの返事の投稿はどれも s2 から', w.posts.filter((p) => p.turn).every((p) => p.turn.sessionId === 's2') && w.posts.filter((p) => p.turn).length === 2);
    }

    // ---- 古い会話のターン（人が画面から書いた・転送の前に届いた・古い送信）はスレッドへ投稿せず、参照先も書き換えない
    {
      const w = await replaced();
      const before = w.posts.length;
      const old = { ...w.turn, info: { sessionId: 's1' } };
      await w.d.turnExtras(old);
      t.ok('turnExtras: 古い会話のターンの始まりで、スレッドに作業中の投稿（…）を作らず、参照先を s1 に書き戻さない', w.posts.length === before && w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2', JSON.stringify({ posts: w.posts.slice(before), thread: w.thread() }));
      w.d.onTurnEvent(old, { type: 'text.delta', text: '古い会話の返事' });
      await w.d.onTurnEnd(old, { outcome: 'ok' });
      await tick();
      t.ok('ターンの終わり: 古い会話の返事はスレッドに出ない（参照先も s2 のまま）。ターンの記録は片づく', w.posts.length === before && w.thread() === 's2' && w.d.activeCount() === 0, JSON.stringify(w.posts.slice(before)));

      // 失敗しても、スレッドに「失敗しました」を出さない
      const failing = { ...w.turn, info: { sessionId: 's1' } };
      await w.d.turnExtras(failing);
      await w.d.onTurnEnd(failing, { outcome: 'error' });
      await tick();
      t.ok('古い会話のターンが失敗しても、スレッドに失敗の知らせを出さない', w.posts.length === before && w.thread() === 's2', JSON.stringify(w.posts.slice(before)));

      // 上限で終わっても、候補を替えず（スレッドの今の会話を「替えた先」にしない）、お知らせも出さない
      const created = w.created.length;
      (await w.d.bots.get({ botId: 'b_1' })).routing = { levels: [{ id: 'level_1' }], tiers: { level_1: ['fake:', 'fake:other'] } };   // 次の候補がある（切り替えの道が開いている）
      const limit = { ...w.turn, info: { sessionId: 's1' } };
      await w.d.turnExtras(limit);
      await w.d.onTurnEnd(limit, { outcome: 'limited', interrupted: { reason: 'limit', resetsAt: Date.now() + 3600_000 } });
      await tick();
      t.ok('古い会話のターンが上限で終わっても、新しい会話は作らず、知らせにもしない（スレッドの今の会話に影響しない）',
        w.created.length === created && w.posts.length === before && w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2', JSON.stringify({ created: w.created, posts: w.posts.slice(before) }));

      // 対照: 今の会話 s2 のターンは、ふつうに投稿し、参照先を書く
      const current = { ...w.turn, info: { sessionId: 's2' } };
      await w.d.turnExtras(current);
      w.d.onTurnEvent(current, { type: 'text.delta', text: '今の会話の返事' });
      await w.d.onTurnEnd(current, { outcome: 'ok' });
      await tick();
      const written = w.posts.slice(before).filter((p) => p.turn);
      t.ok('対照: 今の会話 s2 のターンは、ふつうにスレッドへ返事を投稿する', written.length === 1 && written[0].turn.sessionId === 's2' && written[0].text === '今の会話の返事' && w.thread() === 's2', JSON.stringify(written));
    }

    // ---- 印が古い（スレッドが s1 を指している。巻き戻し・手で戻した）なら、印を外してふつうに動く（スレッドが正）
    {
      const w = await replaced();
      w.threads['c_1/p_root'].sessions.b_1 = 's1';
      const before = w.posts.length;
      const turn = { ...w.turn, info: { sessionId: 's1' } };
      await w.d.turnExtras(turn);
      t.ok('スレッドが指している会話の古い印は外れ、そのターンはふつうに投稿する', w.sessions.s1.bot.supersededBy === undefined && w.thread() === 's1'
        && w.posts.slice(before).some((p) => p.turn?.sessionId === 's1' && p.state === 'working') && await w.d.currentSessionOf('s1') === 's1', JSON.stringify({ sidecar: w.sessions.s1.bot, posts: w.posts.slice(before) }));
      await w.d.onTurnEnd(turn, { outcome: 'ok' });
    }

    // ---- 置き換えが重なる（s1 → s2 → s3）: 鎖の末尾へ届く
    {
      const w = await replaced();
      w.limitedIds.add('s2');
      w.posts.push({ ...w.posts[1], id: 'p_h3', text: '@Owl 三つ目' });
      await w.d.onPosted(w.posts.at(-1), w.channel);
      await until(() => w.d.activeCount() === 1, { label: 's3 のターンが始まる' });
      await w.finish('s3');
      t.ok('s2 も上限になれば s3 に置き換わり、s1 → s2 → s3 の鎖の末尾が今の会話', w.created.join() === 's2,s3' && w.thread() === 's3'
        && w.sessions.s1.bot.supersededBy === 's2' && w.sessions.s2.bot.supersededBy === 's3'
        && await w.d.currentSessionOf('s1') === 's3' && await w.d.currentSessionOf('s2') === 's3' && await w.d.currentSessionOf('s3') === 's3', JSON.stringify(w.sessions));
      const { posted, post } = postFrom(w);
      const fromS1 = await post('s1', { channelId: 'c_1' });
      const fromS2 = await post('s2', { channelId: 'c_1' });
      const fromS3 = await post('s3', { channelId: 'c_1' });
      t.ok('鎖の途中の会話（s1・s2）の明示の channels.post は、鎖の末尾 s3 を今の会話として示して断る。s3 は書ける',
        fromS1.code === 'THREAD_SUPERSEDED' && fromS1.error.includes('s3') && fromS2.code === 'THREAD_SUPERSEDED' && fromS2.error.includes('s3') && fromS3.ok && posted.length === 1, JSON.stringify({ fromS1, fromS2, fromS3 }));
    }

    // スレッドの参照先を保存した後で、古い会話の印だけが書けなかった場合
    {
      const w = world();
      const save = w.host.store.setSessionData;
      w.host.store.setSessionData = async (id, field, value, opts) => {
        if (value.supersededBy) throw new Error('write failed');
        return save(id, field, value, opts);
      };
      await w.d.onPosted(w.posts[0], w.channel);
      await until(() => w.d.activeCount() === 1);
      await w.finish('s2');
      t.ok('印が書けなくても今の会話へ届ける', !w.sessions.s1.bot.supersededBy && w.thread() === 's2' && await w.d.currentSessionOf('s1') === 's2');
      const { post } = postFrom(w);
      const blocked = await post('s1', { channelId: 'c_1' });
      t.ok('印を書けなかった古い会話の投稿も断る', blocked.code === 'THREAD_SUPERSEDED');
      const screen = id => workSessionOf(id, key => w.sessions[key]?.bot, { bot: w.sessions[id].bot, threadCurrent: w.thread() });
      t.ok('印がなくても画面の一覧は今の会話に寄せる', screen('s1') === 's2');
      w.sessions.s1.bot.supersededBy = 'missing';
      t.ok('途中が読めなくても同じスレッドの今の会話へ届ける', await w.d.currentSessionOf('s1') === 's2' && screen('s1') === 's2');
      w.sessions.s1.bot.supersededBy = 's2';
      w.sessions.s2.bot.supersededBy = 's1';
      await w.d.currentSessionOf('s2');
      t.ok('スレッドの参照先が輪の中なら転送しない', await w.d.currentSessionOf('s1') === 's1' && screen('s1') === 's1');
      delete w.sessions.s2;
      t.ok('スレッドが指す会話が消えていれば転送しない', await w.d.currentSessionOf('s1') === 's1' && screen('s1') === 's1');
    }

    // ================================================================ 置き換えられた会話からの明示の channels.post は、置き換えられたスレッドへ書けない
    {
      const w = await replaced();
      const { posted, post } = postFrom(w);
      t.ok('supersededThread: 置き換えられた s1 は「置き換えられたスレッドと、スレッドの今の会話 s2」を返す。今の会話・知らない会話は null',
        JSON.stringify(await w.d.supersededThread('s1')) === JSON.stringify({ channelId: 'c_1', threadId: 'p_root', current: 's2' })
        && await w.d.supersededThread('s2') === null && await w.d.supersededThread('unknown') === null, JSON.stringify(await w.d.supersededThread('s1')));

      const omitted = await post('s1', { channelId: 'c_1' });
      t.ok('置き換えられた会話 s1 が threadId を省いて書く（s1 のスレッドへ落ちる）と THREAD_SUPERSEDED で断り、今の会話 s2 の id と「今の会話が発言する」ことを示す',
        !omitted.ok && omitted.code === 'THREAD_SUPERSEDED' && omitted.error.includes('s2') && omitted.error.includes('今の会話') && omitted.error.includes('発言') && posted.length === 0, JSON.stringify(omitted));
      const explicit = await post('s1', { channelId: 'c_1', threadId: 'p_root' });
      t.ok('threadId に s1 のスレッドを明示して書いても同じ（投稿は作られない）', !explicit.ok && explicit.code === 'THREAD_SUPERSEDED' && explicit.error.includes('s2') && posted.length === 0, JSON.stringify(explicit));
      const en = await post('s1', { channelId: 'c_1' }, 'en');
      t.ok('英語の辞書でも、今の会話 s2 の id と、スレッドへの発言は今の会話が行うことを示す（日本語が混ざらない）',
        !en.ok && en.code === 'THREAD_SUPERSEDED' && en.error.includes('s2') && en.error.includes('current conversation') && en.error.includes('Statements to this thread are made by the current conversation') && !/[ぁ-んァ-ヶ一-龠]/.test(en.error), JSON.stringify(en));

      const otherThread = await post('s1', { channelId: 'c_1', threadId: 'p_other' });
      const otherChannel = await post('s1', { channelId: 'c_2' });
      const flow = await post('s1', { channelId: 'c_1', threadId: null, new: true });
      t.ok('ほかのスレッド・ほかのチャンネル・流れへの新しい投稿は、置き換えられた会話からも今までどおり書ける',
        otherThread.ok && otherChannel.ok && flow.ok && posted.length === 3 && posted[0].args.threadId === 'p_other' && posted[1].args.channelId === 'c_2' && posted[1].args.threadId === undefined && posted[2].args.threadId === null,
        JSON.stringify({ otherThread, otherChannel, flow, posted }));
      const current = await post('s2', { channelId: 'c_1' });
      t.ok('今の会話 s2 は、threadId を省いてもスレッドへ書ける（置き換えは s1 だけ）', current.ok && posted.length === 4 && posted[3].args.threadId === 'p_root' && posted[3].args.bySession === 's2', JSON.stringify({ current, posted: posted.slice(3) }));
      t.ok('断った書き込みでスレッドの参照先・印は変わらない', w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2');
    }

    // ---- 印が古い（スレッドが s1 を指している）なら、印を外してふつうに書ける（turnExtras と同じ判定）
    {
      const w = await replaced();
      w.threads['c_1/p_root'].sessions.b_1 = 's1';
      const { posted, post } = postFrom(w);
      const res = await post('s1', { channelId: 'c_1' });
      t.ok('スレッドが指している会話の古い印は、書く前に外れ、そのまま書ける', res.ok && posted.length === 1 && posted[0].args.threadId === 'p_root' && w.sessions.s1.bot.supersededBy === undefined && await w.d.supersededThread('s1') === null, JSON.stringify({ res, sidecar: w.sessions.s1.bot }));
    }

    // ================================================================ 起動で付け直すターン（restoreTurn）も、置き換えられた会話はスレッドへ投稿しない
    {
      const w = await replaced();
      const before = w.posts.length;
      const rt = { ...w.turn, info: { sessionId: 's1' }, startedAtMs: 5000 };
      t.ok('restoreTurn: 置き換えられた会話 s1 のターンも付け直す（ターンの記録ができる）', await w.d.restoreTurn(rt, null) === true && w.d.activeCount() === 1);
      t.ok('付け直しで、スレッドへ作業中の投稿を作らず、参照先も s1 に書き戻さない（印も残る）', w.posts.length === before && w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2', JSON.stringify({ posts: w.posts.slice(before), thread: w.thread() }));
      w.d.onTurnEvent(rt, { type: 'text.delta', text: '付け直した古い会話の返事' });
      await w.d.onTurnEnd(rt, { outcome: 'ok' });
      await tick();
      t.ok('終わっても、古い会話の返事はスレッドに出ない（参照先も s2 のまま）。ターンの記録は片づく', w.posts.length === before && w.thread() === 's2' && w.d.activeCount() === 0, JSON.stringify(w.posts.slice(before)));

      // 失敗しても、スレッドに「失敗しました」を出さない
      const failing = { ...w.turn, info: { sessionId: 's1' }, startedAtMs: 5100 };
      await w.d.restoreTurn(failing, null);
      await w.d.onTurnEnd(failing, { outcome: 'error' });
      await tick();
      t.ok('付け直した古い会話のターンが失敗しても、スレッドに失敗の知らせを出さない', w.posts.length === before && w.thread() === 's2', JSON.stringify(w.posts.slice(before)));

      // 上限で終わっても、候補を替えず・お知らせも出さない
      const created = w.created.length;
      (await w.d.bots.get({ botId: 'b_1' })).routing = { levels: [{ id: 'level_1' }], tiers: { level_1: ['fake:', 'fake:other'] } };   // 次の候補がある（切り替えの道が開いている）
      const limit = { ...w.turn, info: { sessionId: 's1' }, startedAtMs: 5200 };
      await w.d.restoreTurn(limit, null);
      await w.d.onTurnEnd(limit, { outcome: 'limited', interrupted: { reason: 'limit', resetsAt: Date.now() + 3600_000 } });
      await tick();
      t.ok('付け直した古い会話のターンが上限で終わっても、新しい会話は作らず、知らせにもしない',
        w.created.length === created && w.posts.length === before && w.thread() === 's2' && w.sessions.s1.bot.supersededBy === 's2', JSON.stringify({ created: w.created, posts: w.posts.slice(before) }));
    }

    // ---- 付け直す前から作業中の投稿があれば、それは追って終わらせる（「…」のまま残さない）。新しい投稿は作らない
    {
      const w = await replaced();
      w.posts.push({ id: 'p_w1', channelId: 'c_1', threadId: 'p_root', author: { kind: 'bot', botId: 'b_1' }, text: '…', state: 'working', turn: { botId: 'b_1', sessionId: 's1' }, at: 3000, reactions: {} });
      const before = w.posts.length;
      const rt = { ...w.turn, info: { sessionId: 's1' }, startedAtMs: 5000 };
      await w.d.restoreTurn(rt, null);
      w.d.onTurnEvent(rt, { type: 'text.delta', text: '書き終えた返事' });
      await w.d.onTurnEnd(rt, { outcome: 'ok' });
      await tick();
      const wrote = w.posts.find((p) => p.id === 'p_w1');
      t.ok('作業中の投稿は終わらせ（working のまま残さない）、新しい投稿は作らない', wrote.state !== 'working' && w.posts.length === before && w.thread() === 's2', JSON.stringify({ wrote, posts: w.posts.slice(before) }));
    }

    // ---- 対照: 今の会話の付け直しは今までどおり（返事をスレッドへ投稿する）。印が古ければ外して、ふつうに動く
    {
      const w = await replaced();
      const before = w.posts.length;
      const rt = { ...w.turn, info: { sessionId: 's2' }, startedAtMs: 5000 };
      await w.d.restoreTurn(rt, null);
      w.d.onTurnEvent(rt, { type: 'text.delta', text: '今の会話の返事' });
      await w.d.onTurnEnd(rt, { outcome: 'ok' });
      await tick();
      const written = w.posts.slice(before).filter((p) => p.turn);
      t.ok('対照: 今の会話 s2 の付け直しは、ふつうに返事をスレッドへ投稿する', written.length === 1 && written[0].turn.sessionId === 's2' && written[0].text === '今の会話の返事', JSON.stringify(written));

      const stale = await replaced();
      stale.threads['c_1/p_root'].sessions.b_1 = 's1';
      const beforeStale = stale.posts.length;
      const old = { ...stale.turn, info: { sessionId: 's1' }, startedAtMs: 5000 };
      await stale.d.restoreTurn(old, null);
      t.ok('スレッドが指している会話の古い印は、付け直しで外れる', stale.sessions.s1.bot.supersededBy === undefined && stale.thread() === 's1');
      stale.d.onTurnEvent(old, { type: 'text.delta', text: 'スレッドが指す会話の返事' });
      await stale.d.onTurnEnd(old, { outcome: 'ok' });
      await tick();
      const staleWritten = stale.posts.slice(beforeStale).filter((p) => p.turn);
      t.ok('印が古い会話は、付け直した後ふつうに返事を投稿する', staleWritten.length === 1 && staleWritten[0].turn.sessionId === 's1' && staleWritten[0].text === 'スレッドが指す会話の返事', JSON.stringify(staleWritten));
    }

    // ================================================================ 子の完了の知らせ（agent-tasks）
    {
      const dir = path.join(tmp, 'tasks');
      await fs.mkdir(dir, { recursive: true });
      let seq = 0;
      const seen = { ready: [], steerable: [], deliver: [] };
      let canSteer = false;
      const w = world();
      const original = w.sessions.s1.bot;
      for (let i = 1; i <= 700; i++) w.sessions[`s${i}`] = { bot: { ...original, supersededBy: `s${i + 1}` } };
      w.sessions.s701 = { bot: original };
      w.threads['c_1/p_root'].sessions.b_1 = 's701';
      const ownerSidecars = {
        // once → curOnce は 1 回、old → mid → cur は 2 回の作り直し。cycA ↔ cycB は輪、missing の先は読めない
        once: { supersededBy: 'curOnce' }, curOnce: {},
        old: { supersededBy: 'mid' }, mid: { supersededBy: 'cur' }, cur: {},
        cycA: { supersededBy: 'cycB' }, cycB: { supersededBy: 'cycA' },
        missing: { supersededBy: 'gone' },
      };
      const manager = await createAgentTasks({
        dataDir: dir, log: () => {}, silenceMinutes: 0, commandMinutes: 0,
        prepare: async (_owner, a) => ({ sessionId: `child-${++seq}`, backend: a.backend }),
        execute: async (_task, prompt) => ({ outcome: 'ok', text: `result:${prompt}` }),
        ownerOf: async id => {
          if (id === 'throws') throw new Error('unreadable');
          return ownerSidecars[id] ? currentSessionOf(id, async x => ownerSidecars[x] ?? null) : w.d.currentSessionOf(id);
        },
        ready: async (r) => { seen.ready.push(r.parentSessionId); return !canSteer; },
        steerable: async (r) => { seen.steerable.push(r.parentSessionId); return canSteer; },
        deliver: async (rows) => { seen.deliver.push(rows.map((x) => x.parentSessionId)); return 'ok'; },
      });
      try {
        const delegate = (owner, prompt) => manager.call(owner, 'pleiad_delegate', { backend: 'fake', task: prompt });
        const sentNotice = (id) => manager.get(id).notification === 'sent';
        const a = await delegate('old', 'one');
        await until(() => sentNotice(a.taskId), { label: '置き換えられた依頼元の子の通知が届く' });
        t.ok('完了の知らせは、置き換えられた依頼元の会話ではなく今の会話あてで配る（ready も今の会話で聞く）', seen.deliver.length === 1 && seen.deliver[0].join() === 'cur' && seen.ready.every((id) => id === 'cur'), JSON.stringify(seen));
        await until(() => { try { return readAgentTasks(dir)[a.taskId]?.notification === 'sent'; } catch { return false; } }, { label: '送信済みが保存される' });
        t.ok('保存された記録も元の依頼元のまま', readAgentTasks(dir)[a.taskId].parentSessionId === 'old');
        const listed = async (owner) => (await manager.call(owner, 'pleiad_task_list', {})).tasks.some((x) => x.taskId === a.taskId);
        t.ok('記録の parentSessionId は書き換えず、一覧は置き換え前と今の会話の両方に出る', manager.get(a.taskId).parentSessionId === 'old'
          && await listed('old') && await listed('cur'));
        t.ok('一覧は鎖の途中・関係ない会話には出さない', !await listed('mid') && !await listed('other'));
        const succeeds = async (owner, name, args) => manager.call(owner, name, args).then(() => true, (e) => e.message);
        const operations = [
          ['pleiad_task_status', { taskId: a.taskId }],
          ['pleiad_task_wait', { taskId: a.taskId, seconds: 1 }],
          ['pleiad_task_send', { taskId: a.taskId, message: '続きを頼む' }],
          ['pleiad_task_cancel', { taskId: a.taskId }],
        ];
        const curOps = [];
        for (const [name, args] of operations) curOps.push(await succeeds('cur', name, args));
        t.ok('今の会話から、状態・待ち・追加指示・中止が通る（完了の知らせの案内どおり）', curOps.every((x) => x === true), JSON.stringify(curOps));
        const oldOps = [];
        for (const [name, args] of operations.slice(0, 2)) oldOps.push(await succeeds('old', name, args));
        t.ok('置き換え前の会話からも、これまでどおり状態と待ちは通る', oldOps.every((x) => x === true), JSON.stringify(oldOps));
        const deniedOps = [];
        for (const owner of ['mid', 'other']) deniedOps.push(await succeeds(owner, 'pleiad_task_status', { taskId: a.taskId }));
        t.ok('鎖の途中の会話と関係ない会話は断る', deniedOps.every((x) => x !== true), JSON.stringify(deniedOps));
        const child = await delegate('s1', 'long');
        await until(() => sentNotice(child.taskId));
        const taskId = child.taskId;
        const list = async owner => (await manager.call(owner, 'pleiad_task_list', {})).tasks.map(x => x.taskId);
        const ops = [];
        for (const [name, args] of operations) ops.push(await succeeds('s701', name, { ...args, taskId }));
        t.ok('700 回替わっても今の会話から一覧・状態・待ち・追加指示・中止が通る', (await list('s701')).includes(taskId) && ops.every(x => x === true), JSON.stringify(ops));
        t.ok('途中の会話に操作権を渡さない', !(await list('s33')).includes(taskId) && !await manager.owns('s33', taskId));
        // 別の親から今の会話へ誤った印が付いても、境目を越えない。
        for (const [label, bot] of [
          ['別のスレッド', { ...original, threadId: 'other' }], ['別の bot', { ...original, botId: 'b_2' }],
          ['別のチャンネル', { ...original, channelId: 'c_2' }], ['人', null],
        ]) {
          const owner = `owner-${label}`;
          w.sessions[owner] = bot ? { bot: { ...bot, supersededBy: 's701' } } : {};
          const other = await delegate(owner, 'other');
          const denied = [];
          for (const [name, args] of operations) denied.push(await succeeds('s701', name, { ...args, taskId: other.taskId }));
          t.ok(`${label}の会話から引き継げない`, !(await list('s701')).includes(other.taskId) && denied.every(x => x !== true)
            && await w.d.currentSessionOf(owner) === owner && workSessionOf(owner, id => w.sessions[id]?.bot) === owner);
        }
        // 1 回の作り直しでも同じ。輪・読めない先では元の会話だけを持ち主にする
        const once = await delegate('once', 'once');
        await until(() => sentNotice(once.taskId), { label: '1 回の作り直しの子の通知' });
        t.ok('1 回の作り直しでも今の会話から状態を読める', await succeeds('curOnce', 'pleiad_task_status', { taskId: once.taskId }) === true);
        const cyc = await delegate('cycA', 'cycle');
        const lost = await delegate('missing', 'missing');
        await until(() => sentNotice(cyc.taskId) && sentNotice(lost.taskId), { label: '輪と読めない先の子の通知' });
        t.ok('輪では元の会話だけが持ち主（輪の相手は断る）', await succeeds('cycA', 'pleiad_task_status', { taskId: cyc.taskId }) === true
          && await succeeds('cycB', 'pleiad_task_status', { taskId: cyc.taskId }) !== true);
        t.ok('引き継ぎ先が読めなければ元の会話だけが持ち主（先と見せかけた id は断る）', await succeeds('missing', 'pleiad_task_status', { taskId: lost.taskId }) === true
          && await succeeds('gone', 'pleiad_task_status', { taskId: lost.taskId }) !== true);

        // 走っているターンへ渡す道（steerable）も今の会話で聞く
        canSteer = true; seen.steerable.length = 0; seen.deliver.length = 0;
        const s = await delegate('old', 'steer');
        await until(() => sentNotice(s.taskId), { label: '走っているターンへの途中送信' });
        t.ok('走っているターンへ渡せるかも、今の会話で聞く', seen.steerable.length >= 1 && seen.steerable.every((id) => id === 'cur') && seen.deliver.at(-1).join() === 'cur', JSON.stringify(seen));
        canSteer = false;

        // 置き換えられていない依頼元・今の会話が読めない依頼元は、今までどおり元の会話あて
        seen.deliver.length = 0;
        const plain = await delegate('plain', 'two');
        const broken = await delegate('throws', 'three');
        await until(() => sentNotice(plain.taskId) && sentNotice(broken.taskId), { label: '置き換えられていない依頼元の通知が届く' });
        t.ok('置き換えられていない依頼元・今の会話を読めない依頼元は、元の会話あてのまま', seen.deliver.length === 2 && seen.deliver.some((x) => x.join() === 'plain') && seen.deliver.some((x) => x.join() === 'throws'), JSON.stringify(seen.deliver));
      } finally { await manager.close(); }
    }

    // ================================================================ memory.write の層の断り（別件）
    {
      const botId = 'b_mem';
      const written = [];
      const deps = {
        locale: 'ja', botOfSession: async (id) => (id === 's_bot' ? { botId, kind: 'thread' } : null), bots: { get: async () => ({ id: botId, name: 'Mem' }) },
        memory: { write: async (args) => { written.push(args); return { id: 'm_x' }; } }, modeOf: async () => ASK, audit: () => {},
      };
      const write = (args, locale = 'ja', sessionId = 's_bot') => registry.invoke({ by: 'agent', via: 'mcp', sessionId }, 'memory.write', { text: '覚える', sources: [], ...args }, { ...deps, locale, actor: { sessionId } });
      for (const [label, args] of [['層を省いた', {}], ['layer: "bot"', { layer: 'bot' }], ['別の bot の層', { layer: 'b_other' }]]) {
        const r = await write(args);
        t.ok(`memory.write（bot の会話・${label}）: 断りに使える値（self と自分の bot の id）を示す`, !r.ok && r.code === 'MEMORY_REJECTED' && JSON.stringify(r).includes('self') && JSON.stringify(r).includes(botId), JSON.stringify(r));
      }
      const en = await write({ layer: 'bot' }, 'en');
      t.ok('英語の会話でも、使える値を示す', !en.ok && en.code === 'MEMORY_REJECTED' && JSON.stringify(en).includes('self') && JSON.stringify(en).includes(botId) && !/[ぁ-ん]/.test(JSON.stringify(en)), JSON.stringify(en));
      const user = await write({ layer: 'user' });
      t.ok('廃した user 層の断りは今までどおり（user 層はなくなったと示す）', !user.ok && user.code === 'MEMORY_REJECTED' && !JSON.stringify(user).includes(botId), JSON.stringify(user));
      const plainAgent = await write({}, 'ja', 's_plain_agent');
      t.ok('bot の会話でない AI が層を省いたときは、bot の層の案内ではなく、層が使えない断り', !plainAgent.ok && plainAgent.code === 'MEMORY_REJECTED' && !JSON.stringify(plainAgent).includes('self'), JSON.stringify(plainAgent));
      const ok = await write({ layer: 'self' });
      t.ok('layer: self は通り、自分の bot の層に書く', written.length === 1 && written[0].layer === botId, JSON.stringify({ ok, written }));
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
