// 自分のサーバーのページ（正本）の口（docs/specs/remote-relay.md）。
//
// 中身は PC のページと同じ core/workspace-data。違うのは、置き場（持ち主ごとの SQLite と添付のフォルダー）と、資格の確かめ方だけ。
//
// ── 口 ─────────────────────────────────────────────────────────
//   POST /v1/pages/<操作>   本文は JSON の物。操作の名前・入力・返り値は、ホストの /workspace-data/<操作> と同じ（place は付けない）
//   GET  /v1/pages/events   持ち主のページが変わるたびに `data: {}`（中身は無い）。受けたら読み直す
//   断り: { code, message?, detail? } と HTTP の状態（/workspace-data と同じ）。資格は UNAUTHORIZED・LIMIT、大きすぎる本文は TOO_LARGE
//   資格は一覧の行の口と同じ。x-pleiad-device があれば端末、無ければホスト。どちらも持ち主のページの全部を読み書きできる。
// 協調編集は無い。版の食い違いは PC と同じく CONFLICT・GENERATION で断る。
// ホストから呼ぶ側は core/workspace-data/client.mjs。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localAgent } from '../core/workspace-data/agent.mjs';
import { WORKSPACE_SCHEMA } from '../core/workspace-data/schema.mjs';
import { ERROR_STATUS, STORE_CAPABILITIES, workspaceData } from '../core/workspace-data/store.mjs';
import { workspaceTransfer } from '../core/workspace-data/transfer.mjs';
import { isObject, WorkspaceError } from '../core/workspace-data-core/validation.mjs';
import { ERRORS, RowError } from './rows/contract.mjs';

export const PAGES_PATH = '/v1/pages/';

/** 添付は base64 で本文に載る。JSON の文字列にできる長さ（V8 の上限の手前）まで */
const BODY_BYTES = 512 * 1024 * 1024;
const KEEPALIVE_MS = 25_000;
const MAX_STREAMS = 256;

/** ストアの操作のうち、口に出す物（close と中の道具は出さない） */
const OPERATIONS = new Set([
  'listPages', 'createPage', 'getPage', 'updatePage', 'deletePage', 'restorePage', 'listTrash', 'purgeTrash', 'editBlocks', 'exchange',
  'addComment', 'listComments', 'resolveComment', 'search', 'backlinks', 'addAttachment', 'getAttachment',
  'createDatabase', 'listDatabases', 'getDatabase', 'saveDatabase', 'parseFormula', 'getView', 'resolveView', 'createRow', 'getRow', 'updateRow',
  'exportWorkspace', 'previewWorkspace', 'importWorkspace', 'exportMarkdown', 'importMarkdown', 'previewCsv', 'importCsv', 'exportCsv',
  'capabilities', 'agent-search', 'agent-readPage', 'agent-writePage', 'agent-createTask', 'agent-queryDatabase',
]);

/**
 * @param {object} o
 * @param {string} o.dir 中継の保存先（RELAY_DATA_DIR）。下の pages/ に持ち主ごとに分けて置く
 * @param {(req: import('node:http').IncomingMessage) => any} o.scopeOf ホストの資格から { ownerUid }。合わなければ RowError を投げる
 * @param {(req: import('node:http').IncomingMessage) => any} o.viewerOf 端末の資格から { uid }。同上
 * @param {(error: unknown) => void} o.onError 例外の文にはページの中身が入りうるので、そのまま記録しない
 */
