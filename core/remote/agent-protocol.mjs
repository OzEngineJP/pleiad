// 端末の AI からの委譲の口 /agent の取り決め（docs/specs/remote-relay.md）。ホスト（agent-port.mjs）と端末（agent-link.mjs・
// ローカルのサーバーの core/remote-delegation.mjs）が同じ定数と検査を使う。純粋な部品だけ。
import crypto from 'node:crypto';
import { MAX_ACTIVE_REMOTE_TASKS } from '../execution-limits.mjs';

/** 口の path。接続口が自分で受ける（forward.mjs はローカルのサーバーへ通さない） */
export const AGENT_PATH = '/agent';
export const AGENT_PROTO = 1;
/** AI の依頼として口に出す操作は、委譲の 6 つと、接続先の使用枠の読み出し（usage。読むだけ）の 7 つだけ（任意の操作を呼ぶ道は無い） */
export const AGENT_OPS = Object.freeze(['delegate', 'status', 'wait', 'send', 'cancel', 'list', 'usage']);
/** 端末ごとの上限: 動いているタスク・1 つの便りの大きさ・同時の依頼と読み出し・接続数 */
export const AGENT_LIMITS = Object.freeze({ active: MAX_ACTIVE_REMOTE_TASKS, messageBytes: 256 * 1024, pending: 32, portsPerDevice: 4, pendingPerDevice: 64, viewsPerConn: 4 });
/** 完了した便りに載せる結果の長さ（pleiad_task_status の 1 ページと同じ） */
export const RESULT_PAGE = 16_000;
/** 端末: 委譲を送る直前、線が張り直し・ハンドシェイクの最中なら待つ上限（ホストが居ない host-offline は待たずに失敗する） */
export const AGENT_READY_WAIT_MS = 3000;
/** ホストが ready で名乗る機能の印（口の版 AGENT_PROTO は上げず、追加の能力はここに足す。古い端末は知らない項目を無視する） */
export const AGENT_FEATURES = Object.freeze({
  instructionAnchor: true,   // 経過の読み出しが、追加の指示の受付位置（anchor・taskInstruction の印の行）を運ぶ
  instructionSteer: true,    // send が走っている子のターンへ即座に渡す（次のターン送りにならない）
  childHosts: true,          // 依頼元の requester.childHosts（会話ごとの「子にも許可」のホスト）を受けて、自分がそこに入っているか確かめる
  difficulty: true,          // 指定された難しさを使い、依頼文を外部の判定へ送らない
  accounts: true,            // delegate の account（このホストの接続先）を手元と同じ規則で確かめ、usage の依頼でこのホストの接続先・使用枠を返す
});
/** 端末が受け取った features を正規化する（知っている印だけ・boolean に）。古いホスト（features 無し）は全部 false */
export function normalizeAgentFeatures(value) {
  const f = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(Object.keys(AGENT_FEATURES).map(k => [k, f[k] === true]));
}

/**
 * タスクの便り（{ t:'task' } の task・delegate/status/wait/send/cancel の応答の task）の項目と、端末の写し（台帳の行）の項目の対応の正本。
 * 送る側（core/server.mjs の remoteTaskEvent）・写す側（core/remote-delegation.mjs の patchOf）・受ける側（core/agent-tasks.mjs の MIRROR_FIELDS）は
 * すべてここから導く（写しに載せる項目を足す・変えるときは、この表を変える）。
 *   wire   便りの項目の名前
 *   mirror 写しの項目の名前（省略は便りと同じ。載せない項目は書かない）
 *   plain  true は値をそのまま写す（便りに無ければ写しから消す）。省略は値の畳み方が項目ごとに違う（status は見せかけの判定、
 *          result は終わったものだけ、routing は形を直す、telemetry は活動の写しの各項目へ分ける）ので、写す側の個別の処理が持つ
 *   optional true は便りに載らないことがある（telemetry は走っているときだけ。accountKind は送る側が名前の一覧を読み終える前の
 *          「分からない」では載せず、accountLabel は名前があるときだけ。省略は必ず載せる。値が無ければ null）
 */
