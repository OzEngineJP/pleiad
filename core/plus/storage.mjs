// Pleiad Plus の「ストレージ」（保存容量）の使用量の読み取り。
// デスクトップ版の中継（core/plus/workspace-pages.mjs）と、Plus が配るブラウザー版（web/ui/data/plus-workspace.mjs）が、
// このファイルを同じように使う。node の機能は使わない（ブラウザーでも読める）。2 つの版の違いは、Plus へ出す口（app）だけ:
//   app.storageRequest('GET', 'usage', undefined, { signal }) -> 今の範囲（tenant）の /storage/usage へ送る
//     デスクトップ版: Plus のログイン（Bearer）で /v1/tenants/{tenantId}/storage/usage
//     ブラウザー版: 同じオリジンの /session/tenants/{tenantId}/storage/usage（セッション + CSRF）
// ここで使う口は使用量（GET usage）だけ。添付の一覧は Pleiad から呼ばない（Plus の設定 › ストレージの画面でする）。
// ブロックを外す（ファイルはどのブロックにも使われなくなったときだけごみ箱へ: POST …/pages/{pageId}/sharing/attachments/{id}/release）・
// ごみ箱から戻す（POST /storage/restore）は、書く操作として
// core/plus/workspace-operations.mjs（deleteAttachment・restoreAttachment）にある。
import { STORAGE_LIMIT, WorkspaceRelayError } from './workspace-operations.mjs';
import { isObject } from '../workspace-data-core/validation.mjs';

/** Plus が、ワークスペースの保存容量の上限で断るときの名前（413 の code）。定義は workspace-operations.mjs（誤りの組み立てが使う） */
export { STORAGE_LIMIT };

const WARNINGS = [0, 80, 95, 100];
const byteCount = value => Number.isFinite(value) && value >= 0 ? value : undefined;

/** 使用量が上限の何 % か（warningPercent が無いときの代わり）。上限が 0 のときは出さない（0） */
function derivedWarning(usedBytes, limitBytes) {
  if (!(limitBytes > 0)) return 0;
  const percent = (usedBytes / limitBytes) * 100;
  return percent >= 100 ? 100 : percent >= 95 ? 95 : percent >= 80 ? 80 : 0;
}

/**
 * GET /storage/usage の答えを、画面が読む形にそろえる。読めないとき（使用量か上限が数でない）は undefined。
 * { usedBytes, limitBytes, remainingBytes, filesBytes, hostsBytes: number | null, hostsKnown, warningPercent: 0|80|95|100, canAddCapacity }
 */
export function normalizeStorageUsage(raw) {
  if (!isObject(raw)) return undefined;
  const usedBytes = byteCount(raw.usedBytes);
  const limitBytes = byteCount(raw.limitBytes);
  if (usedBytes === undefined || limitBytes === undefined) return undefined;
  const hostsKnown = raw.hostsKnown === true;
  return {
    usedBytes,
    limitBytes,
    remainingBytes: byteCount(raw.remainingBytes) ?? Math.max(0, limitBytes - usedBytes),
    filesBytes: byteCount(raw.filesBytes) ?? 0,
    hostsBytes: hostsKnown ? byteCount(raw.hostsBytes) ?? null : null,
    hostsKnown,
    warningPercent: WARNINGS.includes(raw.warningPercent) ? raw.warningPercent : derivedWarning(usedBytes, limitBytes),
    canAddCapacity: raw.canAddCapacity === true,
  };
}

/**
 * 保存容量がいっぱいで Plus に断られた誤りか（413 workspace_storage_limit）。
 * 誤りの名前の残り方は 3 通り: Plus の誤りの code（ブラウザー版の口）、画面の名前 QUOTA_EXCEEDED + message に Plus の名前（中継・transport 越し）、
 * ページ・データベースの最上位の code（body.code）。ページ 1 つの上限など、ほかの QUOTA_EXCEEDED とは分ける
 */
export function isStorageLimit(error) {
  if (!error) return false;
  return error.code === STORAGE_LIMIT || error.message === STORAGE_LIMIT || error.body?.code === STORAGE_LIMIT
    || error.body?.error?.code === STORAGE_LIMIT;
}

/**
 * @param {{ app: { storageRequest: (method: 'GET', name: 'usage', body: undefined, options: { signal?: AbortSignal }) => Promise<any> } }} o
 * 返す操作は (input, { signal }) の形で、誤りは Plus の誤りのまま（failureOf / relayErrorOf を通すのは呼び出し側）
 */
export function createPlusStorageOperations({ app }) {
  return {
    /** 使用量。読めない答えは UNAVAILABLE（画面は、バナーを出さないだけ） */
    async storageUsage(_input, options = {}) {
      const usage = normalizeStorageUsage(await app.storageRequest('GET', 'usage', undefined, options));
      if (!usage) throw new WorkspaceRelayError('UNAVAILABLE', 'Plus storage usage unavailable');
      return usage;
    },
  };
}

/** Plus の /storage/<name> の、tenant ごとの道（口の prefix は、デスクトップが /v1、ブラウザーが /session） */
export const storagePath = (prefix, tenantId, name) => `${prefix}/tenants/${encodeURIComponent(tenantId)}/storage/${name}`;

export const storageOperations = Object.freeze(['storageUsage']);
