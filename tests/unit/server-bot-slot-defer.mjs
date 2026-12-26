// bot の候補選びは、上限で断られた枠の記録を「後回し」にだけ使う（候補からは外さない）。
// 先頭の候補のエージェントが無効なら、次の候補で動く（承認モードは強くならない）。
// 候補 A・B のうち A に記録があるときは B へ送り、A・B の両方に記録があれば段の順の先頭（A）へ送る。
// 実サーバー + fake バックエンド（LIMIT_TURN で上限を断る。LLM は呼ばない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openPlaces } from '../../core/place/index.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-bot-slot-defer';
export const title = 'bot の候補選び: 無効のエージェントは飛ばす・上限で断られた記録は後回しにだけ使い、記録の無い候補を先に・全部に記録があれば段の順の先頭へ送る';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-bot-slot-defer-'));
  let server, c;
  const flag = path.join(scratch, 'fault-');
  const preload = new URL('../lib/bot-routing-preload.mjs', import.meta.url).href;
  const boot = async () => {
    server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_ROUTING_USAGE: 'on', PLEIAD_BOT_FAULT: flag, NODE_OPTIONS: `--import=${preload}` } });
    c = await open({ port: server.port, token: server.token, autoAllow: true });
  };
  const shutDown = async () => { c?.close(); await server?.stop(); };
  const call = (op, args) => c.cmd('invoke', { op, args });
  const A = 'fake:smart';
  const B = 'fake:fast';
  try {
    await boot();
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
      return { outcome: ev.outcome, model: row?.model ?? null, mode: row?.mode ?? null };
    };
    const future = () => Date.now() + 3 * 3600_000;

    const attempt = async (fault, text, threadId) => {
      if (fault) await fs.writeFile(flag + fault, '');
      try {
        const from = c.mark();
        const channelId = bot.dmChannelId;
        const root = await call('channels.post', { channelId, text, threadId });
        const end = await c.waitFor(e => e.type === 'turnEnd', { from, ms: fault === 'missing' ? 1500 : 15_000 }).catch(() => null);
        const row = end && (await c.cmd('listSessions')).find(r => r.id === end.sessionId);
        // ターン終了の通知から失敗の投稿が確定するまでに間がある。
        const read = () => call('channels.read', { channelId, threadId: threadId ?? root.id });
        let { posts } = await read();
        for (let i = 0; fault === 'expired' && end && !posts.some(p => p.state === 'failed') && i < 50; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          ({ posts } = await read());
        }
        return { root, row, posts };
      } finally {
        if (fault) await fs.unlink(flag + fault);
      }
    };
    await setRouting([A]);
    const missing = await attempt('missing', 'control-info');
    t.ok('候補が 1 つで未インストールなら開始しない', !missing.row && missing.posts.some(p => p.notice?.kind === 'noCandidate'));
    const expired = await attempt('expired', 'fail-auth');
    t.ok('候補が 1 つで使用量のログイン切れの印があっても、ターンの再ログイン案内が出る',
      expired.row && expired.posts.some(p => p.notice?.kind === 'loginExpired'
        && p.text.includes('接続先「ログイン中のアカウント」のログインが切れているため')
        && p.text.includes('設定 › エージェント設定の接続先でログインし直してください')));
    const single = await attempt('throw', 'echo:check');
    t.ok('候補が 1 つで確認が投げてもターンが始まる', single.row?.model === 'smart');
    await setRouting([A, B]);
    const first = await attempt(null, 'echo:first');
    const next = await attempt('throw', 'echo:check', first.root.id);
    t.ok('確認が投げても続きの会話とモデルを変えない', first.row?.model === 'smart' && next.row?.id === first.row.id && next.row.model === 'smart', next.row?.model);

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

    // 先頭の候補を、無効のエージェントにする（有効だった時に選び、後から無効にした形）
    const channel = await call('channels.create', { name: 'ops', members: [bot.id] });
    const setFirst = async (tiers) => {
      await shutDown();
      const places = await openPlaces({ dataDir: scratch, onError: (code) => { throw new Error(code); } });
      await places.of(null).write((mirror) => {
        const { data } = mirror.get('bot', bot.id);
        const run = { ...data.run, backend: 'claude', model: '', mode: 'default', routing: { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: tiers }, efforts: { level_1: {} } } };
        return [mirror.change('bot', bot.id, { ...data, run })];
      });
      places.close();
      await boot();
    };
    await setFirst(['claude:', B]);
    const skipped = await postTurn('control-info');
    t.ok('先頭の候補のエージェントが無効なら、次の候補で動く', skipped.outcome === 'ok' && skipped.model === 'fast' && skipped.mode === 'default', JSON.stringify(skipped));
    // Claude の auto は「迷ったら聞く」で、身代わりの auto は「聞かない」。名前ではなく強さで写す
    const routine = await call('routines.create', { name: 'r', botId: bot.id, channelId: channel.id, prompt: 'control-info', trigger: { kind: 'daily', at: '09:00' }, mode: 'auto' });
    const from = c.mark();
    await call('routines.run', { routineId: routine.id });
    const ended = await c.waitFor((e) => e.type === 'turnEnd', { from, ms: 30_000 });
    const ran = (await c.cmd('listSessions')).find((r) => r.id === ended.sessionId);
    t.ok('ルーティンも次の候補で動き、承認モードは同じ名前の強いモードにならない', ended.outcome === 'ok' && ran?.model === 'fast' && ran.mode === 'default', JSON.stringify({ outcome: ended.outcome, model: ran?.model, mode: ran?.mode }));
    const dry = await call('routines.run', { routineId: routine.id, dryRun: true });
    t.ok('試しの実行も次の候補の、読むだけのモードで動く', dry.state === 'done' && dry.mode === 'plan', JSON.stringify(dry));
    t.ok('先頭のエージェントが無効でも、無いモードは断る', await call('routines.update', { routineId: routine.id, mode: 'nope' }).then(() => false, (e) => /mode/.test(e.message)));

    for (const tiers of [['claude:', 'claude:opus'], ['claude:']]) {
      await setFirst(tiers);
      t.ok('試しの実行でも候補が使えないまま始めない', await call('routines.run', { routineId: routine.id, dryRun: true })
        .then(() => false, e => e.message.includes('使える候補')));
      const mark = c.mark();
      const root = await call('channels.post', { channelId: bot.dmChannelId, text: 'control-info' });
      t.ok('全部の候補が無効なら動かない', await c.waitFor((e) => e.type === 'turnStart' || e.type === 'turnEnd', { from: mark, ms: 1500 }).then(() => false, () => true));
      const { posts } = await call('channels.read', { channelId: bot.dmChannelId, threadId: root.id });
      const notices = posts.filter(p => p.notice?.kind === 'noCandidate' && p.notice.botId === bot.id);
      t.ok(`候補が${tiers.length}件で全滅したら投稿先に理由を一度だけ残す`, notices.length === 1 && notices[0].text.includes('使える候補'));
    }
  } finally {
    await shutDown();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
