// 添付を断片で送る（1 件 500,000,000 バイトまで。core/server.mjs の attachStart / attachChunk / attachFinish、web/attach-upload.mjs）。
//   - サーバー: 100MB を 512 KiB の断片で受けて置き場に置く・500,000,000 バイトちょうどは始められ、1 バイト超えは断る・抜けのある断片は書かずに今の位置・
//     空の断片で今の位置を聞ける・やめたら途中のものを捨てる・知らない uploadId は断る
//   - 会話に載せるとき: 画像は data URI にせず原本の情報（file）と提示の id（原本は /present-body?sessionId&id）、文字のファイルは先頭だけ読む。
//     ホストのファイルをパスで渡した添付は store: path（今のファイル）
//   - 画面の送り手（sendAttachment）: 断片の並行・途中で切れたらつながり直すのを待って続きから・やめたら attachCancel
// fake バックエンドだけ。LLM は呼ばない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { sendAttachment, ATTACH_MAX_BYTES } from '../../web/attach-upload.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'attach-chunked';
export const title = '添付の断片送り: 500MB ちょうどは通り、1 バイト超えは断る・画像は会話に原本の情報だけ・切れても続きから';

const MB = 1024 * 1024;
const CHUNK = 512 * 1024;

/** Node には FileReader が無い。web/folder-upload.mjs の readChunk が使う readAsDataURL だけを Blob から作る */
function installFileReader() {
  if (globalThis.FileReader) return () => {};
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((ab) => { this.result = `data:application/octet-stream;base64,${Buffer.from(ab).toString('base64')}`; this.onload?.(); },
        (e) => { this.error = e; this.onerror?.(); });
    }
  };
  return () => { delete globalThis.FileReader; };
}

