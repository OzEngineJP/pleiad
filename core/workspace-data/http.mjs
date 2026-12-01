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
  'previewCsv', 'importCsv', 'exportCsv', 'capabilities', 'workspaces', 'selectWorkspace',
]);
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

  return async function handle(req, res, pathname) {
    const operation = pathname.slice(WORKSPACE_DATA_PATH.length + 1);
    if (!operations.has(operation)) return send(res, 404, { code: 'NOT_FOUND' });
    if (!authorize(req) || !fetchSiteOk(req.headers['sec-fetch-site'])) return send(res, 401, { code: 'UNAUTHORIZED' });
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
      if (operation === 'selectWorkspace') return send(res, 404, { code: 'NOT_FOUND' });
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
