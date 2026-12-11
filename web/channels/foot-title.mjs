// 流れの根の投稿の足元に出すスレッドの題（docs/design-system.md「スレッドの要約の行」）。DOM を持たない。
// channels.threads の行（title・autoTitle）だけで決め、スレッドの本文は読まない。

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 足元に出す題。題が空でなく、根の投稿の 1 行目から作る題（autoTitle）と違うときだけ返す。
 * 人の題も AI の題も同じ扱い。autoTitle の無い行（古いホスト）は比べられないので出さない
 * @param {{ title?: string, autoTitle?: string } | null | undefined} row channels.threads の行
 * @returns {string} 出す題（出さないときは ''）
 */
export function footTitle(row) {
  const title = norm(row?.title);
  if (!title || typeof row?.autoTitle !== 'string') return '';
  return title === norm(row.autoTitle) ? '' : title;
}
