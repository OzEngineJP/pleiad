// bot のスレッドで、候補の全部が使用量の上限で止まったとき。実サーバー + fake バックエンド（LLM は呼ばない）。
//   - 止まっていると分かっている接続先（断られた記録のある候補）へは切り替えない。切り替えの投稿も会話も増え続けない
//   - 上限で止まった知らせは 1 回だけ。止まっている間に届いた子の完了の知らせも含め、入力は預かる
//   - いちばん早い接続先が戻ったら、預かった入力で 1 回だけ続きが始まる
// 委譲の子の結果や題に LIMIT_TURN を入れて、その完了の知らせで始まる親のターンを断らせる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'server-bot-limit-switch';
export const title = 'bot の上限: 止まっている接続先を行き来せず、入力を預かって解除の後に 1 回だけ続ける';

const delegation = (name, args) => `ply:${JSON.stringify({ name, arguments: args })}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-bot-limit-switch-'));
  const gates = await createFakeGates(scratch);
  const flag = path.join(scratch, 'fault-');
  const preload = new URL('../lib/bot-routing-preload.mjs', import.meta.url).href;
  let server, c;
  const call = (op, args) => c.cmd('invoke', { op, args });
  const raise = name => fs.writeFile(flag + name, '');
  const until = async (check, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const value = await check();
      if (value) return value;
    }
    return null;
  };

  try {
    // 最短の保留（60 秒）は、試験では 1 秒にする
    server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_ROUTING_USAGE: 'on', PLEIAD_BOT_FAULT: flag,
      PLEIAD_BOT_MIN_HOLD: '1000', NODE_OPTIONS: `--import=${preload}`, ...gates.env } });
    c = await open({ port: server.port, token: server.token, autoAllow: true });
    await call('settings.set', { key: 'botEnabled', value: true });

    // 接続先 1・2・3
    const tiers = ['fake:smart', 'fake:fast', 'fake:tiny'];
    const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', model: 'smart' });
    const setRouting = async list => {
      const view = await call('bots.routing', { botId: bot.id });
      await call('bots.setRouting', { botId: bot.id, version: view.version,
        settings: { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: list }, efforts: { level_1: {} } } });
    };
    const read = threadId => call('channels.read', { channelId: bot.dmChannelId, threadId });
    const post = (text, threadId) => call('channels.post', { channelId: bot.dmChannelId, text, ...(threadId ? { threadId } : {}) });
    const turnOf = async (text, threadId) => {
      const from = c.mark();
      const root = await post(text, threadId);
      const ended = await c.waitFor(e => e.type === 'turnEnd', { from, ms: 30_000 });
      return { root: threadId ?? root.id, sessionId: ended.sessionId };
    };
    const currentOf = async threadId => (await read(threadId)).threads?.[0]?.sessions?.[bot.id] ?? null;
    const limitPosts = posts => posts.filter(p => p.author?.kind !== 'human' && !p.notice && /上限/.test(p.text));
    const switches = posts => posts.filter(p => p.notice?.kind === 'limitSwitched').length;
    // bot の会話のターン（委譲の子のターンは数えない）
    const turnsSince = from => c.events.slice(from).filter(e => e.type === 'turnEnd' && !e.delegated);
    const shape = posts => JSON.stringify(posts.map(p => ({ text: p.text.slice(0, 80), state: p.state, notice: p.notice?.kind })));

    // 接続先 3 に、少し後で戻る上限の記録を付ける
    await setRouting([tiers[2]]);
    const returns = Date.now() + 25_000;
    await turnOf(`LIMIT_TURN:${returns}`);
    await setRouting(tiers);
    await raise('new-session');

    // 子 B は後（接続先が全部止まった後）で終わり、子 A はすぐ終わって、その知らせのターンが断られる
    const far = Date.now() + 3 * 3600_000;
    const parent = await turnOf(delegation('pleiad_delegate', { kind: 'mechanical', backend: 'fake', title: `子 B LIMIT_TURN:${far}`,
      task: `steps:${JSON.stringify({ steps: [{ gate: 'late', text: '終わり' }] })}` }));
    const thread = parent.root;
    await turnOf(delegation('pleiad_delegate', { kind: 'mechanical', backend: 'fake', title: '子 A', task: `echo:LIMIT_TURN:${far}` }), thread);

    // 直っていなければ接続先 1・2 を行き来し続ける。3 回切り替わったら抜ける
    await until(async () => { const { posts } = await read(thread); return switches(posts) >= 3 || limitPosts(posts).length; }, 10_000);
    const parkedAt = c.mark();
    const parkedSession = await currentOf(thread);
    await sleep(2_000);
    {
      const { posts } = await read(thread);
      t.ok('止まっている接続先へ戻らない（切り替えは記録の無い接続先 2 への 1 回だけ）', switches(posts) === 1, `切り替え ${switches(posts)} 回`);
      t.ok('全部の接続先が止まったら、いつ続けるかを添えた知らせが 1 回だけ出る',
        limitPosts(posts).length === 1 && limitPosts(posts)[0].text.includes('続けます'), shape(posts));
      t.ok('全部の接続先が止まっている間、ターンも会話も増えない',
        turnsSince(parkedAt).length === 0 && await currentOf(thread) === parkedSession, JSON.stringify(turnsSince(parkedAt).map(e => e.sessionId)));
    }

    // 止まっている間に、もう 1 人の子が終わる
    const lateFrom = c.mark();
    await gates.open('late');
    const lateTurn = await until(async () => turnsSince(lateFrom).find(e => e.sessionId === parkedSession), 10_000);
    await sleep(1_500);
    {
      const { posts } = await read(thread);
      t.ok('止まっている間に終わった子の知らせでは、切り替えも知らせの投稿も会話も増えない',
        Boolean(lateTurn) && switches(posts) === 1 && limitPosts(posts).length === 1 && await currentOf(thread) === parkedSession, shape(posts));
    }

    // 接続先 3 が戻る
    await raise('accept-tiny');
    t.ok('前提: 接続先 3 が戻る前にここまで済んでいる', Date.now() < returns);
    const resumeFrom = c.mark();
    const resumed = await until(async () => turnsSince(resumeFrom)[0], returns - Date.now() + 15_000);
    t.ok('接続先が戻る時刻までは続けず、戻ったら続きが始まる', Boolean(resumed) && Date.now() >= returns, `resumed=${Boolean(resumed)} ${Date.now() - returns}ms`);
    await sleep(2_000);
    {
      const current = await currentOf(thread);
      const history = JSON.stringify((await c.cmd('loadSession', { sessionId: current })).messages ?? []);
      t.ok('続きは 1 回だけ', turnsSince(resumeFrom).length === 1, JSON.stringify(turnsSince(resumeFrom).map(e => e.sessionId)));
      t.ok('続きは戻った接続先の会話で、預かった 2 人分の知らせを受け取る', current !== parkedSession && history.includes('子 A') && history.includes('子 B'), history.slice(0, 600));
      t.ok('続きのあとも、上限の知らせは増えない', limitPosts((await read(thread)).posts).length === 1, shape((await read(thread)).posts));
    }
  } finally {
    c?.close();
    await server?.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
