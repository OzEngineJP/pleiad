import { createPortal, flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';

export function presentLatestButton(root: ReturnType<MountRoot>, frame: HTMLElement, log: HTMLElement, toLatest: () => void) {
  let button: HTMLButtonElement | null = null;
  let previous: { away: boolean; running: boolean; unread?: number } | undefined;
  const returnFocus = () => {
    if (button && frame.ownerDocument.activeElement === button) log.focus({ preventScroll: true });
  };
  const activate = () => {
    toLatest();
    returnFocus();
  };
  const setButton = (element: HTMLButtonElement | null) => { button = element; };
  const update = (away: boolean, running: boolean, unread?: number) => {
    if (previous?.away === away && previous.running === running && previous.unread === unread) return;
    if (!away && previous?.away) returnFocus();
    previous = { away, running, unread };
    const note = running ? t('nav.latest.running') : unread ? t('nav.latest.new', { count: unread }) : '';
    const label = note ? t('nav.latest.withNote', { note }) : t('nav.latest.label');
    flushSync(() => root.render(createPortal(
      <Button ref={setButton} className={running ? 'nav-latest running' : 'nav-latest'} hidden={!away}
        aria-keyshortcuts="End" aria-label={label} title={label} onClick={activate}>
        {running && away && <RunningMark />}
        <svg className="i nav-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
        {unread != null && <span className="nav-unread" hidden={running || !unread} />}
      </Button>, frame)));
  };
  return update;
}
