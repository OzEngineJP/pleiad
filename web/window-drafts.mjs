// 窓と主の画面で共通の保存形式を使う。読めない欄・別のホストの欄は元のまま残す。
import { isHostId, parsePlaceKey, placeKey } from './host-ref.mjs';
import { normalizeEditingState } from './md-editing-state.mjs';

export const hasInput = value => Boolean(value?.text || value?.attached?.length || value?.edit);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
// 保存時刻・版・保存先が違っても、欄に戻す内容が同じなら一つでよい。
export function sameInput(a, b) {
  const content = d => JSON.stringify([d.text, d.attached, d.editing, d.edit], (_, value) =>
    object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return content(a) === content(b);
}

const validInput = d => typeof d?.text === 'string' && Array.isArray(d.attached)
  && d.attached.every(item => typeof item?.path === 'string' && item.path)
  && (d.editing == null || normalizeEditingState(d.text, d.editing));
const valid = d => validInput(d)
  && (!d.edit || d.edit.v === 1 && typeof d.edit.id === 'string' && d.edit.id && validInput(d.edit.stash));

function read(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

function bookOf(raw) {
  if (raw === null) return { owner: '', parked: {} };
  const book = read(raw);
  return typeof book?.owner === 'string' && object(book.parked) ? book : null;
}

// 取り込めた行だけを抜いた形を返す。空になった配列は鍵ごと消せる。
export function takeRows(raw, hostId, take) {
  const rows = read(raw);
  if (!Array.isArray(rows)) return null;
  const left = rows.filter(row => {
    if (!Array.isArray(row) || row.length !== 2) return true;
    const [key, value] = row;
    if (typeof key !== 'string' || !valid(value) || value.hostId != null && value.hostId !== hostId) return true;
    const ref = parsePlaceKey(key);
    const id = ref?.id ?? key;
    return ref && ref.hostId !== hostId || id.includes('\0') || !take(id, value);
  });
  return left.length === rows.length ? null : { before: raw, after: left.length ? JSON.stringify(left) : null };
}

export const blankKey = (hostId, workspace) => placeKey(hostId, '\0' + workspace);

export function keepWindowDrafts({ drafts, storage, hostId, values: [chats, blanks], store }) {
  const book = bookOf(blanks);
  const local = bookOf(storage.getItem('pleiad-blank-drafts-v1'));
  const added = new Map();
  // ホストに保存した会話はそちらが正。新しいチャットは退避時に dirty が落ちても端末にしか無い。
  const onHost = (id, value) => Boolean(id) && value.dirty === false;
  let needsStore = false;
  function take(id, value, workspace = book?.owner) {
    if (onHost(id, value)) return true;
    if (!hasInput(value) || !id && (workspace == null || !local)) return false;
    const key = id ? placeKey(hostId, id) : blankKey(hostId, workspace);
    const old = drafts.get(key);
    const current = !id && workspace !== local.owner ? local.parked[workspace] : drafts.get(id);
    const here = hasInput(old) ? old : current;
    if (hasInput(here) && (!here.hostId || here.hostId === hostId)) {
      if (!sameInput(here, value)) return false;
      needsStore = true;
      return true;
    }
    // 窓で作ろうとした会話の要求は再送しない。端末で書いた本文・添付・編集状態だけを戻す。
    const next = { text: value.text, attached: value.attached, editing: value.editing, edit: value.edit,
      version: value.version, revision: value.revision, dirty: value.dirty, hostId };
    needsStore = true;
    added.set(key, old);
    drafts.set(key, next);
    return true;
  }
  const conversations = takeRows(chats, hostId, take);
  let parked = null;
  if (book) {
    for (const [workspace, value] of Object.entries(book.parked)) {
      if (!valid(value) || value.hostId != null && value.hostId !== hostId || !take('', value, workspace)) continue;
      delete book.parked[workspace];
      parked = { before: blanks, after: JSON.stringify(book) };
    }
  }
  if (needsStore && !store()) {
    for (const [key, old] of added) {
      if (old === undefined) drafts.delete(key);
      else drafts.set(key, old);
    }
    return [takeRows(chats, hostId, onHost), null];
  }
  return [conversations, parked];
}

export async function collectWindowDrafts({ bridge, hostId, ready, current, chats, channels }) {
  const owner = ready?.screenOwner;
  if (!bridge?.windowDrafts || !isHostId(hostId) || typeof owner !== 'string' || !chats) return;
  try {
    const result = await bridge.windowDrafts(hostId, owner);
    if (!result || !current()) return;
    const changes = chats.takeWindowDrafts(hostId, result.values);
    changes.push(channels(hostId, result.values[2]));
    if (changes.some(Boolean)) await bridge.windowDrafts(hostId, owner, { port: result.port, changes });
  } catch { /* 次の ready でやり直す。保存内容は記録しない */ }
}
