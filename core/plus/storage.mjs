// Pleiad Plus の「ストレージ」（保存容量）の読み取りと、ごみ箱からの「元に戻す」。
// デスクトップ版の中継（core/plus/workspace-pages.mjs）と、Plus が配るブラウザー版（web/ui/data/plus-workspace.mjs）が、
// このファイルを同じように使う。node の機能は使わない（ブラウザーでも読める）。2 つの版の違いは、Plus へ出す口（app）だけ:
//   app.storageRequest(method, name, body, { signal }) -> 今の範囲（tenant）の /storage/<usage|restore> へ送る
//     デスクトップ版: Plus のログイン（Bearer）で /v1/tenants/{tenantId}/storage/<name>
//     ブラウザー版: 同じオリジンの /session/tenants/{tenantId}/storage/<name>（セッション + CSRF）
// 使う口は使用量（GET usage）と元に戻す（POST restore）の 2 つだけ。一覧（重い）は呼ばない。
import { WorkspaceRelayError } from './workspace-operations.mjs';
import { isObject, requireValue } from '../workspace-data/validation.mjs';

/** Plus が、ワークスペースの保存容量の上限で断るときの名前（413 の code） */
export const STORAGE_LIMIT = 'workspace_storage_limit';

/** 元に戻す 1 回で渡せる id の数（画面は 1 件ずつ渡す。Plus の上限より小さく取る） */
const MAX_RESTORE_IDS = 100;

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

/** Plus が返した文が、人が読む文か（名前だけ・HTTP の状態・口の既定の文は、人に見せる文ではない） */
export function isHumanMessage(message) {
  return typeof message === 'string' && message.trim() !== '' && !/^[a-z][a-z0-9_]*$/.test(message)
    && !/^HTTP \d+$/.test(message) && message !== 'Plus request failed';
}

/**
 * 元に戻すが容量でできないとき、Plus の文をそのまま画面へ渡す（「そのまま出す」取り決め）。
 * 普通の誤りの組み立て（Plus の名前を message に残す）は、人の文を落とすので、ここだけ文を残して QUOTA_EXCEEDED にする
 */
function restoreFailure(error) {
  if (!isStorageLimit(error)) return error;
  const quota = error.quota ?? error.body?.quota ?? error.body?.error?.quota;
  return new WorkspaceRelayError('QUOTA_EXCEEDED', isHumanMessage(error.message) ? error.message : STORAGE_LIMIT, { quota });
}

/**
 * @param {{ app: { storageRequest: (method: 'GET' | 'POST', name: 'usage' | 'restore', body: object | undefined, options: { signal?: AbortSignal }) => Promise<any> } }} o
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
    /** ごみ箱（7 日）からの「元に戻す」。{ ids: [添付の id] } -> { restored, restoredBytes, usage } */
    async restoreStorage(input, options = {}) {
      const ids = input?.ids;
      requireValue(Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_RESTORE_IDS
        && ids.every(id => typeof id === 'string' && id !== ''), 'Invalid storage ids');
      let result;
      try { result = await app.storageRequest('POST', 'restore', { ids }, options); }
      catch (error) { throw restoreFailure(error); }
      return {
        restored: result?.restored, restoredBytes: result?.restoredBytes,
        usage: normalizeStorageUsage(result?.usage) ?? null,
      };
    },
  };
}

/** Plus の /storage/<name> の、tenant ごとの道（口の prefix は、デスクトップが /v1、ブラウザーが /session） */
export const storagePath = (prefix, tenantId, name) => `${prefix}/tenants/${encodeURIComponent(tenantId)}/storage/${name}`;

export const storageOperations = Object.freeze(['storageUsage', 'restoreStorage']);
