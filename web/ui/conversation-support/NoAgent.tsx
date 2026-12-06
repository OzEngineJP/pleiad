import { Button } from '../components/Button';
import { ArowList } from '../agents/ArowList';

export type NoAgentView = {
  visible: boolean;
  leaving: boolean;
  checking: boolean;
  title: string;
  recheckLabel: string;
  recheck: () => void;
  /** 一覧に出すエージェント（描くたびに読む）と、行の部品（web/agent-row-core.mjs の createRowKit） */
  agents: () => Record<string, any>[];
  kit: Record<string, any>;
};

export function NoAgent({ visible, checking, title, recheckLabel, recheck, agents, kit }: NoAgentView) {
  if (!visible) return null;
  return <div className="setup-in">
      <div className="setup-h" role="status">{title}</div>
      <div className="alist" role="list"><ArowList agents={agents()} kit={kit} desc /></div>
      <div className="recheck"><Button className="btn" aria-busy={checking} onClick={recheck}>
        {checking && <span className="run" aria-hidden="true"><svg viewBox="0 0 14 14">
          <path d="M7 2 A5 5 0 1 1 2 7" />
        </svg></span>}{recheckLabel}
      </Button></div>
  </div>;
}
