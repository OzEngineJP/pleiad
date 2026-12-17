import type { ReactNode } from 'react';
import { PreviewWindow } from './PreviewWindow';

// 根は web/ui/data/preview-window-mount.mjs が作って渡す（call-window と同じ受け取り方）
export function presentPreviewWindow(root: { render(node: ReactNode): void }, host: HTMLElement) {
  root.render(<PreviewWindow host={host} />);
}
