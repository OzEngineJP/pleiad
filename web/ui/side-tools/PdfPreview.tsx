import { Button } from '../components/Button';
import type { Ref } from 'react';
import type { SideToolsTranslation } from './translations';

export type PdfPreviewProps = {
  page: number;
  pages: number;
  name: string;
  text?: string;
  canvasRef: Ref<HTMLCanvasElement>;
  onPage: (offset: number) => void;
  onZoom: (offset: number) => void;
  translate: SideToolsTranslation;
};

export function PdfPreview({ page, pages, name, text, canvasRef, onPage, onZoom, translate: t }: PdfPreviewProps) {
  return <>
    <div className="file-preview-media-tools">
      <Button className="btn" disabled={page <= 1} onClick={() => onPage(-1)}>{t('filePreview.pdf.prev')}</Button>
      <span>{page} / {pages}</span>
      <Button className="btn" disabled={page >= pages} onClick={() => onPage(1)}>{t('filePreview.pdf.next')}</Button>
      <Button className="btn" aria-label={t('filePreview.pdf.zoomOut')} onClick={() => onZoom(-0.25)}>−</Button>
      <Button className="btn" aria-label={t('filePreview.pdf.zoomIn')} onClick={() => onZoom(0.25)}>＋</Button>
    </div>
    <div className="file-preview-pdf">
      <canvas ref={canvasRef} role="img" aria-label={t('filePreview.pdf.page', { name, page })} />
    </div>
    {text !== undefined && <details className="file-preview-pdf-text"><summary>{t('filePreview.pdf.text')}</summary><p>{text}</p></details>}
  </>;
}
