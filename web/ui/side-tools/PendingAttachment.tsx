import { useEffect, useLayoutEffect, useState, type ComponentProps } from 'react';
import { frameSize, SLOW_MS } from '../../attachment-frame.mjs';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { useHostMediaSrc } from '../history/useHostMedia';

function ZoomButton({ ready, ...props }: { ready: boolean } & ComponentProps<typeof Button>) {
  const ref = useShownMotion<HTMLButtonElement>(ready, { kind: 'fast' });
  return <Button className="msg-att-zoom" ref={ref} {...props} />;
}

export function PendingAttachment({ frame }: { frame: HTMLElement }) {
  const { src = '', name = '', path } = frame.dataset;
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'slow' | 'ready' | 'loaded' | 'failed'>('loading');
  const originalSize = frame.dataset.known === '1';
  const source = attempt ? `${src}${src.includes('?') ? '&' : '?'}r=${attempt}` : src;
  // ほかのホストの会話の添付は、そのホストの口から読む（data-media-host は web/host-media.mjs の hostMediaHtml が書く）。手元は source のまま
  const hosted = useHostMediaSrc(source, { hostId: frame.dataset.mediaHost ?? null });
  const zoom = t('chat.attach.enlarge', { name });
  const failure = t('chat.attach.imageFailed');
  const ready = phase === 'ready' || phase === 'loaded';

  useEffect(() => {
    if (hosted.failed) setPhase('failed');
  }, [hosted.failed]);

  useLayoutEffect(() => {
    for (const state of ['slow', 'loaded', 'failed']) frame.classList.toggle(state, phase === state);
    if (phase === 'loaded') {
      frame.removeAttribute('role');
      frame.removeAttribute('aria-label');
    } else {
      frame.setAttribute('role', 'img');
      frame.setAttribute('aria-label', phase === 'failed' ? failure : t('chat.attach.imageLoading', { name }));
    }
  }, [frame, phase, failure, name]);

  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = setTimeout(() => setPhase('slow'), SLOW_MS);
    return () => clearTimeout(timer);
  }, [phase, attempt]);

  useEffect(() => {
    if (phase !== 'ready') return;
    const animation = requestAnimationFrame(() => setPhase('loaded'));
    return () => cancelAnimationFrame(animation);
  }, [phase]);

  return <>
    <span className="att-glint" aria-hidden="true" />
    {phase === 'failed'
      ? <span className="att-fail">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M3 16l5-5 4 4M14 13l2-2 5 5" /><path d="M4 3l16 18" />
        </svg>
        <span className="att-fail-text">{failure}</span>
        <Button className="att-retry" onClick={event => {
          event.stopPropagation();
          setAttempt(attempt + 1);
          setPhase('loading');
        }}>{t('chat.attach.imageRetry')}</Button>
      </span>
      : <ZoomButton ready={ready} title={zoom} aria-label={zoom}>
        <img key={source} src={hosted.src} alt={name} data-file-path={path || undefined}
          onError={() => setPhase('failed')} onLoad={({ currentTarget: image }) => {
            if (!originalSize) {
              const size = frameSize(image.naturalWidth, image.naturalHeight);
              Object.assign(frame.style, { width: `${size.width}px`, height: `${size.height}px` });
            }
            setPhase('ready');
          }} />
      </ZoomButton>}
  </>;
}
