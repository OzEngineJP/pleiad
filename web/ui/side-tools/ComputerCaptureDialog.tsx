import { useState } from 'react';
import { useHostMediaSrc, type MediaScope } from '../history/useHostMedia';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Dialog, DialogClose } from '../components/Dialog';

type Capture = MediaScope & { url: string; width: number; height: number; title: string; app?: string };

export function ComputerCaptureDialog({ captures, initialIndex, opener, close }: {
  captures: Capture[];
  initialIndex: number;
  opener: HTMLElement | null;
  close: () => void;
}) {
  const last = captures.length - 1;
  const [index, setIndex] = useState(Math.max(0, Math.min(last, initialIndex)));
  const capture = captures[index];
  const description = [capture.title, t('timeline.computer.shot.position', { at: index + 1, total: captures.length })];
  if (capture.width && capture.height) description.push(t('timeline.computer.shot.size', { w: capture.width, h: capture.height }));
  const go = (direction: number) => {
    const next = Math.max(0, Math.min(last, index + direction));
    // 端で無効になるボタンにフォーカスがあると、次の矢印キーが窓の外に届いてしまう。
    const active = document.activeElement;
    if ((next === 0 && active?.matches('[data-act="prev"]')) || (next === last && active?.matches('[data-act="next"]'))) {
      active.closest('dialog')?.focus({ preventScroll: true });
    }
    setIndex(next);
  };
  return <Dialog className="tc-shot-dlg" label={t('timeline.computer.shot.dialog')} opener={opener} onClose={close}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      go(event.key === 'ArrowLeft' ? -1 : 1);
    }}>
    <div>
      <div className="dh">
        <span className="ttl">{capture.app && <><b>{capture.app}</b><span> · </span></>}<span>{description.join(' · ')}</span></span>
        <Button className="btn" data-act="prev" aria-label={t('timeline.computer.shot.prev')} disabled={index === 0} onClick={() => go(-1)}>←</Button>
        <Button className="btn" data-act="next" aria-label={t('timeline.computer.shot.next')} disabled={index === last} onClick={() => go(1)}>→</Button>
        <DialogClose onClose={close} />
      </div>
      <div className="img"><CaptureImage key={index} capture={capture} /></div>
    </div>
  </Dialog>;
}

function CaptureImage({ capture }: { capture: Capture }) {
  const [failed, setFailed] = useState(false);
  const media = useHostMediaSrc(capture.url, capture);
  return failed || media.failed ? <div className="tc-shot-gone">{t('timeline.computer.shot.gone')}</div>
    : <img src={media.src} alt={capture.title} onError={() => setFailed(true)} />;
}