export const REMOTE_TASK_FIELDS = Object.freeze([
  { wire: 'taskId' },                  // 写しの鍵（写しの項目ではない）
  { wire: 'requesterSessionId' },      // 端末自身の会話（写しには載せない）
  { wire: 'notification' },            // 通知の状態は端末側で決める（写さない）
  { wire: 'createdAt' }, { wire: 'updatedAt', mirror: 'hostUpdatedAt' },   // 写しの時刻とは別に、結果の照合に使う
  { wire: 'title', plain: true },
  { wire: 'status', mirror: 'hostWaiting' },      // 'waiting' の見せかけ → 写しの hostWaiting
  { wire: 'rawStatus', mirror: 'status' },        // 便りの rawStatus（無ければ status）が写しの status
  { wire: 'error', plain: true },
  { wire: 'limit', plain: true },
  { wire: 'loginExpired', plain: true },   // ログイン切れで失敗したときの切れた接続先（{ backend, account, name }）
  { wire: 'backend', plain: true }, { wire: 'model', plain: true }, { wire: 'effort', plain: true },
  { wire: 'accountKind', mirror: 'accountKind', optional: true },   // ホスト側で解決した接続先の種類（named・cli・unknown）。受ける側で検査する
  { wire: 'accountLabel', mirror: 'accountLabel', optional: true }, // ホスト側で伏せたアカウント・接続先の名前。受ける側で長さの上限を付ける
  { wire: 'mode', plain: true }, { wire: 'cwd', plain: true },
  { wire: 'sessionId', mirror: 'remoteSessionId', plain: true },   // ホストでの会話
  { wire: 'worktree', plain: true },
  { wire: 'routing', mirror: 'routing' },         // 形を直して写す（mode:'host'・decidedBy:'host'）
  { wire: 'result', mirror: 'result' }, { wire: 'resultLength', mirror: 'resultLength' },   // 終わったものだけ
  { wire: 'instructionRevision', plain: true },   // 追加の指示の記録の変化の番号（端末の強制再読みに使う）
  { wire: 'pendingMessages', mirror: 'hostPendingMessages', plain: true },   // ホストで待機中の追加指示の件数
  { wire: 'pendingInstructions', mirror: 'hostPendingInstructions', plain: true },   // 待機中の追加指示ごとの受付時刻と今の理由
  { wire: 'events', plain: true }, { wire: 'eventsDropped', plain: true },   // まだ依頼元へ届けていない出来事（取り消しで捨てた指示・結果不明を含む）
  { wire: 'childHosts', plain: true },            // 子を任されたときの、依頼元の会話の「子にも許可」のホスト（hostId の配列。無ければ null = 一覧の制限なし）
  { wire: 'telemetry', optional: true, mirror: ['hostTelemetry', 'hostLockWaiting', 'hostBackground', 'lastActivityAt', 'lastOutputAt', 'activeCommands'] },
]);

/** 仮の親の ID。端末の会話の ID はホストに無いので、この形で「祖先」として扱う */
export const REMOTE_OWNER_PREFIX = 'remote:';

export const remoteOwnerId = (deviceId, sessionId) => `${REMOTE_OWNER_PREFIX}${deviceId}:${sessionId}`;
export const isRemoteOwner = id => typeof id === 'string' && id.startsWith(REMOTE_OWNER_PREFIX);
/** 'remote:<deviceId>:<sessionId>' → { deviceId, sessionId }（形が違えば null）。deviceId は ':' を含まない */
export function parseRemoteOwner(id) {
  if (!isRemoteOwner(id)) return null;
  const rest = id.slice(REMOTE_OWNER_PREFIX.length);
  const i = rest.indexOf(':');
  if (i <= 0 || i === rest.length - 1) return null;
  return { deviceId: rest.slice(0, i), sessionId: rest.slice(i + 1) };
}

/** 口の便りで返す失敗の種類。code はエージェントに返す文にも使う */
export class AgentError extends Error {
  constructor(code, message, extra = {}) { super(message ?? code); this.name = 'AgentError'; this.code = code; Object.assign(this, extra); }
}

