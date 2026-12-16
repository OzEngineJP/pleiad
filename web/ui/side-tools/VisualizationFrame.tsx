import { useLayoutEffect, useRef } from 'react';
import { t } from '../../i18n.mjs';
import { releaseConfirmedPreview } from '../../preview-confirm.mjs';
import { loadVisualizationFrame, visualizationUnavailableNotice } from '../../visualize-frame.mjs';

export type VisualizationFrameProps = {
  frameRef?: React.RefObject<HTMLIFrameElement | null>;
  content: string;
  title?: string;
  fill?: boolean;
  conversation?: boolean;
  bundle?: { hash?: string; entry?: string } | null;
};

export function VisualizationFrame({ content, title, fill, conversation, bundle, frameRef: providedRef }: VisualizationFrameProps) {
  const localRef = useRef<HTMLIFrameElement>(null);
  const frameRef = providedRef ?? localRef;
  const { hash, entry } = bundle ?? {};
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    loadVisualizationFrame(frame, content, { conversation, bundle: { hash, entry } });
    return () => releaseConfirmedPreview(frame);
  }, [content, conversation, hash, entry, frameRef]);
  const unavailable = visualizationUnavailableNotice();
  if (unavailable !== null) return <p>{unavailable}</p>;
  return <iframe ref={frameRef} className={fill ? 'visualize-frame visualize-fill' : 'visualize-frame'}
    title={title || t('timeline.present.kind.visualization')} />;
}
