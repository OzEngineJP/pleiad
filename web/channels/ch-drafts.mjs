import { personStorage } from '../person-storage.mjs';
// チャンネルの流れ・スレッドの入力欄の書きかけ（端末の localStorage。入力欄どうしで共有する 1 つの入れ物）。
// 入力欄そのものは web/ui/channels/ChannelComposer.tsx（流れもスレッドも同じ部品）。ここは入れ物の読み書きと、チャンネルを消したときの後始末だけ。
import { DRAFT_STORE, feedDraftKey, threadDraftKey, parseDrafts, serializeDrafts } from './ch-attach-model.mjs';

let drafts = null;
export const draftStore = () => (drafts ??= parseDrafts((() => { try { return personStorage().getItem(DRAFT_STORE); } catch { return null; } })()));
export function removeChannelDrafts(channelId, hostId = null) {
  const stored = draftStore();
  const prefix = threadDraftKey(channelId, '', hostId);
  let changed = stored.delete(feedDraftKey(channelId, hostId));
  for (const key of stored.keys()) {
    if (key.startsWith(prefix)) changed = stored.delete(key) || changed;
  }
  if (changed) persistDrafts();
}
export const persistDrafts = () => { try { personStorage().setItem(DRAFT_STORE, serializeDrafts(draftStore())); } catch { /* 入れ物がいっぱい・使えない: 画面の中の写しだけで続ける */ } };
