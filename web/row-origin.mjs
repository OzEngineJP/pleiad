// Pleiad の外で作った会話の「作成元」の字（docs/specs/web.md）。
// 行・絞り込み・会話の頭の行が同じ語を使うよう、ここに寄せる。
import { t } from './i18n.mjs';

const PLACES = new Set(['terminal', 'app', 'vscode', 'unknown']);

/** 行（セッション・検索結果）が外で作った会話なら、その場所（terminal・app・vscode・unknown）。そうでなければ null */
export function externalPlace(row) {
  const origin = row?.origin;
  if (origin?.by !== 'external') return null;
  return PLACES.has(origin.place) ? origin.place : 'unknown';
}

// i18n-dynamic: session.origin.place.
// i18n-dynamic: session.origin.tip.
// i18n-dynamic: session.origin.line.
/** 一覧の行に出す語。場所だけを言う（どのエージェントかは行のロゴが言う） */
export const placeLabel = place => t(`session.origin.place.${place}`);

/** 行の hover と読み上げ。エージェント名を添える */
export const placeTip = (agent, place) => t(`session.origin.tip.${place}`, { agent });

/** 会話の頭に出す 1 行 */
export const placeLine = (agent, place) => t(`session.origin.line.${place}`, { agent });
