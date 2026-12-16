// 作業のダイアログで、ホストに任せた子（根）を開いたときの形。実ブラウザー。
//   fake のサーバーは別の PC のホストを持てないので、サーバーが返す agentTasks の行に、ホストに任せたタスクの行を 1 つ足して読ませる
//   （ブラウザー側で JSON.parse の結果にだけ足す。サーバーとデータには触れない）。
//   1. 入力欄（本文・送信・添付・モデル）は出ない。入力欄の位置に「中断」だけが出る（#wkStopOnly・塗りの四角・名前は「中断」）
//   2. 見出しに「↗ ホストで開く」（手元の窓にホストのリモートの窓を開く入口がある場合）。押すと入口へ渡る
//   3. 中断を押すと cancelAgentTask がそのタスクへ届く（abort は送らない）
//   （終わったホストのタスクに中断が出ないことは tests/unit の work-stop が確かめる）
// 実行: node tests/browser/work-dialog-host-root.mjs   （WORK_DIALOG_HOST_ROOT_SHOTS=<dir> で画面も撮る）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

fs.mkdirSync(path.join(ROOT, 'temporary'), { recursive: true });
const base = fs.mkdtempSync(path.join(ROOT, 'temporary', 'work-dialog-host-root-'));
const work = path.join(base, 'work');
fs.mkdirSync(work);
const shots = process.env.WORK_DIALOG_HOST_ROOT_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const ab = (...args) => execFileSync(process.env.AGENT_BROWSER_BIN || 'agent-browser', args, { encoding: 'utf8', timeout: 60_000 });
const evaluate = (fn, arg) => {
  const code = `(${fn.toString()})(${JSON.stringify(arg) ?? ''})`;
  return JSON.parse(ab('eval', '--json', '--base64', Buffer.from(code).toString('base64'))).data.result;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wait = async (fn, label, ms = 30_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error(`timeout: ${label}`);
};
const shot = (name) => { if (shots) { try { ab('screenshot', path.join(shots, `${name}.png`)); } catch (e) { console.log('shot failed', name, e.message.slice(0, 80)); } } };
let server, client;
try {
  server = await startServer({ dataDir: path.join(base, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  console.log(`fake server pid=${server.child.pid} port=${server.port}`);
  client = await open({ ...server });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });

  const first = await client.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:Host' });
  const parent = first.sessionId;
  const ply = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
  const mark = client.mark();
  for (let tries = 0; ; tries++) {
    try { await client.cmd('runTurn', { sessionId: parent, prompt: ply('pleiad_delegate', { backend: 'fake', kind: 'mechanical', title: '本物の子', task: 'echo:済み' }) }); break; }
    catch (error) { if (tries >= 80) throw error; await sleep(250); }
  }
  const res = await client.waitFor(e => e.sessionId === parent && e.type === 'tool.result', { from: mark, ms: 30_000 });
  const real = JSON.parse(res.text);
  await wait(async () => (await client.cmd('agentTasks')).find(r => r.taskId === real.taskId)?.status === 'completed', 'real child completed');

  const pageUrl = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  ab('set', 'viewport', '1280', '800');
  ab('open', pageUrl);
  await wait(() => evaluate(() => !!document.querySelector('#groups .row[data-session]')), 'session list');
  evaluate(() => document.getElementById('onboardingDialog')?.close());

  // 親を開いたときの集計、一覧を開いたときの先頭ページ、表示する行の個別取得に同じタスクを足す。
  evaluate((parentId) => {
    window.__hostStatus = 'running';  // 返事に足す行の状態
    // 一覧の骨組みと、表示する行を番号で読む要求の両方に答える。個別取得ではサーバーの返事が空になる。
    const pending = new Map();
    const log = window.__cmds = [];
    const parse = JSON.parse;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string') {
        const { command, args, id } = parse(data);
        if (command) log.push({ command, args: args ?? null });
        if (command === 'agentTasks' && (args?.sessionIds?.includes(parentId) || args?.taskIds?.includes('fake-host-task'))) pending.set(id, args);
      }
      return send.call(this, data);
    };
    JSON.parse = function (text, reviver) {
      const m = parse.call(this, text, reviver);
      if (m?.kind === 'response' && pending.has(m.id)) {
        const { page, taskIds } = pending.get(m.id);
        pending.delete(m.id);
        const now = Date.now();
        const row = { taskId: 'fake-host-task', sessionId: null, status: window.__hostStatus, title: 'ホストの子',
          parentSessionId: parentId, host: { hostId: 'h-fake', name: 'ホストA' }, remoteSessionId: 'rs-fake', createdAt: now - 60_000, updatedAt: now };
        if (taskIds) m.result.push({ ...row, task: 'ホストに任せた子' });
        else {
          const group = m.result.groups.find(g => g.id === parentId);
          group.live++;
          if (page.size && !page.offset) group.rows.unshift({ ...row, childCount: 0 });
        }
      }
      return m;
    };
  }, parent);
  evaluate(id => document.querySelector(`#groups .row[data-session="${id}"]`).click(), parent);
  await wait(() => evaluate(() => !!document.querySelector('.tc[data-tool$="pleiad_delegate"][data-task-id] .tc-go')), 'delegate card');
  const cmds = (name) => evaluate(n => window.__cmds.filter(c => c.command === n), name);
  const clickOn = (sel, label) => {
    const ok = evaluate(s => { const n = document.querySelector(s); if (!n) return false; n.dataset.probe = 'pick'; n.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; }, sel);
    assert.ok(ok, `target exists: ${label}`);
    try { ab('click', '[data-probe="pick"]'); } finally { evaluate(() => document.querySelector('[data-probe="pick"]')?.removeAttribute('data-probe')); }
  };
  const dialogOpen = () => evaluate(() => document.getElementById('workDialog').open);
  const hostRow = '#workList [data-key="t:fake-host-task"]';

  // 本物の子のカードからダイアログを開くと、一覧にホストの行も出る
  for (let tries = 0; !dialogOpen(); tries++) {
    assert.ok(tries < 4, 'the dialog opens from the card');
    await sleep(700);
    clickOn('.tc[data-tool$="pleiad_delegate"][data-task-id] .tc-go', 'real card');
    const until = Date.now() + 4000;
    while (Date.now() < until && !dialogOpen()) await sleep(150);
  }
  await wait(() => evaluate(sel => !!document.querySelector(sel), hostRow), 'the host task row is listed');
  clickOn(hostRow, 'host row');
  await wait(() => evaluate(() => document.getElementById('workList').querySelector('[data-key="t:fake-host-task"][aria-current="true"]') !== null), 'host row selected');
  await sleep(600);

  const state = () => evaluate(() => {
    const vis = n => !!n && !n.hidden && n.offsetParent !== null;
    const abort = document.getElementById('wkStopOnly');
    const cs = abort ? getComputedStyle(abort.querySelector('rect') ?? abort) : null;
    return {
      composerShown: vis(document.querySelector('.wk-composer')) && vis(document.getElementById('wkPrompt')),
      prompt: vis(document.getElementById('wkPrompt')), send: vis(document.getElementById('wkSend')), attach: vis(document.getElementById('wkAttach')),
      abort: vis(abort), abortName: abort?.getAttribute('aria-label') ?? '', abortFill: cs?.fill ?? null, abortDisabled: !!abort?.disabled,
      open: [...document.querySelectorAll('#workBody .bg-open, #workDialog .bg-open')].filter(vis).map(n => n.getAttribute('aria-label')),
      title: document.querySelector('#workBody .bg-dt-title h3, #workBody h3')?.textContent ?? '',
    };
  });

  // ---- 1. 入力欄は無く、中断だけ ----
  await wait(() => state().abort, 'abort for the host root');
  const s1 = state();
  console.log('host root', JSON.stringify(s1));
  assert.equal(s1.prompt, false, 'no prompt field for a host-delegated root');
  assert.equal(s1.send, false, 'no send button');
  assert.equal(s1.attach, false, 'no attach button');
  assert.equal(s1.abortName, '中断', 'the stop button is named 中断');
  assert.notEqual(s1.abortFill, 'none', 'the stop button is a filled square');
  shot('1-host-root-1280');
  console.log('PASS: a host-delegated root has no composer; only the 中断 button sits in its place');

  // ---- 2. ホストで開く（1 つの画面で開こうとしてモーダルを閉じる）----
  assert.ok(s1.open.includes('ホストで開く'), `the heading has ホストで開く: ${JSON.stringify(s1.open)}`);
  clickOn('#workDialog .bg-open', 'open on host');
  await wait(() => evaluate(() => !document.getElementById('workDialog').open), 'dialog closes on openOnHost');
  console.log('PASS: ↗ ホストで開く closes the dialog to open in single screen');
  if (!dialogOpen()) {
    // 入口を押すと閉じる作りのとき、続きのために開き直す
    clickOn('.tc[data-tool$="pleiad_delegate"][data-task-id] .tc-go', 'real card again');
    await wait(() => dialogOpen(), 'dialog reopened');
    clickOn(hostRow, 'host row again');
    await wait(() => state().abort, 'abort again');
  }

  // ---- 3. 中断で cancelAgentTask ----
  clickOn('#wkStopOnly', 'abort host root');
  await wait(() => cmds('cancelAgentTask').some(c => c.args?.taskId === 'fake-host-task'), 'cancelAgentTask sent for the host task');
  assert.equal(cmds('abort').length, 0, 'no abort is sent for a host-delegated root');
  console.log('PASS: the stop button sends cancelAgentTask for the task, not abort');

  console.log('PASS');
} finally {
  client?.close();
  await server?.stop();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
