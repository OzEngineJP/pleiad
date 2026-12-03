import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { elapsedText, shellFailed } from '../../system-messages.mjs';
import { t } from './history-text';
import { Button } from '../components/Button';

export interface TerminalProps {
  command?: string;
  prompt?: string;
  output?: string;
  running?: boolean;
  exitCode?: number | null;
  note?: string;
}

export function TerminalContents({ command = '', prompt = '$ ', output, running, exitCode, note }: TerminalProps) {
  return <>
    <span className="tc-term-command"><span className="prompt">{prompt}</span>{command}</span>
    {output ? '\n' + output : null}
    {note && <span className="prompt">{'\n' + note}</span>}
    {running ? <>{'\n'}<span className="tc-term-cursor" /></> : exitCode != null && <span className="prompt">{`\nexit ${exitCode}`}</span>}
  </>;
}

export function TerminalOutput({ output, label }: { output?: TerminalProps; label?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const position = useRef({ follow: true, top: 0 });
  useLayoutEffect(() => {
    const terminal = box.current!;
    terminal.scrollTop = position.current.follow ? terminal.scrollHeight : position.current.top;
  }, [output]);
  return <div className="tc-term" tabIndex={0} aria-label={label} ref={box} onScroll={({ currentTarget: terminal }) => {
    position.current = {
      follow: terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 30,
      top: terminal.scrollTop,
    };
  }}>
    {output && <TerminalContents {...output} />}
  </div>;
}

interface CommandMessage extends TerminalProps {
  kind: string;
  at?: string;
  stdout?: string;
  stderr?: string;
  live?: boolean;
  openStreams?: Record<string, boolean>;
  stopped?: boolean;
  timedOut?: boolean;
  timeoutMs?: number;
  truncated?: boolean;
  error?: string;
  uuid?: string;
  runId?: string;
}

type Stream = 'stdout' | 'stderr';
type StreamToggle = (stream: Stream, open: boolean) => void;
type StreamPositions = Partial<Record<Stream, number | null>>;

function CommandFold({ label, first, output, stream, open, toggle, positions }: {
  label: string; first?: string; output: string; stream?: Stream; open?: boolean; toggle?: StreamToggle; positions?: StreamPositions;
}) {
  const box = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const pre = box.current;
    if (pre && stream && positions && open) pre.scrollTop = positions[stream] ?? pre.scrollHeight;
  }, [open, output, positions, stream]);
  return <details className="tc-fold cmd-fold" data-stream={stream} open={open} onToggle={event => {
    if (stream && event.currentTarget.open !== open) toggle?.(stream, event.currentTarget.open);
  }}>
    <summary><span>{label}</span>{first !== undefined && <span className="first">{first}</span>}</summary>
    <div className="tc-fold-body"><pre ref={box} className={stream ? 'cmd-out wide' : 'cmd-out'} onScroll={({ currentTarget: pre }) => {
      if (stream && positions && open) positions[stream] = pre.scrollTop + pre.clientHeight < pre.scrollHeight - 4 ? pre.scrollTop : null;
    }}>{output}</pre></div>
  </details>;
}

function resultText(message: CommandMessage) {
  const { stdout, stderr, error, timedOut, timeoutMs, stopped, exitCode } = message;
  if (error) return '';
  const tail = stdout || stderr ? [] : [t('chat.system.noOutput')];
  if (timedOut) return [t('chat.shell.timedOut', { minutes: Math.round((timeoutMs ?? 600000) / 60000) }), ...tail].join(' · ');
  if (stopped) return [t('chat.shell.stopped'), ...tail].join(' · ');
  if (shellFailed(message)) return t('chat.shell.failed', { code: exitCode });
  if (Number.isInteger(exitCode)) return [t('chat.shell.exit', { code: exitCode }), ...tail].join(' · ');
  return tail[0];
}

