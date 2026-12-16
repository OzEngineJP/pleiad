// 会話のあいだ、エージェントに渡す共通の指示とツールの定義が 1 バイトも変わらないことを確かめる（Issue #583）。
// 途中で変わると、プロンプトのキャッシュと Opus 5.5 の前のターンの思考が捨てられる。変わったことは次の発言の末尾の知らせで渡す（core/prompt-freeze.mjs）。
// 起こす変更: 委譲先の自動選択の切り替え・指示の設定の変更・ホストの接続と切断・kind の追加・読めないファイル（contextRuntime.partial）。LLM は呼ばない
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { agentT } from '../../core/i18n.mjs';
import { createAgentBridge } from '../../core/agent-bridge.mjs';
import { freezeParts, freezeNotice } from '../../core/prompt-freeze.mjs';
import { DEFAULT_KINDS } from '../../core/delegation-routing.mjs';
import { AGENTS } from '../../core/pleiad-instructions.mjs';

export const name = 'prompt-stability';
export const title = '共通の指示とツールの定義は、会話のあいだ 1 バイトも変わらない（変わったことは末尾の知らせ）';

export default async function (t) {
  // ---- 固定の計算（純粋）
  const first = freezeParts(null, 'claude', { agent: 'A1', visualize: 'V1', shell: null }, { targets: 'T1' });
  t.ok('最初のターンは今の文を固定し、知らせは無い', first.used.agent === 'A1' && first.used.visualize === 'V1' && first.used.shell === null && first.changes.length === 0);
  const same = freezeParts(first.next, 'claude', { agent: 'A1', visualize: 'V1', shell: null }, { targets: 'T1' });
  t.ok('同じ文が続けば、固定の文は同じで知らせも無い', same.changes.length === 0 && JSON.stringify(same.next) === JSON.stringify(first.next));
  const changed = freezeParts(first.next, 'claude', { agent: 'A2', visualize: 'V1', shell: 'S1' }, { targets: 'T2' });
  t.ok('文が変わっても、渡す文は最初のまま。変わった文が知らせに入る', changed.used.agent === 'A1' && changed.used.shell === null
    && changed.changes.map(c => `${c.name}:${c.text}:${c.watched}`).join() === 'agent:A2:false,shell:S1:false,targets:T2:true');
  const again = freezeParts(changed.next, 'claude', { agent: 'A2', visualize: 'V1', shell: 'S1' }, { targets: 'T2' });
  t.ok('知らせた文は、同じ状態が続くあいだは繰り返さない', again.changes.length === 0 && again.used.agent === 'A1');
  const back = freezeParts(changed.next, 'claude', { agent: 'A1', visualize: 'V1', shell: null }, { targets: 'T1' });
  t.ok('最初の文に戻したときも、戻ったことを知らせる', back.changes.map(c => c.name).join() === 'agent,shell,targets' && back.changes.find(c => c.name === 'shell').text === null);
  const dropped = freezeParts(first.next, 'claude', { agent: 'A1', visualize: null, shell: null }, { targets: 'T1' });
  t.ok('文が無くなったら、もう適用しないと知らせる', dropped.changes.length === 1 && dropped.changes[0].name === 'visualize' && dropped.changes[0].text === null && dropped.used.visualize === 'V1');
  const other = freezeParts(first.next, 'codex', { agent: 'A2', visualize: 'V2', shell: null }, {});
  t.ok('エージェントが替わった会話は、今の文で固定し直す（知らせは無い）', other.used.agent === 'A2' && other.changes.length === 0);
  for (const lng of ['ja', 'en']) {
    const text = freezeNotice(lng, changed.changes);
    t.ok(`${lng}: 知らせは変わった項目の名前と新しい文を含む`, text.includes(agentT(lng, 'promptFreeze.parts.agent')) && text.includes('A2') && text.includes('T2') && text.includes('S1'));
    t.ok(`${lng}: 変わらなければ知らせは無い`, freezeNotice(lng, []) === null);
  }

  // ---- 橋: ホストの接続・切断・kind の追加・委譲先の自動選択の切り替えがあっても、tools/list は開いた時のまま
  const state = { hosts: [{ name: 'studio', online: true }], kinds: DEFAULT_KINDS, backends: ['fake', 'codex'], routing: true };
  const bridge = createAgentBridge({ call: async () => ({}), hosts: () => state.hosts, kinds: () => state.kinds, backends: () => state.backends, routing: () => state.routing });
  const bridgeServer = http.createServer(bridge.handle);
  await new Promise(r => bridgeServer.listen(0, '127.0.0.1', r));
  try {
    const origin = `http://127.0.0.1:${bridgeServer.address().port}`;
    for (const lng of ['ja', 'en']) {
      const c = bridge.open({ origin, owner: () => 'owner', locale: lng });
      const list = async () => JSON.stringify((await (await fetch(c.url, { method: 'POST', headers: { ...c.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()).result.tools);
      const initial = await list();
      const targets = c.liveTargets;
      state.hosts = [];
      state.kinds = [{ id: 'implement', name: 'Changed', desc: 'NEW_KIND_DESCRIPTION' }];
      state.backends = ['fake'];
      state.routing = false;
      t.ok(`${lng}: ホストの切断・kind の追加・バックエンドの変更・自動選択の切り替えがあっても、tools/list は 1 バイトも変わらない`, await list() === initial && c.delegateGuide.includes('studio'));
      t.ok(`${lng}: 今の接続先の文は live で読め、変わったと分かる`, c.liveTargets !== targets && c.liveTargets.includes('NEW_KIND_DESCRIPTION') && targets.includes('studio'), c.liveTargets.slice(0, 120));
      state.hosts = [{ name: 'studio', online: false }]; state.kinds = DEFAULT_KINDS; state.backends = ['fake', 'codex']; state.routing = true;
      t.ok(`${lng}: 元に戻した後も tools/list は同じ`, await list() === initial);
      c.close();
    }
  } finally { bridgeServer.closeAllConnections(); await new Promise(r => bridgeServer.close(r)); }

  // ---- サーバー全体: 会話の途中で設定を変えても、次のターンに渡った共通の指示とツールの定義は同じバイト列。変わったことは末尾の知らせで 1 回だけ届く
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-stability-'));
  await fs.writeFile(path.join(scratch, 'prefs.json'), JSON.stringify({ plyInstructions: { agentsMigrated: true, items: [] } }));
  const server = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const lastAnswer = async sessionId => (await c.cmd('loadSession', { sessionId })).messages.findLast(m => m.role === 'assistant')?.text ?? '';
  const turn = async (sessionId, text) => { await c.runTurn({ sessionId, prompt: text }); return lastAnswer(sessionId); };
  try {
    await c.cmd('setDelegationRouting', { settings: { enabled: true } });
    const { sessionId } = await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: 'instructions' });
    const instructions0 = await lastAnswer(sessionId);
    const tools0 = await turn(sessionId, 'agent-tools');
    const partLabel = agentT('ja', 'promptFreeze.parts.agent');
    const quiet = JSON.parse(await turn(sessionId, 'notes:'));
    t.ok('変更が無いあいだは知らせが届かない', quiet.length === 0 || !quiet.some(n => n.includes(partLabel)), JSON.stringify(quiet).slice(0, 200));

    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    await c.cmd('setPlyInstructions', { action: 'save', name: '返答は短く', body: '- 結論から書く。', target: 'all', agents: [...AGENTS] });
    const notice = JSON.parse(await turn(sessionId, 'notes:')).filter(n => n.includes(partLabel));
    t.ok('設定を変えた次のターンに、変わったことが末尾の知らせで 1 回届く', notice.length === 1 && notice[0].includes(agentT('ja', 'bridge.routingOff.instructions', { backends: 'fake' })), JSON.stringify(notice).slice(0, 200));
    t.ok('同じ状態が続くあいだは、知らせを繰り返さない', !JSON.parse(await turn(sessionId, 'notes:')).some(n => n.includes(partLabel)));
    t.ok('渡った共通の指示は 1 バイトも変わらない', await turn(sessionId, 'instructions') === instructions0);
    t.ok('ツールの定義は 1 バイトも変わらない', await turn(sessionId, 'agent-tools') === tools0);

    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    t.ok('設定を元に戻すと、戻ったことが届き、渡る文はやはり同じ', JSON.parse(await turn(sessionId, 'notes:')).some(n => n.includes(partLabel))
      && await turn(sessionId, 'instructions') === instructions0 && await turn(sessionId, 'agent-tools') === tools0);

    // ---- 何も変えずに続けた会話は、どの部分の知らせも出ない（毎ターン変わる値が部分に入っていると、その部分の全文が毎ターン足されて費用が増える）。
    // 指示ファイルと Skills（context）・可視化（visualize）・Pleiad の指示（agent）・操作（control）・シェル（shell）・秘密情報（secrets）・委譲先（targets）が入る設定で 4 ターン続ける。
    // ブラウザー（browser）は Chrome が要るので、この試験の外（core/agent-browser.mjs の browserInstruction は時刻・状態を書かない）
    const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-prompt-stability-repo-')));
    try {
      await fs.writeFile(path.join(repo, 'AGENTS.md'), 'Fixture instruction from AGENTS.md');
      const skillDir = path.join(repo, '.claude', 'skills', 'fixture-review');
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: fixture-review\ndescription: Review the fixture\n---\nReview the fixture.');
      const none = { sources: [], excludePaths: [] };
      await c.cmd('setContextSettings', { cwd: repo, place: repo, kind: 'instruction', value: { owner: 'ply', user: none, directory: { ...none, sources: ['common'] } } });
      await c.cmd('setPref', { key: 'shellTool', value: { fake: 'ply' } });
      await c.cmd('invoke', { op: 'secrets.save', args: { kind: 'secret', label: 'FIXTURE_TOKEN', value: 'fixture-secret-value', env: { name: 'FIXTURE_TOKEN', scope: { folders: [repo] } }, note: 'fixture' } });
      const fresh = (await c.cmd('newSession', { backend: 'fake', cwd: repo })).sessionId;
      const say = (text) => turn(fresh, text);
      const json = async text => JSON.parse(await say(text));
      // 渡った指示（シェル・操作・秘密情報・Pleiad の指示）とツールの定義。知らせは会話の最初に届く発言の前置きなので、別に notes: の発言で見る
      const snapshot = async () => ({ shell: (await json('shell-info')).instructions, control: (await json('control-info')).instructions,
        secrets: (await json('secrets-info')).instructions, agent: await say('instructions'), tools: await say('agent-tools') });
      // 知らせの書き出し（changed・removed・watched）と、固定する部分の名前（promptFreeze.parts.*）。どれも入っていないことを見る
      const probe = '\u0000';
      const openers = ['changed', 'removed', 'watched'].map(k => agentT('ja', `promptFreeze.${k}`, { part: probe, text: '' }).split(probe)[0]);
      const labels = ['context', 'visualize', 'browser', 'agent', 'control', 'shell', 'secrets', 'targets'].map(n => agentT('ja', `promptFreeze.parts.${n}`));
      const enOpeners = ['changed', 'removed', 'watched'].map(k => agentT('en', `promptFreeze.${k}`, { part: probe, text: '' }).split(probe)[0]);
      const noticed = notes => notes.filter(n => [...openers, ...enOpeners].some(o => o && n.includes(o)) || labels.some(l => n.includes(`「${l}」`)));
      const before = await snapshot();
      t.ok('指示ファイル・シェル・操作・秘密情報の指示が、この設定では実際に渡っている（空の部分を試していない）',
        /pleiad_shell/.test(before.shell ?? '') && Boolean(before.control) && /FIXTURE_TOKEN/.test(before.secrets ?? '') && Boolean(before.agent), JSON.stringify(before).slice(0, 300));
      const quietNotes = [];
      for (let i = 0; i < 4; i++) quietNotes.push(await json('notes:'));
      t.ok('何も変えずに 4 ターン続けると、どの部分の知らせも出ない', quietNotes.every(notes => noticed(notes).length === 0), JSON.stringify(quietNotes.map(noticed)).slice(0, 300));
      const after = await snapshot();
      t.ok('何も変えずに続けた後も、shell・control・secrets・agent の指示とツールの定義は 1 バイトも変わらない', JSON.stringify(after) === JSON.stringify(before));
      // 確かめる側が働いていることの対照: 変えた部分だけ、その名前で知らせが 1 回届く
      await fs.writeFile(path.join(repo, 'AGENTS.md'), 'Fixture instruction from AGENTS.md (edited)');
      await c.cmd('invoke', { op: 'secrets.save', args: { kind: 'var', label: 'FIXTURE_VAR', value: 'x', env: { name: 'FIXTURE_VAR', scope: { folders: [repo] } } } });
      await c.cmd('setPref', { key: 'shellTool', value: { fake: 'native' } });
      const changedNotes = noticed(await json('notes:'));
      const named = n => changedNotes.some(x => x.includes(`「${agentT('ja', `promptFreeze.parts.${n}`)}」`));
      t.ok('対照: 指示ファイル・秘密情報・シェルを変えると、その名前の知らせが届く', named('context') && named('secrets') && named('shell') && !named('agent') && !named('control'), JSON.stringify(changedNotes).slice(0, 300));
      t.ok('対照: 知らせた後に続けると、また出なくなる', noticed(await json('notes:')).length === 0 && noticed(await json('notes:')).length === 0);
    } finally { await fs.rm(repo, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}); }
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
