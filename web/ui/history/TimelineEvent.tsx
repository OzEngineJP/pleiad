import { Fragment, type ReactNode } from 'react';
import { durationText } from '../../chrome-control.mjs';
import { formatBytes } from '../../folder-upload.mjs';
import { localTime, toolTimeShort } from '../../server-clock.mjs';
import { settingsTraceHandoff, settingsTraceParts } from '../../settings-trace.mjs';
import { worktreeLineText } from '../../worktree-ui.mjs';
import { Button } from '../components/Button';
import { t } from './history-text';
import { useHostMediaSrc } from './useHostMedia';

type WorktreeNote = { id?: string; conflicts?: string[]; count?: number };
type Download = { name?: string; state?: string; path?: string; size?: number };
type SettingsChange = { live?: boolean; changes?: { field: string; from: string; to: string }[] };
type SettingsPresentation = {
  parts: ReturnType<typeof settingsTraceParts>; handoff?: ReturnType<typeof settingsTraceHandoff>;
};

export type TimelineEventData =
  | { kind: 'git' }
  | { kind: 'worktree'; worktree?: WorktreeNote }
  | { kind: 'chromeHandover'; chromeHandover?: { seconds?: number } }
  | { kind: 'chromeProfile'; chromeProfile?: { agent?: string; name?: string; dir?: string } }
  | { kind: 'chromeClosed'; chromeClosed?: { by?: string }; path?: string }
  | { kind: 'chromeDownload'; chromeDownload?: Download }
  | { kind: 'settingsChange'; settingsChange?: SettingsChange; at?: string };

function SettingsChangeLine({ change, at, logo, contentsOnly, presentation }: {
  change: SettingsChange; at?: string; logo?: (id: string) => ReactNode; contentsOnly?: boolean; presentation?: SettingsPresentation;
}) {
  const agent = change.changes?.find(item => item?.field === 'backend');
  const text = <span className="st-line-t">{(presentation?.parts ?? settingsTraceParts(change)).map((part, index) =>
    typeof part === 'string' ? part : <b key={index} className="st-v">{part.logo && logo?.(part.logo)}{part.value}</b>
  )}</span>;
  const time = <span className="st-line-time">{toolTimeShort(localTime(at))}</span>;
  if (!agent) return contentsOnly ? <>{text}{time}</> : <div className="st-line">{text}{time}</div>;
  const content = <>
    <summary className="st-line-sum"><span className="st-line-chev" aria-hidden="true">
      <svg className="tc-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5" /></svg>
    </span>{text}{time}</summary>
    <dl className="st-line-dl">{(presentation?.handoff ?? settingsTraceHandoff(agent)).map(([label, value], index) =>
      <Fragment key={index}><dt>{label}</dt><dd>{value}</dd></Fragment>
    )}</dl>
  </>;
  return contentsOnly ? content : <details className="st-line st-line-more">{content}</details>;
}

function DownloadLine({ download, openFile }: { download: Download; openFile?: (path: string) => void }) {
  const { name = '', state, path, size } = download;
  const marker = '⁣';
  const [head, tail] = t('tabs:downloads.line.completed', { name: marker, size: formatBytes(size) }).split(marker);
  return <><span className="cc-line-ic" aria-hidden="true">
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M8 12l4 4 4-4M5 19h14" /></svg>
  </span><span className="cc-line-t">
    {state === 'completed' ? <>{head}{path
      ? <Button className="cc-file" data-file-path={path} onClick={() => openFile?.(path)}>{name}</Button>
      : name}{tail}</> : state === 'canceled' ? t('tabs:downloads.line.canceled', { name }) : t('tabs:downloads.line.failed', { name })}
  </span></>;
}

type ChromeActivity = Extract<TimelineEventData, { kind: 'chromeHandover' | 'chromeProfile' | 'chromeDownload' }>;

