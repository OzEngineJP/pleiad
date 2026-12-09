import { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from '../../i18n.mjs';
import { text } from '../../pages/bridge.mjs';
import { connectGit } from '../../pages/git-data.mjs';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import { createGitPanelViews } from '../side-tools/gitPresentation';
import { GitBranch, type GitBranchProps } from '../side-tools/GitPanelHeader';
import type { CreateRoot } from '../side-tools/mountContent';
import type { FinishRead } from './Media';

export type GitPanelViews = ReturnType<typeof createGitPanelViews>;

export function GitPage({ revision, finish, reread, createRoot, views: suppliedViews }: {
  revision: number; finish: FinishRead; reread: () => void; createRoot: CreateRoot; views?: GitPanelViews;
}) {
  const views = useMemo(() => suppliedViews ?? createGitPanelViews(createRoot), [suppliedViews, createRoot]);
  const body = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof connectGit>>(null);
  const onRead = useRef(finish);
  const [header, setHeader] = useState<{ branch: GitBranchProps; at: number | null }>();
  const at = header?.at;
  const foot = useShownMotion<HTMLDivElement>(Boolean(at));
  useEffect(() => { onRead.current = finish; }, [finish]);
  useEffect(() => {
    const connected = connectGit({
      bodySlot:body.current!, toolbarSlot:toolbar.current!,
      onHeader:setHeader, onRead:(error: unknown) => onRead.current(error),
      views,
    });
    panel.current = connected;
    return () => { connected.dispose(); panel.current = null; };
  }, [views]);
  useEffect(() => { if (revision > 0) panel.current?.reload(); }, [revision]);
  return <div className="git-page" id="filePreview">
    <div className="git-page-tools">
      <div className="git-page-branch">{header && <div className="gp-br"><GitBranch {...header.branch} /></div>}</div>
      <div className="git-page-tools-slot" ref={toolbar} />
    </div>
    <div className="git-page-body-slot" ref={body} />
    <div className="git-page-foot" ref={foot}>
      {at && <span>{text('gitFetched', { time:fmt.time(at) })}</span>}
      <Button className="btn btn-line" onClick={reread}>{text('reload')}</Button>
    </div>
  </div>;
}
