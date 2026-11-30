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
};

function RoutingAction({ action, recheck = false }: { action: Action; recheck?: boolean }) {
  return <Button className={recheck ? 'btn link rt-relogin rt-recheck' : 'btn link rt-relogin'}
    aria-label={action.accessibleName} aria-disabled={action.checking || undefined} onClick={action.run}>
    {action.label}
  </Button>;
}

export function createRoutingCandidateUsage(createRoot: MountRoot, slot: HTMLElement) {
  const root = createRoot(slot);
  return {
    paint(lines: Line[], separator: string) {
      flushSync(() => root.render(lines.map(({ text, strong, login, check }, index) =>
        <small className={strong ? 'rt-strong' : undefined} key={index}>
          {text}{login && <>{separator}<RoutingAction action={login} /></>}
          {check && <>{separator}<RoutingAction action={check} recheck /></>}
        </small>,
      )));
    },
    unmount() { root.unmount(); },
  };
}
