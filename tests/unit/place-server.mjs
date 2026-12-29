// 個人のデータの保存先を、本物のサーバー（core/server.mjs）で通す: 前の版からの作り変え、Plus と自分のサーバー（本物の relay/server.mjs）への移行、
// 途中で落ちた後の続き、人の入れ替わり、つないでいる人ごとの見え方。Plus だけが偽物。
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRelay, openRows } from '../../relay/server.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { ensureDataSchemaSync, openData } from '../../core/data-schema.mjs';
import { conversationTable, loadSqlite } from '../../core/db.mjs';
import { CLOSED, hostMarkOf } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { readPlaceStatus } from '../../web/ui/data-location/status.mjs';
import { placeOps } from '../../core/ops/place.mjs';
import { MAIN_COOKIE } from '../../core/page-auth.mjs';
import { BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { readAll } from '../../core/place/copy.mjs';
import { PLACE_SCHEMA } from '../../core/place/first-run.mjs';
import { scopeOf, viewer } from '../../core/place/index.mjs';
import { createRemoteStore } from '../../core/remote/devices.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { oldHome } from '../lib/old-home.mjs';
import { PLUS_ACCOUNT } from '../lib/plus-host.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';
import { connectDevice, pairDevice } from '../lib/remote-device.mjs';
import { ROOT, startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'place-server';
export const title = 'データの保存先（本物のサーバー）: 前の版のデータから起動し、移して戻しても・途中で落ちても失わず、別の人に見せない';

const carry = (invoke, args) => invoke('sessions.carry', { requestId: randomUUID(), workspaceId: null, offset: 0, ...args });
const importChat = (invoke, title) => carry(invoke, { last: true, chunk: JSON.stringify({
  workspaceId: null, title, messages: [{ role: 'user', text: title }],
}) });

const env = { PLEIAD_BACKENDS: 'fake' };
const schemaOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'data-schema.json'), 'utf8')).schema;

/** 1 回起動して fn に操作の口を渡し、止める */
async function serve(dataDir, fn) {
  const server = await startServer({ env, dataDir, timeoutMs: 60_000 });
  const host = await open({ port: server.port, token: server.token });
  try { return await fn({ server, host, invoke: (op, args = {}) => host.cmd('invoke', { op, args }) }); }
  finally { host.close(); await server.stop(); }
}

/** 画面が読む操作で見える、個人の物の名前 */
async function seen(invoke) {
  const names = [], add = (kind, rows) => { for (const { id } of rows) names.push(`${kind}/${id}`); };
  add('channel', (await invoke('channels.list')).channels);
  const bots = (await invoke('bots.list')).bots.filter(bot => !bot.plain);
  add('bot', bots);
  for (const { id } of bots) add('todo', (await invoke('todos.list', { botId: id })).items);
  add('routine', (await invoke('routines.list')).routines);
  add('heading', (await invoke('statuses.list')).map(({ status }) => ({ id: status })));
  return names.sort();
}

/** API キーの読み込みは、作り変えの間に終わる（前に起動したことのあるデータでは、後になることがある） */
async function checkBootNews(t, dir) {
  await oldHome(dir);
  const cut = await serve(dir, ({ server }) => server.lines(/on_change_failed|before initialization/).map(({ line }) => line));
  t.ok('作り変えの間に出た知らせは、受け取る側の用意を待って届き、その後の処理も切れない', !cut.length, cut.join());
}

async function checkFirstRun(t, dir) {
  await oldHome(dir);
  fs.writeFileSync(path.join(dir, 'data-schema.json'), '{"schema":8}');
  const log = 'channels/c_dmowl001.jsonl';
  const raw = JSON.stringify({ op: 'post', post: { id: 'p_000000001aaaaa', channelId: 'c_dmowl001', author: { kind: 'human' }, text: '前の話', at: 100 } }) + '\n';
  fs.writeFileSync(path.join(dir, log), raw);
  const { backup } = ensureDataSchemaSync(dir);
  const index = path.join(dir, 'channels', 'index.json'), kept = fs.readFileSync(index);
  fs.writeFileSync(index, '{');
  const failed = await serve(dir, () => '').catch(error => error.message);
  t.ok('前のファイルが読めない時は、起動を止めて理由を出し、番号を上げない', failed.includes('サーバが起動前に終了した') && failed.includes('新しい形式へ移行できませんでした') && schemaOf(dir) === PLACE_SCHEMA - 1, failed.slice(-600));
  fs.writeFileSync(index, kept);

  const first = await serve(dir, ({ invoke }) => seen(invoke));
  t.ok('直した後の起動で、前の版の物が全部見える', ['channel/c_room0001', 'channel/c_dmowl001', 'bot/b_owl00001', 'heading/進行中', 'heading/済み', 'routine/r_own00001'].every(key => first.includes(key))
    && first.some(key => key.startsWith('todo/')) && !first.includes('bot/b_fox00001') && schemaOf(dir) === PLACE_SCHEMA, first.join());
  const second = await serve(dir, ({ invoke }) => seen(invoke));
  t.ok('次の起動でも同じ物が見える', JSON.stringify(first) === JSON.stringify(second), second.join());
  t.ok('作り変えの失敗から再起動を重ねても、最初の控えに更新前の投稿とチャンネル一覧がそろう',
    fs.readdirSync(dir).filter(n => n.startsWith('backup-schema')).join() === path.basename(backup)
    && schemaOf(backup) === 8 && fs.readFileSync(path.join(backup, log), 'utf8') === raw
    && fs.readFileSync(path.join(backup, 'channels/index.json')).equals(kept));
}

/** 前の版の物が、置き場の合計の上限（50 MB）と 1 件の上限（256 KB）を超えていても起動する */
async function checkBigData(t, dir) {
  await oldHome(dir);
  const line = n => `- ${n} ${'x'.repeat(200_000)}\n`;
  // 記憶と、その履歴で 50 MB を超える。最後の 1 行は、1 件の上限より大きい
  fs.appendFileSync(path.join(dir, 'memory', 'bots', 'b_owl00001.md'), Array.from({ length: 140 }, (_, n) => line(n)).join('') + `- 秘密の覚え ${'y'.repeat(300_000)}\n`);
  const boot = () => serve(dir, async ({ server, invoke }) => {
    const names = await seen(invoke);
    const made = await invoke('channels.create', { name: `after-${names.length}` }).then(() => 'ok', error => error.code ?? error.message);
    return { names, made, news: server.lines(/memory \d/).map(({ line: text }) => text.trim()) };
  }).catch(error => ({ error: error.message.slice(-600) }));
  const first = await boot();
  t.ok('上限を超える前の版のデータでも起動し、続けて書ける', !first.error && first.names.includes('bot/b_owl00001') && first.made === 'ok' && schemaOf(dir) === PLACE_SCHEMA, first.error ?? `${first.names.join()} ${first.made}`);
  if (first.error) return;
  t.ok('残した物は、種類と件数を記録に出し、中身と名前は出さない', first.news.length === 1 && /memory 1, memory_log 1/.test(first.news[0]) && !/秘密|yyy|b_owl/.test(first.news[0]), first.news.join(' / '));
  const second = await boot();
  t.ok('次の起動も同じように動く', !second.error && second.made === 'ok' && !second.news.length, second.error ?? second.made);
}

// ── 移行 ──────────────────────────────────────────────────────

/** OS の鍵のふり。main が居なければ、誰も開けない */
const seal = value => Buffer.from(value).toString('base64'), unseal = value => Buffer.from(value, 'base64').toString();
const osCipher = { status: async () => ({ encrypted: true, backend: 'test' }), encrypt: async value => seal(value), decrypt: async value => unseal(value) };

/** main のふり */
async function connectMain(dataDir) {
  const { pipe, secret } = readLinkInfo(dataDir), main = createServerLink({ pipe, secret, appVersion: '0.0.1' });
  main.on('message', ({ type, id, op, value }) => {
    if (type === 'secret') main.postMessage({ type, id, ok: true, value: op === 'status' ? { available: true, backend: 'test' } : op === 'encrypt' ? seal(value) : unseal(value) });
  });
  await main.connect();
  return main;
}

