// 自分のサーバーのページ（relay/pages.mjs）を、ホストから呼ぶ側。
// makeWorkspaceDataHttp の backend と同じ run(操作, 入力) を持つ。操作の名前・入力・返り値は /workspace-data/<操作> と同じ。
// 断りは WorkspaceError（code と、HTTP の status）で投げる。code はストアの物（NOT_FOUND・CONFLICT・GENERATION・INVALID…）のほかに:
//   UNAVAILABLE   サーバーにつながらない・一時の不調
//   NO_STORAGE    サーバーに保存先が無いか、ページの口が無い古い版
//   UNAUTHORIZED・LIMIT・TOO_LARGE
import { isObject, WorkspaceError } from '../workspace-data-core/validation.mjs';

const refusal = (code, message, status, detail) =>
  Object.assign(new WorkspaceError(code, message), { status, ...(detail && { detail }) });

/**
 * @param {object} relay 自分の中継への道。url と headers は、ホストが中継につなぐ時の物と同じ形
 * @param {(route: string) => string} relay.url 口の path → 中継の URL（ws・wss でもよい）
 * @param {() => Record<string, string> | Promise<Record<string, string>>} relay.headers ホストの資格（authorization と x-pleiad-host）
 */
export function createPagesClient({ url, headers }) {
  return {
    async run(operation, input = {}) {
      let response, body;
      try {
        response = await fetch(url('/v1/pages/' + encodeURIComponent(operation)).replace(/^ws/, 'http'), {
          method: 'POST', headers: { ...await headers(), 'content-type': 'application/json' }, body: JSON.stringify(input), redirect: 'error',
        });
        const text = await response.text();
        try { body = JSON.parse(text); } catch { body = null; }
      } catch { throw refusal('UNAVAILABLE', 'The server cannot be reached', 503); }
      if (response.ok && body !== null) return body;
      if (isObject(body) && typeof body.code === 'string') throw refusal(body.code, body.message ?? body.code, response.status, body.detail);
      if (response.status === 404 || response.status === 501) throw refusal('NO_STORAGE', 'The server keeps no pages', 501);
      throw refusal('UNAVAILABLE', 'The server answered ' + response.status, 503);
    },
  };
}
