// Pleiad の指示（core/pleiad-instructions.mjs、docs/specs/host.md）をサーバー全体で確かめる。
// fake の台本「instructions」は実際に渡った pleiad_agents の instructions をそのまま返すので、依頼元と子で中身が違うことを
// 渡った文面で見る。Codex は身代わり（tests/lib/fake-codex.mjs）の記録で developerInstructions を見る。LLM は呼ばない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { agentT } from '../../core/i18n.mjs';
import { AGENTS, normalizePleiadInstructions, resolvePleiadInstructions, itemText, turnInstructions, widenLegacyAgents } from '../../core/pleiad-instructions.mjs';

export const name = 'server-added-context';
export const title = 'Pleiad の指示: 担当によらず届く・依頼元と子で違う・足した指示・廃止した既定は読まない・記録';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });

export default async function (t) {
  // ---- 保存の形（純粋な計算）
  t.ok('既定の項目はない', normalizePleiadInstructions(undefined).length === 0);
  t.ok('壊れた項目と廃止した既定は落とす',
    normalizePleiadInstructions({ items: [{ id: 'u-abcd12', name: 'x' }, { id: 'child', on: false }, { id: 'codexPolicy', on: true }, { id: 'ask', on: false }, { id: '../x' }] }).length === 0);
  // 前の版の既定の項目 delegate（委譲の進め方）
  t.ok('前の版の delegate は、本文を編集していなければ捨てる', normalizePleiadInstructions({ items: [{ id: 'delegate', on: true }, { id: 'child', on: true }, { id: 'codexPolicy', on: true }] }).length === 0
    && normalizePleiadInstructions({ items: [{ id: 'delegate', on: false, name: '任せ方' }] }).length === 0);
  const former = normalizePleiadInstructions({ items: [{ id: 'delegate', on: false, body: '- 3 ファイルまでは自分でやる。' }, { id: 'child', on: true }, { id: 'codexPolicy', on: true }] }, 'en');
  t.ok('前の版の delegate の本文を編集していたら、自分で足した指示としてスイッチのまま残す（名前は前の版の名前）', former.map(i => i.id).join() === 'u-delegate'
    && former[0].on === false && former[0].body === '- 3 ファイルまでは自分でやる。' && former[0].name === agentT('en', 'guide.formerDelegateName')
    && former[0].target === 'parent' && former[0].agents.join() === 'claude,codex' && resolvePleiadInstructions(former, 'ja')[0].tag === 'custom');
  const formerSaved = normalizePleiadInstructions({ items: former });
  t.ok('変えた後に保存した値を読んでも同じ', JSON.stringify(formerSaved) === JSON.stringify(former));

  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-added-context-'));
  const log = path.join(scratch, 'fake-codex.log');
  await fs.writeFile(path.join(scratch, 'prefs.json'), JSON.stringify({ plyInstructions: { agentsMigrated: true, items: [{ id: 'todos', on: true }] } }));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake,codex',
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, FAKE_CODEX_LOG: log } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const bridge = agentT('ja', 'bridge.instructions', { backends: 'fake, codex' });
  const bridgeOff = agentT('ja', 'bridge.routingOff.instructions', { backends: 'fake, codex' });
  const lastAnswer = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.findLast(m => m.role === 'assistant')?.text ?? '';
  // 子の完了通知が依頼元の会話で走っている間は次のターンを始められない。空くまで待って頼み直す
  const turnOn = async (sessionId, text) => {
    for (let i = 0; ; i++) {
      try { return await c.runTurn({ sessionId, prompt: text }); }
      catch (e) { if (i > 200 || !/切り替え中|実行中|running/.test(e.message)) throw e; await sleep(50); }
    }
  };
  const ask = async sessionId => { await turnOn(sessionId, 'instructions'); return lastAnswer(sessionId); };
  // 共通の指示は会話の最初に渡した文に固定される（core/prompt-freeze.mjs）。設定を変えた後の文は、新しい会話で読む
  const askNew = async () => { const { sessionId } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'instructions' }); return lastAnswer(sessionId); };
  const added = async sessionId => (await c.cmd('sessionContext', { sessionId }))?.added ?? null;
  const entries = async () => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const prefs = async () => JSON.parse(await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8'));
  try {
    await c.cmd('setDelegationRouting', { settings: { enabled: true } });
    const { sessionId: sid } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'instructions' });
    let state = await c.cmd('plyInstructions');
    t.ok('自動選択が有効でも設定に既定の項目はない', state.routing && state.items.length === 0 && state.total === 0);
    t.ok('以前の todos はディスクに残るが、会話に ToDo と自動委譲の指示は入らない',
      (await prefs()).plyInstructions.items[0]?.id === 'todos' && await lastAnswer(sid) === bridge);
    await turnOn(sid, 'agent-tools');
    const delegate = JSON.parse(await lastAnswer(sid)).find(tool => tool.name === 'pleiad_delegate');
    t.ok('委譲ツールの説明は backend 省略時の自動選択を伝える', /backend を省くと、Pleiad が[^。]*委譲先を選/.test(delegate?.description));

    // ---- 自分で足す・入れる会話・エージェント
    state = await c.cmd('setPlyInstructions', { action: 'save', name: '返答は短く', body: '- 結論から書く。', target: 'all', agents: [...AGENTS] });
    const mine = state.items.find(i => i.tag === 'custom');
    t.ok('保存すると以前の todos が消え、追加した指示だけが残る',
      mine.id.startsWith('u-') && mine.on && mine.tokens > 0 && state.total === mine.tokens
      && (await prefs()).plyInstructions.items.map(i => i.id).join() === mine.id);
    await c.cmd('setPlyInstructions', { action: 'toggle', id: mine.id, on: false });
    t.ok('切った指示は次のターンに入らず理由を記録する', await ask(sid) === bridge && (await added(sid)).find(r => r.id === mine.id)?.reason === 'off');
    await c.cmd('setPlyInstructions', { action: 'toggle', id: mine.id, on: true });
    const mineText = itemText('ja', mine);
    state = await c.cmd('setPlyInstructions', { action: 'save', name: '委譲を基本にする', body: '- 大きい作業は pleiad_delegate で任せる。', target: 'parent', agents: [...AGENTS] });
    const mine2 = state.items.filter(i => i.tag === 'custom').at(-1);
    const mine2Text = itemText('ja', mine2);
    let answer = await askNew();
    t.ok('並びの順に入る', answer === `${bridge}\n\n${mineText}\n\n${mine2Text}`, answer.slice(-300));
    t.ok('始まっている会話の指示は変わらない（足した指示は末尾の知らせで届く）', await ask(sid) === bridge);
    await turnOn(sid, prompt('pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'instructions' }));
    let rows;
    for (let i = 0; i < 1200; i++) { rows = await c.cmd('agentTasks'); if (rows[0]?.status === 'completed' && rows[0].notification === 'sent') break; await sleep(50); }
    for (let i = 0; i < 1200 && (await c.cmd('running')).turns.some(r => r.sessionId === sid); i++) await sleep(50);
    const task = rows[0];
    t.ok('子の会話には子にも届く項目だけが入る', task?.result === `${bridge}\n\n${mineText}`, task?.result?.slice(-180));
    const childRec = await added(task.sessionId);
    t.ok('子の会話の記録: 依頼元向けの項目は理由 target', childRec?.find(r => r.id === mine.id)?.inserted === true && childRec.find(r => r.id === mine2.id)?.reason === 'target');
    await c.cmd('setPlyInstructions', { action: 'order', ids: [mine2.id, mine.id] });
    answer = await askNew();
    t.ok('並べ替えると入る順も変わる', answer === `${bridge}\n\n${mine2Text}\n\n${mineText}`, answer.slice(-300));
    await c.cmd('setPlyInstructions', { action: 'delete', id: mine2.id });
    await c.cmd('setPlyInstructions', { action: 'save', id: mine.id, name: '返答は短く', body: '- 結論から書く。', target: 'child', agents: [...AGENTS] });
    answer = await askNew();
    await ask(sid);   // 記録（added）はターンごとに今の設定で書き直す
    t.ok('入れる会話を「委譲された会話だけ」にすると依頼元には入らない', !answer.includes(mineText) && (await added(sid)).find(r => r.id === mine.id)?.reason === 'target');
    await c.cmd('setPlyInstructions', { action: 'save', id: mine.id, name: '返答は短く', body: '- 結論から書く。', target: 'all', agents: ['codex'] });
    const badSave = await c.cmd('setPlyInstructions', { action: 'save', name: '', body: 'x', target: 'all', agents: ['claude'] }).then(() => null, e => e);
    const badAgent = await c.cmd('setPlyInstructions', { action: 'save', name: 'x', body: 'x', target: 'all', agents: ['unknown-agent'] }).then(() => null, e => e);
    t.ok('名前の無い指示・一覧に無いエージェントは断る', Boolean(badSave) && Boolean(badAgent));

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

    const before = await askNew();
    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    answer = await askNew();
    t.ok('自動選択を切ると、新しい会話から案内が変わる', before === bridge && answer === bridgeOff && answer !== before);
    t.ok('自動選択を切っても、始まっている会話の案内は変わらない', await ask(sid) === bridge);
    t.ok('画面も自動選択が無効になる', (await c.cmd('plyInstructions')).routing === false);
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    answer = await askNew();
    t.ok('有効に戻すと、新しい会話は元の文と同じバイト列に戻る', answer === before && await ask(sid) === before, answer.slice(0, 160));

    // ---- Codex: developerInstructions に入り、ロード済みのスレッドでも次のターンから変わる。エージェントで絞れる
    const codexOnly = (await c.cmd('setPlyInstructions', { action: 'save', name: 'Codex だけ', body: 'CODEX-ONLY', target: 'all', agents: ['codex'] })).items.find(i => i.name === 'Codex だけ');
    const claudeOnly = (await c.cmd('setPlyInstructions', { action: 'save', name: 'Claude だけ', body: 'CLAUDE-ONLY', target: 'all', agents: ['claude'] })).items.find(i => i.name === 'Claude だけ');
    const { sessionId: cx } = await c.cmd('newSession', { backend: 'codex', cwd: ROOT });
    await c.runTurn({ sessionId: cx, prompt: 'hello' });
    const turnsOf = async () => (await entries()).filter(e => e.method === 'turn/start');
    const firstTurn = (await turnsOf()).at(-1);
    t.ok('Codex の developerInstructions に入る（Codex だけの項目も）', firstTurn?.developerInstructions?.includes('CODEX-ONLY') && firstTurn.developerInstructions.includes(bridge), String(firstTurn?.developerInstructions).slice(-160));
    t.ok('Codex には Claude 専用の指示が入らず、理由を記録する', !firstTurn.developerInstructions.includes('CLAUDE-ONLY')
      && (await added(cx)).find(r => r.id === claudeOnly.id)?.reason === 'agent');
    await c.cmd('setPlyInstructions', { action: 'delete', id: claudeOnly.id });
    const stored = normalizePleiadInstructions((await prefs()).plyInstructions);
    const forClaude = turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: true, agent: 'claude' });
    t.ok('Claude Code の会話には Codex だけの項目を入れず、理由 agent と対象のエージェントを記録する',
      forClaude.find(r => r.name === 'Codex だけ')?.reason === 'agent' && forClaude.find(r => r.name === 'Codex だけ')?.agents?.join() === 'codex'
      && turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: false, canDelegate: true, bridge: true, agent: null }) === null);
    // 前の版の「Claude・Codex だけ」（当時の全部）は今の全部へ広げる。1 つだけの絞り込みは広げない
    const legacy = normalizePleiadInstructions({ items: [{ id: 'u-legacy0001', on: true, name: '旧', body: 'x', target: 'parent', agents: ['claude', 'codex'] }] });
    const widened = widenLegacyAgents(legacy).find(i => i.id === 'u-legacy0001');
    t.ok('前の版の 2 つだけ（当時の全部）は今の全部へ広げる', widened.agents.length === AGENTS.length && widened.agents.includes('devin'), widened.agents.join());
    const narrow = normalizePleiadInstructions({ items: [{ id: 'u-narrow0001', on: true, name: 'Claude だけ', body: 'x', target: 'parent', agents: ['claude'] }] });
    t.ok('1 つだけの絞り込みは広げない', widenLegacyAgents(narrow).find(i => i.id === 'u-narrow0001').agents.join() === 'claude');
    const noBridge = turnInstructions({ list: stored, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: false, agent: 'codex' });
    t.ok('委譲ツールがなくても利用者の指示は入る', noBridge.find(r => r.name === 'Codex だけ')?.inserted === true);
    await c.runTurn({ sessionId: cx, prompt: 'again' });
    const unchanged = await entries();
    t.ok('指示が同じなら外さない（読み込み直さない）', !unchanged.some(e => e.method === 'thread/unsubscribe'));
    await c.cmd('setPlyInstructions', { action: 'toggle', id: codexOnly.id, on: false });
    await c.runTurn({ sessionId: cx, prompt: 'after off' });
    const after = await entries();
    const offTurn = after.filter(e => e.method === 'turn/start').at(-1);
    const partLabel = agentT('ja', 'promptFreeze.parts.agent');
    t.ok('ロード済みのスレッドは読み直さず developerInstructions はそのまま。変わったことは発言の末尾の知らせで届く',
      !after.some(e => e.method === 'thread/unsubscribe') && offTurn?.developerInstructions === firstTurn.developerInstructions
      && offTurn.developerInstructions.includes('CODEX-ONLY') && offTurn.input.includes(partLabel) && offTurn.input.endsWith('after off'), JSON.stringify(after.map(e => e.method)));
    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    await c.runTurn({ sessionId: cx, prompt: 'routing off' });
    const routingOffTurn = (await turnsOf()).at(-1);
    t.ok('Codex: 自動選択を無効にしても、始まっている会話の developerInstructions は変わらず、知らせが届く', routingOffTurn?.developerInstructions === firstTurn.developerInstructions
      && routingOffTurn.input.includes(bridgeOff), String(routingOffTurn?.input).slice(0, 200));
    await c.runTurn({ sessionId: cx, prompt: 'routing off again' });
    t.ok('知らせは変わったターンだけで、同じ状態が続くあいだは届かない', !(await turnsOf()).at(-1).input.includes(partLabel));
    const { sessionId: cx2 } = await c.cmd('newSession', { backend: 'codex', cwd: ROOT });
    await c.runTurn({ sessionId: cx2, prompt: 'new conversation' });
    t.ok('新しい会話は今の設定の文で始まる', (await turnsOf()).at(-1).developerInstructions?.includes(bridgeOff));
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    await c.runTurn({ sessionId: cx, prompt: 'routing on' });
    const routingOnTurn = (await turnsOf()).at(-1);
    t.ok('Codex: 有効に戻すと、元の文の developerInstructions のまま、戻ったことの知らせが届く', routingOnTurn?.developerInstructions === firstTurn.developerInstructions
      && routingOnTurn.input.includes(bridge), String(routingOnTurn?.input).slice(0, 200));

    // ---- 読み取りのモードでは委譲できないので委譲の項目は入れない（ほかの項目は入る）
    await c.cmd('setPlyInstructions', { action: 'toggle', id: codexOnly.id, on: true });
    await c.cmd('setTurnSettings', { sessionId: cx, mode: 'readonly' });
    await c.runTurn({ sessionId: cx, prompt: 'readonly' });
    const ro = (await turnsOf()).at(-1);
    const roRec = await added(cx);
    t.ok('読み取りモードでも利用者の指示だけを記録する', roRec.length === 1 && roRec[0].id === codexOnly.id
      && ro.developerInstructions.includes('CODEX-ONLY'));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
