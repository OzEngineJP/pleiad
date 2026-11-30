// Retain group structure and create a row only when its index is in the window.
export function createSidebarTree() {
  const entries = [];
  const children = new WeakMap();
  const add = (parent, ...nodes) => {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(...nodes);
  };
  const leaf = (key, size, create, item) => ({ key, size, create, item });
  const tree = {};

  function index(parent, path) {
    for (const node of children.get(parent) ?? []) {
      if (children.has(node)) index(node, [...path, node]);
      else {
        const entry = node.create ? node : leaf(node.dataset.sideKey || node.dataset.key || `decoration:${entries.length}`,
          32, () => node, node.dataset.key && {
            key: node.dataset.key,
            title: node.querySelector('.row-t, .grp-name')?.textContent ?? '',
            level: Number(node.getAttribute('aria-level')),
            selected: node.classList.contains('sel'),
            row: node.classList.contains('row'),
          });
        entries.push({ ...entry, path, index: entries.length });
      }
    }
  }

  return { tree, entries, add, leaf, hasChildren: node => children.has(node), finish: () => index(tree, []) };
}

export function placeSidebarChildren(parent, nodes) {
  const wanted = new Set(nodes);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  let previous = null;
  for (const node of nodes) {
    const next = previous ? previous.nextElementSibling : parent.firstElementChild;
    if (next !== node) parent.insertBefore(node, next);
    previous = node;
  }
}
