import { openWorkspaceData } from './index.mjs';
import { isObject, WorkspaceError } from './validation.mjs';
import { fetchSiteOk } from '../page-auth.mjs';

export const WORKSPACE_DATA_PATH = '/workspace-data';
const operations = new Set([
  'listPages', 'createPage', 'getPage', 'updatePage', 'deletePage', 'restorePage', 'editBlocks', 'exchange',
  'addComment', 'listComments', 'resolveComment', 'search',
  'createDatabase', 'listDatabases', 'getDatabase', 'saveDatabase', 'parseFormula', 'getView', 'resolveView',
  'createRow', 'getRow', 'updateRow', 'backlinks', 'addAttachment', 'getAttachment',
  'exportWorkspace', 'previewWorkspace', 'importWorkspace', 'exportMarkdown', 'importMarkdown',
  'previewCsv', 'importCsv', 'exportCsv', 'capabilities', 'workspaces', 'selectWorkspace', 'pageSharing',
  // 共同編集（Plus の中継だけ）: ページ同期の中継・範囲、と知らせの購読（GET の SSE）
  'pageSync', 'pageSyncScope', 'pageEvents',
]);
const backendOnly = new Set(['pageSync', 'pageSyncScope', 'pageEvents']);
const errorStatus = new Map([['NOT_FOUND', 404], ['CONFLICT', 409], ['GENERATION', 409],
  ['FORBIDDEN', 403], ['CAPACITY', 413]]);

/**
 * backend を渡すと、ローカルの SQLite を開かずにそこへ回す（デスクトップ版は core/plus/workspace-pages.mjs の中継）。
 * backend の誤りは WorkspaceError（status・quota を持てる）で返す。
 */
export function makeWorkspaceDataHttp(dataDir, { authorize, log = () => {}, backend }) {
  function send(res, status, value) {
    const body = JSON.stringify(value);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }

  /**
   * GET /workspace-data/pageEvents?page=&generation= : 開いているページの、Plus で保存された変更の知らせを流す（SSE）。
   * event: ready（つながった・つなぎ直した。画面は追いつきの同期をする）/ message（collab の stateless の JSON）/ stop（止まった）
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
    const end = () => { clearInterval(keep); unsubscribe(); };
    req.on('close', end);
    Promise.resolve(backend.subscribe({ pageId, generation }, {
      onOpen: () => event('ready'),
      onMessage: message => event('message', message),
      onStop: reason => { event('stop', { reason }); end(); res.end(); },
    })).then(stop => {
      if (res.writableEnded || req.destroyed) stop?.();
      else unsubscribe = () => stop?.();
    }, error => {
      log('pageEvents: ' + String(error?.code ?? error?.name ?? 'error'));
      event('stop', { reason: error?.code ?? 'UNAVAILABLE' });
      end();
      res.end();
    });
  }

  return async function handle(req, res, pathname) {
    const operation = pathname.slice(WORKSPACE_DATA_PATH.length + 1);
    if (!operations.has(operation)) return send(res, 404, { code: 'NOT_FOUND' });
    if (!authorize(req) || !fetchSiteOk(req.headers['sec-fetch-site'])) return send(res, 401, { code: 'UNAUTHORIZED' });
    if (backendOnly.has(operation) && !backend?.subscribe) return send(res, 404, { code: 'NOT_FOUND' });
    if (operation === 'pageEvents') return pageEvents(req, res);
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
    let data;
    try {
      if (backend) return send(res, 200, await backend.run(operation, input));
      // この画面の「Plus では出さない入口」の印。ローカルのストアは全部持つので、印は空（= 全部出す）
      if (operation === 'capabilities') return send(res, 200, {});
      // ワークスペースの切り替えは Plus のものだけ。ローカルのストアは 1 つで、選べる所が無い（画面は切り替えの行を出さない）
      if (operation === 'workspaces') return send(res, 200, { key: 'local', current: '', items: [] });
      if (operation === 'pageSharing' || operation === 'selectWorkspace') return send(res, 404, { code: 'NOT_FOUND' });
      data = openWorkspaceData(dataDir);
      return send(res, 200, data[operation](input));
    } catch (error) {
      if (error instanceof WorkspaceError) {
        return send(res, error.status ?? errorStatus.get(error.code) ?? 400,
          { code: error.code, message: error.message, ...(error.quota && { quota: error.quota }) });
      }
      log(operation + ': ' + String(error?.code ?? error?.name ?? 'error'));
      return send(res, 500, { code: 'INTERNAL' });
    } finally { data?.close(); }
  };
}
