// 会話の Chrome の窓の使い回しと開き方の設定（設定 › ブラウザー）。docs/specs/desktop.md「ブラウザーの会話専用窓」
//   chromeWindowReuse: 窓を引き継ぐ範囲。conversation は会話ごと（引き継がない）、routine は同じルーティンの実行どうし、
//                      bot は同じボットの会話（スレッド・DM・ルーティンの実行）どうし。引き継ぐのは、前の会話が窓を使い終えているときだけ（core/chrome/relay.mjs の takeOver）
//   chromeWindowBackground: 新しく開いた窓が前面を取ったら、開く前に使っていたアプリへ前面を返す（core/chrome/windows.mjs）

export const CHROME_WINDOW_REUSE = Object.freeze(['conversation', 'routine', 'bot']);
export const DEFAULT_CHROME_WINDOW_REUSE = 'bot';
export const DEFAULT_CHROME_WINDOW_BACKGROUND = true;

/** 設定値を窓の引き継ぐ範囲に直す（未設定・知らない値は既定） */
export const resolveChromeWindowReuse = value => (CHROME_WINDOW_REUSE.includes(value) ? value : DEFAULT_CHROME_WINDOW_REUSE);
/** 設定値を「裏で開く」に直す（未設定は既定） */
export const resolveChromeWindowBackground = value => (typeof value === 'boolean' ? value : DEFAULT_CHROME_WINDOW_BACKGROUND);

/**
 * 窓を引き継ぎ合う組の名前。bot は会話のボットの印（store の bot。{ botId, kind, routineId? }）。
 * ボットの会話でない・引き継がない設定・ルーティンごとの設定でルーティンの実行でないときは null（会話ごとの窓のまま）
 */
export function chromeWindowGroup(bot, reuse) {
  if (!bot || typeof bot.botId !== 'string' || !bot.botId) return null;
  if (reuse === 'bot') return `bot:${bot.botId}`;
  if (reuse === 'routine' && bot.kind === 'routine' && typeof bot.routineId === 'string' && bot.routineId) return `routine:${bot.routineId}`;
  return null;
}
