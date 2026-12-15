import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { startServer } from '../lib/server.mjs';
import { startPlusHost, PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';
import { createSessionList } from '../../core/session-list.mjs';

export const name = 'server-session-list-delta';
export const title = 'サーバーの一覧: 委譲の詳しい中身を外し、差分で返し、中継越しの大きい返事は /bulk で gzip にして渡す';

const N = 400;
const ENV = { PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_BIND: '127.0.0.1' };

async function reconcileRows(t) {
  let snapshot = [{ sessionId: 'cli', title: 'original' }, { sessionId: 'other', title: 'other' }];
  let failed = false;
  let compositions = 0;
  let externalChanges = 0;
  let placeChecks = 0;
  const placeChanges = [];
  const backend = {
    id: 'cli',
    nativeListReliable: false,
    isDeletedNative: () => false,
    async listNativeSessions() {
      if (failed) throw new Error('temporary error');
      return structuredClone(snapshot);
    },
  };
  const view = createSessionList({
    backends: [backend], backendOf: id => id === backend.id ? backend : null,
    compose: (b, native, meta, id) => {
      compositions++;
      return { id, backend: b.id, title: native?.title ?? meta?.title, place: meta?.cwd };
    },
    isInternal: meta => Boolean(meta?.hidden), checkPlace: async () => { placeChecks++; return true; },
    onExternalChange: () => { externalChanges++; },
    onPlaceChange: rows => placeChanges.push(rows),
  });
  await view.initialize({
    a: { backend: 'cli', cwd: 'shared' },
    b: { backend: 'cli', cwd: 'shared' },
    cli: { backend: 'cli', title: 'older index title' },
  }, async () => {});
  t.ok('同じ作業場所を参照する行で確認結果を共有する', placeChecks === 1 && view.get('a').place === 'shared' && view.get('b').place === 'shared');
  await view.reconcile();
  t.ok('切り替えていない会話はバックエンドの ID と種別で一覧に出す',
    view.list().some(row => row.id === 'other' && row.backend === 'cli'));
  t.ok('外部の会話タイトルは索引に残った古いタイトルより優先する',
    view.get('cli')?.title === 'original');
  const before = compositions;
  for (let i = 0; i < 10; i++) view.list();
  await view.reconcile();
  t.ok('同じ一覧の取得・照合で行を再合成しない', compositions === before);
  failed = true;
  await view.reconcile();
  t.ok('一時的なネイティブ一覧の取得失敗で行を消さない', view.get('cli')?.title === 'original');
  failed = false;
  snapshot = [{ sessionId: 'cli', title: 'external edit' }];
  await view.reconcile();
  t.ok('部分一覧で既知の行を保ち、外部の変更だけ取り込む', view.get('cli')?.title === 'external edit'
    && view.get('other')?.title === 'other' && compositions === before + 1);
  snapshot.push(...Array.from({ length: 100 }, (_, i) => ({ sessionId: `partial-${i}`, title: `partial ${i}` })));
  await view.reconcile();
  t.ok('部分一覧が通常の件数を埋めても既知の行は一覧から消えない', view.list().some(row => row.id === 'other'));
  backend.nativeListReliable = true;
  await view.reconcile();
  t.ok('取得範囲が確かな一覧では外部で消えた行を除く', !view.get('other'));

  snapshot = [{ sessionId: 'new-native', title: 'before save' }];
  const pending = view.reconcile();
  view.nativeEdit(backend, 'new-native', { title: 'after save' });
  await pending;
  t.ok('保存より前に始まった照合で題を巻き戻さない', view.get('new-native')?.title === 'after save');

  const beforeFork = view.reconcile();
  view.saved('fork', { backend: 'cli' });
  view.nativeEdit(backend, 'fork', { sessionId: 'fork', title: 'native fork title' });
  await beforeFork;
  t.ok('保存した分岐の題は分岐より前の一覧が届いても残る', view.list().find(row => row.id === 'fork')?.title === 'native fork title');

  snapshot.push({ sessionId: 'fork', title: 'native fork title' });
  view.saved('saved', { backend: 'cli', title: 'already listed' });
  const notificationsBefore = externalChanges;
  snapshot.push({ sessionId: 'saved', title: 'already listed' });
  await view.reconcile();
  t.ok('表示済みの保存行がネイティブの最近の一覧に加わっても全件の取り直しを通知しない', externalChanges === notificationsBefore);

  view.saved('hidden', { backend: 'cli', cwd: 'new-place', hidden: true });
  view.saved('created', { backend: 'cli', cwd: 'new-place' });
  await view.refreshPlaces();
  t.ok('新しい作業場所の確認結果は一覧に出せる行の差分だけで通知する', placeChanges.length === 1
    && placeChanges[0].length === 1 && placeChanges[0][0].id === 'created' && placeChanges[0][0].place === 'new-place');
}

// 一覧をワークスペースで狭める: 会話の info.workspaceId（個人は null）。切り替えていない外部の会話・保存だけの行・
// 前からの会話（workspaceId を持たない）は個人。会話が持つネイティブの id からも、その会話のワークスペースを引ける
async function workspaceRows(t) {
  const backend = {
    id: 'cli', nativeListReliable: true, isDeletedNative: () => false,
    async listNativeSessions() { return [{ sessionId: 'n-team', title: 'native of team' }, { sessionId: 'outside', title: 'outside' }]; },
  };
  const view = createSessionList({
    backends: [backend], backendOf: id => id === backend.id ? backend : null,
    compose: (b, info, meta, id) => ({ id, backend: b.id, title: info?.title ?? meta?.title, lastModified: info?.lastModified }),
    isInternal: () => false, checkPlace: async () => true, onExternalChange: () => {}, onPlaceChange: () => {},
  });
  const records = {
    mine: { backend: 'cli', info: { title: 'mine', lastModified: 3 } },
    team: { backend: 'cli', nativeId: 'n-team', info: { title: 'team', lastModified: 2, workspaceId: 'tenant-a' } },
    other: { backend: 'cli', info: { title: 'other', lastModified: 1, workspaceId: 'tenant-b' } },
  };
  await view.initialize({ saved: { backend: 'cli', title: 'saved only' } }, async (emit) => { for (const [id, record] of Object.entries(records)) emit(id, record, []); });
  await view.reconcile();
  const listed = (scope) => view.list(scope).map(row => row.id).sort().join();
  t.ok('ワークスペースを省けば今までどおり全部を並べる', listed() === 'mine,other,outside,saved,team', listed());
  t.ok('個人（null）は workspaceId を持たない会話・外部の会話・保存だけの行', listed({ workspaceId: null }) === 'mine,outside,saved', listed({ workspaceId: null }));
  t.ok('チームはそのチームの会話だけ（ほかのチームの会話を並べない）', listed({ workspaceId: 'tenant-a' }) === 'team' && listed({ workspaceId: 'tenant-b' }) === 'other');
  t.ok('workspaceOf は会話の id・その会話のネイティブの id から引け、知らない会話は個人（null）',
    view.workspaceOf('team') === 'tenant-a' && view.workspaceOf('n-team') === 'tenant-a' && view.workspaceOf('outside') === null && view.workspaceOf('nothing') === null);
}

// 会話をチームのものにする（ブラウザー版のチームの窓で作った会話と同じ info.workspaceId）。ホストを止めている間に表を直に書く
function markTeam(dir, id, workspaceId) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'pleiad.db'));
  try {
    const row = db.prepare('SELECT data FROM conversations WHERE id = ?').get(id);
    if (!row) throw new Error(`no conversation ${id} in ${JSON.stringify(db.prepare('SELECT id, substr(data, 1, 200) AS head FROM conversations').all())}`);
    const data = JSON.parse(row.data);
    data.info = { ...data.info, workspaceId };
    db.prepare('UPDATE conversations SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
  } finally { db.close(); }
}

