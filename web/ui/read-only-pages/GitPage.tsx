import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmt, t } from '../../i18n.mjs';
import { text } from '../../pages/bridge.mjs';
import { connectGit } from '../../pages/git-data.mjs';
import { Button } from '../components/Button';
import { GitDiffContent, type GitDiffContentProps } from '../side-tools/GitDiffContent';
import type { FinishRead } from './Media';

type Diff = { target: HTMLElement; props: GitDiffContentProps };
const translate = (key: string, values?: Record<string, unknown>) => String(t(key, values));

export function GitPage({ revision, finish, reread }: { revision: number; finish: FinishRead; reread: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const branch = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof connectGit>>(null);
  const onRead = useRef(finish);
  const [at, setAt] = useState<number | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  useEffect(() => { onRead.current = finish; }, [finish]);
  useEffect(() => {
    const connected = connectGit({
      bodySlot:body.current!, toolbarSlot:toolbar.current!, branchSlot:branch.current!,
      onHeader:setAt, onRead:(error: unknown) => onRead.current(error),
      diff:(target: HTMLElement | null, props: GitDiffContentProps) => setDiff(target ? { target, props } : null),
    });
    panel.current = connected;
    return () => { connected.dispose(); panel.current = null; };
  }, []);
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
    {diff && createPortal(<GitDiffContent {...diff.props} translate={translate} />, diff.target)}
  </div>;
}
