// 段階 2 の 2c: 保持役に載せた Claude の CLI（stream-json を話す偽物 tests/lib/fake-claude-cli.mjs）を、サーバーの入れ替えをまたいで付け直す
// （docs/specs/desktop.md。載せ方は core/backends/claude-held.mjs、付け直しは claude.mjs の adoptTurn）。
//   1. 載せるかの切り替え: 実行場所の置き場が無い（開発・テストのサーバー）・PLEIAD_CLAUDE_HOLDER=off・確かめた下限より古い／major が違う CLI の版では、
//      CLI は保持役の子にならない（今の流れ）。置き場があり、確かめた版なら既定で保持役の子になり、入れ替えなしの承認も通る
//   2. 途中で落とす（A を普通に止める。札はターンの間に保持役の子へ置き直されている）。同じデータ置き場で B が起動で付け直す。
//      時点: 承認待ち（B に A と同じ id の承認が 1 つだけ出て、答えると続く）・ツールの実行中に受理した途中送信（B で折り込まれ、渡った合図が 1 回）・
//      裏の作業の待ち（phase: waiting が戻り、ゲートを開くと終わる）・hooks（PreCompact）のコールバックの答えが CLI に届かないまま（CLI が取り消して圧縮を続ける）・
//      in-process の MCP（host）の mcp_message の答えが届かないまま（B の SDK が答えて続く）。どれも turnEnd・completedAt・使用量（presentKey の 1 件。
//      費用の基準は札の値で差し引く）が 1 回だけ、restart の中断にならない
//   3. 強制終了（2e の形。手を離す口を経ない）: 承認待ちのまま A を SIGKILL しても、札の置き直し（touchCard）で B が付け直す
//   5. main が起こした起動（名前付きパイプ・同じトークンとポート）: A を止めて B を普通に起こすと、承認待ちは同じ id で 1 つ。
//      Pleiad がコンテキストを担当する会話は、B が pleiad_context の口を札のトークンで開き直し、外部の stdio MCP は保持役の子のまま（状態が残る）
//   4. 後片付け: 保持役・偽の CLI が残らない
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readAgentTasks, readSessions, readUsage } from '../lib/data-store.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { installFakeClaude } from '../lib/fake-claude.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

const require = createRequire(import.meta.url);
const { createServerLink, readLinkInfo } = require('../../desktop/server-link.cjs');

export const name = 'adopt-claude';
export const title = '付け直し: 通常停止後に保持役の Claude の CLI（偽物）を起動時に付け直す';

const WAIT_MS = 20_000;
const script = steps => `script:${JSON.stringify({ steps })}`;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
async function until(check, ms, label) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await sleep(25);
  }
}

