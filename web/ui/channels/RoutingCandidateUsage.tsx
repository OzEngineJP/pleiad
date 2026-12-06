import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';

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
};

function RoutingAction({ action, recheck = false }: { action: RoutingUsageAction; recheck?: boolean }) {
  return <Button className={recheck ? 'btn link rt-relogin rt-recheck' : 'btn link rt-relogin'}
    aria-label={action.accessibleName} aria-disabled={action.checking || undefined} onClick={action.run}>
    {action.label}
  </Button>;
}

export function RoutingCandidateUsageLines({ lines, separator }: { lines: RoutingUsageLine[]; separator: string }) {
  return <>{lines.map(({ text, strong, login, check }, index) =>
    <small className={strong ? 'rt-strong' : undefined} key={index}>
      {text}{login && <>{separator}<RoutingAction action={login} /></>}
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
