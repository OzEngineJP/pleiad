import { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from '../../i18n.mjs';
import { text } from '../../pages/bridge.mjs';
import { connectGit } from '../../pages/git-data.mjs';
import { Button } from '../components/Button';
import { createGitPanelViews } from '../side-tools/gitPresentation';
import type { CreateRoot } from '../side-tools/mountContent';
import type { FinishRead } from './Media';

export type GitPanelViews = ReturnType<typeof createGitPanelViews>;

export function GitPage({ revision, finish, reread, createRoot, views: suppliedViews }: {
  revision: number; finish: FinishRead; reread: () => void; createRoot: CreateRoot; views?: GitPanelViews;
}) {
  const views = useMemo(() => suppliedViews ?? createGitPanelViews(createRoot), [suppliedViews, createRoot]);
  const body = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const branch = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof connectGit>>(null);
  const onRead = useRef(finish);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => { onRead.current = finish; }, [finish]);
  useEffect(() => {
    const connected = connectGit({
      bodySlot:body.current!, toolbarSlot:toolbar.current!, branchSlot:branch.current!,
      onHeader:setAt, onRead:(error: unknown) => onRead.current(error),
      views,
    });
    panel.current = connected;
    return () => { connected.dispose(); panel.current = null; };
  }, [views]);
  useEffect(() => { if (revision > 0) panel.current?.reload(); }, [revision]);
  return <div className="git-page" id="filePreview">
    <div className="git-page-tools">
      <div className="git-page-branch" ref={branch} /><div className="git-page-tools-slot" ref={toolbar} />
    </div>
    <div className="git-page-body-slot" ref={body} />
    <div className="git-page-foot" hidden={!at}>
      {at && <span>{text('gitFetched', { time:fmt.time(at) })}</span>}
      <Button className="btn btn-line" onClick={reread}>{text('reload')}</Button>
    </div>
  </div>;
}
