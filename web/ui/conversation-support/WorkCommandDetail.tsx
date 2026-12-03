import { TerminalOutput, type TerminalProps } from '../history/TerminalOutput';
import { t } from '../../i18n.mjs';

export function WorkCommandDetail({ status, location, output, notice }: {
  status: string; location: string; output?: TerminalProps; notice?: string;
}) {
  return <>
    <div className="work-head" role="status">{status}</div>
    <div className="work-location">{location}</div>
    <TerminalOutput output={output} label={t('dialog.work.outputLabel')} />
    {notice && <div className="work-head">{notice}</div>}
  </>;
}
