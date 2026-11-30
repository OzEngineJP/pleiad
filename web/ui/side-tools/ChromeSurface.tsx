import { Button } from '../components/Button';
import type { SideToolsTranslation } from './translations';
import './chrome-surface.css';

export type ChromeSurfaceProps = {
  translate: SideToolsTranslation;
  onOperate: () => Promise<void>;
};

export function ChromeSurface({ translate: t, onOperate }: ChromeSurfaceProps) {
  return <>
    <div className="cp-screen" tabIndex={0} role="img" aria-label={t('browser.chromeWindow.screenUnified')}>
      <img className="cp-frame" alt="" draggable={false} />
      <img className="cp-ghost" alt="" draggable={false} aria-hidden="true" />
      <div className="cp-skeleton" hidden aria-hidden="true"><span className="history-line" /></div>
      <div className="cp-veil" hidden>
        <div className="cp-veil-box">
          <span className="cp-veil-text" />
          <Button className="btn btn-primary cp-veil-here" hidden onClick={event => {
            const button = event.currentTarget;
            if (button.disabled) return;
            button.disabled = true;
            void onOperate().finally(() => { button.disabled = false; });
          }}>{t('browser.chromeWindow.operateHere')}</Button>
        </div>
      </div>
      <div className="cp-lag" hidden>{t('browser.video.lag')}</div>
      <div className="cp-stale" hidden><span className="cp-stale-text">{t('browser.video.stale')}</span></div>
      <div className="cp-pin" aria-hidden="true">
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" /></svg>
      </div>
    </div>
    <div className="cp-empty" hidden>{t('browser.chromeWindow.none')}</div>
  </>;
}
