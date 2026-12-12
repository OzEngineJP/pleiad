// Plus のページの共同編集（temporary/plus-realtime/plan.md）: 開いたページの本文を Yjs の複製で持ち、
// 打った内容を HTTP のページ同期で送り、Plus の collab（Hocuspocus）の知らせで届いた差分をすぐ入れる。
// デスクトップの道（画面の hostLivePages → ホストの /workspace-data/pageSync・pageEvents → 中継 → 偽の Plus の collab）を通して確かめる。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createPlusClient } from '../../core/plus/client.mjs';
import { collabDocumentName, collabFeed, encodeAwarenessFrame } from '../../core/plus/collab-feed.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { createPlusWorkspacePages, relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { createWorkspaceSelection } from '../../core/plus/workspace-selection.mjs';
import { createPageDocument, makeCursor } from '../../core/workspace-data/document.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { fromBase64 } from '../../core/workspace-data-core/validation.mjs';
import { hostLivePages } from '../../web/ui/data/workspace-live-host.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';

export const name = 'plus-workspace-live';
export const title = 'Plus のページの共同編集: 2 つの画面が互いの変更を 1 秒ほどで見る・同時の入力を失わない・読むだけの人は書けない・つなぎ直しで追いつく';

const P1 = '11111111-1111-4111-8111-111111111111';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, ms = 5_000) {
  const started = Date.now();
  for (;;) {
    if (read()) return Date.now() - started;
    if (Date.now() - started > ms) return -1;
    await wait(20);
  }
}

/** node の試験用の EventSource（fetch の流れを読む。ブラウザーのものと同じ addEventListener・close だけ） */
function eventSourceAt(origin) {
  return class TestEventSource {
    constructor(url) {
      this.listeners = new Map();
      this.controller = new AbortController();
      void (async () => {
        try {
          const response = await fetch(origin + url, { signal: this.controller.signal });
          if (!response.ok) return this.emit('error', {});
          const decoder = new TextDecoder();
          let buffer = '';
          for await (const chunk of response.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let end;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              let type = 'message';
              let data = '';
              for (const line of block.split('\n')) {
                if (line.startsWith('event: ')) type = line.slice(7);
                else if (line.startsWith('data: ')) data += line.slice(6);
              }
              if (!block.startsWith(':')) this.emit(type, { data });
            }
          }
          this.emit('error', {});
        } catch { if (!this.controller.signal.aborted) this.emit('error', {}); }
      })();
    }
    emit(type, event) { for (const listener of this.listeners.get(type) ?? []) listener(event); }
    addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
    close() { this.controller.abort(); }
  };
}

