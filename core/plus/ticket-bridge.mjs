// desktop の main からの券の頼み（worker の `plus-ticket`）に答える。main は返事を 10 秒しか待たない
// （desktop/main.cjs の workerRequest）ので、その前に打ち切り、どの段で切れたかを code で返す:
// timeout_config（/v1/auth/config）・timeout_token（ID トークン）・timeout_workspace（組織の PC の確かめ）・
// timeout_challenge・timeout_ticket（券の api）
export const PLUS_TICKET_DEADLINE_MS = 8_000;

const PATHS = ['/v1/tickets/challenge', '/v1/tickets'];

/**
 * @param {{ path: string, body?: object, tenantId?: string }} data  main のメッセージ
 * @param {object} o
 * @param {() => Promise<number|null>} o.admission  /v1/auth/config の admission
 * @param {object} o.session  createPlusSession（snapshot()・getIdToken()）
 * @param {(method: string, path: string, body: object) => Promise<object>} o.request  個人の PC の券の api
 * @param {(o: { data: object, path: string, next: () => void }) => Promise<object>} o.workspaceTicket
 *        組織の PC の券。券の api を呼ぶ直前に next() を呼ぶ（期限を過ぎていれば next() が投げる）
 * @returns {Promise<{ ok: boolean, body?: object, status?: number|null, code?: string|null, error?: string, admission: number|null }>}
 */
export async function answerPlusTicket(data, { admission, session, request, workspaceTicket, timeoutMs = PLUS_TICKET_DEADLINE_MS, timers = globalThis }) {
  let stage = 'config';
  let known = null;
  let expired = false;
  const enter = next => {
    // 返事を済ませた後は、次の段（api への頼み）へ進まない
    if (expired) throw new Error('expired');
    stage = next;
  };
  const run = async () => {
    known = await admission();
    const path = PATHS.includes(data.path) ? data.path : null;
    if (!path) throw Object.assign(new Error('bad path'), { status: 400, code: 'bad_request' });
    if (!session.snapshot().signedIn) throw Object.assign(new Error('not signed in'), { code: 'not_signed_in' });
    const last = path.endsWith('/challenge') ? 'challenge' : 'ticket';
    enter('token');
    await session.getIdToken();
    if (data.tenantId) {
      enter('workspace');
      return workspaceTicket({ data, path, next: () => enter(last) });
    }
    enter(last);
    return request('POST', path, data.body && typeof data.body === 'object' ? data.body : {});
  };
  let timer = null;
  const deadline = new Promise(resolve => {
    timer = timers.setTimeout(() => { expired = true; resolve({ ok: false, status: null, code: `timeout_${stage}`, error: 'timeout' }); }, timeoutMs);
  });
  const answer = run().then(body => ({ ok: true, body }), e => ({
    ok: false, status: typeof e?.status === 'number' ? e.status : null,
    code: typeof e?.code === 'string' ? e.code : null, error: String(e?.message ?? e),
  }));
  try { return { ...await Promise.race([answer, deadline]), admission: known }; }
  finally { timers.clearTimeout(timer); }
}
