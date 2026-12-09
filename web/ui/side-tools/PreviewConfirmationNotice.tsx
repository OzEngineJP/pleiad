import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';

export type PreviewConfirmationNoticeProps = {
  summary: string;
  loadLabel: string;
  settingsLabel: string;
  canLoad: boolean;
  onLoad: () => void;
  onSettings: () => void;
};

export function PreviewConfirmationNotice({ summary, loadLabel, settingsLabel, canLoad, onLoad, onSettings }: PreviewConfirmationNoticeProps) {
  const load = useShownMotion<HTMLButtonElement>(canLoad, { kind: 'fast' });
  return <>
    <span role="status">{summary}</span>
    <Button ref={load} onClick={onLoad}>{loadLabel}</Button>
    <Button onClick={onSettings}>{settingsLabel}</Button>
  </>;
}