/** 正本の中の、どのホストの物かの印の全部（チームの物も） */
async function marksIn(dataDir) {
  const store = openItemStore({ file: path.join(dataDir, 'place.db') });
  try {
    const all = await Promise.all([null, 'w'].map(async workspaceId => [...(await readAll({ place: store, scope: scopeOf(workspaceId), viewer })).items.values()]));
    return [...new Set(all.flat().flatMap(item => [hostMarkOf(item), item.kind === 'bot' ? item.data.usualHostId : null]).filter(Boolean))].sort().join();
  } finally { store.close(); }
}

/**
 * デスクトップ版の起こし方。鍵を開ける main は、サーバーの待ち受けが始まってからつながる。
 * 待ち受けの前に鍵を待つ所ができると、起動が終わらずにここで落ちる
 */
async function checkMainLater(t, root) {
  const before = path.join(root, 'before'), plus = await startFakePlus();
  fs.mkdirSync(before);
  const cloud = installPlusPlace(plus, before), pages = installFakePlusWorkspace(plus, { dir: path.join(before, 'plus-pages') });
  plus.state.accounts[ANA] = PLUS_ACCOUNT;
  for (const id of ['w', 'v']) {
    const team = pages.addWorkspace({ name: id, role: 'member' });
    pages.state.workspaces.delete(team.tenantId);
    team.tenantId = id;
    pages.state.workspaces.set(id, team);
  }
  const signedIn = hostOn({ dataDir: before, plus, capture: path.join(root, 'later.log') });
  try {
    await signedIn.start();
    await signedIn.signIn(ANA);
    await signedIn.stop();
    const login = await createSecretStore({ file: path.join(before, 'plus-secrets.json'), cipher: plainCipher }).get('plus:session');
    for (const [what, options] of [['ログイン中でリモートを使う人', { login, remote: true }], ['ログアウト中でリモートを使う人', { remote: true }], ['ログイン中でリモートを使わない人', { login }], ['どちらも使わない人', {}],
      ['どちらも使わず、台帳をほかのプログラムが開いている人', { busy: true }]]) {
      await checkBoots(t, { root, what, plus, dataDir: path.join(root, `later-${what}`), ...options });
    }
  } finally {
    await plus.close();
    cloud.close();
    pages.close();
  }
}

async function checkBoots(t, { root, what, plus, dataDir, login, remote, busy }) {
  const runtime = path.join(root, 'runtime', path.basename(dataDir)), saved = name => JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  await oldHome(dataDir);
  if (login) await createSecretStore({ file: path.join(dataDir, 'plus-secrets.json'), cipher: osCipher }).set('plus:session', login);
  // 答えないと困る鍵が、ほかの置き場にもある
  for (const name of ['mcp', 'agent-account', 'compat-endpoint', 'voice', 'api-key']) await createSecretStore({ file: path.join(dataDir, `${name}-secrets.json`), cipher: osCipher }).set('x', 'y');
  let key = null;
  if (remote) {
    const store = createRemoteStore({ dataDir, cipher: osCipher });
    key = (await store.identity()).hostId;
    await store.saveSettings({ enabled: true, relayUrl: plus.url, hostName: 'desk' });
  }
  /**
   * main をつながずに起こし、early を聞いてから main をつなぎ、late を聞いて終わらせる。
   * busy なら、main がつながってからの短い間、ほかのプログラム（ウイルス対策など）が台帳を開いている。Windows では、その間は置き換えられない
   */
  async function boot(early, late, busy = false) {
    let server, client, main;
    try {
      server = await startServer({ dataDir, timeoutMs: 30_000, env: { ...env, PLEIAD_PLUS_API: plus.url, PLEIAD_HANDOVER: 'on', PLEIAD_RUNTIME_ROOT: runtime } });
      client = await open({ port: server.port, token: server.token });
      const cmd = (...args) => client.cmd(...args), invoke = (op, args = {}) => cmd('invoke', { op, args }), log = () => server.tail(30);
      const first = await early({ cmd, invoke });
      const reader = busy && fs.openSync(path.join(dataDir, 'data-place.json'), 'r');
      try {
        main = await connectMain(dataDir);
        if (busy) await sleep(1500);
      } finally { if (busy) fs.closeSync(reader); }
      await late({ cmd, invoke, log }, first);
      client.close();
      main.postMessage({ type: 'shutdown', stopHeld: true });
      await until(() => server.child.exitCode !== null, 'サーバーの終了');
      t.ok(`${what}: main から終わらせると、保存先を閉じてから終わる`, server.child.exitCode === 0 && !server.lines(/could not close|後片付けに失敗/).length, server.tail(10));
    } finally {
      client?.close();
      main?.leave();
      await server?.stop();
      await cleanupTestHolder(dataDir, runtime);
    }
  }
  /** このホストの物として動く bot とルーティン */
  const running = async ({ invoke }) => [...(await invoke('bots.list')).bots.map(bot => [bot.id, bot.onMainHost]),
    ...(await invoke('routines.list')).routines.map(routine => [routine.id, routine.runsHere])].filter(([, here]) => here !== undefined).map(row => row.join('=')).sort().join();
  /** 止まっていた間のルーティンの実行（部屋のもの） */
  const runs = async ({ invoke }) => (await invoke('channels.read', { channelId: 'c_room0001' })).posts.filter(post => post.routine).map(({ routine }) => `${routine.routineId}=${routine.missed ?? routine.reason}`).sort().join();
  /** ログインしていれば、このホストの鍵ができて、その番号に替わるまで待つ */
  const readyState = async (stable, log) => {
    let host, unread;
    const read = () => {
      ({ unread } = saved('data-place.json'));
      host = fs.existsSync(path.join(dataDir, 'place-host.json')) ? saved('place-host.json') : null;
      const one = host?.people[host.now];
      return !unread && one && !one.was.length && (!login || one.id !== stable) ? host : null;
    };
    return until(read, '鍵とログインを読む').catch((error) => { throw new Error(`${error.message} unread=${unread} ${JSON.stringify(host)} stable=${stable}\n${log()}`); });
  };
  let id, works, mine, another;

  await boot(async (host) => {
    const names = await seen(host.invoke), stable = fs.readFileSync(path.join(dataDir, 'own-host-id'), 'utf8').trim();
    works = await running(host);
    const { current } = await host.invoke('place.status');
    t.ok(`${what}: 上げた後の最初の起動は、main を待たずに作り変えが終わり、前の版の物がこのホストの物として見える`, schemaOf(dataDir) === PLACE_SCHEMA && names.includes('channel/c_room0001') && current.id === 'pc'
      && !works.includes('=false') && !fs.existsSync(path.join(dataDir, 'place-host.json')) && await marksIn(dataDir) === stable, `${names.join()} ${works} ${await marksIn(dataDir)}`);
    return { names, stable };
  }, async (host, { names, stable }) => {
    if (login) await until(async () => (await host.invoke('place.status')).ask === 'plus', 'Plus へ移すかを聞く');
    const { now, people } = await readyState(stable, host.log);
    ({ id } = people[now]);
    const { hostId } = await host.cmd('remoteStatus'), ledger = saved('data-place.json');
    t.ok(`${what}: main がつながると、番号と、チームの物も含めた印の全部が、本当の番号に替わる`, id === (key ?? hostId ?? stable) && await marksIn(dataDir) === id && await running(host) === works, `${id} ${await marksIn(dataDir)} ${await running(host)} stable=${stable} ${hostId}`);
    await until(async () => (await runs(host)).split(',').length >= 2, '止まっていた間のルーティン');
    await sleep(300);
    t.ok(`${what}: 起動の途中で番号が替わっても、止まっていた間のルーティンは 1 回ずつ動く`, await runs(host) === 'r_own00001=true,r_plain001=true', await runs(host));
    t.ok(`${what}: 物の持ち主が正しい`, ledger.user === (login ? ANA : null) && ledger.holds.pc.owner === ledger.user && ledger.teams.w.owner === ledger.user);
    const status = await host.invoke('place.status');
    t.ok(`${what}: 同じ物が、この PC の物として見える`, status.current.id === 'pc' && !status.left.length && same(await seen(host.invoke), names), JSON.stringify(status));
    if (login && remote) {
      mine = (await importChat(host.invoke, '本人の会話')).sessionId;
      another = (await importChat(host.invoke, '前の人の会話')).sessionId;
    }
  }, busy);

  const kept = saved('place-host.json');
  if (another) {
    const disk = openData(dataDir);
    try {
      const table = conversationTable(disk.db);
      table.save([[another, JSON.stringify({ ...table.loadAll()[another], hold: `plus:${BEN}` })]]);
    } finally { disk.release(); }
  }
  const from = plus.state.calls.length;
  await boot(async (host) => {
    if (mine) {
      const ids = (await host.cmd('listSessions')).map(row => row.id);
      t.ok('鍵を待つ間は本人の会話だけが見え、ログアウトと扱わない', ids.includes(mine) && !ids.includes(another) && (await host.cmd('plusStatus')).loginKnown === false);
      t.ok('鍵を待つ間に一覧を送らない', !plus.state.calls.slice(from).some(call => call.path.startsWith('/v1/rows/')));
    }
    t.ok(`${what}: 次の起動は、main がつながる前から本当の番号で動き、覚えた番号も持ち主も書き換えない`, await running(host) === works && await marksIn(dataDir) === id
      && same(saved('place-host.json'), kept) && saved('data-place.json').user === (login ? ANA : null) && (await host.invoke('place.status')).current.id === 'pc', `${await running(host)} ${await marksIn(dataDir)}`);
  }, async (host) => {
    if (login) await until(async () => (await host.cmd('plusStatus')).signedIn, 'ログインを読む');
    await sleep(500);
    t.ok(`${what}: main がつながった後も同じ`, same(saved('place-host.json'), kept) && await marksIn(dataDir) === id && await running(host) === works && saved('data-place.json').user === (login ? ANA : null));
  });
}

