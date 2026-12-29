import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { openWorkspaceData } from './index.mjs';
import { ERROR_STATUS, STORE_CAPABILITIES } from './store.mjs';
import { isObject, WorkspaceError } from '../workspace-data-core/validation.mjs';
import { fetchSiteOk } from '../page-auth.mjs';
import { PLUS_ONLY_SCREEN } from './agent.mjs';
import { readMoved } from './moved.mjs';

export const WORKSPACE_DATA_PATH = '/workspace-data';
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
]);
function pcUserName() {
  try { return os.userInfo().username || 'PC'; } catch { return 'PC'; }
}
const backendOnly = new Set(['pageSync', 'pageSyncScope', 'pageEvents', 'pagePresence', 'databaseEvents']);
// Plus にしか無い口。この PC のページ（place: 'pc'）には無い（コメント・共有は Plus のページだけ）
const plusOnly = new Set([...PLUS_ONLY_SCREEN, 'selectWorkspace', 'createWorkspace']);
// 1 つのカーソルの大きさの上限（Yjs の相対位置 2 つ。本文は載らない）
const CURSOR_LIMIT = 2_048;

/**
 * backend を渡すと、ローカルの SQLite を開かずにそこへ回す（デスクトップ版は core/plus/workspace-pages.mjs の中継）。
 * backend の誤りは WorkspaceError（status・quota を持てる）で返す。
 * local は、この PC のページの店（openWorkspaceStore）を開く関数。あれば、入力の place が 'pc' の呼び出しは backend があってもそこへ回す（個人の
 * ワークスペースのこの PC の分。サインインしていなくても使える）。今の保存先がこの PC でなければ、local が WorkspaceError で断る。place を省くと今までどおり（backend があればそこ）。
 */
export function makeWorkspaceDataHttp(dataDir, { authorize, log = () => {}, backend: defaultBackend, actor, local, ownPages, movedPageIds, personalTarget, personalPlusPages }) {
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
  function pageEvents(req, res, backend, target) {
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
        if (typeof stop?.announce === 'function') streams.set(stream, { announce: stop.announce, target });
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
  function databaseEvents(req, res, backend) {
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
    const target = new URL(req.url, 'http://host').searchParams.get('personalPlace');
    const current = () => target === null || (target !== '' && target === personalTarget?.());
    const unavailable = () => send(res, 503, { code: 'UNAVAILABLE' });
    if (!current()) return unavailable();
    const targetPlace = target?.startsWith('plus:') ? 'plus' : target?.startsWith('server:') ? 'server' : 'pc';
    let backend = defaultBackend;
    if (target !== null) {
      if (operation === 'createWorkspace' || operation === 'selectWorkspace') return send(res, 404, { code: 'NOT_FOUND' });
      if (targetPlace === 'plus') {
        backend = await personalPlusPages?.(target).catch(() => null);
        if (!backend || !current()) return unavailable();
      } else if (backendOnly.has(operation)) return send(res, 404, { code: 'NOT_FOUND' });
    }
    if (backendOnly.has(operation) && !backend?.subscribe) return send(res, 404, { code: 'NOT_FOUND' });
    if (operation === 'pageEvents') return pageEvents(req, res, backend, target);
    if (operation === 'databaseEvents') return backend.subscribeDatabase ? databaseEvents(req, res, backend) : send(res, 404, { code: 'NOT_FOUND' });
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
    if (!current()) return unavailable();
    if (operation === 'pagePresence') {
      const { stream, cursor } = input;
      if (typeof stream !== 'string' || !(cursor === null || (isObject(cursor) && isObject(cursor.anchor) && isObject(cursor.head)
        && JSON.stringify(cursor).length <= CURSOR_LIMIT))) return send(res, 400, { code: 'INVALID' });
      const subscriber = streams.get(stream);
      if (!subscriber || subscriber.target !== target) return send(res, 404, { code: 'NOT_FOUND' });
      subscriber.announce(cursor);
      return send(res, 200, {});
    }
    const { place = target === null ? undefined : targetPlace, ...rest } = input;
    if (target !== null && place !== targetPlace) return unavailable();
    if (place !== undefined && place !== 'pc' && place !== 'plus' && place !== 'server') return send(res, 400, { code: 'INVALID' });
    // 置き場所の口が無い所（この PC にページを置かないホスト・Plus につながらないホスト）
    if ((place === 'pc' && backend && !local) || (place === 'plus' && !backend)) return send(res, 404, { code: 'NOT_FOUND' });
    const onThisPc = !backend || place === 'pc';
    // 移行の前の id は、個人のページだけ今の id でたどる。Plus では、今のワークスペースが個人の時だけ
    const moved = movedPageIds && (async (id) => {
      const ids = movedPageIds(id);
      return ids.length && !onThisPc && place !== 'server' && !await backend.personal?.() ? [] : ids;
    });
    const answer = async run => {
      const result = await readMoved(operation, rest, run, moved);
      return current() ? send(res, 200, result) : unavailable();
    };
    let data;
    try {
      if (place === 'server') {
        const server = ownPages?.();
        if (!server) return send(res, 503, { code: 'UNAVAILABLE' });
        return await answer(input => server.run(operation, input));
      }
      if (!onThisPc) return await answer(input => backend.run(operation, input));
      // この画面の「Plus では出さない入口」の印。ローカルのストアは全部持つので、印は空（= 全部出す）
      if (operation === 'capabilities') return send(res, 200, STORE_CAPABILITIES);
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
      data = place === 'pc' && local ? local() : openWorkspaceData(dataDir, actor && { actor });
      return await answer(input => data[operation](input));
    } catch (error) {
      if (error instanceof WorkspaceError) {
        return send(res, error.status ?? ERROR_STATUS.get(error.code) ?? 400,
          { code: error.code, message: error.message, ...(error.quota && { quota: error.quota }), ...(error.detail && { detail: error.detail }) });
      }
      log(operation + ': ' + String(error?.code ?? error?.name ?? 'error'));
      return send(res, 500, { code: 'INTERNAL' });
    } finally { data?.close(); }
  };
}