// 委譲の子が多い一覧を、会話の表に直に入れて作る（fake の会話を 400 本立てるより速い）
function seed(dir) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'pleiad.db'));
  const now = Date.now();
  const ids = Array.from({ length: N }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  db.exec('BEGIN');
  const s1 = db.prepare('INSERT INTO sessions (session_id) VALUES (?)');
  const s2 = db.prepare('INSERT OR REPLACE INTO session_fields (session_id, field, value) VALUES (?, ?, ?)');
  ids.forEach((id, i) => {
    s1.run(id);
    const put = (f, v) => s2.run(id, f, JSON.stringify(v));
    put('backend', 'fake'); put('title', `会話 ${i}`); put('cwd', 'D:/dev/x'); put('lastModified', now - i * 60_000);
    if (i === 1) {
      put('parent', ids[0]); put('mode', 'plan'); put('model', 'fixture-model');
    }
    if (i % 2) {
      put('delegation', { taskId: `ply-task-${i}`, parentSessionId: ids[0], manager: 'ply' });
      put('routing', { mode: 'auto', kind: 'code', difficulty: 'hard', target: { backend: 'codex', model: 'gpt-5.5-codex', account: 'a', effort: 'high' },
        skipped: [{ backend: 'claude', model: 'claude-opus-5-5', reason: 'quota_full', window: { label: '5 時間', used: 0.97 } }],
        judge: { model: 'd1', ms: 400, signal: 'code' }, targetWindows: [{ label: '5 時間', used: 0.4 }, { label: '週', used: 0.2 }] });
    }
  });
  db.exec('COMMIT');
  db.close();
  return ids;
}

