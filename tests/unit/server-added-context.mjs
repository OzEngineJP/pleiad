// Pleiad の指示（core/pleiad-instructions.mjs、docs/specs/host.md「Pleiad の指示」）をサーバー全体で確かめる。
// fake の台本「instructions」は実際に渡った pleiad_agents の instructions をそのまま返すので、依頼元と子で中身が違うことを
// 渡った文面で見る。Codex は身代わり（tests/lib/fake-codex.mjs）の記録で developerInstructions を見る。LLM は呼ばない
//   - 既定は todos だけ。前の版の既定（child・codexPolicy・ask）は読まない
//   - 自分で足した指示・入れる会話・エージェント・並べ替え・既定の編集と「既定に戻す」・連動の項目
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { agentT } from '../../core/i18n.mjs';
import { AGENTS, changePlyInstructions, normalizePlyInstructions, resolvePlyInstructions, itemText, turnInstructions, widenLegacyAgents } from '../../core/pleiad-instructions.mjs';

export const name = 'server-added-context';
export const title = 'Pleiad の指示: 担当によらず届く・依頼元と子で違う・足した指示・既定の編集・廃止した既定は読まない・記録';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });

export default async function (t) {
  // ---- 保存の形（純粋な計算）
  t.ok('既定は todos だけ。前の版の addedContext は既定の組を変えない', normalizePlyInstructions(undefined, { delegation: false }).map(i => `${i.id}:${i.on}`).join() === 'todos:true'
    && normalizePlyInstructions(undefined, null).map(i => i.id).join() === 'todos');
  t.ok('壊れた項目と廃止した既定（child・codexPolicy・ask）は落とし、todos が欠けていれば足す',
    normalizePlyInstructions({ items: [{ id: 'u-abcd12', name: 'x' }, { id: 'child', on: false }, { id: 'codexPolicy', on: true }, { id: 'ask', on: false }, { id: '../x' }] }).map(i => `${i.id}:${i.on}`).join() === 'todos:true');
  // 前の版の既定の項目 delegate（委譲の進め方）
  t.ok('前の版の delegate は、本文を編集していなければ捨てる', normalizePlyInstructions({ items: [{ id: 'delegate', on: true }, { id: 'child', on: true }, { id: 'codexPolicy', on: true }] }).map(i => i.id).join() === 'todos'
    && normalizePlyInstructions({ items: [{ id: 'delegate', on: false, name: '任せ方' }] }).map(i => i.id).join() === 'todos');
  const former = normalizePlyInstructions({ items: [{ id: 'delegate', on: false, body: '- 3 ファイルまでは自分でやる。' }, { id: 'child', on: true }, { id: 'codexPolicy', on: true }] }, null, 'en');
  t.ok('前の版の delegate の本文を編集していたら、自分で足した指示としてスイッチのまま残す（名前は前の版の名前）', former.map(i => i.id).join() === 'todos,u-delegate'
    && former[1].on === false && former[1].body === '- 3 ファイルまでは自分でやる。' && former[1].name === agentT('en', 'guide.formerDelegateName')
    && former[1].target === 'parent' && former[1].agents.join() === 'claude,codex' && resolvePlyInstructions(former, 'ja')[1].tag === 'custom');
  const formerSaved = normalizePlyInstructions({ items: former });
  t.ok('変えた後に保存した値を読んでも同じ', JSON.stringify(formerSaved) === JSON.stringify(former));
  const base = normalizePlyInstructions(undefined);
  const baseResolved = resolvePlyInstructions(base, 'ja');
  const same = changePlyInstructions(base, { action: 'save', id: 'todos', name: agentT('ja', 'guide.names.todos'), body: baseResolved[0].body, target: 'all', agents: baseResolved[0].agents }, 'ja');
  t.ok('既定と同じ内容で保存しても「既定から変更」にしない', !resolvePlyInstructions(same, 'ja')[0].modified);
  t.ok('連動の項目はいつも最後で、編集・並べ替えの対象にしない', baseResolved.at(-1).id === 'route'
    && (() => { try { changePlyInstructions(base, { action: 'toggle', id: 'route', on: false }, 'ja'); return false; } catch { return true; } })());
  t.ok('既定の項目は削除できない', (() => { try { changePlyInstructions(base, { action: 'delete', id: 'todos' }, 'ja'); return false; } catch { return true; } })());

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-added-context-'));
  const log = path.join(scratch, 'fake-codex.log');
  await fs.writeFile(path.join(scratch, 'prefs.json'), JSON.stringify({ addedContext: { delegation: false } }));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake,codex',
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, FAKE_CODEX_LOG: log } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const bridge = agentT('ja', 'bridge.instructions', { backends: 'fake, codex' });
  const bridgeOff = agentT('ja', 'bridge.routingOff.instructions', { backends: 'fake, codex' });
  const listJa = () => resolvePlyInstructions(normalizePlyInstructions(undefined), 'ja');
  const text = id => itemText('ja', listJa().find(i => i.id === id));
  const todosText = text('todos'), routeText = text('route');
  const lastAnswer = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.findLast(m => m.role === 'assistant')?.text ?? '';
  // 子の完了通知が依頼元の会話で走っている間は次のターンを始められない。空くまで待って頼み直す
  const turnOn = async (sessionId, text) => {
    for (let i = 0; ; i++) {
      try { return await c.runTurn({ sessionId, prompt: text }); }
      catch (e) { if (i > 200 || !/切り替え中|実行中|running/.test(e.message)) throw e; await sleep(50); }
    }
  };
  const ask = async sessionId => { await turnOn(sessionId, 'instructions'); return lastAnswer(sessionId); };
  const added = async sessionId => (await c.cmd('sessionContext', { sessionId }))?.added ?? null;
  const entries = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const prefs = async () => JSON.parse(await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8'));
  try {
    // ---- 既定は todos だけ。どのエージェントにも届く
    for (const locale of ['ja', 'en']) {
      const list = normalizePlyInstructions({ items: [{ id: 'child', on: false }, { id: 'codexPolicy', on: true }, { id: 'ask', on: true }] });
      const todo = resolvePlyInstructions(list, locale).find(i => i.id === 'todos');
      t.ok(locale + ': 廃止した既定だけの旧設定にも ToDo の既定を有効で補う', todo.on && todo.tag === 'default' && todo.target === 'all' && todo.agents.length === AGENTS.length && todo.body.includes('todos.list'));
      for (const agent of AGENTS) for (const child of [false, true]) {
        const records = turnInstructions({ list, locale, agent, child, supported: true, routing: false, bridge: true, canDelegate: true });
        t.ok(locale + ':' + agent + ':' + child + ': ToDo 本文を渡す', records.find(i => i.id === 'todos')?.text?.includes('todos.update'));
      }
    }
    const todoFirst = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'instructions' });
    t.ok('実際の会話にも ToDo 本文が届く', (await lastAnswer(todoFirst.sessionId)).includes(agentT('ja', 'guide.todos')));
    let state = await c.cmd('plyInstructions');
    t.ok('画面の項目は todos（既定）と route（連動）だけ', state.items.map(i => `${i.id}:${i.tag}:${i.on}`).join() === 'todos:default:true,route:linked:true', JSON.stringify(state.items.map(i => [i.id, i.tag, i.on])));
    t.ok('合計のトークン数は入る項目だけ', state.total === state.items.find(i => i.id === 'route').tokens + state.items.find(i => i.id === 'todos').tokens && state.items.every(i => i.tokens > 0));
    const sid = todoFirst.sessionId;
    let answer = await lastAnswer(sid);
    t.ok('依頼元には ToDo と振り分けの使い方が入る', answer === `${bridge}\n\n${todosText}\n\n${routeText}`, answer.slice(-240));
    let rec = await added(sid);
    t.ok('項目ごとに入れたか・入れなかった理由を記録する', rec?.map(r => `${r.id}:${r.inserted}:${r.reason ?? ''}`).join() === 'todos:true:,route:true:', JSON.stringify(rec));

    // ---- スイッチを切る（始まっている会話にも次のターンから）。保存すると前の版の値は消える
    state = await c.cmd('setPlyInstructions', { action: 'toggle', id: 'todos', on: false });
    t.ok('スイッチを保存し、前の版の addedContext は消す', !state.items.find(i => i.id === 'todos').on && !Object.hasOwn(await prefs(), 'addedContext') && (await prefs()).plyInstructions.items.length === 1);
    answer = await ask(sid);
    t.ok('切った既定は入らず、連動の項目だけが入る', answer === `${bridge}\n\n${routeText}`, answer.slice(-200));
    rec = await added(sid);
    t.ok('切った項目の理由は off', rec?.find(r => r.id === 'todos')?.reason === 'off');
    state = await c.cmd('setPlyInstructions', { action: 'toggle', id: 'todos', on: true });
    t.ok('入れ直せる', state.items.find(i => i.id === 'todos').on === true);
    t.ok('入れた文は項目ごとに見出しが付く', todosText.startsWith(agentT('ja', 'guide.heading', { name: agentT('ja', 'guide.names.todos') }))
      && routeText.startsWith(agentT('ja', 'guide.heading', { name: agentT('ja', 'guide.names.route') })));

    // ---- 子の会話: 依頼元向けの route は入らず、すべての会話の todos は入る
    await turnOn(sid, prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'instructions' }));
    let rows;
    for (let i = 0; i < 1200; i++) { rows = await c.cmd('agentTasks'); if (rows[0]?.status === 'completed' && rows[0].notification === 'sent') break; await sleep(50); }
    for (let i = 0; i < 1200 && (await c.cmd('running')).turns.some(r => r.sessionId === sid); i++) await sleep(50);
    const task = rows[0];
    t.ok('子の会話には子にも届く項目だけが入る', task?.result === `${bridge}\n\n${todosText}`, task?.result?.slice(-180));
    const childRec = await added(task.sessionId);
    t.ok('子の会話の記録: 依頼元向けの項目は理由 target', childRec?.find(r => r.id === 'todos')?.inserted === true && childRec.find(r => r.id === 'route')?.reason === 'target');

    // ---- 自分で足す・入れる会話・エージェント
    state = await c.cmd('setPlyInstructions', { action: 'save', name: '返答は短く', body: '- 結論から書く。', target: 'all', agents: [...AGENTS] });
    const mine = state.items.find(i => i.tag === 'custom');
    t.ok('足した指示は連動の項目の前（保存した並びの最後）に入り、custom の札が付く', state.items.map(i => i.id).join() === `todos,${mine?.id},route` && mine.on && mine.tokens > 0);
    const mineText = itemText('ja', mine);
    state = await c.cmd('setPlyInstructions', { action: 'save', name: '委譲を基本にする', body: '- 大きい作業は pleiad_delegate で任せる。', target: 'parent', agents: [...AGENTS] });
    const mine2 = state.items.filter(i => i.tag === 'custom').at(-1);
    const mine2Text = itemText('ja', mine2);
    answer = await ask(sid);
    t.ok('並びの順に入る', answer === `${bridge}\n\n${todosText}\n\n${mineText}\n\n${mine2Text}\n\n${routeText}`, answer.slice(-300));
    await c.cmd('setPlyInstructions', { action: 'order', ids: [mine2.id, mine.id, 'todos'] });
    answer = await ask(sid);
    t.ok('並べ替えると入る順も変わる', answer === `${bridge}\n\n${mine2Text}\n\n${mineText}\n\n${todosText}\n\n${routeText}`, answer.slice(-300));
    await c.cmd('setPlyInstructions', { action: 'delete', id: mine2.id });
    await c.cmd('setPlyInstructions', { action: 'save', id: mine.id, name: '返答は短く', body: '- 結論から書く。', target: 'child', agents: [...AGENTS] });
    answer = await ask(sid);
    t.ok('入れる会話を「委譲された会話だけ」にすると依頼元には入らない', !answer.includes(mineText) && (await added(sid)).find(r => r.id === mine.id)?.reason === 'target');
    await c.cmd('setPlyInstructions', { action: 'save', id: mine.id, name: '返答は短く', body: '- 結論から書く。', target: 'all', agents: ['codex'] });
    const badSave = await c.cmd('setPlyInstructions', { action: 'save', name: '', body: 'x', target: 'all', agents: ['claude'] }).then(() => null, e => e);
    const badAgent = await c.cmd('setPlyInstructions', { action: 'save', name: 'x', body: 'x', target: 'all', agents: ['unknown-agent'] }).then(() => null, e => e);
    t.ok('名前の無い指示・一覧に無いエージェントは断る', Boolean(badSave) && Boolean(badAgent));

    // ---- 既定の編集と「既定に戻す」
    state = await c.cmd('setPlyInstructions', { action: 'save', id: 'todos', name: agentT('ja', 'guide.names.todos'), body: '- ToDo は確認だけ。', target: 'all', agents: [...AGENTS] });
    const editedTodo = state.items.find(i => i.id === 'todos');
    t.ok('既定を編集すると「既定から変更」', editedTodo?.modified && editedTodo.tag === 'default' && editedTodo.target === 'all');
    answer = await ask(sid);
    t.ok('編集した文が入る', answer.includes('- ToDo は確認だけ。') && !answer.includes('todos.update'));
    state = await c.cmd('setPlyInstructions', { action: 'reset', id: 'todos' });
    t.ok('「既定に戻す」で辞書の文へ戻る（編集していない既定は Pleiad の更新で新しい文面になる）', !state.items.find(i => i.id === 'todos').modified
      && !Object.hasOwn((await prefs()).plyInstructions.items.find(i => i.id === 'todos'), 'body'));
    await c.cmd('setPlyInstructions', { action: 'delete', id: mine.id });

    // ---- 自分で足した指示を、この PC の層とアカウントの層のあいだで移す
    const movable = (await c.cmd('setPlyInstructions', { action: 'save', name: '移す指示', body: '- 移す本文。', target: 'all', agents: [...AGENTS], scope: 'host' })).items.find(i => i.name === '移す指示');
    const accountItems = async () => JSON.parse(await fs.readFile(path.join(scratch, 'skills', '.account', 'instructions.json'), 'utf8').catch(() => '{"items":[]}')).items;
    const hostItems = async () => (await prefs()).plyInstructions.items;
    t.ok('移す前: この PC の層だけにあり、アカウントの層には無い', movable?.layer?.host === true && movable.layer.account === false
      && (await hostItems()).some(i => i.id === movable.id) && !(await accountItems()).some(i => i.id === movable.id));
    state = await c.cmd('setPlyInstructions', { action: 'move', id: movable.id, to: 'account', scope: 'host' });
    t.ok('アカウントに移す: アカウントの層へ全欄が入り、この PC の層から消える（画面の値は layer.account）',
      state.items.find(i => i.id === movable.id)?.layer?.account === true && (await accountItems()).find(i => i.id === movable.id)?.body === '- 移す本文。'
      && !(await hostItems()).some(i => i.id === movable.id));
    const refused = await c.cmd('setPlyInstructions', { action: 'move', id: movable.id, to: 'host', scope: 'account' }).then(() => null, e => e);
    t.ok('この PC だけにする: 確認（leaveAccount）が無ければ LEAVES_ACCOUNT で断り、何も変えない', refused?.code === 'LEAVES_ACCOUNT',
      JSON.stringify({ code: refused?.code, message: refused?.message }));
    t.ok('断ったあとも、アカウントの層に残りこの PC の層には増えない', (await accountItems()).some(i => i.id === movable.id) && !(await hostItems()).some(i => i.id === movable.id));
    state = await c.cmd('setPlyInstructions', { action: 'move', id: movable.id, to: 'host', leaveAccount: true, scope: 'account' });
    t.ok('leaveAccount を付ければこの PC の層へ戻り、アカウントの層から消える', state.items.find(i => i.id === movable.id)?.layer?.account === false
      && (await hostItems()).find(i => i.id === movable.id)?.body === '- 移す本文。' && !(await accountItems()).some(i => i.id === movable.id));
    const moveBuiltin = await c.cmd('setPlyInstructions', { action: 'move', id: 'todos', to: 'account', scope: 'host' }).then(() => null, e => e);
    t.ok('既定の項目は移せない', Boolean(moveBuiltin));
    await c.cmd('setPlyInstructions', { action: 'delete', id: movable.id, scope: 'host' });

    // ---- 振り分けを無効にすると連動の項目を入れない。pleiad_agents の instructions も「backend を必ず書く」文に替わる
    const before = await ask(sid);
    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    answer = await ask(sid);
    t.ok('委譲先の自動選択が無効なら振り分けの使い方は入らない（ToDo の既定は入ったまま）', answer === `${bridgeOff}\n\n${todosText}`, answer.slice(-180));
    t.ok('無効にした次のターンから、instructions は backend を省く使い方を言わず、backend を必ず書かせる', before === `${bridge}\n\n${todosText}\n\n${routeText}` && answer !== bridge
      && !answer.includes('backend を省くと、Pleiad が') && answer.includes('kind（仕事の種類）と backend（fake, codex）は必ず書く。委譲先の自動選択は設定で無効になっていて'), answer.slice(0, 200));
    t.ok('記録は routingOff', (await added(sid)).find(r => r.id === 'route')?.reason === 'routingOff');
    t.ok('画面の合計にも数えない', (await c.cmd('plyInstructions')).routing === false);
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    answer = await ask(sid);
    t.ok('有効に戻すと、次のターンから元の文と同じバイト列に戻る', answer === before && await ask(sid) === before, answer.slice(0, 160));

    // ---- Codex: developerInstructions に入り、ロード済みのスレッドでも次のターンから変わる。エージェントで絞れる
    const codexOnly = (await c.cmd('setPlyInstructions', { action: 'save', name: 'Codex だけ', body: 'CODEX-ONLY', target: 'all', agents: ['codex'] })).items.find(i => i.name === 'Codex だけ');
    const { sessionId: cx } = await c.cmd('newSession', { backend: 'codex', cwd: ROOT });
    await c.runTurn({ sessionId: cx, prompt: 'hello' });
    const turnsOf = async () => (await entries()).filter(e => e.method === 'turn/start');
    const firstTurn = (await turnsOf()).at(-1);
    t.ok('Codex の developerInstructions に入る（Codex だけの項目も）', firstTurn?.developerInstructions?.includes(routeText) && firstTurn.developerInstructions.includes('CODEX-ONLY') && firstTurn.developerInstructions.includes(bridge), String(firstTurn?.developerInstructions).slice(-160));
    const stored = normalizePlyInstructions((await prefs()).plyInstructions);
    const forClaude = turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: true, agent: 'claude' });
    t.ok('Claude Code の会話には Codex だけの項目を入れず、理由 agent と対象のエージェントを記録する',
      forClaude.find(r => r.name === 'Codex だけ')?.reason === 'agent' && forClaude.find(r => r.name === 'Codex だけ')?.agents?.join() === 'codex'
      && turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: false, canDelegate: true, bridge: true, agent: null }) === null);
    // 前の版の「Claude・Codex だけ」（当時の全部）は今の全部へ広げる。1 つだけの絞り込みは広げない
    const legacy = normalizePlyInstructions({ items: [{ id: 'u-legacy0001', on: true, name: '旧', body: 'x', target: 'parent', agents: ['claude', 'codex'] }] });
    const widened = widenLegacyAgents(legacy).find(i => i.id === 'u-legacy0001');
    t.ok('前の版の 2 つだけ（当時の全部）は今の全部へ広げる', widened.agents.length === AGENTS.length && widened.agents.includes('devin'), widened.agents.join());
    const narrow = normalizePlyInstructions({ items: [{ id: 'u-narrow0001', on: true, name: 'Claude だけ', body: 'x', target: 'parent', agents: ['claude'] }] });
    t.ok('1 つだけの絞り込みは広げない', widenLegacyAgents(narrow).find(i => i.id === 'u-narrow0001').agents.join() === 'claude');
    // 指示を受け取る（plyInstructions）が委譲の橋（plyAgents）を持たないエージェント: 汎用の項目は入れ、連動の route だけは入れない
    const noBridge = turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: false, agent: 'codex' });
    t.ok('橋が無いエージェントでも汎用の指示は入り、連動の項目だけ理由 noBridge で入らない', noBridge.find(r => r.id === 'route')?.reason === 'noBridge'
      && noBridge.find(r => r.name === 'Codex だけ')?.inserted === true);
    await c.runTurn({ sessionId: cx, prompt: 'again' });
    const unchanged = await entries();
    t.ok('指示が同じなら外さない（読み込み直さない）', !unchanged.some(e => e.method === 'thread/unsubscribe'));
    await c.cmd('setPlyInstructions', { action: 'toggle', id: codexOnly.id, on: false });
    await c.runTurn({ sessionId: cx, prompt: 'after off' });
    const after = await entries();
    const offTurn = after.filter(e => e.method === 'turn/start').at(-1);
    t.ok('ロード済みのスレッドは外してから読み直し、新しい指示で走る', after.some(e => e.method === 'thread/unsubscribe' && e.threadId === offTurn?.threadId)
      && !offTurn?.developerInstructions?.includes('CODEX-ONLY') && offTurn?.developerInstructions?.includes(bridge), JSON.stringify(after.map(e => e.method)));
    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    await c.runTurn({ sessionId: cx, prompt: 'routing off' });
    const routingOffTurn = (await turnsOf()).at(-1);
    t.ok('Codex: 自動選択を無効にした次のターンから、developerInstructions は無効の文', routingOffTurn?.developerInstructions?.includes(bridgeOff)
      && !routingOffTurn.developerInstructions.includes(bridge) && !routingOffTurn.developerInstructions.includes(routeText), String(routingOffTurn?.developerInstructions).slice(0, 200));
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    await c.runTurn({ sessionId: cx, prompt: 'routing on' });
    const routingOnTurn = (await turnsOf()).at(-1);
    t.ok('Codex: 有効に戻すと元の文に戻る', routingOnTurn?.developerInstructions === offTurn?.developerInstructions, String(routingOnTurn?.developerInstructions).slice(0, 200));

    // ---- 読み取りのモードでは委譲できないので委譲の項目は入れない（ほかの項目は入る）
    await c.cmd('setPlyInstructions', { action: 'toggle', id: codexOnly.id, on: true });
    await c.cmd('setTurnSettings', { sessionId: cx, mode: 'readonly' });
    await c.runTurn({ sessionId: cx, prompt: 'readonly' });
    const ro = (await turnsOf()).at(-1);
    const roRec = await added(cx);
    t.ok('読み取りのモードの依頼元には委譲の項目を入れず、理由を記録する', !ro?.developerInstructions?.includes(routeText) && roRec.find(r => r.id === 'route')?.reason === 'readOnly'
      && ro.developerInstructions.includes('CODEX-ONLY'));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
