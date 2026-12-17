// ページのリンク（#pleiad/pages/<id>）を新しいタブで開いたとき、起動時の前回の画面（会話）の復元がその画面を上書きしないことを確かめる。
// Plus のブラウザー版（配信された画面 + クラウドのホストの偽の worker）と、PC の Web（127.0.0.1 のホスト）の両方で見る。
// 実行: node tests/browser/pages-link-new-tab.mjs
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-pages-link-new-tab-'));
const dataDir = path.join(work, 'data');
const cwd = path.join(work, 'work');
await fs.mkdir(dataDir);
await fs.mkdir(cwd);
await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));

// クラウドのホストの偽の worker。会話を 1 つ持ち、/ws の ready と command に答える
function cloudWorker(hostId) {
  self.commands = [];
  const session = { id: 'existing', title: '前回の会話', backend: 'fake', updatedAt: Date.now() };
  self.onmessage = ({ data, ports }) => {
    if (data.type !== 'bind' || !data.requestsId) return;
    const bus = ports[0];
    bus.onmessage = ({ data: request, ports: [port] }) => {
      if (request.type !== 'ws') return port.postMessage({ type: 'reset' });
      const requestPath = request.head.path;
      let index = 0;
      const frame = value => port.postMessage({ type: 'data', index: ++index, data: JSON.stringify(value) });
      port.postMessage({ type: 'open' });
      if (requestPath === '/ws') {
        // 本物の中継では、ホストの ready と会話の一覧は画面が開いてから少し遅れて届く（ページの題が先に見える）
        setTimeout(() => frame({ kind: 'ready', hostId, protocolVersion: 4, locale: 'ja', browserAccess: 'conversation' }), 1200);
      }
      port.onmessage = ({ data }) => {
        if (data.type !== 'send' || typeof data.data !== 'string') return;
        const msg = JSON.parse(data.data);
        if (requestPath !== '/ws') return;
        self.commands.push(msg.command);
        const result = {
          hostCapabilities: {},
          listSessions: [session],
          loadSession: { ...session, session, messages: [], events: [] },
          listMessages: [],
        }[msg.command];
        frame({ kind: 'response', id: msg.id, ok: result !== undefined, result });
      };
    };
    self.postMessage({ type: 'status', state: 'ready', workspace: 'team' });
  };
}

// ws が送れる閉じの番号（1005・1006 などは送れない）。それ以外は理由を付けずに閉じる
const sendableClose = code => code === 1000 || (code >= 3000 && code < 5000) ? code : undefined;

// ブラウザー版が開く共同編集（wss://collab.pleiad.dev/collab）を、偽の Plus の /collab へ渡す
async function bridgeCollab(context, plusUrl) {
  const target = plusUrl.replace(/^http/, 'ws') + '/collab';
  await context.routeWebSocket('wss://collab.pleiad.dev/collab', route => {
    const upstream = new WebSocket(target, { perMessageDeflate: false });
    const pending = [];
    route.onMessage(message => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
      else if (upstream.readyState === WebSocket.CONNECTING) pending.push(message);
    });
    route.onClose((code, reason) => {
      if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
      else if (upstream.readyState === WebSocket.OPEN) upstream.close(sendableClose(code), sendableClose(code) ? reason : undefined);
    });
    upstream.on('open', () => { for (const message of pending.splice(0)) upstream.send(message); });
    upstream.on('message', (data, binary) => { try { route.send(binary ? data : data.toString()); } catch {} });
    upstream.on('close', (code, reason) => {
      const sendable = sendableClose(code);
      route.close(sendable ? { code: sendable, reason: reason.toString() } : {}).catch(() => {});
    });
    upstream.on('error', () => {});
  });
}