export function CommandOutput({ message, stop, now = Date.now(), toggleStream, positions }: {
  message: CommandMessage; stop?: () => void; now?: number; toggleStream?: StreamToggle; positions?: StreamPositions;
}) {
  const { command, running, stdout, stderr } = message;
  const shell = message.kind === 'shell';
  const result = shell && !running && resultText(message);
  const open = (stream: string) => Boolean(message.live) && (message.openStreams?.[stream] ?? true);
  return <>
    <div className="cmdline">
      <span className="tc-label">{shell ? t('chat.system.shell') : t('chat.system.command')}</span>
      {command && <span className="cmd-text">{shell ? `! ${command}` : command}</span>}
      {shell && running && <span className="cmd-res running">
        <svg className="arc" viewBox="0 0 16 16"><path d="M8 2a6 6 0 1 1-6 6" /></svg>
        <span className="elapsed">{t('chat.shell.running', { elapsed: elapsedText(now - Date.parse(message.at ?? '0')) })}</span>
        {stop && <Button className="btn stop" onClick={() => stop()}>{t('chat.shell.stop')}</Button>}
      </span>}
      {result && <span className="cmd-res">{result}</span>}
    </div>
    {!shell && message.output && <CommandFold label={t('chat.system.output')} output={message.output} />}
    {shell && stdout && <CommandFold label={t('chat.system.outputLines', { count: stdout.replace(/\n$/, '').split('\n').length })}
      output={stdout} stream="stdout" open={open('stdout')} toggle={toggleStream} positions={positions} />}
    {shell && stderr && <CommandFold label={t('chat.system.errorOutput') + ' · '}
      first={stderr.split('\n').find(line => line.trim())?.trim() ?? ''} output={stderr} stream="stderr" open={open('stderr')} toggle={toggleStream} positions={positions} />}
    {shell && message.truncated && <div className="cmd-note">{t('chat.shell.truncated')}</div>}
    {shell && message.error && <div className="cmd-note strong">{t('chat.shell.runFailed', { error: message.error })}</div>}
  </>;
}

export function ShellSkip({ skipped, disabled, onChange }: { skipped: boolean; disabled?: boolean; onChange: (skip: boolean) => void }) {
  return <Button className="who-act" disabled={disabled} onClick={() => onChange(!skipped)}>
    {skipped ? t('chat.shell.unskip') : t('chat.shell.skip')}
  </Button>;
}

export function ShellSkipAction({ skipped, change }: { skipped: boolean; change: (skip: boolean) => Promise<void> }) {
  const [sending, setSending] = useState(false);
  return <ShellSkip skipped={skipped} disabled={sending} onChange={async skip => {
    setSending(true);
    try { await change(skip); }
    finally { setSending(false); }
  }} />;
}

export function CommandContents({ message, stop }: { message: CommandMessage; stop?: () => void }) {
  const [now, setNow] = useState(Date.now);
  const [openStreams, setOpenStreams] = useState(() => ({
    stdout: Boolean(message.live) && (message.openStreams?.stdout ?? true),
    stderr: Boolean(message.live) && (message.openStreams?.stderr ?? true),
  }));
  const positions = useRef<StreamPositions>({});
  useEffect(() => {
    if (!message.running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [message.running]);
  const output = <CommandOutput message={{ ...message, live: true, openStreams }} stop={stop} now={now}
    positions={positions.current} toggleStream={(stream, open) => setOpenStreams(current => ({ ...current, [stream]: open }))} />;
  return shellFailed(message) ? <div className="cmd-box">{output}</div> : output;
}

export function ShellHeading({ label, skip }: { label: string; skip?: { skipped: boolean; change: (skip: boolean) => Promise<void> } }) {
  return <>{' · '}<span className="handed">{label}</span>{skip && <ShellSkipAction {...skip} />}</>;
}

export function CommandHistoryRow({ message, heading, stop, now, toggleStream }: {
  message: CommandMessage; heading: ReactNode; stop?: () => void; now?: number; toggleStream?: StreamToggle;
}) {
  const failed = shellFailed(message);
  const output = <CommandOutput message={message} stop={stop} now={now} toggleStream={toggleStream} />;
  return <div className={failed ? 'm user cmd failed' : 'm user cmd'} data-role="user" data-at={message.at || undefined}
    data-uuid={message.uuid} data-run-id={message.runId}>
    {heading}{failed ? <div className="cmd-box">{output}</div> : output}
  </div>;
}
