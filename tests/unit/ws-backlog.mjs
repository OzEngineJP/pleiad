// 受け取りの止まった /ws の接続を切る（core/ws-backlog.mjs）。fake バックエンドの本物のサーバーを別プロセスで立て、
// 上限と猶予だけを縮める（tests/lib/ws-backlog-loader.mjs）。中継は本物のチャネルをメモリの管でつなぎ、forwardStream を通す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { Channel } from '../../core/remote/channel.mjs';
import { forwardStream } from '../../core/remote/forward.mjs';

export const name = 'ws-backlog';
export const title = '受け取りの止まった /ws の接続を切る（遅い接続は切らない・中継越しはつなぎ直せる）';

const COMMANDS = 40;   // 1 件 約 2 MB。上限（1 MiB）を大きく超える

async function until(cond, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await sleep(20);
  }
  return true;
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-ws-backlog-')));
  const server = await startServer({ dataDir: path.join(scratch, 'data'), timeoutMs: 30_000, env: { PLEIAD_BACKENDS: 'fake',
    NODE_OPTIONS: `--loader="${pathToFileURL(path.join(ROOT, 'tests/lib/ws-backlog-loader.mjs')).href}"` } });
  const sockets = [];
  let pipe = null;
  try {
    const seed = await open({ port: server.port, token: server.token, autoAllow: true });
    // 返事は短い台本（tool）にして、大きいのは発言だけにする（echo は 8 字ずつ流すので大きな本文は終わらない）
    const sessionId = (await seed.runTurn({ prompt: `tool ${'x'.repeat(1024 * 1024)}`, sessionId: null, cwd: ROOT,
      backend: 'fake', mode: 'default' }, { ms: 30_000 })).sessionId;
    seed.close();
    const load = id => JSON.stringify({ kind: 'command', command: 'loadSession', id, args: { sessionId } });
    const connect = async tag => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${server.token}&tag=${tag}`);
      sockets.push(ws);
      ws.on('error', () => {});
      await new Promise((resolve, reject) => { ws.once('message', resolve); ws.once('close', reject); });   // ready
      return ws;
    };
    const closedRow = async (from, tag) => {
      const row = await server.waitLine(new RegExp(`\\[test-ws\\] closed tag=${tag} `), { from, ms: 20_000 }).catch(() => null);
      const m = /buffered=(\d+) destroyed=(\w+) over=(\d+)/.exec(row?.line ?? row ?? '');
      return m && { buffered: Number(m[1]), destroyed: m[2] === 'true', over: Number(m[3]) };
    };

    // ── 遅いが受け取り続けている接続は切らない ──
    {
      const mark = server.mark();
      const ws = await connect('slow');
      const total = 60, inFlight = 8;
      let sent = 0, got = 0, closed = false;
      const ask = () => { if (sent < total) ws.send(load(`slow-${++sent}`)); };
      ws.on('close', () => { closed = true; });
      ws.on('message', data => {
        if (JSON.parse(data.toString()).kind !== 'response') return;
        got++; ask();
        ws.pause(); setTimeout(() => ws.resume(), 100);
      });
      for (let i = 0; i < inFlight; i++) ask();
      await until(() => got === total || closed, 40_000);
      t.ok('遅いが受け取り続けている接続は切らず、全部届く', got === total && !closed, `${got}/${total} closed=${closed}`);
      ws.close();
      const row = await closedRow(mark, 'slow');
      t.ok('その間、送信待ちは猶予より長く上限を超えていた', row?.over > 3000, JSON.stringify(row));
    }

    // ── 受け取りを止めた接続は上限で切り、送信待ちを手放す ──
    {
      const mark = server.mark();
      const ws = await connect('stop');
      let code = null;
      ws.on('close', c => { code = c; });
      ws.pause();
      for (let i = 0; i < COMMANDS; i++) ws.send(load(`stop-${i}`));
      const row = await closedRow(mark, 'stop');
      t.ok('受け取りを止めた接続を切る', row !== null);
      t.ok('切った接続の送信待ちは手放している', row?.destroyed === true && row.buffered === 0, JSON.stringify(row));
      const line = server.lines(/\[ws\] closed a stalled connection/).at(-1)?.line ?? '';
      t.ok('切ったことを、量・つないでいた時間・手元か中継越しかだけの 1 行で残す',
        /^\s*\[ws\] closed a stalled connection: buffered=\d+MB connected=\d+s via=local$/.test(line), line);
      ws.resume();
      t.ok('受け取りを再開した画面は切断を知る（つなぎ直せる）', await until(() => code !== null), String(code));
      const again = await open({ port: server.port, token: server.token });
      t.ok('つなぎ直すと一覧を読める', (await again.cmd('listSessions')).some(s => s.id === sessionId));
      again.close();
    }

    // ── 中継越し: 端末が受け取らなくなる → ホストが切る → 接続口のストリームも片付く → つなぎ直せる ──
    {
      const wire = { held: null };
      let dc, hc;
      const deliver = target => bytes => { const b = Buffer.from(bytes); setImmediate(() => target().receive(b)); };
      const toDevice = deliver(() => dc);
      dc = new Channel({ role: 'device', transport: null, send: deliver(() => hc), hello: { app: 'test', shell: 'desktop' }, pingIntervalMs: 0 });
      hc = new Channel({ role: 'host', transport: null, pingIntervalMs: 0, hello: { app: 'test', hostName: 'h' },
        send: bytes => { if (wire.held) wire.held.push(Buffer.from(bytes)); else toDevice(bytes); } });
      pipe = { close() { dc.close(); hc.close(); } };
      hc.on('stream', s => forwardStream(s, { target: () => ({ host: '127.0.0.1', port: server.port }), token: server.token, probeMs: 200 }));
      dc.start(); hc.start();

      const screen = () => {
        const s = dc.openWs({ path: '/ws', protocols: [] });
        const state = { s, messages: [], reset: null };
        s.on('message', (data, text, release) => { state.messages.push(JSON.parse(data.toString())); release(); });
        s.on('reset', code => { state.reset = code; });
        return state;
      };
      const first = screen();
      t.ok('中継越しの画面がつながる', await until(() => first.messages.some(m => m.kind === 'ready')));

      const mark = server.mark();
      wire.held = [];   // ここから端末は何も受け取らない（窓も返らない）
      for (let i = 0; i < COMMANDS; i++) first.s.send(load(`relay-${i}`)).catch(() => {});
      const row = await closedRow(mark, 'relay');
      t.ok('中継越しでも、受け取りが止まった接続を切る',row?.destroyed === true && row.buffered === 0, JSON.stringify(row));
      t.ok('中継越しと分かる記録を残す',
        /via=relay$/.test(server.lines(/\[ws\] closed a stalled connection/).at(-1)?.line ?? ''));
      t.ok('端末が受け取らないままでも、接続口のストリームは片付く', await until(() => hc.streams.size === 0), String(hc.streams.size));

      const held = wire.held;
      wire.held = null;   // 端末が受け取りを再開する
      for (const b of held) toDevice(b);
      t.ok('受け取りを再開した端末には、切れたことが届く', await until(() => first.reset !== null), String(first.reset));
      const second = screen();
      t.ok('つなぎ直すと ready を受ける', await until(() => second.messages.some(m => m.kind === 'ready')));
      second.s.send(load('relay-again')).catch(() => {});
      t.ok('つなぎ直した接続で会話を読める', await until(() => second.messages.some(m => m.id === 'relay-again' && m.ok)));
    }
  } finally {
    pipe?.close();
    for (const ws of sockets) ws.terminate();
    await server.stop().catch(e => t.note(e.message));
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
