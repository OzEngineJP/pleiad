// bot の記憶の「発言に関係する記憶」は、人が打った本文だけで引く。Pleiad が人の代わりに送る定型文（再開・Chrome を戻した続き）では引かない（Devin Review・PR #690）。
// 委譲でない bot の会話（DM）を実サーバーで通す。fake バックエンドと偽の Chrome だけ（LLM は呼ばない）。
//   記憶 M1（再開の文に近い）・M2（Chrome を戻した続きの文に近い）を、始めの核に入らない形（段なし）で書く →
//   DM のターンを中断 → 再開（定型文）→ Chrome を引き継いで戻す（定型文）→
//   その後に人が M1・M2 に近い本文を打つと、2 件とも「関係する記憶」として初めて届く（定型文の回で届いていれば、この会話で渡し済みとして除かれ、ここに出ない）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakeChrome } from '../lib/fake-chrome.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';

export const name = 'server-bot-notyped';
export const title = 'bot の会話（委譲でない）の再開・Chrome を戻した続きの定型文では、関係する記憶を引かない・渡し済みにしない';

const M1 = '佐藤さんは中断した後、途中だった操作の結果を確かめてから続きを進める';
const M2 = 'Chrome のウィンドウの操作を終えました、と佐藤さんが言うときは画面を戻している';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-bot-notyped-'));
  const chrome = await startFakeChrome();
  await fs.writeFile(path.join(chrome.userDataDir, 'Local State'), JSON.stringify({ profile: { last_used: 'Default', info_cache: { Default: { name: '個人' } } } }));
  const dataDir = path.join(scratch, 'data');
  await fs.mkdir(dataDir);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_CHROME_USER_DATA: chrome.userDataDir, FAKE_COMPUTER_SLICE_MS: '800', FAKE_PARENT_PORT_LOG: path.join(scratch, 'parent-port.ndjson') },
    dataDir, entry: path.join(ROOT, 'tests/lib/parent-port-server.mjs') });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const call = (op, args) => c.cmd('invoke', { op, args });
  const wait = async (check, ms = 30_000) => {
    const end = Date.now() + ms; let last;
    while (Date.now() < end) { last = await check(); if (last) return last; await sleep(50); }
    throw new Error('timed out: ' + JSON.stringify(last ?? null)?.slice(0, 500));
  };
  const idle = (sessionId) => wait(async () => {
    const items = await c.cmd('listMessages', { sessionId });
    const work = await c.cmd('running');
    return !work.turns.some((x) => x.sessionId === sessionId) && !items.some((m) => m.status === 'queued' || m.status === 'sending');
  });
  try {
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    await call('bots.update', { botId: owl.id, pulse: { on: false } });
    await call('memory.write', { layer: owl.id, text: M1, sources: [] });
    await call('memory.write', { layer: owl.id, text: M2, sources: [] });

    // ---- DM のターンを中断する
    const from = c.mark();
    const root = await call('channels.post', { channelId: owl.dmChannelId, text: 'slow' });
    const dm = await wait(async () => (await call('channels.read', { channelId: owl.dmChannelId, threadId: root.id })).threads[0]?.sessions?.[owl.id] ?? null);
    await c.waitFor((e) => e.type === 'activity' && e.sessionId === dm, { from, ms: 20_000 });
    await c.cmd('abort', { sessionId: dm, reason: 'update' });
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === dm, { from, ms: 20_000 });
    await idle(dm);
    t.ok('DM は委譲の会話ではない（bot の会話）', (await c.cmd('listSessions')).find((s) => s.id === dm)?.bot?.kind === 'thread');

    // ---- 再開（定型文）
    const resumed = await wait(() => c.cmd('resume', { sessionId: dm }).catch((e) => (/実行中/.test(e.message) ? null : Promise.reject(e))));
    t.ok('再開は理由の文を送る', resumed.sent === 'text', JSON.stringify(resumed));
    await idle(dm);

    // ---- Chrome を引き継いで戻す（定型文）
    await c.cmd('chromeConnect');
    await wait(() => c.events.some((e) => e.type === 'chromeBrowser' && e.state === 'connected'));
    // DM の bot が人に Chrome の操作を頼む（hand_to_user）。待ちの切れ目でターンが終わり、カードが残る
    await call('channels.post', { channelId: owl.dmChannelId, threadId: root.id, text: `browser:${JSON.stringify({ name: 'hand_to_user', arguments: { reason: 'login', message: 'ログインしてください' } })}` });
    await wait(() => c.waitingCards.some((row) => row.sessionId === dm && !row.relay));
    await idle(dm);
    await c.cmd('watchSession', { sessionId: dm });
    await c.cmd('chromeNavigate', { sessionId: dm, action: 'new', input: 'https://site.example/login' });
    await c.cmd('watchSession', { sessionId: null });
    await c.cmd('chromeTakeOver', { sessionId: dm, by: 'device', width: 390, height: 700, scale: 2 });
    const mark = c.mark();
    await c.cmd('chromeResume', { sessionId: dm });
    await wait(() => c.since(mark).some((e) => e.type === 'userMessage' && e.sessionId === dm && /続けてください/.test(e.text ?? '')));
    await idle(dm);
    const users = (await c.cmd('loadSession', { sessionId: dm })).messages.filter((m) => m.role === 'user' && !m.kind).map((m) => m.text ?? '');
    t.ok('定型文は 2 回とも、人の発言として DM に届いている（再開・Chrome を戻した続き）', users.some((x) => x.includes('中断しました')) && users.some((x) => x.includes('Chrome のウィンドウの操作を終えました')), JSON.stringify(users));

    // ---- 人が打つと、初めて関係する記憶として届く
    await call('channels.post', { channelId: owl.dmChannelId, threadId: root.id, text: `notes:${M1}。${M2}` });
    const reply = await wait(async () => {
      const posts = (await call('channels.read', { channelId: owl.dmChannelId, threadId: root.id })).posts.filter((p) => p.author?.kind === 'bot' && p.state === 'done' && p.text?.startsWith('['));
      return posts.at(-1) ?? null;
    });
    const context = JSON.parse(reply.text).find((n) => n.startsWith('<pleiad-turn-context>')) ?? '';
    const related = context.split('\n').filter((l) => l.startsWith('- '));
    t.ok('人が打った本文で、M1・M2 とも関係する記憶として届く（定型文の回で渡し済みになっていない）', related.some((l) => l.includes(M1)) && related.some((l) => l.includes(M2)), context);
  } finally {
    c.close(); await server.stop(); await cleanupTestHolder(dataDir); await chrome.stop(); await fs.rm(scratch, { recursive: true, force: true });
  }
}
