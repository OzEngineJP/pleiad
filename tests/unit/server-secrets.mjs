// 秘密情報と変数をサーバー越しに（fake バックエンド。LLM は呼ばない）:
//   - 画面（人）の操作: secrets.save・secrets.list・secrets.import。一覧・返り・イベントに秘密の値が出ない
//   - ターンのシェルへ渡す: 開始時と途中の保存・削除で渡し直し、一覧の文は名前だけ。エージェントが値を表示しても、画面へ出る前に伏せる（履歴の読み直しも）
//   - 入力欄の `!` の行にも同じ値が渡り、出力の秘密の値は伏せる
//   - AI の操作（pleiad_control）: 一覧は値なし・変数は書ける・人の操作（secrets.save）は見えない・AI が作った値は承認カード・入力のカード（secrets.request）
//   - アカウントの層: 人は作れる・消せる。AI の消す・使い道・変数・隠す名前の作成は承認カードを出さずに断り、返りに値は無い
//   - 入力のカード: 待たずに返る → カード（値は載せない）→ 人が保存 → 項目ができ、保存した名前だけが会話へ届く。カードの「許可」では保存にならない
//   - サイトでの入力（core/secret-fill.mjs）: origin が合うときだけ Input.insertText で入れる。返りに値は無い
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { hostShell } from '../../core/host-shell.mjs';
import { createSecretFill } from '../../core/secret-fill.mjs';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';

export const name = 'server-secrets';
export const title = '秘密情報と変数をサーバー越しに: 操作と権限・ターンのシェルへ渡す・画面へ出る前に伏せる・`!` の行・入力のカード・サイトでの入力';

