import { useState } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';

type BandActions = { onEnable: () => Promise<void>; onLater: () => void };

function MobileNotifyBand({ onEnable, onLater }: BandActions) {
  const [enabling, setEnabling] = useState(false);
  const later = t('notify.mobile.later');
  return <>
    <span className="nb-text">{t('notify.mobile.band')}</span>
    <Button className="btn nb-enable" disabled={enabling} onClick={() => {
      setEnabling(true);
      void onEnable();
    }}>{t('notify.mobile.enable')}</Button>
    <Button className="btn btn-icon nb-later" aria-label={later} title={later} onClick={onLater}>
      <svg className="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </Button>
  </>;
}

export function createMobileNotifyBand(host: HTMLElement, createRoot: (host: HTMLElement) => SurfaceRoot) {
  let root: SurfaceRoot | undefined;
  return (actions: BandActions | null) => {
    if (actions) {
      const view = root ??= createRoot(host);
      flushSync(() => view.render(<MobileNotifyBand {...actions} />));
      host.hidden = false;
    } else {
      host.hidden = true;
      flushSync(() => root?.render(null));
    }
  };
}
