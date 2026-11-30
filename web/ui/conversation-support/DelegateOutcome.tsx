import { Nodes } from './WorkDetailHead';

export type DelegateOutcomeProps = {
  unmerged: string;
  mark?: Node | null;
  elapsed: string;
  startedAt?: number;
  error: boolean;
  text?: string;
  when?: string;
};

export function DelegateOutcome({ unmerged, mark, elapsed, startedAt, error, text, when }: DelegateOutcomeProps) {
  return <>
    <span className="tc-go-slot" />
    {unmerged && <span className="wt-unm">{unmerged}</span>}
    {mark && <Nodes nodes={[mark]} />}
    {startedAt
      ? <span className="tc-el" data-start={startedAt}>{elapsed}</span>
      : text && <span className={error ? 'tc-res-err' : undefined}>{text}</span>}
    {when && <span className="tc-when">{when}</span>}
  </>;
}
