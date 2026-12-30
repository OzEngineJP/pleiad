// 子のアカウント表示（web/task-account.mjs・core/remote-delegation.mjs・core/agent-tasks.mjs・web/background-model.mjs・web/history/delegate-cards.mjs）:
//   - 名前の決め方（登録・改名・削除・メール伏せ・CLI のログイン・互換の接続先・Pleiad Plus・替わった子・不明・日英）
//   - ホストの便りの受け渡し（新旧の組み合わせ・メール伏せ・60 文字上限・孫・つなぎ直し追いつき・途中の切り替え・account: null の維持）
//   - running() の最小項目と sync() のラベル維持
//   - ネイティブのサブエージェントが親（タスク・会話）のアカウントを継ぐこと
//   - 委譲カード: アカウントだけの変化で描き直されること・読み上げ名に名前が入ること
//   - 名前の一覧の読み取りが返ってこなくても、サーバーが起動すること（fake のサーバー）
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ACCOUNT_LABEL_MAX, maskEmail, cleanAccountLabel, readRemoteTaskAccount,
  resolveTaskAccount, taskAccountFields, formatTaskAccount, taskAccountDisplay,
  inheritTaskAccount, taskModelParts,
} from '../../web/task-account.mjs';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';
import { workItems } from '../../web/background-model.mjs';
import { createDelegateCards } from '../../web/history/delegate-cards.mjs';
import { renderToolCall, withReactHistory } from '../lib/history-react.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { lang, setLanguage } from '../../web/i18n.mjs';

export const name = 'child-account-label';
export const title = '子のアカウント名の解決・別 PC の便りの送受・サブエージェント継承・委譲カードの描き直し';

const JA = { cliLabel: 'CLI のログイン', unknownLabel: '不明なアカウント' };
const EN = { cliLabel: 'CLI login', unknownLabel: 'Unknown account' };

