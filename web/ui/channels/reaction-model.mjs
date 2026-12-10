// 投稿のリアクションのデータ側。描画は Reactions.tsx、書き込みは channels.react。

/** 画面の人（あなた）の分か。Author の kind が human のものだけ。この画面の操作主体は常に人 */
export const isMine = (author) => author?.kind === 'human';

/**
 * reactions（{ 絵文字: Author[] }）→ 札の並び。付いた順（オブジェクトの順）。空の絵文字は出さない。
 * @returns {{ emoji: string, authors: object[], count: number, mine: boolean }[]}
 */
export function pillsOf(reactions) {
  return Object.entries(reactions ?? {})
    .filter(([, authors]) => Array.isArray(authors) && authors.length)
    .map(([emoji, authors]) => ({ emoji, authors, count: authors.length, mine: authors.some(isMine) }));
}

/** 札を押したときの次の状態に、手元の reactions を先に進める（サーバーの返りが来るまでの見かけ）。元は変えない */
export function withReaction(reactions, emoji, on) {
  const next = {};
  for (const [e, authors] of Object.entries(reactions ?? {})) next[e] = [...authors];
  const list = (next[emoji] ??= []);
  const at = list.findIndex(isMine);
  if (on && at < 0) list.push({ kind: 'human' });
  if (!on && at >= 0) list.splice(at, 1);
  if (!list.length) delete next[emoji];
  return next;
}
