import { TerminalOutput, type TerminalProps } from '../history/TerminalOutput';
import { t } from '../../i18n.mjs';

/** 裏のコマンドの詳細。題の行のすぐ下に状態と作業場所の 1 行、その下に残りの幅と高さいっぱいの端末（style.css の .work-command-presentation） */
export function WorkCommandDetail({ status, location, output, notice }: {
  status: string; location: string; output?: TerminalProps; notice?: string;
}) {
  return <>
    <div className="work-command-meta">
      <span role="status">{status}</span>
      {location && <span className="work-location">{location}</span>}
    </div>
    <TerminalOutput output={output} label={t('dialog.work.outputLabel')} />
    {notice && <div className="work-head">{notice}</div>}
  </>;
}
