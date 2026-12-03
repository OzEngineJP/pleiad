import { useLayoutEffect, useRef } from 'react';
import { t } from '../../i18n.mjs';
import { releaseConfirmedPreview } from '../../preview-confirm.mjs';
import { browserEmbedded, unavailablePreview } from '../../remote/browser-view.mjs';
import { loadVisualizationFrame } from '../../visualize-frame.mjs';

export type VisualizationFrameProps = {
  content: string;
  title?: string;
  fill?: boolean;
  conversation?: boolean;
  bundle?: { hash?: string; entry?: string } | null;
};

export function VisualizationFrame({ content, title, fill, conversation, bundle }: VisualizationFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { hash, entry } = bundle ?? {};
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    loadVisualizationFrame(frame, content, { conversation, bundle: { hash, entry } });
    return () => releaseConfirmedPreview(frame);
  }, [content, conversation, hash, entry]);
  if (browserEmbedded) return <p>{unavailablePreview()}</p>;
  return <iframe ref={frameRef} className={fill ? 'visualize-frame visualize-fill' : 'visualize-frame'}
    title={title || t('timeline.present.kind.visualization')} />;
}