export function createPagesHttp({ dir, scopeOf, viewerOf, onError }) {
  const stores = new Map();
  const streams = new Set();

  async function ownerOf(req) {
    return req.headers['x-pleiad-device'] === undefined ? (await scopeOf(req)).ownerUid : (await viewerOf(req)).uid;
  }

  function storeOf(owner) {
    let store = stores.get(owner);
    if (store) return store;
    // 持ち主の id をそのままフォルダーの名前にしない（path に使えない字が入りうる）
    const home = path.join(dir, 'pages', createHash('sha256').update(owner).digest('hex'));
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(home, 'pages.db'));
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
      db.exec(WORKSPACE_SCHEMA);
      const data = workspaceData(db, { attachmentsDir: path.join(home, 'attachments') });
      const operations = { ...data, ...workspaceTransfer(data), capabilities: () => STORE_CAPABILITIES };
      const changed = db.prepare('SELECT total_changes() AS n');
      store = { db, operations, agent: localAgent(data), changes: () => changed.get().n };
    } catch (error) {
      db.close();
      throw error;
    }
    stores.set(owner, store);
    return store;
  }

  function nudge(owner) {
    for (const stream of streams) {
      // 前の合図がまだ出ていなければ重ねない（読まない端末に溜めない）
      if (stream.owner === owner && !stream.res.writableNeedDrain) stream.res.write('data: {}\n\n');
    }
  }

  async function bodyOf(req) {
    // 長さを先に言う要求は、読み始める前に断る
    if (Number(req.headers['content-length']) > BODY_BYTES) throw new RowError('TOO_LARGE');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_BYTES) throw new RowError('TOO_LARGE');
      chunks.push(chunk);
    }
    // 全部届いてから書く。途中で切れた送信は、上の読み取りが投げるので何も残らない
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new WorkspaceError('INVALID_JSON', 'The body is not JSON'); }
    if (!isObject(input)) throw new WorkspaceError('INVALID', 'The body must be an object');
    return input;
  }

  async function openStream(req, res) {
    if (streams.size >= MAX_STREAMS) throw new RowError('LIMIT');
    const owner = await ownerOf(req);
    if (res.destroyed) return;
    const stream = { req, res, owner };
    const keepalive = setInterval(() => res.write(': \n\n'), KEEPALIVE_MS);
    streams.add(stream);
    res.on('close', () => { clearInterval(keepalive); streams.delete(stream); });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.write(': open\n\n');
  }

  return {
    /** PAGES_PATH で始まる要求を受ける */
    async handle(req, res) {
      try {
        const name = req.url.split('?')[0].slice(PAGES_PATH.length);
        if (name === 'events' && req.method === 'GET') return await openStream(req, res);
        if (req.method !== 'POST' || !OPERATIONS.has(name)) throw new WorkspaceError('NOT_FOUND', 'No such operation');
        await ownerOf(req);
        const input = await bodyOf(req);
        // 添付の送信中に端末が取り消されることがある。
        const owner = await ownerOf(req);
        const store = storeOf(owner);
        const before = store.changes();
        const result = name.startsWith('agent-') ? store.agent[name.slice(6)](input) : store.operations[name](input);
        if (store.changes() !== before) nudge(owner);
        sendJson(res, 200, result);
      } catch (error) {
        // 相手が送っている途中で切った。返す先が無い
        if (req.aborted || res.destroyed) return;
        const refused = error instanceof RowError || error instanceof WorkspaceError;
        if (!refused) onError(error);
        if (res.headersSent) return void res.destroy();
        // 本文を読み終える前に断ることがあるので、接続は使い回さない
        res.setHeader('connection', 'close');
        if (error instanceof RowError) sendJson(res, ERRORS[error.code], { code: error.code });
        else if (refused) sendJson(res, ERROR_STATUS.get(error.code) ?? 400,
          { code: error.code, message: error.message, ...(error.detail && { detail: error.detail }) });
        else sendJson(res, 500, { code: 'INTERNAL' });
      }
    },
    /** 資格が変わった（端末の取り消しなど）。読めなくなった events を切る */
    async recheck() {
      for (const { req, res, owner } of [...streams]) {
        if (await ownerOf(req).catch(() => null) !== owner) res.destroy();
      }
    },
    close() {
      for (const { res } of streams) res.destroy();
      for (const { db } of stores.values()) db.close();
      stores.clear();
    },
  };
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}
