// ログイン切れの印（pleiad-usage-expired.json）の付いた接続先は、ログインし直すまで自動の選択でも bot の接続先の選択でも選ばない（docs/specs/host.md）。
// fake バックエンド（台本は LLM を呼ばない）と、使用量の台本（PLEIAD_FAKE_QUOTA）でサーバー全体を通す
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { claudeAccountServerEnv, seedClaudeAccount } from '../lib/claude-account-seed.mjs';

export const name = 'server-expired-account-routing';
export const title = 'ログイン切れの印の付いた接続先は選ばない: 候補の状態・bot の接続先の選択（会話の作成）・委譲の自動選択';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-expired-routing-'));
  const dataDir = path.join(scratch, 'data');
  const EXPIRED = 'acct-cccccccccccc';
  const WORK = 'acct-dddddddddddd';
  await seedClaudeAccount(dataDir, '切れた private', { id: EXPIRED });
  await seedClaudeAccount(dataDir, '仕事用', { id: WORK });
  await fs.writeFile(path.join(dataDir, 'claude-usage', EXPIRED, 'pleiad-usage-expired.json'), JSON.stringify({ at: '2026-12-17T00:00:00.000Z', reason: 'no-login' }) + '\n');
  // 使用量の台本: ログイン中・期限切れの接続先・生きている接続先。checkedAt は取得した時刻（古さの判定に使う）
  const quotaFile = path.join(scratch, 'quota.json');
  await fs.writeFile(quotaFile, JSON.stringify({ windows: [], checkedAt: Date.now(), accounts: [
    { accountId: null, label: 'ログイン中のアカウント', windows: [] },
    { accountId: EXPIRED, label: '切れた private', windows: [] },
    { accountId: WORK, label: '仕事用', windows: [] },
  ] }));
  const server = await startServer({ dataDir, env: { ...await claudeAccountServerEnv(path.join(scratch, 'fake-cli')),
    PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_QUOTA: quotaFile, PLEIAD_ROUTING_USAGE: 'on' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const call = (op, args) => c.cmd('invoke', { op, args });
  const wait = async (check, ms = 30_000) => {
    const end = Date.now() + ms; let last;
    while (Date.now() < end) { last = await check(); if (last) return last; await sleep(50); }
    throw new Error('timed out: ' + JSON.stringify(last ?? null)?.slice(0, 500));
  };
  try {
    await call('settings.set', { key: 'botEnabled', value: true });
    const bot = await call('bots.create', { name: 'Owl', backend: 'fake' });
    const view = await call('bots.routing', { botId: bot.id });
    const candidateExpired = `fake@${EXPIRED}:smart`;
    const candidateWork = `fake@${WORK}:smart`;
    const settings = { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: [candidateExpired, candidateWork] }, efforts: { level_1: {} } };
    await call('bots.setRouting', { botId: bot.id, settings, version: view.version });
    // 使用量の取り置きが期限切れの印を読むまで待つ（候補の状態に出る）
    let states = [];
    await wait(async () => {
      const r = await call('bots.routing', { botId: bot.id });
      states = r.candidates ?? [];
      return states.find(s => s.candidate === candidateExpired)?.reason === 'login_expired'
        && states.find(s => s.candidate === candidateWork)?.usable === true;
    });
    t.ok('候補の状態: 期限切れの接続先は login_expired で使えず、生きている接続先は使える',
      states.find(s => s.candidate === candidateExpired)?.usable === false && states.find(s => s.candidate === candidateExpired)?.reason === 'login_expired'
      && states.find(s => s.candidate === candidateWork)?.usable === true, JSON.stringify(states));

    // bot の接続先の選択: 先頭の候補が期限切れでも、会話を作るときに飛ばして次の接続先で作る
    await call('channels.post', { channelId: bot.dmChannelId, text: 'echo:hello' });
    const dm = await wait(async () => {
      const fresh = await call('bots.get', { botId: bot.id });
      if (!fresh.dmSessionId) return null;
      const rows = await c.cmd('listSessions');
      const row = rows.find(r => r.id === fresh.dmSessionId);
      const posts = (await call('channels.read', { channelId: bot.dmChannelId })).posts.filter(p => p.author?.kind === 'bot' && p.state === 'done');
      return row && posts.length ? { row, posts } : null;
    });
    t.ok('bot の会話は期限切れの接続先を選ばず、次の接続先（仕事用）で作られて応答する',
      dm.row.claudeAccount === WORK && dm.posts.some(p => /hello/i.test(p.text ?? '')),
      JSON.stringify({ account: dm.row.claudeAccount, posts: dm.posts.map(p => p.text) }));

    // 委譲の自動選択（delegationRouting の候補の状態）でも、期限切れの接続先は login_expired で飛ばす
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: [candidateExpired, candidateWork], t2: [candidateWork], t3: [candidateWork], t4: [candidateWork] } } });
    const routing = await wait(async () => {
      const r = await c.cmd('delegationRouting', { refresh: true });
      const rows = r.candidates ?? [];
      return rows.find(s => s.candidate === candidateExpired)?.reason === 'login_expired' ? r : null;
    });
    t.ok('委譲の候補の状態でも、期限切れの接続先は login_expired で使えない',
      routing.candidates.find(s => s.candidate === candidateExpired)?.usable === false
      && routing.candidates.find(s => s.candidate === candidateExpired)?.reason === 'login_expired', JSON.stringify(routing.candidates));
  } finally {
    c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
