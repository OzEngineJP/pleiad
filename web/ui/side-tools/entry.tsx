import type { ComponentType, ReactNode } from 'react';
import { FilePreviewContent } from './FilePreviewContent';
import { GitDiffContent } from './GitDiffContent';

export { FilePreviewContent, GitDiffContent };
export type { FilePreviewContentProps } from './FilePreviewContent';
export type { GitDiffContentProps } from './GitDiffContent';

export type RootFactory = (container: HTMLElement) => { render(element: ReactNode): void; unmount(): void };

export function createSideToolsMounts(createRoot: RootFactory) {
  function mountContent<Props extends object>(container: HTMLElement, View: ComponentType<Props>, props: Props) {
    const root = createRoot(container);
    const update = (next: Props) => root.render(<View {...next} />);
    update(props);
    return { update, dispose: () => root.unmount() };
  }

  return {
    mountFilePreviewContent: (container: HTMLElement, props: Parameters<typeof FilePreviewContent>[0]) =>
      mountContent(container, FilePreviewContent, props),
    mountGitDiffContent: (container: HTMLElement, props: Parameters<typeof GitDiffContent>[0]) =>
      mountContent(container, GitDiffContent, props),
  };
}
