// 無停止の更新 段階 3: 保持役に載せた Codex の共有の app-server（fake の app-server。tests/lib/fake-codex.mjs）を、サーバーの入れ替えをまたいで引き継ぐ
// （docs/specs/host.md。載せ方は core/backends/codex-held.mjs、再生は codex-rpc.mjs の adoptThread・codex.mjs の adoptTurn）。
//   1. 載せるかの切り替え: PLEIAD_CODEX_HOLDER=off では app-server は保持役の子にならない（今の流れ）。既定（置き場があって何も書かない）は保持役の子
//   2. 途中で落とす（A を普通に止める）: 新しいサーバー B が同じ app-server を起動で引き継ぐ（initialize は送らない）。
//      同時に走る 3 つのターン: 承認待ち（B に A と同じ id の承認が 1 つだけ）・ツールの実行中（ゲートを開くと B で終わる）・サブエージェント（子の承認が親の会話に出る）。
//      どれも turnEnd・completedAt・使用量が 1 回だけ、restart の中断にならない
//   3. 終わった直後: A が app-server の出力を読まないうちにターンが終わる（B が続きの側で締める）
//   4. 裏の端末: サーバーが止まっても保持役の子は続く。B が app-server に聞き直して数え直し、止めると終わる
//   5. 強制終了（手を離す口を経ない）: 承認待ちのまま A を SIGKILL しても、札の置き直しで B が付け直す
//   6. 通常停止と起動: 保持役に載った Codex のターンを復元する。承認は同じ id で 1 つ
//   7. 後片付け: 保持役・fake の app-server が残らない
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readSessions, readUsage } from '../lib/data-store.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { startFakeCompatApi } from '../lib/fake-compat-api.mjs';
import { ensureHolder, connectHolder } from '../../core/holder/client.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { ownPid, stopOwn } from '../lib/own-process.mjs';

const require = createRequire(import.meta.url);
const { createServerLink, readLinkInfo } = require('../../desktop/server-link.cjs');

export const name = 'adopt-codex';
export const title = '付け直し: 通常停止後に保持役の Codex の共有 app-server（偽物）を起動時に付け直す';

const WAIT_MS = 20_000;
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

