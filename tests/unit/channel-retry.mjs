// 失敗した bot の返事の［やり直す］（channels.retry）。画面は失敗した投稿の id だけを渡し、
// やり直しの元はサーバーが決める。起床で始まったターンでは取り下げ・巻き戻しをせず、
// 人の返信へ直接応えて失敗したターンでは、これまでの送り直しと同じく人の返信を送り直す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { retrySource, retryFailed } from '../../web/channels/retry.mjs';

export const name = 'channel-retry';
export const title = '失敗した bot の返事のやり直し: 画面は元を選ばない・起床の失敗は巻き戻さない・人の返信の失敗は送り直す';

const MIN = 60_000;
const until = async (fn, { ms = 20_000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(50); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 600)}`);
};

export default async function (t) {
  // ---- (a) 画面は、読み込んだ一部の投稿から「元」を選ばない。失敗した投稿の id だけをサーバーへ渡す
  {
    const root = { id: 'p_root', author: { kind: 'human' }, text: '最初の依頼' };
    const done = { id: 'p_done', author: { kind: 'bot', botId: 'b_owl' }, state: 'done' };
    const failed = { id: 'p_failed', author: { kind: 'bot', botId: 'b_owl' }, state: 'failed', turn: { botId: 'b_owl', sessionId: 's1' } };
    const source = retrySource([root, done, failed], failed);
    const calls = [];
    await retryFailed({ host: { invoke: async (op, args) => { calls.push([op, args]); return { action: 'continued' }; } }, channel: { id: 'c_1', kind: 'channel' }, threadId: root.id, failed, source });
    t.ok('根が画面にあっても根をやり直しの元にせず、失敗した投稿の id を channels.retry へ渡す',
      source?.id === failed.id && calls.length === 1 && calls[0][0] === 'channels.retry' && calls[0][1].postId === failed.id && !calls[0][1].text,
      JSON.stringify({ source, calls }));
  }

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channel-retry-'));
  let server = null, c = null;
  try {
    const dataDir = path.join(tmp, 'data');
    const clockFile = path.join(tmp, 'clock');
    const T0 = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const setClock = (ms) => fs.writeFile(clockFile, String(ms));
    await setClock(T0);
    server = await startServer({
      env: {
        PLEIAD_BACKENDS: 'fake', TEST_ROUTINES_CLOCK: clockFile,
        NODE_OPTIONS: `--loader="${pathToFileURL(path.join(ROOT, 'tests/lib/routines-clock-loader.mjs')).href}"`,
      },
      dataDir, timeoutMs: 60_000,
    });
    c = await open({ port: server.port, token: server.token });
    const call = (op, args) => c.cmd('invoke', { op, args });
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const dev = await call('channels.create', { name: 'dev', members: [owl.id] });
    const read = () => call('channels.read', { channelId: dev.id, threadId: root.id, limit: 100 });
    const posts = async () => (await read()).posts;
    const op = (id, args) => ({ name: 'call_op', arguments: { op: id, args } });

    // ---- (b) 予約の起床で始まり、完了した bot の投稿の後で失敗したターン: 取り下げず・巻き戻さず、今の会話へ続きを促す
    var root = await call('channels.post', { channelId: dev.id, text: `@Owl control:${JSON.stringify(op('brain.wakeAdd', { inMin: 30, note: 'fail-auth' }))}` });
    const reserved = await until(async () => (await posts()).find((p) => p.turn?.botId === owl.id && p.state === 'done'), { label: '予約を作った返事' });
    const sessionId = (await read()).threads[0].sessions[owl.id];
    await setClock(T0 + 30 * MIN + 5_000);
    const wakeFailed = await until(async () => (await posts()).find((p) => p.turn?.botId === owl.id && p.state === 'failed'), { label: '起床のターンの失敗' });
    const beforeContinue = await posts();
    const beforeHistory = (await c.cmd('loadSession', { sessionId })).messages;
    const continued = await call('channels.retry', { channelId: dev.id, postId: wakeFailed.id, clientId: 'retry-continue-1' });
    t.ok('起床で始まった失敗は送り直しにせず、同じ会話へ継続の知らせを届ける', continued.action === 'continued' && continued.sessionId === sessionId, JSON.stringify(continued));
    await until(async () => (await c.cmd('loadSession', { sessionId })).messages.some((m) => m.kind === 'contextNote' && m.tag === 'inner' && (m.body ?? '').includes('前のターンは') && (m.body ?? '').includes('続きから進めて')), { label: '継続の知らせ' });
    const afterContinue = await posts();
    t.ok('継続では、予約を作った完了済みの返事も失敗の投稿も取り下げない',
      beforeContinue.every((p) => afterContinue.some((x) => x.id === p.id)) && afterContinue.some((p) => p.id === reserved.id) && afterContinue.some((p) => p.id === wakeFailed.id),
      JSON.stringify({ before: beforeContinue.map((p) => [p.id, p.text, p.state]), after: afterContinue.map((p) => [p.id, p.text, p.state]) }));
    const continuedHistory = (await c.cmd('loadSession', { sessionId })).messages;
    t.ok('会話は巻き戻らない（前の行が残り、継続の知らせが後ろに付く）',
      continuedHistory.length > beforeHistory.length && beforeHistory.every((m) => !m.uuid || continuedHistory.some((x) => x.uuid === m.uuid)),
      JSON.stringify({ before: beforeHistory.length, after: continuedHistory.length }));

    // ---- (c) 人のスレッド返信へ直接応えて失敗したターン: 既存の送り直しと同じく、その人の返信を送り直す
    const h = await call('channels.post', { channelId: dev.id, threadId: root.id, text: 'fail-auth' });
    const directFailed = await until(async () => (await posts()).find((p) => p.turn?.botId === owl.id && p.state === 'failed' && p.id !== wakeFailed.id), { label: '人の返信への失敗' });
    const resent = await call('channels.retry', { channelId: dev.id, postId: directFailed.id, clientId: 'retry-resend-1' });
    t.ok('人の返信への直接の失敗は、既存の送り直しを使う', resent.action === 'resent' && resent.post?.text === 'fail-auth' && resent.post?.threadId === root.id, JSON.stringify(resent));
    const afterResend = await posts();
    t.ok('送り直しでは元の人の返信と失敗の投稿が取り下げられ、同じ本文の人の返信が書かれる',
      !afterResend.some((p) => p.id === h.id) && !afterResend.some((p) => p.id === directFailed.id) && afterResend.some((p) => p.id === resent.post.id && p.author.kind === 'human' && p.text === 'fail-auth'),
      JSON.stringify(afterResend.map((p) => [p.id, p.text, p.state, p.author.kind])));
    t.ok('送り直しでも、H の前に終わっていた bot の返事は残る', afterResend.some((p) => p.id === reserved.id), JSON.stringify(afterResend.map((p) => [p.id, p.text])));
    t.ok('サーバーのログに例外が出ていない', !/Unhandled|TypeError|ReferenceError/.test(server.tail(80)), server.tail(30));
  } finally {
    c?.close();
    await server?.stop().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
