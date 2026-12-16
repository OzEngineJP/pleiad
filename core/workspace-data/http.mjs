import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { openWorkspaceData } from './index.mjs';
import { isObject, WorkspaceError } from '../workspace-data-core/validation.mjs';
import { fetchSiteOk } from '../page-auth.mjs';
import { PLUS_ONLY_SCREEN } from './agent.mjs';

export const WORKSPACE_DATA_PATH = '/workspace-data';
const MOVE_OPERATIONS = ['movePlan', 'movePages', 'moveStatus', 'moveStop', 'moveAbandon'];
const operations = new Set([
  'listPages', 'createPage', 'getPage', 'updatePage', 'deletePage', 'restorePage', 'listTrash', 'purgeTrash', 'editBlocks', 'exchange',
  'addComment', 'listComments', 'resolveComment', 'search',
  'createDatabase', 'listDatabases', 'getDatabase', 'saveDatabase', 'parseFormula', 'getView', 'resolveView', 'listPeople',
  'createRow', 'getRow', 'updateRow', 'backlinks', 'addAttachment', 'getAttachment',
  'exportWorkspace', 'previewWorkspace', 'importWorkspace', 'exportMarkdown', 'importMarkdown',
  'previewCsv', 'importCsv', 'exportCsv', 'capabilities', 'workspaces', 'selectWorkspace', 'createWorkspace', 'pageSharing',
  // Plus のストレージの使用量と、添付を消す・ごみ箱から戻す口。Plus につながる backend だけが持つ
  'storageUsage', 'deleteAttachment', 'restoreAttachment',
  // 共同編集（Plus の中継だけ）: ページ同期の中継・範囲、と知らせの購読（GET の SSE）
  // pagePresence = 自分のカーソルを、開いている pageEvents の接続（stream）から collab へ知らせる
  'pageSync', 'pageSyncScope', 'pageEvents', 'pagePresence',
  // データベースの変更の知らせの購読（GET の SSE。Plus の中継だけ）
  'databaseEvents',
  // この PC と Plus の間のページの移動（moves を渡したときだけ）: 移す前の見積もり・移す・進み具合・止める・途中のものをやめる
  ...MOVE_OPERATIONS,
  // 新しいページを置く場所の既定（ホストが覚える。{} で読み、{ value: 'pc' | 'plus' } で決める。defaultPlace を渡したときだけ）
  'defaultPlace',
]);
function pcUserName() {
  try { return os.userInfo().username || 'PC'; } catch { return 'PC'; }
}
const backendOnly = new Set(['pageSync', 'pageSyncScope', 'pageEvents', 'pagePresence', 'databaseEvents']);
// Plus にしか無い口。この PC のページ（place: 'pc'）には無い（コメント・共有は Plus のページだけ）
const plusOnly = new Set([...PLUS_ONLY_SCREEN, 'selectWorkspace', 'createWorkspace']);
// 1 つのカーソルの大きさの上限（Yjs の相対位置 2 つ。本文は載らない）
const CURSOR_LIMIT = 2_048;
const errorStatus = new Map([['NOT_FOUND', 404], ['CONFLICT', 409], ['GENERATION', 409],
  ['FORBIDDEN', 403], ['CAPACITY', 413], ['STOPPED', 409], ['MOVE_INCOMPLETE', 409], ['MOVE_ABANDONED', 409]]);

/**
 * backend を渡すと、ローカルの SQLite を開かずにそこへ回す（デスクトップ版は core/plus/workspace-pages.mjs の中継）。
 * backend の誤りは WorkspaceError（status・quota を持てる）で返す。
 * local: true なら、入力の place が 'pc' の呼び出しは backend があってもこの PC の SQLite へ回す（個人のワークスペースの
 * この PC の分。サインインしていなくても使える）。place を省くと今までどおり（backend があればそこ）。
 * moves: この PC と Plus の間の移動（core/plus/page-moves.mjs の createPageMoves）。
 * defaultPlace: 新しいページを置く場所の既定の覚え（core/plus/default-place.mjs。AI の既定と同じもの）。
 */