/** 偽の main（tests/unit/adopt-claude.mjs と同じ）: パイプにつなぎ、受けたメッセージを溜める */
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
  if (process.env.ADOPT_TIMING) { const t0 = Date.now(); const ok = t.ok.bind(t); t.ok = (label, ...rest) => { console.log(`      [${Math.round((Date.now() - t0) / 1000)}s]`); return ok(label, ...rest); }; }
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-adopt-codex-')));
  const dataDir = path.join(scratch, 'data');
  const root = path.join(scratch, 'runtime');
  const work = path.join(scratch, 'work');
  const home = path.join(scratch, 'home');
  const codexLog = path.join(scratch, 'codex.log');
  await Promise.all([work, home, path.join(scratch, 'codex-state')].map(dir => fs.mkdir(dir, { recursive: true })));
  const gates = await createFakeGates(scratch);
  const fake = path.join(ROOT, 'tests', 'lib', 'fake-codex.mjs');
  const sessionMeta = id => readSessions(dataDir)[id] ?? null;
  const usageOf = key => (readUsage(dataDir)?.records ?? []).filter(r => r.id === key);
  // fake の app-server の記録（FAKE_CODEX_LOG。1 行 1 JSON。pid つき）。initialize が何回届いたか・どのプロセスが何を受けたか
  const calls = async () => (await fs.readFile(codexLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const initializes = async () => (await calls()).filter(c => c.method === 'initialize').length;
  const base = {
    PLEIAD_BACKENDS: 'codex', HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    PLEIAD_CODEX_BIN: `node "${fake}"`, FAKE_CODEX_LOG: codexLog, ...gates.env,
    // fake の app-server の会話は、app-server が替わっても残す（Linux は stop() のシグナルで終わる server が app-server も止めるので、前の節の会話を次の節が使うには要る）
    FAKE_CODEX_STATE_DIR: path.join(scratch, 'codex-state'),
  };
  const env = { ...base, PLEIAD_RUNTIME_ROOT: root };
  const holderChildren = async () => {
    const probe = await connectHolder({ dataDir, root });
    try { return probe.welcome.children.filter(x => !x.id.startsWith('chrome-link-')); } finally { probe.close(); }   // 接続の子（Chrome への ws）は数えない
  };
  let a = null, b = null, ca = null, cb = null, m1 = null, m2 = null, holderPid = null;
  // 旧サーバー A と、付け直す新サーバー B
  const startA = async (extra = {}) => { a = await startServer({ env: { ...env, ...extra }, dataDir, timeoutMs: 40_000 }); return a; };
  const startB = async (extra = {}) => { b = await startServer({ env: { ...env, ...extra }, dataDir, timeoutMs: 40_000 }); return b; };
  // 1 つのターンが 1 回だけ締まったこと（turnEnd・完了時刻・restart の中断が無い・走っている印が片付く）
  const assertEndedOnce = (client, id, doneBefore, label) => {
    const ends = client.events.filter(e => e.type === 'turnEnd' && e.sessionId === id);
    assert.deepEqual(ends.map(e => e.outcome), ['ok'], `${label}: turnEnd は 1 回で ok`);
    const meta = sessionMeta(id);
    assert.equal(meta.interrupted ?? null, null, `${label}: restart の中断にならない`);
    assert.equal(meta.turnStartedAt ?? null, null, `${label}: 走っている印は片付く`);
    assert.ok(meta.completedAt > doneBefore, `${label}: 完了時刻を書く`);
  };
  try {
    const found = await ensureHolder({ dataDir, root, mode: 'detached', idleMs: 20_000, timeoutMs: 20_000 });
    holderPid = ownPid(found.pid);
    found.client.close();

    // 1. 載せるかの切り替え: off では保持役の子にならない
    {
      const s = await startServer({ env: { ...base, PLEIAD_RUNTIME_ROOT: root, PLEIAD_CODEX_HOLDER: 'off' }, dataDir, timeoutMs: 30_000 });
      const c = await open({ port: s.port, token: s.token, autoAllow: true });
      try {
        const res = await c.runTurn({ backend: 'codex', cwd: work, prompt: 'plain' }, { ms: WAIT_MS });
        assert.equal(res.outcome, 'ok', s.tail(10));
        assert.deepEqual((await holderChildren()).map(x => x.id), [], 'off: app-server は保持役の子にならない');
      } finally { c.close(); await s.stop(); }
      t.ok('切り替え: PLEIAD_CODEX_HOLDER=off では app-server は保持役の子にならない（今の流れ）', true);
    }

    // サーバーが普通に終わる（main の shutdown。Windows では stop() の強制終了は 'exit' を走らせないので、本番と同じ main への口から終わらせる）ときも、
    // 手を離していない app-server は止めない（保持役の子は残り、次のサーバーが起動で拾う。止めるのはアプリの終了だけ）
    {
      const s = await startServer({ env: { ...base, PLEIAD_RUNTIME_ROOT: root, PLEIAD_HANDOVER: 'on' }, dataDir, timeoutMs: 40_000 });
      const main = await attachMain(dataDir, s);
      const c = await open({ port: s.port, token: s.token, autoAllow: true });
      try {
        await gates.open('hello');
        const res = await c.runTurn({ backend: 'codex', cwd: work, prompt: 'gate:hello shutdown' }, { ms: WAIT_MS });
        assert.equal(res.outcome, 'ok', s.tail(10));
        // 保持役に別の接続でつなぐと、サーバーの接続が外される（親は 1 つ）ので、終わる前の確かめは fake の記録の pid で
        const appServer = (await calls()).filter(x => x.method === 'initialize').at(-1).pid;
        assert.ok(alive(appServer), '終わる前: app-server は走っている');
        c.close();
        main.link.postMessage({ type: 'shutdown' });
        await until(() => s.child.exitCode !== null, WAIT_MS, 'サーバーが終わる');
        await sleep(500);
        assert.ok(alive(appServer), 'サーバーが終わっても、手を離していない app-server は止まらない（次の起動が拾う）');
      } finally { c.close(); try { main.link.kill(); } catch { /* 終わっている */ } await s.stop(); }
      t.ok('サーバーが普通に終わる（main の shutdown）: 手を離していない app-server は止めない（次の起動が起動で拾う。アプリの終了だけが止める）', true);
    }

    a = await startServer({ env, dataDir, timeoutMs: 30_000 });
    // 承認は、準備の間だけ自動で通す（auto）。測るターンの承認は自分で見て答える
    let auto = true;
    const approver = async (ev, self) => { if (auto && ev.type === 'permission') await self.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {}); };
    ca = await open({ port: a.port, token: a.token, onEvent: approver });
    const ids = {};
    // 会話を作るターン（承認なしのゲートのターン。fake の承認はツールの id が毎回同じで、同じプロセスの 2 回目の承認の id が乱数になってしまう）
    await gates.open('hello');
    for (const k of ['Q', 'S', 'D']) {
      const res = await ca.runTurn({ backend: 'codex', cwd: work, prompt: `gate:hello ${k}` }, { ms: WAIT_MS });
      assert.equal(res.outcome, 'ok', a.tail(10));
      ids[k] = res.sessionId;
    }
    // 既定（何も書かない）は保持役の子。同じ app-server が、会話をまたいで 1 本
    {
      const children = await holderChildren();
      assert.deepEqual(children.map(x => [x.id, x.alive, x.policy]), [['codex-app-server', true, 'jsonrpc']], '既定: 共有の app-server が保持役の子（1 本）');
      // 前のサーバー（終了の試験）が残した app-server を、A が起動で引き継ぐ（initialize は送らない）。initialize は off の server と、終了の試験で起こした 1 本の 2 回
      assert.equal((await initializes()), 2, 'initialize は app-server ごとに 1 回（off の server・前のサーバーが起こした 1 本。A は引き継ぐだけ）');
    }
    t.ok('既定（置き場があって何も書かない）: 共有の app-server は保持役の子 1 本。会話をまたいで同じ app-server', true);
    const appServerPid = (await holderChildren())[0].pid;
    auto = false;

    // 2. 途中で引き継ぐ: 承認待ち（Q）・ツールの実行中（S）・サブエージェントの子の承認待ち（D）を、1 回の入れ替えで
    const before = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, sessionMeta(id)?.completedAt]));
    const markA = ca.mark();
    const prompts = { Q: 'approve Q', S: 'gate:s-tool', D: 'subagent D' };
    for (const k of Object.keys(prompts)) void ca.cmd('sendMessage', { sessionId: ids[k], messageId: `adopt-${k}-0001`, prompt: prompts[k] }).catch(() => {});
    const askQ = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS, from: markA });
    const askD = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.D, { ms: WAIT_MS, from: markA });
    await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids.S, { ms: WAIT_MS, from: markA });
    await sleep(400);   // 札の置き直しが保持役へ届くまで
    ca.close(); ca = null;
    // A を SIGTERM で通常停止する。保持役の子は止めない。
    await a.stop(); a = null;

    // 保持役の子: 札つきで走り続けている（B より前にテストがつなぐ。親は 1 つ）
    const taken = {};
    {
      const [child] = await holderChildren();
      assert.equal(child.alive, true, 'app-server は走り続けている');
      assert.equal(child.pid, appServerPid, '同じ app-server');
      assert.deepEqual(Object.keys(child.label.turns).sort(), Object.values(ids).map(id => sessionMeta(id).nativeId ?? id).sort(), '札に 3 つのターン');
      assert.equal(child.pendingRequests.length, 2, '答えていない依頼が控えにある（Q の承認と D の子の承認）');
      for (const k of Object.keys(prompts)) taken[ids[k]] = { card: child.label.turns[sessionMeta(ids[k]).nativeId ?? ids[k]] };
    }
    for (const k of Object.keys(prompts)) assert.ok(taken[ids[k]].card.backendCard?.held, `${k}: 札に Codex の欄`);
    assert.deepEqual(taken[ids.Q].card.waits, [askQ.id], 'Q: 札に出している承認の id');

    b = await startServer({ env, dataDir, timeoutMs: 30_000 });
    cb = await open({ port: b.port, token: b.token, onEvent: approver });
    const askBQ = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS });
    const askBD = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.D, { ms: WAIT_MS });
    await sleep(500);
    assert.equal(askBQ.id, askQ.id, 'Q: 承認の id は A と同じ');
    assert.equal(askBD.id, askD.id, 'D: 子の承認の id は A と同じ');
    assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === ids.Q).length, 1, 'Q: B に承認が 1 つだけ');
    assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === ids.D).length, 1, 'D: B に子の承認が 1 つだけ');
    await cb.cmd('resolvePermission', { id: askBQ.id, allow: true });
    await cb.cmd('resolvePermission', { id: askBD.id, allow: true });
    await gates.open('s-tool');
    for (const k of Object.keys(prompts)) await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids[k], { ms: WAIT_MS }).catch(e => { throw new Error(`${k}: ${e.message}
${b.tail(20)}`); });
    await sleep(500);
    for (const k of Object.keys(prompts)) {
      const id = ids[k];
      const ends = cb.events.filter(e => e.type === 'turnEnd' && e.sessionId === id);
      assert.equal(ends.length, 1, `${k}: turnEnd は 1 回`);
      assert.equal(ends[0].outcome, 'ok', `${k}: 最後まで流れて ok`);
      const meta = sessionMeta(id);
      assert.equal(meta.interrupted ?? null, null, `${k}: restart の中断にならない`);
      assert.equal(meta.turnStartedAt ?? null, null, `${k}: 走っている印は片付く`);
      assert.ok(meta.completedAt > before[k], `${k}: 完了時刻を書く`);
      const usage = usageOf(taken[id].card.presentKey);
      assert.ok(usage.length === 1 || (k === 'D' && usage.length === 0), `${k}: 使用量は presentKey で 1 件（${usage.length}）`);
    }
    {
      const finalOf = async (k, text) => (await cb.cmd('loadSession', { sessionId: ids[k] })).messages.filter(m => m.role === 'assistant' && String(m.text).startsWith(text));
      assert.equal((await finalOf('Q', '了解: approve Q')).length, 1, 'Q: 最後の本文は履歴に 1 回');
      assert.equal((await finalOf('S', 'start end s-tool')).length, 1, 'S: 最後の本文は履歴に 1 回');
      assert.equal((await finalOf('D', '子の承認: accept')).length, 1, 'D: 子の承認に答えて親が続き、最後の本文は 1 回');
      const q = await cb.cmd('loadSession', { sessionId: ids.Q });
      assert.equal(q.messages.flatMap(x => x.toolCalls ?? []).filter(c => String(c.result?.text).endsWith('hi')).length, 1, 'Q: 承認の後のツールの結果が 1 回');
    }
    assert.equal((await holderChildren())[0].pid, appServerPid, 'B も同じ app-server を使っている');
    assert.equal((await initializes()), 2, 'B は initialize を送らない（付け直した app-server は initialize 済み）');
    assert.ok(!b.tail(200).includes('[unhandledRejection]'), b.tail(20));
    assert.ok(b.tail(200).includes('ターンを付け直した'), b.tail(20));
    t.ok('承認待ち・子の承認待ち・ツールの実行中: 通常停止後に B が共有 app-server を付け直し、同じ id の承認が 1 つずつ出て、答える・ゲートを開くと続いて 1 回だけ締まる（initialize は送らない）', true);
    cb.close(); cb = null;
    await b.stop(); b = null;

    // 3. 終わった直後: A が app-server の出力を読まないうちにターンが終わる。B は ack の続きの側（終わりの行）で締める
    {
      await startA();
      ca = await open({ port: a.port, token: a.token });
      const first = await ca.runTurn({ backend: 'codex', cwd: work, prompt: 'gate:hello T' }, { ms: WAIT_MS });
      assert.equal(first.outcome, 'ok', a.tail(10));
      ids.T = first.sessionId;
      const doneBefore = sessionMeta(ids.T).completedAt;
      const markT = ca.mark();
      void ca.cmd('sendMessage', { sessionId: ids.T, messageId: 'tail-T-0001', prompt: 'gate:t-tool' }).catch(() => {});
      await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids.T, { ms: WAIT_MS, from: markT });
      await sleep(400);
      ca.close(); ca = null;
      await a.stop(); a = null;
      // A が居ない間に、app-server はターンを終える（終わりの行は誰も読まない）
      await gates.open('t-tool');
      await until(async () => (await calls()).some(c => c.method === 'gate-completed' && c.gate === 't-tool'), WAIT_MS, 'app-server がターンを終える（A は読んでいない）');
      const takenT = {};
      {
        const [child] = await holderChildren();
        takenT[ids.T] = { card: child.label.turns[sessionMeta(ids.T).nativeId ?? ids.T] };
        assert.ok(takenT[ids.T].card, 'T: 札にターンが残る');
      }
      await startB();
      cb = await open({ port: b.port, token: b.token });
      await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids.T, { ms: WAIT_MS }).catch(e => { throw new Error(`T: ${e.message}
${b.tail(20)}`); });
      await sleep(400);
      assertEndedOnce(cb, ids.T, doneBefore, 'T');
      assert.equal(usageOf(takenT[ids.T].card.presentKey).length, 1, 'T: 使用量は presentKey で 1 件');
      const loaded = await cb.cmd('loadSession', { sessionId: ids.T });
      assert.equal(loaded.messages.filter(m => m.role === 'assistant' && String(m.text).startsWith('start end t-tool')).length, 1, 'T: 最後の本文は履歴に 1 回');
      assert.equal(loaded.messages.flatMap(m => m.toolCalls ?? []).filter(c => String(c.result?.text).endsWith('built')).length, 2, 'T: ツールの結果は 1 回ずつ（会話を作ったターンの分と、このターンの分）');
      t.ok('終わった直後: A が読まないうちに終わったターンを、B が ack の続き（終わりの行）で 1 回だけ締める', true);
      cb.close(); cb = null;
      await b.stop(); b = null;
    }

    // 5. 強制終了（手を離す口を経ない）: 承認待ちのまま A を落とす。札は印と同じ tick・中身が変わるたびに置き直されている
    {
      await startA();
      ca = await open({ port: a.port, token: a.token });
      const markK = ca.mark();
      void ca.cmd('sendMessage', { sessionId: ids.Q, messageId: 'crash-Q-0001', prompt: 'approve K' }).catch(() => {});
      const askK = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS, from: markK });
      const doneBefore = sessionMeta(ids.Q).completedAt;
      await sleep(600);
      ca.close(); ca = null;
      await a.kill(); a = null;
      await startB();
      cb = await open({ port: b.port, token: b.token });
      const askB = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q, { ms: WAIT_MS });
      assert.equal(askB.id, askK.id, '強制終了しても承認の id は A と同じ');
      await cb.cmd('resolvePermission', { id: askB.id, allow: true });
      await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids.Q, { ms: WAIT_MS });
      await sleep(300);
      assertEndedOnce(cb, ids.Q, doneBefore, 'K');
      const records = (readUsage(dataDir)?.records ?? []).filter(r => r.sessionId === ids.Q);
      assert.equal(new Set(records.map(r => r.id)).size, records.length, '使用量の id は重ならない');
      t.ok('強制終了（手を離す口を経ない）: 札の置き直しで B が付け直し、同じ id の承認に答えると続いて 1 回だけ締まる', true);
      cb.close(); cb = null;
      await b.stop(); b = null;
    }

    // 4・6. 通常停止と起動。承認待ち（Q2）・ツールの実行中（S2）と、ターンの外に残る裏の端末（R）を B が復元する
    {
      const envH = { ...env, PLEIAD_HANDOVER: 'on' };
      a = await startServer({ env: envH, dataDir, timeoutMs: 40_000 });
      m1 = await attachMain(dataDir, a);
      ca = await open({ port: a.port, token: a.token });
      for (const k of ['R', 'Q2', 'S2']) {
        const res = await ca.runTurn({ backend: 'codex', cwd: work, prompt: `gate:hello ${k}` }, { ms: WAIT_MS });
        assert.equal(res.outcome, 'ok', a.tail(10));
        ids[k] = res.sessionId;
      }
      const bgOf = running => running.background.find(x => x.sessionId === ids.R);
      // R: 裏の端末を 1 本起こして、ターンは終わる
      const endR = await ca.runTurn({ sessionId: ids.R, backend: 'codex', cwd: work, prompt: 'bgterm go' }, { ms: WAIT_MS });
      assert.equal(endR.outcome, 'ok', a.tail(10));
      const running0 = await until(async () => { const r = await ca.cmd('running'); return bgOf(r)?.tasks?.length === 1 ? r : null; }, WAIT_MS, '裏の端末が running に載る');
      assert.equal(bgOf(running0).held, true, '裏の端末は保持役の子');
      const doneBefore = { Q2: sessionMeta(ids.Q2).completedAt, S2: sessionMeta(ids.S2).completedAt };
      const markH = ca.mark();
      void ca.cmd('sendMessage', { sessionId: ids.Q2, messageId: 'restart-Q2-0001', prompt: 'approve H' }).catch(() => {});
      void ca.cmd('sendMessage', { sessionId: ids.S2, messageId: 'restart-S2-0001', prompt: 'gate:h-tool' }).catch(() => {});
      const askH = await ca.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q2, { ms: WAIT_MS, from: markH });
      await ca.waitFor(e => e.type === 'tool.start' && e.sessionId === ids.S2, { ms: WAIT_MS, from: markH });
      const usageBefore = { Q2: readUsage(dataDir).records.filter(r => r.sessionId === ids.Q2).length, S2: readUsage(dataDir).records.filter(r => r.sessionId === ids.S2).length };
      await sleep(400);   // 札の置き直しが保持役へ届くまで
      const initsAtHandover = await initializes();
      const portA = a.port, tokenA = a.token;
      ca.close(); ca = null;
      // A を普通に止める（main が更新で止めるときと同じ道）。保持役の子は止めない
      await a.stop(); a = null;
      b = await startServer({ env: { ...envH, PLEIAD_PORT: String(portA), PLEIAD_TOKEN: tokenA }, dataDir, timeoutMs: 60_000 });
      assert.equal(b.port, portA, 'B は A と同じポートで待ち受ける');
      m2 = await attachMain(dataDir, b);
      cb = await open({ port: portA, token: tokenA });
      const askB = await cb.waitFor(e => e.type === 'permission' && e.sessionId === ids.Q2, { ms: WAIT_MS });
      await sleep(500);
      assert.equal(askB.id, askH.id, 'Q2: 承認の id は S1 と同じ');
      assert.equal(cb.events.filter(e => e.type === 'permission' && e.sessionId === ids.Q2).length, 1, 'Q2: S2 に承認が 1 つだけ');
      await cb.cmd('resolvePermission', { id: askB.id, allow: true });
      await gates.open('h-tool');
      for (const k of ['Q2', 'S2']) await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids[k], { ms: WAIT_MS }).catch(e => { throw new Error(`${k}: ${e.message}
${b.tail(20)}`); });
      await sleep(500);
      for (const k of ['Q2', 'S2']) {
        assertEndedOnce(cb, ids[k], doneBefore[k], k);
        assert.equal(readUsage(dataDir).records.filter(r => r.sessionId === ids[k]).length, usageBefore[k] + 1, `${k}: 使用量はこのターンの分が 1 件`);
      }
      assert.equal(await initializes(), initsAtHandover, '通常起動で付け直しても initialize は送らない');
      // 裏の端末: S2（新しいサーバー）が app-server に聞き直して数え直している。止めると item/completed が届いて消える
      {
        const running = await until(async () => { const r = await cb.cmd('running'); return bgOf(r)?.tasks?.length === 1 ? r : null; }, WAIT_MS, '裏の端末が新しいサーバーで数え直される');
        assert.equal(bgOf(running).held, true, '新しいサーバーでも held');
        assert.equal(bgOf(running).tasks[0].id, bgOf(running0).tasks[0].id, '同じ端末（itemId）');
        const stopped = await cb.cmd('stopBackground', { sessionId: ids.R, taskId: bgOf(running).tasks[0].id });
        assert.equal(stopped.stopped, true);
        await until(async () => !bgOf(await cb.cmd('running'))?.tasks?.length, WAIT_MS, '止めた端末が running から消える');
      }
      assert.ok(!b.tail(300).includes('[unhandledRejection]'), b.tail(20));
      t.ok('main が起こした起動: A を普通に止めて B を同じトークン・ポートで起こすと、保持役の Codex のターン（承認待ち・ツールの実行中）を起動で付け直す。承認は同じ id で 1 つ、turnEnd・completedAt・使用量は 1 回', true);
      t.ok('裏の端末: B が app-server に聞き直して数え直し、止めるとターンの外の item/completed で消える', true);
      cb.close(); cb = null;
      m2.link.leave(); m2 = null;
      m1 = null;   // A と一緒に切れている
      await b.stop(); b = null;
    }

    // 8. 互換の接続先（Pleiad の道具は dynamicTools で、呼び出しは item/tool/call でこのサーバーに来る）。
    //    U: サーバーが居ない間に届く呼び出し・E: 実行中に切り替わる呼び出し・X: 切り替わる前に接続先を消した会話
    {
      const key = 'sk-compat-' + 's'.repeat(24);
      const api = await startFakeCompatApi({ keys: [key], auth: 'bearer', models: ['vendor/fake-large'] });
      try {
        // 前の節はサーバーを強制終了で終える。書いている最中だった置き場のロックが残ると、接続先の保存が断られるので消す
        for (const name of await fs.readdir(dataDir)) if (name.endsWith('.lock') && name.includes('secret')) await fs.rm(path.join(dataDir, name), { force: true });
        await startA();
        ca = await open({ port: a.port, token: a.token });
        const saveEndpoint = async name => {
          const input = { agent: 'codex', name, preset: 'custom', baseUrl: `${api.url}/v1`, authMode: 'bearer', key, roles: { main: 'vendor/fake-large' } };
          const checked = await ca.cmd('compatEndpointCheck', { input });
          return (await ca.cmd('compatEndpointSave', { input, receipt: checked.receipt })).id;
        };
        const kept = await saveEndpoint('kept'), removed = await saveEndpoint('removed');
        await gates.open('hello');
        for (const [k, endpoint] of [['U', kept], ['E', kept], ['X', removed]]) {
          const { sessionId } = await ca.cmd('newSession', { backend: 'codex', cwd: work });
          await ca.cmd('setTurnSettings', { sessionId, endpoint });
          const res = await ca.runTurn({ sessionId, prompt: `gate:hello ${k}`, mode: 'yolo' }, { ms: WAIT_MS });
          assert.equal(res.outcome, 'ok', a.tail(10));
          ids[k] = sessionId;
        }
        const marker = k => path.join(work, `${k}.ran`).replaceAll('\\', '/');
        const runs = async k => (await fs.readFile(marker(k), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
        const shell = (command, extra = {}) => ({ tool: 'pleiad_shell__run', arguments: { command, ...extra } });
        const prompts = {
          U: { gate: 'u-go', calls: [shell(`echo run >> "${marker('U')}"`), { tool: 'pleiad_shell__nope', arguments: {} }] },
          E: { calls: [shell(`echo run >> "${marker('E')}"; sleep 60`, { timeoutMs: 90_000 })] },
          X: { gate: 'u-go', calls: [shell(`echo run >> "${marker('X')}"`)] },
        };
        for (const k of Object.keys(prompts)) void ca.cmd('sendMessage', { sessionId: ids[k], messageId: `dyn-${k}-0001`, prompt: `dyn:${JSON.stringify({ tag: k, ...prompts[k] })}`, mode: 'yolo' }).catch(() => {});
        await until(async () => await runs('E') === 1, WAIT_MS, `E の道具が実行中\n${a.tail(20)}`);
        await ca.cmd('compatEndpointDelete', { id: removed });
        await sleep(400);   // 札の置き直しが保持役へ届くまで
        ca.close(); ca = null;
        await a.kill(); a = null;
        const logged = async (k, method) => (await calls()).filter(c => c.method === method && c.tag === k);
        await gates.open('u-go');   // サーバーが居ない間に、app-server は U と X の道具を呼ぶ
        await until(async () => (await logged('U', 'item/tool/call')).length && (await logged('X', 'item/tool/call')).length, WAIT_MS, 'サーバーが居ない間の呼び出し');
        await startB();
        const cards = [];
        cb = await open({ port: b.port, token: b.token, onEvent: async (ev, self) => {
          if (ev.type !== 'permission') return;
          cards.push(ev.toolName);
          await self.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
        } });
        for (const k of Object.keys(prompts)) await cb.waitFor(e => e.type === 'turnEnd' && e.sessionId === ids[k], { ms: WAIT_MS }).catch(e => { throw new Error(`${k}: ${e.message}\n${b.tail(20)}`); });
        const replies = async k => logged(k, 'reply');
        const succeeded = reply => reply?.result?.success === true && reply.result.contentItems?.[0]?.type === 'inputText';
        const failed = reply => reply?.result?.success === false && reply.result.contentItems?.[0]?.type === 'inputText' && Boolean(reply.result.contentItems[0].text);
        const u = await replies('U'), e = await replies('E'), x = await replies('X');
        const brief = list => JSON.stringify(list.map(r => r.result ?? r.error)).slice(0, 600);
        t.ok('付け直した後: サーバーが居ない間の呼び出しは 1 回だけ実行され、道具の返事の形で返る', await runs('U') === 1 && succeeded(u[0]), brief(u));
        t.ok('付け直した後: 呼び先の失敗は、道具の失敗の形で返る', failed(u[1]), brief(u));
        t.ok('付け直した後: 接続先を消した会話でも道具は動く', await runs('X') === 1 && succeeded(x[0]), brief(x));
        t.ok('実行中だった呼び出し: もう一度実行せず、道具の失敗で返る', await runs('E') === 1 && failed(e[0]) && e.length === 1, `${await runs('E')} ${brief(e)}`);
        t.ok('付け直した後: 道具の呼び出しで承認カードは出ない', cards.length === 0, JSON.stringify(cards));
        cb.close(); cb = null;
        await b.stop(); b = null;
      } finally { await api.close(); }
    }

    // 7. 後片付け: 保持役に shutdown を送り、保持役の子（fake の app-server）が全部終わる
    {
      const pids = (await holderChildren()).filter(x => x.alive && x.pid).map(x => x.pid);
      // 保持役に残っている app-server を、保持役の shutdown で止める（アプリの終了の道）
      const probe = await connectHolder({ dataDir, root });
      probe.shutdown();
      probe.close();
      await until(() => !alive(holderPid), 10_000, '保持役が終わる');
      for (const pid of pids) await until(() => !alive(pid), 10_000, `fake の app-server（${pid}）が終わる`);
      holderPid = null;
      t.ok('後片付け: 保持役・fake の app-server が残らない', true);
    }
  } catch (error) {
    // 失敗したときの手がかり（直近のイベントとサーバーの出力）
    const brief = client => (client?.events ?? []).slice(-25).map(e => `${e.type}${e.sessionId ? `:${String(e.sessionId).slice(-6)}` : ''}`).join(' ');
    error.message += `
  A events: ${brief(ca)}
  B events: ${brief(cb)}
  A tail: ${a?.tail(15)}
  B tail: ${b?.tail(15)}`;
    throw error;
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