const SCOPES = ['none', 'readonly', 'workspace', 'full'];
const AUTONOMIES = ['ask', 'judge', 'never'];
const text = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

/** 「子にも許可」のホストの一覧の上限（1 つの会話に付けるホストの数） */
export const CHILD_HOSTS_MAX = 32;

/**
 * 「子にも許可」のホストの一覧（hostId の配列）を正規化する。配列でなければ null（= 一覧の制限なし）、配列なら
 * 文字列だけを重複なし・上限まで残す（空の配列は「どのホストにも任せない」）
 */
export function normalizeChildHosts(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  for (const v of value) {
    const id = typeof v === 'string' ? v.trim() : '';
    if (id && id.length <= 200 && !id.includes('\0')) seen.add(id);
    if (seen.size >= CHILD_HOSTS_MAX) break;
  }
  return [...seen];
}

/**
 * 会話が別のホストへ任せてよいホスト（hostId の配列）。null は一覧の制限なし。
 * 会話自身の一覧に加え、親をたどって根まで（別のホストから任された子は、依頼元の一覧が delegation.remote.childHosts に残る）、
 * 付いている一覧すべての共通部分にする（子の会話が一覧を広げられない = 孫の委譲も根の会話の許可の内に収まる）。
 * getSession は会話の記録（childHosts・delegation）を返す。端末の会話（remote:…）の親はたどらない
 */
export async function effectiveChildHosts(owner, getSession) {
  const lists = [];
  let id = owner;
  for (let depth = 0; id && depth < 16; depth++) {
    const session = await getSession(id);
    if (Array.isArray(session?.childHosts?.hosts)) lists.push(session.childHosts.hosts);
    const delegation = session?.delegation;
    if (Array.isArray(delegation?.remote?.childHosts)) lists.push(delegation.remote.childHosts);
    const parent = delegation?.parentSessionId;
    id = typeof parent === 'string' && !isRemoteOwner(parent) ? parent : null;
  }
  // 16 段で打ち切ると、その先の一覧を見ないまま「制限なし」か「広い一覧」に見える。たどり切れないものは読めないものとして断る側に倒す
  if (id) throw new Error('childHosts: the delegation chain is too deep to read');
  if (!lists.length) return null;
  return lists.reduce((a, b) => a.filter(h => b.includes(h)));
}

/**
 * 会話（sessionId）の「子にも許可」の実効の一覧（親の委譲の鎖との共通部分）。
 * 読めない・見つからない・壊れている・鎖が深すぎるときは []（閉じる側）を返す
 */
export async function readEffectiveChildHosts(sessionId, getSession) {
  if (!sessionId || typeof getSession !== 'function') return [];
  try {
    const hosts = await effectiveChildHosts(sessionId, async (id) => {
      const meta = await getSession(id);
      const found = meta && typeof meta === 'object'
        && Object.keys(meta).some((k) => k !== 'history' || (Array.isArray(meta.history) && meta.history.length > 0));
      if (!found) throw new Error(`session not found: ${id}`);
      if (meta.childHosts != null && !Array.isArray(meta.childHosts?.hosts)) throw new Error(`invalid childHosts: ${id}`);
      return meta;
    });
    return Array.isArray(hosts) ? [...hosts] : hosts;
  } catch {
    return [];
  }
}

/** 起こす側（target）の「子にも許可」が、呼び出し元（caller）より広いか（null は制限なし） */
export function widerChildHosts(target, caller) {
  if (!Array.isArray(caller)) return false;
  if (!Array.isArray(target)) return true;
  const allowed = new Set(caller);
  return target.some((h) => !allowed.has(h));
}

/**
 * 元の会話（fromId）の「子にも許可」の実効の一覧を、新しい会話（toId）へ写す。
 * 元に一覧が無ければ何も書かない（制限なしのまま）。読めない・壊れているときは []（どこへも任せない）を書く
 */
