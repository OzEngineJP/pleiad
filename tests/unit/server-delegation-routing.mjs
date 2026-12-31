// 委譲先の自動選択をサーバー全体で確かめる。難しさを判定するモデルは手元の偽物（OpenRouter の decisions の形）、
// 委譲先は偽の agy（tests/lib/fake-agy.mjs。使用量とモデル一覧を返す）。本物の自動選択のサービス・LLM へは送らない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { readSessions, readAgentTasks } from '../lib/data-store.mjs';
import { claudeAccountServerEnv, seedClaudeAccount } from '../lib/claude-account-seed.mjs';

export const name = 'server-delegation-routing';
export const title = '委譲先の自動選択: kind の検査・自動で選んで子を作る・記録・設定とキーの口・キーを出さない';
const prompt = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
const SIGNALS = ['diagnose', 'choose', 'long_procedure', 'many_parts', 'writes_shared', 'security_gate'];

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-routing-'));
  const KEY = 'sk-or-routing-test-SECRET-9f3a';
  // 偽の OpenRouter（decisions）。依頼文に FAIL を含めば 500 を返す。判定は 1 つのモデルだけ（ほかへは聞き直さない）
  const jevCalls = [];
  const jev = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      jevCalls.push({ url: req.url, auth: req.headers.authorization, body });
      if (JSON.stringify(body).includes('FAIL')) { res.writeHead(500); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.endsWith('/chat/completions')) return res.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ type: 'function', function: { name: 'routing_v3', arguments: JSON.stringify({ signals: Object.fromEntries(SIGNALS.map(k => [k, false])) }) } }] } }] }));
      res.end(JSON.stringify({ answers: Object.fromEntries(SIGNALS.map(k => [k, { type: 'noul', noul: 0.01 }])) }));
    });
  });
  await new Promise(r => jev.listen(0, '127.0.0.1', r));
  const server = await startServer({ dataDir: scratch, env: {
    PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests/lib/fake-agy.mjs')}"`,
    FAKE_AGY_DEFAULT_LABEL: 'gemini-4-neon-high', FAKE_AGY_EXTRA_MODELS: 'gemini-4-neon-high,gemini-3.8-pro-high,gemini-3.8-mini-high,gemini-3.8-nano-high,gemini-3.8-lite-high', PLEIAD_ROUTING_USAGE: 'on',
    PLEIAD_OPENROUTER_API: `http://127.0.0.1:${jev.address().port}/api`, ...await claudeAccountServerEnv(path.join(scratch, 'fake-cli')) } });
  // 承認カード（子の承認の中継・親より強い子の引き上げの確認）が出たら許して進める。引き上げは server-agent-tasks・server-delegation-settings が数える
  const c = await open({ port: server.port, token: server.token, onEvent: async (ev, api) => {
    if (ev.type === 'permission') await api.cmd('resolvePermission', { id: ev.id, allow: true }).catch(() => {});
  } });
  // 子の完了通知が依頼元の会話で走っている間は、その会話で次のターンを始められない。空くまで待って頼み直す
  const turnOn = async (sessionId, text) => {
    for (let i = 0; ; i++) {
      try { return sessionId ? await c.runTurn({ sessionId, prompt: text }) : await c.runTurn({ backend: 'fake', cwd: ROOT, prompt: text }); }
      catch (e) { if (i > 200 || !/切り替え中|実行中|running/.test(e.message)) throw e; await sleep(50); }
    }
  };
  const call = async (sessionId, args) => {
    const from = c.mark();
    const turn = await turnOn(sessionId, prompt('pleiad_delegate', args));
    // 会話が分かっているならその会話で待つ。runTurn はどの会話の turnEnd でも返り、区間の最初の session から id を拾うので、
    // 前に任せた子（agy）が並んで動いていると子の id を拾い、依頼元に届く tool.result を見逃す
    const id = sessionId ?? turn.sessionId;
    const ev = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === id, { from, ms: 60000 });
    let data = null;
    try { data = JSON.parse(ev.text); } catch { /* エラーは文 */ }
    return { sessionId: id, isError: ev.isError, text: ev.text, data };
  };
  try {
    await c.cmd('authStatus', { backend: 'antigravity', probe: true });
    await c.cmd('delegationRouting', { refresh: true });
    // ---- 設定と使用量（段 B の画面が読む口）
    let state;
    for (let i = 0; i < 200; i++) {
      state = await c.cmd('delegationRouting');
      if (state.candidates.find(x => x.candidate === 'antigravity:')?.usable) break;
      await sleep(100);
    }
    t.ok('設定は既定値（有効）で、9 種類・レベル・判定のモデルを返す', state.settings.enabled === true && state.settings.kinds.length === 9
      && state.settings.levels.map(l => l.id).join() === 't1,t2,t3,t4' && state.settings.judge === 'perplexity/pplx-decider-v1.2'
      && state.defaults.judge === 'perplexity/pplx-decider-v1.2' && !Object.hasOwn(state.settings.tiers, 'tv'));
    t.ok('編集画面に、依頼元の AI が使う既定の説明を返す', state.kindDescriptions.implement.includes('仕様')
      && state.kindDescriptions.implement.includes('形') && Object.values(state.kindDescriptions).every(desc => desc.length > 0 && desc.length <= 300));
    const gem = state.candidates.find(x => x.candidate === 'antigravity:');
    t.ok('候補ごとに今の使用量と使えるかどうかを返す（agy の使用量を定期的に取っている）', gem?.usable === true && gem.windows.length === 2 && gem.checkedAt
      && state.candidates.find(x => x.candidate === 'claude:').reason === 'unavailable', JSON.stringify(gem));
    t.ok('使えないバックエンドを知らせ、既定のモデルの候補を一覧に無いモデルと誤って知らせない', state.warnings.some(w => w.candidate === 'codex:' && w.reason === 'unavailable')
      && state.warnings.some(w => w.candidate === 'claude:' && w.reason === 'unavailable') && !state.warnings.some(w => w.candidate === 'antigravity:'), JSON.stringify(state.warnings));
    t.ok('キーは未登録（判定に使うキーは 1 つ）', state.key.hasKey === false);

    // ---- kind の検査
    const noKind = await call(null, { task: 'echo:X' });
    t.ok('kind が無ければ 9 種類の一覧を付けたエラー（会話の言語）', noKind.isError && ['trivial', 'mechanical', 'investigate', 'implement', 'review', 'design', 'ux_change', 'ux_new', 'visual'].every(k => noKind.text.includes(`- ${k}: `))
      && noKind.text.includes('kind を'), noKind.text.slice(0, 120));
    const sid = noKind.sessionId;
    const badKind = await call(sid, { kind: 'cooking', task: 'echo:X' });
    t.ok('不正な kind もエラー', badKind.isError && badKind.text.includes('ux_change'));
    const pinModel = await call(sid, { kind: 'implement', task: 'echo:X', model: 'haiku' });
    t.ok('backend 無しの model・effort は断る（黙って無視しない）', pinModel.isError && pinModel.text.includes('backend'));

    // ---- キーが無い: 外へは送らず難しさは mid
    const noKey = await call(sid, { kind: 'trivial', task: 'agy-auto-nokey' });
    t.ok('キーが無ければ自動選択のモデルへ送らず、難しさ mid で選ぶ（fallback: no_key）', !noKey.isError && noKey.data.routing.mode === 'auto' && noKey.data.routing.fallback === 'no_key'
      && noKey.data.routing.judge === 'none' && noKey.data.routing.difficulty === 'mid' && jevCalls.length === 0, noKey.text.slice(0, 300));
    t.ok('自動で選んだ委譲先で子を作る（antigravity の gemini）', noKey.data.backend === 'antigravity' && noKey.data.routing.target.backend === 'antigravity'
      && noKey.data.routing.target.model === '' && !noKey.data.routing.target.account && noKey.data.routing.tier === 't1');

    // ---- キーを登録して Jev に聞く
    const added = await c.cmd('setApiKey', { provider: 'openrouter', key: KEY });
    await c.cmd('setApiKeyUse', { use: 'judge:routing', id: added.id });
    state = await c.cmd('delegationRouting');
    t.ok('キーの登録後も画面へは hasKey だけ', state.key.hasKey === true && !JSON.stringify(state).includes(KEY));
    const auto = await call(sid, { kind: 'trivial', task: 'agy-auto-task' });
    const r = auto.data?.routing;
    const autoSaved = (await c.cmd('agentTasks')).find(x => x.taskId === auto.data?.taskId)?.routing;
    t.ok('判定のモデルの手がかりから難しさを出し、段・委譲先を選ぶ（AI へは要点だけ、記録には細部を残す）', !auto.isError && r.judge === 'perplexity/pplx-decider-v1.2' && r.fallback === undefined && r.difficulty === 'low' && r.tier === 't1' && r.usageAt
      && !('signals' in r) && !('probabilities' in r) && !('targetWindows' in r) && !('skipped' in r)
      && Object.keys(autoSaved?.signals ?? {}).length === 6 && autoSaved?.probabilities?.diagnose === 0.01, JSON.stringify({ r, autoSaved }).slice(0, 400));
    const sent = jevCalls.at(-1);
    t.ok('判定のモデルへは kind と依頼文だけを、キーを付けて送る', sent.url === '/api/alpha/decisions' && sent.auth === `Bearer ${KEY}` && sent.body.state.kind === 'trivial'
      && sent.body.state.task === 'agy-auto-task' && Object.keys(sent.body.state).sort().join() === 'instructions,kind,task');
    // 名前は判定に使うが、種類の説明は依頼元だけに渡す。
    await c.cmd('setDelegationRouting', { settings: { kinds: state.settings.kinds.map(k => k.id === 'trivial' ? { ...k, name: '短い作業', desc: 'PRIVATE_KIND_DESCRIPTION' } : k) } });
    await call(sid, { kind: 'trivial', task: 'agy-named-kind' });
    t.ok('判定には種類の名前を送り、説明を送らない', jevCalls.at(-1).body.state.kind === '短い作業'
      && !JSON.stringify(jevCalls.at(-1).body).includes('PRIVATE_KIND_DESCRIPTION'));
    const beforeSkip = jevCalls.length;
    await c.cmd('setDelegationRouting', { settings: { table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: ['pleiad-agent:', 'antigravity:', 'claude:'] } } });
    const skipped = await call(sid, { kind: 'trivial', task: 'agy-same-level' });
    t.ok('PC の自動委譲は段の先頭の Pleiad Agent を飛ばす', skipped.data.backend === 'antigravity');
    const skippedSaved = (await c.cmd('agentTasks')).find(x => x.taskId === skipped.data.taskId)?.routing;
    t.ok('3 つのレベルが同じなら判定を送らず、理由と選んだレベルを記録する', !skipped.isError && jevCalls.length === beforeSkip
      && skipped.data.routing.judge === 'none' && skipped.data.routing.fallback === 'same_level' && skipped.data.routing.baseTier === 't1'
      && !('signals' in skipped.data.routing) && !('probabilities' in skipped.data.routing)
      && skippedSaved?.signals === null && skippedSaved?.probabilities === null);
    t.ok('判定の省略理由は保存したタスクにも残る', skippedSaved?.fallback === 'same_level');
    await c.cmd('setDelegationRouting', { settings: { kinds: null, table: null, tiers: null } });
    const beforeFail = jevCalls.length;
    const failed = await call(sid, { kind: 'trivial', task: 'agy-auto FAIL' });
    t.ok('Jev が失敗したら mid で続け、理由を残す（http_500）', !failed.isError && failed.data.routing.fallback === 'http_500' && failed.data.routing.difficulty === 'mid');
    const second = jevCalls.slice(beforeFail);
    t.ok('失敗してもほかのモデルには聞き直さない（送るのは 1 回だけ。前の版の Qwen への聞き直しは廃止）', second.length === 1 && second[0].url === '/api/alpha/decisions',
      JSON.stringify(second.map(x => x.url)));

    // ---- 固定
    const pinned = await call(sid, { kind: 'review', backend: 'fake', task: 'echo:PINNED' });
    t.ok('backend を書けば固定。kind は記録する', !pinned.isError && pinned.data.routing.mode === 'pinned' && pinned.data.routing.kind === 'review' && pinned.data.routing.target.backend === 'fake');

    // ---- 記録
    const tasks = await c.cmd('agentTasks');
    const row = tasks.find(x => x.taskId === auto.data.taskId);
    t.ok('タスクに routing を保存する（確率つき）', row?.routing?.mode === 'auto' && row.routing.probabilities.choose === 0.01 && tasks.find(x => x.taskId === pinned.data.taskId).routing.mode === 'pinned');
    // 画面の一覧（listSessions）は routing を載せない。会話の記録そのものは操作の一覧で見る
    const sessions = await c.cmd('invoke', { op: 'sessions.list', args: {} });
    t.ok('子の会話のメタデータにも routing', sessions.find(s => s.id === row.sessionId)?.routing?.target?.model === '');
    t.ok('画面の一覧には routing を載せない', !('routing' in ((await c.cmd('listSessions')).find(s => s.id === row.sessionId) ?? { routing: 1 })));
    const status = await call(sid, { kind: 'trivial', task: 'agy-auto-status' });
    await sleep(100);
    const statusFrom = c.mark();
    await turnOn(sid, prompt('pleiad_task_status', { taskId: status.data.taskId }));
    const listed = await c.waitFor(e => e.type === 'tool.result' && e.sessionId === sid, { from: statusFrom, ms: 60000 });
    t.ok('pleiad_task_status でも routing を読める', JSON.parse(listed.text).routing?.mode === 'auto');

    t.ok('選んだ候補に効いた枠の使用率をタスク記録の routing に残す（委譲カードの内訳。AI へは返さない）', !('targetWindows' in r)
      && row?.routing?.targetWindows?.length === 2 && row.routing.targetWindows.every(w => typeof w.usedPercent === 'number' && w.label), JSON.stringify({ reply: r.targetWindows, saved: row?.routing?.targetWindows }));

    // ---- 別の候補でやり直す（委譲カードの操作。retryAgentTask）
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-pro-high'], t2: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-lite-high'] } } });
    let pro;
    for (let i = 0; i < 100; i++) {
      pro = (await c.cmd('delegationRouting')).candidates.find(x => x.candidate === 'antigravity:gemini-3.8-pro-high');
      if (pro?.usable) break;
      await sleep(100);
    }
    t.ok('足した候補も使用量を読んで使えるかを返す', pro?.usable === true, JSON.stringify(pro));
    const origin = await call(sid, { kind: 'trivial', task: 'agy-retry-origin', context: 'CTX-RETRY-7' });
    const retryErr = async (args, re, label) => c.cmd('retryAgentTask', { taskId: origin.data.taskId, ...args })
      .then(() => t.ok(label, false), e => t.ok(label, re.test(e.message), e.message));
    await retryErr({ candidate: 'antigravity:gemini-4-neon-high' }, /同じ/, '元と同じ委譲先ではやり直さない');
    await retryErr({ candidate: 'claude:haiku' }, /使えません/, '今使えない候補ではやり直さない');
    await retryErr({ candidate: 'nope' }, /形/, '候補の形が不正なら断る');
    for (let i = 0; i < 200 && (await c.cmd('agentTasks')).find(x => x.taskId === origin.data.taskId)?.status !== 'completed'; i++) await sleep(100);
    // agy も ACP の承認モードを持つので依頼元より強くはならない。確かめずに、そのまま作る
    const retried = await c.cmd('retryAgentTask', { taskId: origin.data.taskId, candidate: 'antigravity:gemini-3.8-pro-high' });
    t.ok('依頼元より強い承認モードにならないので、確かめずに作る', !retried.confirm && Boolean(retried.task), JSON.stringify(retried).slice(0, 300));
    const rr = retried.task?.routing;
    t.ok('やり直しは新しいタスク。元のタスクと「人が委譲先を変えた」を routing に残す', retried.task?.taskId !== origin.data.taskId && rr?.mode === 'manual'
      && rr.retry?.of === origin.data.taskId && rr.retry.by === 'user' && rr.retry.from?.model === 'gemini-4-neon-high' && rr.kind === 'trivial'
      && rr.target.model === 'gemini-3.8-pro-high' && retried.task.model === 'gemini-3.8-pro-high' && retried.task.parentSessionId === sid, JSON.stringify(retried));
    // 完了通知のターンが終わるまで待ち、依頼元の会話に届いた通知の本文を見る。
    // agent-tasks.json はサーバーが書き換えている最中に読むと Windows で書き換えが失敗するので、ここでは読まない
    for (let i = 0; i < 1200 && (await c.cmd('agentTasks')).find(x => x.taskId === retried.task.taskId)?.notification !== 'sent'; i++) await sleep(100);
    const retriedRow = (await c.cmd('agentTasks')).find(x => x.taskId === retried.task.taskId);
    t.ok('同じ依頼（context も）を渡し直す。context は一覧・状態には載せない', retriedRow?.task === 'agy-retry-origin' && retriedRow.result.includes('CTX-RETRY-7')
      && (await c.cmd('agentTasks')).every(x => !('context' in x)), retriedRow?.result);
    const parentText = JSON.stringify((await c.cmd('loadSession', { sessionId: sid })).messages ?? []);
    t.ok('やり直したタスクの完了通知には、人がやり直したことを添える', parentText.includes(`${origin.data.taskId} を別の委譲先でやり直した`), retriedRow?.notification);
    // 動いている元のタスク: 止めるかどうかを選ばせる
    const slow = await call(null, { kind: 'trivial', backend: 'fake', task: 'slow' });
    t.ok('（準備）止まらない子を固定で作る', Boolean(slow.data?.taskId), slow.text.slice(0, 200));
    for (let i = 0; i < 200 && (await c.cmd('agentTasks')).find(x => x.taskId === slow.data.taskId)?.status !== 'running'; i++) await sleep(50);
    await c.cmd('retryAgentTask', { taskId: slow.data.taskId, candidate: 'antigravity:gemini-3.8-pro-high', approved: true })
      .then(() => t.ok('動いている元のタスクは、止めるかどうかを選ばないと断る', false), e => t.ok('動いている元のタスクは、止めるかどうかを選ばないと断る', /止める/.test(e.message), e.message));
    const stopped = await c.cmd('retryAgentTask', { taskId: slow.data.taskId, candidate: 'antigravity:gemini-3.8-pro-high', approved: true, stop: true });
    const slowRow = (await c.cmd('agentTasks')).find(x => x.taskId === slow.data.taskId);
    t.ok('stop なら元のタスクを止めてからやり直す', stopped.task?.routing?.retry?.of === slow.data.taskId && ['cancelling', 'cancelled'].includes(slowRow.status), slowRow.status);
    await c.cmd('setDelegationRouting', { settings: { tiers: null } });

    // ---- 全部だめ・無効
    await c.cmd('setDelegationRouting', { settings: { avoidPercent: 0 } }).then(() => t.ok('不正な設定は断る', false), e => t.ok('不正な設定は断る', /avoidPercent/.test(e.message), e.message));
    state = await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['claude:haiku'], t2: ['claude:sonnet'], t3: ['codex:gpt-6-sol'], t4: ['claude:opus'] } } });
    t.ok('設定は prefs に重ねて保存し、既定で補う', state.settings.tiers.t1.join() === 'claude:haiku' && state.settings.tiers.t4.join() === 'claude:opus' && state.settings.avoidPercent === 80 && !Object.hasOwn(state.settings.tiers, 'tv'));
    const none = await call(sid, { kind: 'trivial', task: 'agy-none' });
    t.ok('全部の候補がだめならエラー（線と飛ばした候補の理由つき）', none.isError && none.text.includes('線 80%')
      && none.text.includes('claude:haiku (t1): unavailable') && none.text.includes('claude:opus (t4): unavailable') && none.text.includes('自動選択で利用できる委譲先がありません'), none.text);
    state = await c.cmd('setDelegationRouting', { settings: { tiers: null, enabled: false } });
    t.ok('null の項目は既定に戻す', state.settings.tiers.t1.join() === 'antigravity:,claude:' && state.settings.enabled === false);
    const off = await call(sid, { kind: 'trivial', task: 'agy-off' });
    t.ok('無効なら backend を求める', off.isError && off.text.includes('backend'));
    // account だけ書いた依頼にも同じ文で backend を求める（「自動で選ばせるなら account を省いて」とは返さない。Issue #29）
    const offAccount = await call(sid, { kind: 'trivial', task: 'agy-off', account: 'login' });
    t.ok('無効なら、account だけ書いた依頼にも backend を求める（自動の選択は勧めない）', offAccount.isError && offAccount.text === off.text, offAccount.text);
    const offModel = await call(sid, { kind: 'trivial', task: 'agy-off', model: 'gemini-4-neon-high' });
    t.ok('無効なら、model だけ書いた依頼にも backend を求める', offModel.isError && offModel.text === off.text, offModel.text);
    const prefs = JSON.parse(await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8'));
    t.ok('prefs.json には変えた項目だけ', JSON.stringify(prefs.delegationRouting) === '{"enabled":false}', JSON.stringify(prefs.delegationRouting));
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });

    // ---- キーを消す・どこにも残さない
    await c.cmd('deleteApiKey', { id: added.id });
    state = await c.cmd('delegationRouting');
    const before = jevCalls.length;
    const gone = await call(sid, { kind: 'trivial', task: 'agy-after-delete' });
    t.ok('キーを消せば送らない', state.key.hasKey === false && gone.data?.routing?.fallback === 'no_key' && jevCalls.length === before);
    const files = [JSON.stringify(readAgentTasks(scratch)), JSON.stringify(readSessions(scratch)), await fs.readFile(path.join(scratch, 'prefs.json'), 'utf8').catch(() => '')];
    t.ok('キーをタスク・会話の記録・設定に書かない', files.every(f => !f.includes(KEY)) && files[0].includes('"routing"'));
    t.ok('キーをサーバーのログに出さない', !server.tail(200).includes(KEY));

    // ---- 上限で止まった子の枠（Issue #121）。依頼元が登録した Claude のアカウントの会話でも、アカウントを持たない agy の子が
    // 止まった枠を、使用量に出る時刻まで自動の振り分けが飛ばす。対照はログイン中のアカウントの会話
    const settle = async (taskId, status = 'failed') => {
      let got;
      for (let i = 0; i < 1200 && !(got?.status === status && got.notification === 'sent'); i++) { got = (await c.cmd('agentTasks')).find(x => x.taskId === taskId); await sleep(50); }
      return got;
    };
    // providerUsage の held は、枠の記録が出るまで上限付きで読み直す。読み直しても出なければ、今までどおり判定が落ちる
    const waitHeld = async predicate => {
      let held = [];
      for (let i = 0; i < 200; i++) {
        held = (await c.cmd('providerUsage', { backend: 'antigravity' })).held ?? [];
        if (predicate(held)) break;
        await sleep(50);
      }
      return held;
    };
    const parentOn = async account => {
      const id = (await c.cmd('newSession', { backend: 'fake', cwd: ROOT })).sessionId;
      await c.cmd('setTurnSettings', { sessionId: id, account });
      return id;
    };
    const registered = await seedClaudeAccount(scratch, 'routing');
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-pro-high'], t2: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-lite-high'] } } });
    await c.cmd('delegationRouting', { refresh: true });
    const owner = await parentOn(registered);
    const limited = await call(owner, { kind: 'trivial', task: 'limit-no-reply' });
    t.ok('（準備）登録した Claude のアカウントの会話から、自動で agy に任せる', limited.data?.routing?.target?.model === 'gemini-4-neon-high'
      && (await c.cmd('listSessions')).find(s => s.id === owner)?.claudeAccount === registered, limited.text.slice(0, 300));
    const stoppedRow = await settle(limited.data?.taskId);
    // flash から同じ子のまま pro に切り替える。pro も上限で断る。偽の agy の Claude と GPT の枠は 5 時間が 100% だが、
    // 使用率では先回りして外さないので、段の外の（t2 の）gemini-3.8-lite-high にも切り替え、そこも断られて止まる枠は 3 つになる
    t.ok('agy の子は Claude のアカウントの id を継がず（ログイン中の agy で走り）、上限で止まる',
      stoppedRow?.status === 'failed' && stoppedRow.limit?.backend === 'antigravity' && (await c.cmd('listSessions')).find(s => s.id === limited.data.sessionId)?.claudeAccount === '',
      JSON.stringify(stoppedRow?.limit ?? stoppedRow?.status));
    t.ok('止まった枠の記録に、依頼元の Claude のアカウントの id を載せない（agy は自分の台帳のアカウント。登録が無ければログイン中）', stoppedRow?.limit && !JSON.stringify(stoppedRow.limit).includes(registered) && !stoppedRow.routing?.target?.account, JSON.stringify(stoppedRow?.limit));
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-pro-high', 'antigravity:gemini-3.8-mini-high'], t2: ['antigravity:gemini-4-neon-high', 'antigravity:gemini-3.8-lite-high'] } } });
    const after = await call(owner, { kind: 'trivial', task: 'agy-after-limit' });
    const afterSaved = (await c.cmd('agentTasks')).find(x => x.taskId === after.data?.taskId);
    const afterSkipped = afterSaved?.routing?.skipped ?? [];
    const skippedFlash = afterSkipped.find(s => s.candidate === 'antigravity:gemini-4-neon-high');
    const skippedHeld = afterSkipped.find(s => s.candidate === 'antigravity:gemini-3.8-pro-high');
    t.ok('次の自動の振り分けは、止まった枠を recently_limited で飛ばして次の候補を選ぶ',
      !after.isError && after.data.routing.target.model === 'gemini-3.8-mini-high' && !('skipped' in after.data.routing)
      && (after.data.routing.skippedReasons ?? []).includes('recently_limited') && skippedFlash?.reason === 'recently_limited', after.text.slice(0, 600));
    // 振り分けを確かめるために選ばれた子は先に終わらせる。同じ枠で後から上限が記録されたあとに成功が返ると、通った枠として記録を消す（順序の競り合いにしない）
    const afterDone = await settle(after.data?.taskId, 'completed');
    t.ok('（準備）次の候補へ振り分けた子は完了する', afterDone?.status === 'completed', JSON.stringify({ status: afterDone?.status, error: afterDone?.error }));
    const heldAgy = await waitHeld(held => held.length === 3);
    const heldUntil = heldAgy.find(x => x.model === 'gemini-3.8-pro-high')?.until;
    t.ok('使用量で止まっている枠の時刻と、振り分けで飛ばした until が一致する', Boolean(heldUntil) && skippedHeld?.until === heldUntil,
      JSON.stringify({ heldUntil, skippedUntil: skippedHeld?.until }));
    t.ok('実際に断られた枠だけが止まる（5 時間が 100% でも断られるまでは枠を止めない。止まるのは 3 つ）', heldAgy.length === 3
      && heldAgy.every(x => x.reason === 'recently_limited'), JSON.stringify(heldAgy));
    t.ok('使用量（providerUsage の held）の agy の行に、継いだ Claude のアカウントを載せない',
      heldAgy.some(x => x.model === 'gemini-4-neon-high' && x.reason === 'recently_limited') && !JSON.stringify(heldAgy).includes(registered), JSON.stringify(heldAgy));
    const usageFrom = c.mark();
    await turnOn(owner, prompt('pleiad_usage', { backend: 'antigravity' }));
    const usageText = (await c.waitFor(e => e.type === 'tool.result' && e.sessionId === owner, { from: usageFrom, ms: 60000 })).text;
    const plyHeld = JSON.parse(usageText).backends[0].held ?? [];
    t.ok('pleiad_usage の agy の行にも、継いだ Claude のアカウントを載せない', plyHeld.some(x => x.model === 'gemini-4-neon-high') && !usageText.includes(registered), usageText.slice(0, 600));

    // 対照: ログイン中のアカウント（claudeAccount が空）の会話。別のモデルの枠で同じことをする
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-3.8-mini-high'], t2: ['antigravity:gemini-3.8-mini-high'] } } });
    const loginOwner = await parentOn('');
    const loginStopped = await call(loginOwner, { kind: 'trivial', task: 'limit-no-reply' });
    const loginRow = await settle(loginStopped.data?.taskId);
    t.ok('（対照）ログイン中のアカウントの会話から任せた agy の子も上限で止まる', loginStopped.data?.routing?.target?.model === 'gemini-3.8-mini-high'
      && (await c.cmd('listSessions')).find(s => s.id === loginOwner)?.claudeAccount === '' && loginRow?.status === 'failed' && loginRow.limit?.model === 'gemini-3.8-mini-high', JSON.stringify(loginRow?.limit ?? loginStopped.text.slice(0, 300)));
    const loginHeldUntil = (await waitHeld(held => held.some(x => x.model === loginRow?.limit?.model && x.reason === 'recently_limited'))).find(x => x.model === loginRow?.limit?.model)?.until;
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-3.8-mini-high', 'antigravity:gemini-3.8-nano-high'], t2: ['antigravity:gemini-3.8-mini-high', 'antigravity:gemini-3.8-nano-high'] } } });
    const loginAfter = await call(loginOwner, { kind: 'trivial', task: 'agy-after-limit' });
    const loginAfterSaved = (await c.cmd('agentTasks')).find(x => x.taskId === loginAfter.data?.taskId);
    // 次の候補（nano-high）が使えれば選ばれ、使えなければ全部だめのエラーになる。どちらでも止まった枠（mini-high）は飛ばす
    const loginUntil = loginAfterSaved?.routing?.skipped?.find(s => s.candidate === 'antigravity:gemini-3.8-mini-high' && s.reason === 'recently_limited')?.until
      ?? /^- antigravity:gemini-3\.8-mini-high \(t\d\): recently_limited until (\S+)$/m.exec(loginAfter.text ?? '')?.[1];
    t.ok('（対照）ログイン中のアカウントの会話でも、使用量で止まっている枠の時刻まで候補から外す',
      loginAfter.data?.routing?.target?.model === 'gemini-3.8-nano-high' && Boolean(loginHeldUntil) && loginUntil === loginHeldUntil, JSON.stringify({ loginUntil, loginHeldUntil, text: loginAfter.text?.slice(0, 600) }));
    // こちらも、同じ枠（nano-high）を固定で試す前に終わらせる（後から返った成功が上限の記録を消さないように）
    const loginAfterDone = await settle(loginAfter.data?.taskId, 'completed');
    t.ok('（対照）次の候補へ振り分けた子は完了する', loginAfterDone?.status === 'completed', JSON.stringify({ status: loginAfterDone?.status, error: loginAfterDone?.error }));
    // 自動の振り分けが無効でも、固定した委譲先で上限に達したことを知らせる
    await c.cmd('setDelegationRouting', { settings: { enabled: false } });
    const offOwner = await parentOn('');
    const offStopped = await call(offOwner, { kind: 'trivial', backend: 'antigravity', model: 'gemini-3.8-nano-high', task: 'limit-no-reply' });
    const offRow = await settle(offStopped.data?.taskId);
    const offNotice = (await c.cmd('loadSession', { sessionId: offOwner })).messages.filter(m => m.internalTaskNotice).map(m => m.text).join('\n');
    const offHeld = await waitHeld(held => held.some(x => x.model === offRow?.limit?.model && x.reason === 'recently_limited'));
    t.ok('（準備）無効の設定で backend を書いて任せた agy の子が上限で止まり、枠が止まっている', offRow?.status === 'failed' && offRow.limit?.backend === 'antigravity'
      && offHeld.some(x => x.model === offRow.limit.model && x.reason === 'recently_limited'), JSON.stringify({ limit: offRow?.limit ?? offStopped.text.slice(0, 300), offHeld }));
    t.ok('無効のときの完了の通知は、上限で止まったことだけを言い、backend を省いた依頼の話をしない', /使用量の上限で止まりました|Stopped at a usage limit/.test(offNotice)
      && !/backend を省いた pleiad_delegate|pleiad_delegate without backend/.test(offNotice), offNotice.slice(0, 600));
    await c.cmd('setDelegationRouting', { settings: { enabled: null } });
    // 後片付け: 走っている子を止める
    for (const task of await c.cmd('agentTasks')) if (['queued', 'running'].includes(task.status)) await c.cmd('cancelAgentTask', { taskId: task.taskId }).catch(() => {});
  } finally {
    c.close(); await server.stop();
    jev.closeAllConnections?.(); await new Promise(r => jev.close(r));
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
