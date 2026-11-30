import { FilePreviewContent, type FilePreviewContentProps } from './FilePreviewContent';
import { PdfPreview, type PdfPreviewProps } from './PdfPreview';
import { mountContent, type CreateRoot } from './mountContent';

export function createFileContentViews(createRoot: CreateRoot) {
  return {
    mountFilePreviewContent: (container: HTMLElement, props: FilePreviewContentProps) =>
      mountContent(createRoot, container, FilePreviewContent, props),
    mountPdfPreview: (container: HTMLElement, props: PdfPreviewProps) =>
      mountContent(createRoot, container, PdfPreview, props, true),
  };
}