export default async function (t) {
  await reconcileRows(t);
  await workspaceRows(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-list-delta-'));
  await (await startServer({ env: ENV, dataDir: dir })).stop();   // 表を作らせる
  const ids = seed(dir);
  let server = await startServer({ env: ENV, dataDir: dir });
  const local = await open({ port: server.port, token: server.token });
  // 中継越しの端末の画面（接続口 core/remote/forward.mjs と同じ印）
  const remote = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}`, { headers: { 'x-forwarded-for': 'pleiad-remote' } });
  const pending = new Map();
  let seq = 0;
  remote.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.kind === 'response') { pending.get(m.id)?.(m); pending.delete(m.id); }
  });
  await new Promise((r, j) => { remote.once('open', r); remote.once('error', j); });
  const send = (command, args, extra = {}) => new Promise((r) => {
    const id = `r${++seq}`;
    pending.set(id, r);
    remote.send(JSON.stringify({ kind: 'command', id, command, args, ...extra }));
  });
  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    const u = new URL(p, `http://127.0.0.1:${server.port}`);
    u.searchParams.set('token', server.token);
    http.get(u, { headers }, (res) => {
      const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    }).on('error', reject);
  });
  try {
    // 今までの頼み方（引数なし）は、細くした行の配列
    const rows = await local.cmd('listSessions', {});
    const child = rows.find((r) => r.id === ids[1]);
    t.ok('引数なしは配列で全部', Array.isArray(rows) && rows.length === N, String(rows?.length));
    t.ok('行に routing を載せない', child && rows.every((r) => !('routing' in r)), JSON.stringify(child?.routing));
    t.ok('子の行の delegation は依頼元とタスクの id だけ', JSON.stringify(child?.delegation) === JSON.stringify({ parentSessionId: ids[0], taskId: 'ply-task-1' }), JSON.stringify(child?.delegation));
    // 操作（core/ops の sessions.list）は細くしない。画面の WS の listSessions の返し方だけを変える
    const byOp = await local.cmd('invoke', { op: 'sessions.list', args: {} }).catch((e) => ({ error: e.message }));
    const opChild = Array.isArray(byOp) ? byOp.find((r) => r.id === ids[1]) : null;
    t.ok('操作（sessions.list）は詳しい中身のまま', Array.isArray(opChild?.routing?.skipped) && opChild.delegation?.taskId === 'ply-task-1', JSON.stringify(opChild?.routing ?? byOp).slice(0, 200));

    // この PC の画面は bulk を添えても WS で返す
    const inline = await local.cmd('listSessions', { delta: true });
    t.ok('delta は番号つきの全部（最初）', inline?.full === true && inline.rows.length === N && typeof inline.seq === 'string');

    // 中継越しの画面: 大きい返事は /bulk/<id> に置かれ、HTTP で gzip にして取れる
    const first = await send('listSessions', { delta: true }, { bulk: true });
    t.ok('中継越しの大きい返事は WS に置き場の URL だけ', first.ok && /^\/bulk\/[0-9a-f]{32}$/.test(first.bulk ?? '') && !('result' in first), JSON.stringify(first).slice(0, 200));
    const noToken = await new Promise((r) => http.get(`http://127.0.0.1:${server.port}${first.bulk}`, (res) => { res.resume(); r(res.statusCode); }));
    t.ok('トークンが無ければ取れない', noToken === 401, String(noToken));
    const fetched = await get(first.bulk, { 'accept-encoding': 'gzip' });
    const body = JSON.parse(zlib.gunzipSync(fetched.body).toString('utf8'));
    t.ok('HTTP で gzip にして返す', fetched.status === 200 && fetched.headers['content-encoding'] === 'gzip' && body.full === true && body.rows.length === N,
      `${fetched.status} ${fetched.headers['content-encoding']} ${fetched.body.length}`);
    t.ok('置き場は 1 回きり', (await get(first.bulk)).status === 404);

    // 変わった行だけ（小さい返事は WS のまま）
    const renamed = await local.cmd('setTitle', { sessionId: ids[200], title: '名前を変えた' });
    const del = await local.cmd('deleteSession', { sessionId: ids[300] });
    const next = await send('listSessions', { delta: true, since: body.seq }, { bulk: true });
    const d = next.result;
    t.ok('変わらない行は送らない', next.ok && renamed === 'ok' && del === 'deleted' && d?.full === false && d.rows.length >= 1 && d.rows.length <= 2 && d.rows.some((r) => r.id === ids[200] && r.title === '名前を変えた'),
      JSON.stringify(d).slice(0, 300));
    t.ok('消した行は removed', d?.removed?.length === 1 && d.removed[0] === ids[300], JSON.stringify(d?.removed));
    t.ok('差分は小さいので WS で返す', !next.bulk && Buffer.byteLength(JSON.stringify(d)) < 4096);
    const stale = await send('listSessions', { delta: true, since: 'nope.1' });
    t.ok('知らない番号なら全部', stale.ok && stale.result?.full === true && stale.result.rows.length === N - 1);
    const bad = await send('listSessions', { delta: true, limit: 'x' });
    t.ok('操作の入力は今までどおり確かめる', bad.ok === false, JSON.stringify(bad).slice(0, 200));

    // 一覧が見えていない間の小さい一覧（window）。keep の会話と、その親は先頭の外でも入る。window を知らない古い頼み方は全部のまま
    const windowed = await local.cmd('listSessions', { delta: true, window: 5, keep: [ids[250]] });
    const windowIds = windowed.rows.map((r) => r.id);
    t.ok('window は小さい一覧（先頭・keep）だけ返す', windowed.full === true && windowed.rows.length < 40 && windowIds.includes(ids[250]) && !windowIds.includes(ids[260]) && windowIds.includes(ids[0]),
      `${windowed.rows.length} ${windowIds.slice(0, 8)}`);
    const keepChild = await local.cmd('listSessions', { delta: true, window: 5, keep: [ids[299]] });
    const keepIds = new Set(keepChild.rows.map((r) => r.id));
    t.ok('keep が子なら、親と、その根の下の子すべてが入る', keepIds.has(ids[0]) && keepIds.has(ids[299]) && keepIds.has(ids[201]) && !keepIds.has(ids[260]), String(keepChild.rows.length));
    const windowedNext = await local.cmd('listSessions', { delta: true, since: windowed.seq, window: 5, keep: [ids[250]] });
    t.ok('小さい一覧の次の差分は、変わらなければ空', windowedNext.full === false && windowedNext.rows.length === 0 && windowedNext.removed.length === 0, JSON.stringify(windowedNext).slice(0, 200));
    const widened = await local.cmd('listSessions', { delta: true, since: windowedNext.seq });
    t.ok('window なしで頼み直すと、足りない行を全部受け取る（差分）', widened.full === false && widened.rows.length + windowed.rows.length >= N - 1, `${widened.rows.length} ${windowed.rows.length}`);

    const { sessionId } = await local.cmd('newSession', { backend: 'fake', cwd: dir });
    await local.cmd('switchBackend', { sessionId, backend: 'antigravity' });
    const switched = (await local.cmd('listSessions')).filter(row => row.id === sessionId);
    t.ok('バックエンドを切り替えても同じ ID の行が 1 つだけ出る', switched.length === 1 && switched[0].backend === 'antigravity');
    await local.cmd('setTitle', { sessionId, title: '停止直前に保存' });
    await local.cmd('setStatus', { sessionId: ids[1], status: '待機中' });
    // チームの会話と個人の会話（画面と同じく newSession で作る）。fake の "control-info" は、その会話の AI に渡る接続のトークンを返す
    const turnIn = async (c, sessionId) => {
      const turn = await c.runTurn({ prompt: 'control-info', sessionId, cwd: dir, backend: 'fake', mode: 'bypass' }, { ms: 30_000 });
      const loaded = await c.cmd('loadSession', { sessionId: turn.sessionId });
      return { sessionId: turn.sessionId, token: JSON.parse(loaded.messages.at(-1).text).token };
    };
    const teamConv = (await local.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    const personalConv = (await local.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    await turnIn(local, teamConv);
    await turnIn(local, personalConv);
    await server.kill();
    markTeam(dir, teamConv, 'tenant-a');
    // チームの会話は、そのチームにつないだホストでだけ送れる（Plus の台帳の共有先で決まる）。Plus にログインしたホストとして起こし直す
    server = await startPlusHost({ env: ENV, dataDir: dir });
    const restarted = await open({ port: server.port, token: server.token });
    try {
      const restored = await restarted.cmd('listSessions');
      t.ok('保存直後に強制終了しても切り替え・名前変更・削除を復元する',
        restored.some(row => row.id === sessionId && row.backend === 'antigravity' && row.title === '停止直前に保存')
        && !restored.some(row => row.id === ids[300]));
      const restoredChild = restored.find(row => row.id === ids[1]);
      const { changes } = await restarted.cmd('sessionChanges', { sessionId: ids[1] });
      t.ok('ホストが持つ状態・変更履歴・親・承認モード・モデルを再起動後に復元する',
        restoredChild?.status === '待機中' && restoredChild.parent === ids[0]
        && restoredChild.mode === 'plan' && restoredChild.model === 'fixture-model'
        && changes.some(change => change.field === 'status' && change.to === '待機中'));

      // ---- チームの会話の隔て。デスクトップは個人を選んでいる
      t.ok('個人のデスクトップの一覧にチームの会話は出ない（個人の会話は出る。再起動のあとも分かれたまま）',
        !restored.some(row => row.id === teamConv) && restored.some(row => row.id === personalConv));
      const opRows = await restarted.cmd('invoke', { op: 'sessions.list', args: {} });
      t.ok('画面の操作（sessions.list）も個人の会話だけ', Array.isArray(opRows) && !opRows.some(row => row.id === teamConv) && opRows.some(row => row.id === personalConv));
      const refused = await turnIn(restarted, teamConv).then(() => null, error => error);
      t.ok('チームにつないでいないホストでは、チームの会話の送信を断る', /HOST_NOT_IN_WORKSPACE|組織のワークスペースにつながっていません/.test(String(refused?.code ?? refused?.message ?? refused)), String(refused));
      let ownHost = null;
      for (let i = 0; i < 100 && !ownHost; i++) {
        ownHost = Object.values(server.plus.state.hosts).find(host => host.uid === PLUS_ACCOUNT.uid) ?? null;
        if (!ownHost) await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!ownHost) throw new Error('この PC が Plus に登録されない');
      ownHost.workspaces = [{ tenantId: 'tenant-a', kind: 'organization', shared: true }];
      const team = await turnIn(restarted, teamConv);
      const mine = await turnIn(restarted, personalConv);
      const callOp = async (token, op, body) => (await fetch(`http://127.0.0.1:${server.port}/api/ops/${op}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      const teamSees = await callOp(team.token, 'sessions.list', {});
      t.ok('チームの会話の AI は、そのチームの会話だけを一覧で見る', teamSees.result?.total === 1 && teamSees.result.sessions.map(row => row.id).join() === teamConv,
        JSON.stringify(teamSees).slice(0, 300));
      const mineSees = await callOp(mine.token, 'sessions.list', {});
      const mineRows = mineSees.result?.sessions ?? [];
      t.ok('個人の会話の AI の一覧にチームの会話は出ない', !mineRows.some(row => row.id === teamConv) && mineRows.some(row => row.id === personalConv), JSON.stringify(mineSees).slice(0, 300));
      const peek = await callOp(mine.token, 'sessions.get', { sessionId: teamConv });
      const none = await callOp(mine.token, 'sessions.get', { sessionId: 'no-such-conversation' });
      t.ok('個人の会話の AI がチームの会話を名指すと、無い会話と同じ SESSION_NOT_FOUND', peek.code === 'SESSION_NOT_FOUND' && none.code === 'SESSION_NOT_FOUND'
        && peek.error.replace(teamConv, 'X') === none.error.replace('no-such-conversation', 'X'), JSON.stringify([peek, none]).slice(0, 300));
      t.ok('チームの会話の AI も個人の会話を名指せない', (await callOp(team.token, 'sessions.get', { sessionId: personalConv })).code === 'SESSION_NOT_FOUND');
      t.ok('自分のワークスペースの会話は名指せる', (await callOp(mine.token, 'sessions.get', { sessionId: personalConv })).result?.id === personalConv
        && (await callOp(team.token, 'sessions.get', { sessionId: teamConv })).result?.id === teamConv);

      // ---- 読む・送る・探す op でも、ほかの所の会話を名指せない（無い会話と同じ）
      const readPeek = await callOp(mine.token, 'sessions.read', { sessionId: teamConv });
      const sendPeek = await callOp(mine.token, 'sessions.send', { sessionId: teamConv, text: '届かないはず' });
      const sendNone = await callOp(mine.token, 'sessions.send', { sessionId: 'no-such-conversation', text: '届かないはず' });
      t.ok('AI の sessions.read・sessions.send でほかの所の会話を名指すと SESSION_NOT_FOUND（送らない）',
        readPeek.code === 'SESSION_NOT_FOUND' && sendPeek.code === 'SESSION_NOT_FOUND' && sendNone.code === 'SESSION_NOT_FOUND'
        && sendPeek.error.replace(teamConv, 'X') === sendNone.error.replace('no-such-conversation', 'X')
        && (await callOp(team.token, 'sessions.read', { sessionId: teamConv })).result?.total > 0, JSON.stringify([readPeek, sendPeek]).slice(0, 300));
      // 検索は会話を filters.sessionIds で絞る。ほかの所の会話は、無い会話を指したときと同じく当たり 0 件（在ることを明かさない）
      const search = (token, sessionIds) => callOp(token, 'sessions.search', { query: 'control-info', ...(sessionIds ? { filters: { sessionIds } } : {}) });
      let teamHit;
      for (let i = 0; i < 60 && !(teamHit?.result?.total > 0); i++) { teamHit = await search(team.token, [teamConv]); if (!(teamHit?.result?.total > 0)) await new Promise(r => setTimeout(r, 100)); }
      const searchPeek = await search(mine.token, [teamConv]);
      const searchNone = await search(mine.token, ['no-such-conversation']);
      const searchAll = await search(mine.token);
      t.ok('AI の sessions.search はほかの所の会話を返さない（名指しても、無い会話を指したときと同じ 0 件）',
        teamHit?.result?.sessions?.[0]?.sessionId === teamConv && searchPeek.result?.total === 0 && searchNone.result?.total === 0
        && JSON.stringify(searchPeek.result) === JSON.stringify(searchNone.result)
        && searchAll.result?.sessions?.some(s => s.sessionId === personalConv) && !searchAll.result.sessions.some(s => s.sessionId === teamConv),
        JSON.stringify([teamHit, searchPeek, searchAll]).slice(0, 400));

      // ---- 委譲のタスク: 依頼元の会話の所の AI にだけ見せる。外の AI の一覧には出さず、結果・指示は無いタスクと同じ TASK_NOT_FOUND
      // 委譲は走っているターンの中からだけ呼べるので、fake の "ply:" でチームの会話のターンから pleiad_delegate を呼ぶ
      const delegateTurn = await restarted.runTurn({ sessionId: teamConv, cwd: dir, backend: 'fake', mode: 'bypass',
        prompt: 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', task: 'echo:TEAM_CHILD', title: 'チームの子' } }) }, { ms: 60_000 });
      const delegated = (() => { try { return JSON.parse(delegateTurn.events.find(e => e.type === 'tool.result' && e.sessionId === teamConv)?.text ?? '{}'); } catch { return {}; } })();
      const taskId = delegated.taskId;
      let teamTask;
      for (let i = 0; i < 300 && teamTask?.result?.result !== 'TEAM_CHILD'; i++) { teamTask = await callOp(team.token, 'delegation.status', { taskId }); if (teamTask?.result?.result !== 'TEAM_CHILD') await new Promise(r => setTimeout(r, 100)); }
      const childConv = teamTask?.result?.sessionId;
      t.ok('チームの会話の AI は、自分の委譲を一覧・結果・指示で見る', /^pleiad-task-/.test(taskId ?? '') && teamTask.result?.result === 'TEAM_CHILD'
        && (await callOp(team.token, 'delegation.tasks', {})).result?.tasks.some(r => r.taskId === taskId)
        && (await callOp(team.token, 'delegation.instructions', { taskId })).ok !== false, JSON.stringify([delegated, teamTask]).slice(0, 400));
      const mineTasks = await callOp(mine.token, 'delegation.tasks', {});
      const mineStatus = await callOp(mine.token, 'delegation.status', { taskId });
      const mineInstr = await callOp(mine.token, 'delegation.instructions', { taskId });
      const noTask = await callOp(mine.token, 'delegation.status', { taskId: 'ply-task-none' });
      t.ok('個人の会話の AI には、チームの会話の委譲が一覧に出ず、結果・指示は TASK_NOT_FOUND（無いタスクと同じ）',
        Array.isArray(mineTasks.result?.tasks) && !mineTasks.result.tasks.some(r => r.taskId === taskId)
        && mineStatus.code === 'TASK_NOT_FOUND' && mineInstr.code === 'TASK_NOT_FOUND' && noTask.code === 'TASK_NOT_FOUND'
        && mineStatus.error.replace(taskId, 'X') === noTask.error.replace('ply-task-none', 'X'), JSON.stringify([mineTasks, mineStatus, mineInstr]).slice(0, 400));
      t.ok('委譲の子の会話は依頼元の所を継ぎ、個人の会話の AI からは名指せない', typeof childConv === 'string'
        && (await callOp(mine.token, 'sessions.get', { sessionId: childConv })).code === 'SESSION_NOT_FOUND'
        && (await callOp(team.token, 'sessions.get', { sessionId: childConv })).result?.id === childConv);

      // ---- 会話を作ったときの配信: デスクトップ（個人）の接続には、ほかの所の会話の行を載せない（id だけ。一覧に足さない）
      const fromMark = restarted.mark();
      const teamNew = (await callOp(team.token, 'sessions.new', { backend: 'fake', cwd: dir })).result?.sessionId;
      const mineNew = (await callOp(mine.token, 'sessions.new', { backend: 'fake', cwd: dir })).result?.sessionId;
      await restarted.waitFor(e => e.type === 'sessionsChanged' && e.sessionId === mineNew && e.session, { from: fromMark, ms: 10_000 }).catch(() => null);
      const changed = (id) => restarted.events.filter(e => e.type === 'sessionsChanged' && e.sessionId === id);
      t.ok('チームの会話の AI が sessions.new で作った会話の行は、個人のデスクトップに届かない（同じ所の会話の行は届く）',
        typeof teamNew === 'string' && changed(teamNew).length >= 1 && changed(teamNew).every(e => !e.session)
        && changed(mineNew).some(e => e.session?.id === mineNew), JSON.stringify({ team: changed(teamNew), mine: changed(mineNew).map(e => Boolean(e.session)) }).slice(0, 400));

      // ---- ワークスペースごとの前の会話: デスクトップの主の枠で開いた会話だけを、その会話のワークスペースに覚える
      const lastFile = path.join(dir, 'workspace-last.json');
      const lastOf = async () => JSON.parse(await fs.readFile(lastFile, 'utf8').catch(() => '{}')).last ?? {};
      const settle = async (pred) => { for (let i = 0; i < 40 && !pred(await lastOf()); i++) await new Promise(r => setTimeout(r, 50)); return lastOf(); };
      await restarted.cmd('presence', { sessionId: teamConv, visible: true });
      await restarted.cmd('presence', { sessionId: personalConv, visible: true });
      await restarted.cmd('presence', { sessionId: ids[5], visible: true, slot: 'modal' });
      await restarted.cmd('presence', { sessionId: ids[6], visible: false });
      const last = await settle(l => l.personal === personalConv && l['tenant-a'] === teamConv);
      t.ok('主の枠で開いた会話を、その会話のワークスペースの前の会話として残す（子の窓・見ていない報告は覚えない）',
        last.personal === personalConv && last['tenant-a'] === teamConv && Object.keys(last).length === 2, JSON.stringify(last));
      await restarted.cmd('deleteSession', { sessionId: personalConv });
      const forgot = await settle(l => !('personal' in l));
      t.ok('消した会話は前の会話から外す（ほかのワークスペースの分は残す）', !('personal' in forgot) && forgot['tenant-a'] === teamConv, JSON.stringify(forgot));
    } finally { restarted.close(); }
  } finally {
    remote.close();
    local.close?.();
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
