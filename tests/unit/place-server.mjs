// 個人のデータの保存先を、本物のサーバー（core/server.mjs）で通す: 前の版からの作り変え、Plus と自分のサーバー（本物の relay/server.mjs）への移行、
// 途中で落ちた後の続き、人の入れ替わり、つないでいる人ごとの見え方。Plus だけが偽物。
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createRelay, openRows } from '../../relay/server.mjs';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { CLOSED } from '../../relay/items/contract.mjs';
import { placeOps } from '../../core/ops/place.mjs';
import { MAIN_COOKIE } from '../../core/page-auth.mjs';
import { BROWSER_SCOPE_HEADER } from '../../core/remote/browser-workspace.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { PLACE_SCHEMA } from '../../core/place/first-run.mjs';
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
  const { items } = await invoke('items.read', { kinds: ['channel', 'bot', 'heading', 'routine', 'todo'] });
  return items.map(({ kind, id }) => `${kind}/${id}`).sort();
}

async function checkFirstRun(t, dir) {
  await oldHome(dir);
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
}

// ── 移行 ──────────────────────────────────────────────────────

const { createRowStores } = createRequire(import.meta.url)('../../desktop/row-stores.cjs');
const ANA = PLUS_ACCOUNT.uid, BEN = 'user-2';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function until(ok, what, ms = 20_000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    last = await ok();
    if (last) return last;
  }
  throw new Error(`timeout: ${what}`);
}

/** 本物の中継。onWrite は、正本への書き込みを 1 回受けるたびに、入れた後で呼ぶ */
async function openRelay(dir) {
  const rows = await openRows({ dataDir: dir }), hooks = { onWrite: null }, { write } = rows.items;
  rows.items.write = async (scope, viewer, items) => {
    const result = await write(scope, viewer, items);
    await hooks.onWrite?.(items);
    return result;
  };
  const enrollSecret = randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret, logger: () => {}, rows });
  const { port } = await relay.listen(0, '127.0.0.1');
  return { hooks, enrollSecret, url: `http://127.0.0.1:${port}`, close: () => relay.close() };
}

/** 止めて起こし直しても、同じデータと同じ Plus につながるホスト 1 台 */
function hostOn({ dataDir, plus, capture, relayUrl }) {
  let server, client;
  const cmd = (...args) => client.cmd(...args), invoke = (op, args = {}) => cmd('invoke', { op, args });
  const status = () => invoke('place.status');
  return {
    cmd, invoke, status, get client() { return client; }, get port() { return server.port; }, get token() { return server.token; },
    async start() {
      server = await startServer({ dataDir, timeoutMs: 60_000, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'),
        env: { ...env, PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry', PLEIAD_RELAY_URL: relayUrl } });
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
    t.ok('ログインする前は、この PC の正本', current.id === 'pc' && current.kind === 'this-pc' && same(itemsOf(current.contents), { channels: 1, bots: 1, pages: 1 }) && start.length >= 8, `${JSON.stringify(current)} ${start.join(' ')}`);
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
    cloud.rows[ANA] = [hostId, hostId, 'another'].map((id, n) => ({ hostId: id, id: `s${n}` }));
    await host.stop();
    await host.start();
    await kept('起動し直した後', `plus:${ANA}`);
    const counted = await until(async () => { const now = (await host.status()).current; return now.contents.sessions === 3 && now; }, 'Plus のチャットを数える');
    t.ok('Plus のチャットは、Plus の一覧から数え、ほかの PC の分を分ける', counted.otherHostSessions === 1 && counted.cloudSessions === 0, JSON.stringify(counted));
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
    await host.signOut();
    const nobody = await until(async () => { const now = await host.status(); return now.current.id === null && now; }, 'ログインの画面');
    const mine = name => start.includes(name);
    t.ok('ログアウトすると、何も見えない', !(await used(host)).some(mine) && !nobody.left.length && nobody.previous === null && same(nobody.current.contents, { sessions: 0, channels: 0, bots: 0, pages: 0 }), JSON.stringify(nobody));
    // 偽の Plus のページは人ごとに分かれていないので、別の人の間は外す
    const workspace = pages.state.workspaces.get(pages.state.tenantId);
    pages.state.workspaces.delete(pages.state.tenantId);
    await host.signIn(BEN);
    const other = await until(async () => { const now = await host.status(); return now.current.id && now; }, '別の人の保存先');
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
    t.ok('保存先の操作は、持ち主でない人にはどれも、本体に触れずに断る', asMember.length === 10 && asMember.every(code => code === 'HOST_OWNER_ONLY'), asMember.join());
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

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'place-server-'));
  try {
    await checkFirstRun(t, path.join(root, 'old'));
    await checkMember(t, path.join(root, 'member'));
    await checkMoves(t, root);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
}
