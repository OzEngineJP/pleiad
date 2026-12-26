// 脇の状態の絞り込み・状態の見出しの畳みを、ワークスペースごとに localStorage へ入れる部品。
// 既存の pleiad-side の最上段（filter.status・collapsed）は個人のワークスペースの値として読み、古い版も同じ場所を読めるように残す。
// 状態名とフォルダーの名前は持ち主ごと、組織の分は workspaces.<tenantId> に分ける。
import { personStorage } from './person-storage.mjs';
import { PERSONAL, recordWorkspace, storedWorkspace } from './workspace-key.mjs';

export const SIDE_STORE_KEY = 'pleiad-side';
const keyOf = (workspaceId) => recordWorkspace({ workspaceId });
const cleanStatusList = (value) => Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];

export function readSidePrefs(storage = personStorage()) {
  try {
    const value = JSON.parse(storage?.getItem(SIDE_STORE_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** そのワークスペースの状態フィルタと畳み。workspaces に無ければ、個人だけ最上段（前の版の置き場所）を読む */
export function statusPrefsOf(raw, workspaceId) {
  const key = keyOf(workspaceId);
  const scoped = raw?.workspaces?.[key];
  if (scoped && typeof scoped === 'object' && !Array.isArray(scoped)) {
    return {
      status: Object.hasOwn(scoped, 'status') ? scoped.status ?? null : undefined,
      collapsed: cleanStatusList(scoped.collapsed),
    };
  }
  if (key !== PERSONAL) return { status: undefined, collapsed: [] };
  return {
    status: Object.hasOwn(raw?.filter ?? {}, 'status') ? raw.filter.status ?? null : undefined,
    collapsed: cleanStatusList(raw?.collapsed),
  };
}

/** raw の保存形に、そのワークスペースの状態フィルタと畳みを書き込む。個人は最上段にも残す（古い版が読む場所） */
export function withStatusPrefs(raw, workspaceId, { status, collapsed }) {
  const key = keyOf(workspaceId);
  const next = { ...(raw && typeof raw === 'object' ? raw : {}) };
  const workspaces = { ...(next.workspaces && typeof next.workspaces === 'object' ? next.workspaces : {}) };
  const scoped = {};
  if (status !== undefined) scoped.status = status;
  scoped.collapsed = [...collapsed];
  workspaces[key] = scoped;
  next.workspaces = workspaces;
  if (key === PERSONAL) {
    next.filter = { ...(next.filter ?? {}) };
    if (status === undefined) delete next.filter.status;
    else next.filter.status = status;
    next.collapsed = [...collapsed];
  }
  return next;
}

const listeners = new Set();
export function onStatusPrefsChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const notify = (workspaceId) => { for (const listener of [...listeners]) listener(workspaceId); };

/** 状態の改名・削除に合わせて、そのワークスペースの状態フィルタと畳みのキーを移す。to が空ならキーを消す */
export function migrateStatusPrefs(from, to, workspaceId, storage = personStorage()) {
  if (!from) return false;
  const raw = readSidePrefs(storage);
  const current = statusPrefsOf(raw, workspaceId);
  const nextName = typeof to === 'string' && to ? to : null;
  let changed = false;
  let status = current.status;
  if (status === from) {
    status = nextName ?? undefined;
    changed = true;
  }
  const collapsed = [];
  for (const name of current.collapsed) {
    const moved = name === from ? nextName : name;
    if (moved && !collapsed.includes(moved)) collapsed.push(moved);
    if (name !== moved) changed = true;
  }
  if (!changed) return false;
  try {
    storage?.setItem(SIDE_STORE_KEY, JSON.stringify(withStatusPrefs(raw, workspaceId, { status, collapsed })));
    notify(storedWorkspace(workspaceId));
    return true;
  } catch { return false; }
}
