import { Button } from '../components/Button';

export type ChromeControlBannerProps = {
  text: string;
  label: string;
  busy: boolean;
  onResume: () => void;
};

export function ChromeControlBanner({ text, label, busy, onResume }: ChromeControlBannerProps) {
  return <>
    <span className="cc-banner-text">{text}</span>
    <Button className="btn cc-btn" disabled={busy} onClick={onResume}>{label}</Button>
  </>;
}

export type ChromeTapRingsProps = {
  rings: { id: number; left: string; top: string }[];
  className?: string;
};

export function ChromeTapRings({ rings, className = 'cc-ring' }: ChromeTapRingsProps) {
  return rings.map(({ id, left, top }) => <span key={id} className={className} style={{ left, top }} aria-hidden="true" />);
}
