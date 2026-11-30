import type { ComponentType } from 'react';
import { flushSync } from 'react-dom';
export type CreateRoot = typeof import('react-dom/client').createRoot;

export function mountContent<Props extends object>(createRoot: CreateRoot, container: HTMLElement, View: ComponentType<Props>, props: Props, synchronous = false) {
  const root = createRoot(container);
  const update = (next: Props) => {
    const render = () => root.render(<View {...next} />);
    if (synchronous) flushSync(render);
    else render();
  };
  update(props);
  return { update, dispose: () => root.unmount() };
}
