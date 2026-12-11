// チャンネルのスレッドの状態の組（チャンネルごと）の操作と、前の版のフォルダー・アーカイブからの読み替え。保存はしない（service.mjs が store へ書く）。
// 共有の形と決まりは web/channels/thread-statuses.mjs。
import { randomUUID } from 'node:crypto';
import { ARCHIVE_STATUS, STATUS_COUNT_MAX, STATUS_NAME_MAX, isReservedStatusName, sameStatusName } from '../../web/channels/thread-statuses.mjs';

/** 読み替えの印（channels/thread-statuses.json の threadStatusVersion。index.json の外に置く）。これ以上なら読み替え済み */
export const THREAD_STATUS_VERSION = 1;
/** 前の版のフォルダーの、直下と末尾のアーカイブの器の id */
const ROOT_FOLDER = 'root';
/** 固定の名前とぶつかるフォルダーの名前に添える語 */
// i18n-ignore: 保存する名前（前の版のフォルダーの名前を読み替えたもの）
const FOLDER_SUFFIX = '（フォルダー）';

const invalid = (detail) => Object.assign(new Error(`INVALID ${detail}`), { invalidDetail: detail });

/** 前の版の状態の組の鍵（ワークスペースに 1 組だった。個人のワークスペースは ''）。今の組はチャンネルの id を鍵にし、この鍵は読むだけ */
export const statusSetKey = (workspaceId) => (typeof workspaceId === 'string' && workspaceId ? workspaceId : '');

/** 状態の名前の整え方: 前後の空白を除き、空・改行入り・長すぎる・固定の名前と同じものは断る */
export function normalizeStatusName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) throw invalid('name is empty');
  if ([...n].length > STATUS_NAME_MAX) throw invalid(`name is longer than ${STATUS_NAME_MAX} characters`);
  if (isReservedStatusName(n)) throw invalid('name is reserved');
  return n;
}

function normalizeIcon(icon) {
  const v = typeof icon === 'string' ? icon.trim() : '';
  if ([...v].length > 16) throw invalid('icon is too long');
  return v;
}

/**
 * 前の版の threadFolders を読み替える。channels はチャンネルの定義（一時チャット・DM を除く。アーカイブしたチャンネルも含む）、
 * states は ThreadState の全部、sets は今の組（{ [チャンネルの id か前の版の鍵]: ThreadStatus[] }）、
 * seedOf(channel) はそのチャンネルに今見えている組（チャンネルの組が無いときは、そこから同じ id で始める）。
 * フォルダーはそのチャンネルの組の状態にする（同じチャンネルの同じ名前のフォルダーは 1 つにまとめる）。id はすべての組をまたいで重ねない。
 * スレッドの行き先は アーカイブ > フォルダー > 前の版の状態の名前（同じ名前の状態を作る）の順に強い。
 * 返り: { sets, patches: { channelId, threadId, statusId, prevStatusId? }[] }
 */