export async function inheritChildHosts({ store, fromId, toId, who = { by: 'human' }, via, reason, at = new Date().toISOString() }) {
  if (!fromId || !toId || !store?.get || !store?.setSessionData) return;
  const hosts = await readEffectiveChildHosts(fromId, (id) => store.get(id));
  if (hosts === null) return;
  await store.setSessionData(toId, 'childHosts', { hosts, by: who.by, via, at, ...(who.bySession ? { bySession: who.bySession } : {}) });
  await store.recordChange?.(toId, { ...who, via, field: 'childHosts', from: null, to: hosts, reason: reason ?? via });
}

/**
 * 依頼元の会話の AI の料金の払い先（料金 v2。core/plus/turn-billing.mjs）。端末が自分の会話の記録から決めて送る。
 *   { workspaceId: '<tenant>' } 組織・共有された所 / { workspaceId: null } 個人 / { unavailable: true } 端末が記録を読めなかった。
 * 項目はあるが形が壊れているものは、個人へ寄せず unavailable にする。項目が無い（古い端末）ときは null を返す（呼び元が判別する）
 */
export function normalizeRequesterBilling(value) {
  if (value === undefined) return null;
  const b = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  if (!b || b.unavailable === true) return { unavailable: true };
  if (b.workspaceId === null) return { workspaceId: null };
  const id = typeof b.workspaceId === 'string' ? b.workspaceId.trim() : '';
  if (!id || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) return { unavailable: true };
  return { workspaceId: id };
}

/**
 * 端末が送る依頼元。形を正規化する（承認モードの位置は core/modes.mjs の modePosition と同じ形。不明な値は弱い側へ）。
 * childHosts は依頼元の会話の「子にも許可」のホスト。送られたときだけ載せる（古い端末は送らないので、載らない = 一覧の制限なし）。
 * billing は依頼元の会話の料金の払い先（normalizeRequesterBilling）。送られたときだけ載せる（古い端末は載らない。新しい委譲はホストが断る = core/server.mjs の remoteDelegate）
 */
export function normalizeRequester(value) {
  const r = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  const sessionId = text(r?.sessionId, 200);
  if (!sessionId || sessionId.includes('\0')) return null;
  const m = r?.mode && typeof r.mode === 'object' ? r.mode : {};
  // 項目があるのに配列でない（壊れている）依頼は、制限なしではなく「どこへも任せない」空の一覧として扱う。項目が無いものだけが古い端末
  const childHosts = r && r.childHosts !== undefined ? normalizeChildHosts(r.childHosts) ?? [] : null;
  const billing = normalizeRequesterBilling(r?.billing);
  return {
    sessionId, title: text(r?.title, 200), backend: text(r?.backend, 40), locale: text(r?.locale, 20),
    mode: {
      scope: SCOPES.includes(m.scope) ? m.scope : 'workspace',
      autonomy: AUTONOMIES.includes(m.autonomy) ? m.autonomy : 'ask',
      enforced: m.enforced === true,
    },
    ...(childHosts ? { childHosts } : {}),
    ...(billing ? { billing } : {}),
    ...(r.supportsPleiadTaskIds === true ? { supportsPleiadTaskIds: true } : {}),
  };
}

/**
 * 中継する承認の受領証。承認の ID・タスク・道具・入力（質問なら質問の中身も）に結んだ hash。
 * ホストが中継したときに作り、答えに添えて返させる
 */
export function relayReceipt({ id, taskId, toolName, input, questions, salt }) {
  return crypto.createHash('sha256').update(JSON.stringify([salt, id, taskId, toolName ?? '', input ?? null, questions ?? null])).digest('hex');
}

/** 人の答えのうち、口へ運ぶ項目（質問の答え・注釈・自由記述）。大きさを絞る（承認の答えと同じ 1 通の上限の中で） */
export function normalizeAnswerExtras(msg) {
  const bounded = (v, max) => { if (v == null) return null; try { return JSON.stringify(v).length <= max ? v : null; } catch { return null; } };
  return {
    answers: bounded(msg?.answers, 16 * 1024), annotations: bounded(msg?.annotations, 16 * 1024),
    response: typeof msg?.response === 'string' ? msg.response.slice(0, 8 * 1024) : bounded(msg?.response, 16 * 1024),
  };
}

export const sameReceipt = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
