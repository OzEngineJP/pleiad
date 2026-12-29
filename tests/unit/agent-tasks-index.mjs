import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createTaskIndex } from '../../core/agent-tasks-index.mjs';
import { normalizeSdkMessage } from '../../core/backends/claude-normalize.mjs';

export const name = 'agent-tasks-index';
export const title = '委譲タスクの記録の索引（動きのある行だけを毎回見る・親の会話ごとに引く。完了済みの数千件を 500ms ごとになめない）';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, label = 'timeout') { for (let i = 0; i < 400; i++) { if (await fn()) return; await sleep(5); } throw new Error(label); }

// 完了して通知も済んだ行（記録のほとんど）。kick が何もしない行
const doneRow = (i, parent = `parent-${i % 20}`) => ({ taskId: `ply-task-done-${i}`, parentSessionId: parent, sessionId: `child-done-${i}`, manager: 'ply', depth: 1,
  createdAt: 1000 + (Number(i) || 0), updatedAt: 1000 + (Number(i) || 0), status: 'completed', notification: 'read', result: 'done', error: null, instructions: [], instructionRevision: 0,
  queue: [], task: `task ${i}`, title: `task ${i}`, backend: 'fake', revision: 1 });
const memoryStore = rows => {
  const map = new Map(rows.map(r => [r.taskId, JSON.stringify(r)]));
  return { map, loadRows: () => [...map], save: async list => { for (const [id, json] of list) map.set(id, json); } };
};

// kick が訪ねた行の数は、子の承認待ちを引く waiting が呼ばれた子の会話の数で数える（走っている行は 1 回の kick で 2 回呼ばれるので、呼んだ回数ではなく行で数える）
async function fixture({ done = 0, hot = [], auditEvery, resumeQueued = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-index-'));
  const store = memoryStore([...Array.from({ length: done }, (_, i) => doneRow(i)), ...hot]);
  const f = { dir, store, visited: new Set(), starts: 0, deliveries: [], executed: [], finishers: new Map(), logs: [], alive: new Set() };
  f.manager = await createAgentTasks({ dataDir: dir, taskStorage: store, log: line => f.logs.push(line), silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, resumeQueued,
    ...(auditEvery ? { indexAuditEvery: auditEvery } : {}),
    canStart: () => { f.starts++; return true; },   // kick が入口の判定（閉じている・保存の最中）を通ったときだけ呼ばれる
    waiting: sessionId => { f.visited.add(sessionId); return false; },
    prepare: async (_owner, _args, taskId) => ({ sessionId: `child-${taskId}`, backend: 'fake', mode: 'yolo', cwd: 'D:/work' }),
    execute: async (task, _prepared, signal) => new Promise(resolve => {
      f.executed.push(task.taskId); f.finishers.set(task.taskId, resolve);
      signal.addEventListener('abort', () => resolve({ outcome: 'aborted' }), { once: true });
    }),
    deliver: async rows => { f.deliveries.push(rows.map(r => r.taskId)); return 'ok'; },
    commandAlive: (_sessionId, command) => f.alive.has(command.nativeTaskId ?? command.toolCallId) });
  // kick を 1 回走らせて、訪ねた行の数を返す。保存の最中で kick が走らなかった（空振り）ときは、走るまで繰り返す
  f.kickVisits = async () => {
    for (let i = 0; i < 400; i++) {
      const before = f.starts; f.visited.clear(); f.manager.checkSilence();
      if (f.starts > before) return f.visited.size;
      await sleep(5);
    }
    throw new Error('kick が走らない');
  };
  // 条件が成り立つまで、kick を促しながら待つ
  f.pump = async (fn, label = 'timeout') => { for (let i = 0; i < 400; i++) { f.manager.checkSilence(); if (await fn()) return; await sleep(5); } throw new Error(label); };
  f.view = taskId => f.manager.get(taskId);
  f.close = async () => { await f.manager.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }); };
  f.holes = () => f.logs.filter(line => line.includes('attentionIndex'));
  return f;
}

