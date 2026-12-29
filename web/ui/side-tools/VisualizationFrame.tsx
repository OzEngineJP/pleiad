import { useLayoutEffect, useRef } from 'react';
import { t } from '../../i18n.mjs';
import { releaseConfirmedPreview } from '../../preview-confirm.mjs';
import { loadVisualizationFrame, visualizationUnavailableNotice } from '../../visualize-frame.mjs';

export type VisualizationFrameProps = {
  frameRef?: React.RefObject<HTMLIFrameElement | null>;
  /** 中身。関数は、束を URL で読めないとき（srcdoc で描くとき）だけ呼んで取る（原本を持つ記録。同じ関数を渡し続ける） */
  content: string | (() => Promise<string>);
  title?: string;
  fill?: boolean;
  conversation?: boolean;
  /** 共通のプレビューの紙（高さとホイールの橋。web/ui/preview/html-paper.ts） */
  preview?: boolean;
  bundle?: { hash?: string; entry?: string } | null;
  /** 記録の持ち主のホスト（束を配る隔離の origin がホストごとに違う）。無ければ自分のホスト */
  hostId?: string | null;
};

export function VisualizationFrame({ content, title, fill, conversation, preview, bundle, hostId = null, frameRef: providedRef }: VisualizationFrameProps) {
  const localRef = useRef<HTMLIFrameElement>(null);
  const frameRef = providedRef ?? localRef;
  const { hash, entry } = bundle ?? {};
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    loadVisualizationFrame(frame, content, { conversation, preview, bundle: { hash, entry }, hostId });
    return () => releaseConfirmedPreview(frame);
  }, [content, conversation, preview, hash, entry, hostId, frameRef]);
  const unavailable = visualizationUnavailableNotice();
  if (unavailable !== null) return <p>{unavailable}</p>;
  return <iframe ref={frameRef} className={fill ? 'visualize-frame visualize-fill' : 'visualize-frame'}
    title={title || t('timeline.present.kind.visualization')} />;
}
