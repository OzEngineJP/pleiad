import { Button } from '../components/Button';

export type BrowserControlBadgeProps = {
  ai: boolean;
  label: string;
  action: string;
  busy: boolean;
  nudged: boolean;
  runPath: string;
  onPress: () => void;
};

export function BrowserControlBadge({ ai, label, action, busy, nudged, runPath, onPress }: BrowserControlBadgeProps) {
  return <>
    <span className="b2-pause" aria-hidden="true" />
    <span className="run" aria-hidden="true"><svg viewBox="0 0 14 14"><path d={runPath} /></svg></span>
    <span>{label}</span><span className="b2-grow" aria-hidden="true" />
    <Button className={`b2-action${ai ? ' primary' : ''}${nudged ? ' nudge' : ''}`} disabled={busy} onClick={onPress}>{action}</Button>
  </>;
}
