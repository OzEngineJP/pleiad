// bot の候補選びは、上限で断られた枠の記録を「後回し」にだけ使う（候補からは外さない）。
// 候補 A・B のうち A に記録があるときは B へ送り、A・B の両方に記録があれば段の順の先頭（A）へ送る。
// 実サーバー + fake バックエンド（LIMIT_TURN で上限を断る。LLM は呼ばない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-bot-slot-defer';
export const title = 'bot の候補選び: 上限で断られた記録は後回しにだけ使い、記録の無い候補を先に・全部に記録があれば段の順の先頭へ送る';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-bot-slot-defer-'));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_ROUTING_USAGE: 'on' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const call = (op, args) => c.cmd('invoke', { op, args });
  const A = 'fake:smart';
  const B = 'fake:fast';
  try {
    await call('settings.set', { key: 'botEnabled', value: true });
    const bot = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', model: 'smart' });
    const setRouting = async (tiers) => {
      const view = await call('bots.routing', { botId: bot.id });
      const settings = { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: tiers }, efforts: { level_1: {} } };
      await call('bots.setRouting', { botId: bot.id, settings, version: view.version });
    };
    // 送ってターンの終わりを待ち、そのターンを走らせた会話のモデルを返す
    const postTurn = async (text) => {
      const from = c.mark();
      await call('channels.post', { channelId: bot.dmChannelId, text });
      const ev = await c.waitFor((e) => e.type === 'turnEnd', { from, ms: 30_000 });
      const row = (await c.cmd('listSessions')).find((r) => r.id === ev.sessionId);
      return { outcome: ev.outcome, model: row?.model ?? null };
    };
    const future = () => Date.now() + 3 * 3600_000;

    // A だけを候補にして上限で断らせる（次の候補が無いので、そのターンは失敗で終わる）
    await setRouting([A]);
    const refusedA = await postTurn(`LIMIT_TURN:${future()}`);
    t.ok('前提: 候補 A で走ったターンが上限で断られる', refusedA.outcome === 'limited' && refusedA.model === 'smart', JSON.stringify(refusedA));

    // A に断られた記録があるとき、次の @ は記録の無い B へ送る
    await setRouting([A, B]);
    const toB = await postTurn('control-info');
    t.ok('A に断られた記録があるとき、次の @ は B へ送る（A を外さず後回しにする）', toB.outcome === 'ok' && toB.model === 'fast', JSON.stringify(toB));

    // B も上限で断らせる（B だけを候補にして、次の候補へ切り替えない）
    await setRouting([B]);
    const refusedB = await postTurn(`LIMIT_TURN:${future()}`);
    t.ok('前提: 候補 B で走ったターンも上限で断られる', refusedB.outcome === 'limited' && refusedB.model === 'fast', JSON.stringify(refusedB));

    // A・B の両方に記録があるときは、段の順の先頭（A）へ送る
    await setRouting([A, B]);
    const toA = await postTurn('control-info');
    t.ok('A・B の両方に断られた記録があるときは、段の順の先頭（A）へ送る', toA.outcome === 'ok' && toA.model === 'smart', JSON.stringify(toA));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
