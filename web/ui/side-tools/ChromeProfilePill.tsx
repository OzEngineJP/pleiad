import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';

export type ChromeProfilePillProps = {
  profile: { label: string; note: string; title: string; accessibleLabel: string; busy: string | null; open: boolean } | null;
  onOpen: (anchor: HTMLButtonElement) => void;
};

export function ChromeProfilePill({ profile, onOpen }: ChromeProfilePillProps) {
  const noteRef = useShownMotion<HTMLSpanElement>(Boolean(profile?.note));
  if (!profile) return null;
  const { label, note, title, accessibleLabel, busy, open } = profile;
  return <Button className="btn cp-profile-btn pf" aria-haspopup="menu" aria-expanded={open}
    aria-disabled={busy ? true : undefined} data-busy={busy ?? undefined} title={title}
    aria-label={accessibleLabel} onClick={event => onOpen(event.currentTarget)}>
    <span className="cp-profile-icon-wrap">
      <svg className="i cp-profile-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3.6" />
        <path d="M12 8.4h8.4M9 13.8l-4.2 7.2M15 13.8l-4.2-7.2" />
      </svg>
    </span>
    <span className="cp-profile-text t">
      <span className="cp-profile-name">{label}</span><span ref={noteRef} className="cp-profile-note weak">{note}</span>
    </span>
    <span className="cp-profile-chev-wrap">
      <svg className="i chev cp-profile-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
    </span>
  </Button>;
}
