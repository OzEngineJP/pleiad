import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { readSessions } from '../lib/data-store.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
export const name = 'server-agent-tasks';
export const title = 'Pleiad MCP 経由の委譲から結果通知・子会話・停止まで';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
export default async function(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-delegation-'));

  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake,antigravity',
    PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests/lib/fake-agy.mjs')}"` }, dataDir: scratch });
  // 親より強い子を委譲するときは、親の会話で1回だけ承認カードが出る（fake の auto は範囲を強制できないので、親が auto の委譲で出る。
  // agy も ACP の承認モードを持つので、agy の子では出ない）。それを数えたうえで許可する（止まったままだと委譲が始まらない）。
  // 承認の中継を測る節では答えを保留する（hold）。それ以外は今までどおり即許可する
  const escalations = [];
  const held = new Map();
  let hold = false;
  const c = await open({ port: server.port, token: server.token, onEvent: async (ev, api) => {
    if (ev.type !== 'permission') return;
    if (hold) { held.set(ev.id, ev); return; }
    escalations.push(ev);
    await api.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
  } });
  // 完了通知は、親の会話が受け取った時点で sent になる（通知で始まったターンの終わりは待たない）。続けて発言するときは、そのターンが終わるのを待つ
  const idle = async id => { for (let i = 0; i < 200; i++) { if (!(await c.cmd('running')).turns.some(r => r.sessionId === id)) return; await sleep(50); } };
  const awaitTasks = async fn => {
    // A cold Windows worker has a 30s startup budget; include that in the wait.
    const deadline = Date.now() + 60_000;
    let rows;
    while (Date.now() < deadline) { rows = await c.cmd('agentTasks'); if (fn(rows)) return rows; await sleep(50); }
    throw new Error('task timeout: ' + JSON.stringify(rows.map(({ backend, status, notification, error }) => ({ backend, status, notification, error }))));
  };
  // 承認の一覧が条件を満たすまで待つ。満たさないまま尽きたら false（t.ok が落とす）
  const awaitPerms = async fn => {
    for (let i = 0; i < 200; i++) { if (fn(c.waitingCards)) return true; await sleep(50); } return false;
  };
  const cardOf = sessionId => [...held.values()].find(ev => ev.sessionId === sessionId);
  // その会話から Pleiad の MCP ツールを1回呼び、戻りの JSON を読む
  const callTool = async (sessionId, name, args) => {
    const from = c.mark();
    await c.runTurn({ sessionId, prompt: prompt(name, args) });
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === sessionId, { from, ms: 60000 });
    return JSON.parse(ev.text);
  };
  try {
    const first = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:CHILD_RESULT', title: '  子の  短い\n名前  ' }) });
    const sid = first.sessionId;
    const reply = JSON.parse(c.events.find(e => e.type === 'tool.result' && e.sessionId === sid).text);
    t.ok('pleiad_delegate の返り値は taskId が先頭で、依頼文 task を返し直さない', Object.keys(reply)[0] === 'taskId' && /^pleiad-task-/.test(reply.taskId) && !('task' in reply) && reply.title === '子の 短い 名前', Object.keys(reply).join());
    let rows = await awaitTasks(rows => rows.length === 1 && rows[0].notification === 'sent');
    await c.waitFor(e => e.type === 'completionReady' && e.sessionId === sid, { ms: 10000 });
    t.ok('子の結果を受け取った依頼元の完了を一度だけ知らせる',
      c.events.filter(e => e.type === 'completionReady' && e.sessionId === sid).length === 1);
    const child = rows[0];
    t.ok('MCP 委譲で別の子会話を開始する', child.sessionId !== sid && child.parentSessionId === sid && child.result === 'CHILD_RESULT');
    const sessions = await c.cmd('listSessions');
    const delegation = readSessions(scratch)[child.sessionId]?.delegation;
    t.ok('子会話に管理元と親と委譲番号を保存する',
      delegation?.manager === 'pleiad' && delegation.parentSessionId === sid && delegation.taskId === reply.taskId);
    t.ok('一覧に親を返す', sessions.find(s => s.id === child.sessionId)?.delegation?.parentSessionId === sid);
    t.ok('タスクと子会話で整形したタイトルが一致する', child.title === '子の 短い 名前' && sessions.find(s => s.id === child.sessionId)?.title === child.title);
    const ends = c.events.filter(e => e.type === 'turnEnd');
    t.ok('子の会話の turnEnd には delegated が付き、親には付かない',
      ends.some(e => e.sessionId === child.sessionId && e.delegated === true) && ends.filter(e => e.sessionId === sid).every(e => !e.delegated));
    const parent = await c.cmd('loadSession', { sessionId: sid });
    const firstNotice = parent.messages.filter(m => m.internalTaskNotice)[0]?.text ?? '';
    t.ok('完了通知を人間の発言と区別する', parent.messages.filter(m => m.internalTaskNotice).length === 1);
    t.ok('完了通知の「依頼:」は件名だけ（依頼の全文を入れず、pleiad_task_status の案内を添える）',
      firstNotice.includes('依頼: 子の 短い 名前（全文は pleiad_task_status で読めます）') && !firstNotice.includes('echo:CHILD_RESULT'), firstNotice.slice(0, 400));
    const statusFull = await callTool(sid, 'pleiad_task_status', { taskId: child.taskId });
    t.ok('pleiad_task_status は依頼の全文と結果を返す（routing の細部は返さない）',
      statusFull.task === 'echo:CHILD_RESULT' && statusFull.result === 'CHILD_RESULT' && !('skipped' in (statusFull.routing ?? {})), JSON.stringify(statusFull).slice(0, 300));
    const waitedDone = await callTool(sid, 'pleiad_task_wait', { taskId: child.taskId });
    t.ok('pleiad_task_wait は結果を返すが依頼の全文は返さない',
      !('task' in waitedDone) && waitedDone.result === 'CHILD_RESULT' && !('skipped' in (waitedDone.routing ?? {})), JSON.stringify(waitedDone).slice(0, 300));
    const sendReply = await callTool(sid, 'pleiad_task_send', { taskId: child.taskId, message: 'echo:FOLLOW_UP' });
    t.ok('pleiad_task_send の戻りは受付と状態だけで、依頼の全文・前の結果・送った文・routing を返さない',
      sendReply.taskId === child.taskId && sendReply.title === '子の 短い 名前' && typeof sendReply.instruction?.id === 'string'
      && !('text' in sendReply.instruction) && !('task' in sendReply) && !('result' in sendReply) && !('routing' in sendReply), JSON.stringify(sendReply));
    rows = await awaitTasks(rows => rows[0].result === 'FOLLOW_UP' && rows[0].notification === 'sent');
    t.ok('追加指示が同じ子に届く', rows[0].sessionId === child.sessionId);
    await idle(sid);
    const listReply = await callTool(sid, 'pleiad_task_list', {});
    const listRow = listReply.tasks?.find(x => x.taskId === child.taskId);
    t.ok('pleiad_task_list は 1 子 1 件の短い形（本文・結果・routing なし）',
      listRow?.title === '子の 短い 名前' && listRow.backend === 'fake' && Number.isFinite(listRow.updatedAt)
      && !('task' in listRow) && !('result' in listRow) && !('routing' in listRow), JSON.stringify(listRow));
    const history = await c.cmd('loadSession', { sessionId: child.sessionId });
    t.ok('子会話に両方の依頼と結果が残る', history.messages.filter(m => m.role === 'user').length === 2);
    const delivered = await c.cmd('agentTaskInstructions', { taskId: child.taskId });
    t.ok('詳細取得は選んだタスクの指示と配送状態だけを返す', delivered.instructions.length === 1
      && delivered.instructions[0].text === 'echo:FOLLOW_UP' && delivered.instructions[0].state === 'delivered');
    const nestedPrompt = prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:DEEP_RESULT' });
    await idle(sid);
    await c.runTurn({ sessionId: sid, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: nestedPrompt }) });
    rows = await awaitTasks(rows => rows.some(r => r.task === nestedPrompt && r.notification === 'sent'));
    const nestedResult = rows.find(r => r.task === nestedPrompt).result;
    // 完了通知の文は会話の言語で変わる（tests/unit/i18n-agent.mjs）。ここでは言語に依らない孫の taskId で見分ける
    const grandchild = rows.find(r => r.depth === 2);
    t.ok('孫の結果を受け取った子の最終回答を親へ返す', Boolean(grandchild) && nestedResult.includes(grandchild.taskId) && nestedResult.includes('DEEP_RESULT') && grandchild.notification === 'sent', nestedResult.slice(0, 200));
    const other = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_task_status', { taskId: child.taskId }) });
    t.ok('別会話の taskId を MCP から操作できない', other.events.some(e => e.type === 'tool.result' && e.isError));
    await idle(sid);
    const slowMark = c.mark();
    await c.runTurn({ sessionId: sid, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'slow' }) });
    rows = await awaitTasks(rows => rows.some(r => r.task === 'slow' && r.status === 'running'));
    const slow = rows.find(r => r.task === 'slow');
    t.ok('子がまだ動いている間に依頼元の完了を通知しない',
      !c.since(slowMark).some(e => e.type === 'completionReady' && e.sessionId === sid));
    const stopMark = c.mark();
    await c.cmd('cancelAgentTask', { taskId: slow.taskId });
    await awaitTasks(rows => rows.find(r => r.taskId === slow.taskId)?.status === 'cancelled');
    await c.waitFor(e => e.type === 'completionReady' && e.sessionId === sid, { from: slowMark, ms: 10000 });
    t.ok('UI の停止コマンドが子の実行を止める', !(await c.cmd('running')).turns.some(r => r.sessionId === slow.sessionId));
    // 人が止めた子の回も終了通知を 1 つ作り、止められていない依頼元へすぐ届けて起こす
    await awaitTasks(rows => rows.find(r => r.taskId === slow.taskId)?.notification === 'sent');
    const woken = await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sid, { from: stopMark, ms: 20000 });
    // 起こされた依頼元のターンも、終わりを自分で 1 回知らせる。その知らせまで待ってから数える（待たないと、起こしたターンの終わりが
    // 数える時点に間に合うかどうかで結果が変わる）。数えるのは「1 つのターンの終わりを 2 回知らせない」こと。
    // 一覧に出るのは、止めた子を待っていたターンと起こされたターンの終わりだけで、先の知らせが後の知らせに畳まれることもある
    await c.waitFor(e => e.type === 'completionReady' && e.sessionId === sid && e.completedAt === woken.completedAt, { from: stopMark, ms: 20000 });
    const readies = c.since(slowMark).filter(e => e.type === 'completionReady' && e.sessionId === sid).map(e => e.completedAt);
    const endedAts = c.since(slowMark).filter(e => e.type === 'turnEnd' && e.sessionId === sid).map(e => e.completedAt);
    t.ok('子のキャンセルで結果が届かなくても依頼元に一度だけ知らせる',
      readies.length > 0 && new Set(readies).size === readies.length && readies.every(at => endedAts.includes(at)),
      `completionReady ${JSON.stringify(readies)} / turnEnd ${JSON.stringify(endedAts)}`);
    const stoppedNotice = (await c.cmd('loadSession', { sessionId: sid })).messages.filter(m => m.internalTaskNotice).at(-1)?.text ?? '';
    t.ok('画面で人が止めた子の終了通知で依頼元が起き、終わり方は「人が止めた」', stoppedNotice.includes(slow.taskId) && stoppedNotice.includes('子の回が終わりました：人が止めました'), stoppedNotice.slice(0, 300));
    for (let i = 0; i < 100; i++) { if (!(await c.cmd('running')).turns.some(t => t.sessionId === sid)) break; await sleep(50); }
    t.ok('親の強さに収まる委譲では聞かない', escalations.length === 0, `${escalations.length} 件聞かれた`);
    await idle(sid);
    await c.runTurn({ sessionId: sid, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'antigravity', task: 'agy-test-task' }) });
    rows = await awaitTasks(rows => rows.some(r => r.backend === 'antigravity' && r.notification === 'sent'));
    const agyChild = rows.find(r => r.backend === 'antigravity');
    t.ok('委譲先 antigravity で子会話を開始し結果を受け取る', agyChild.status === 'completed' && agyChild.result.includes('agy-test-task'));
    const allSessions = await c.cmd('listSessions');
    // agy も ACP の承認モードを持つので、親より強くはならない。子の承認モードは親の強さに収まり（親が default なら plan 等）、聞かれもしない
    const parentMode = allSessions.find(s => s.id === sid)?.mode;
    t.ok('antigravity の子は親より強くない承認モード（yolo ではない）で開始し、親の会話で聞かない',
      Boolean(parentMode) && ['default', 'plan'].includes(allSessions.find(s => s.id === agyChild.sessionId)?.mode) && escalations.length === 0,
      `${parentMode} / ${allSessions.find(s => s.id === agyChild.sessionId)?.mode} / 聞かれた ${escalations.length} 件`);
    // 親が auto（聞かずに進む）なら、子も既定の default ではなく auto で始まる。
    // fake の auto は範囲を強制できない（enforced: false）ので、確認なしを渡す委譲は親の会話で 1 回だけ聞く（core/modes.mjs の unenforced-never）
    await idle(sid);
    const askedBefore = escalations.length;
    await c.runTurn({ sessionId: sid, mode: 'auto', prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:INHERITED' }) });
    rows = await awaitTasks(rows => rows.some(r => r.task === 'echo:INHERITED' && r.notification === 'sent'));
    const inherited = rows.find(r => r.task === 'echo:INHERITED');
    t.ok('子は親の承認モードの強さを継ぐ', inherited.mode === 'auto',
      `${inherited.mode} / ${(await c.cmd('listSessions')).find(s => s.id === inherited.sessionId)?.mode}`);
    const asked = escalations.slice(askedBefore);
    t.ok('親より強い委譲は親の会話で1回だけ聞き、何をどの強さで動かすか見せる',
      asked.length === 1 && asked[0].toolName === 'pleiad_delegate' && /[（(]auto[）)]/.test(asked[0].title ?? ''), asked.map(e => `${e.toolName}: ${e.title}`).join(' / ') || '聞かれなかった');

    // ---- 使用枠（pleiad_usage）。読むだけのツールで、設定の画面（providerUsage）と同じキャッシュを通す
    const usageTurn = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_usage', {}) });
    const usageAll = JSON.parse(usageTurn.events.find(e => e.type === 'tool.result').text);
    t.ok('pleiad_usage は省略時に使用枠を持つバックエンドだけを返す', usageAll.backends.length === 1 && usageAll.backends[0].backend === 'antigravity'
      && usageAll.backends[0].windows.length === 3 && usageAll.backends[0].windows.every(w => Object.keys(w).sort().join() === 'label,resetsAt,usedPercent'), JSON.stringify(usageAll));
    const usageOne = await callTool(usageTurn.sessionId, 'pleiad_usage', { backend: 'antigravity' });
    const screen = await c.cmd('providerUsage', { backend: 'antigravity' });
    t.ok('pleiad_usage と providerUsage は同じキャッシュを共有する', usageOne.backends[0].checkedAt === usageAll.backends[0].checkedAt
      && new Date(screen.quota.checkedAt).toISOString() === usageAll.backends[0].checkedAt);
    const unknownUsage = await c.runTurn({ sessionId: usageTurn.sessionId, prompt: prompt('pleiad_usage', { backend: 'nope' }) });
    t.ok('pleiad_usage は不明なバックエンド名をエラーで返す', unknownUsage.events.some(e => e.type === 'tool.result' && e.isError && e.text.includes('nope')));

    // ---- 承認の中継と、依頼元への「承認待ち」の伝達
    hold = true;
    const top = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'ask-slow' }) })).sessionId;
    rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === top));
    const asker = rows.find(r => r.parentSessionId === top);
    const relayed = await awaitPerms(p => [top, asker.sessionId].every(id => p.some(x => x.sessionId === id)));
    t.ok('子の承認を依頼元の会話にも出す', relayed, [...held.values()].map(ev => ev.sessionId).join(' / '));
    const notice = await c.waitFor(e => e.type === 'permissionNotice' && e.id === cardOf(asker.sessionId)?.id);
    t.ok('子の返事待ちだけを初回通知し、中継カードは通知しない',
      notice.notifyReply === true && !c.events.some(e => e.type === 'permissionNotice' && e.id === cardOf(top)?.id));
    t.ok('中継したカードには「常に許可」を出さない', cardOf(top)?.canAlways === false && cardOf(asker.sessionId)?.canAlways === true);
    t.ok('中継したカードにどの会話の承認かを出す', String(cardOf(top)?.title ?? '').includes('ask-slow'), cardOf(top)?.title ?? '');
    t.ok('承認待ちの子は依頼元に waiting として見える', (await callTool(top, 'pleiad_task_status', { taskId: asker.taskId })).status === 'waiting'
      && (await callTool(top, 'pleiad_task_list', {})).tasks?.find(x => x.taskId === asker.taskId)?.status === 'waiting');
    const waitedAt = Date.now();
    const waited = await callTool(top, 'pleiad_task_wait', { taskId: asker.taskId });
    t.ok('pleiad_task_wait は承認待ちならすぐ戻る', waited.status === 'waiting' && Date.now() - waitedAt < 15000, `${Date.now() - waitedAt}ms`);
    t.ok('依頼元のターンが終わっても中継した承認は取り下げない', c.waitingCards.some(x => x.sessionId === top));
    await c.cmd('resolvePermission', { id: cardOf(top).id, allow: true });
    t.ok('依頼元で答えると子の承認も決着し、複製が消える',
      await awaitPerms(p => ![top, asker.sessionId].some(id => p.some(x => x.sessionId === id))));
    t.ok('承認が済めば running に戻る', (await callTool(top, 'pleiad_task_status', { taskId: asker.taskId })).status === 'running');
    await c.cmd('cancelAgentTask', { taskId: asker.taskId });
    await awaitTasks(rows => rows.find(r => r.taskId === asker.taskId)?.status === 'cancelled');

    // 孫の承認は、子と依頼元の両方まで届く。答えるのはどの会話でもよい
    held.clear();
    const deepTop = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'ask' }) }) })).sessionId;
    rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === deepTop));
    const mid = rows.find(r => r.parentSessionId === deepTop);
    rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === mid.sessionId));
    const deep = rows.find(r => r.parentSessionId === mid.sessionId);
    const family = [deepTop, mid.sessionId, deep.sessionId];
    t.ok('孫の承認は祖先すべてに中継する', await awaitPerms(p => family.every(id => p.some(x => x.sessionId === id))),
      [...held.values()].map(ev => ev.sessionId).join(' / '));
    await c.cmd('resolvePermission', { id: cardOf(deep.sessionId).id, allow: true });
    t.ok('子の会話で答えても祖先の複製が消える', await awaitPerms(p => !family.some(id => p.some(x => x.sessionId === id))));
    await awaitTasks(rows => rows.find(r => r.taskId === deep.taskId)?.result === '許可された');

    // 中断の後片付けで、祖先側の複製が取り残されない
    held.clear();
    const cancelTop = (await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'ask' }) })).sessionId;
    rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === cancelTop));
    const doomed = rows.find(r => r.parentSessionId === cancelTop);
    await awaitPerms(p => [cancelTop, doomed.sessionId].every(id => p.some(x => x.sessionId === id)));
    await c.cmd('cancelAgentTask', { taskId: doomed.taskId });
    t.ok('子のターンを中断すると祖先側の複製も残らない',
      await awaitPerms(p => ![cancelTop, doomed.sessionId].some(id => p.some(x => x.sessionId === id))));
  } finally { c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true }); }
}
