import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { ChromeTapRings, type ChromeTapRingsProps } from './ChromeControlFeedback';
import type { SideToolsTranslation } from './translations';
import './chrome-surface.css';

export type ChromeSurfaceProps = {
  translate: SideToolsTranslation;
  onOperate: () => Promise<void>;
  localPage?: boolean;
  noWindow?: boolean;
  ended?: boolean;
  suspended?: boolean;
  canOperateHere?: boolean;
  lag?: boolean;
  stale?: boolean;
  pinned?: boolean;
  loading?: boolean;
  rippleRef?: Ref<(x: number, y: number) => void>;
};

function ScreencastRipples({ rippleRef }: Pick<ChromeSurfaceProps, 'rippleRef'>) {
  const [rings, setRings] = useState<ChromeTapRingsProps['rings']>([]);
  const nextId = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useLayoutEffect(() => {
    const active = timers.current;
    return () => { for (const timer of active) clearTimeout(timer); active.clear(); };
  }, []);
  useImperativeHandle(rippleRef, () => (x, y) => {
    const id = ++nextId.current;
    setRings(current => [...current, { id, left: `${x}px`, top: `${y}px` }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setRings(current => current.filter(ring => ring.id !== id));
    }, 600);
    timers.current.add(timer);
  }, []);
  return <ChromeTapRings rings={rings} className="b2-ripple" />;
}

export function ChromeSurface({ translate: t, onOperate, localPage, noWindow, ended, suspended, canOperateHere, lag, stale, pinned, loading, rippleRef }: ChromeSurfaceProps) {
  const screen = useShownMotion<HTMLDivElement>(!(noWindow && !localPage));
  const skeleton = useShownMotion<HTMLDivElement>(Boolean(loading), { kind: 'fast' });
  const veil = useShownMotion<HTMLDivElement>(Boolean(suspended));
  const operateHere = useShownMotion<HTMLButtonElement>(Boolean(canOperateHere), { kind: 'fast' });
  const lagging = useShownMotion<HTMLDivElement>(Boolean(lag), { kind: 'fast' });
  const stalled = useShownMotion<HTMLDivElement>(Boolean(stale), { kind: 'fast' });
  const empty = useShownMotion<HTMLDivElement>(Boolean(noWindow) && !localPage);
  return <>
    <div ref={screen} className={ended ? 'cp-screen ended' : 'cp-screen'} tabIndex={localPage ? -1 : 0} role={localPage ? undefined : 'img'}
      aria-label={t('browser.chromeWindow.screenUnified')} data-pinned={pinned ? '' : undefined}>
      <img className="cp-frame" alt="" draggable={false} />
      <img className="cp-ghost" alt="" draggable={false} aria-hidden="true" />
      <div className="cp-skeleton" ref={skeleton} aria-hidden="true"><span className="history-line" /></div>
      <div className="cp-veil" ref={veil}>
        <div className="cp-veil-box">
          <span className="cp-veil-text">{canOperateHere ? t('browser.chromeWindow.operatingOnPc') : t('browser.chromeWindow.suspended')}</span>
          <Button className="btn btn-primary cp-veil-here" ref={operateHere} onClick={event => {
            const button = event.currentTarget;
            if (button.disabled) return;
            button.disabled = true;
            void onOperate().finally(() => { button.disabled = false; });
          }}>{t('browser.chromeWindow.operateHere')}</Button>
        </div>
      </div>
      <div className="cp-lag" ref={lagging}>{t('browser.video.lag')}</div>
      <div className="cp-stale" ref={stalled}><span className="cp-stale-text">{t('browser.video.stale')}</span></div>
      <div className="cp-pin" aria-hidden="true">
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" /></svg>
      </div>
      <ScreencastRipples rippleRef={rippleRef} />
    </div>
    <div className="cp-empty" ref={empty}>{t('browser.chromeWindow.none')}</div>
  </>;
}
