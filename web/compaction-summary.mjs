// 圧縮の区切りの要約の本文を、「要約を表示」を開いたときに取る。
// loadSession は（頼みに lazySummary: true がある時だけ）区切りから要約の本文を外し、hasSummary: true の印だけ運ぶ。
// 要約は 1 件が数十 KB あり、区切りの多い会話では返答が数 MB になるため。画面は閉じた区切りを印だけで描き（見た目は変わらない）、
// 開かれたら GET /compaction-summary から本文を取る。取った本文はこのモジュールの覚えに持つ（区切りは描き直しのたびに作り直されるので、
// 描いた行の中だけでは、開いたままの区切りが描き直しのたびに取り直しになる）。サーバーも長く覚えさせるので、2 回目からは HTTP の覚えから出る
import { fetchForSessionUrl, sessionUrlKey } from './host-media.mjs';

/** 本文を取る URL。区切りの id は loadSession の compactions[].id */
export function compactionSummaryUrl(sessionId, id) {
  return `/compaction-summary?${new URLSearchParams({ sessionId, id })}`;
}

const KEEP = 12;
const summaries = new Map();

/** 要約の本文（文字列）を取る。同じ区切りを続けて頼まれたら 1 度だけ取る。直近の KEEP 件だけ覚える。失敗は覚えず、次に開いたときに取り直す */
export function fetchCompactionSummary(sessionId, id) {
  const url = compactionSummaryUrl(sessionId, id);
  const key = sessionUrlKey(url);
  let hit = summaries.get(key);
  if (hit) { summaries.delete(key); summaries.set(key, hit); return hit; }
  hit = fetchForSessionUrl(url).then((res) => {
    if (!res.ok) throw new Error(String(res.status));
    return res.text();
  });
  hit.catch(() => { if (summaries.get(key) === hit) summaries.delete(key); });
  summaries.set(key, hit);
  while (summaries.size > KEEP) summaries.delete(summaries.keys().next().value);
  return hit;
}
