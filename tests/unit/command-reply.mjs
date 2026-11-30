import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { createSessionListRefresh, REFRESH_REPLY_TIMEOUT_MS } from '../../web/session-list-sync.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';

export const name = 'command-reply';
export const title = '画面のコマンドの返事: 操作が投げても返事をし、画面の取り直しは返事が来なければ時間切れにする';

// 返事の来ないコマンドが 1 本あると、画面の refresh() は走っている分の終わりを待つので以後ずっと止まり、
// 脇の「移動中」が消えず、新しい会話の最初の送信も「会話ができしだい送ります」のまま進まなかった（0.12.0-beta.4）
export default async function (t) {
  const server = await fs.readFile(new URL('../../core/server.mjs', import.meta.url), 'utf8');
  // `return viaOp(...)` は try の catch と finally（更新の門）を素通りする
  const bare = server.split(/\r?\n/).map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => /\bviaOp\(/.test(line) && !/await viaOp\(/.test(line) && !/const viaOp =/.test(line) && !/^\s*\/\//.test(line));
  t.ok('WS のコマンドの viaOp はすべて await して返す', bare.length === 0, bare.map(({ n, line }) => `${n}: ${line.trim()}`).join(' / '));
  const viaOpBody = server.slice(server.indexOf('const viaOp = async'), server.indexOf('let releaseUpdateGate;'));
  t.ok('viaOp は操作が投げたときも返事をする', /catch \(err\)[\s\S]*reply\(false/.test(viaOpBody));

  const transportSource = await fs.readFile(new URL('../../web/transport.mjs', import.meta.url), 'utf8');
  const start = transportSource.indexOf('function createTransport(');
  const code = transportSource.slice(start, transportSource.indexOf('\n}', start) + 2);
  const sent = [], timers = new Map();
  let timerSeq = 0;
  const socket = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  const context = vm.createContext({
    WebSocket: { OPEN: 1 },
    setTimeout: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(`${code}\nthis.create = createTransport;`, context);
  const wire = context.create({ message: key => `app.${key}`, canSend: () => true });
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