async function until(read, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

let server, browser;
try {
  server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  const plusWorkspace = installFakePlusWorkspace(server.plus, { dir: path.join(work, 'plus') });
  const pageId = plusWorkspace.withStore(store => store.createPage({ title: 'チーム / 計画' }).id);
  const origin = `http://127.0.0.1:${server.port}`;
  const tenantId = plusWorkspace.state.tenantId;
  const release = plusWorkspace.state.session.release;
  const startup = `/_app/releases/${release}/startup.json`;
  const cloudId = 'cloudzzzzzzzzzzzzzzsuqzjlw';
  const cloud = { id: cloudId, kind: 'cloud', name: 'Cloud', status: 'ready' };
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  // ---- Plus のブラウザー版: 配信された画面として起動する
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP' });
    await bridgeCollab(context, server.plus.url);
    const errors = [];
    const newPlusPage = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      page.on('pageerror', error => errors.push(error.message));
      // 配信の manifest と、ログイン・所属・ページの口（/session/...）を偽の Plus へ渡す。HTML には起動の印を入れる
      await page.route(url => url.origin === origin && url.pathname === '/', async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace('<head>', `<head><meta name="pleiad-plus-startup" content="${startup}">`);
        await route.fulfill({ response, body });
      });
      await page.route(url => url.origin === origin && (url.pathname.startsWith('/session') || url.pathname.startsWith('/_app/')), async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/session/hosts') return route.fulfill({ json: { hosts: [cloud] } });
        if (url.pathname.startsWith('/session/cloud-host/')) return route.fulfill({ json: {
          state: 'running', relayHostId: cloud.id, relayHostKey: 'fixture', generation: 1,
          origin: 'https://cloud.example.test', relayUrl: 'wss://relay.example.test/v1/device',
        } });
        const upstream = await fetch(server.plus.url + url.pathname + url.search, {
          method: request.method(),
          headers: {
            cookie: plusWorkspace.state.session.cookie,
            ...(request.method() !== 'GET' && { 'x-csrf-token': plusWorkspace.state.session.csrf, 'content-type': 'application/json' }),
          },
          body: request.method() === 'GET' ? undefined : request.postDataBuffer() ?? undefined,
        });
        return route.fulfill({ status: upstream.status, headers: {
          'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store',
        }, body: Buffer.from(await upstream.arrayBuffer()) });
      });
      await page.route('**/browser-worker.mjs', route => route.fulfill({
        contentType: 'text/javascript', body: `(${cloudWorker})(${JSON.stringify(cloud.id)})`,
      }));
      return page;
    };

    // 前回の画面が会話として保存されている状態を作る（ホームを開いて会話を開く）
    const first = await newPlusPage();
    const firstWorker = first.waitForEvent('worker', worker => worker.url().endsWith('/browser-worker.mjs'));
    await first.goto(`${origin}/?token=${server.token}&workspace=${tenantId}`);
    await firstWorker;
    await until(() => first.evaluate(() => localStorage.getItem('pleiad.plusFirstScreen.v1') === 'chats'), 'previous screen saved');
    await until(() => first.evaluate(() => (localStorage.getItem('pleiad-view') ?? '').includes('existing')), 'previous conversation saved');
    await first.close();

    // 新しいタブでページのリンクを開く（新しい起動）
    const page = await newPlusPage();
    const worker = page.waitForEvent('worker', w => w.url().endsWith('/browser-worker.mjs'));
    await page.goto(`${origin}/?token=${server.token}&workspace=${tenantId}#pleiad/pages/${pageId}`);
    const host = await worker;
    const title = page.getByRole('textbox', { name: 'ページの題' });
    await title.waitFor();
    assert.equal(await title.inputValue(), 'チーム / 計画');
    // 会話の一覧が届き、前回の会話を開く復元が走り終わるのを待つ
    await until(() => host.evaluate(() => self.commands.includes('listSessions')), 'conversation list');
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${pageId}`, 'Plus: the page stays in the address');
    assert.equal(await page.locator('#sideFace [aria-selected=true]').getAttribute('data-area'), 'pages');
    assert.equal(await title.count(), 1);
    assert.equal(await title.inputValue(), 'チーム / 計画');
    assert.equal(await host.evaluate(() => self.commands.includes('loadSession')), false, 'Plus: the previous conversation is not opened');
    assert.deepEqual(errors, []);
    console.log('OK Plus browser: opening a page link in a new tab does not restore the previous conversation over it');
    await context.close();
  }

  // ---- PC の Web（127.0.0.1 のホスト）: 前回の会話が保存されている新しいタブでページのリンクを開く
  {
    const client = await open(server);
    let sessionId;
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
      await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:今週のプロジェクト計画を整理する' });
    } finally { client.close(); }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP' });
    const errors = [];
    const first = await context.newPage();
    first.on('pageerror', error => errors.push(error.message));
    await first.goto(`${origin}/?token=${server.token}`);
    await first.waitForSelector('html[data-agent-gate=off]');
    await first.waitForURL(/#pleiad\/chats\//);
    sessionId = await first.evaluate(() => localStorage.getItem('pleiad-current'));
    assert.ok(sessionId);
    await first.close();

    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/?token=${server.token}#pleiad/pages/${pageId}`);
    await page.waitForSelector('html[data-agent-gate=off]');
    const title = page.getByRole('textbox', { name: 'ページの題' });
    await title.waitFor();
    assert.equal(await title.inputValue(), 'チーム / 計画');
    await page.waitForTimeout(2000);
    assert.equal(await page.evaluate(() => location.hash), `#pleiad/pages/${pageId}`, 'PC web: the page stays in the address');
    assert.equal(await page.locator('#sideFace [aria-selected=true]').getAttribute('data-area'), 'pages');
    assert.equal(await title.count(), 1);
    assert.equal(await page.evaluate(() => localStorage.getItem('pleiad-current')), sessionId, 'PC web: no new conversation is created for the page startup');
    assert.deepEqual(errors, []);
    console.log('OK PC web: opening a page link in a new tab does not start a new conversation for it');
    await context.close();
  }
} catch (error) {
  throw new Error(server ? String(error.stack ?? error).replaceAll(server.token, '[test token]') : String(error));
} finally {
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
