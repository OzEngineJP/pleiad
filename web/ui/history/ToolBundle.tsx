import type { Ref } from 'react';
import { Button } from '../components/Button';
import { ShownButton } from '../components/Shown';
import { RunningMark } from '../components/RunningMark';
import { ToolElapsed } from './ToolHeading';
import { t } from './history-text';

interface Props {
  computer: boolean;
  count: number;
  errors: number;
  open: boolean;
  more: number;
  summary: string;
  since: number | null;
  elapsed: (ms: number) => string;
  stop: { title?: string; hidden: boolean; busy: boolean } | null;
  toggle: () => void;
  showAll: () => void;
  stopComputer: () => void;
  refs: {
    head: Ref<HTMLButtonElement>; count: Ref<HTMLSpanElement>; history: Ref<HTMLDivElement>;
    latest: Ref<HTMLDivElement>; stop: Ref<HTMLButtonElement>;
  };
}

export function ToolBundle({ computer, count, errors, open, more, summary, since, elapsed, stop, toggle, showAll, stopComputer, refs }: Props) {
  const amount = { count, n: count };
  const label = (computer ? t('timeline.computer.bundle.label', amount) : t('timeline.bundle.label', amount))
    + (errors ? t('timeline.bundle.labelFailed', { count: errors, n: errors }) : '')
    + (open ? t('timeline.bundle.labelClose') : t('timeline.bundle.labelOpen'));
  const running = since != null || (stop && !stop.hidden);
  const heading = !computer ? t('timeline.bundle.title')
    : running ? t('timeline.computer.bundle.running') : t('timeline.computer.bundle.done');
  return <>
    <Button ref={refs.head} className={computer && errors ? 'rhead xm-err' : 'rhead'}
      aria-expanded={open} aria-label={label} onClick={toggle}>
      <span className="verb">
        {computer ? <svg className="stk" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="9" rx="2" /><path d="M6 14h4M8 11.5V14" />
        </svg> : <svg className="stk" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 9.5h7M3.5 6.5h5M4.5 3.5h3" /></svg>}
        <span className="mix">{heading}</span>
        <span ref={refs.count} className="n" title={t('timeline.bundle.count', { count, n: count })}>{count > 99 ? '99+' : count}</span>
      </span>
      <span className="res"><span className="xm">{summary}</span><span className="el">
        {since != null && <ToolElapsed since={since} format={elapsed} />}
      </span></span>
      <svg className="tc-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5" /></svg>
    </Button>
    <div className="hist" role="list" ref={refs.history} />
    <div className="latest" ref={refs.latest} />
    {computer && <ShownButton className="more" shown={!open && more !== 0} onClick={showAll}>
      {more > 0 && t('timeline.computer.bundle.more', { count: more, n: more })}
    </ShownButton>}
    {stop && <ShownButton ref={refs.stop} className="btn btn-quiet rstop" shown={!stop.hidden} kind="fast" disabled={stop.busy}
      title={stop.title ?? t('timeline.computer.bundle.stopTitle')} onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        stopComputer();
      }}>{stop.busy ? <><RunningMark title={t('timeline.computer.bundle.stopping')} /><span className="visually-hidden">{t('timeline.computer.bundle.stopping')}</span></> : t('timeline.computer.bundle.stop')}</ShownButton>}
  </>;
}
