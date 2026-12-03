import { Button } from '../components/Button';

export type PreviewConfirmationNoticeProps = {
  summary: string;
  loadLabel: string;
  settingsLabel: string;
  canLoad: boolean;
  onLoad: () => void;
  onSettings: () => void;
};

export function PreviewConfirmationNotice({ summary, loadLabel, settingsLabel, canLoad, onLoad, onSettings }: PreviewConfirmationNoticeProps) {
  return <>
    <span role="status">{summary}</span>
    <Button hidden={!canLoad} onClick={onLoad}>{loadLabel}</Button>
    <Button onClick={onSettings}>{settingsLabel}</Button>
  </>;
}
