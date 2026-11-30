import type { ReactNode } from 'react';
import { Menu, type MenuItem, type MenuLabels, type MenuTitle } from './components/Menu';

export function createSidebarMenu(root: { render(node: ReactNode): void }, labels: MenuLabels) {
  let generation = 0;
  let dismiss: (() => void) | undefined;
  function close() {
    generation++;
    root.render(null);
    dismiss?.();
    dismiss = undefined;
  }
  return {
    close,
    open(x: number, y: number, items: MenuItem[], title: MenuTitle, opener: () => HTMLElement | null, onClose?: () => void) {
      const key = ++generation;
      dismiss = onClose;
      const anchor = { x, y };
      function update(next: MenuItem[], heading: MenuTitle) {
        if (key !== generation) return;
        root.render(<Menu key={key} anchor={anchor} items={next} title={heading} opener={opener}
          onClose={close} labels={labels} />);
      }
      update(items, title);
      return update;
    },
  };
}
