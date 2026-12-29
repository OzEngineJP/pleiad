import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { RunningMark } from '../components/RunningMark';
import { t } from './history-text';
import { useHostMediaSrc } from './useHostMedia';
import { hostMediaTarget } from '../../host-media.mjs';

export type HeadingPart = {
  tag: 'a' | 'code' | 'span';
  className: string;
  text: string;
  attrs?: Record<string, string>;
};

export function HistoryIcon({ paths }: { paths: readonly [string, Record<string, string>][] }) {
  return <svg viewBox="0 0 16 16" aria-hidden="true">
    {paths.map(([tag, attrs], index) => {
      const Shape = tag as 'path' | 'rect' | 'circle';
      return <Shape key={index} {...attrs} />;
    })}
  </svg>;
}

export function ToolHeading({ icon, label, parts, running }: {
  icon: readonly [string, Record<string, string>][]; label: string; parts: HeadingPart[]; running?: boolean;
}) {
  return <>{running && <span className="running-tool-mark" aria-hidden="true"><RunningMark /></span>}
    <span className="tic" aria-hidden="true"><HistoryIcon paths={icon} /></span>
    <span className="tc-label">{label}</span>
    {parts.map(({ tag: Tag, className, text, attrs }, index) =>
      <Tag key={index} className={className} {...attrs}>{text}</Tag>)}</>;
}

let closeCurrentTiming: (() => void) | undefined;

export function ToolTiming({ time, parts }: { time?: string; parts: string[] }) {
  const [anchor, setAnchor] = useState<OverlayAnchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setAnchor(null);
  useEffect(() => {
    if (!anchor || !time) return;
    closeCurrentTiming = close;
    return () => {
      if (closeCurrentTiming === close) closeCurrentTiming = undefined;
    };
  }, [anchor, time]);
  const label = t('timeline.tool.when.detail');
  return time && <><Button ref={button} className="tc-time" aria-label={label}
    aria-haspopup="dialog" aria-expanded={Boolean(anchor)} onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      if (anchor) { close(); return; }
      closeCurrentTiming?.();
      const { right, bottom } = event.currentTarget.getBoundingClientRect();
      setAnchor({ x: right, y: bottom + 4, alignRight: true });
    }}>{time}</Button>
    {anchor && <Popover label={label} className="tc-when-pop tc-when-visible" role="dialog"
      anchor={anchor} opener={() => button.current} onClose={close}>
      {parts.map(part => <span key={part}>{part}</span>)}
    </Popover>}</>;
}

type StatusProps = {
  text?: string; error?: boolean; runningSince?: number; elapsed?: (ms: number) => string;
  marker?: HTMLElement | SVGElement;
  runningPath?: string;
  kind?: 'running' | 'stopped' | 'unverified';
  shot?: { url: string; title: string; app: string; width: number; height: number };
  openShot?: (button: HTMLButtonElement) => void;
  delegate?: { unmerged: boolean; when?: string; canOpen?: boolean };
};

function ToolScreenshot({ shot, open }: {
  shot: NonNullable<StatusProps['shot']>; open: NonNullable<StatusProps['openShot']>;
}) {
  const [gone, setGone] = useState(false);
  const hostId = hostMediaTarget(shot.url);
  const media = useHostMediaSrc(shot.url, { hostId });
  if (gone || media.failed) return <span className="tc-shot-gone">{t('timeline.computer.shot.gone')}</span>;
  return <Button className="tc-shot" aria-label={t('timeline.computer.shot.open', { title: shot.title })}
    ref={node => { if (node) Object.assign(node, { shot: { ...shot, hostId } }); }}
    onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      open(event.currentTarget);
    }}>
    <img src={media.src} alt="" loading="lazy" decoding="async" onError={() => setGone(true)} />
  </Button>;
}

const clocks = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;

export function ToolElapsed({ since, format, delegate = false }: {
  since: number; format?: StatusProps['elapsed']; delegate?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const clock = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const tick = () => { if (!clock.current?.closest('.activity-offline')) setNow(Date.now()); };
    tick();
    clocks.add(tick);
    clockTimer ??= setInterval(() => clocks.forEach(update => update()), 1000);
    return () => {
      clocks.delete(tick);
      if (!clocks.size) {
        clearInterval(clockTimer);
        clockTimer = undefined;
      }
    };
  }, [since]);
  return <span ref={clock} className={delegate ? 'tc-el' : 'tc-elapsed'} aria-hidden="true">
    {format?.(now - since)}
  </span>;
}

export function ToolStatus({ text, error, runningSince, elapsed, kind, runningPath, marker, shot, openShot, delegate }: StatusProps) {
  return <>
    {delegate && delegate.canOpen !== false && <span className="tc-go-slot" />}
    {delegate?.unmerged && <span className="wt-unm">{t('worktree.delegate.unmerged')}</span>}
    {shot && openShot && <ToolScreenshot key={shot.url} shot={shot} open={openShot} />}
    {kind === 'running' && <span className="run" title={t('timeline.bundle.running')}>
      <svg viewBox="0 0 14 14"><path d={runningPath} /></svg>
    </span>}
    {kind === 'stopped' && <svg className="stopmk" viewBox="0 0 14 14" role="img"
      aria-label={t('timeline.computer.stoppedMark')}><path d="M3.5 7h7" /></svg>}
    {kind === 'unverified' && <span className="tc-unv">{t('timeline.computer.unverified.mark')}</span>}
    {marker && <span className="tc-slot" ref={node => {
      if (!node) return;
      node.append(marker);
      return () => marker.remove();
    }} />}
    {text && (kind || marker || delegate ? <span className={error ? 'tc-res-err' : undefined}>{text}</span> : text)}
    {runningSince !== undefined && <ToolElapsed since={runningSince} format={elapsed} delegate={Boolean(delegate)} />}
    {delegate?.when && <span className="tc-when">{delegate.when}</span>}
  </>;
}
