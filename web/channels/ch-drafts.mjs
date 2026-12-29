import { personStorage } from '../person-storage.mjs';
// チャンネルの流れ・スレッドの入力欄の書きかけ（端末の localStorage。入力欄どうしで共有する 1 つの入れ物）。
// 入力欄そのものは web/ui/channels/ChannelComposer.tsx（流れもスレッドも同じ部品）。ここは入れ物の読み書きと、チャンネルを消したときの後始末だけ。
import { DRAFT_LIMIT, DRAFT_STORE, draftPlace, feedDraftKey, threadDraftKey, parseDrafts, serializeDrafts } from './ch-attach-model.mjs';
import { placeKey } from '../host-ref.mjs';
import { sameInput, takeRows } from '../window-drafts.mjs';

let drafts = null;
export const draftStore = () => (drafts ??= parseDrafts((() => { try { return personStorage().getItem(DRAFT_STORE); } catch { return null; } })()));
// 共有チャンネルの流れは手元から読む。投稿先を選んだときも、書きかけがあればその PC の鍵で開く。
export function feedInputKey(channelId, reader, chosen, stored = draftStore()) {
  const key = feedDraftKey(channelId, reader);
  if (reader || !chosen || stored.has(key)) return key;
  const selected = feedDraftKey(channelId, chosen);
  return stored.has(selected) ? selected : key;
}

export function removeChannelDrafts(channelId, hostId = null) {
  const stored = draftStore();
  const prefix = threadDraftKey(channelId, '', hostId);
  let changed = stored.delete(feedDraftKey(channelId, hostId));
  for (const key of stored.keys()) {
    if (key.startsWith(prefix)) changed = stored.delete(key) || changed;
  }
  if (changed) persistDrafts();
}
export function persistDrafts(stored = draftStore()) {
  try {
    const text = serializeDrafts(stored);
    personStorage().setItem(DRAFT_STORE, text);
    return stored === drafts || personStorage().getItem(DRAFT_STORE) === text;
  } catch { return false; }
}

// 接続を待つ間に打った字も手元の書きかけ。開いている欄には保存後すぐに反映する。
const composers = new Set();
export function watchDrafts(composer) {
  composers.add(composer);
  return () => composers.delete(composer);
}

export function takeChannelDrafts(hostId, raw, stored = draftStore()) {
  if (!raw) return null;
  const next = new Map(stored);
  const visible = new Set();
  const change = takeRows(raw, hostId, (id, value) => {
    if (!draftPlace(id) || !Number.isFinite(value.at) || !value.text.trim() && !value.attached.length && !value.edit) return false;
    const key = placeKey(hostId, id);
    const draft = parseDrafts(JSON.stringify([[key, value]])).get(key);
    // サーバーから欄に戻しただけの分も、同じ内容なら端末に書いてから元を片付ける。
    const open = [...composers].map(c => c.occupied(key)).find(Boolean);
    if (open && !sameInput(open, draft)) return false;
    if (next.has(key)) return sameInput(next.get(key), draft);
    // 手元を追い出さない。件数に空きができてから次の接続で拾う。
    if (next.size >= DRAFT_LIMIT) return false;
    if (open) visible.add(key);
    next.set(key, open || draft);
    return true;
  });
  if (!change || !persistDrafts(next)) return null;
  for (const [key, draft] of next) {
    if (stored.has(key)) continue;
    stored.set(key, draft);
    if (!visible.has(key)) for (const composer of composers) composer.restore(key, draft);
  }
  return change;
}
