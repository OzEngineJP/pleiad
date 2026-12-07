import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';

type Action = {
  label: string;
  accessibleName: string;
  run: () => void;
  checking?: boolean;
};

type Line = {
  text: string;
  strong?: boolean;
  login?: Action;
  check?: Action;
  /** まだ読んでいない（起動の直後）。文字の代わりに場所取りの骨組みを出し、text は読み上げの名前にだけ使う */
  pending?: boolean;
  /** 使えない候補。薄い字に印の絵を添え、理由（text）はホバーと読み上げで伝える */
  off?: boolean;
};

function Spin() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" />
    <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

function RoutingAction({ action, recheck = false }: { action: Action; recheck?: boolean }) {
  return <Button className={recheck ? 'btn link rt-relogin rt-recheck' : 'btn link rt-relogin'}
    aria-label={action.accessibleName} aria-disabled={action.checking || undefined} aria-busy={action.checking || undefined} onClick={action.run}>
    {action.checking ? <Spin /> : action.label}
  </Button>;
}

/** 使えない候補の印（丸に斜線。色は字に合わせる） */
function OffMark() {
  return <svg className="i rt-off-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></svg>;
}

export function createRoutingCandidateUsage(createRoot: MountRoot, slot: HTMLElement) {
  const root = createRoot(slot);
  return {
    paint(lines: Line[], separator: string) {
      flushSync(() => root.render(lines.map(({ text, strong, login, check, pending, off }, index) => pending
        ? <small className="rt-pending" key={index}><span className="rm-skel" role="img" aria-label={text} /></small>
        : <small className={[strong && 'rt-strong', off && 'rt-off'].filter(Boolean).join(' ') || undefined}
          title={off ? text : undefined} key={index}>
          {off && <OffMark />}{text}{login && <>{separator}<RoutingAction action={login} /></>}
          {check && <>{separator}<RoutingAction action={check} recheck /></>}
        </small>,
      )));
    },
    unmount() { root.unmount(); },
  };
}