const { createServerLink, readLinkInfo } = createRequire(import.meta.url)('../../desktop/server-link.cjs');
const { createRowStores } = createRequire(import.meta.url)('../../desktop/row-stores.cjs');
const ANA = PLUS_ACCOUNT.uid, BEN = 'user-2';
const grace = { ...PLUS_ACCOUNT, personalAccess: { mode: 'read_only', reason: 'ended', readOnlyUntil: '2027-01-22' } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function until(ok, what, ms = 20_000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    last = await ok();
    if (last) return last;
  }
  throw new Error(`timeout: ${what}`);
}

/** 本物の中継。onWrite は、正本への書き込みを 1 回受けるたびに、入れた後で呼ぶ */
export async function openRelay(dir) {
  const rows = await openRows({ dataDir: dir }), hooks = { onWrite: null }, { read, write } = rows.items;
  rows.items.read = async (...args) => {
    await hooks.beforeRead?.(args[2]);
    return read(...args);
  };
  rows.items.write = async (scope, viewer, items) => {
    const save = () => write(scope, viewer, items);
    const result = await (hooks.write ? hooks.write(items, save) : save());
    await hooks.onWrite?.(items);
    return result;
  };
  const enrollSecret = randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret, logger: () => {}, rows });
  const { port } = await relay.listen(0, '127.0.0.1');
  return { hooks, enrollSecret, items: rows.items, url: `http://127.0.0.1:${port}`, close: () => relay.close() };
}

