export async function findPostByPaging({ current, find, cursor, loadOlder }) {
  while (current()) {
    const post = find();
    if (post) return post;
    const before = cursor();
    if (!before) return null;
    await loadOlder();
    if (before === cursor()) return null;
  }
  return null;
}

export function flashPost(node) {
  if (!node) return;
  node.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 1300);
}
