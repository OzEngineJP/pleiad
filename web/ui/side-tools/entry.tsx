import { createRoot } from 'react-dom/client';
import type { ComponentType } from 'react';
import { FilePreviewContent } from './FilePreviewContent';
import { GitDiffContent } from './GitDiffContent';

export { FilePreviewContent, GitDiffContent };
export type { FilePreviewContentProps } from './FilePreviewContent';
export type { GitDiffContentProps } from './GitDiffContent';

function mountContent<Props extends object>(container: HTMLElement, View: ComponentType<Props>, props: Props) {
  const root = createRoot(container);
  const update = (next: Props) => root.render(<View {...next} />);
  update(props);
  return { update, dispose: () => root.unmount() };
}

export const mountFilePreviewContent = (container: HTMLElement, props: Parameters<typeof FilePreviewContent>[0]) =>
  mountContent(container, FilePreviewContent, props);

export const mountGitDiffContent = (container: HTMLElement, props: Parameters<typeof GitDiffContent>[0]) =>
  mountContent(container, GitDiffContent, props);