/** 止めて起こし直しても、同じデータと同じ Plus につながるホスト 1 台 */
export function hostOn({ dataDir, plus, capture, relayUrl, more }) {
  let server, client;
  const cmd = (...args) => client.cmd(...args), invoke = (op, args = {}) => cmd('invoke', { op, args });
  const status = () => invoke('place.status');
  return {
    cmd, invoke, status, get client() { return client; }, get port() { return server.port; }, get token() { return server.token; },
    async start() {
      server = await startServer({ dataDir, timeoutMs: 60_000, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
        env: { ...env, PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry', PLEIAD_RELAY_URL: relayUrl, ...more } });
      client = await open({ port: server.port, token: server.token });
    },
    async stop() {
      client?.close();
      await server?.stop();
    },
    log: () => server.lines(/place:/).map(({ line }) => line.trim()).join(' / '),
    kill: () => server.kill(),
    async signIn(uid) {
      plus.state.nextLogin = { uid, email: `${uid}@example.com` };
      const opened = () => (fs.existsSync(capture) ? fs.readFileSync(capture, 'utf8').trim().split('\n') : []), before = opened().length;
      await cmd('plusLogin');
      await fetch(await until(() => opened().length > before && opened().at(-1), 'ログインのページ'));
      await until(async () => { const now = await cmd('plusStatus'); return now.signedIn && now.uid === uid && now.account; }, 'ログイン');
    },
    signOut: () => cmd('plusLogout'),
    /** 頼んで、終わるまで待つ */
    async move(request) {
      await invoke('place.start', request);
      const { move } = await until(async () => { const now = await status(); return now.move?.status !== 'running' && now; }, '移行');
      if (move?.status === 'done') await invoke('place.closeMove');
      return move;
    },
    at: (id, what) => until(async () => { const now = await status(); return now.current.id === id && now.current.link === 'ok' && now; }, what),
  };
}

/** 件数のうち、チャットを除く分。スレッドは、見本のルーティンが動くと増える */
const itemsOf = ({ sessions: _sessions, ...contents }) => contents;

/** このホストの機能が読む、個人の物の全部。組み込みの bot は、どの人にも同じ物が出る */
async function used({ invoke }) {
  const names = [];
  for (const { id, kind } of (await invoke('channels.list')).channels) names.push(`${kind}/${id}`);
  for (const { id, plain } of (await invoke('bots.list')).bots) {
    if (plain) continue;
    names.push(`bot/${id}`);
    for (const memory of await invoke('memory.list', { layer: id })) names.push(`memory/${memory.id}`);
  }
  for (const { id } of (await invoke('routines.list')).routines) names.push(`routine/${id}`);
  for (const { status, icon } of await invoke('statuses.list')) names.push(`heading/${status}${icon}`);
  return names.sort();
}

/** 画面が読むページの題。断られたら HTTP の状態 */
async function titlesOn(host, place) {
  const response = await fetch(`http://127.0.0.1:${host.port}/workspace-data/listPages`, { method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `${MAIN_COOKIE}=${host.token}` }, body: JSON.stringify({ all: true, place }) });
  return response.ok ? (await response.json()).map(({ title }) => title).sort() : response.status;
}

async function checkInterrupted(t, root, target) {
  const dataDir = path.join(root, 'home'), relay = await openRelay(path.join(root, 'relay')), plus = await startFakePlus();
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'pages') });
  const host = hostOn({ dataDir, plus, capture: path.join(root, 'opened.log'), relayUrl: relay.url });
  const own = target === 'server', hooks = own ? relay.hooks : cloud.hooks;
  const key = own ? 'server:' + relay.url : 'plus:' + ANA;
  plus.state.accounts[ANA] = PLUS_ACCOUNT;
  try {
    await oldHome(dataDir);
    await host.start();
    await host.signIn(ANA);
    await until(async () => (await host.status()).ask === 'plus', '保存先の確認');
    await host.move({ kind: 'move', from: 'current', to: 'plus' });
    if (own) {
      await host.cmd('setRemoteSettings', { enrollSecret: relay.enrollSecret, enabled: true, hostName: 'desk' });
      await until(async () => (await host.cmd('remoteStatus')).links.own.state === 'connected', '中継への接続');
      await host.move({ kind: 'move', from: 'current', to: 'server' });
    }
    await host.at(key, target);
    const room = { kind: 'channel', channelId: 'channel-1' };
    const made = await host.invoke('callPages.save', { hostId: 'host-1', offset: 0, complete: true, selfId: 'person-1', selfName: 'Self', posts: [],
      call: { callId: 'call-' + target, room, channelId: room.channelId, channelName: 'Channel', threadId: 'start-1', startId: 'start-1', noticeId: 'end-1',
        startedAt: 1_800_000_000_000, endedAt: 1_800_000_060_000, workspaceId: null, keep: true } }).catch(error => ({ error: error.code ?? error.message }));
    const titles = await titlesOn(host, target);
    t.ok(`終わった通話の記録を、今の保存先（${target}）のページに作る`, Array.isArray(titles) && titles.includes(made.title), JSON.stringify({ made, titles }));
    for (const saved of [false, true]) {
      const text = target + (saved ? ' 保存済み' : ' 未着'), gate = Promise.withResolvers(), offline = Promise.withResolvers();
      let waiting = false, writes = 0;
      hooks.write = async (items, save) => {
        if (!items.some(item => item.kind === 'memory' && item.data?.text === text)) return save();
        const first = !waiting;
        if (first && !saved) {
          waiting = true;
          await gate.promise;
          return { conflicts: [] };
        }
        const result = await save();
        if (result.revs) writes++;
        if (first) { waiting = true; await gate.promise; }
        return result;
      };
      const writing = host.invoke('memory.write', { layer: 'b_owl00001', text });
      try {
        await until(() => waiting, text);
        if (!saved) {
          plus.state.accounts[ANA] = grace;
          await host.cmd('plusBillingRefresh');
          t.ok(target + ' は契約だけが変わっても書き込みを打ち切らない',
            await Promise.race([writing.then(() => false), sleep(300).then(() => true)]));
          plus.state.accounts[ANA] = PLUS_ACCOUNT;
        }
        // 打ち切った直後の読み直しにも、前のサーバーは応答しない。
        if (own) hooks.beforeRead = () => offline.promise;
        await host.signIn(BEN);
        const changed = until(async () => (await host.status()).current.kind === 'this-pc', text, 3000).catch(() => false);
        const switched = await Promise.race([changed, sleep(3500).then(() => false)]);
        offline.resolve();
        t.ok(text + ' の応答を待たずに別の人に替わる', switched);
        const held = await Promise.race([writing, sleep(500).then(() => null)]);
        t.ok(text + ' の応答を待たずに手元に保存できる', Boolean(held));
        if (!switched || !held) return;
        const { id } = held;
        t.ok(text + ' は別の人に渡らない', !(await used(host)).includes('memory/' + id) && !(await cloud.memories(BEN)).includes(id));
        await host.signOut();
        await host.signIn(ANA);
        await host.at(key, '書いた人が戻る');
        await until(() => writes, text + ' の再送');
        t.ok(text + ' は本人の保存先に一度だけ届く', writes === 1 && (await used(host)).includes('memory/' + id));
      } finally {
        offline.resolve();
        delete hooks.beforeRead;
        gate.resolve();
        await writing.catch(() => {});
        delete hooks.write;
      }
    }
    if (own) for (const logout of [false, true]) {
      const blocked = Promise.withResolvers();
      const reads = [];
      hooks.beforeRead = query => { reads.push(query.kinds?.join() ?? 'all'); return blocked.promise; };
      try {
        plus.state.accounts[ANA] = grace;
        await host.cmd('plusBillingRefresh');
        await until(() => reads.length, '自分のサーバーの読み取り待ち');
        if (logout) {
          await host.signOut();
          await until(() => reads.length > 1, 'ログアウト後に再び自分のサーバーを読む');
        }
        const beforeLogin = reads.length;
        await host.signIn(BEN);
        const changed = until(async () => (await host.status()).current.kind === 'this-pc', target, 3000).catch(() => false);
        t.ok(logout ? 'ログアウト後の読み取りを待たず別の人に替わる' : '自分のサーバーの読み取りを待たず別の人に替わる',
          await Promise.race([changed, sleep(3500).then(() => false)]), reads.join(' → '));
        t.ok('切り替え中に前の人のサーバーを読み直さない', reads.length === beforeLogin, reads.join(' → '));
      } finally {
        delete hooks.beforeRead;
        blocked.resolve();
      }
      plus.state.accounts[ANA] = PLUS_ACCOUNT;
      await host.signOut();
      await host.signIn(ANA);
      await host.at(key, '同じサーバーへ戻る');
      t.ok('戻った人が同じサーバーから読める', (await used(host)).includes('bot/b_owl00001'));
    }
  } finally {
    await host.stop();
    await relay.close();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

async function checkMoves(t, root) {
  const dataDir = path.join(root, 'home'), relay = await openRelay(path.join(root, 'relay')), plus = await startFakePlus();
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'plus-pages') });
  plus.state.accounts[ANA] = PLUS_ACCOUNT;
  await oldHome(dataDir);
  const store = openWorkspaceStore(dataDir);
  store.createPage({ title: '日誌' });
  store.close();
  // 環境変数の URL は、書いた人の形のまま届く
  const host = hostOn({ dataDir, plus, capture: path.join(root, 'opened.log'), relayUrl: relay.url.replace('http', 'HTTP') + '/' });
  const serverId = `server:${relay.url}`;
  let device;
  try {
    await host.start();
    const start = await used(host), { current } = await host.status();
    t.ok('ログインする前は、この PC の正本', current.id === 'pc' && current.kind === 'this-pc' && same(itemsOf(current.contents), { channels: 1, bots: 1, pages: 1, memories: 1 }) && start.length >= 8, `${JSON.stringify(current)} ${start.join(' ')}`);
    const kept = async (what, id) => {
      const now = await host.at(id, what), names = await used(host);
      t.ok(`${what}: 一覧・チャンネル・bot・記憶・ルーティン・見出し・ページが同じ`, same(names, start) && same(itemsOf(now.current.contents), itemsOf(current.contents)), `${JSON.stringify(now.current)} ${names.join(' ')}`);
    };

    async function checkLocalSend(kind) {
      plus.state.refreshError = 'TOKEN_EXPIRED';
      await host.stop();
      await host.start();
      await until(async () => (await host.cmd('plusStatus')).error?.code === 'relogin', '期限切れ');
      await until(async () => (await host.status()).current.kind === kind, kind);
      const { sessionId } = await host.cmd('newSession', { backend: 'fake', cwd: dataDir });
      const result = await host.cmd('sendMessage', { sessionId, messageId: randomUUID(), prompt: 'echo:local' });
      t.ok('期限切れでも画面から送れる ' + kind, Boolean(result));
      plus.state.refreshError = null;
      await host.signIn(ANA);
    }
    const said = await host.invoke('channels.post', { channelId: 'c_home0001', text: 'ana のひとこと' });
    const posts = async () => (await host.invoke('channels.read', { channelId: 'home' })).posts.map(({ text }) => text).join();

    // Plus へ
    await host.signIn(ANA);
    const asked = await until(async () => { const now = await host.status(); return now.ask === 'plus' && now; }, 'Plus へ移すかを聞く');
    t.ok('ログインすると、データを動かさずに、移すかを聞く', asked.current.id === 'pc' && asked.split === null && same(await used(host), start));
    const mark = host.client.mark();
    const toPlus = await host.move({ kind: 'move', from: 'current', to: 'plus' });
    t.ok('Plus への移行が終わり、状態の変化が画面へ届く', toPlus?.status === 'done' && host.client.events.slice(mark).some(event => event.type === 'placeChanged'), `${JSON.stringify(toPlus)} ${host.log()}`);
    await kept('Plus へ移した後', `plus:${ANA}`);
    t.ok('移した後のこの PC の控えは、今のデータとして出ない', (await host.status()).previous?.kind === 'this-pc' && !(await host.status()).left.length);
    t.ok('ページは Plus にある', (await openTitles(pages.state.dataDir)).join() === '日誌');
    t.ok('この PC に残る控えのページは、画面にも出さない', await titlesOn(host, 'pc') === 503 && await titlesOn(host, 'server') === 503);
    const { hostId } = await host.cmd('remoteStatus');
    const beforeImport = (await host.status()).current.contents.sessions;
    const { sessionId: carried } = await importChat(host.invoke, '引き継いだ会話');
    await importChat(host.invoke, 'もう一つの会話');
    cloud.rows[ANA] = [hostId, hostId, 'another'].map((id, n) => ({ hostId: id, id: `s${n}` }));
    await host.stop();
    const disk = openData(dataDir);
    try { t.ok('引き継いだ会話に作成時の保存先が残る', conversationTable(disk.db).loadAll()[carried]?.hold === `plus:${ANA}`); }
    finally { disk.release(); }
    await host.start();
    await kept('起動し直した後', `plus:${ANA}`);
    const counted = await until(async () => { const now = (await host.status()).current; return now.contents.sessions === beforeImport + 3 && now; }, 'Plus のチャットを数える');
    t.ok('この PC の会話は手元で数え、Plus の一覧からほかの PC の分だけを足す', counted.otherHostSessions === 1 && counted.cloudSessions === 0, JSON.stringify(counted));
    const back = await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
    t.ok('この PC への移行が終わる', back?.status === 'done', `${JSON.stringify(back)} ${host.log()}`);
    const home = (await host.status()).current.id;
    await kept('この PC へ戻した後', home);

    await checkLocalSend('this-pc');
    // 自分のサーバーへ。最初の書き込みの直後に落ちる
    await host.cmd('setRemoteSettings', { enrollSecret: relay.enrollSecret, enabled: true, hostName: 'desk' });
    const linked = () => until(async () => (await host.cmd('remoteStatus')).links.own.state === 'connected', '中継への接続');
    await linked();
    relay.hooks.onWrite = async () => { relay.hooks.onWrite = null; await host.kill(); };
    await host.invoke('place.start', { kind: 'move', from: 'current', to: 'server' }).catch(() => {});
    await until(() => relay.hooks.onWrite === null, '移行の途中で落ちる');
    await host.start();
    await linked();
    await kept('写す途中で落ちて、起動し直した後', home);
    t.ok('途中の移行は、終わりも失敗もせずに片付く', (await host.status()).move === null);
    const toServer = await host.move({ kind: 'move', from: 'current', to: 'server' });
    t.ok('もう一度頼むと、自分のサーバーへ移る', toServer?.status === 'done', `${JSON.stringify(toServer)} ${host.log()}`);
    await kept('自分のサーバーへ移した後', serverId);
    t.ok('画面が、サーバーのページを読む', same(await titlesOn(host, 'server'), ['日誌']) && await titlesOn(host, 'pc') === 503);

    await checkLocalSend('server');
    await linked();
    // 画面が作る名前（desktop/row-stores.cjs）
    const offer = await host.cmd('remotePairingStart'), from = host.client.mark();
    const pairing = pairDevice({ payload: offer.payload, name: 'laptop' });
    const { request } = await host.client.waitFor(event => event.type === 'remotePairing' && event.phase === 'request', { from });
    await host.cmd('remotePairingApprove', { id: request.id });
    const creds = await pairing.result;
    const stores = createRowStores({ usesPlus: () => true, workerRequest: async () => ({ uid: (await host.cmd('plusStatus')).uid, apiBase: plus.url }),
      device: async () => ({ store: { hosts: async () => [{ hostId: creds.hostId, via: 'own' }], credentials: async () => creds } }) });
    const targets = (await stores.stores()).map(({ target }) => target);
    t.ok('保存先の名前は、画面が端末の資格とログインから作る名前と同じ文字になる', targets.includes(serverId) && targets.includes(`plus:${ANA}`), targets.join(' '));

    // ほかの PC からつないだ持ち主
    device = await connectDevice(creds);
    const socket = await device.ws('/ws');
    const remote = async (op, args = {}) => {
      const id = randomUUID();
      await socket.send(JSON.stringify({ kind: 'command', command: 'invoke', id, args: { op, args } }));
      for (;;) {
        const reply = JSON.parse(await socket.next());
        if (reply.id === id) return reply;
      }
    };
    const far = await remote('place.status');
    t.ok('持ち主本人がほかの PC からつなぐと、この PC の保存先が見える', JSON.stringify(far).includes(serverId), JSON.stringify(far).slice(0, 300));

    // 決める 1 回の書き込みの直後に落ちる。頼むのは、つないでいる持ち主
    relay.hooks.onWrite = async (items) => {
      if (!items.some(({ kind, data }) => kind === CLOSED && data?.to)) return;
      relay.hooks.onWrite = null;
      await host.kill();
    };
    await remote('place.start', { kind: 'move', from: 'current', to: 'this-pc' }).catch(() => {});
    await until(() => relay.hooks.onWrite === null, '決めた直後に落ちる');
    device.close();
    await host.start();
    const settled = await until(async () => { const now = await host.status(); return now.current.kind === 'this-pc' && now; }, '続きから終わる');
    await kept('ほかの PC から頼み、決めた直後に落ちて、起動し直した後', settled.current.id);

    // 人の入れ替わり
    await host.move({ kind: 'move', from: 'current', to: 'plus' });
    await kept('もう一度 Plus へ移した後', `plus:${ANA}`);
    const channelId = 'c_room0001';
    await host.invoke('bots.update', { botId: 'b_owl00001', backend: 'fake', folders: [{ path: ROOT, access: 'rw' }] });
    const { threadId } = await carry(host.invoke, { channelId, last: true, chunk: JSON.stringify({
      workspaceId: null, channelId, title: '前の人のスレッド', botIds: ['b_owl00001'],
      messages: [{ role: 'user', text: '前の人の投稿', postId: 'p_before01' }],
    }) });
    const sources = [{ sessionId: carried }, { channelId, threadId }];
    for (const source of sources) await carry(host.invoke, source);
    await host.signOut();
    const nobody = await until(async () => { const now = await host.status(); return now.current.id === null && now; }, 'ログインの画面');
    const mine = name => start.includes(name);
    t.ok('ログアウトすると、何も見えない', !(await used(host)).some(mine) && !nobody.left.length && nobody.previous === null && same(nobody.current.contents, { sessions: 0, channels: 0, bots: 0, pages: 0 }), JSON.stringify(nobody));
    // 偽の Plus のページは人ごとに分かれていないので、別の人の間は外す
    const workspace = pages.state.workspaces.get(pages.state.tenantId);
    pages.state.workspaces.delete(pages.state.tenantId);
    await host.signIn(BEN);
    const other = await until(async () => { const now = await host.status(); return now.current.id && now; }, '別の人の保存先');
    const denied = await Promise.all(sources.map(source => carry(host.invoke, source).then(() => false, error => error.code ?? error.message)));
    t.ok('別の人には前の人のチャットもスレッドも引き継げない', denied[0] === 'SESSION_NOT_FOUND' && denied[1] === 'CHANNEL_NOT_FOUND', JSON.stringify(denied));
    t.ok('別の人でログインすると、前の人の物も、あることも見えない', other.current.kind === 'this-pc' && ![settled.current.id, home, 'pc'].includes(other.current.id) && !other.left.length && other.previous === null
      && !(await used(host)).some(mine) && other.current.contents.pages === 0, `${JSON.stringify(other)} ${(await used(host)).join(' ')}`);
    t.ok('前の人のページも、この PC とサーバーのどちらからも見えない', same(await titlesOn(host, 'pc'), []) && await titlesOn(host, 'server') === 503);
    const made = await host.invoke('channels.create', { name: 'ben' });
    await host.invoke('channels.post', { channelId: 'home', text: 'ben のひとこと' });
    await host.stop();
    await host.start();
    await host.at(other.current.id, '別の人のまま起動する');
    t.ok('起動し直しても、別の人の物だけ', (await used(host)).includes(`channel/${made.id}`) && !(await used(host)).some(mine));

    // ほかの PC の一時チャットが、もう Plus にある
    plus.state.accounts[BEN] = { ...PLUS_ACCOUNT, uid: BEN };
    pages.state.workspaces.set(pages.state.tenantId, workspace);
    await cloud.put(BEN, [{ kind: 'channel', id: 'c_homeplus1', base: 0, data: { ...SAMPLES.channel, people: undefined, name: 'home', home: true } }]);
    await host.stop();
    await host.start();
    await until(async () => (await host.status()).ask === 'plus', '契約した後に聞く');
    const added = await host.move({ kind: 'add', from: 'current', to: 'plus' });
    await host.invoke('channels.post', { channelId: 'home', text: '移した後のひとこと' });
    const homes = async () => (await host.invoke('channels.list')).channels.filter(({ home }) => home).map(({ id }) => id).join();
    const live = [await homes(), await posts()];
    await host.stop();
    await host.start();
    await host.at(`plus:${BEN}`, '追加した後の起動');
    t.ok('一時チャットは Plus の方に寄り、この PC のスレッドは、動いている間も起動し直した後も付いてくる', added?.status === 'done' && live[0] === 'c_homeplus1' && live[1] === 'ben のひとこと,移した後のひとこと'
      && await homes() === live[0] && await posts() === live[1], `${JSON.stringify(added)} ${live.join(' ')} / ${await homes()} ${await posts()} ${host.log()}`);
    await host.signOut();
    await host.signIn(ANA);
    await kept('元の人でログインし直した後', `plus:${ANA}`);
    t.ok('この PC にあるスレッドは、何度移しても、人が替わっても残る', said.id && await posts() === 'ana のひとこと', await posts());

    await host.cmd('authLogin', { backend: 'fake' });
    await host.cmd('completeSetup', { backend: 'fake' });
    await host.move({ kind: 'move', from: 'current', to: 'this-pc' });
    const bot = await host.invoke('bots.create', { name: 'Night', backend: 'fake' });
    const room = await host.invoke('channels.create', { name: 'night', members: [bot.id] });
    const routine = await host.invoke('routines.create', { name: 'night', prompt: 'echo:night', paused: true,
      botId: bot.id, channelId: room.id, trigger: { kind: 'cron', expr: '* * * * *' } });
    await host.move({ kind: 'move', from: 'current', to: 'plus' });
    const changePlan = async account => {
      plus.state.accounts[ANA] = account;
      await host.cmd('plusBillingRefresh');
    };
    const chat = await host.cmd('newSession', { backend: 'fake', cwd: dataDir });
    const send = () => host.cmd('sendMessage', { sessionId: chat.sessionId, messageId: randomUUID(), prompt: 'echo:person' });
    const planned = await host.invoke('sessions.scheduleSend', { sessionId: chat.sessionId, prompt: 'echo:later', at: Date.now() + 600000 });
    await changePlan(grace);
    const blocked = await send().then(() => null, e => e.message);
    t.ok('契約終了後の30日間は人の送信を断る', Boolean(blocked), String(blocked));
    for (const [op, args] of [
      ['channels.post', { channelId: 'home', text: 'person' }],
      ['channels.post', { channelId: 'c_dmowl001', text: 'person' }],
      ['channels.edit', { channelId: 'c_home0001', postId: said.id, text: 'edit' }],
      ['channels.schedulePost', { channelId: room.id, clientId: randomUUID(), text: 'person', at: Date.now() + 600000 }],
      ['sessions.scheduleSend', { sessionId: chat.sessionId, prompt: 'person', at: Date.now() + 600000 }],
      ['sessions.resume', { sessionId: chat.sessionId }],
      ['sessions.sendScheduledNow', { id: planned.id }],
    ]) {
      const error = await host.invoke(op, args).then(() => null, e => e.message);
      t.ok('読むだけの間は画面から断る ' + op, blocked && error === blocked, String(error));
    }
    await changePlan(PLUS_ACCOUNT);
    await host.invoke('sessions.cancelSchedule', { id: planned.id });
    t.ok('契約を再開すると開き直さず送れる', Boolean(await send()));
    for (const to of ['this-pc', 'server']) {
      await changePlan(grace);
      const moved = await host.move({ kind: 'move', from: 'current', to });
      t.ok('読むだけの間も移行できる ' + to, moved?.status === 'done' && (await host.status()).current.kind === to, JSON.stringify(moved));
      t.ok('契約を再開せず移行後すぐ送れる ' + to, Boolean(await send()));
      await changePlan(PLUS_ACCOUNT);
      await host.move({ kind: 'move', from: 'current', to: 'plus' });
    }
    await changePlan(grace);
    const held = await host.invoke('memory.write', { layer: bot.id, text: '契約の再開まで手元に残す' });
    const previousItems = await used(host);
    t.ok('読むだけの間に記憶を手元だけにためた', previousItems.includes('memory/' + held.id) && !(await cloud.memories(ANA)).includes(held.id));
    // 通知の後の読み取りを止めたままログアウトする。
    const pendingRead = Promise.withResolvers();
    let reading = false;
    cloud.hooks.beforeRead = (uid, query) => {
      if (uid === ANA && query.since > 0) { reading = true; return pendingRead.promise; }
    };
    try {
      await cloud.put(ANA, [{ kind: 'heading', id: 'signal', base: 0, data: SAMPLES.heading }]);
      await until(() => reading, 'Plus の応答待ち');
      await host.signOut();
      const detached = await until(async () => (await host.status()).current.id === null, '記憶をためた後のログアウト', 3000).catch(() => false);
      t.ok('Plus が応答しなくてもログアウトできる', detached);
    } finally {
      delete cloud.hooks.beforeRead;
      pendingRead.resolve();
    }
    await until(async () => (await host.status()).current.id === null, '記憶をためた後のログアウト');
    t.ok('ログアウト後は前の人の物が見えない', !(await used(host)).some(name => previousItems.includes(name)));
    await host.signIn(BEN);
    await host.at(`plus:${BEN}`, '別の人の Plus を開く');
    const benItems = await used(host);
    t.ok('別の人のチャンネルが開き、前の人のチャンネル・bot・記憶は見えない',
      benItems.includes('channel/' + made.id) && !benItems.some(name => previousItems.includes(name)) && !(await cloud.memories(BEN)).includes(held.id), benItems.join());
    await host.signOut();
    await host.signIn(ANA);
    await host.at(`plus:${ANA}`, '記憶をためた人が戻る');
    await changePlan(PLUS_ACCOUNT);
    t.ok('戻った人の契約を再開するとその人の Plus にだけ届く',
      await until(async () => (await cloud.memories(ANA)).includes(held.id), '保留した記憶') && !(await cloud.memories(BEN)).includes(held.id));
    await sleep(1200); // 再送後の写しがディスクに残ってから、オフラインで起動する
    const beforeExpiry = await used(host);
    // 期限切れは、ログアウトではない
    plus.state.refreshError = 'TOKEN_EXPIRED';
    await host.stop();
    await host.start();
    await until(async () => (await host.cmd('plusStatus')).error?.code === 'relogin', '期限切れ');
    await sleep(300);
    const expired = await host.status();
    const { sessionId } = await host.cmd('newSession', { backend: 'fake', cwd: dataDir });
    const rejected = async request => request.then(() => false, e => e.message);
    const refusal = await rejected(host.cmd('sendMessage', { sessionId, messageId: randomUUID(), prompt: 'person' }));
    t.ok('Plus 期限切れで画面の発言を断る', Boolean(refusal), String(refusal));
    for (const channelId of ['home', 'c_home0001', 'c_dmowl001', 'c_room0001']) {
      const reason = await rejected(host.invoke('channels.post', { channelId, text: 'person' }));
      t.ok('Plus 期限切れで人の投稿を断る ' + channelId, refusal && reason === refusal, String(reason));
    }
    t.ok('ログインの期限が切れても、写しが読める', expired.current.id === `plus:${ANA}` && same(await used(host), beforeExpiry), JSON.stringify(expired.current));
    const reply = await rejected(host.invoke('channels.post', { channelId: 'c_home0001', threadId: said.id, text: 'person' }));
    t.ok('Plus 期限切れでスレッドの返信を断る', reply === refusal);
    const run = prompt => host.client.runTurn({ backend: 'fake', cwd: dataDir, prompt }, { ms: 15000 });
    const call = (name, args) => JSON.stringify({ name, arguments: args });
    const sent = await run('control:' + call('call_op', { op: 'sessions.send', args: { sessionId, text: 'echo:night' } }));
    t.ok('期限切れでも sessions.send を受け付ける', sent.events.some(e => e.type === 'tool.result' && e.text.includes('messageId')), JSON.stringify(sent.events.filter(e => e.type === 'tool.result')));
    await run('ply:' + call('pleiad_delegate', { backend: 'fake', kind: 'mechanical', title: 'night', task: 'echo:child' }));
    t.ok('期限切れでも委譲した子が完了する', await until(async () => (await host.cmd('agentTasks')).some(row => row.status === 'completed'), '子の会話'));
    await host.invoke('routines.run', { routineId: routine.id });
    t.ok('期限切れでもルーティンが bot のターンを完了する', await until(async () => (await host.invoke('routines.get', { routineId: routine.id })).last?.state === 'done', 'ルーティン'));
  } finally {
    device?.close();
    await host.stop();
    await relay.close();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

/** 2 台が同じ自分のサーバーを使う。片方が保存先を移しても、もう片方で始めたチャットは、いつもその PC の一覧にある */
async function checkTwoPcs(t, root) {
  const relay = await openRelay(path.join(root, 'relay')), plus = await startFakePlus(), serverId = `server:${relay.url}`;
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'plus-pages') });
  plus.state.accounts[ANA] = PLUS_ACCOUNT;
  const [one, two] = ['one', 'two'].map(name => hostOn({ dataDir: path.join(root, name), plus, capture: path.join(root, `${name}.log`), relayUrl: relay.url }));
  try {
    for (const [name, host] of [['one', one], ['two', two]]) {
      await oldHome(path.join(root, name));
      await host.start();
      await host.cmd('setRemoteSettings', { enrollSecret: relay.enrollSecret, enabled: true, hostName: name });
      await until(async () => (await host.status()).ask === 'server', 'サーバーを使うかを聞く');
    }
    const chats = [(await importChat(two.invoke, '一つ目')).sessionId];
    const listed = async () => { const ids = (await two.cmd('listSessions')).map(row => row.id); return chats.every(id => ids.includes(id)); };
    const share = async () => {
      await one.move({ kind: 'move', from: 'current', to: 'server' });
      await two.move({ kind: 'add', from: 'current', to: 'server' });
      await two.at(serverId, 'もう 1 台も同じサーバー');
    };
    await share();
    chats.push((await importChat(two.invoke, '二つ目')).sessionId);
    const back = await one.move({ kind: 'move', from: 'current', to: 'this-pc' });
    const left = await until(async () => { const now = await two.status(); return now.current.kind === 'this-pc' && now; }, 'もう 1 台が付いていく');
    t.ok('1 台が自分の PC に戻しても、もう 1 台で始めたチャットは、開いたままの一覧に残る', back?.status === 'done' && await listed() && left.current.contents.sessions >= 2, `${JSON.stringify(left.current)} ${two.log()}`);
    await two.stop();
    await two.start();
    await two.at(left.current.id, '起動し直す');
    t.ok('起動し直しても同じ', await listed());

    // サーバーから Plus へ。もう 1 台は止まっていて、次の起動でログインの期限が切れている
    await share();
    for (const host of [one, two]) await host.signIn(ANA);
    await until(async () => (await two.status()).ask === 'plus', 'Plus へ移すかを聞く');
    await two.stop();
    const toPlus = await one.move({ kind: 'move', from: 'current', to: 'plus' });
    plus.state.refreshError = 'TOKEN_EXPIRED';
    await two.start();
    await until(async () => (await two.cmd('plusStatus')).error?.code === 'relogin', '期限切れ');
    await two.at(serverId, '前の保存先のまま待つ');
    await sleep(500);
    t.ok('起動した時にログインの期限が切れていれば、移り先が Plus でも、替えずに待つ', toPlus?.status === 'done' && (await two.status()).current.id === serverId && await listed(), `${JSON.stringify((await two.status()).current)} ${two.log()}`);
    plus.state.refreshError = null;
    await two.signIn(ANA);
    await two.at(`plus:${ANA}`, 'ログインし直すと Plus を開く');
    t.ok('ログインし直すと Plus が開き、チャットも付いていく', await listed());
  } finally {
    await one.stop();
    await two.stop();
    await relay.close();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

/** 1 台が、Plus から、もう 1 台のまだ知らないサーバーへ移す。サーバーには、id の違う一時チャットがもうある */
async function checkLaterServer(t, root) {
  const relay = await openRelay(path.join(root, 'relay')), plus = await startFakePlus();
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'plus-pages') });
  plus.state.accounts[ANA] = PLUS_ACCOUNT;
  await relay.items.write(scopeOf(null), viewer, [{ kind: 'channel', id: 'c_homesrv1', base: 0, data: { ...SAMPLES.channel, people: undefined, home: true, name: 'home' } }]);
  const [one, two] = ['one', 'two'].map(name => hostOn({ dataDir: path.join(root, name), plus, capture: path.join(root, `${name}.log`), relayUrl: relay.url }));
  const connect = (host, hostName) => host.cmd('setRemoteSettings', { enrollSecret: relay.enrollSecret, enabled: true, hostName });
  const read = args => two.invoke('channels.read', args).then(({ posts }) => posts.map(({ text }) => text).join(), error => `読めない ${error.message}`);
  try {
    for (const [host, kind] of [[one, 'move'], [two, 'add']]) {
      await oldHome(path.join(root, host === one ? 'one' : 'two'));
      await host.start();
      await host.signIn(ANA);
      await until(async () => (await host.status()).ask === 'plus', 'Plus を使うかを聞く');
      await host.move({ kind, from: 'current', to: 'plus' });
      await host.at(`plus:${ANA}`, '2 台とも Plus');
    }
    const threads = {};
    await one.invoke('bots.update', { botId: 'b_owl00001', backend: 'fake' });
    await until(async () => (await two.invoke('bots.list')).bots.some(({ id, backend }) => id === 'b_owl00001' && backend === 'fake'), 'bot の設定が届く');
    await two.invoke('bots.update', { botId: 'b_owl00001', folders: [{ path: ROOT, access: 'rw' }] });
    for (const [channelId, what] of [['c_room0001', '部屋'], ['c_home0001', '一時チャット'], ['c_dmowl001', 'DM']]) {
      const { threadId } = await carry(two.invoke, { channelId, last: true, chunk: JSON.stringify({
        workspaceId: null, channelId, title: what, botIds: ['b_owl00001'], messages: [{ role: 'user', text: `${what}の頼み`, postId: 'p_ask' }, { role: 'assistant', text: `${what}の返事`, postId: 'p_answer', botId: 'b_owl00001' }],
      }) });
      threads[channelId] = threadId;
    }
    const bodies = async (ids) => {
      const found = [];
      for (const [from, threadId] of Object.entries(threads)) found.push(await read({ channelId: ids[from] ?? from, threadId }));
      return found.join('\n');
    };
    const before = await bodies({});
    t.ok('もう 1 台で始めたスレッドが、本文ごと読める', before === '部屋の頼み,部屋の返事\n一時チャットの頼み,一時チャットの返事\nDMの頼み,DMの返事', before);

    await connect(one, 'one');
    await until(async () => (await one.cmd('remoteStatus')).links.own.state === 'connected', '中継への接続');
    const moved = await one.move({ kind: 'move', from: 'current', to: 'server' });
    await until(async () => (await two.status()).current.kind === 'this-pc', 'もう 1 台が付いていく');
    t.ok('もう 1 台がサーバーにつなぐまでは、チャンネルがサーバーにあるので開けない', moved?.status === 'done' && (await read({ channelId: 'c_room0001', threadId: threads.c_room0001 })).startsWith('読めない'), two.log());
    await two.stop();
    await two.start();
    await connect(two, 'two');
    await two.at(`server:${relay.url}`, '後からつなぐ');
    const after = await bodies({ c_home0001: 'c_homesrv1' });
    t.ok('後からつなぐと、もう 1 台で始めたスレッドが、本文ごと開ける', after === before, `${after} ${two.log()}`);
  } finally {
    await one.stop();
    await two.stop();
    await relay.close();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

/** ターミナルで始めた会話 1 つがある PC。保存先が替わっても出て、別の人には、一覧・件数・検索のどれにも出ない */
async function checkOutside(t, root) {
  const home = path.join(root, 'home'), cli = path.join(home, '.gemini', 'antigravity-cli'), plus = await startFakePlus();
  fs.mkdirSync(cli, { recursive: true });
  const cloud = installPlusPlace(plus, root), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'plus-pages') });
  for (const uid of [ANA, BEN]) plus.state.accounts[uid] = { ...PLUS_ACCOUNT, uid };
  const { DatabaseSync } = loadSqlite(), db = new DatabaseSync(path.join(cli, 'conversation_summaries.db'));
  db.exec(`create table conversation_summaries (conversation_id text primary key, title text, preview text, step_count integer, last_modified_time text,
    workspace_uris text, agent_name text, parent_conversation_id text, nesting_depth integer)`);
  db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('ext-1', '外の会話', '', 3, new Date().toISOString().replace('T', ' ').replace('Z', '+00:00'), JSON.stringify([pathToFileURL(root).href]), null, null, 0);
  db.close();
  const host = hostOn({ dataDir: path.join(root, 'data'), plus, capture: path.join(root, 'opened.log'),
    more: { PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests', 'lib', 'fake-agy.mjs')}"`, USERPROFILE: home, HOME: home } });
  const shown = async () => {
    const rows = await host.cmd('listSessions', { externalLimit: 20 }), found = await host.invoke('sessions.search', { query: '', filters: { origin: 'external' }, limit: 5 });
    return [rows.filter(row => row.id === 'ext-1').length, found.total, Boolean(found.partial), (await host.status()).current.contents.sessions].join();
  };
  try {
    await host.start();
    await until(async () => await shown() === '1,1,false,1', '外の会話が出る');
    await host.signIn(ANA);
    await until(async () => (await host.status()).ask === 'plus', 'Plus へ移すかを聞く');
    await host.move({ kind: 'move', from: 'current', to: 'plus' });
    t.ok('保存先が Plus になっても、外の会話が同じ一覧に出る', await shown() === '1,1,false,1', await shown());
    await host.signOut();
    await host.invoke('place.startHere');
    await until(async () => (await host.status()).current.kind === 'this-pc', 'ログアウトして始める');
    t.ok('ログアウトして、この PC で始めても出る', await shown() === '1,1,false,1', await shown());
    await host.signIn(BEN);
    await host.at(`plus:${BEN}`, '別の人の Plus');
    t.ok('別の人には、一覧・検索・件数のどれにも出ない', await shown() === '0,0,false,0', await shown());
    await host.stop();
    await host.start();
    await host.at(`plus:${BEN}`, '別の人のまま起動する');
    await sleep(500);
    t.ok('起動し直しても出ない', await shown() === '0,0,false,0', await shown());
    await host.signOut();
    await host.signIn(ANA);
    await host.at(`plus:${ANA}`, 'この PC の持ち主');
    await until(async () => await shown() === '1,1,false,1', '持ち主が戻ると、また出る');
  } finally {
    await host.stop();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

/** beta.42 で PC 側に作った物がある招待の人が、直した版へ上げた時に、分かれているデータを Plus へまとめられる */
async function checkInvitedRecovery(t, root) {
  const dataDir = path.join(root, 'home'), plus = await startFakePlus();
  const cloud = installPlusPlace(plus, path.join(root, 'plus-place')), pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'plus-pages') });
  const invited = { ...PLUS_ACCOUNT,
    plan: { id: 'internal', name: 'Pleiad Plus（招待）' },
    billing: { state: 'invited', source: null, contracts: [] } };
  plus.state.accounts[ANA] = invited;
  const host = hostOn({ dataDir, plus, capture: path.join(root, 'opened.log') });
  try {
    await oldHome(dataDir);
    const pcPages = openWorkspaceStore(dataDir);
    pcPages.createPage({ title: 'beta.42 のページ' });
    pcPages.close();
    const plusPagesStore = openWorkspaceStore(pages.state.dataDir);
    plusPagesStore.createPage({ title: 'Plus のページ' });
    plusPagesStore.close();
    await cloud.put(ANA, [{ kind: 'channel', id: 'c_plus0001', base: 0, data: { ...SAMPLES.channel, people: undefined, name: 'Plus の部屋' } }]);

    // いったん前の版のデータを移行し、beta.42 の間に PC へ作ったチャンネルと bot を足す。
    await host.start();
    await host.cmd('authLogin', { backend: 'fake' });
    await host.cmd('completeSetup', { backend: 'fake' });
    const room = await host.invoke('channels.create', { name: 'beta.42 の部屋' });
    const bot = await host.invoke('bots.create', { name: 'Beta', backend: 'fake' });
    await host.stop();

    // beta.42 を抜けた時点の台帳: 前の版からの調査（split: check）は残り、PC に新しい物がある。
    const ledgerFile = path.join(dataDir, 'data-place.json'), ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
    ledger.user = ANA;
    ledger.holds.pc.owner = ANA;
    ledger.people = { [ANA]: { at: 'pc', asking: null, answered: [], split: 'check', previous: null, seen: {} } };
    fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger)}\n`);

    await host.start();
    await host.signIn(ANA);
    const asked = await until(async () => { const now = await host.status(); return now.ask === 'plus' && now.split === 'plus' && now; }, '招待の人にまとめるかを聞く');
    t.ok('招待の人は、前の版からの調査が Plus と PC の両方に物があることを示すと「1 つにまとめるか」を聞く',
      asked.current.kind === 'this-pc' && asked.left.some(row => row.kind === 'plus'), JSON.stringify(asked));

    const merged = await host.move({ kind: 'merge', from: 'current', to: 'plus' });
    const after = await host.at(`plus:${ANA}`, '招待の人のまとめ後');
    const names = await used(host), titles = await openTitles(pages.state.dataDir);
    t.ok('まとめると PC と Plus のチャンネル・bot・ページが消えずに残る', merged?.status === 'done' && after.split === null
      && after.current.contents.channels === 3 && after.current.contents.bots === 2 && after.current.contents.pages === 2
      && names.includes(`channel/${room.id}`) && names.includes(`bot/${bot.id}`) && names.includes('channel/c_plus0001')
      && titles.includes('beta.42 のページ') && titles.includes('Plus のページ'),
      `${JSON.stringify(after.current)} ${names.join(' ')} ${titles.join(' ')}`);
  } finally {
    await host.stop();
    await plus.close();
    pages.close();
    cloud.close();
  }
}

async function openTitles(dir) {
  const store = openWorkspaceStore(dir);
  try { return store.listPages({ all: true }).map(({ title }) => title); } finally { store.close(); }
}

/** 組織の共有でつないだ人 */
async function checkMember(t, dataDir) {
  await oldHome(dataDir);
  const handle = path.join(dataDir, 'handle');
  const server = await startServer({ dataDir, timeoutMs: 60_000, entry: path.join(ROOT, 'tests', 'lib', 'cloud-browser-server.mjs'),
    env: { ...env, TEST_BROWSER_HANDLE: handle, TEST_BROWSER_SCOPE: JSON.stringify({ hostKind: 'pc', owner: false, uid: 'user-9', workspaceRole: 'admin', tenantId: randomUUID() }) } });
  const owner = await open({ port: server.port, token: server.token });
  const member = await open({ port: server.port, token: server.token, headers: { [BROWSER_SCOPE_HEADER]: fs.readFileSync(handle, 'utf8') } });
  try {
    const refusals = [];
    for (const [op, args] of [['place.status', {}], ['place.start', { kind: 'move', from: 'current', to: 'plus' }], ['place.cancelMove', {}]]) {
      refusals.push(await member.cmd('invoke', { op, args }).then(() => 'ok', error => error.code ?? error.message));
    }
    t.ok('組織の共有でつないだ人は、保存先を読むのも移すのも断られる', refusals.every(code => ['HOST_OWNER_ONLY', 'SESSION_NOT_FOUND'].includes(code)), refusals.join());
    const asMember = await Promise.all(placeOps.map(op => op.handler({ op, locale: 'ja', actorUid: 'user-9', place: new Proxy({}, { get() { throw new Error('読まれた'); } }) }, {}).then(() => 'ok', error => error.code)));
    t.ok('保存先の操作は、持ち主でない人にはどれも、本体に触れずに断る', asMember.length === 9 && asMember.every(code => code === 'HOST_OWNER_ONLY'), asMember.join());
    await owner.cmd('invoke', { op: 'place.cancelMove', args: {} });
    await owner.waitFor(event => event.type === 'placeChanged', { from: 0 });
    await sleep(300);
    t.ok('保存先が変わった知らせは、持ち主の画面だけに届く', !member.events.some(event => event.type === 'placeChanged'));
  } finally {
    member.close();
    owner.close();
    await server.stop();
  }
}

async function checkPages(t) {
  const op = placeOps.find(item => item.id === 'place.status');
  const state = { current: { id: 'pc' }, left: [{ id: 'a' }], teams: [{ workspaceId: 'w' }, { workspaceId: 'v' }],
    move: { status: 'done', renamedBots: [{ from: 'one', to: 'two' }, { from: 'a', to: 'b' }] } };
  const offsets = [];
  const all = await readPlaceStatus(async ({ offset = 0 }) => {
    offsets.push(offset);
    const page = await op.handler({ place: { status: async () => state } }, op.input.parse({ limit: 2, offset }));
    t.ok('保存先・組織・改名の合計が上限以内', page.left.length + page.teams.length + page.move.renamedBots.length <= 2);
    return page;
  });
  t.ok('保存先の続きから組織と改名まで画面で読み切る', same(offsets, [0, 2, 4]) && same(all, { ...state, nextOffset: null }));
}

export default async function (t) {
  await checkPages(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'place-server-'));
  try {
    for (const target of ['server', 'plus']) await checkInterrupted(t, path.join(root, target), target);
    await checkBootNews(t, path.join(root, 'news'));
    await checkFirstRun(t, path.join(root, 'old'));
    await checkBigData(t, path.join(root, 'big'));
    await checkMember(t, path.join(root, 'member'));
    await checkMainLater(t, root);
    await checkInvitedRecovery(t, path.join(root, 'invited-recovery'));
    await checkMoves(t, root);
    await checkTwoPcs(t, path.join(root, 'two-pcs'));
    await checkLaterServer(t, path.join(root, 'later-server'));
    await checkOutside(t, path.join(root, 'outside'));
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
}