// 元の実装（全件を記録に入った順になめる）の descendants。索引の版と同じ順で返るかを比べる基準
function referenceDescendants(rows, sessionIds) {
  const roots = new Set(sessionIds.filter(Boolean)), seen = new Set(), out = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const r of rows) {
      if (seen.has(r.taskId) || !roots.has(r.parentSessionId)) continue;
      seen.add(r.taskId); out.push(r.taskId); grew = true;
      if (r.sessionId) roots.add(r.sessionId);
    }
  }
  return out;
}

export default async function(t) {
  // ── 索引そのもの ──
  {
    const rows = new Map();
    const idx = createTaskIndex({ get: id => rows.get(id), isHot: r => r.hot });
    const put = (taskId, parentSessionId, hot = false) => { const r = { taskId, parentSessionId, hot }; rows.set(taskId, r); idx.add(r); return r; };
    const ids = list => list.map(r => r.taskId).join();
    const a = put('a', 'p', true), b = put('b', 'p'), c = put('c', 'q', true), d = put('d', null);
    t.ok('動きのある行だけを、記録に入った順で返す', ids(idx.rows()) === 'a,c' && idx.size === 2, ids(idx.rows()));
    b.hot = true; idx.track('b');
    t.ok('track で後から動きのある行になったものも、入った順に並ぶ（hot に入れた順ではない）', ids(idx.rows()) === 'a,b,c', ids(idx.rows()));
    a.hot = false; idx.track('a');
    t.ok('動きがなくなった行は外れる', ids(idx.rows()) === 'b,c' && idx.size === 2);
    t.ok('extraIds の行を足す（動きがなくても。無い id は飛ばす）', ids(idx.rows(['d', 'a', 'nothing'])) === 'a,b,c,d', ids(idx.rows(['d', 'a', 'nothing'])));
    t.ok('some は動きのある行だけを見る', idx.some(r => r.taskId === 'b') && !idx.some(r => r.taskId === 'a'));
    t.ok('親の会話で引く（動きの有無によらず、入った順）', ids(idx.childrenOf('p')) === 'a,b' && ids(idx.childrenOf('q')) === 'c' && ids(idx.childrenOf('none')) === '');
    t.ok('親の無い行は親の表に入らない', ![...'pq'].some(p => idx.childrenOf(p).includes(d)));
    idx.remove('b', 'p'); rows.delete('b');
    t.ok('remove で動きのある行からも親の表からも外れる', ids(idx.rows()) === 'c' && ids(idx.childrenOf('p')) === 'a');
    idx.remove('a', 'p'); rows.delete('a');
    t.ok('親の表が空になっても引ける', ids(idx.childrenOf('p')) === '');
    // 監査: 載せ漏れ（track し忘れ・add し忘れ）を見つけて直す
    const leak = rows.get('c'); leak.hot = false; idx.track('c');
    leak.hot = true;   // track しないまま動きのある行に戻った（載せ漏れ）
    t.ok('track し忘れた動きのある行は rows に出ない（監査が拾う前提）', ids(idx.rows()) === '');
    const missing = idx.audit([...rows.values()]);
    t.ok('監査は載せ漏れの動きのある行を足し、その id を返す', missing.join() === 'c' && ids(idx.rows()) === 'c', missing.join());
    leak.hot = false;
    t.ok('動きがなくなったのに載ったままの行は、監査が黙って外す（漏れではない）', idx.audit([...rows.values()]).length === 0 && ids(idx.rows()) === '');
    const stray = { taskId: 'z', parentSessionId: 'p', hot: true }; rows.set('z', stray);   // add していない行
    t.ok('add していない行は、監査が足して漏れとして返す（動きのある行にも親の表にも）', idx.audit([...rows.values()]).join() === 'z' && ids(idx.rows()) === 'z' && ids(idx.childrenOf('p')) === 'z');
    t.ok('正しい索引の監査は何も返さない', idx.audit([...rows.values()]).length === 0);
  }

  // ── kick が訪ねる行の数: 完了済みの数千件を見ない ──
  const hotRows = [
    { ...doneRow('pending'), notification: 'pending' },
    { ...doneRow('queued'), status: 'queued', notification: 'none', queue: ['do it'], revision: 0, result: '', createdAt: 5, updatedAt: 5 },
  ];
  const N = 2000;
  const big = await fixture({ done: N, hot: hotRows, resumeQueued: true });
  try {
    await big.pump(() => big.deliveries.length === 1 && big.executed.length === 1, '起動した行（通知待ち・待機）が処理されない');
    t.ok('完了通知がまだ届いていない行は、完了済みの数千件の中でも送られる', big.deliveries[0].join() === hotRows[0].taskId, JSON.stringify(big.deliveries));
    t.ok('待機の行は、完了済みの数千件の中でも走り出す', big.executed[0] === hotRows[1].taskId, JSON.stringify(big.executed));
    big.finishers.get(hotRows[1].taskId)({ outcome: 'ok', text: 'ok' });
    await big.pump(() => big.view(hotRows[1].taskId).notification === 'sent' && big.view(hotRows[0].taskId).notification === 'sent' && !big.manager.busy, '走った行の完了通知が届かない');
    const idle = await big.kickVisits();
    t.ok(`すべて落ち着いたら kick は完了済みの ${N + 2} 件を 1 件もなめない（訪ねた行 ${idle}）`, idle === 0, `visited ${idle}`);
    t.ok('落ち着いたあとの running() は空・busy は false（全件をなめた結果と同じ）', big.manager.running().length === 0 && big.manager.busy === false && big.manager.settling === false);

    // 完了済みの行を pleiad_task_send で起こす: 記録に入った順の途中の行でも走り出す
    const woken = `ply-task-done-${N / 2}`, owner = `parent-${(N / 2) % 20}`;
    big.executed.length = 0;
    await big.manager.call(owner, 'pleiad_task_send', { taskId: woken, message: 'もう一度' });
    await big.pump(() => big.executed.includes(woken), '起こした完了済みの行が走らない');
    t.ok('起こした行は busy・running() に現れる', big.manager.busy && big.manager.running().some(r => r.taskId === woken && r.status === 'running'));
    const running = await big.kickVisits();
    t.ok(`走っている間の kick は、その 1 行だけを訪ねる（訪ねた行 ${running}）`, running === 1, `visited ${running}`);
    big.finishers.get(woken)({ outcome: 'ok', text: 'もう一度終わった' });
    await big.pump(() => big.view(woken).notification === 'sent' && !big.manager.busy, '起こした行の完了が届かない');
    t.ok('起こした行の完了通知も送られ、落ち着けば元に戻る', big.deliveries.some(list => list.includes(woken)) && await big.kickVisits() === 0);

    // 新しい委譲: 数千件の記録の末尾に入っても走り、終われば通知されて落ち着く
    const created = await big.manager.call('parent-3', 'pleiad_delegate', { backend: 'fake', task: 'work', title: 'New' });
    await big.pump(() => big.executed.includes(created.taskId), '新しい委譲が走らない');
    t.ok('実行中の配信に子の承認モードが載る', big.manager.running().find(r => r.taskId === created.taskId)?.mode === 'yolo');
    t.ok('新しい委譲は running() に載り、親の会話で引ける', big.manager.running().some(r => r.taskId === created.taskId)
      && big.manager.list('parent-3').at(-1).taskId === created.taskId);
    big.finishers.get(created.taskId)({ outcome: 'ok', text: 'new' });
    await big.pump(() => big.view(created.taskId).notification === 'sent' && !big.manager.busy, '新しい委譲の通知が届かない');
    t.ok('新しい委譲が終われば、また完了済みの行は訪ねない', await big.kickVisits() === 0);
    t.ok('ここまでの操作で索引の載せ漏れが無い（監査が何も見つけない）', big.manager.checkIndex().length === 0 && big.holes().length === 0, big.holes().join('\n'));
  } finally { await big.close(); }

  // 止まった子に残った裏のコマンド: activeCommands のある行は、完了通知が済んでも片付くまで訪ねる
  {
    const f = await fixture({ done: 500 });
    try {
      const task = await f.manager.call('parent-1', 'pleiad_delegate', { backend: 'fake', task: 'work', title: 'Build' });
      const child = `child-${task.taskId}`;
      await f.pump(() => f.executed.includes(task.taskId));
      const sdk = message => normalizeSdkMessage(message).forEach(event => f.manager.observe(child, event));
      sdk({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'open', name: 'Bash', input: { command: 'agent-browser open https://example.com', run_in_background: true } }] } });
      sdk({ type: 'user', tool_use_result: { backgroundTaskId: 'native-open' }, message: { content: [{ type: 'tool_result', tool_use_id: 'open', content: 'launched' }] } });
      f.alive.add('native-open');
      f.finishers.get(task.taskId)({ outcome: 'ok', text: 'done' });
      await f.pump(() => f.view(task.taskId).notification === 'sent' && !f.manager.busy);
      const held = await f.kickVisits();
      t.ok(`裏のコマンドが残った行は、完了通知が済んでも訪ねる行に残る（訪ねた行 ${held}）`, f.view(task.taskId).activeCommands.length === 1 && held === 1, `visited ${held}`);
      f.alive.delete('native-open');
      await f.pump(() => f.view(task.taskId).activeCommands.length === 0, '裏のコマンドが片付かない');
      const after = await f.kickVisits();
      t.ok(`バックエンドが挙げなくなった裏のコマンドは片付き、行はもう訪ねない（訪ねた行 ${after}）`, after === 0, `visited ${after}`);
      t.ok('この流れでも載せ漏れが無い', f.manager.checkIndex().length === 0 && f.holes().length === 0, f.holes().join('\n'));
    } finally { await f.close(); }
  }

  // 子の会話のコマンドの観測だけで（保存なしに）行が動きのある側へ移る: 止まった行に裏のコマンドの合図が届く
  {
    const f = await fixture({ done: 50 });
    try {
      const row = 'child-done-7';
      t.ok('止まった行は訪ねる行ではない', await f.kickVisits() === 0);
      f.manager.observe(row, { type: 'tool.start', id: 'late', name: 'Bash', input: { command: 'npm test' } });
      t.ok('止まった行へ届いた観測は、状態が動いても索引の整合を壊さない', f.manager.checkIndex().length === 0, f.holes().join('\n'));
    } finally { await f.close(); }
  }

  // ── 全件をなめる版と同じ答え（順番も）──
  {
    const tree = [
      // 記録に入った順: Z（孫の孫）→ Y（孫）→ X（子）。親より先に入った行がある並び
      { ...doneRow('Z', 'S2'), sessionId: 'S3' }, { ...doneRow('Y', 'S1'), sessionId: 'S2' }, { ...doneRow('X', 'root'), sessionId: 'S1' },
      // 同じ回で下の階まで届く並び: A（子）→ B（孫）→ C（孫の孫）→ D（別の子の下）
      { ...doneRow('A', 'root2'), sessionId: 'T1' }, { ...doneRow('B', 'T1'), sessionId: 'T2' }, { ...doneRow('C', 'T2'), sessionId: 'T3' },
      { ...doneRow('D', 'other'), sessionId: 'U1' }, { ...doneRow('E', 'U1'), sessionId: 'U2' },
      { ...doneRow('F', 'root2'), sessionId: null }, { ...doneRow('G', 'T1'), sessionId: 'T4', status: 'running', notification: 'none' },
    ];
    const f = await fixture({ done: 300, hot: tree, resumeQueued: true });
    try {
      const full = f.manager.rowsWhere(() => true);   // 全件をなめる（索引を通らない）
      const idOf = r => r.taskId;
      for (const roots of [['root'], ['root2'], ['root', 'root2'], ['other'], ['S1'], ['nothing'], []]) {
        const expected = referenceDescendants(full, roots).join();
        const got = f.manager.descendants(roots).map(idOf).join();
        t.ok(`descendants(${JSON.stringify(roots)}) は全件をなめた順と同じ（${expected.split(',').length} 件）`, got === expected, `expected ${expected}\n     got ${got}`);
      }
      for (const owner of ['root', 'root2', 'parent-0', 'parent-19', 'S1', 'nobody']) {
        const expected = full.filter(r => r.parentSessionId === owner).map(idOf).join();
        t.ok(`list(${owner}) は全件をなめた順と同じ`, f.manager.list(owner).map(idOf).join() === expected, `expected ${expected}`);
      }
      t.ok('list() は owner が無ければ全件', f.manager.list().length === full.length && f.manager.list().map(idOf).join() === full.map(idOf).join());
      const wanted = full.filter(r => ['queued', 'running', 'cancelling', 'stopUnconfirmed'].includes(r.status) || ['none', 'pending', 'delivering'].includes(r.notification)).map(idOf).sort().join();
      t.ok('running() は終わっていない行と通知の届いていない行（全件から選んだものと同じ）', f.manager.running().map(idOf).sort().join() === wanted && wanted.length > 0, `expected ${wanted}`);
      t.ok('running() は記録に入った順', f.manager.running().map(idOf).join() === full.map(idOf).filter(id => wanted.split(',').includes(id)).join());
    } finally { await f.close(); }
  }

  // ── 乱数で作った木（記録に入った順が親子の順と逆・循環・自分が親・会話の無い行を含む）でも、全件をなめた順と同じ ──
  {
    let seed = 20261201;
    const rand = () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const pick = list => list[Math.floor(rand() * list.length)];
    let compared = 0, wrong = 0, firstWrong = '';
    for (let trial = 0; trial < 12; trial++) {
      const n = 30 + Math.floor(rand() * 60), rootNames = ['R0', 'R1', 'R2', 'R3'];
      const rows = Array.from({ length: n }, (_, i) => ({
        ...doneRow(`r${trial}-${i}`, rand() < 0.35 ? pick(rootNames) : `S${trial}-${Math.floor(rand() * n)}`),   // 親は根の会話か、ほかの行の会話（前にも後ろにも・自分でも）
        sessionId: rand() < 0.12 ? null : `S${trial}-${i}`,
      }));
      const f = await fixture({ hot: rows });
      try {
        const full = f.manager.rowsWhere(() => true);
        for (let q = 0; q < 25; q++) {
          const roots = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => rand() < 0.7 ? pick(rootNames) : `S${trial}-${Math.floor(rand() * n)}`);
          const expected = referenceDescendants(full, roots).join(), got = f.manager.descendants(roots).map(r => r.taskId).join();
          compared++;
          if (got !== expected) { wrong++; firstWrong ||= `roots ${JSON.stringify(roots)}\n     expected ${expected}\n     got      ${got}`; }
        }
        for (const owner of [...rootNames, `S${trial}-0`, `S${trial}-${n - 1}`]) {
          const expected = full.filter(r => r.parentSessionId === owner).map(r => r.taskId).join();
          compared++;
          if (f.manager.list(owner).map(r => r.taskId).join() !== expected) { wrong++; firstWrong ||= `list(${owner})`; }
        }
      } finally { await f.close(); }
    }
    t.ok(`乱数の木 12 本で descendants・list(owner) が全件をなめた順と同じ（${compared} 件を比べた）`, wrong === 0 && compared > 300, firstWrong);
  }

  // ── 起動の復元: 完了済みの数千件と、再起動で止まった行 ──
  {
    const f = await fixture({ done: 100, hot: [{ ...doneRow('running'), status: 'running', notification: 'none', result: '', queue: [] }] });
    try {
      await until(() => f.view('ply-task-done-running').status === 'interrupted', '再起動で止まった行が interrupted にならない');
      t.ok('再起動で止めた行は running() に載る（通知がまだ届いていない）', f.manager.running().some(r => r.taskId === 'ply-task-done-running' && r.status === 'interrupted'));
      t.ok('起動直後の索引は全件と合っている', f.manager.checkIndex().length === 0 && f.holes().length === 0, f.holes().join('\n'));
    } finally { await f.close(); }
  }
}
