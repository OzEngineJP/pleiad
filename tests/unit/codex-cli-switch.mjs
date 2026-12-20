// 動いている Codex の app-server と自動で選んだ版の比べ（更新の判定）、モデルを断られた後のやり直し（切り替えの頼み）、
// 失敗したままの発言が履歴で二重にならないこと。実際の codex は起動しない（版は身代わり・app-server は rpc の差し替え）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backend, threadToMessages, createCodexBackend } from '../../core/backends/codex.mjs';
import { rpc } from '../../core/backends/codex-rpc.mjs';

export const name = 'codex-cli-switch';
export const title = 'Codex の切り替え: 更新の判定は 1 回で済み堂々めぐりしない・探索は比べる相手が居るときだけ・モデルを断られたら保留の流れで切り替えて 1 回だけやり直す';

const win = process.platform === 'win32';
const exeName = win ? 'codex.exe' : 'codex';

export default async function (t) {
  const sel = backend.cliSelection;
  const info = (version) => ({ automatic: version ? { path: 'x', version } : { path: 'x', version: null }, effective: null });
  const state = (rows, version) => sel.executableState({ info: info(version), rows });

  // ---- 1. 判定（探索の結果と動いている版は呼ぶ側が渡す。ここでは探索しない）
  t.ok('更新あり: 自動の版で動いている app-server より、自動で選んだ版が新しい', (await state([{ executable: { automatic: true, version: '0.170.0' } }], '0.177.3')).updateAvailable === true);
  t.ok('更新なし: 一番新しい版で動いている（起こし直した後に、もう一度は起こし直さない）', (await state([{ executable: { automatic: true, version: '0.177.3' } }], '0.177.3')).updateAvailable === false);
  t.ok('更新なし: 手で選んだ実行ファイルで動いている app-server は対象にしない', (await state([{ executable: { automatic: false, version: '0.170.0' } }], '0.177.3')).updateAvailable === false);
  t.ok('更新あり（1 回だけ）: 札に版の無い app-server（前の版の Pleiad が起こしたもの）', (await state([{ executable: null }], '0.177.3')).updateAvailable === true);
  t.ok('更新なし: 起こし直した後は版が分かるので、札に版の無い分は無くなる', (await state([{ executable: { automatic: true, version: '0.177.3' } }], '0.177.3')).unknown === false);
  t.ok('更新なし: 自動で選んだ版が読めないときは、起こし直しを繰り返さない', (await state([{ executable: null }], null)).updateAvailable === false);
  t.ok('更新なし: 動いている app-server が無い', (await state([], '0.177.3')).updateAvailable === false);

  // ---- 2. ターンの前の判定は、比べる相手が居るときだけ候補を探索する
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-codex-switch-'));
  const originals = { proc: rpc.proc, executableInfo: rpc.executableInfo, request: rpc.request, attach: rpc.attach, claimOrphan: rpc.claimOrphan, adopt: rpc.adopt, updateCheck: sel.updateCheck };
  try {
    const home = path.join(root, 'home');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, exeName), '');
    if (!win) fs.chmodSync(path.join(bin, exeName), 0o755);
    let probes = 0;
    const options = (n) => ({ env: { PATH: bin, HOME: home, USERPROFILE: home, PLEIAD_DATA: path.join(root, 'data') }, home, cacheDir: path.join(root, `cache-${n}`), log: () => {},
      probeVersion: () => { probes++; return { ok: true, output: 'codex-cli 0.177.3\n' }; } });

    const replacement = path.join(bin, exeName);
    const gonePath = path.join(root, 'gone', exeName);
    const goneInfo = { automatic: { path: replacement, version: '0.177.3' }, effective: { path: replacement, version: '0.177.3' } };
    let goneState = await sel.executableState({ info: goneInfo, rows: [{ executable: { path: gonePath, automatic: true, version: '0.177.3' } }] });
    t.ok('実行ファイルが消えた app-server: 版が同じでも起こし直す', goneState.updateAvailable === true && goneState.gone === true, JSON.stringify(goneState));
    goneState = await sel.executableState({ info: goneInfo, rows: [{ executable: { path: gonePath, automatic: false, version: '0.177.3' } }] });
    t.ok('実行ファイルが消えた app-server: 手で選んだ実行ファイルでも起こし直す', goneState.updateAvailable === true && goneState.gone === true, JSON.stringify(goneState));
    const presentState = await sel.executableState({ info: goneInfo, rows: [{ executable: { path: replacement, automatic: true, version: '0.177.3' } }] });
    t.ok('実行ファイルがある: 今までどおり同じ版なら起こし直さない', presentState.updateAvailable === false && presentState.gone !== true, JSON.stringify(presentState));

    rpc.proc = null;
    let check = await sel.updateCheck(options(1));
    t.ok('動いている app-server が無いとき: 候補を探索しない（版を読みに行かない）', check.updateAvailable === false && probes === 0, `probes=${probes}`);

    rpc.proc = {};
    rpc.executableInfo = () => ({ automatic: false, version: '0.170.0' });
    check = await sel.updateCheck(options(2));
    t.ok('手で選んだ実行ファイルの app-server だけのとき: 候補を探索しない', check.updateAvailable === false && probes === 0, `probes=${probes}`);

    rpc.executableInfo = () => ({ automatic: true, version: '0.170.0' });
    check = await sel.updateCheck(options(3));
    t.ok('自動で選んだ実行ファイルの app-server が居るとき: 探索して、新しい版があれば更新あり', check.updateAvailable === true && probes === 1, `probes=${probes} ${JSON.stringify(check)}`);

    rpc.executableInfo = () => ({ automatic: true, version: '0.177.3' });
    check = await sel.updateCheck(options(3));
    t.ok('同じ版で動いている: 更新なし（版の読み取りは覚えていて、もう走らせない）', check.updateAvailable === false && probes === 1, `probes=${probes}`);

    rpc.executableInfo = () => ({ automatic: false, version: '0.170.0', path: gonePath });
    const beforeGoneProbe = probes;
    check = await sel.updateCheck(options(4));
    t.ok('手で選んだ実行ファイルでもパスが消えていれば: 探索して起こし直す', check.updateAvailable === true && check.gone === true && probes === beforeGoneProbe + 1, `probes=${probes} ${JSON.stringify(check)}`);

    // 起こし直し先が起動できないとき（環境変数の指定の実体が消えている・パスがディスクに無い）は、動いている app-server を止めない
    const missingEnvInfo = { automatic: goneInfo.automatic, effective: { path: 'codex', version: null, prerelease: false, missing: true } };
    const absentInfo = { automatic: goneInfo.automatic, effective: { path: path.join(root, 'absent', exeName), version: null, prerelease: false } };
    const goneRows = [{ executable: { path: gonePath, automatic: true, version: '0.177.3' } }];
    const missingEnvState = await sel.executableState({ info: missingEnvInfo, rows: goneRows });
    const absentState = await sel.executableState({ info: absentInfo, rows: goneRows });
    const absentAutomaticState = await sel.executableState({ info: { automatic: absentInfo.effective, effective: null }, rows: goneRows });
    t.ok('起こし直し先が missing: true（環境変数の指定が消えている）: gone にしない', missingEnvState.gone !== true && missingEnvState.updateAvailable === false, JSON.stringify(missingEnvState));
    t.ok('起こし直し先のパスがディスクに無い: gone にしない（自動の側も同じ）', absentState.gone !== true && absentAutomaticState.gone !== true, JSON.stringify({ absentState, absentAutomaticState }));
    const envMissing = { ...options(4), env: { ...options(4).env, PLEIAD_CODEX_BIN: 'no-such-codex-for-test' } };
    t.ok('環境変数の指定の実体が消えているとき: updateCheck も goneCheck も起こし直しを求めない',
      (await sel.updateCheck(envMissing)).updateAvailable === false && (await sel.goneCheck(envMissing)).updateAvailable === false);

    // 保留（upgrade: true）が残っている間の確かめ（goneCheck）: 消えたか、だけ。版の探索もモデル一覧の取り直しの印も持たない
    const probesBeforeGoneCheck = probes;
    const savedRequest = rpc.request;
    let modelReads = 0;
    const modelRow = { id: 'm1', model: 'm1', displayName: 'm1', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' };
    rpc.request = async (method) => {
      if (method === 'config/read') return { config: {} };
      if (method === 'model/list') { modelReads++; return { data: [modelRow] }; }
      throw new Error(`unexpected RPC: ${method}`);
    };
    const savedStopForGone = rpc.stop;
    try {
      rpc.stop = async () => {};
      await backend.restartExecutable(); // 覚えたモデル一覧を捨てて、数え直す
      await backend.models(process.cwd());
      const cachedReads = modelReads;
      t.ok('goneCheck の前: モデル一覧を共有の app-server から 1 回読んで覚える', cachedReads === 1, String(cachedReads));
      check = await sel.goneCheck(options(4));
      t.ok('goneCheck: 消えていて起こし直し先があれば gone', check.updateAvailable === true && check.gone === true, JSON.stringify(check));
      // preferFreshModels が呼ばれていれば、一覧は捨てられ、専用の app-server（この試験には無い）から取り直す
      const afterGone = await backend.models(process.cwd());
      t.ok('goneCheck: 覚えたモデル一覧を捨てない（preferFreshModels を呼ばない）', modelReads === cachedReads && Boolean(afterGone.m1), `${cachedReads} -> ${modelReads} ${Object.keys(afterGone)}`);
      t.ok('goneCheck: 覚えた版を使い、版の読み取りを走らせない', probes === probesBeforeGoneCheck, `${probesBeforeGoneCheck} -> ${probes}`);
      rpc.executableInfo = () => ({ automatic: true, version: '0.170.0', path: replacement });
      t.ok('goneCheck: 実行ファイルがあれば何も求めない（版が古いだけでは求めない）', (await sel.goneCheck(options(4))).updateAvailable === false);
    } finally {
      rpc.request = savedRequest;
      rpc.stop = savedStopForGone;
    }

    // ---- 3. モデルを断られた後のやり直し: 切り替えは server の頼み（switchExecutable）に任せ、済んだときだけ同じスレッドで 1 回だけやり直す
    const refusal = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.";
    let handlers = null;
    let started = 0;
    let turns = 0;
    const resumed = [];
    rpc.attach = (_id, h) => { handlers = h; return () => {}; };
    rpc.claimOrphan = (h) => { handlers = h; return () => {}; };
    rpc.adopt = (_id, h) => { handlers = h; return () => {}; };
    rpc.request = async (method, params) => {
      if (method === 'config/read') return { config: { model: 'gpt-6.3-astra' } };
      if (method === 'model/list') return { data: [] };
      if (method === 'thread/start') { started++; return { thread: { id: `thread-${started}` }, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }; }
      if (method === 'thread/resume') { resumed.push(params.threadId); return { thread: { id: params.threadId }, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }; }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' };
      if (method !== 'turn/start') throw new Error(`unexpected RPC: ${method}`);
      turns++;
      lastTurnParams = params;
      const h = handlers;
      const failing = turns === 1 || sticky;
      queueMicrotask(() => h.onNotification('turn/completed', { turn: { id: `turn-${turns}`, status: failing ? 'failed' : 'completed', ...(failing ? { error: { message: refusal } } : {}) } }));
      return { turn: { id: `turn-${turns}` } };
    };
    let sticky = false;
    let lastTurnParams = null;
    const run =async (extra) => {
      const events = [];
      await backend.runTurn({ mode: 'ask', cwd: process.cwd(), prompt: 'hello', emit: (e) => events.push(e), askPermission: async () => ({ allow: true }), ...extra });
      return events.filter((e) => e.type === 'turnResult');
    };
    sel.updateCheck = async () => ({ updateAvailable: true });

    let asked = 0;
    let results = await run({ switchExecutable: async () => { asked++; return true; } });
    t.ok('切り替えが済んだら、同じスレッドの続きとして 1 回だけやり直す（新しいスレッドを作らない）',
      asked === 1 && turns === 2 && started === 1 && resumed.length === 1 && resumed[0] === 'thread-1' && results.length === 1 && results[0].outcome === 'ok', JSON.stringify({ asked, turns, started, resumed, results }));

    turns = 0; started = 0; resumed.length = 0; asked = 0;
    results = await run({ switchExecutable: async () => { asked++; return false; } });
    t.ok('ほかの会話が走っていて保留になったら（false）、やり直さず案内つきのエラーだけを出す',
      asked === 1 && turns === 1 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model' && results[0].error.includes(refusal), JSON.stringify({ asked, turns, results }));

    turns = 0; started = 0; resumed.length = 0; asked = 0;
    sticky = true;
    results = await run({ switchExecutable: async () => { asked++; return true; } });
    t.ok('やり直しでもう一度断られたら、もう切り替えを頼まず（1 回だけ）エラーを出す',
      asked === 1 && turns === 2 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model', JSON.stringify({ asked, turns, results }));
    sticky = false;

    turns = 0; started = 0; resumed.length = 0;
    results = await run({});
    t.ok('切り替えの口が無い呼び出し（server を通らない）は、切り替えずにエラーだけを出す', turns === 1 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model', JSON.stringify({ turns, results }));

    // 引数だった値（model）を本体が書き換える: 接続先の主モデルで走る（再代入できないと最初のターンが落ちる）
    turns = 1;   // 1 本目だけが断られる試験の道具。2 本目は通る
    results = await run({ endpoint: { id: 'ep-test', name: 'fake', baseUrl: 'http://127.0.0.1:9/v1', authMode: 'bearer', key: 'sk-compat-' + 'x'.repeat(24), roles: { main: 'vendor/fake-large' } } });
    t.ok('接続先の会話: model を省くと接続先の主モデルで走る（引数の再代入が通る）', results.length === 1 && results[0].outcome === 'ok' && lastTurnParams?.model === 'vendor/fake-large', JSON.stringify({ results, model: lastTurnParams?.model }));

    sel.updateCheck = async () => ({ updateAvailable: false });
    turns = 0; asked = 0;
    results = await run({ switchExecutable: async () => { asked++; return true; } });
    t.ok('より新しい版が無いときは、切り替えを頼まずエラーだけを出す', asked === 0 && turns === 1 && results[0].outcome === 'error', JSON.stringify({ asked, turns, results }));
  } finally {
    Object.assign(rpc, { proc: originals.proc, executableInfo: originals.executableInfo, request: originals.request, attach: originals.attach, claimOrphan: originals.claimOrphan, adopt: originals.adopt });
    sel.updateCheck = originals.updateCheck;
    fs.rmSync(root, { recursive: true, force: true });
  }

  // ---- 5. 保持役に残った古い版の共有 app-server: ターンを待たずに判定でき、モデルの一覧は新しい版から取り直す
  // 共有の app-server がつながった（保持役から付け直した古い版を含む）知らせ: server はこれで暇なら切り替える（codexCliTurnFinished と同じ保留の流れ）
  let started = 0;
  const off = sel.onExecutableStart(() => { started++; });
  for (const fn of [...rpc.starts]) fn(null);
  t.ok('共有の app-server がつながったら、実行ファイルの開始の知らせが 1 回届く', started === 1, String(started));
  off();
  for (const fn of [...rpc.starts]) fn(null);
  t.ok('外した後は届かない', started === 1, String(started));

  // 札に版の無い古い共有の app-server（beta.9 が起こしたもの）は、ターンが無くても「更新あり」と判定できる
  const stale = await state([{ executable: null }], '0.177.3');
  t.ok('札に cli が無い共有の app-server は、新しい版が見つかれば更新あり（ターンの有無に依らない）', stale.updateAvailable === true && stale.unknown === true);

  // 更新ありと分かったら、設定のモデルの一覧は古い版の共有 app-server ではなく、専用の（新しい版の）プロセスから引く。切り替えを待つ間もこの見え方
  let freshReads = 0;
  let sharedReads = 0;
  const row = (id) => ({ id, model: id, displayName: id, hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' });
  const shared = Object.assign(Object.create(rpc), {
    request: async (method) => { if (method === 'config/read') return { config: {} }; sharedReads++; return { data: [row('old-model')] }; }, stop: async () => {} });
  const isolated = createCodexBackend({ rpc: shared, modelRpc: () => ({ request: async () => { freshReads++; return { data: [row('gpt-6.3-astra')] }; }, stop: async () => {} }) });
  const ids = (models) => Object.keys(models).filter(Boolean).join(',');
  t.ok('更新の判定の前: 共有の app-server（古い版）から読む', ids(await isolated.backend.models(process.cwd())) === 'old-model' && sharedReads === 1 && freshReads === 0);
  isolated.preferFreshModels();
  t.ok('更新ありの判定の後: 覚えた一覧が TTL 内でも、新しい版の専用プロセスから取り直す', ids(await isolated.backend.models(process.cwd())) === 'gpt-6.3-astra' && freshReads === 1 && sharedReads === 1);
  isolated.forgetModels();
  isolated.preferFreshModels();
  await isolated.backend.models(process.cwd());
  await isolated.backend.models(process.cwd());
  t.ok('取り直した後は覚える（毎回専用プロセスを起こさない）', freshReads === 2, String(freshReads));

  // 古い共有 app-server へ送っておいた引きがまだ返らないうちに更新ありと分かったら、その古い一覧は覚えない（TTL の間ずっと古いままになる）
  let releaseStale;
  const staleGate = new Promise((resolve) => { releaseStale = resolve; });
  let staleSent = 0;
  let freshAfter = 0;
  const shared2 = Object.assign(Object.create(rpc), {
    request: async (method) => { if (method === 'config/read') return { config: {} }; staleSent++; await staleGate; return { data: [row('old-model')] }; }, stop: async () => {} });
  const racing = createCodexBackend({ rpc: shared2, modelRpc: () => ({ request: async () => { freshAfter++; return { data: [row('gpt-6.3-astra')] }; }, stop: async () => {} }) });
  const inFlight = racing.backend.models(process.cwd());
  await new Promise((resolve) => setTimeout(resolve, 20));
  racing.preferFreshModels();
  releaseStale();
  await inFlight;
  t.ok('更新ありの判定の前に送った古い引きの結果は、覚えない（次は新しい版の専用プロセスから引く）',
    staleSent === 1 && ids(await racing.backend.models(process.cwd())) === 'gpt-6.3-astra' && freshAfter === 1 && staleSent === 1, JSON.stringify({ staleSent, freshAfter }));
  t.ok('取り直した後は覚える', ids(await racing.backend.models(process.cwd())) === 'gpt-6.3-astra' && freshAfter === 1, String(freshAfter));

  // 自動の更新は、依頼が走っている間は busy で保留になり、はけたら（会話が無くても）切り替えてよい状態に戻る（server が一定の間をおいて確かめ直す）
  rpc.pending.set('__test__', {});
  t.ok('走っている依頼があるとき: busy', await sel.busy() === true);
  rpc.pending.delete('__test__');
  t.ok('依頼がはけたら: busy でない', await sel.busy() === false);

  // 切り替え（restartExecutable）が途中で失敗しても、覚えた一覧は捨てる（古い版の一覧を残さない）
  const savedStop = rpc.stop;
  const savedRequest = rpc.request;
  let listReads = 0;
  rpc.request = async (method) => { if (method === 'model/list') { listReads++; return { data: [] }; } throw new Error(`unexpected RPC: ${method}`); };
  try {
    await backend.models(process.cwd());
    const before = listReads;
    rpc.stop = async () => { throw new Error('stop failed'); };
    await backend.restartExecutable().catch(() => {});
    await backend.models(process.cwd());
    t.ok('切り替えで app-server を止めるのに失敗しても、モデルの一覧は取り直す', listReads === before + 1, `${before} -> ${listReads}`);
  } finally {
    rpc.stop = savedStop;
    rpc.request = savedRequest;
  }

  // ---- 4. 断られた turn（発言だけが残る）の直後に同じ発言のやり直しがあれば、履歴で二重にならない
  const user = (id, text) => ({ type: 'userMessage', id, content: [{ type: 'text', text }] });
  const agent = (id, text) => ({ type: 'agentMessage', id, text });
  const texts = (thread) => threadToMessages(thread).map((m) => `${m.role}:${m.text}`);
  let list = texts({ turns: [
    { id: 't1', status: 'failed', items: [user('u1', 'hello')] },
    { id: 't2', status: 'completed', items: [user('u2', 'hello'), agent('a1', 'hi')] },
  ] });
  t.ok('履歴: 断られて発言だけが残った turn は、同じ発言のやり直しの前では 1 つにする', JSON.stringify(list) === JSON.stringify(['user:hello', 'assistant:hi']), JSON.stringify(list));
  list = texts({ turns: [
    { id: 't1', status: 'failed', items: [user('u1', 'hello')] },
    { id: 't2', status: 'completed', items: [user('u2', 'other'), agent('a1', 'hi')] },
  ] });
  t.ok('履歴: 次の発言が違うなら、失敗した発言は残す', list.length === 3, JSON.stringify(list));
  list = texts({ turns: [
    { id: 't1', status: 'failed', items: [user('u1', 'hello'), agent('a0', 'partial')] },
    { id: 't2', status: 'completed', items: [user('u2', 'hello'), agent('a1', 'hi')] },
  ] });
  t.ok('履歴: 出力のある失敗した turn は残す', list.length === 4, JSON.stringify(list));
  list = texts({ turns: [
    { id: 't1', status: 'completed', items: [user('u1', 'hello'), agent('a0', 'ok')] },
    { id: 't2', status: 'completed', items: [user('u2', 'hello'), agent('a1', 'again')] },
  ] });
  t.ok('履歴: 成功した turn は同じ発言でも残す', list.length === 4, JSON.stringify(list));
}
