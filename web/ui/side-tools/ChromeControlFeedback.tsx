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
};

export function ChromeTapRings({ rings }: ChromeTapRingsProps) {
  return rings.map(({ id, left, top }) => <span key={id} className="cc-ring" style={{ left, top }} />);
}