const TOKEN = 'tok-' + 'q'.repeat(28);
const rejects = async (p) => { try { await p; return null; } catch (e) { return e; } };

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-secrets-srv-')));
  const repo = path.join(scratch, 'repo');
  await fs.mkdir(repo, { recursive: true });
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  const c = await open({ port: server.port, token: server.token });
  const raw = [];
  c.ws.on('message', (data) => raw.push(data.toString()));
  const invoke = (op, args = {}) => c.cmd('invoke', { op, args });
  const control = (op, args = {}) => `control:${JSON.stringify({ name: 'call_op', arguments: { op, args } })}`;
  const toolText = (r) => r.events.filter((e) => e.type === 'tool.result').map((e) => e.text).join('\n');
  try {
    // ---- 画面（人）の操作
    const v = await invoke('secrets.save', { kind: 'var', label: 'NODE_ENV', value: 'development', env: { name: 'NODE_ENV', scope: 'all' } });
    const s = await invoke('secrets.save', { kind: 'secret', label: 'API_TOKEN', value: TOKEN, env: { name: 'API_TOKEN', scope: { folders: [repo] } }, note: '試験用' });
    const listed = await invoke('secrets.list');
    t.ok('secrets.save: 登録すると id を返し、一覧（画面）は変数の値だけを持つ（秘密の値は無い）', /^sec-/.test(v.id) && /^sec-/.test(s.id)
      && listed.items.length === 2 && listed.items.find((i) => i.id === v.id).value === 'development' && !JSON.stringify(listed).includes(TOKEN));
    const bad = await rejects(invoke('secrets.save', { kind: 'var', label: 'X', value: 'x', env: { name: 'PLEIAD_CONTROL_URL' } }));
    t.ok('使えない名前は理由つきで断る', bad?.code === 'RESERVED_NAME' || /Pleiad/.test(bad?.message ?? ''), bad?.message);

    // ---- ターンのシェルへ渡す
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: repo });
    let r = await c.runTurn({ sessionId, prompt: 'secrets-info' });
    const info = JSON.parse(r.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('') || '{}');
    t.ok('ターンの開始時に、その場所の環境変数として渡る（名前）', JSON.stringify(info.names) === '["API_TOKEN","NODE_ENV"]', JSON.stringify(info));
    t.ok('エージェントへの一覧の文は名前・種類・メモだけで、値は無い', /API_TOKEN（秘密 · 試験用）/.test(info.instructions ?? '') && !String(info.instructions).includes(TOKEN) && !String(info.instructions).includes('development'));
    r = await c.runTurn({ sessionId, prompt: 'secrets-env:API_TOKEN' });
    const said = r.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
    t.ok('エージェントが値を表示しても、画面へ出る前に伏せる', said.includes('value=***') && !raw.some((m) => m.includes(TOKEN)), said);
    const loaded = await c.cmd('loadSession', { sessionId });
    t.ok('開き直した履歴でも伏せる', JSON.stringify(loaded).includes('value=***') && !JSON.stringify(loaded).includes(TOKEN));
    const other = await c.cmd('newSession', { backend: 'fake', cwd: scratch });
    const elsewhere = JSON.parse((await c.runTurn({ sessionId: other.sessionId, prompt: 'secrets-info' })).events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('') || '{}');
    t.ok('フォルダーの値は、そのフォルダーの外の会話には渡らない', JSON.stringify(elsewhere.names) === '["NODE_ENV"]', JSON.stringify(elsewhere));

    // ---- `!` の行
    const sh = hostShell();
    const ref = (n) => (sh?.name === 'powershell' ? `$env:${n}` : `$${n}`);
    const from = c.mark();
    await c.cmd('runShell', { sessionId, runId: 'secrets-shell-0001', command: `echo "v=${ref('NODE_ENV')} s=${ref('API_TOKEN')}"`, cwd: repo });
    await c.waitFor((e) => e.type === 'shell.done' && e.runId === 'secrets-shell-0001', { from, ms: 20_000 });
    const out = c.since(from).filter((e) => e.type === 'shell.output').map((e) => e.text).join('');
    t.ok('`!` の行にも同じ値が渡り、出力の秘密の値は伏せる', out.includes('v=development') && out.includes('s=***') && !raw.some((m) => m.includes(TOKEN)), out);

    // ---- AI の操作（pleiad_control）
    r = await c.runTurn({ sessionId, prompt: control('secrets.list') });
    t.ok('AI の secrets.list: 名前・種類・メモと変数の値。秘密の値は無い', toolText(r).includes('API_TOKEN') && toolText(r).includes('development') && !toolText(r).includes(TOKEN), toolText(r));
    r = await c.runTurn({ sessionId, prompt: control('secrets.save', { kind: 'secret', label: 'X', value: 'y'.repeat(10), env: { name: 'X' } }) });
    t.ok('AI からは人の操作（secrets.save）が見えない', /NOT_FOUND|見つかりません|not found/i.test(toolText(r)), toolText(r));
    r = await c.runTurn({ sessionId, prompt: control('secrets.setVariable', { name: 'LOG_LEVEL', value: 'debug' }) });
    const afterVar = await invoke('secrets.list');
    t.ok('AI は変数を登録できる（承認なし）', afterVar.items.some((i) => i.env?.name === 'LOG_LEVEL' && i.value === 'debug' && i.by === 'ai'), toolText(r));
    r = await c.runTurn({ sessionId, prompt: control('secrets.create', { kind: 'secret', label: 'Generated', value: 'gen-' + 'z'.repeat(20), env: { name: 'GEN_TOKEN' } }) });
    const card = r.events.find((e) => e.type === 'permission' && e.settingChange?.op === 'secrets.create');
    t.ok('AI が作った値の登録は承認カードを出し、待たずに返る（カードに値は無い）', Boolean(card) && /pending|PENDING/i.test(toolText(r)) && !JSON.stringify(card).includes('z'.repeat(20)), toolText(r));
    const fromAllow = c.mark();
    await c.cmd('resolvePermission', { id: card.id, allow: true, receipt: card.settingChange.receipt });
    await c.waitFor((e) => e.type === 'secretsChanged', { from: fromAllow, ms: 10_000 });
    t.ok('許可すると、AI が登録した印（by: ai）の項目ができる', (await invoke('secrets.list')).items.some((i) => i.label === 'Generated' && i.by === 'ai' && i.kind === 'secret'));
    // 承認の結果を届けるターンが終わるまで待つ
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === sessionId, { from: fromAllow, ms: 20_000 });

    const generated = (await invoke('secrets.list')).items.find((i) => i.label === 'Generated');
    const replacement = 'fixture-' + 'r'.repeat(31);
    const askReplacement = async (id, label) => {
      const turn = await c.runTurn({ sessionId, prompt: control('secrets.create', { id, kind: 'secret', label, value: replacement }) });
      return turn.events.find((e) => e.type === 'permission' && e.settingChange?.op === 'secrets.create');
    };
    const confirmReplacement = async (permission) => {
      const since = c.mark(), { requestId, receipt } = permission.settingChange;
      await c.cmd('resolvePermission', { id: permission.id, allow: true, receipt });
      const result = await c.waitFor((e) => e.type === 'settingApproval' && e.requestId === requestId, { from: since, ms: 10_000 });
      await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === sessionId, { from: since, ms: 20_000 });
      return result;
    };
    const replacementCard = await askReplacement(generated.id, 'Updated by AI');
    t.ok('エージェント自身が登録した秘密の差し替えは、承認まで保存しない',
      Boolean(replacementCard) && (await invoke('secrets.list')).items.find((i) => i.id === generated.id)?.label === 'Generated');
    await confirmReplacement(replacementCard);
    t.ok('エージェントが登録した秘密の差し替えは承認すると保存される',
      (await invoke('secrets.list')).items.find((i) => i.id === generated.id)?.label === 'Updated by AI');
    const humanCard = await askReplacement(s.id, 'Human secret must stay');
    const humanResult = await confirmReplacement(humanCard);
    t.ok('人が登録した秘密の差し替えは、エージェントに承認を返しても保存されない',
      humanResult.outcome === 'failed' && (await invoke('secrets.list')).items.find((i) => i.id === s.id)?.label === 'API_TOKEN',
      humanResult.outcome);

    // ---- 入力のカード（secrets.request）
    const fromReq = c.mark();
    r = await c.runTurn({ sessionId, prompt: control('secrets.request', { kind: 'secret', name: 'STRIPE_KEY', reason: '決済の試験に使う', scope: 'folder' }) });
    const req = await c.waitFor((e) => e.type === 'permission' && e.secretRequest, { from: fromReq, ms: 10_000 });
    t.ok('secrets.request: 待たずに返り、会話に入力のカード（名前・理由・渡す場所。値は無い）', /PENDING_INPUT|requestId/.test(toolText(r)) && req.secretRequest.name === 'STRIPE_KEY'
      && req.secretRequest.reason === '決済の試験に使う' && req.secretRequest.scope?.folders?.length === 1, JSON.stringify(req.secretRequest));
    const allowed = await rejects(c.cmd('resolvePermission', { id: req.id, allow: true }));
    t.ok('カードの「許可」では保存にならない（値を入れて保存する操作だけ）', allowed?.code === 'SECRET_INPUT_ONLY');
    const SAVED = 'sk_test_' + 'w'.repeat(24);
    const fromAnswer = c.mark();
    const answered = await invoke('secrets.answerRequest', { requestId: req.secretRequest.requestId, value: SAVED });
    const settled = await c.waitFor((e) => e.type === 'settingApproval' && e.requestId === req.secretRequest.requestId, { from: fromAnswer, ms: 10_000 });
    const item = (await invoke('secrets.list')).items.find((i) => i.id === answered.id);
    t.ok('人が保存すると、頼まれた名前・場所の秘密の値ができ、カードが決着する', settled.outcome === 'allowed' && item?.env?.name === 'STRIPE_KEY' && item.kind === 'secret'
      && item.env.scope.folders?.length === 1 && item.note === '決済の試験に使う');
    const notice = await c.waitFor((e) => (e.type === 'taskNotice' || e.type === 'userMessage') && /STRIPE_KEY/.test(e.text ?? '') && /保存/.test(e.text ?? ''), { from: fromAnswer, ms: 20_000 }).catch(() => null);
    t.ok('会話には保存した名前だけが届く（値は無い）', Boolean(notice) && !raw.some((m) => m.includes(SAVED)), notice?.text);
    // 届けたターン（結果を渡す新しいターン）が終わるまで待つ
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === sessionId, { from: fromAnswer, ms: 20_000 });
    const info2 = JSON.parse((await c.runTurn({ sessionId, prompt: 'secrets-info' })).events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('') || '{}');
    t.ok('保存後に始めたターンにも、保存した値が環境変数として渡る', info2.names?.includes('STRIPE_KEY'), JSON.stringify(info2));

    // ---- アカウントの層（ほかの PC にも渡る項目）: 人は作れる。AI は承認カードを出さずに断る。返りに値は出ない
    const ACC = 'acc-' + 'p'.repeat(28);
    const acc = await invoke('secrets.save', { kind: 'secret', label: 'ACCOUNT_TOKEN', value: ACC, env: { name: 'ACCOUNT_TOKEN', scope: 'all' }, layer: 'account' });
    const accVar = await invoke('secrets.save', { kind: 'var', label: 'ACCOUNT_VAR', value: 'shared', env: { name: 'ACCOUNT_VAR', scope: 'all' }, layer: 'account' });
    const accList = await invoke('secrets.list');
    t.ok('人はアカウントの層に作れる（一覧の rows に層が出て、秘密の値は無い）', accList.rows.find((i) => i.id === acc.id)?.layer === 'account'
      && accList.rows.find((i) => i.id === accVar.id)?.layer === 'account' && !JSON.stringify(accList).includes(ACC) && !JSON.stringify(acc).includes(ACC));
    const aiAttempts = [
      ['secrets.delete', { id: acc.id }, 'ACCOUNT_ITEM'],
      ['secrets.setUses', { id: acc.id, env: { name: 'ACCOUNT_TOKEN', scope: { folders: [repo] } } }, 'ACCOUNT_ITEM'],
      ['secrets.setVariable', { id: accVar.id, name: 'ACCOUNT_VAR', value: 'ai-changed' }, 'ACCOUNT_ITEM'],
      ['secrets.create', { kind: 'secret', label: 'Shadow', value: 'shadow-' + 's'.repeat(20), env: { name: 'ACCOUNT_TOKEN' } }, 'DUPLICATE_NAME'],
      // この PC の項目の渡す名前を、アカウントの層の名前に変えて隠すのも、承認した後ではなくカードの前に断る
      ['secrets.setUses', { id: s.id, env: { name: 'ACCOUNT_TOKEN', scope: 'all' } }, 'DUPLICATE_NAME'],
    ];
    for (const [op, args, code] of aiAttempts) {
      r = await c.runTurn({ sessionId, prompt: control(op, args) });
      t.ok(`AI の ${op}: アカウントの層の項目・名前には承認カードを出さずに ${code} で断る（返りに値は無い）`,
        toolText(r).includes(code) && !r.events.some((e) => e.type === 'permission') && !toolText(r).includes(ACC), toolText(r));
    }
    const accAfter = await invoke('secrets.list');
    t.ok('AI の試みのあとも、アカウントの層の項目はそのまま（消えず・変わらず・隠す項目も無い）',
      accAfter.rows.find((i) => i.id === acc.id)?.env?.scope === 'all' && accAfter.rows.find((i) => i.id === accVar.id)?.value === 'shared'
      && !accAfter.rows.some((i) => i.label === 'Shadow') && accAfter.rows.find((i) => i.id === s.id)?.env?.name === 'API_TOKEN');
    r = await c.runTurn({ sessionId, prompt: control('secrets.list') });
    t.ok('AI の secrets.list: アカウントの層の秘密の値も無い', toolText(r).includes('ACCOUNT_TOKEN') && !toolText(r).includes(ACC), toolText(r));
    await invoke('secrets.delete', { id: acc.id });
    await invoke('secrets.delete', { id: accVar.id });
    t.ok('人はアカウントの層の項目を消せる', !(await invoke('secrets.list')).rows.some((i) => i.id === acc.id || i.id === accVar.id));

    // ---- 消す
    r = await c.runTurn({ sessionId, prompt: control('secrets.delete', { id: s.id }) });
    t.ok('AI が秘密の値を消すのは承認カード', r.events.some((e) => e.type === 'permission' && e.settingChange?.op === 'secrets.delete'), toolText(r));
    await invoke('secrets.delete', { id: s.id });
    t.ok('人は消せる。消したら渡らない', !(await invoke('secrets.list')).items.some((i) => i.id === s.id));
    t.ok('ここまでの全部の画面への送信に、秘密の値が無い', !raw.some((m) => m.includes(TOKEN) || m.includes(SAVED) || m.includes(ACC)));
  } finally {
    c.close();
    await server.stop();
  }

  await liveSecrets(t, scratch, repo, true, 'ja');
  await liveSecrets(t, scratch, repo, false, 'en');

  // ---- サイトでの入力（core/secret-fill.mjs）。偽のタブ（CDP の send を記録する）
  const dataDir = path.join(scratch, 'fill');
  const store = createSecrets({ dataDir, values: createSecretStore({ file: path.join(dataDir, 'secret-values.json'), cipher: plainCipher }) });
  await store.init();
  const PW = 'pw-' + 'm'.repeat(16);
  const { id } = await store.create({ kind: 'login', label: 'GitHub', username: 'bot', password: PW, sites: ['github.com'] });
  const page = { origin: 'https://github.com', editable: true, value: '' };
  const sent = [];
  const tab = { async send(method, params) {
    sent.push([method, params]);
    if (method === 'Runtime.evaluate' && /location\.origin/.test(params.expression)) return { result: { value: { origin: page.origin, editable: page.editable, frame: false } } };
    if (method === 'Runtime.evaluate' && /length/.test(params.expression)) return { result: { value: page.value.length } };
    if (method === 'Input.insertText') page.value = params.text;
    return { result: { value: true } };
  }, async detach() {} };
  const fill = createSecretFill({ relay: () => ({ view: { shown: () => 'target-1', attach: async () => tab } }), secrets: store });
  const done = await fill('s1', { item: id, field: 'password' }, 'ja');
  t.ok('fill_secret: origin が合えば Input.insertText で入れ、返りは文だけ（値は無い）', done.ok && page.value === PW && !done.text.includes(PW) && /GitHub/.test(done.text));
  t.ok('入力したことを残す', (await store.list()).items.find((i) => i.id === id).lastUse?.site === 'github.com');
  for (const origin of ['http://github.com', 'https://github.com.example', 'https://evil.example']) {
    page.origin = origin;
    page.value = '';
    sent.length = 0;
    const refused = await fill('s1', { item: id, field: 'password' }, 'ja');
    t.ok(`ログイン情報は許可した HTTPS サイトにだけ入力する（${origin} は拒否）`,
      !refused.ok && page.value === '' && !sent.some(([method]) => method === 'Input.insertText')
      && refused.text.includes(origin) && !refused.text.includes(PW));
  }
  page.origin = 'https://github.com'; page.editable = false;
  t.ok('入力欄にフォーカスが無ければ入れない', !(await fill('s1', { item: id, field: 'username' }, 'ja')).ok && page.value === '');
  t.ok('知らない項目・ログイン情報でない項目は断る', !(await fill('s1', { item: 'sec-000000000000', field: 'password' }, 'ja')).ok);
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}

