import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { WarnMark } from '../patterns/WarnMark';

export type RoutingUsageAction = {
  label: string;
  accessibleName: string;
  run: () => void;
  checking?: boolean;
};

export type RoutingUsageLine = {
  text: string;
  strong?: boolean;
  login?: RoutingUsageAction;
  check?: RoutingUsageAction;
  /** まだ読んでいない（起動の直後）。文字の代わりに場所取りの骨組みを出し、text は読み上げの名前にだけ使う */
  pending?: boolean;
  /** まだ読んでいない間も出す置き場所（アカウント・接続先） */
  lead?: string;
  /** 使う前に知っておくこと（モデルが一覧に無い）。強い字で行の終わりに出す */
  warn?: string;
  /** 使えない候補。薄い字に印の絵を添え、理由（text）はホバーと読み上げで伝える */
  off?: boolean;
};

function Spin() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" />
    <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

function RoutingAction({ action, recheck = false }: { action: RoutingUsageAction; recheck?: boolean }) {
  return <Button className={recheck ? 'btn link rt-relogin rt-recheck' : 'btn link rt-relogin'}
    aria-label={action.accessibleName} aria-disabled={action.checking || undefined} aria-busy={action.checking || undefined} onClick={action.run}>
    {action.checking ? <Spin /> : action.label}
  </Button>;
}

/** 使えない候補の印（丸に斜線。色は字に合わせる） */
function OffMark() {
  return <svg className="i rt-off-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></svg>;
}

export function RoutingCandidateUsageLines({ lines, separator }: { lines: RoutingUsageLine[]; separator: string }) {
  return <>{lines.map(({ text, strong, login, check, pending, off, lead, warn }, index) => pending
    ? <small className="rt-pending" key={index}>{lead && <>{lead}{separator}</>}<span className="rm-skel" role="img" aria-label={text} /></small>
    : <small className={[strong && 'rt-strong', off && 'rt-off'].filter(Boolean).join(' ') || undefined}
      title={off ? text : undefined} key={index}>
      {off && <OffMark />}{text}{warn && <>{separator}<b className="rt-strong"><WarnMark />{warn}</b></>}{login && <>{separator}<RoutingAction action={login} /></>}
      {check && <>{separator}<RoutingAction action={check} recheck /></>}
    </small>,
  )}</>;
}

export function createRoutingCandidateUsage(createRoot: MountRoot, slot: HTMLElement) {
  const root = createRoot(slot);
  return {
    paint(lines: RoutingUsageLine[], separator: string) {
      flushSync(() => root.render(<RoutingCandidateUsageLines lines={lines} separator={separator} />));
    },
    unmount() { root.unmount(); },
  };
}