export function planStatusMigration({ channels, states, sets, seedOf }) {
  const next = structuredClone(sets ?? {});
  const used = new Set(Object.values(next).flat().map((s) => s.id));
  const assigned = new Map(); // channelId\nthreadId → patch
  const ensure = (channel, name, preferredId) => {
    const set = (next[channel.id] ??= structuredClone(seedOf?.(channel) ?? []));
    const safe = isReservedStatusName(name) ? `${name}${FOLDER_SUFFIX}` : name;
    const known = set.find((s) => sameStatusName(s.name, safe));
    if (known) return known.id;
    const id = preferredId && preferredId !== ARCHIVE_STATUS && preferredId !== ROOT_FOLDER && !used.has(preferredId) ? preferredId : randomUUID();
    used.add(id);
    set.push({ id, name: [...safe].slice(0, STATUS_NAME_MAX).join('') });
    return id;
  };
  const ordered = [...channels].sort((a, b) => String(a.name).localeCompare(String(b.name)) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  for (const channel of ordered) {
    const layout = channel.threadFolders;
    if (!layout || typeof layout !== 'object') continue;
    const folderStatus = new Map();
    for (const folder of Array.isArray(layout.folders) ? layout.folders : []) {
      const name = String(folder?.name ?? '').replace(/\s+/g, ' ').trim();
      if (folder?.id && name) folderStatus.set(folder.id, ensure(channel, name, folder.id));
    }
    // 前の版の画面（threadGroups）と同じく、直下 → フォルダーの順 → アーカイブ の先に載った器を、そのスレッドの居場所とする
    const order = [ROOT_FOLDER, ...(layout.folders ?? []).map((f) => f?.id), ARCHIVE_STATUS];
    const seen = new Set();
    for (const groupId of order) {
      for (const threadId of layout.groups?.[groupId] ?? []) {
        if (typeof threadId !== 'string' || seen.has(threadId)) continue;
        seen.add(threadId);
        const slot = `${channel.id}\n${threadId}`;
        if (groupId === ARCHIVE_STATUS) {
          const before = layout.restore?.[threadId]?.folderId;
          assigned.set(slot, { channelId: channel.id, threadId, statusId: ARCHIVE_STATUS, ...(folderStatus.has(before) ? { prevStatusId: folderStatus.get(before) } : {}) });
        } else if (folderStatus.has(groupId)) {
          assigned.set(slot, { channelId: channel.id, threadId, statusId: folderStatus.get(groupId) });
        }
      }
    }
  }
  const byId = new Map(channels.map((c) => [c.id, c]));
  for (const th of states) {
    const channel = byId.get(th.channelId);
    const slot = `${th.channelId}\n${th.threadId}`;
    if (!channel || th.statusId || assigned.has(slot) || typeof th.status !== 'string' || !th.status.trim()) continue;
    assigned.set(slot, { channelId: th.channelId, threadId: th.threadId, statusId: ensure(channel, th.status.trim()) });
  }
  // 読み替える前に新しい欄を持っているスレッド（新しい版で付けた）は上書きしない
  const has = new Set(states.filter((th) => th.statusId).map((th) => `${th.channelId}\n${th.threadId}`));
  for (const [slot, patch] of assigned) {
    if (has.has(slot) || patch.statusId === '') assigned.delete(slot);
  }
  return { sets: next, patches: [...assigned.values()] };
}

/**
 * 組への操作。set は今の組（写し）。返り: { set, status?, removed? }。
 *   createStatus { name, icon?, beforeId? } … beforeId の前（無ければ末尾）に足す
 *   renameStatus { statusId, name }・setStatusIcon { statusId, icon }（空で外す）・moveStatus { statusId, beforeId }（null で末尾）
 *   deleteStatus { statusId } … removed: { status, index }（元に戻すのに使う）
 *   restoreStatus { status, index } … 消した状態を同じ id で同じ位置へ戻す
 */
export function applyStatusAction(set, action, { statusId, name, icon, beforeId, status, index } = {}) {
  const list = [...(set ?? [])];
  const at = list.findIndex((s) => s.id === statusId);
  const nameFree = (n, except) => {
    if (list.some((s) => s.id !== except && sameStatusName(s.name, n))) throw invalid('name is taken');
    return n;
  };
  const insert = (item, before) => {
    const i = before == null ? -1 : list.findIndex((s) => s.id === before);
    list.splice(i < 0 ? list.length : i, 0, item);
  };
  switch (action) {
    case 'createStatus': {
      if (list.length >= STATUS_COUNT_MAX) throw invalid('too many statuses');
      const item = { id: randomUUID(), name: nameFree(normalizeStatusName(name)) };
      const ic = normalizeIcon(icon);
      if (ic) item.icon = ic;
      insert(item, beforeId);
      return { set: list, status: item };
    }
    case 'renameStatus': case 'setStatusIcon': case 'moveStatus': case 'deleteStatus': {
      if (at < 0) throw invalid('status not found');
      const item = { ...list[at] };
      if (action === 'renameStatus') { item.name = nameFree(normalizeStatusName(name), item.id); list[at] = item; }
      else if (action === 'setStatusIcon') { const ic = normalizeIcon(icon); if (ic) item.icon = ic; else delete item.icon; list[at] = item; }
      else if (action === 'moveStatus') { if (beforeId !== statusId) { list.splice(at, 1); insert(item, beforeId); } }
      else { list.splice(at, 1); return { set: list, removed: { status: item, index: at } }; }
      return { set: list, status: item };
    }
    case 'restoreStatus': {
      if (!status?.id || status.id === ARCHIVE_STATUS || list.some((s) => s.id === status.id)) throw invalid('status cannot be restored');
      if (list.length >= STATUS_COUNT_MAX) throw invalid('too many statuses');
      const item = { id: String(status.id), name: nameFree(normalizeStatusName(status.name)) };
      const ic = normalizeIcon(status.icon);
      if (ic) item.icon = ic;
      list.splice(Math.min(Math.max(0, Number.isInteger(index) ? index : list.length), list.length), 0, item);
      return { set: list, status: item };
    }
    default: throw invalid(`unknown action: ${action}`);
  }
}
