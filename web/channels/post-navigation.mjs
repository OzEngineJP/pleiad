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
