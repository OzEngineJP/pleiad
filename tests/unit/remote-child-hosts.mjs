// 会話ごとの「子にも許可」のホスト（childHosts）を、ホストへ任せる道（端末の依頼元の側）で守る確かめ。
//   - 名指しのホストが一覧に無ければ、つながりの状態を見る前に HOST_NOT_ALLOWED で断る（依頼は一度も送られない）
//   - 孫の委譲（子の会話からの委譲）は、根の会話の一覧の内に収まる（子の一覧は広げられない）
//   - 走り出した子は、一覧から外れても status・wait・cancel・走っている間の send が通る。終わった子を起こし直す send だけ断る
//   - 一覧の制限がある依頼は、一覧を読める新しいホストにだけ送る（古いホストは HOST_UPDATE_REQUIRED）。一覧の無い依頼は従来どおり
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';
import { agentT } from '../../core/i18n.mjs';
import { widensChildHosts, sessionOps } from '../../core/ops/sessions.mjs';
import { AGENT_FEATURES, REMOTE_TASK_FIELDS, CHILD_HOSTS_MAX, effectiveChildHosts, normalizeChildHosts, normalizeRequester } from '../../core/remote/agent-protocol.mjs';

export const name = 'remote-child-hosts';
export const title = '子にも許可のホスト: 名指しの断り・孫の委譲の検証・走り出した子は続く・古いホストとの互換';