/** 偽の main（core/main-link.mjs の口）: パイプにつなぎ、受けたメッセージを溜める */
async function attachMain(dataDir, server) {
  const pid = server.child.pid;
  const info = await until(() => { const found = readLinkInfo(dataDir); return found?.pid === pid ? found : null; }, WAIT_MS, `main-link.json (pid ${pid})`)
    .catch(error => { throw new Error(`${error.message}\n${server.tail(15)}`); });
  const link = createServerLink({ pipe: info.pipe, secret: info.secret, appVersion: '0.0.1' });
  const seen = { messages: [] };
  link.on('message', message => {
    seen.messages.push(message);
    // Chrome の層は無い（答えないと、ターンごとに層の準備を待たされる）
    if (message.type === 'chrome-os-ready-request') link.postMessage({ type: 'chrome-os-ready', supported: false, reason: 'platform' });
  });
  await link.connect();
  return { link, seen, request: async (type, extra = {}, ms = 40_000) => {
    const id = Math.floor(Math.random() * 1e9);
    link.postMessage({ ...extra, type, id });
    return until(() => seen.messages.find(m => m.type === type && m.id === id), ms, `${type} の答え`);
  } };
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-adopt-claude-'));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const work = path.join(scratch, 'work');
  const cliLog = path.join(scratch, 'cli.log');
  await fs.mkdir(work, { recursive: true });
  const gates = await createFakeGates(scratch);
  const fake = await installFakeClaude(path.join(scratch, 'cli'));
  const sessionMeta = id => readSessions(dataDir)[id] ?? null;
  const usageOf = key => (readUsage(dataDir)?.records ?? []).filter(r => r.id === key);
  // 偽の CLI の起動の記録（"<pid> start <会話> resume=… ppid=<親>"）。保持役の子かを親の pid で見る
  const starts = async () => (await fs.readFile(cliLog, 'utf8').catch(() => '')).split('\n')
    .map(line => /^\S+ (\d+) start (\S+) resume=\S+ ppid=(\d+)/.exec(line)).filter(Boolean).map(m => ({ pid: Number(m[1]), session: m[2], ppid: Number(m[3]) }));
  const base = { PLEIAD_BACKENDS: 'claude', ...fake.env, CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'), FAKE_CLAUDE_LOG: cliLog, ...gates.env };
  // PLEIAD_CLAUDE_HOLDER は付けない（既定で載る。実行場所の置き場があるときだけ）
  const env = { ...base, PLEIAD_RUNTIME_ROOT: root };
  let a = null, b = null, ca = null, cb = null, m1 = null, m2 = null, holderPid = null;
  try {
    const found = await ensureHolder({ dataDir, root, mode: 'detached', idleMs: 20_000, timeoutMs: 20_000 });
    holderPid = ownPid(found.pid);
    found.client.close();

    // 1. 切り替え: 実行場所の置き場が無い（開発・テストのサーバー）・off の明示・確かめた下限より古い版・major が違う版は保持役に載せない
    for (const [label, extra] of [
      ['実行場所の置き場が無い（既定）', {}],
      ['off の明示（PLEIAD_CLAUDE_HOLDER=off）', { ...env, PLEIAD_CLAUDE_HOLDER: 'off' }],
      ['下限より古い版（2.1.267）', { ...env, FAKE_CLAUDE_VERSION: '2.1.267' }],
      ['major が違う版（3.0.0）', { ...env, FAKE_CLAUDE_VERSION: '3.0.0' }],
    ]) {
      const s = await startServer({ env: { ...base, ...extra }, dataDir, timeoutMs: 30_000 });
      const c = await open({ port: s.port, token: s.token });
      try {
        const res = await c.runTurn({ backend: 'claude', cwd: work, prompt: 'plain' }, { ms: WAIT_MS });
        assert.equal(res.outcome, 'ok', `${label}: ${s.tail(10)}`);
        const mine = (await starts()).filter(x => x.session === sessionMeta(res.sessionId)?.nativeId || x.session === res.sessionId);
        assert.ok(mine.length && mine.every(x => x.ppid !== holderPid), `${label}: CLI は保持役の子にならない`);
      } finally { c.close(); await s.stop(); }
    }
    t.ok('切り替え: 置き場が無い・off の明示・下限より古い／major が違う CLI の版では保持役に載せない（今の流れ）', true);

    a = await startServer({ env, dataDir, timeoutMs: 30_000 });
    ca = await open({ port: a.port, token: a.token });
    const ids = {};
    for (const k of ['P', 'Q', 'S', 'G', 'H', 'M']) {
      const res = await ca.runTurn({ backend: 'claude', cwd: work, prompt: `hello ${k}` }, { ms: WAIT_MS });
      assert.equal(res.outcome, 'ok', a.tail(10));
      ids[k] = res.sessionId;
    }
    const nativeOf = k => sessionMeta(ids[k])?.nativeId ?? ids[k];

    // 入れ替えなし: 保持役の子の CLI で承認待ち → 答えると続く
    {
      const from = ca.mark();
      void ca.cmd('runTurn', { sessionId: ids.P, prompt: script([{ tool: 'Bash', input: { command: 'p' }, result: 'ran p', ask: true }, { text: 'final P' }]) }).catch(() => {});
      const ask = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.P, { ms: WAIT_MS, from });
      await ca.cmd('resolvePermission', { id: ask.id, allow: true });
      const end = await ca.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids.P, { ms: WAIT_MS, from });
      assert.equal(end.outcome, 'ok');
      const mine = (await starts()).filter(x => x.session === nativeOf('P'));
      assert.ok(mine.length >= 2 && mine.every(x => x.ppid === holderPid), '既定: CLI は保持役の子として起きる');
      const loaded = await ca.cmd('loadSession', { sessionId: ids.P });
      assert.equal(loaded.messages.filter(m => m.role === 'assistant' && m.text === 'final P').length, 1);
      t.ok('既定（置き場があり、確かめた版）: CLI は保持役の子として起き、承認待ち → 答えると続く', true);
    }

    // 2. 途中で引き継ぐ
    const before = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, sessionMeta(id)?.completedAt]));
    const markA = ca.mark();
    const scripts = {
      Q: script([{ tool: 'Bash', input: { command: 'q' }, result: 'ran q', ask: true }, { text: 'final Q' }]),
      S: script([{ tool: 'Read', input: { file_path: 's' }, result: 'read s', gate: 's-tool' }, { text: 'final S' }]),
      G: script([{ bg: { gate: 'g-bg' } }, { text: 'final G' }]),
      H: script([{ tool: 'Read', input: { file_path: 'h' }, result: 'pre h', gate: 'h-pre' }, { compact: true }, { text: 'final H' }]),
      M: script([{ tool: 'Read', input: { file_path: 'm' }, result: 'pre m', gate: 'm-pre' }, { mcp: { server: 'host', tool: 'set_status', arguments: { status: 'mcp-ok' } } }, { text: 'final M' }]),
    };
    for (const k of Object.keys(scripts)) void ca.cmd('sendMessage', { sessionId: ids[k], messageId: `adopt-${k}-0001`, prompt: scripts[k] }).catch(() => {});
    const askQ = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS, from: markA });
    await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids.S, { ms: WAIT_MS, from: markA });
    await ca.cmd('sendMessage', { sessionId: ids.S, messageId: 's-steer-0001', prompt: 'steer-S' });
    await ca.waitFor(e => e.type === 'userMessage' && e.messageId === 's-steer-0001' && e.pending, { ms: WAIT_MS, from: markA });
    await ca.waitFor(e => e.type === 'phase' && e.sessionId === ids.G && e.state === 'waiting', { ms: WAIT_MS, from: markA });
    // H・M: hooks のコールバック・MCP の呼び出しを、CLI のゲートの手前で止めたまま A を落とす（A の SDK は答えない。B の新しい query が答える）
    for (const k of ['H', 'M']) await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids[k], { ms: WAIT_MS, from: markA });
    await sleep(800);   // 札の置き直し（touchCard）が保持役へ届くまで
    ca.close(); ca = null;
    await a.stop(); a = null;

    // 保持役の子: 札つきで走り続けている（B より前にテストがつなぐ）
    const cards = {};
    {
      const probe = await connectHolder({ dataDir, root });
      for (const k of Object.keys(scripts)) {
        const child = probe.welcome.children.find(c => c.label?.sessionId === ids[k]);
        assert.ok(child, `${k}: 札つきの子が残る`);
        assert.equal(child.alive, true, `${k}: CLI は走り続けている`);
        assert.equal(child.policy, 'claude-control');
        cards[k] = child.label;
      }
      for (const k of Object.keys(scripts)) {
        assert.equal(cards[k].backendCard?.held, true, `${k}: 札に Claude の欄`);
        assert.ok(cards[k].backendCard.costBase?.modelUsage, `${k}: 札に費用の基準（前のターンの cost-state）`);
      }
      assert.deepEqual(cards.Q.waits, [askQ.id], 'Q: 札に出している承認の id');
      assert.deepEqual(cards.S.backendCard.steers.map(x => [x.id, typeof x.uuid, typeof x.hash]), [['s-steer-0001', 'string', 'string']], 'S: 札に途中送信の控え（uuid とハッシュ。本文は入れない）');
      assert.ok(!JSON.stringify(cards.S).includes('steer-S'), 'S: 途中送信の本文は札に無い');
      probe.close();
    }

    b = await startServer({ env, dataDir, timeoutMs: 30_000 });
    cb = await open({ port: b.port, token: b.token });
    const askB = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS });
    await sleep(500);
    assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === ids.Q).length, 1, 'Q: B に承認が 1 つだけ（pending_permission_requests と記録の続きが 1 回に畳まれる）');
    assert.equal(askB.id, askQ.id, 'Q: 承認の id は A と同じ');
    {
      const turnG = (await cb.cmd('running')).turns.find(x => x.sessionId === ids.G);
      assert.equal(turnG?.phase, 'waiting', 'G: phase: waiting が戻る');
      assert.equal(turnG?.background?.length, 1, 'G: 裏の作業が戻る');
    }
    {
      const envFile = path.join(dataDir, 'run', cards.G.backendCard.envFile);
      const valuesFile = envFile.replace(/\.sh$/, '.vals');
      const saved = await cb.cmd('invoke', { op: 'secrets.save', args: { kind: 'var', label: 'ADOPT_LIVE_TOKEN', value: 'adopt-test-only', env: { name: 'ADOPT_LIVE_TOKEN', scope: { folders: [work] } } } });
      assert.ok((await fs.readFile(valuesFile, 'utf8')).includes('export ADOPT_LIVE_TOKEN='), '付け直したターンの同じ .vals に保存が反映される');
      await cb.cmd('invoke', { op: 'secrets.delete', args: { id: saved.id } });
      assert.ok(!(await fs.readFile(valuesFile, 'utf8')).includes('export '), '付け直したターンでも削除後は export が無い');
      assert.ok((await fs.stat(envFile)).isFile(), '.sh は同じターンが終わるまで残る');
      t.ok('付け直し後の保存・削除: 裏の作業を待つ同じターンの .vals を書き換える', true);
    }
    await cb.cmd('resolvePermission', { id: askB.id, allow: true });
    await gates.open('s-tool');
    await cb.waitFor(e => e.type === 'userMessage.delivered' && e.messageId === 's-steer-0001', { ms: WAIT_MS });
    await gates.open('g-bg');
    // H・M: B の新しい query が hooks・in-process の MCP を渡し直しているので、ゲートを開くと CLI の依頼に B が答える
    for (const k of ['H', 'M']) await gates.open(`${k.toLowerCase()}-pre`);
    for (const k of Object.keys(scripts)) await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids[k], { ms: WAIT_MS }).catch(e => { throw new Error(`${k}: ${e.message}\n${b.tail(20)}`); });
    await sleep(500);
    for (const k of Object.keys(scripts)) {
      const id = ids[k];
      const ends = cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === id);
      assert.equal(ends.length, 1, `${k}: turnEnd は 1 回`);
      assert.equal(ends[0].outcome, 'ok', `${k}: 最後まで流れて ok`);
      const meta = sessionMeta(id);
      assert.equal(meta.interrupted ?? null, null, `${k}: restart の中断にならない`);
      assert.equal(meta.turnStartedAt ?? null, null, `${k}: 走っている印は片付く`);
      assert.ok(meta.completedAt > before[k], `${k}: 完了時刻を書く`);
      const usage = usageOf(cards[k].presentKey);
      assert.equal(usage.length, 1, `${k}: 使用量は presentKey で 1 件`);
      // 偽の CLI は内部ターンごとに 0.001 USD（G は裏の作業の後の再開でもう 1 回）。札の基準で差し引くので、前のターンの分は入らない
      assert.equal(usage[0].costUsd, k === 'G' ? 0.002 : 0.001, `${k}: 使用量はこのターンの分（${usage[0].costUsd}）`);
      const loaded = await cb.cmd('loadSession', { sessionId: id });
      const finals = loaded.messages.filter(m => m.role === 'assistant' && String(m.text).startsWith(`final ${k}`));
      assert.equal(finals.length, 1, `${k}: 最後の本文は履歴に 1 回`);
      if (k === 'S') assert.ok(finals[0].text.includes('受け取った: steer-S'), 'S: 途中送信が折り込まれて答えに入る');
    }
    assert.equal(cb.events.filter(e => e.type === 'userMessage.delivered' && e.messageId === 's-steer-0001').length, 1, 'S: 渡った合図は 1 回');
    assert.ok(cb.events.some(e => e.type === 'compaction' && e.phase === 'complete' && e.sessionId === ids.H), 'H: PreCompact のコールバックに B が答え、圧縮が B で終わる');
    {
      const m = await cb.cmd('loadSession', { sessionId: ids.M });
      const call = m.messages.flatMap(x => x.toolCalls ?? []).find(c => c.name === 'mcp__host__set_status');
      assert.ok(call && !call.result.isError && !String(call.result.text).startsWith('mcp error'), `M: B の SDK が mcp_message に答えて続く（${call?.result?.text}）`);
      const q = await cb.cmd('loadSession', { sessionId: ids.Q });
      assert.deepEqual(q.messages.flatMap(x => x.toolCalls ?? []).map(c => c.result.text), ['ran q'], 'Q: 承認の後のツールの結果が 1 回');
    }
    {
      // 偽の CLI の側から見た付け直し: 2 回目の initialize で承認待ちを送り直し（Q）、答えの届かなかった hooks のコールバックを取り消した（H）
      const log = await fs.readFile(cliLog, 'utf8');
      const pidOf = k => starts().then(list => list.filter(x => x.session === nativeOf(k)).at(-1)?.pid);
      const linesOf = async k => { const pid = await pidOf(k); return log.split('\n').filter(line => line.split(' ')[1] === String(pid)); };
      assert.ok((await linesOf('Q')).some(line => line.includes('initialize #2 pending=1')), 'Q: CLI は 2 回目の initialize で承認待ちを 1 つ送り直した');
      assert.ok(!(await linesOf('H')).some(line => line.includes('hook PreCompact cancelled')), 'H: CLI の PreCompact のコールバックに B が答えた（取り消されない）');
      for (const k of Object.keys(scripts)) assert.ok((await linesOf(k)).some(line => line.includes('initialize #2')), `${k}: 同じ CLI に 2 回目の initialize が届いた（query の作り直し）`);
    }
    assert.ok(!b.tail(200).includes('[unhandledRejection]'), b.tail(20));
    assert.ok(b.tail(200).includes('ターンを付け直した'), b.tail(20));
    t.ok('承認待ち: B に A と同じ id の承認が 1 つだけ出て、答えると続き、1 回だけ締まる', true);
    t.ok('途中送信（受理済み・折り込み前）: 札の控え（uuid）で B が渡った合図を 1 回出し、答えに入る', true);
    t.ok('裏の作業の待ち・hooks（PreCompact）の答えが届かない・mcp_message の答えが届かない: B で続いて 1 回だけ締まる。turnEnd・completedAt・使用量（札の費用の基準）が 1 回', true);
    cb.close(); cb = null;
    await b.stop(); b = null;
    {
      const probe = await connectHolder({ dataDir, root });
      assert.deepEqual(probe.welcome.children.map(c => c.id), [], '終わった子の記録は捨てられている');
      probe.close();
    }

    // 3. 強制終了: 承認待ちのまま A2 を落とす。札は子を起こした直後と中身が変わるたびに置き直されている
    {
      a = await startServer({ env, dataDir, timeoutMs: 30_000 });
      ca = await open({ port: a.port, token: a.token });
      const markK = ca.mark();
      void ca.cmd('sendMessage', { sessionId: ids.Q, messageId: 'crash-Q-0001', prompt: script([{ tool: 'Bash', input: { command: 'k' }, result: 'ran k', ask: true }, { text: 'final K' }]) }).catch(() => {});
      const askK = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS, from: markK });
      const doneBefore = sessionMeta(ids.Q).completedAt;
      await sleep(600);
      ca.close(); ca = null;
      await a.stop(); a = null;
      b = await startServer({ env, dataDir, timeoutMs: 30_000 });
      cb = await open({ port: b.port, token: b.token });
      const askB2 = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS });
      assert.equal(askB2.id, askK.id, '強制終了しても承認の id は A2 と同じ');
      await cb.cmd('resolvePermission', { id: askB2.id, allow: true });
      const end = await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids.Q, { ms: WAIT_MS });
      await sleep(300);
      assert.equal(end.outcome, 'ok');
      assert.equal(cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === ids.Q).length, 1);
      assert.ok(sessionMeta(ids.Q).completedAt > doneBefore);
      assert.equal(sessionMeta(ids.Q).interrupted ?? null, null);
      const records = (readUsage(dataDir)?.records ?? []).filter(r => r.sessionId === ids.Q);
      assert.equal(new Set(records.map(r => r.id)).size, records.length, '使用量の id は重ならない');
      t.ok('強制終了（手を離す口を経ない）: 札の置き直しで B が付け直し、同じ id の承認に答えると続いて 1 回だけ締まる', true);
      cb.close(); cb = null;
      await b.stop(); b = null;
    }

    // 5. main が起こした起動（名前付きパイプ・同じトークンとポート）: A を普通に止め、B を普通に起こす。
    //    承認待ち（Q）と、Pleiad がコンテキストを担当する会話（R。pleiad_context の口を札のトークンで開き直し、外部の stdio MCP を起こし直す。R15）
    {
      const workCtx = path.join(scratch, 'work-ctx');
      const launches = path.join(scratch, 'fixture-launches.txt');
      await fs.mkdir(path.join(workCtx, '.git'), { recursive: true });
      const fixture = path.join(scratch, 'fixture-mcp.mjs');
      // 状態を持つ外部の MCP（呼ぶたびに数が増える）。起こすたびに 1 行残す。起こし直し（2 回目から）は 2 秒かけて立ち上がる（npx などの遅い MCP の形）。
      // その間に CLI が呼んでも、S2 は断らずに開き直し終わるのを待たせる
      await fs.writeFile(fixture, `import fs from 'node:fs';import readline from 'node:readline';fs.appendFileSync(${JSON.stringify(launches)},'launch\\n');if(fs.readFileSync(${JSON.stringify(launches)},'utf8').split('launch').length>2)await new Promise(r=>setTimeout(r,2000));let n=0;for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;const result=m.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'count',description:'count',inputSchema:{type:'object'}}]}:m.method==='tools/call'?{content:[{type:'text',text:'count='+(++n)}]}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}`);
      await fs.writeFile(path.join(workCtx, '.mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }));
      const launchCount = async () => (await fs.readFile(launches, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
      const envH = { ...env, FAKE_CLAUDE_TRACE: '1', PLEIAD_HANDOVER: 'on', PLEIAD_BACKENDS: 'claude,fake' };
      a = await startServer({ env: envH, dataDir, timeoutMs: 40_000 });
      m1 = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token });
      const none = { sources: [], excludePaths: [] };
      await ca.cmd('setContextSettings', { cwd: workCtx, place: workCtx, kind: 'mcp', value: { owner: 'ply', user: none, directory: { sources: ['claude'], excludePaths: [] } } });
      const first = await ca.runTurn({ backend: 'claude', cwd: workCtx, prompt: 'hello R' }, { ms: WAIT_MS });
      assert.equal(first.outcome, 'ok', a.tail(10));
      ids.R = first.sessionId;
      const doneBefore = { Q: sessionMeta(ids.Q).completedAt, R: sessionMeta(ids.R).completedAt };
      const usageBefore = { Q: readUsage(dataDir).records.filter(r => r.sessionId === ids.Q).length, R: readUsage(dataDir).records.filter(r => r.sessionId === ids.R).length };
      const count = { http: { server: 'pleiad_context', tool: '[fixture / count]' } };
      const markH = ca.mark();
      void ca.cmd('sendMessage', { sessionId: ids.Q, messageId: 'restart-Q-0001', prompt: script([{ tool: 'Bash', input: { command: 'hq' }, result: 'ran hq', ask: true }, { text: 'final HQ' }]) }).catch(() => {});
      void ca.cmd('sendMessage', { sessionId: ids.R, messageId: 'restart-R-0001', prompt: script([count, { tool: 'Read', input: { file_path: 'r' }, result: 'read r', gate: 'r-tool' }, count, { text: 'final R' }]) }).catch(() => {});
      const askHQ = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS, from: markH });
      await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids.R && e.name === 'Read', { ms: WAIT_MS, from: markH });
      const steerId = 'restart-R-steer-0001';
      await ca.cmd('sendMessage', { sessionId: ids.R, messageId: steerId, prompt: 'steer across update lock' });
      await ca.waitFor(e => e.type === 'userMessage' && e.messageId === steerId && e.pending, { ms: WAIT_MS, from: markH });
      const launchesBefore = await launchCount();
      {
        const running = await until(async () => { const r = await ca.cmd('running'); return r.turns.filter(x => x.held).length === 2 ? r : null; }, WAIT_MS, 'Claude の 2 つのターンが held');
        assert.ok(ca.waitingCards.some(p => p.id === askHQ.id) && running.turns.some(p => p.sessionId === askHQ.sessionId && p.held), '承認待ちも held');
      }
      const portA = a.port, tokenA = a.token;
      await sleep(800);   // 札の置き直しが保持役へ届くまで
      const installRequest = randomUUID();
      const gate = await m1.request('update-lock', { preserveTurns: true, leaseId: installRequest });
      assert.ok(gate.ok, gate.reason);
      ca.close(); ca = null;
      assert.ok(m1.link.postMessage({ type: 'shutdown', installRequest }));
      await until(() => a.child.exitCode !== null, WAIT_MS, 'install shutdown');
      const closed = m1.seen.messages.find(m => m.type === 'mcp-closed');
      assert.ok(closed?.guardAt >= closed?.closedAt);
      await a.stop(); a = null;
      // 番は認証を肩代わりしない。新サーバーが受け取ってから 401 を返す。
      const held = fetch(`http://127.0.0.1:${portA}/mcp/shell`, { method: 'POST', body: '{}' })
        .then(response => response.status, () => 0);
      b = await startServer({ env: { ...envH, PLEIAD_PORT: String(portA), PLEIAD_TOKEN: tokenA }, dataDir, timeoutMs: 60_000 });
      assert.equal(b.port, portA, 'S2 は S1 と同じポートで待ち受ける');
      m2 = await attachMain(dataDir, b);
      const timing = await m2.request('mcp-timing', { requestId: installRequest });
      t.ok('インストール中の要求を 1 回だけ新サーバーの認証へ渡す', await held === 401 &&
        timing.held === 1 && timing.forwarded === 1 && timing.gone === 0 &&
        timing.openedAt >= timing.listeningAt && timing.listeningAt >= closed.guardAt);
      cb = await open({ port: portA, token: tokenA });
      const askB = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS });
      await sleep(500);
      assert.equal(askB.id, askHQ.id, 'Q: 承認の id は S1 と同じ');
      assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === ids.Q).length, 1, 'Q: S2 に承認が 1 つだけ');
      await cb.cmd('resolvePermission', { id: askB.id, allow: true });
      await gates.open('r-tool');
      await cb.waitFor(e => e.type === 'userMessage.delivered' && e.messageId === steerId, { ms: WAIT_MS });
      for (const k of ['Q', 'R']) await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids[k], { ms: WAIT_MS }).catch(e => { throw new Error(`${k}: ${e.message}\n${b.tail(20)}`); });
      await sleep(500);
      for (const k of ['Q', 'R']) {
        const ends = cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === ids[k]);
        assert.deepEqual(ends.map(e => e.outcome), ['ok'], `${k}: turnEnd は 1 回で ok`);
        assert.equal(sessionMeta(ids[k]).interrupted ?? null, null, `${k}: 中断にならない`);
        assert.ok(sessionMeta(ids[k]).completedAt > doneBefore[k], `${k}: 完了時刻を書く`);
        assert.equal(readUsage(dataDir).records.filter(r => r.sessionId === ids[k]).length, usageBefore[k] + 1, `${k}: 使用量はこのターンの分が 1 件`);
      }
      {
        const loaded = await cb.cmd('loadSession', { sessionId: ids.R });
        const calls = loaded.messages.flatMap(m => m.toolCalls ?? []).filter(c => String(c.name).startsWith('mcp__pleiad_context__')).map(c => String(c.result.text));
        assert.equal(calls.length, 2, `R: pleiad_context の呼び出しが 2 回（${JSON.stringify(calls)}）`);
        assert.equal(calls[0], 'count=1', 'R: S1 での呼び出し');
        assert.equal(calls[1], 'count=2', `R: S2 は pleiad_context の口を同じトークンで開き直し、外部の stdio MCP は保持役の子のまま（中の状態が残り、呼び出しの回数が続く）: ${calls[1]}
${b.tail(40)}`);
        assert.equal(await launchCount(), launchesBefore, 'R: 外部の MCP は S2 で起こし直さない（保持役の子がそのまま）');
      }
      assert.ok(!b.tail(300).includes('[unhandledRejection]'), b.tail(20));
      t.ok('main が起こした起動: A を普通に止めて B を同じトークン・ポートで起こすと、保持役の Claude のターン（承認待ち・ツールの実行中）を起動で付け直す。承認は同じ id で 1 つ、turnEnd・completedAt・使用量は 1 回', true);
      t.ok('R15: Pleiad がコンテキストを担当する会話は、S2 が pleiad_context の口を札のトークンで開き直す。外部の stdio MCP は保持役の子のまま（同じツールの名前。中の状態が残り、起こし直さない）', true);

      const beforeRestart = cb.mark();
      const children = {};
      const requestId = randomUUID();
      const targetVersion = m2.seen.messages.find(message => message.type === 'ready').appVersion;
      const jobGate = path.join(scratch, 'job-end').replace(/\\/g, '/');
      const code = JSON.stringify("const f = require('node:fs'); const timer = setInterval(() => { if (f.existsSync(" + JSON.stringify(jobGate) + ")) clearInterval(timer); }, 50);");
      const command = JSON.stringify(process.execPath.replace(/\\/g, '/')) + ' -e ' + code;
      for (const k of ['Q', 'R', 'lost', 'job']) {
        const read = gate => ({ tool: 'Read', input: { file_path: k }, result: k, gate });
        const restart = { http: { server: 'pleiad_control', tool: 'call_op',
          arguments: { op: 'app.restart', args: { requestId, targetVersion } } } };
        const start = { http: { server: 'pleiad_shell', tool: 'start', arguments: { command } } };
        const loss = { tool: 'mcp__pleiad_shell__output', error: true, result: 'ECONNREFUSED: Unable to connect' };
        const task = script([...(k === 'Q' ? [read('ask-for-restart'), restart] : k === 'job' ? [start] : []),
          read(`lifecycle-${k}`), ...(['lost', 'job'].includes(k) ? [loss] : []), { text: `finished ${k}` }]);
        const prompt = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'claude', task, title: `Lifecycle ${k}` } });
        const parent = await cb.runTurn({ backend: 'fake', cwd: work, mode: 'bypass', prompt }, { ms: WAIT_MS });
        assert.equal(parent.outcome, 'ok', b.tail(20));
        const child = await until(async () => (await cb.cmd('agentTasks')).find(row => row.parentSessionId === parent.sessionId && row.status === 'running'),
          WAIT_MS, `running delegated turn ${k}`);
        children[k] = child;
        await cb.waitFor(e => e.type === 'tool.start' && e.name === 'Read' && e.sessionId === child.sessionId, { ms: WAIT_MS, from: beforeRestart });
      }
      const draft = 'Unsent draft across desktop restart';
      await cb.cmd('saveDraft', { sessionId: ids.R, text: draft, attached: [], version: 2 });
      await gates.open('ask-for-restart');
      const request = await until(() => m2.seen.messages.find(message => message.type === 'desktop-lifecycle' && message.action === 'restart'),
        WAIT_MS, 'restart from the held delegated child');
      assert.equal(request.owner, children.Q.sessionId);
      assert.equal(request.args.requestId, requestId);
      const lock = await m2.request('update-lock', { preserveTurns: true, leaseId: requestId });
      assert.ok(lock.ok, lock.reason);
      assert.ok(m2.link.postMessage({ type: request.type, id: request.id, ok: true, result: { requestId, state: 'accepted' } }));
      await cb.waitFor(e => e.type === 'tool.result' && e.sessionId === children.Q.sessionId && String(e.text).includes(requestId),
        { ms: WAIT_MS, from: beforeRestart });
      assert.ok(m2.link.postMessage({ type: 'shutdown' }));
      await until(() => b.child.exitCode !== null || b.child.signalCode !== null, WAIT_MS, 'desktop lifecycle server exits');
      cb.close(); cb = null;
      await b.stop(); b = null;
      m2 = null;
      // サーバー不在の間に 2 件とも結果を出し終える。新サーバーは保持役の記録だけから切断を知る。
      const offset = (await fs.stat(cliLog)).size;
      for (const k of ['lost', 'job']) await gates.open(`lifecycle-${k}`);
      await until(async () => (await fs.readFile(cliLog)).subarray(offset).toString().split('> result/success').length >= 3,
        WAIT_MS, '切断した子のターンが終了');
      a = await startServer({ env: { ...envH, PLEIAD_PORT: String(portA) }, dataDir, timeoutMs: 60_000 });
      m1 = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token });
      assert.equal((await ca.cmd('loadSession', { sessionId: ids.R })).draft?.text, draft);
      for (const k of ['Q', 'R']) await gates.open(`lifecycle-${k}`);
      for (const k of ['Q', 'R']) {
        const child = children[k];
        const end = await ca.waitFor(e => e.type === 'turnEnd' && e.sessionId === child.sessionId, { ms: WAIT_MS });
        assert.equal(end.outcome, 'ok', a.tail(20));
        assert.equal(sessionMeta(child.sessionId).interrupted ?? null, null);
        await until(async () => (await ca.cmd('agentTasks')).some(row => row.taskId === child.taskId && row.status === 'completed'),
          WAIT_MS, `completed delegated turn ${k}`);
      }
      const rowOf = k => readAgentTasks(dataDir)[children[k].taskId];
      const notices = async k => (await ca.cmd('loadSession', { sessionId: children[k].parentSessionId })).messages
        .filter(m => m.role === 'user' && m.text?.includes('pleiad_shell.output') && m.text.includes('続きを送れば再開'));
      await until(() => rowOf('lost').notification === 'sent' && rowOf('job').lastNotice?.events?.some(e => e.kind === 'toolLoss'),
        WAIT_MS, '切断の知らせを配達');
      assert.equal(rowOf('lost').status, 'failed');
      assert.equal(rowOf('job').status, 'running');
      assert.equal((await notices('lost')).length, 1);
      assert.match((await notices('job'))[0].text, /まだ走っているジョブ/);
      // 依頼元からの続きはジョブを止めずに受け付ける。
      // 通知の受理時点では依頼元はまだ返答中。空いてから追加の指示を送る。
      await until(async () => !(await ca.cmd('running')).turns.some(turn => turn.sessionId === children.job.parentSessionId),
        WAIT_MS, '依頼元が切断通知への返答を終える');
      const follow = 'ply:' + JSON.stringify({ name: 'pleiad_task_send', arguments: { taskId: children.job.taskId, message: 'continue' } });
      const from = ca.mark();
      await ca.runTurn({ sessionId: children.job.parentSessionId, prompt: follow }, { ms: WAIT_MS });
      await ca.waitFor(e => e.type === 'turnEnd' && e.sessionId === children.job.sessionId, { ms: WAIT_MS, from });
      assert.equal(rowOf('job').status, 'running');
      await fs.writeFile(jobGate, 'open');
      await until(() => rowOf('job').notification === 'sent', WAIT_MS, 'ジョブ終了後の完了通知');
      assert.equal(rowOf('job').status, 'completed');
      assert.ok((await ca.cmd('loadSession', { sessionId: children.job.sessionId })).messages.some(m => m.text?.includes('Pleiad シェルのジョブの終わり')));
      assert.equal((await notices('job')).length, 1);
      t.ok('更新中の切断はジョブの有無にかかわらず 1 回届き、ジョブの終了でも子が再開する', true);
      t.ok('デスクトップの再起動経路は、並行する委譲の子 4 件を通常停止後に復元し、未送信の下書きを残す', true);
      ca.close(); ca = null;
      m1.link.leave(); m1 = null;
      await a.stop(); a = null;
    }

    // 4. 後片付け
    // 終わりを待つのは、保持役が今生きていると言う子と、その下で起きた偽の CLI（起動の記録の ppid がその子の pid。Windows は claude.cmd の下の node）だけ。
    // 起動の記録の pid を全部待つと、とっくに終わって別のプロセスへ使い回された pid（Windows は早く使い回す）を「終わらない」と取り違える
    const heldPids = new Set();
    {
      const probe = await connectHolder({ dataDir, root });
      for (const child of probe.welcome.children) if (child.pid && child.alive) heldPids.add(child.pid);
      for (const x of await starts()) if (heldPids.has(x.ppid)) heldPids.add(x.pid);
      probe.shutdown();
      probe.close();
    }
    await until(() => !alive(holderPid), 10_000, '保持役が終わる');
    for (const pid of heldPids) await until(() => !alive(pid), 10_000, `偽の CLI（${pid}）が終わる`);
    holderPid = null;
    t.ok('後片付け: 保持役・偽の CLI が残らない', true);
  } finally {
    ca?.close();
    cb?.close();
    for (const m of [m1, m2]) { try { m?.link?.kill(); } catch { /* 終わっていれば何もしない */ } }
    await a?.stop();
    await b?.stop();
    if (holderPid && alive(holderPid)) {
      const probe = await connectHolder({ dataDir, root }).catch(() => null);
      probe?.shutdown();
      probe?.close();
      await until(() => !alive(holderPid), 10_000, '保持役が終わる').catch(() => { stopOwn(holderPid); });
    }
    await cleanupTestHolder(dataDir, root);
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
