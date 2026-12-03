import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n.mjs';
import { openInBrowserIcon } from '../../icons.mjs';
import { prIcon, prOpenIcon, prDraftIcon, prMergedIcon, prClosedIcon, checkPassIcon, checkFailIcon, checkPendingIcon } from '../../git-icons.mjs';
import { sortPrs, prLabel, prRepository, stateWord, checkWord, PR_SHOWN } from '../../git-prs.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';

const stateIcons = { open: prOpenIcon, draft: prDraftIcon, merged: prMergedIcon, closed: prClosedIcon };
const checkIcons = { pass: checkPassIcon, fail: checkFailIcon, pending: checkPendingIcon };
const safeLink = (url: string) => /^https?:\/\//i.test(url);
type PullRequest = {
  number: number | string;
  url: string;
  repo?: string;
  title?: string;
  state?: keyof typeof stateIcons;
  checks?: keyof typeof checkIcons;
  child?: boolean;
};
export type GitPullRequestsProps = {
  prs: PullRequest[];
  reason: string | null;
  loading: boolean;
  revision: number;
};

function PullRequestRow({ request, loading, linkRef }: {
  request: PullRequest; loading: boolean; linkRef?: (link: HTMLAnchorElement | null) => void;
}) {
  const { number, title, state, checks, child, url } = request;
  const numberLabel = <span className="n">#{number}</span>;
  if (loading && !state) return <div className="gp-pr sk" data-n={number}>
    <Glyph markup={prIcon} />{numberLabel}
    <span className="t"><span className="history-line" style={{ width: '62%' }} /></span>
    <span className="s"><span className="history-line" style={{ width: 84 }} /></span><span className="go-ph" />
  </div>;

  const text = title || prRepository(request);
  const stateIcon = state && Object.hasOwn(stateIcons, state) ? stateIcons[state] : prIcon;
  const checkIcon = checks && Object.hasOwn(checkIcons, checks) ? checkIcons[checks] : null;
  const body = <>
    <Glyph markup={stateIcon} />{numberLabel}
    <span className="t" title={text || undefined}>{text}</span>
    {state && <span className="s">{stateWord(state)}
      {checks && <span className={checks === 'fail' ? 'ci bad' : 'ci'}>
        {checkIcon && <Glyph markup={checkIcon} />}
        <span className="cw">{checkWord(checks)}</span>
      </span>}
    </span>}
    <Glyph markup={openInBrowserIcon} className="go" />
  </>;
  const className = state === 'merged' || state === 'closed' ? 'gp-pr done' : 'gp-pr';
  if (!safeLink(url)) return <div className={className} data-n={number}>{body}</div>;
  const tip = child ? t('git.prs.titleChild', { number }) : t('git.prTitle', { number });
  return <a ref={linkRef} className={className} href={url} target="_blank" rel="noopener noreferrer"
    title={tip} aria-label={prLabel(request)} data-n={number}>{body}</a>;
}

function PullRequestList({ prs, reason, loading }: Omit<GitPullRequestsProps, 'revision'>) {
  const [expanded, setExpanded] = useState(false);
  const addedLink = useRef<HTMLAnchorElement | null>(null);
  useLayoutEffect(() => {
    if (expanded) addedLink.current?.focus();
  }, [expanded]);

  if (!prs.length) return null;
  const sorted = sortPrs(prs) as PullRequest[];
  const shown = expanded ? sorted : sorted.slice(0, PR_SHOWN);
  const rest = sorted.length - shown.length;
  let links = 0;
  return <div className="gp-prs" role="group" aria-label={t('git.prs.group')} aria-busy={loading}>
    {shown.map(request => {
      const isLink = safeLink(request.url) && !(loading && !request.state);
      const focusLink = isLink && links++ === PR_SHOWN;
      return <PullRequestRow key={request.url || request.number} request={request} loading={loading}
        linkRef={focusLink ? link => { addedLink.current = link; } : undefined} />;
    })}
    {rest > 0 && <Button className="gp-more" aria-expanded={false} aria-label={t('git.prs.moreLabel', { count: rest })}
      onClick={() => setExpanded(true)}>{t('git.prs.more', { count: rest })}</Button>}
    {!loading && reason && <p className="gp-quiet">{reason === 'no-gh' ? t('git.prs.noGh') : t('git.prs.noAuth')}</p>}
  </div>;
}

export function GitPullRequests({ revision, ...props }: GitPullRequestsProps) {
  return <PullRequestList key={revision} {...props} />;
}
