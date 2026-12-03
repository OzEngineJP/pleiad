import { ToolIcon } from './ToolIcon';
import { Button } from '../components/Button';
import type { SideToolsTranslation } from './translations';

type Action = () => Promise<void>;
export type WorktreeActionsProps = {
  model: {
    kind: string;
    message: string;
    error?: string;
    busy: boolean;
    canAsk?: boolean;
    reason?: string;
    canRetry?: boolean;
    retry?: Action;
    ask?: Action;
    archive?: Action;
    keep?: Action;
    undo?: string;
    undoAction?: Action;
  };
  translate: SideToolsTranslation;
};

export function WorktreeActions({ model, translate: t }: WorktreeActionsProps) {
  return <div className="wt-item" data-state={model.kind} aria-busy={model.busy}>
    {model.reason && <div className="wt-stat">{model.reason}</div>}
    {model.keep ? <>
      <div className="wt-item-acts">
        <Button className="btn btn-primary" disabled={model.busy || !model.canAsk} onClick={model.ask}>{t('worktree.left.ask')}</Button>
        <Button className="btn btn-quiet" disabled={model.busy} onClick={model.archive}>
          <ToolIcon name="archive" /><span>{t('worktree.left.archive')}</span>
        </Button>
        <Button className="btn btn-quiet" disabled={model.busy} onClick={model.keep}>{t('worktree.left.keep')}</Button>
        {model.retry && <Button className="btn btn-quiet" disabled={model.busy || !model.canRetry} onClick={model.retry}>{t('worktree.left.retry')}</Button>}
      </div>
      {model.message && <div role="alert" className="wt-stat wt-fail">{model.message}</div>}
    </> : <>
      <div className="wt-stat" role="status">
        <span>{model.message}</span>
        {model.undo && <Button className="btn wt-undo" disabled={model.busy} onClick={model.undoAction}>
          <ToolIcon name="undo" /><span>{model.undo}</span>
        </Button>}
      </div>
      {model.error && <div role="alert" className="wt-stat wt-fail">{model.error}</div>}
    </>}
  </div>;
}