const id = n => `ply-task-${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;

export default async function (t) {
  // ---- 純粋な部分
  t.ok('ホストの機能の印に childHosts がある（古いホストには無い = 一覧を読めない）', AGENT_FEATURES.childHosts === true);
  t.ok('タスクの便りの項目に childHosts がある', REMOTE_TASK_FIELDS.some(f => f.wire === 'childHosts'));
  t.ok('一覧の正規化: 配列でなければ null（制限なし）', normalizeChildHosts(undefined) === null && normalizeChildHosts('h1') === null && normalizeChildHosts({}) === null);
  t.ok('一覧の正規化: 空の配列は空のまま（どのホストにも任せない）', JSON.stringify(normalizeChildHosts([])) === '[]');
  t.ok('一覧の正規化: 文字列だけを重複なし・空白を除いて残す', JSON.stringify(normalizeChildHosts([' h1 ', 'h1', 3, null, '', 'h2'])) === JSON.stringify(['h1', 'h2']));
  t.ok('一覧の正規化: 上限を超えた分は捨てる', normalizeChildHosts(Array.from({ length: CHILD_HOSTS_MAX + 10 }, (_, i) => `h${i}`)).length === CHILD_HOSTS_MAX);
  const base = { sessionId: 's', mode: { scope: 'workspace', autonomy: 'ask', enforced: false } };
  t.ok('依頼元の正規化: 一覧があれば載せ、無ければ載せない（古い端末と同じ形）',
    JSON.stringify(normalizeRequester({ ...base, childHosts: ['h1'] }).childHosts) === '["h1"]' && !('childHosts' in normalizeRequester(base)));
  t.ok('依頼元の正規化: 項目があるのに配列でない（壊れた）一覧は、制限なしではなく空の一覧（どこへも任せない）',
    [null, 'h1', {}, 3, true].every(v => JSON.stringify(normalizeRequester({ ...base, childHosts: v }).childHosts) === '[]'));

  // ---- 一覧を変える操作: AI が承認なしで通れるのは狭める向きだけ
  t.ok('一覧を広げる判定: 制限なし→一覧は狭める・一覧→制限なしは広げる', widensChildHosts(null, ['h1']) === false && widensChildHosts(['h1'], null) === true);
  t.ok('一覧を広げる判定: ホストが増えれば広げる・減る/同じなら広げない', widensChildHosts(['h1'], ['h1', 'h2']) === true && widensChildHosts(['h1', 'h2'], ['h1']) === false && widensChildHosts(['h1'], ['h1']) === false && widensChildHosts(['h1'], []) === false && widensChildHosts([], ['h1']) === true);
  t.ok('一覧を広げる判定: 保存される形（空白を除く・重複なし）に直してから比べる', widensChildHosts(['h1'], [' h1 ']) === false && widensChildHosts(['h1'], ['h1', 'h1', ' h1']) === false && widensChildHosts(['h1', 'h2'], ['h2', ' h2 ', 'h1']) === false && widensChildHosts(['h1'], ['h1', ' h2 ']) === true);
  t.ok('一覧を広げる判定: 大文字小文字は別の ID（増えたと見なして確かめる側に倒す）・空の文字列は数えない', widensChildHosts(['h1'], ['H1']) === true && widensChildHosts(['h1'], ['', '  ', 'h1']) === false);

  // AI が呼ぶときの危険度（riskOf）: 狭める向きは承認なし（write）、広げる向きだけ承認カード（guarded）。人はどちらも write
  const setOp = sessionOps.find(o => o.id === 'sessions.setChildHosts');
  const riskFor = async (by, before, after) => setOp.riskOf({ principal: { by }, actor: { sessionId: 'S' }, sessions: { childHosts: async () => (before === null ? null : { hosts: before }) } }, { hosts: after });
  t.ok('危険度（AI）: 制限なし→一覧は狭める向きなので write', await riskFor('agent', null, ['h1']) === 'write');
  t.ok('危険度（AI）: 一覧を減らす・空にするのは write', await riskFor('agent', ['h1', 'h2'], ['h1']) === 'write' && await riskFor('agent', ['h1'], []) === 'write');
  t.ok('危険度（AI）: ホストを足す・一覧を外して制限なしに戻すのは guarded', await riskFor('agent', ['h1'], ['h1', 'h2']) === 'guarded' && await riskFor('agent', ['h1'], null) === 'guarded');
  t.ok('危険度（AI）: 空白・重複だけの違いは広げたことにしない', await riskFor('agent', ['h1'], [' h1 ', 'h1']) === 'write');
  t.ok('危険度（人）: 広げる向きでも write（承認カードなし）', await riskFor('human', ['h1'], ['h1', 'h2']) === 'write' && await riskFor('human', ['h1'], null) === 'write');

  // ---- 孫の委譲: 会話の記録をたどった実効の一覧
  const sessions = new Map([
    ['R', { childHosts: { hosts: ['h1', 'h2'], by: 'human' } }],
    ['C', { delegation: { parentSessionId: 'R' } }],
    ['CC', { delegation: { parentSessionId: 'C' }, childHosts: { hosts: ['h2', 'h3'] } }],
    ['B', { delegation: { parentSessionId: 'remote:dev:conv', remote: { childHosts: ['h1', 'h2'] } } }],
    ['G', { delegation: { parentSessionId: 'B' } }],
    ['free', {}],
  ]);
  const getSession = async sid => sessions.get(sid) ?? {};
  const eff = sid => effectiveChildHosts(sid, getSession);
  t.ok('一覧の無い会話は制限なし（null）', await eff('free') === null);
  t.ok('根の会話の一覧がそのまま実効の一覧', JSON.stringify(await eff('R')) === '["h1","h2"]');
  t.ok('子の会話は根の一覧を引き継ぐ', JSON.stringify(await eff('C')) === '["h1","h2"]');
  t.ok('孫が自分の一覧を持っても、根の一覧の外へは広げられない（共通部分）', JSON.stringify(await eff('CC')) === '["h2"]');
  t.ok('別のホストから任された子は、依頼元の一覧（delegation.remote.childHosts）が実効の一覧', JSON.stringify(await eff('B')) === '["h1","h2"]');
  t.ok('その子の孫の委譲も、根の一覧の内に収まる（端末の会話の親はたどらない）', JSON.stringify(await eff('G')) === '["h1","h2"]');
  // 16 段でたどり切れない連なりは、途中で打ち切って「制限なし」や広い一覧に見せず、読めないものとして投げる（呼ぶ側は断る）
  for (let i = 0; i < 20; i++) sessions.set(`deep${i}`, { delegation: { parentSessionId: `deep${i + 1}` } });
  sessions.set('deep20', { childHosts: { hosts: ['h1'] } });
  t.ok('実効の一覧: 16 段より深い連なりは、一覧を読み切れないので投げる', await eff('deep0').then(() => 'no error', e => e instanceof Error));
  t.ok('実効の一覧: 16 段に収まる連なりは読める', JSON.stringify(await eff('deep10')) === '["h1"]');

  // ---- 委譲の道（橋は偽物。送った依頼を記録する）
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-child-hosts-'));
  const manager = await createAgentTasks({ dataDir: dir, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, log: () => {},
    prepare: async () => ({ sessionId: 'local', backend: 'fake' }), execute: async () => ({ outcome: 'ok' }),
    ready: async () => true, deliver: async () => 'ok' });
  const sent = [];
  let seq = 100;
  const bridge = {
    hosts: [
      { hostId: 'h1', name: 'MSI', state: 'ready', allowed: true, features: { childHosts: true } },
      { hostId: 'h2', name: 'desk', state: 'ready', allowed: true, features: AGENT_FEATURES },
      { hostId: 'h3', name: 'lab', state: 'ready', allowed: true, features: { childHosts: true } },
      { hostId: 'hOld', name: 'old', state: 'ready', allowed: true, features: {} },
      { hostId: 'hOff', name: 'off', state: 'offline', allowed: true, features: { childHosts: true } },
    ],
    connected: true,
    onEvent: () => () => {}, onState: () => () => {}, onReady: () => () => {}, onHosts: () => () => {},
    refresh: async () => {}, sync: async () => true,
    request: async (hostId, op, args, requester) => {
      sent.push({ hostId, op, args, requester });
      if (op === 'delegate') return { task: { taskId: id(++seq), status: 'running', title: 'child', updatedAt: 1 } };
      return { taskId: args.taskId, task: { taskId: args.taskId, status: 'running', updatedAt: 2 } };
    },
  };
  // 依頼元の会話ごとの一覧（実サーバーと同じ実効の一覧）
  const remote = createRemoteDelegation({ bridge, tasks: () => manager, agentT, locale: () => 'ja', log: () => {}, childHostsOf: owner => eff(owner) });
  const delegate = (owner, host) => remote.delegate({ owner, args: { host, task: 'x', kind: 'mechanical' }, lng: 'ja' });
  const call = (owner, name, args) => remote.taskCall({ owner, name, args, lng: 'ja' });
  const code = p => p.then(() => null, e => e.code ?? e.message);
  try {
    // 名指しの断り
    sent.length = 0;
    t.ok('一覧に無いホストを名指しすると HOST_NOT_ALLOWED で断り、依頼は送られない', await code(delegate('R', 'lab')) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    t.ok('hostId での名指しも同じ', await code(delegate('R', 'h3')) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    t.ok('一覧に無いホストは、オフラインでも「許可の外」と返す（つながりの状態より先に確かめる）', await code(delegate('R', 'off')) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    const ok = await delegate('R', 'MSI');
    t.ok('一覧の内のホストへは任せられ、依頼元に一覧が載って送られる',
      /^ply-task-/.test(ok.taskId) && sent.length === 1 && sent[0].hostId === 'h1' && JSON.stringify(sent[0].requester.childHosts) === '["h1","h2"]', JSON.stringify(sent[0]?.requester));
    t.ok('知らないホストの名前は従来どおり HOST_UNKNOWN', await code(delegate('R', 'nowhere')) === 'HOST_UNKNOWN');
    const unknownMsg = await delegate('R', 'nowhere').then(() => '', e => e.message);
    t.ok('HOST_UNKNOWN の「使えるホスト」は、その会話の一覧の内のホストだけ（一覧の外のホスト名を見せない）', unknownMsg.includes('MSI') && unknownMsg.includes('desk') && !unknownMsg.includes('lab') && !unknownMsg.includes('old'), unknownMsg);
    t.ok('describe に一覧を渡すと、一覧の内のホストだけを返す（渡さなければ全部）', remote.describe(['h1']).map(h => h.name).join() === 'MSI' && remote.describe().length === 5, JSON.stringify(remote.describe()));
    sessions.set('R', { childHosts: { hosts: [] } });
    sent.length = 0;
    t.ok('空の一覧は、どのホストにも任せない', await code(delegate('R', 'MSI')) === 'HOST_NOT_ALLOWED' && sent.length === 0);

    // 孫の委譲
    sessions.set('R', { childHosts: { hosts: ['h1', 'h2'] } });
    sent.length = 0;
    t.ok('孫の委譲: 根の一覧に無いホストは断る（子の会話に一覧が無くても）', await code(delegate('C', 'lab')) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    t.ok('孫の委譲: 別のホストから任された子の孫も、依頼元の一覧の外は断る', await code(delegate('G', 'lab')) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    const grand = await delegate('G', 'desk');
    t.ok('孫の委譲: 一覧の内のホストへは任せられ、根の一覧がそのまま次のホストへ送られる',
      Boolean(grand.taskId) && sent.length === 1 && sent[0].hostId === 'h2' && JSON.stringify(sent[0].requester.childHosts) === '["h1","h2"]', JSON.stringify(sent[0]?.requester));
    t.ok('孫の委譲: 孫が自分の一覧を持っても広げられない', await code(delegate('CC', 'lab')) === 'HOST_NOT_ALLOWED' && await code(delegate('CC', 'MSI')) === 'HOST_NOT_ALLOWED');

    // 走り出した子は続く
    const running = await delegate('R', 'MSI');
    const doneRow = await manager.adopt({ taskId: id(7), parentSessionId: 'R', host: { hostId: 'h1', name: 'MSI' }, status: 'completed', result: 'done', title: 'done child' }, 'ja');
    sessions.set('R', { childHosts: { hosts: ['h2'] } });
    sent.length = 0;
    const st = await call('R', 'pleiad_task_status', { taskId: running.taskId });
    t.ok('一覧から外れても、走り出した子の status は通る', st.taskId === running.taskId && sent.at(-1)?.op === 'status');
    const wt = await call('R', 'pleiad_task_wait', { taskId: running.taskId, seconds: 1 });
    t.ok('一覧から外れても、走り出した子の wait は通る', wt.taskId === running.taskId && sent.at(-1)?.op === 'wait');
    const sd = await call('R', 'pleiad_task_send', { taskId: running.taskId, message: 'もう一つ' });
    t.ok('一覧から外れても、走っている子への send は通る', sd.taskId === running.taskId && sent.at(-1)?.op === 'send');
    const cc = await call('R', 'pleiad_task_cancel', { taskId: running.taskId });
    t.ok('一覧から外れても、走り出した子の cancel は通る', cc.taskId === running.taskId && sent.at(-1)?.op === 'cancel');
    sent.length = 0;
    t.ok('終わった子を起こし直す send は、一覧から外れたホストなら HOST_NOT_ALLOWED', await code(call('R', 'pleiad_task_send', { taskId: doneRow.taskId, message: 'again' })) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    t.ok('終わった子への status（結果の読み出し）は通る', (await call('R', 'pleiad_task_status', { taskId: doneRow.taskId })).taskId === doneRow.taskId);
    sessions.set('R', { childHosts: { hosts: ['h1'] } });
    sent.length = 0;
    await call('R', 'pleiad_task_send', { taskId: doneRow.taskId, message: 'again' });
    t.ok('一覧の内のホストなら、終わった子も起こし直せる', sent.at(-1)?.op === 'send' && sent.at(-1).hostId === 'h1');

    // 古いホストとの互換
    sessions.set('R', { childHosts: { hosts: ['hOld', 'h1'] } });
    sent.length = 0;
    t.ok('一覧の制限がある依頼は、一覧を読めない古いホストへ送らない（HOST_UPDATE_REQUIRED）', await code(delegate('R', 'old')) === 'HOST_UPDATE_REQUIRED' && sent.length === 0);
    sessions.set('R', {});
    const ranked = host => remote.delegate({ owner: 'R', args: { host, task: 'x', kind: 'mechanical', difficulty: 'low' }, lng: 'ja' });
    t.ok('難しさの指定を無視するホストに依頼文を送らない', await code(ranked('old')) === 'HOST_UPDATE_REQUIRED' && sent.length === 0);
    await ranked('desk');
    t.ok('難しさに対応したホストには指定を渡す', sent.at(-1)?.args.difficulty === 'low');
    sent.length = 0;
    const legacy = await delegate('R', 'old');
    t.ok('一覧の無い会話は従来どおり古いホストへも任せられ、依頼元に childHosts を載せない',
      Boolean(legacy.taskId) && sent.length === 1 && sent[0].hostId === 'hOld' && !('childHosts' in sent[0].requester), JSON.stringify(sent[0]?.requester));
    // 線が張り直しの最中（pending）で機能の印を読めていない（features: null）ホストは、古いホストと見なさず、つながり直すのを待つ側の断り（オフライン）にする
    sessions.set('R', { childHosts: { hosts: ['hNew', 'h1'] } });
    bridge.hosts.push({ hostId: 'hNew', name: 'reconnecting', state: 'connecting', allowed: false, pending: true, features: null });
    sent.length = 0;
    t.ok('機能の印をまだ読めない接続中のホストは、HOST_UPDATE_REQUIRED（古いホスト）ではなく HOST_OFFLINE で断る', await code(delegate('R', 'reconnecting')) === 'HOST_OFFLINE' && sent.length === 0);
    bridge.hosts.pop();
    // 一覧を読めないときは制限なしと見なさず断る
    const broken = createRemoteDelegation({ bridge, tasks: () => manager, agentT, locale: () => 'ja', log: () => {}, childHostsOf: async () => { throw new Error('read failed'); } });
    sent.length = 0;
    t.ok('一覧を読めなければ、制限なしと見なさず断る', await code(broken.delegate({ owner: 'R', args: { host: 'MSI', task: 'x', kind: 'mechanical' }, lng: 'ja' })) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    // 走り出した子への status・wait・send も、一覧を読めなければ一覧を載せずに送らず断る（受ける側は一覧の無い依頼を制限なしと扱う）。止めるだけは、止める道を残すため通す
    const brokenRow = await manager.adopt({ taskId: id(8), parentSessionId: 'R', host: { hostId: 'h1', name: 'MSI' }, status: 'running', title: 'running child' }, 'ja');
    const brokenCall = (name, args) => broken.taskCall({ owner: 'R', name, args, lng: 'ja' });
    sent.length = 0;
    t.ok('一覧を読めなければ、走り出した子への status・wait・send は断り、依頼は送られない',
      await code(brokenCall('pleiad_task_status', { taskId: brokenRow.taskId })) === 'HOST_NOT_ALLOWED'
        && await code(brokenCall('pleiad_task_wait', { taskId: brokenRow.taskId, seconds: 1 })) === 'HOST_NOT_ALLOWED'
        && await code(brokenCall('pleiad_task_send', { taskId: brokenRow.taskId, message: 'x' })) === 'HOST_NOT_ALLOWED' && sent.length === 0);
    const brokenCancel = await brokenCall('pleiad_task_cancel', { taskId: brokenRow.taskId });
    t.ok('一覧を読めなくても cancel は通り、一覧を載せずに送る（止める道を残す）', brokenCancel.taskId === brokenRow.taskId && sent.at(-1)?.op === 'cancel' && !('childHosts' in sent.at(-1).requester), JSON.stringify(sent.at(-1)));
  } finally { await manager.close(); await fs.rm(dir, { recursive: true, force: true }); }
}
