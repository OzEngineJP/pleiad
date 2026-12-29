import http from 'node:http';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import { createWorkspaceDataLog, forwardStream } from '../../core/remote/forward.mjs';
import { RESET_CODE } from '../../core/remote/frames.mjs';

export const name = 'remote-forward-workspace-log';
export const title = 'スマホの /workspace-data/* の失敗だけをホストのログに 1 行残す（成功・本文・トークンは残さない）';

class Stream extends EventEmitter {
  constructor(request) {
    super(); this.request = request; this.kind = 'http';
    this.done = new Promise(resolve => { this.finish = resolve; });
  }
  respond(head) { this.head = head; return Promise.resolve(); }
  write() { return Promise.resolve(); }
  end() { this.finish(this); return Promise.resolve(); }
  reset(code) { this.code = code; this.destroyed = true; this.emit('reset', code); this.finish(this); }
}

export default async function(t) {
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url.includes('drop')) return req.socket.destroy();
    const status = Number(/[?&]s=(\d+)/.exec(req.url)?.[1] ?? 200);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end('{"secret-body":"BODY-SECRET"}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const target = () => ({ host: '127.0.0.1', port: server.address().port });
  const closed = net.createServer(); closed.listen(0, '127.0.0.1'); await once(closed, 'listening');
  const closedPort = closed.address().port;
  await new Promise(resolve => closed.close(resolve));

  const json = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  const device = { id: 'dJUFQuSECRETREST', platform: 'android' };
  /** 1 つの要求を流して、残った行を返す（log は要求ごとに別の関数にして、間引きを混ぜない） */
  const run = async (path, { method = 'POST', headers = json, dev = device, to = target, ...extra } = {}) => {
    const lines = [];
    const log = line => lines.push(line);
    const stream = new Stream({ method, path, headers });
    forwardStream(stream, { target: to, token: 'host-ui', device: dev, log, ...extra });
    if (method === 'POST') { stream.emit('data', Buffer.from('{"memo":"REQ-BODY-TEXT"}'), () => {}); stream.emit('end'); }
    await Promise.race([stream.done, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('forward timeout')), 5000); timer.unref();
      stream.done.finally(() => clearTimeout(timer));
    })]);
    return { lines, stream };
  };

  try {
    const ok = await run('/workspace-data/workspaces?token=QUERY-SECRET');
    t.ok('成功（200）は何も残さない', ok.stream.head.status === 200 && ok.lines.length === 0, JSON.stringify(ok.lines));

    const denied = await run('/workspace-data/workspaces?token=QUERY-SECRET&s=401');
    t.ok('ホストが 401 を返したら、時刻・メソッド・パス・status・種類・端末の先頭 6 字を 1 行で残す',
      denied.stream.head.status === 401 && denied.lines.length === 1 &&
      /^remote workspace-data: \d{4}-\d\d-\d\dT[\d:.]+Z POST \/workspace-data\/workspaces status=401 kind=response dev=dJUFQu$/.test(denied.lines[0]), JSON.stringify(denied.lines));
    t.ok('記録に本文・クエリ（token）・端末 id の残りを含めない',
      !/SECRET|BODY|memo|token|REST/.test(denied.lines.join('\n')), denied.lines.join('\n'));
    for (const s of [404, 415, 500, 502]) {
      const r = await run(`/workspace-data/workspaces?s=${s}`);
      t.ok(`ホストの ${s} も残す`, r.lines.length === 1 && r.lines[0].includes(`status=${s} kind=response`), JSON.stringify(r.lines));
    }
    t.ok('3xx は失敗として残さない', (await run('/workspace-data/workspaces?s=304')).lines.length === 0);

    // 防火壁が断った（HTTP の応答は作られず RESET 3）。理由だけ残す
    for (const operation of ['getPage', 'editBlocks']) {
      const blocked = await run('/workspace-data/' + operation + '?personalPlace=pc', { scope: { sessionId: 'conversation' } });
      t.ok('会話だけの接続では個人のページを中継しない ' + operation, blocked.stream.code === RESET_CODE.FORBIDDEN);
    }
    const refusals = [
      ['Content-Type が JSON でない', { headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' } }, 'content-type'],
      ['出どころが cross-site', { headers: { ...json, 'sec-fetch-site': 'cross-site' } }, 'fetch-site'],
      ['端末 id が無い', { dev: null }, 'no-device'],
      ['変更系のメソッド（PUT）', { method: 'PUT' }, 'method'],
    ];
    for (const [label, options, kind] of refusals) {
      const r = await run('/workspace-data/workspaces', options);
      t.ok(`断ったときは理由を残す: ${label}`, r.stream.code === RESET_CODE.FORBIDDEN && r.lines.length === 1 &&
        r.lines[0].includes(`status=reset kind=${kind}`), JSON.stringify(r.lines));
    }
    const other =await (async () => {
      const lines = []; const stream = new Stream({ method: 'POST', path: '/workspace-data/workspaces', headers: json, destination: 'other' });
      forwardStream(stream, { target, token: 'host-ui', device, log: line => lines.push(line) });
      await stream.done; return { lines, stream };
    })();
    t.ok('不明な行き先も理由を残して断る', other.stream.code === RESET_CODE.FORBIDDEN && other.lines.length === 1 && other.lines[0].includes('kind=destination'), JSON.stringify(other.lines));

    // ホストのサーバーへ届かなかった
    const refused = await run('/workspace-data/workspaces', { to: () => ({ host: '127.0.0.1', port: closedPort }) });
    t.ok('ホストのサーバーへつながらなければ 502 と種類を残す', refused.stream.head.status === 502 &&
      refused.lines.length === 1 && refused.lines[0].includes('status=502 kind=transfer-refused'), JSON.stringify(refused.lines));
    const dropped = await run('/workspace-data/workspaces?drop=1');
    t.ok('応答の前に切られたら 502 と種類を残す', dropped.stream.head.status === 502 &&
      dropped.lines.length === 1 && dropped.lines[0].includes('status=502 kind=transfer-failed'), JSON.stringify(dropped.lines));

    // /workspace-data/* 以外は残さない（量を増やさない）
    const other500 = await run('/api/env?s=500', { method: 'GET' });
    t.ok('/workspace-data/* 以外の失敗は残さない', other500.stream.head.status === 500 && other500.lines.length === 0, JSON.stringify(other500.lines));
    const noLog = new Stream({ method: 'POST', path: '/workspace-data/workspaces?s=500', headers: json });
    forwardStream(noLog, { target, token: 'host-ui', device });
    noLog.emit('end'); await noLog.done;
    t.ok('log が無ければ今までどおり転送する（何も残さず落ちない）', noLog.head.status === 500);

    // 同じ失敗が続くときの間引き
    let clock = 1_000_000;
    const lines = [];
    const note = createWorkspaceDataLog(line => lines.push(line), () => clock);
    const fail = { method: 'POST', pathname: '/workspace-data/workspaces', status: 502, kind: 'transfer-failed', device: 'dJUFQuX' };
    note(fail); clock += 1000; note(fail); clock += 1000; note(fail);
    t.ok('同じ失敗は 10 秒に 1 行まで', lines.length === 1, JSON.stringify(lines));
    clock += 10_000; note(fail);
    t.ok('間引いた数を次の行に suppressed= で付ける', lines.length === 2 && lines[1].endsWith('suppressed=2'), JSON.stringify(lines));
    note({ ...fail, status: 401, kind: 'response' });
    t.ok('別の失敗は間引かない', lines.length === 3 && lines[2].includes('status=401'), JSON.stringify(lines));
    t.ok('log が関数でなくても落ちない', (() => { try { createWorkspaceDataLog(null)(fail); return true; } catch { return false; } })());
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