export function makeWorkspaceDataHttp(dataDir, { authorize, log = () => {}, backend, actor, local = false, moves, defaultPlace }) {
  function send(res, status, value) {
    const body = JSON.stringify(value);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }

  // 開いている pageEvents の接続ごとの、カーソルを collab へ知らせる口（stream の id → announce）
  const streams = new Map();

  /**
   * GET /workspace-data/pageEvents?page=&generation= : 開いているページの、Plus で保存された変更の知らせを流す（SSE）。
   * event: ready（つながった・つなぎ直した。画面は追いつきの同期をする。data の stream は pagePresence で使う）/ message（collab の stateless の JSON）
   *        / presence（このページを開いている自分以外の人。data は {peers}）/ stop（止まった）
   */
  function pageEvents(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET');
      return send(res, 405, { code: 'METHOD' });
    }
    const query = new URL(req.url, 'http://host').searchParams;
    const pageId = query.get('page') ?? '';
    const generation = Number(query.get('generation'));
    if (!pageId || !Number.isSafeInteger(generation) || generation < 1) return send(res, 400, { code: 'INVALID' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', connection: 'keep-alive' });
    res.write(': open\n\n');
    const event = (name, data) => { if (!res.writableEnded) res.write(`event: ${name}\ndata: ${JSON.stringify(data ?? {})}\n\n`); };
    // 間に挟まるものが黙った接続を切らないよう、ときどき空の行を送る
    const keep = setInterval(() => { if (!res.writableEnded) res.write(': keep\n\n'); }, 25_000);
    let unsubscribe = () => {};
    const stream = randomUUID();
    const end = () => { clearInterval(keep); streams.delete(stream); unsubscribe(); };
    req.on('close', end);
    Promise.resolve(backend.subscribe({ pageId, generation }, {
      onOpen: () => event('ready', { stream }),
      onMessage: message => event('message', message),
      onPresence: peers => event('presence', { peers }),
      onStop: reason => { event('stop', { reason }); end(); res.end(); },
    })).then(stop => {
      if (res.writableEnded || req.destroyed) stop?.();
      else {
        unsubscribe = () => stop?.();
        if (typeof stop?.announce === 'function') streams.set(stream, stop.announce);
      }
    }, error => {
      log('pageEvents: ' + String(error?.code ?? error?.name ?? 'error'));
      event('stop', { reason: error?.code ?? 'UNAVAILABLE' });
      end();
      res.end();
    });
  }

  /**
   * GET /workspace-data/databaseEvents?database= : 開いているデータベースの変更の知らせを流す（SSE）。
   * event: message（collab の database_row・database_schema・database_linked と、つなぎ直した印の reconnected。画面は読み直す）
   */
  function databaseEvents(req, res) {
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET');
      return send(res, 405, { code: 'METHOD' });
    }
    const databaseId = new URL(req.url, 'http://host').searchParams.get('database') ?? '';
    if (!databaseId) return send(res, 400, { code: 'INVALID' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', connection: 'keep-alive' });
    res.write(': open\n\n');
    const keep = setInterval(() => { if (!res.writableEnded) res.write(': keep\n\n'); }, 25_000);
    let unsubscribe = () => {};
    req.on('close', () => { clearInterval(keep); unsubscribe(); });
    Promise.resolve(backend.subscribeDatabase(databaseId, notice => {
      if (!res.writableEnded) res.write(`event: message\ndata: ${JSON.stringify(notice)}\n\n`);
    })).then(stop => {
      if (res.writableEnded || req.destroyed) stop?.();
      else unsubscribe = () => stop?.();
    }, error => {
      log('databaseEvents: ' + String(error?.code ?? error?.name ?? 'error'));
      clearInterval(keep);
      res.end();
    });
  }

  return async function handle(req, res, pathname) {
    const operation = pathname.slice(WORKSPACE_DATA_PATH.length + 1);
    if (!operations.has(operation)) return send(res, 404, { code: 'NOT_FOUND' });
    if (!authorize(req) || !fetchSiteOk(req.headers['sec-fetch-site'])) return send(res, 401, { code: 'UNAUTHORIZED' });
    if (backendOnly.has(operation) && !backend?.subscribe) return send(res, 404, { code: 'NOT_FOUND' });
    if (operation === 'pageEvents') return pageEvents(req, res);
    if (operation === 'databaseEvents') return backend.subscribeDatabase ? databaseEvents(req, res) : send(res, 404, { code: 'NOT_FOUND' });
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      return send(res, 405, { code: 'METHOD' });
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return send(res, 415, { code: 'CONTENT_TYPE' });
    }
    let input;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return send(res, 400, { code: 'INVALID_JSON' }); }
    if (!isObject(input)) return send(res, 400, { code: 'INVALID' });
    if (operation === 'pagePresence') {
      const { stream, cursor } = input;
      if (typeof stream !== 'string' || !(cursor === null || (isObject(cursor) && isObject(cursor.anchor) && isObject(cursor.head)
        && JSON.stringify(cursor).length <= CURSOR_LIMIT))) return send(res, 400, { code: 'INVALID' });
      const announce = streams.get(stream);
      if (!announce) return send(res, 404, { code: 'NOT_FOUND' });
      announce(cursor);
      return send(res, 200, {});
    }
    if (operation === 'defaultPlace') {
      if (!defaultPlace) return send(res, 404, { code: 'NOT_FOUND' });
      if (input.value !== undefined) {
        if (input.value !== 'pc' && input.value !== 'plus') return send(res, 400, { code: 'INVALID' });
        defaultPlace.set(input.value);
      }
      return send(res, 200, { value: defaultPlace.get() ?? null });
    }
    const { place, ...rest } = input;
    if (place !== undefined && place !== 'pc' && place !== 'plus') return send(res, 400, { code: 'INVALID' });
    // 置き場所の口が無い所（この PC にページを置かないホスト・Plus につながらないホスト）
    if ((place === 'pc' && backend && !local) || (place === 'plus' && !backend)) return send(res, 404, { code: 'NOT_FOUND' });
    const onThisPc = !backend || place === 'pc';
    let data;
    try {
      if (MOVE_OPERATIONS.includes(operation)) {
        if (!moves) return send(res, 404, { code: 'NOT_FOUND' });
        const { pageIds, to, requestId } = rest;
        const result = operation === 'movePlan' ? await moves.plan({ pageIds, to })
          : operation === 'movePages' ? await moves.move({ pageIds, to, requestId })
            : operation === 'moveStatus' ? moves.status()
              : operation === 'moveStop' ? moves.stop({ requestId }) : await moves.abandon({ requestId });
        return send(res, 200, result);
      }
      if (!onThisPc) return send(res, 200, await backend.run(operation, rest));
      // この画面の「Plus では出さない入口」の印。ローカルのストアは全部持つので、印は空（= 全部出す）
      if (operation === 'capabilities') return send(res, 200, { groupBy: true, subItems: true, viewDelete: true });
      // ワークスペースの切り替えは Plus のものだけ。ローカルのストアは 1 つで、選べる所が無い（画面は切り替えの行を出さない）。
      // ただし place: 'pc' で聞かれたら、この PC のユーザー名の個人のワークスペース 1 つを答える（サインインしていない画面の左の列の名前）
      if (operation === 'workspaces') {
        return send(res, 200, place === 'pc'
          ? { key: 'local', current: 'personal', items: [{ id: 'personal', name: pcUserName() + "'s workspace", kind: 'personal', role: 'owner', group: 'personal', writable: true }] }
          : { key: 'local', current: '', items: [] });
      }
      // 使用量と容量・添付のごみ箱は Plus のもの。ローカルのストアには無い（画面は、バナーを出さない）
      if (operation === 'pageSharing' || operation === 'selectWorkspace' || operation === 'createWorkspace' || operation === 'storageUsage'
        || operation === 'deleteAttachment' || operation === 'restoreAttachment' || operation === 'listPeople'
        || (place === 'pc' && plusOnly.has(operation)) || backendOnly.has(operation)) {
        return send(res, 404, { code: 'NOT_FOUND' });
      }
      // actor は作成者・更新者の列に入る名前（無ければその列は空のまま）
      data = openWorkspaceData(dataDir, actor && { actor });
      return send(res, 200, data[operation](rest));
    } catch (error) {
      if (error instanceof WorkspaceError) {
        return send(res, error.status ?? errorStatus.get(error.code) ?? 400,
          { code: error.code, message: error.message, ...(error.quota && { quota: error.quota }), ...(error.detail && { detail: error.detail }) });
      }
      log(operation + ': ' + String(error?.code ?? error?.name ?? 'error'));
      return send(res, 500, { code: 'INTERNAL' });
    } finally { data?.close(); }
  };
}