async function liveTests(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-workspace-live-'));
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus, { dir: path.join(root, 'personal') });
  const real = createPlusClient({ config: { apiBase: plus.url }, getIdToken: async () => 'id-token' });
  const session = { status: async () => ({ signedIn: true, uid: 'user-1', email: 'user@example.com' }), client: real };
  const collabUrl = plus.url.replace(/^http/, 'ws') + '/collab';
  const relay = createPlusWorkspacePages({ session, selection: createWorkspaceSelection({ file: path.join(root, 'selection.json') }),
    connectCollab: () => new WebSocket(collabUrl, { perMessageDeflate: false }) });
  const handle = makeWorkspaceDataHttp(root, { authorize: () => true, backend: relay });
  const server = http.createServer((req, res) => handle(req, res, new URL(req.url, 'http://x').pathname));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const transport = { requestWorkspace: async (operation, input) => {
    const response = await fetch(origin + '/workspace-data/' + operation, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(body.code), { code: body.code, status: response.status });
    return body;
  } };
  const live = hostLivePages(transport, { EventSource: eventSourceAt(origin) });
  const opened = [];
  const visitors = [];
  try {
    const page = fake.withStore(store => {
      const created = store.createPage({ title: '共同編集' });
      store.editBlocks({ id: created.id, ifRevision: created.revision, edits: [
        { type: 'insert', at: 0, block: { type: 'paragraph', attrs: { blockId: P1 }, content: [{ type: 'text', text: 'はじめ' }] } }] });
      return store.getPage({ id: created.id });
    });
    const meta = { id: page.id, generation: page.generation };
    const open = () => {
      const changes = { count: 0 };
      const copy = live.open(meta, { onChange: () => { changes.count += 1; } });
      opened.push(copy);
      return Object.assign(copy, { changes });
    };
    const textOf = copy => (copy.blocks().find(block => block.attrs?.blockId === P1)?.content ?? []).map(part => part.text ?? '').join('');
    const append = (copy, value) => copy.edit([{ type: 'text', blockId: P1, path: [], segment: 0, at: textOf(copy).length, remove: 0, insert: value }]);
    const prepend = (copy, value) => copy.edit([{ type: 'text', blockId: P1, path: [], segment: 0, at: 0, remove: 0, insert: value }]);

    const a = open();
    const b = open();
    await Promise.all([a.ready, b.ready]);
    t.ok('2 つの画面が同じページを開く（両方とも書ける・本文は Plus のまま）',
      a.access() === 'edit' && b.access() === 'edit' && textOf(a) === 'はじめ' && textOf(b) === 'はじめ');
    // collab の購読が通るまで待つ（ホストの SSE の ready）
    t.ok('ホストの中継が collab につなぐ（券はページ同期の authorize と同じもの）',
      await until(() => fake.state.collab.sockets.size >= 2) >= 0
      && [...fake.state.collab.sockets].every(socket => socket.name === collabDocumentName({ ...fake.state, pageId: page.id, generation: page.generation })));

    // 1. 片方の変更が、もう片方に 1 秒ほどで届く（Plus の保存 → collab の知らせ → ホストの SSE → 複製）
    append(a, '・A の追記');
    const seen = await until(() => textOf(b).endsWith('・A の追記'));
    t.ok(`A の入力が B に 1.5 秒以内に届く（${seen} ms）`, seen >= 0 && seen < 1_500);
    append(b, '・B の返事');
    const back = await until(() => textOf(a).endsWith('・B の返事'));
    t.ok(`B の入力も A に届く（${back} ms）`, back >= 0 && back < 1_500);

    // 2. 同じ段落に同時に打つ（両方とも送る前に入れる）。どちらの文字も失われず、両方の画面が同じになる
    prepend(a, '[A]');
    append(b, '[B]');
    await Promise.all([a.flush(), b.flush()]);
    const merged = await until(() => textOf(a) === textOf(b) && textOf(a).includes('[A]') && textOf(a).includes('[B]'));
    const onPlus = fake.withStore(store => JSON.stringify(store.getPage({ id: page.id }).blocks));
    t.ok('同じ段落への同時の入力は、両方の文字が残り、2 つの画面と Plus が同じ本文になる',
      merged >= 0 && textOf(a).startsWith('[A]') && textOf(a).endsWith('[B]') && onPlus.includes('[A]') && onPlus.includes('[B]'));

    // 3. 途切れている間の変更は、つなぎ直したときの同期で追いつく
    fake.state.collab.paused = true;
    append(a, '・切れている間');
    await a.flush();
    await wait(400);
    t.ok('知らせが来ない間は、B はまだ知らない（知らせだけで届く作り）', !textOf(b).includes('切れている間'));
    fake.state.collab.paused = false;
    fake.state.collab.drop();
    const caught = await until(() => textOf(b).includes('切れている間'), 8_000);
    // A と B の両方が collab へつなぎ直すまで待つ（drop は接続の一覧を空にするので、数がそのまま戻った数）。
    // B が追いついても A はまだ間を置いてつなぎ直している途中のことがある。次の段は Plus の権限を一時「読むだけ」に替えるので、
    // そこで A が券を取ると A の collab の接続まで読むだけになり、後の A のカーソルが collab で捨てられる
    const rejoined = await until(() => fake.state.collab.sockets.size >= 2, 8_000);
    t.ok(`collab が切れてつなぎ直すと、A も B も書ける券でつなぎ直し（${rejoined} ms）、B は同期で追いつく（${caught} ms）`,
      caught >= 0 && rejoined >= 0 && [...fake.state.collab.sockets].every(socket => socket.person.access === 'edit'));

    // 4. 読むだけの人: 受け取れるが書けない。Plus も書き込みを断る
    fake.state.stage = 'read';
    const reader = open();
    await reader.ready;
    fake.state.stage = 'write';
    const refused = (() => { try { append(reader, '書けないはず'); return undefined; } catch (error) { return error.code; } })();
    t.ok('読むだけの人の画面は access が read で、入力は FORBIDDEN（複製にも入らない）',
      reader.access() === 'read' && refused === 'FORBIDDEN' && !textOf(reader).includes('書けないはず') && !reader.status().dirty);
    await until(() => fake.state.collab.sockets.size >= 3);
    append(a, '・読む人へ');
    const toReader = await until(() => textOf(reader).includes('読む人へ'));
    t.ok(`読むだけの人にも、ほかの人の変更は届く（${toReader} ms）`, toReader >= 0 && toReader < 1_500);
    fake.state.stage = 'read';
    const scope = (await relay.run('pageSyncScope', {})).scope;
    const target = { ...scope, pageId: page.id, generation: page.generation };
    const grant = await relay.run('pageSync', { action: 'authorize', body: { version: 1, scope: target } });
    const pushed = await relay.run('pageSync', { action: 'exchange', body: { version: 1, scope: target, ticket: grant.ticket,
      requestId: crypto.randomUUID(), vector: 'AA==', update: 'AAA=' } }).then(() => 'ok', error => relayErrorOf(error).code);
    t.ok('読むだけの券で本文を送っても、Plus（偽）が断る（中継はそのまま FORBIDDEN を返す）', grant.access === 'read' && pushed === 'FORBIDDEN');
    fake.state.stage = 'write';

    // 5. ホストの口の形
    const bad = await fetch(origin + '/workspace-data/pageEvents?page=x&generation=0');
    const post = await fetch(origin + '/workspace-data/pageEvents?page=x&generation=1', { method: 'POST' });
    const plain = makeWorkspaceDataHttp(root, { authorize: () => true });
    const plainServer = http.createServer((req, res) => plain(req, res, new URL(req.url, 'http://x').pathname));
    plainServer.listen(0, '127.0.0.1');
    await once(plainServer, 'listening');
    const local = await fetch(`http://127.0.0.1:${plainServer.address().port}/workspace-data/pageSyncScope`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: '{}' });
    plainServer.close();
    t.ok('pageEvents は GET と正しい世代だけ。Plus の中継の無いホスト（ローカルのストア）は pageSync を持たない（画面は今までの道に戻る）',
      bad.status === 400 && post.status === 405 && local.status === 404);
    const presencePost = async body => (await fetch(origin + '/workspace-data/pagePresence', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    t.ok('pagePresence は、開いている接続（stream）のカーソルだけを受ける（知らない stream は 404・形の崩れたカーソルは 400）',
      await presencePost({ stream: 'nope', cursor: null }) === 404 && await presencePost({ cursor: null }) === 400
      && await presencePost({ stream: 'nope', cursor: { anchor: 1, head: 2 } }) === 400);

    // 6. 在席とカーソル: ほかの人の入室・カーソル・退室が、collab → ホストの SSE → 画面の複製の presence に届く。
    //    ほかの人は collab に直接つなぐ（collabFeed）。名前・色・uid は collab が券から決める
    const docName = collabDocumentName({ ...fake.state, pageId: page.id, generation: page.generation });
    const visit = (person, ticket) => {
      const visitor = { peers: [], stopped: undefined };
      visitor.feed = collabFeed({ name: docName, authorize: async () => ({ ticket: ticket ?? fake.state.collab.ticket(person) }),
        connect: () => new WebSocket(collabUrl, { perMessageDeflate: false }),
        onPresence: peers => { visitor.peers = peers; }, onStop: reason => { visitor.stopped = reason; } });
      visitors.push(visitor.feed);
      return visitor;
    };
    const place = offset => ({ blockId: P1, path: [], segment: 0, offset });
    const range = (from, to) => ({ anchor: place(from), head: place(to) });
    // 他の人のカーソルは、本物の画面と同じ Yjs の相対位置で送る（Plus の今の本文の複製から作る）
    const replica = createPageDocument();
    Y.applyUpdate(replica, fromBase64(fake.withStore(store => store.exchange({ id: page.id, generation: page.generation }).update)));
    const peerOf = (copy, uid) => copy.presence().find(peer => peer.uid === uid);
    const screens = [a, b, reader];

    const hanako = visit({ uid: 'user-2', name: '花子' });
    const arrived = await until(() => screens.every(copy => copy.presence().length === 1));
    t.ok(`在席: 別の人が開くと、自分の 3 台の画面すべてに、その人が 1 人だけ出る（名前と色は collab が決める・自分と自分の別の端末は出さない）（${arrived} ms）`,
      arrived >= 0 && arrived < 2_000 && screens.every(copy => peerOf(copy, 'user-2')?.name === '花子' && /^#[0-9a-f]{6}$/i.test(peerOf(copy, 'user-2').color)
        && !peerOf(copy, 'user-1') && !peerOf(copy, 'user-2').cursor));
    const mine = await until(() => hanako.peers.length === 1);
    t.ok('在席: 同じ人が 3 台で開いていても、相手の画面には 1 人（自分の uid）で出る',
      mine >= 0 && hanako.peers[0].uid === 'user-1' && !hanako.peers[0].cursor);

    hanako.feed.setLocal(makeCursor(replica, range(1, 3)));
    const cursorSeen = await until(() => screens.every(copy => peerOf(copy, 'user-2')?.cursor));
    const hanakoAt = peerOf(a, 'user-2')?.cursor;
    t.ok(`カーソル: 書く人が選ぶと、3 台の画面に、その位置（ブロックと何文字目から何文字目）が出る（${cursorSeen} ms）`,
      cursorSeen >= 0 && hanakoAt.anchor.blockId === P1 && hanakoAt.anchor.offset === 1 && hanakoAt.head.blockId === P1 && hanakoAt.head.offset === 3);
    a.setCursor(range(0, 2));
    const yours = await until(() => hanako.peers[0]?.cursor);
    t.ok(`カーソル: 自分のカーソルも、相手の画面に届く（${yours} ms${yours < 0 ? `。a の access=${a.access()}・status=${a.status().status}` : ''}）。collab を通るのは位置だけで、本文は載らない`,
      yours >= 0 && !JSON.stringify([...fake.state.collab.sockets].map(socket => socket.awareness)).includes('はじめ')
      && !JSON.stringify(hanako.peers).includes('はじめ'));

    // 読むだけの人: 在席には出るが、カーソルは出ない（画面は送らず、送られても collab が捨てる）
    const viewer = visit({ uid: 'user-3', name: '閲覧者', access: 'read' });
    await until(() => screens.every(copy => peerOf(copy, 'user-3')));
    viewer.feed.setLocal(makeCursor(replica, range(2, 2)));
    reader.setCursor(range(2, 2));
    await wait(500);
    const reads = peerOf(a, 'user-3');
    const sentBy = uid => [...fake.state.collab.sockets].filter(socket => socket.person.uid === uid).map(socket => socket.awareness?.cursor);
    t.ok('読むだけの人: 在席には出るが、カーソルは出ない。読むだけの画面は、自分のカーソルを送らない（自分の uid のカーソルは書く画面のまま）',
      reads?.name === '閲覧者' && !reads.cursor && sentBy('user-3').every(cursor => cursor === undefined)
      && JSON.stringify(hanako.peers[0].cursor.anchor) !== JSON.stringify(hanako.peers[0].cursor.head) && peerOf(a, 'user-2').cursor.head.offset === 3);

    // 権限の無い人: 認証が断られ、在席は何も見えない。認証の前に在席を送っても、ほかの人に出ない・何も受け取らない
    const outsider = visit({ uid: 'user-9', name: '部外者', access: 'none' });
    await until(() => outsider.stopped);
    const raw = new WebSocket(collabUrl, { perMessageDeflate: false });
    const received = [];
    raw.on('message', data => received.push(data));
    await once(raw, 'open');
    raw.send(encodeAwarenessFrame(docName, 77, 1, { user: { uid: 'user-9', name: '部外者', color: '#2775bb', kind: 'person' } }));
    await wait(400);
    raw.close();
    t.ok('権限の無い人: 認証が FORBIDDEN で断られ、在席は 1 人も見えない。認証せずに在席を送っても、ほかの画面に出ない・何も受け取らない',
      outsider.stopped === 'FORBIDDEN' && outsider.peers.length === 0 && received.length === 0
      && screens.every(copy => !peerOf(copy, 'user-9')));

    // 退室・切断: 閉じた人も、つながりが切れた人も、ほかの画面から消える
    hanako.feed.close();
    const left = await until(() => screens.every(copy => !peerOf(copy, 'user-2')));
    t.ok(`退室: 閉じた人は、3 台の画面から 1.5 秒以内に消える（${left} ms）。ほかの人は残る`,
      left >= 0 && left < 1_500 && screens.every(copy => peerOf(copy, 'user-3')));
    const saburo = visit({ uid: 'user-4', name: '三郎' });
    await until(() => peerOf(a, 'user-4'));
    [...fake.state.collab.sockets].find(socket => socket.person.uid === 'user-4').ws.terminate();
    const cut = await until(() => !peerOf(a, 'user-4'));
    saburo.feed.close();
    t.ok(`切断: つながりが切れた人も、画面から消える（${cut} ms）`, cut >= 0 && cut < 1_500);

    // 3 台で開いている人は、3 台とも閉じて初めて消える
    const watcher = visit({ uid: 'user-5', name: '観察' });
    await until(() => watcher.peers.some(peer => peer.uid === 'user-1'));
    a.close();
    await wait(400);
    const still = watcher.peers.some(peer => peer.uid === 'user-1');
    b.close();
    reader.close();
    const gone = await until(() => !watcher.peers.some(peer => peer.uid === 'user-1'));
    t.ok('同じ人の 3 台: 1 台閉じても在席のまま、3 台とも閉じると消える', still && gone >= 0);
  } finally {
    for (const copy of opened) copy.close();
    for (const feed of visitors) feed.close();
    server.closeAllConnections?.();
    server.close();
    fake.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function feedTests(t) {
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus);
  const url = plus.url.replace(/^http/, 'ws') + '/collab';
  const scope = { tenantId: 't', workspaceId: 'w', pageId: 'p', generation: 1 };
  try {
    const events = [];
    let stopped;
    const feed = collabFeed({ name: collabDocumentName(scope), authorize: async () => ({ ticket: 'fake-ticket' }),
      connect: () => new WebSocket(url), onOpen: () => events.push('open'), onMessage: message => events.push(message.update),
      onStop: reason => { stopped = reason; } });
    await until(() => events.includes('open'));
    fake.state.collab.notify(scope, { update: 'AQ==' });
    await until(() => events.includes('AQ=='));
    fake.state.collab.deny = 'permission_changed';
    fake.state.collab.drop();
    await until(() => stopped);
    feed.close();
    t.ok('collab の手順: 券で認証 → 知らせを受ける → 断られた理由（権限が変わった）で止まる（つなぎ直し続けない）',
      events[0] === 'open' && events.includes('AQ==') && stopped === 'permission_changed');
  } finally {
    fake.close();
    await plus.close();
  }
}

// データベースの変更の知らせ: 券はデータベースごとに取り、行・列の知らせだけを渡し、途切れてつなぎ直したら読み直しの合図を出す
async function databaseFeedTests(t) {
  const plus = await startFakePlus();
  const fake = installFakePlusWorkspace(plus);
  const url = plus.url.replace(/^http/, 'ws') + '/collab';
  const scope = { tenantId: 't', workspaceId: 'w' };
  const stops = [];
  try {
    const asked = [];
    const destinations = [];
    const { liveDatabases: live } = createPlusWorkspaceReader({
      loadScope: async () => ({ scope }),
      databaseTicket: async databaseId => { asked.push(databaseId); return { token: 'fake-ticket' }; },
    }, {
      location: { href: 'https://app.pleiad.dev/?collab=other' },
      WebSocket: class extends WebSocket {
        constructor(destination) { super(url); destinations.push(destination); }
      },
    });
    const notices = [];
    const stop = live.watch('db-1', notice => notices.push(notice));
    stops.push(stop);
    const target = { ...scope, databaseId: 'db-1' };
    const joined = () => [...fake.state.collab.sockets].some(socket => socket.name === 't/t/w/w/db/db-1');
    await until(joined);
    t.ok('ブラウザーの購読は固定の共同編集先に直接つなぐ', destinations[0] === 'wss://collab.pleiad.dev/collab');
    fake.state.collab.notifyDatabase(target, { type: 'database_row', rowId: 'r1', version: 2 });
    fake.state.collab.notifyDatabase(target, { type: 'unrelated' });
    fake.state.collab.notifyDatabase({ ...scope, databaseId: 'db-2' }, { type: 'database_row', rowId: 'x', version: 1 });
    fake.state.collab.notifyDatabase(target, { type: 'database_schema' });
    await until(() => notices.some(notice => notice.type === 'database_schema'));
    t.ok('データベースの知らせ: 券はそのデータベースの分を取り、行・列の知らせだけを順に渡す（ほかの種類・ほかのデータベースは渡さない）',
      asked[0] === 'db-1' && JSON.stringify(notices.map(notice => notice.type)) === '["database_row","database_schema"]' && notices[0].rowId === 'r1');
    fake.state.collab.drop();
    await until(() => notices.some(notice => notice.type === 'reconnected'), 8_000);
    await until(joined);
    t.ok('データベースの知らせ: 途切れてつなぎ直したら、取りこぼしの読み直しの合図（reconnected）を渡す',
      notices.some(notice => notice.type === 'reconnected'));
    stop();
    const before = notices.length;
    fake.state.collab.notifyDatabase(target, { type: 'database_row', rowId: 'r2', version: 3 });
    await wait(200);
    t.ok('データベースの知らせ: watch の戻り値で止めた後は渡さない', notices.length === before);
  } finally {
    for (const stop of stops) stop();
    fake.close();
    await plus.close();
  }
}

export default async function (t) {
  await feedTests(t);
  await databaseFeedTests(t);
  await liveTests(t);
}