export default async function (t) {
  // ---- 0. 名前の一覧の読み取りが返ってこなくても、サーバーの起動は終わる
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-child-acct-boot-'));
    let server;
    try {
      server = await startServer({ dataDir: dir, timeoutMs: 30_000, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_TEST_CONNECTION_LABELS_STALL: '1' } });
      const client = await open(server);
      try { await client.cmd('running'); } finally { client.close(); }
      t.ok('名前の一覧の読み取りが返らなくても、サーバーは起動して応答する', true);
    } finally {
      await server?.stop();
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // ---- 1. 名前の決め方（web/task-account.mjs）
  {
    const accounts = new Map([['acct-work', '仕事用'], ['acct-mail', 'alice@example.com'], ['acct-renamed', '個人用（新）']]);
    const endpoints = new Map([['ep-or', 'OpenRouter']]);
    const lookup = {
      accountName: id => accounts.get(id) ?? null,
      endpointName: id => endpoints.get(id) ?? null,
      hasAccounts: b => !['devin', 'fake', 'agent'].includes(b),
      defaultConnectionLabel: b => (b === 'agent' ? 'Pleiad Plus' : null),
    };

    // 登録したアカウント（id から今の登録名を引く・古い記録名より優先）
    const renamed = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: 'acct-renamed', accountLabel: '個人用（旧）' } } }, lookup);
    assert.deepEqual(renamed, { accountKind: 'named', accountLabel: '個人用（新）' });
    // メールアドレスは伏せる
    const mail = resolveTaskAccount({ backend: 'antigravity', routing: { target: { backend: 'antigravity', account: 'acct-mail' } } }, lookup);
    assert.deepEqual(mail, { accountKind: 'named', accountLabel: 'a***@example.com' });
    assert.equal(maskEmail('担当 user@example.com'), '担当 u***@example.com');
    // 削除済みでも記録に名前があれば記録の名前（メールは伏せる）
    const deletedWithSaved = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: 'acct-gone', accountLabel: 'bob@example.com' } } }, lookup);
    assert.deepEqual(deletedWithSaved, { accountKind: 'named', accountLabel: 'b***@example.com' });
    // 削除済みで記録にも無ければ不明
    const deletedNoSaved = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: 'acct-gone' } } }, lookup);
    assert.deepEqual(deletedNoSaved, { accountKind: 'unknown', accountLabel: null });
    assert.equal(formatTaskAccount(deletedNoSaved, JA), '不明なアカウント');
    assert.equal(formatTaskAccount(deletedNoSaved, EN), 'Unknown account');
    // CLI のログイン（account: '' は古い記録に日本語ラベルが残っていても cli になり、見る画面の言語で出る）
    const cli = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: '', accountLabel: 'CLI のログイン' } } }, lookup);
    assert.deepEqual(cli, { accountKind: 'cli', accountLabel: null });
    assert.equal(formatTaskAccount(cli, JA), 'CLI のログイン');
    assert.equal(formatTaskAccount(cli, EN), 'CLI login');
    // Devin / fake（アカウントを持てないエージェント）は CLI のログイン
    const devin = resolveTaskAccount({ backend: 'devin', routing: { target: { backend: 'devin', account: null } } }, lookup);
    assert.deepEqual(devin, { accountKind: 'cli', accountLabel: null });
    // Pleiad Agent の既定接続
    const agent = resolveTaskAccount({ backend: 'agent', routing: { target: { backend: 'agent', account: null } } }, lookup);
    assert.deepEqual(agent, { accountKind: 'named', accountLabel: 'Pleiad Plus' });
    // 互換の接続先
    const compat = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: null, endpoint: 'ep-or', endpointLabel: 'OldName' } } }, lookup);
    assert.deepEqual(compat, { accountKind: 'named', accountLabel: 'OpenRouter' });
    // 接続先の名前が届いていないときは id を名前のように出さず不明
    const compatUnknown = resolveTaskAccount({ backend: 'claude', routing: { target: { backend: 'claude', account: null, endpoint: 'ep-missing' } } }, lookup);
    assert.deepEqual(compatUnknown, { accountKind: 'unknown', accountLabel: null });
    // 途中で替わった子（routing.target が今のアカウントを指す）
    const switched = resolveTaskAccount({
      backend: 'claude',
      routing: {
        target: { backend: 'claude', account: 'acct-work', accountLabel: '仕事用' },
        attempts: [{ target: { backend: 'claude', account: 'acct-renamed', accountLabel: '個人用（旧）' } }],
      },
    }, lookup);
    assert.deepEqual(switched, { accountKind: 'named', accountLabel: '仕事用' });
    // 別の PC の子: ホストの id をローカルの登録アカウントから絶対に引かない
    const remoteOld = resolveTaskAccount({
      host: { hostId: 'h1', name: 'PC-2' }, backend: 'claude',
      account: 'acct-work', routing: { mode: 'host', target: { backend: 'claude', account: 'acct-work' } },
    }, lookup);
    assert.deepEqual(remoteOld, { accountKind: 'unknown', accountLabel: null });
    // 別の PC の子: 届いた名前と上限長・制御文字除去・メール伏せ
    const longRaw = `  \t${'あ'.repeat(ACCOUNT_LABEL_MAX + 15)}\n`;
    assert.equal([...cleanAccountLabel(longRaw)].length, ACCOUNT_LABEL_MAX);
    const remoteNamed = readRemoteTaskAccount({ accountKind: 'named', accountLabel: 'carol@example.com' });
    assert.deepEqual(remoteNamed, { accountKind: 'named', accountLabel: 'c***@example.com' });
    const remoteCli = readRemoteTaskAccount({ accountKind: 'cli', accountLabel: 'ignored' });
    assert.deepEqual(remoteCli, { accountKind: 'cli', accountLabel: null });
    // モデル・強さ・アカウントの部品（短いモデル名は縮めない）
    const shortParts = taskModelParts({ model: 'opus', effort: 'high', account: '仕事用' });
    assert.equal(shortParts.full, 'opus · high · 仕事用');
    assert.equal(shortParts.keep, 'high · 仕事用');
    assert.equal(shortParts.short, true);
    const longParts = taskModelParts({ model: 'gemini-4-hydrogen-medium', effort: 'high', account: 'h***@example.com' });
    assert.equal(longParts.full, 'gemini-4-hydrogen-medium · high · h***@example.com');
    assert.equal(longParts.short, false);
    const noModel = taskModelParts({ model: '', effort: '', account: '仕事用' });
    assert.equal(noModel.full, '仕事用');
    assert.equal(noModel.keep, '仕事用');
    t.ok('名前の決め方（登録・改名・削除・メール伏せ・CLI のログイン・互換・Pleiad Plus・替わった子・不明・別 PC 隔離・部品）', true);
  }

  // ---- 2. agentTasks.running() の最小項目と sync() のラベル維持
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-child-acct-tasks-'));
    const tasks = await createAgentTasks({
      dataDir: dir,
      canStart: () => false,
      accountOf: r => resolveTaskAccount(r, { accountName: id => (id === 'acct-1' ? '仕事用' : null), hasAccounts: b => b === 'claude' }),
      prepare: async (_owner, args) => ({
        backend: args.backend, model: args.model ?? 'opus', effort: args.effort ?? 'high',
        cwd: dir, mode: 'default', sessionId: 'child-sess-1',
        routing: { mode: 'pinned', kind: 'mechanical', target: { backend: args.backend, model: args.model ?? 'opus', account: 'acct-1', accountLabel: '仕事用（旧）' } },
      }),
      execute: async () => ({ outcome: 'ok', text: 'ok' }),
      deliver: async () => 'ok',
    });
    try {
      const created = await tasks.call('parent-1', 'pleiad_delegate', { backend: 'claude', task: '秘密の長い依頼文', title: '仕事' }, null, 'ja');
      const liveRows = tasks.running();
      assert.equal(liveRows.length, 1);
      assert.equal(liveRows[0].accountKind, 'named');
      assert.equal(liveRows[0].accountLabel, '仕事用', 'running() は今の登録名で解決した名前を載せる');
      assert.equal(liveRows[0].task, undefined, 'running() に依頼文は載せない');
      assert.equal(liveRows[0].routing, undefined, 'running() に振り分けの記録は載せない');

      // sync() でアカウントが替わったとき、新しい accountLabel を残す（捨てない）
      const synced1 = await tasks.sync('child-sess-1', { backend: 'claude', model: 'opus', effort: 'high', mode: 'default', account: 'acct-2', accountLabel: '個人用' });
      assert.equal(synced1, created.taskId);
      const after1 = tasks.get(created.taskId);
      assert.equal(after1.routing.target.account, 'acct-2');
      assert.equal(after1.routing.target.accountLabel, '個人用');

      // sync() で互換の接続先へ替わったとき
      const synced2 = await tasks.sync('child-sess-1', { backend: 'claude', model: 'z-ai/glm-4.6', effort: 'high', mode: 'default', account: null, endpoint: 'ep-1', endpointLabel: 'OpenRouter' });
      assert.equal(synced2, created.taskId);
      const after2 = tasks.get(created.taskId);
      assert.equal(after2.routing.target.account, null);
      assert.equal(after2.routing.target.endpoint, 'ep-1');
      assert.equal(after2.routing.target.endpointLabel, 'OpenRouter');

      // sync() で CLI のログインへ戻ったとき、古い accountLabel を残さない
      const synced3 = await tasks.sync('child-sess-1', { backend: 'claude', model: 'opus', effort: 'high', mode: 'default', account: '', accountLabel: null });
      assert.equal(synced3, created.taskId);
      const after3 = tasks.get(created.taskId);
      assert.equal(after3.routing.target.account, '');
      assert.equal(after3.routing.target.accountLabel, undefined);
      assert.equal(after3.routing.target.endpoint, undefined);

      // 人が子を別のエージェントへ替えた（routing.changed は無い）とき、target の backend・model・effort・接続を 1 組で書き換える
      const synced4 = await tasks.sync('child-sess-1', { backend: 'codex', model: 'gpt-6', effort: 'low', mode: 'default', account: null });
      assert.equal(synced4, created.taskId);
      const after4 = tasks.get(created.taskId);
      assert.equal(after4.backend, 'codex');
      assert.equal(after4.routing.target.backend, 'codex');
      assert.equal(after4.routing.target.model, 'gpt-6');
      assert.equal(after4.routing.target.effort, 'low');
      assert.equal(after4.routing.target.account, null);
      assert.equal(after4.routing.target.endpoint, undefined);

      // アカウントの値が同じまま（どちらも CLI のログイン）エージェントだけ替わっても、1 組で書き換える
      await tasks.sync('child-sess-1', { backend: 'codex', model: 'gpt-6', effort: 'low', mode: 'default', account: '' });
      await tasks.sync('child-sess-1', { backend: 'claude', model: 'sonnet', effort: 'medium', mode: 'default', account: '' });
      const after5 = tasks.get(created.taskId);
      assert.deepEqual(
        [after5.routing.target.backend, after5.routing.target.model, after5.routing.target.effort, after5.routing.target.account],
        ['claude', 'sonnet', 'medium', ''],
      );
      t.ok('agentTasks.running() は最小項目だけ載せ、sync() はアカウント・接続先の切り替えで見出しを保ち、エージェントの切り替えを 1 組で残す', true);
    } finally {
      await tasks.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // ---- 3. 別の PC（ホスト）の便りの受け渡し（新旧・伏せたメール・長さ上限・孫・追いつき・途中切替）
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-child-acct-remote-'));
    const tasks = await createAgentTasks({
      dataDir: dir, canStart: () => false,
      prepare: async () => { throw new Error('unused'); },
      execute: async () => ({ outcome: 'ok', text: '' }),
      deliver: async () => 'ok',
    });
    const listeners = { event: new Set(), state: new Set(), hosts: new Set(), ready: new Set() };
    let nextTaskResp = null;
    let nextViewResp = null;
    const syncedCalls = [];
    const bridge = {
      hosts: [{ hostId: 'h-remote', name: 'PC-2', hostName: 'PC-2', state: 'ready', allowed: true, view: true, features: { accounts: true } }],
      connected: true,
      refresh: async () => bridge.hosts,
      request: async (_hostId, op) => {
        if (op === 'delegate') return { task: nextTaskResp };
        return {};
      },
      view: async () => nextViewResp,
      sync: async (hostId, ids) => { syncedCalls.push({ hostId, ids }); return true; },
      onEvent: fn => { listeners.event.add(fn); return () => listeners.event.delete(fn); },
      onState: fn => { listeners.state.add(fn); return () => listeners.state.delete(fn); },
      onHosts: fn => { listeners.hosts.add(fn); return () => listeners.hosts.delete(fn); },
      onReady: fn => { listeners.ready.add(fn); return () => listeners.ready.delete(fn); },
    };
    const remote = createRemoteDelegation({ bridge, tasks: () => tasks, agentT: (_l, k) => k });
    remote.start();
    const fireEvent = async ev => { for (const fn of listeners.event) await fn('h-remote', ev); };
    const fireReady = async () => { for (const fn of listeners.ready) await fn('h-remote', { state: 'ready', allowed: true }); };

    try {
      // 3a. 新ホスト → 新端末（登録アカウント・メール伏せ・長さ上限・account: null の維持）
      const tid1 = 'pleiad-task-11111111-1111-4111-8111-111111111111';
      nextTaskResp = {
        taskId: tid1, title: '別 PC の仕事', status: 'running', rawStatus: 'running',
        backend: 'claude', model: 'opus', effort: 'high',
        accountKind: 'named', accountLabel: `仕事用 test@example.com ${'x'.repeat(100)}`,
        routing: { kind: 'implement', mode: 'pinned', backend: 'claude', model: 'opus' },
        createdAt: 1000, updatedAt: 1000,
      };
      await remote.delegate({ owner: 'owner-1', turn: null, args: { host: 'PC-2', kind: 'implement', task: 'work' }, lng: 'ja' });
      let row1 = tasks.get(tid1);
      assert.equal(row1.accountKind, 'named');
      assert.ok(row1.accountLabel.startsWith('仕事用 t***@example.com '), row1.accountLabel);
      assert.equal([...row1.accountLabel].length, ACCOUNT_LABEL_MAX, '受ける側で 60 文字の上限で切る');
      assert.equal(row1.routing.target.account, null, 'ホストのアカウント id は持たない');
      assert.equal(row1.routing.target.accountLabel, row1.accountLabel);

      // 3b. 上限・ログイン切れ等で途中で替わった便り（別アカウント → さらに CLI のログインへ）
      await fireEvent({
        t: 'task',
        task: {
          ...nextTaskResp, updatedAt: 2000,
          accountKind: 'named', accountLabel: '個人用',
        },
      });
      row1 = tasks.get(tid1);
      assert.equal(row1.accountKind, 'named');
      assert.equal(row1.accountLabel, '個人用');
      assert.equal(row1.routing.target.accountLabel, '個人用');

      await fireEvent({
        t: 'task',
        task: {
          ...nextTaskResp, updatedAt: 3000,
          accountKind: 'cli',
        },
      });
      row1 = tasks.get(tid1);
      assert.equal(row1.accountKind, 'cli');
      assert.equal(row1.accountLabel, undefined, 'CLI のログインへ替わったら前の名前を消す');
      assert.equal(row1.routing.target.accountKind, 'cli');
      assert.equal(row1.routing.target.accountLabel, undefined);

      // 3c. つなぎ直しの追いつき（sync → task の便り）で新しい名前が入る
      await fireReady();
      assert.ok(syncedCalls.some(c => c.hostId === 'h-remote' && c.ids.includes(tid1)));
      await fireEvent({
        t: 'task',
        task: {
          ...nextTaskResp, updatedAt: 4000,
          accountKind: 'named', accountLabel: '追いつき後アカウント',
        },
      });
      row1 = tasks.get(tid1);
      assert.equal(row1.accountKind, 'named');
      assert.equal(row1.accountLabel, '追いつき後アカウント');

      // アカウントに触れない便り（起動した直後で名前の一覧を読み終えていないホスト）は、前に届いた名前を残す
      const { accountKind: _kind, accountLabel: _label, ...silent } = nextTaskResp;
      await fireEvent({ t: 'task', task: { ...silent, updatedAt: 5000 } });
      row1 = tasks.get(tid1);
      assert.equal(row1.accountLabel, '追いつき後アカウント');
      assert.equal(resolveTaskAccount(row1).accountLabel, '追いつき後アカウント');

      // 3d. 古いホスト（accountKind / accountLabel 無し）→ エラーにならず unknown
      const tidOld = 'pleiad-task-22222222-2222-4222-8222-222222222222';
      nextTaskResp = {
        taskId: tidOld, title: '古いホストの子', status: 'running', rawStatus: 'running',
        backend: 'claude', model: 'opus', effort: 'high',
        routing: { kind: 'mechanical', mode: 'pinned', backend: 'claude', model: 'opus' },
        createdAt: 1500, updatedAt: 1500,
      };
      await remote.delegate({ owner: 'owner-1', turn: null, args: { host: 'PC-2', kind: 'mechanical', task: 'old' }, lng: 'ja' });
      const rowOld = tasks.get(tidOld);
      assert.equal(resolveTaskAccount(rowOld).accountKind, 'unknown');
      assert.equal(rowOld.accountLabel ?? null, null);
      assert.equal(taskAccountDisplay(rowOld, {}, JA), '不明なアカウント');
      assert.equal(taskAccountDisplay(rowOld, {}, EN), 'Unknown account');

      // 3e. 別の PC の子の孫（view の task・descendants もメール伏せ・長さ上限・古い版 unknown を守る）
      const tidChild = 'pleiad-task-33333333-3333-4333-8333-333333333333';
      const tidChildOld = 'pleiad-task-44444444-4444-4444-8444-444444444444';
      nextViewResp = {
        task: { taskId: tid1, accountKind: 'named', accountLabel: 'root@example.com' },
        messages: [], from: 0, total: 0, full: true,
        descendants: [
          { taskId: tidChild, parentTaskId: tid1, title: '孫', status: 'running', rawStatus: 'running', backend: 'codex', model: 'gpt-6',
            accountKind: 'named', accountLabel: `grand@example.com ${'z'.repeat(100)}` },
          { taskId: tidChildOld, parentTaskId: tid1, title: '古い孫', status: 'running', rawStatus: 'running', backend: 'claude', model: 'sonnet' },
        ],
      };
      const viewed = await remote.view({ taskId: tid1 });
      assert.equal(viewed.state, 'ok');
      assert.equal(viewed.task.accountLabel, 'r***@example.com');
      assert.equal(viewed.descendants[0].accountKind, 'named');
      assert.ok(viewed.descendants[0].accountLabel.startsWith('g***@example.com '));
      assert.equal([...viewed.descendants[0].accountLabel].length, ACCOUNT_LABEL_MAX);
      assert.equal(viewed.descendants[1].accountKind, 'unknown');
      assert.equal(viewed.descendants[1].accountLabel, null);
      t.ok('ホストの便り（新旧・メール伏せ・長さ上限・途中切替・追いつき・孫・account: null 維持）', true);
    } finally {
      await tasks.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // ---- 4. サブエージェントが親の名前になること（親がタスク / 親が会話）
  {
    const parentTask = {
      taskId: 't-parent', parentSessionId: 'root-sess', sessionId: 'child-sess',
      status: 'running', backend: 'claude', model: 'opus', effort: 'high',
      accountKind: 'named', accountLabel: '仕事用', account: 'acct-work', createdAt: 100,
    };
    const items = workItems({
      roots: ['root-sess'],
      tasks: [parentTask],
      subagents: [
        { id: 'sub-root', sessionId: 'root-sess', backend: 'claude', model: 'sonnet', status: 'running', startedAt: 200, accountKind: 'named', accountLabel: '個人用' },
        { id: 'sub-child', sessionId: 'child-sess', backend: 'claude', model: 'haiku', status: 'running', startedAt: 300 },
        { id: 'sub-server', sessionId: 'root-sess', backend: 'claude', model: 'sonnet', status: 'running', startedAt: 400, accountKind: 'named', accountLabel: 'OpenRouter' },
      ],
      waiting: () => false,
      backend: 'claude',
    });
    const subRoot = items.find(x => x.agentId === 'sub-root');
    const subChild = items.find(x => x.agentId === 'sub-child');
    const subServer = items.find(x => x.agentId === 'sub-server');
    assert.equal(taskAccountDisplay(subRoot, {}, JA), '個人用', '親が会話のサブエージェントは会話のアカウントになる');
    assert.equal(taskAccountDisplay(subChild, {}, JA), '仕事用', '親が委譲の子のサブエージェントは親タスクのアカウントになる');
    assert.equal(taskAccountDisplay(subServer, {}, JA), 'OpenRouter', 'サーバーが解決済みのアカウントを載せたサブエージェントはそれを使う');

    // inheritTaskAccount はリモート親のローカル id を写さない
    const inheritedRemote = inheritTaskAccount({ host: { hostId: 'h1' }, account: 'acct-remote', accountKind: 'named', accountLabel: '別 PC 用' });
    assert.equal(inheritedRemote.account, undefined);
    assert.equal(inheritedRemote.accountLabel, '別 PC 用');
    t.ok('サブエージェントは親（委譲の子・会話）のアカウントを継ぐ', true);
  }

  // ---- 5. 会話の委譲カード: アカウントだけが替わったときの描き直しと読み上げ名
  await withReactHistory(async () => {
    const previousLanguage = lang;
    await setLanguage('ja');
    try {
      const taskId = 'pleiad-task-55555555-5555-4555-8555-555555555555';
      let currentTask = {
        taskId, title: '一覧を直す', status: 'running', backend: 'claude', model: 'opus', effort: 'high',
        accountKind: 'named', accountLabel: '仕事用',
        routing: { mode: 'pinned', kind: 'mechanical', target: { backend: 'claude', model: 'opus', account: null, accountKind: 'named', accountLabel: '仕事用' } },
      };
      const index = {
        get: id => (id === taskId ? currentTask : null),
        all: () => [currentTask],
        askedTasks: new Set([taskId]),
        fetch: async () => {},
      };
      const thread = document.createElement('div');
      const card = renderToolCall('mcp__pleiad_agents__pleiad_delegate', { kind: 'mechanical', title: '一覧を直す', task: '一覧を直す。' });
      thread.append(card);
      const cards = createDelegateCards({
        $: () => null, activeBackendId: () => 'claude',
        backgroundItems: () => [{
          key: `t:${taskId}`, taskId, group: 'agent', source: 'task', live: true, status: 'running',
          backend: currentTask.backend, model: currentTask.model, effort: currentTask.effort,
          accountKind: currentTask.accountKind, accountLabel: currentTask.accountLabel,
        }],
        cachedVocabFor: () => ({ models: { opus: { label: 'Opus' } }, modes: {} }),
        capsOf: () => ({ subagents: true }), cardCtx: new WeakMap(), clockOf: () => '12:00', clockText: () => '0:10',
        closeChildChromeWindow: () => {}, closingChildWindows: new Set(), conversationSupport: {},
        delegateRoots: () => [[thread, null]], elapsedText: () => '0:10',
        hostMark: () => document.createElement('span'),
        labelOf: b => (b === 'claude' ? 'Claude Code' : b),
        loadVocab: async () => {},
        markOf: () => { const s = document.createElement('span'); s.setAttribute('aria-label', '実行中'); return s; },
        modelText: item => taskModelParts({ model: item.model, effort: item.effort, account: taskAccountDisplay(item, {}, JA) }).full,
        openChildChromeWindow: () => {}, openFromCard: () => {}, openWork: () => {},
        state: { current: 'root-1', cwd: '' }, subagentToolsOf: () => new Set(),
        TASK_LIVE: new Set(['queued', 'running', 'cancelling', 'waiting']),
        TASK_STATUS: { running: '実行中', waiting: '承認待ち' },
        taskChromeRows: new Map(), taskIndex: { forScope: () => index }, taskRoot: 'root-1', thread, timeOf: () => Date.now(),
      });
      cards.linkDelegateCard(card, { kind: 'mechanical', title: '一覧を直す', task: '一覧を直す。' }, { text: JSON.stringify({ taskId, routing: currentTask.routing }) });
      assert.ok(card.querySelector('.rt-route-text').textContent.includes('仕事用'), card.querySelector('.rt-route-text').textContent);
      assert.ok(card.querySelector('.tc-head').getAttribute('aria-label').includes('仕事用'), card.querySelector('.tc-head').getAttribute('aria-label'));

      // モデル・エージェントは同じまま、アカウントだけ替わる → routeSig が変わり描き直される
      currentTask = {
        ...currentTask, accountLabel: '個人用',
        routing: { ...currentTask.routing, target: { ...currentTask.routing.target, accountLabel: '個人用' } },
      };
      cards.paintDelegateCards();
      assert.ok(card.querySelector('.rt-route-text').textContent.includes('個人用'), card.querySelector('.rt-route-text').textContent);
      assert.ok(card.querySelector('.rt-detail').textContent.includes('個人用'), card.querySelector('.rt-detail').textContent);
      assert.ok(card.querySelector('.tc-head').getAttribute('aria-label').includes('個人用'), card.querySelector('.tc-head').getAttribute('aria-label'));
      t.ok('委譲カードはアカウントだけの変化で描き直され、読み上げ名にもアカウントが入る', true);
    } finally {
      await setLanguage(previousLanguage);
    }
  })();
}
