import assert from 'node:assert/strict';
import { createTransport } from '../../web/transport.mjs';
import { withServer } from '../lib/server-harness/server.mjs';
import { sleep } from '../lib/ws-client.mjs';
import { createSessionListRefresh, REFRESH_REPLY_TIMEOUT_MS } from '../../web/session-list-sync.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';

export const name = 'command-reply';
export const title = '画面のコマンドの返事: 操作が投げても返事をし、画面の取り直しは返事が来なければ時間切れにする';

// 返事の来ないコマンドが 1 本あると、画面の refresh() は走っている分の終わりを待つので以後ずっと止まり、
// 脇の「移動中」が消えず、新しい会話の最初の送信も「会話ができしだい送ります」のまま進まなかった（0.12.0-beta.4）
export default async function (t) {
  await withServer(async (client, run) => {
    await run('throw');
    await assert.rejects(client.cmd('listSessions', {}, { ms: 5000 }), { code: 'FIXTURE', message: 'fixture failure' });
    t.ok('操作が例外を返した後も一覧を再取得できる', Array.isArray(await client.cmd('listSessions')));
    const { sessionId } = await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() });
    await run('holdDelete');
    const deletion = client.cmd('deleteSession', { sessionId });
    try {
      t.ok('会話を削除中は更新を開始できない', await run('duringDelete') === false);
    } finally { await run('release'); }
    await deletion;
    t.ok('削除が終われば更新を開始できる', await run('lock') === true);

    // ドレイン: 更新の準備は新しい書き込みを先に断り、走っている短い操作が終われば lock を通す
    const second = (await client.cmd('newSession', { backend: 'fake', cwd: process.cwd() })).sessionId;
    await run('holdDelete');
    const drainingDeletion = client.cmd('deleteSession', { sessionId: second });
    let drained;
    try {
      await run('drainLock');
      const preparing = /更新の準備中|Preparing an update/;
      let refusedNewWrite = false;
      for (let tries = 0; tries < 80 && !refusedNewWrite; tries++) {
        try { await client.cmd('deleteSession', { sessionId: 'missing' }, { ms: 1000 }); }
        catch (error) { refusedNewWrite = preparing.test(String(error?.message ?? error)); }
        if (!refusedNewWrite) await sleep(25);   // wait: update-lock が新規着手を止めるまで
      }
      t.ok('ドレインの間は新しい書き込みを断つ（古い操作だけを待つ）', refusedNewWrite);
      await assert.rejects(client.cmd('newSession', { backend: 'fake', cwd: process.cwd() }), preparing);
    } finally {
      [drained] = await Promise.all([run('finishDrain'), drainingDeletion]);
    }
    t.ok('削除が完了してから更新ロックが成功する', drained.ok === true && drained.deleteFinished,
      JSON.stringify(drained));
  });
  const original = { setTimeout, clearTimeout };
  try {
    const sent = [], timers = new Map();
    let timerSeq = 0;
    const socket = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
    globalThis.setTimeout = (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; };
    globalThis.clearTimeout = id => timers.delete(id);
    const wire = createTransport({ message: key => 'app.' + key, canSend: () => true });
    wire.attach(socket, { open() {}, close() {} });
    const reply = result => socket.onmessage({ data: JSON.stringify({ kind: 'response', id: sent.at(-1).id, ok: true, result }) });

    const late = wire.request('listSessions', {}, { timeoutMs: 60_000 });
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].ms, 60_000);
    const [[firstId, first]] = timers;
    timers.delete(firstId);
    first.fn();
    await assert.rejects(late, /app\.noReply/);
    reply(['late']);
    t.ok('時間内に返事が無ければ失敗にし、その後の返事を無視する', timers.size === 0);

    const answered = wire.request('listSessions', {}, { timeoutMs: 60_000 });
    reply(['row']);
    assert.deepEqual(Array.from(await answered), ['row']);
    t.ok('返事が来れば時間切れの見張りを外す', timers.size === 0);

    const untimed = wire.request('setStatus', {});
    const withoutTimer = timers.size === 0;
    reply(true);
    t.ok('timeoutMs を渡さないコマンドは今までどおり待つ（見張りを付けない）', withoutTimer && await untimed);
  } finally { Object.assign(globalThis, original); }
  const options = new Map();
  const actions = createSidebarActions(async (command, args, wait) => {
    options.set(command, wait);
    if (command === 'listSessions') return [];
  });
  const refresh = createSessionListRefresh({
    actions, hasBackends: () => true, publishRows() {}, publishStatuses() {}, publishPrefs() {},
  });
  await refresh.refresh();
  const timeoutMs = REFRESH_REPLY_TIMEOUT_MS;
  assert.deepEqual(options.get('listSessions'), { timeoutMs, bulk: true });
  assert.deepEqual(options.get('listStatuses'), { timeoutMs });
  assert.deepEqual(options.get('prefs'), { timeoutMs });
  t.ok('取り直しの一覧・状態・設定は時間切れ付きで読む', true);
}