export function ChromeActivityContents({ event, openFile }: { event: ChromeActivity; openFile?: (path: string) => void }) {
  if (event.kind === 'chromeDownload') return <DownloadLine download={event.chromeDownload ?? {}} openFile={openFile} />;
  if (event.kind === 'chromeProfile') {
    const profile = event.chromeProfile;
    return <span className="cc-line-t">{t('chromeProfiles.switched', {
      agent: profile?.agent || t('chromeProfiles.agent'), name: profile?.name || profile?.dir || '',
    })}</span>;
  }
  return <><span className="cc-line-ic" aria-hidden="true">
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-5l-2 3-2-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" /></svg>
  </span><span className="cc-line-t">{t('chromeControl.handover', { duration: durationText(event.chromeHandover?.seconds) })}</span></>;
}

export function TimelineEvent({ event, worktreeMode = 'here', changeWorktree, agent, hostId, screenshotUrl, openFile, logo, contentsOnly, presentation }: {
  event: TimelineEventData; worktreeMode?: 'here' | 'backing' | 'back';
  changeWorktree?: (action: 'back' | 'again', note: WorktreeNote) => void;
  agent?: string; hostId?: string | null; screenshotUrl?: string; openFile?: (path: string) => void; logo?: (agent: string) => ReactNode; contentsOnly?: boolean;
  presentation?: SettingsPresentation;
}) {
  switch (event.kind) {
    case 'git':
      return <div hidden />;
    case 'worktree': {
      const note = event.worktree;
      if (!note) return contentsOnly ? null : <div className="wt-line" />;
      const here = worktreeMode === 'here';
      const content = <>
        <span className="wt-ic" aria-hidden="true">
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6.75" cy="5.4" r="2.4" /><circle cx="6.75" cy="18.6" r="2.4" /><circle cx="17.25" cy="8.1" r="2.4" />
            <path d="M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1" />
          </svg>
        </span><span className="wt-line-t">{worktreeLineText(note, worktreeMode)}</span>
        <Button className="btn btn-quiet" onClick={() => changeWorktree?.(here ? 'back' : 'again', note)}>
          {here ? t('worktree.back') : t('worktree.line.again')}
        </Button>
      </>;
      return contentsOnly ? content : <div className="wt-line" data-worktree-id={note.id ?? ''} data-mode={worktreeMode}>{content}</div>;
    }
    case 'chromeHandover':
    case 'chromeProfile':
    case 'chromeDownload':
      return contentsOnly ? <ChromeActivityContents event={event} openFile={openFile} />
        : <div className="cc-line"><ChromeActivityContents event={event} openFile={openFile} /></div>;
    case 'chromeClosed': {
      const content = <ChromeClosedContents event={event} agent={agent} hostId={hostId} screenshotUrl={screenshotUrl} openFile={openFile} />;
      return contentsOnly ? content : <div className="cc-closed">{content}</div>;
    }
    case 'settingsChange':
      return <SettingsChangeLine change={event.settingsChange ?? {}} at={event.at} logo={logo} contentsOnly={contentsOnly} presentation={presentation} />;
  }
}

export function ChromeClosedContents({ event, agent, hostId, screenshotUrl, openFile }: {
  event: Extract<TimelineEventData, { kind: 'chromeClosed' }>;
  agent?: string; hostId?: string | null; screenshotUrl?: string; openFile?: (path: string) => void;
}) {
      const by = event.chromeClosed?.by;
      // i18n-dynamic: ui:chromeControl.closed.
      const label = t(`chromeControl.closed.${by === 'agent' || by === 'idle' ? by : 'human'}`, { name: agent || t('browser.agentFallback') });
      // ほかのホストの会話の写しは、URL の sessionId の会話のホストの口から読む（手元は URL のまま。web/host-media.mjs）
      const shot = useHostMediaSrc(screenshotUrl, { hostId });
      return <><div className="cc-line"><span className="cc-line-t">{label}</span></div>
        {event.path && screenshotUrl && <img className="cc-closed-shot" src={shot.src} alt={t('chromeControl.closed.image')}
          loading="lazy" data-file-path={event.path} onClick={() => openFile?.(event.path!)} />}
      </>;
}
