// Plus のページの共同編集（ADR なし・temporary/plus-realtime/plan.md）: 開いたページの本文を Yjs の複製で持ち、
// 打った内容を HTTP のページ同期で送り、Plus の collab（Hocuspocus）の知らせで届いた差分をすぐ入れる。
// デスクトップの道（画面の hostLivePages → ホストの /workspace-data/pageSync・pageEvents → 中継 → 偽の Plus の collab）を通して確かめる。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createPlusClient } from '../../core/plus/client.mjs';
import { collabDocumentName, collabFeed } from '../../core/plus/collab-feed.mjs';
import { createPlusWorkspacePages, relayErrorOf } from '../../core/plus/workspace-pages.mjs';
import { createWorkspaceSelection } from '../../core/plus/workspace-selection.mjs';
import { makeWorkspaceDataHttp } from '../../core/workspace-data/http.mjs';
import { hostLivePages } from '../../web/ui/data/workspace-live-host.mjs';
import { rebaseText } from '../../web/ui/workspace-pages/model.ts';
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

function rebaseTests(t) {
  t.ok('同じ段落: 相手が前に足した文字の分だけ、自分の入力の位置をずらす',
    rebaseText('abc', 'abcX', 'Yabc') === 'YabcX' && rebaseText('abc', 'aXbc', 'abcY') === 'aXbcY');
  t.ok('同じ所に両方が足したら、相手の文字が先（両方の画面で同じ並びになる）', rebaseText('ab', 'abX', 'abY') === 'abYX');
  t.ok('相手が消した範囲の中の自分の消去は、二重に消さない', rebaseText('abcdef', 'abef', 'abf') === 'abf');
  t.ok('相手が何もしていなければ自分の値、自分が何もしていなければ相手の値',
    rebaseText('x', 'xy', 'x') === 'xy' && rebaseText('x', 'x', 'xz') === 'xz');
  t.ok('絵文字（サロゲートペア）を割らない', rebaseText('😀', '😀a', 'b😀') === 'b😀a');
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
    t.ok(`collab が切れてつなぎ直すと、B は同期で追いつく（${caught} ms）`, caught >= 0);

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
  } finally {
    for (const copy of opened) copy.close();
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

export default async function (t) {
  rebaseTests(t);
  await feedTests(t);
  await liveTests(t);
}
