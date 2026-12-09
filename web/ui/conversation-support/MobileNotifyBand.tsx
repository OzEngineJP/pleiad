import { useState } from 'react';
import { flushSync } from 'react-dom';
import { t } from '../../i18n.mjs';
import { hide, show } from '../../motion.mjs';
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
  let version = 0;
  let visible = false;
  const clear = () => flushSync(() => root?.render(null));
  return (actions: BandActions | null) => {
    const mine = ++version;
    if (actions) {
      const view = root ??= createRoot(host);
      flushSync(() => view.render(<MobileNotifyBand {...actions} />));
      if (!visible) { visible = true; void show(host); } // 呼ばれるたびに出し直さない
    } else {
      visible = false;
      const done = hide(host);
      // 動かさずに隠れたときはその場で、薄くなる間は終わってから中身を片付ける（途中で出し直されたら片付けない）
      if (host.hidden) clear();
      else void done.then(() => { if (mine === version) clear(); });
    }
  };
}
