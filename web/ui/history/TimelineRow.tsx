import { useCallback, useState, type ReactNode } from 'react';
import { fileReference } from '../../file-reference.mjs';
import { codeBlock, langFromPath, mountRenderedMarkdown, presentImg, withCsp } from '../../render.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';

const heights = [['small', 240], ['medium', 440], ['large', 760]] as const;
type PresentationKind = 'image' | 'html' | 'text' | 'file' | 'visualization';

function PresentedCode({ content, path }: { content: string; path?: string }) {
  const html = codeBlock(content, langFromPath(path));
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, html);
  }, [html]);
  return <div className="present-body" ref={mount} />;
}

function PresentedImage({ source, caption, path, lazy }: { source?: string; caption: string; path?: string; lazy?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const src = presentImg(source ?? path);
  if (src === null || failed) return <div className="present-note">{t('timeline.present.badImage')}</div>;
  return <img src={src} alt={caption} loading="lazy" className={lazy && !loaded ? 'present-pending' : undefined}
    data-file-path={path && fileReference(path) ? path : undefined}
    onLoad={lazy ? () => setLoaded(true) : undefined} onError={lazy ? () => setFailed(true) : undefined} />;
}

export function TimelineRow({ kind, caption = '', path, content = '', source, lazyImage, truncated, error,
  bodyState, retry, fileActions, visualization, visualizationActions, wide, highlighted, clearHighlight }: {
  kind: PresentationKind; caption?: string; path?: string; content?: string; source?: string; lazyImage?: boolean;
  truncated?: boolean; error?: string; bodyState?: 'loading' | 'failed'; retry?: () => void;
  fileActions?: (path: string) => ReactNode; visualization?: ReactNode; visualizationActions?: ReactNode;
  wide?: boolean; highlighted?: boolean; clearHighlight?: () => void;
}) {
  const [height, setHeight] = useState<number>(heights[1][1]);
  // i18n-dynamic: ui:timeline.present.kind.
  const label = kind === 'html' ? 'HTML' : t(`timeline.present.kind.${kind}`);
  const seamless = kind === 'visualization' && !truncated && !error;
  let body: ReactNode;
  if (truncated) body = <div className="present-note">{t('timeline.present.truncated')}</div>;
  else if (error) body = <div className="present-note">{error}</div>;
  else if (bodyState === 'loading') body = <div className="present-lazy" aria-busy="true" aria-label={t('timeline.present.loadingBody')}>
    <span className="history-line" />
  </div>;
  else if (bodyState === 'failed') body = <div className="present-lazy" role="button" tabIndex={0} onClick={retry}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); retry?.(); } }}>
    <div className="present-note">{t('timeline.present.bodyFailed')}</div>
  </div>;
  else if (kind === 'image') body = <PresentedImage key={source ?? path} source={source} caption={caption} path={path} lazy={lazyImage} />;
  else if (kind === 'html') body = <iframe sandbox="" referrerPolicy="no-referrer" loading="lazy" style={{ height }} srcDoc={withCsp(content)} />;
  else if (seamless) body = visualization;

  return <figure className={['present', `present-${kind}`, seamless && 'visualize-seamless', seamless && wide && 'visualize-wide',
    seamless && highlighted && 'point'].filter(Boolean).join(' ')}
    aria-label={seamless ? t('timeline.present.namedVisualization', { title: caption || label }) : undefined}
    onPointerLeave={seamless ? clearHighlight : undefined}>
    {!seamless && <figcaption className="present-cap">
      <span className="present-kind">{label}</span><span className="present-title">{caption}</span>
      {kind === 'html' && !truncated && !error && <span className="present-tools">{heights.map(([size, px]) =>
        // i18n-dynamic: ui:timeline.present.height.
        <Button key={size} className={height === px ? 'h-btn on' : 'h-btn'} onClick={() => setHeight(px)}>
          {t(`timeline.present.height.${size}`)}
        </Button>)}</span>}
    </figcaption>}
    {body === undefined && (kind === 'text' || kind === 'file')
      ? <PresentedCode content={content} path={path} /> : <div className="present-body">{body}</div>}
    {seamless && <span className="present-tools" role="group" aria-label={t('filePreview.visual.actions')}>
      <span className="visualize-title">{`${label} · ${caption}`}</span>{visualizationActions}
    </span>}
    {path && kind !== 'visualization' && <div className="present-path">{fileActions && fileReference(path)
      ? fileActions(path) : <code>{path}</code>}</div>}
  </figure>;
}