// 画面上の返答が終わっても、裏の作業で入力を開けたままの同じターン。
async function liveSecrets(t, scratch, repo, native, locale) {
  const gates = await createFakeGates(scratch);
  const dataDir = path.join(scratch, native ? 'live' : 'deferred');
  await fs.mkdir(dataDir);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale }));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env, PLEIAD_LOCALE: locale, PLEIAD_FAKE_SECRETS_UPDATE: native ? 'on' : 'off' }, dataDir, timeoutMs: 60_000 });
  const c = await open({ ...server, autoAllow: true });
  const raw = [];
  c.ws.on('message', d => raw.push(d.toString()));
  const control = (op, args) => `control:${JSON.stringify({ name: 'call_op', arguments: { op, args } })}`;
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  try {
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: repo });
    const start = c.mark();
    await c.cmd('sendMessage', { sessionId, prompt: 'bg 1 gate:secret-live', messageId: 'secret-live-start' });
    await c.waitFor(e => e.type === 'phase' && e.state === 'waiting' && e.sessionId === sessionId, { from: start });
    let seq = 0;
    const steer = async prompt => {
      const from = c.mark();
      await c.cmd('sendMessage', { sessionId, prompt, messageId: `secret-live-${++seq}` });
      await c.waitFor(e => e.type === 'phase' && e.state === 'waiting' && e.sessionId === sessionId, { from, ms: 20_000 });
      return c.since(from);
    };
    const shellHasValue = async (name = 'LIVE_TOKEN') => {
      const command = `node -p "Boolean(process.env.${name})"`;
      const events = await steer('shell:' + JSON.stringify({ name: 'run', arguments: { command } }));
      return events.filter(e => e.type === 'tool.result').some(e => /\btrue\b/.test(e.text));
    };
    t.ok(`${locale}: 保存前の同じターンの pleiad_shell に値は無い`, !(await shellHasValue()));
    const requested = await steer(control('secrets.request', { kind: 'secret', name: 'LIVE_TOKEN', reason: '同じターンの試験', scope: 'folder' }));
    const card = requested.find(e => e.type === 'permission' && e.secretRequest);
    if (!card) throw new Error('secret request card missing');
    const value = 'live-' + 'u'.repeat(25);
    const fromSave = c.mark();
    const saved = await invoke('secrets.answerRequest', { requestId: card.secretRequest.requestId, value });
    const notice = await c.waitFor(e => e.type === 'taskNotice' && e.sessionId === sessionId && e.text?.includes(card.secretRequest.requestId), { from: fromSave, ms: 20_000 });
    await c.waitFor(e => e.type === 'phase' && e.state === 'waiting' && e.sessionId === sessionId, { from: fromSave, ms: 20_000 });
    t.ok(`${locale}: 途中送信の通知は実際の反映状態を伝える`, native ? /今から使えます/.test(notice.text) : /not yet.*shell|shell.*not yet/i.test(notice.text) && /pleiad_shell/.test(notice.text), notice.text);
    t.ok(`${locale}: 保存した直後、同じターンの次の pleiad_shell コマンドに値が渡る`, await shellHasValue());
    const names = (await steer('secrets-info')).filter(e => e.type === 'text.delta').map(e => e.text).join('');
    t.ok(`${locale}: エージェント固有のシェルは反映可否どおり`, JSON.parse(names).names.includes('LIVE_TOKEN') === native);
    if (native) {
      await invoke('secrets.save', { id: saved.id, value: 'replace-' + 'v'.repeat(24) });
      t.ok('値の差し替え後も同じターンの pleiad_shell に渡る', await shellHasValue());
      await invoke('secrets.save', { id: saved.id, env: { name: 'LIVE_TOKEN', scope: { folders: [path.join(scratch, 'elsewhere')] } } });
      t.ok('使い道を狭めると同じターンの pleiad_shell から消える', !(await shellHasValue()));
      const removed = (await steer('secrets-info')).filter(e => e.type === 'text.delta').map(e => e.text).join('');
      t.ok('使い道を狭めるとエージェント固有のシェルからも消える', !JSON.parse(removed).names.includes('LIVE_TOKEN'));
      await invoke('secrets.save', { id: saved.id, env: { name: 'LIVE_TOKEN', scope: { folders: [repo] } } });
      await invoke('secrets.delete', { id: saved.id });
      t.ok('削除した直後、同じターンの次の pleiad_shell コマンドから消える', !(await shellHasValue()));
      const deleted = (await steer('secrets-info')).filter(e => e.type === 'text.delta').map(e => e.text).join('');
      t.ok('削除した直後、エージェント固有のシェルからも消える', !JSON.parse(deleted).names.includes('LIVE_TOKEN'));

      const variable = await invoke('secrets.setVariable', { name: 'LIVE_VARIABLE', value: 'development', scope: { folders: [repo] } });
      t.ok('変数の作成も同じターンに渡る', await shellHasValue('LIVE_VARIABLE'));
      await invoke('secrets.setUses', { id: variable.id, env: null });
      t.ok('変数の使い道を外すと同じターンから消える', !(await shellHasValue('LIVE_VARIABLE')));
      await invoke('secrets.import', { entries: [{ name: 'LIVE_IMPORTED', value: 'import-' + 'w'.repeat(24), secret: true }], scope: { folders: [repo] } });
      t.ok('.env の取り込みも同じターンに渡る', await shellHasValue('LIVE_IMPORTED'));

      const key = await c.cmd('setApiKey', { provider: 'custom', label: 'Live environment test', key: 'key-' + 'x'.repeat(24) });
      await invoke('secrets.setUses', { id: key.id, env: { name: 'LIVE_API_TOKEN', scope: { folders: [repo] } } });
      t.ok('API キーの使い道の追加も同じターンに渡る', await shellHasValue('LIVE_API_TOKEN'));
      await c.cmd('setApiKey', { id: key.id, key: 'replace-key-' + 'y'.repeat(24) });
      t.ok('API キーの値の差し替え後も同じターンに渡る', await shellHasValue('LIVE_API_TOKEN'));
      await c.cmd('deleteApiKey', { id: key.id });
      t.ok('API キーの削除は同じターンから消える', !(await shellHasValue('LIVE_API_TOKEN')));
      const afterKeyDelete = (await steer('secrets-info')).filter(e => e.type === 'text.delta').map(e => e.text).join('');
      t.ok('取り込み・変数・API キーの変更はエージェント固有のシェルにも反映する', JSON.parse(afterKeyDelete).names.includes('LIVE_IMPORTED')
        && !JSON.parse(afterKeyDelete).names.includes('LIVE_VARIABLE') && !JSON.parse(afterKeyDelete).names.includes('LIVE_API_TOKEN'));
    }
    t.ok(`${locale}: 確認中にターンは終わっていない`, !c.since(start).some(e => e.type === 'turnEnd' && e.sessionId === sessionId));
    const end = c.mark();
    await gates.open('secret-live');
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: end, ms: 20_000 });
    if (!native) {
      const continued = await c.waitFor(e => e.type === 'taskNotice' && e.sessionId === sessionId && e.text?.includes(card.secretRequest.requestId), { from: end, ms: 20_000 });
      t.ok('反映できないターンが終わると、新しいターンに保存した名前と今から環境変数として使える旨が届く', continued.text.includes('the user saved LIVE_TOKEN. It is available now') && continued.text.includes('use it as an environment variable'), continued.text);
      await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from: c.events.indexOf(continued), ms: 20_000 });
    }
    await new Promise(r => setTimeout(r, 1200));
    t.ok(`${locale}: 自動継続は必要な場合だけ 1 回`, c.since(end).filter(e => e.type === 'turnEnd' && e.sessionId === sessionId).length === (native ? 1 : 2));
    t.ok(`${locale}: 保存した値はイベントにも会話にも出ない`, !raw.some(s => [value, 'replace-' + 'v'.repeat(24), 'import-' + 'w'.repeat(24), 'key-' + 'x'.repeat(24), 'replace-key-' + 'y'.repeat(24)].some(v => s.includes(v))));
  } finally { c.close(); await server.stop(); }
}
