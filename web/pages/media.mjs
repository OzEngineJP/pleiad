import { browserEmbedded, installHostDownloads, unavailablePreview } from '../remote/browser-view.mjs';
import { notify } from '../file-actions.mjs';

export { browserEmbedded, unavailablePreview };
export const installPageDownloads = () => installHostDownloads(notify);

const root = '/_pleiad/vendor/pdfjs/';
const moduleUrl = `${root}build/pdf.mjs`;

/** @param {Uint8Array<ArrayBuffer> | string} source @param {AbortSignal} signal */
export async function readPdf(source, signal) {
  /** @type {typeof import('pdfjs-dist')} */
  const pdf = await import(/* @vite-ignore */ moduleUrl);
  if (signal.aborted) return;
  pdf.GlobalWorkerOptions.workerSrc = `${root}build/pdf.worker.mjs`;
  const input = typeof source === 'string' ? { url:source, disableAutoFetch:true, disableStream:true } : { data:source };
  const task = pdf.getDocument({ ...input, isEvalSupported:false,
    cMapUrl:`${root}cmaps/`, cMapPacked:true, standardFontDataUrl:`${root}standard_fonts/`, wasmUrl:`${root}wasm/` });
  signal.addEventListener('abort', () => { void task.destroy().catch(() => {}); }, { once:true });
  return task.promise;
}