export default async function (t) {
  const restore = installFileReader();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-attach-chunked-'));
  const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  try {
    t.ok('上限は 500,000,000 バイト（画面とサーバーで同じ）', ATTACH_MAX_BYTES === 500_000_000);
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: ROOT });

    // ---- 100MB を、画面と同じ送り手で送る（Node の Blob を File の代わりに使う）
    const big = Buffer.alloc(100 * MB);
    for (let i = 0; i < big.length; i += 4096) big.writeUInt32LE(i, i);   // 位置の写しで中身の取り違えを見抜く
    const blob = new Blob([big]);
    Object.defineProperty(blob, 'name', { value: 'big.bin' });
    const seen = [];
    const started = Date.now();
    const r = await sendAttachment({ cmd: c.cmd, file: blob, sessionId, onProgress: (sent) => seen.push(sent) });
    const ms = Date.now() - started;
    const onDisk = await fs.readFile(r.path);
    t.ok(`100MB: 断片で送り、置き場に同じ中身で置く（${(ms / 1000).toFixed(1)} 秒）`, r.bytes === 100 * MB && onDisk.length === 100 * MB && onDisk.equals(big) && r.kind === 'file');
    t.ok('置き場は添付の置き場（会話ごと）で、途中の置き場は残らない', r.path.startsWith(path.join(dataDir, 'uploads') + path.sep) && path.basename(path.dirname(r.path)) === sessionId
      && (await fs.readdir(path.join(dataDir, 'uploads', '.partial')).catch(() => [])).length === 0, r.path);
    t.ok('進み具合は増えるだけで最後は 100MB', seen.length > 10 && seen.every((v, i) => i === 0 || v >= seen[i - 1]) && seen.at(-1) === 100 * MB);

    // ---- 上限ちょうどと 1 バイト下は始められ、1 バイト超えは断る（始める前に。中身は送らない）
    const edge = [];
    for (const size of [499_999_999, 500_000_000]) {
      const started = await c.cmd('attachStart', { sessionId, name: `edge-${size}.bin`, mime: '', size }).catch((e) => ({ error: e.message }));
      edge.push(Boolean(started?.uploadId));
      if (started?.uploadId) await c.cmd('attachCancel', { uploadId: started.uploadId });
    }
    t.ok('499,999,999 バイトと 500,000,000 バイトちょうどは attachStart で始められる', edge.every(Boolean), JSON.stringify(edge));
    const over = await c.cmd('attachStart', { sessionId, name: 'over.bin', mime: '', size: 500_000_001 }).then(() => null, (e) => e.message);
    t.ok('500,000,001 バイトは attachStart で断る（上限 500MB の文言）', /500\s?MB/.test(over ?? ''), over);
    const bad = await c.cmd('attachStart', { sessionId, name: 'x', size: -1 }).then(() => null, (e) => e.message);
    t.ok('大きさが負・数でないものは断る', Boolean(bad));

    // ---- 抜け・今の位置・やめる
    const s = await c.cmd('attachStart', { sessionId, name: 'gap.bin', mime: 'application/octet-stream', size: CHUNK * 3 });
    const part = Buffer.alloc(CHUNK, 7).toString('base64');
    const ahead = await c.cmd('attachChunk', { uploadId: s.uploadId, offset: CHUNK, data: part });
    t.ok('抜けのある断片は書かずに今の位置（0）を返す', ahead.received === 0);
    await c.cmd('attachChunk', { uploadId: s.uploadId, offset: 0, data: part });
    const where = await c.cmd('attachChunk', { uploadId: s.uploadId, offset: 0, data: '' });
    t.ok('空の断片で今の位置を聞ける（つなぎ直した後）', where.received === CHUNK);
    const early = await c.cmd('attachFinish', { uploadId: s.uploadId }).then(() => null, (e) => e.message);
    t.ok('揃う前の attachFinish は断る', Boolean(early));
    await c.cmd('attachCancel', { uploadId: s.uploadId });
    const gone = await c.cmd('attachChunk', { uploadId: s.uploadId, offset: CHUNK, data: part }).then(() => null, (e) => e.message);
    t.ok('やめたら途中のものを捨て、同じ uploadId は使えない', Boolean(gone) && (await fs.readdir(path.join(dataDir, 'uploads', '.partial')).catch(() => [])).length === 0);
    const folderId = await c.cmd('attachChunk', { uploadId: 'f'.repeat(32), offset: 0, data: '' }).then(() => null, (e) => e.message);
    t.ok('知らない uploadId（フォルダーを送る口のものを含む）は断る', Boolean(folderId));

    // ---- 会話に載せるとき: 画像は原本の情報だけ（中身は /present-body?id）、文字は先頭だけ、ホストのファイルは今のファイルの情報
    const img = new Blob([Buffer.alloc(7 * MB, 1)], { type: 'image/png' });
    Object.defineProperty(img, 'name', { value: 'large.png' });
    const upImg = await sendAttachment({ cmd: c.cmd, file: img, sessionId });
    const text = new Blob([Buffer.alloc(300 * 1024, 0x61)], { type: 'text/plain' });
    Object.defineProperty(text, 'name', { value: 'long.txt' });
    const upText = await sendAttachment({ cmd: c.cmd, file: text, sessionId });
    t.ok('画像の添付は kind: image', upImg.kind === 'image' && upText.kind === 'file');
    const hostDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-attach-host-'));
    const hostPng = path.join(hostDir, 'dot.png');
    await fs.writeFile(hostPng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
    const mark = c.mark();
    await c.cmd('sendMessage', { sessionId, messageId: 'chunked-0001', prompt: 'echo:大きな添付',
      attachments: [{ path: upImg.path, name: 'large.png', mime: 'image/png' }, { path: upText.path, name: 'long.txt', mime: 'text/plain' },
        { path: hostPng, name: 'dot.png', mime: 'image/png' }] });
    await c.waitFor((e) => e.type === 'turnEnd' && e.sessionId === sessionId, { from: mark, ms: 30_000 });
    const presents = c.events.slice(mark).filter((e) => e.type === 'present' && e.by === 'human');
    const pImg = presents.find((e) => e.kind === 'image' && e.origin === 'device'), pText = presents.find((e) => e.kind === 'file');
    const pHost = presents.find((e) => e.origin === 'host');
    t.ok('画像の添付は data URI にせず、原本の情報（store: upload・sha256・大きさ）と提示の id を載せる（省略の印は付けない）',
      pImg && !pImg.dataUri && !pImg.truncated && pImg.path === upImg.path && /^[0-9a-f-]{36}$/.test(pImg.id ?? '')
      && pImg.file?.store === 'upload' && pImg.file.size === 7 * MB && /^[0-9a-f]{64}$/.test(pImg.file.sha256) && pImg.file.type === 'image',
      JSON.stringify({ ...pImg, dataUri: pImg?.dataUri?.length }));
    t.ok('文字のファイルは先頭の 2 万字だけ（原本の情報も持つ）', pText && pText.content.length === 20000 && pText.file?.store === 'upload' && pText.file.type === 'text');
    t.ok('ホストのファイルをパスで渡した添付は、今のファイルの情報（store: path・画素数）', pHost && pHost.path === hostPng && pHost.file?.store === 'path'
      && pHost.file.pixels?.width === 1 && pHost.file.pixels.height === 1 && !pHost.truncated, JSON.stringify(pHost));
    const loaded = await c.cmd('loadSession', { sessionId });
    t.ok('履歴にも原本の情報だけで残る（読み直しても 7MB を送らない）', JSON.stringify(loaded).length < 2 * MB, String(JSON.stringify(loaded).length));
    const savedImg = loaded.presents.find((p) => p.kind === 'image' && p.origin === 'device');
    t.ok('ライブのイベントと記録は同じ提示の id を持つ', savedImg?.id === pImg?.id && savedImg.file?.sha256 === pImg.file.sha256);
    const auth = { cookie: `pleiad_token=${server.token}` };
    const body = (query, headers = {}) => fetch(`http://127.0.0.1:${server.port}/present-body?${new URLSearchParams(query)}`, { headers: { ...auth, ...headers } });
    const head4 = await body({ sessionId, id: pImg.id }, { range: 'bytes=0-3' });
    const full = await body({ sessionId, id: pImg.id }, { range: 'bytes=0-3', 'if-range': '"stale"' });
    t.ok('添付の原本は /present-body?sessionId&id で範囲で読め（206）、If-Range が合わなければ全体（200）', head4.status === 206
      && head4.headers.get('content-range') === `bytes 0-3/${7 * MB}` && Buffer.from(await head4.arrayBuffer()).equals(Buffer.alloc(4, 1))
      && full.status === 200 && full.headers.get('content-length') === String(7 * MB) && full.headers.get('content-type') === 'image/png');
    await full.body?.cancel();
    // 置き場の原本が書き換わったら（大きさ・時刻が記録と合わない）配らない（版を混ぜない）
    await fs.appendFile(upImg.path, Buffer.alloc(1));
    const changed = await body({ sessionId, id: pImg.id });
    t.ok('置き場の原本が記録と合わなくなったら配らない（404）', changed.status === 404, String(changed.status));
    await fs.rm(hostDir, { recursive: true, force: true }).catch(() => {});

    // ---- 画面の送り手: 途中で切れたら、つながり直すのを待って続きから
    let calls = 0, cut = false, cancels = 0;
    const flaky = async (command, args) => {
      if (command === 'attachChunk' && args.data && ++calls === 3 && !cut) { cut = true; throw new Error('切れた'); }
      if (command === 'attachCancel') cancels++;
      return c.cmd(command, args);
    };
    let waited = 0;
    const small = new Blob([Buffer.alloc(CHUNK * 6 + 10, 3)]);
    Object.defineProperty(small, 'name', { value: 'resume.bin' });
    const resumed = await sendAttachment({ cmd: flaky, file: small, sessionId, online: async () => { waited++; } });
    t.ok('切れたらつながり直すのを待ち、サーバーの位置から続けて送り終える', resumed?.bytes === CHUNK * 6 + 10 && waited === 1 && cancels === 0
      && (await fs.stat(resumed.path)).size === CHUNK * 6 + 10);
    const noWait = await sendAttachment({ cmd: async (command, args) => { if (command === 'attachChunk') throw new Error('だめ'); if (command === 'attachCancel') cancels++; return c.cmd(command, args); },
      file: small, sessionId, online: async (e) => { throw e; } }).then(() => null, (e) => e.message);
    t.ok('つながっているのに失敗したら（切れたのではない）続けずに失敗にし、途中のものを捨てる', noWait === 'だめ' && cancels === 1);
    let stop = false;
    const stopped = await sendAttachment({ cmd: async (command, args) => { if (command === 'attachChunk') stop = true; if (command === 'attachCancel') cancels++; return c.cmd(command, args); },
      file: small, sessionId, cancelled: () => stop });
    t.ok('やめたら null を返し、attachCancel で途中のものを捨てる', stopped === null && cancels === 2);

    // ---- 宛先のホスト（hostId）が手元でなければ attachStart に付ける。新しい会話（会話の id が無い）と、
    // ほかの PC のチャンネル（sessionId はチャンネルの id で、ルーターが会話として知らない）の両方で要る。
    // 会話の添付は呼ぶ側が hostId: null を渡し、会話の id から会話のホストへ送る
    setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
    const starts = [];
    const tiny = new Blob([Buffer.alloc(4, 1)]);
    const recorder = async (command, args) => { if (command === 'attachStart') starts.push(args); return c.cmd(command, args); };
    await sendAttachment({ cmd: recorder, file: tiny, sessionId: null, hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    await sendAttachment({ cmd: recorder, file: tiny, sessionId, hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    await sendAttachment({ cmd: recorder, file: tiny, sessionId: null, hostId: 'hostownzzzzzzzzzzzzl56od73' });
    await sendAttachment({ cmd: recorder, file: tiny, sessionId, hostId: null });
    t.ok('宛先が分かっていれば attachStart に hostId を付ける（自分のホストの実 ID も。ルーターが手元へ送り、送る前に外す）。宛先なしなら付けない',
      starts.length === 4 && starts[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && starts[0].sessionId === null
      && starts[1].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && starts[1].sessionId === sessionId
      && starts[2].hostId === 'hostownzzzzzzzzzzzzl56od73' && !('hostId' in starts[3]), JSON.stringify(starts));
    setOwnHostSource(null);
  } finally {
    restore();
    c.close();
    await server.stop();
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}
