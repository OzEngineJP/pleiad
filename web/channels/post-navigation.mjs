// 最初の画面に要る件数。row は 1 件の高さ: 流れは 1 行の投稿と 2 行の要約（題か最後の返事・返信の数）、スレッドは 1 行の返信。
// covered は入力欄などで隠れる高さ。狭い画面の流れは、読んだ後に出る「投稿 | ボード」の行の分も引く。
// 低い投稿ばかりで画面が埋まらなければ、流れが続きを読む（feed.mjs）。
export function pageSize(log, reply = false, centered = false) {
  const height = log.clientHeight || Math.max(1, window.innerHeight - 180);
  const narrow = window.innerWidth < 600;
  const row = reply ? 84 : (narrow ? 132 : 114);
  const covered = narrow && !reply ? 168 : 96;
  return Math.min(100, Math.ceil(Math.max(1, height - covered) / row) + (centered ? 4 : 2));
}

// 端に近づいたときは、すでに表示中の分を除き、次のスクロールに備える。
export function scrollPageSize(log, reply = false) {
  return Math.min(4, Math.ceil(pageSize(log, reply) / 2));
}

// An old link needs one centered read regardless of its distance from the tail.
export async function findPost({ current, find, loadAround }) {
  if (!current()) return null;
  if (!find()) await loadAround();
  return current() ? find() ?? null : null;
}

const flashTimers = new WeakMap();

export function flashPost(node) {
  if (!node) return;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'instant' : 'smooth' });
  clearTimeout(flashTimers.get(node));
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
  flashTimers.set(node, setTimeout(() => {
    node.classList.remove('flash');
    flashTimers.delete(node);
  }, reducedMotion ? 1200 : 1300));
}
