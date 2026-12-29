import { useCallback, type ReactNode } from 'react';
import { codeBlock, mountRenderedMarkdown, whereHtml } from '../../render.mjs';
import { Tabs } from '../components/Tabs';
import { useExchangeMotion, useShownMotion } from '../components/useShownMotion';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { ToolElapsed } from './ToolHeading';
import { t } from './history-text';
import { useHostMediaSrc } from './useHostMedia';
import { diffLines } from '../../tool-change.mjs';
import { fmt } from '../../i18n.mjs';
import './tool-log.css';

const clip = (value: string, length: number) => value.length > length ? value.slice(0, length) + '…' : value;
export const toolInputEntries = (input: Record<string, unknown>) => Object.entries(input).filter(([, value]) => value != null).slice(0, 20);

export function ToolInput({ input, rawInput, result, delegated, outputSlot }: {
  input: Record<string, unknown>; rawInput?: Record<string, unknown>; result?: ReactNode; delegated?: boolean; outputSlot?: HTMLElement;
}) {
  const entries = toolInputEntries(input);
  return <div className="tc-inp">
    {!delegated && entries.length > 0 && <div className="tc-kv"><ToolInputPairs entries={entries} /></div>}
    <ToolInputJson input={rawInput ?? input} result={result} outputSlot={outputSlot} />
  </div>;
}

export function ToolInputPairs({ entries }: { entries: [string, unknown][] }) {
  return entries.map(([key, value]) => <ToolInputPair key={key} name={key} value={value} />);
}

function ToolInputPair({ name, value }: { name: string; value: unknown }) {
  return <><span className="k">{clip(name, 40)}</span>
    <span className="v">{clip(typeof value === 'object' ? JSON.stringify(value) : String(value), 300)}</span></>;
}

export function ToolDiff({ before, after }: { before: string; after: string }) {
  const { del, add } = diffLines(before, after);
  const side = (lines: string[], className: string, mark: string) => <>
    {lines.slice(0, 30).map((line, index) => <div key={index} className={className}>
      <span className="g">{mark}</span><span>{clip(line, 400)}</span>
    </div>)}
    {lines.length > 30 && <div className="tc-diff-more">{t('timeline.tool.diffMore', { count: lines.length - 30, n: fmt.number(lines.length - 30) })}</div>}
  </>;
  return <div className="tc-diff">{side(del, 'tc-del', '−')}{side(add, 'tc-add', '+')}</div>;
}

export function ToolCode({ text, language = '', className }: { text: string; language?: string; className?: string }) {
  const html = codeBlock(text, language);
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, html);
  }, [html]);
  return <div className={className} ref={mount} />;
}

export function ToolInputJson({ input, result, outputSlot }: { input: unknown; result?: ReactNode; outputSlot?: HTMLElement }) {
  const attachOutput = useCallback((body: HTMLDivElement | null) => {
    if (body && outputSlot) body.append(outputSlot);
  }, [outputSlot]);
  return <details className="tc-fold tc-json">
    <summary>{t('timeline.tool.rawJson')}</summary>
    <div className="tc-json-body" ref={attachOutput}>
      <div className="tc-section-label">{t('timeline.tool.input')}</div>
      <ToolCode className="tc-input" text={JSON.stringify(input ?? {}, null, 2)} language="json" />{result}
    </div>
  </details>;
}

export function ToolResultContents({ text, partial }: { text: string; partial: boolean }) {
  return <><div className="tc-section-label">{partial ? t('timeline.result.outputPartial') : t('timeline.result.output')}</div>
    <ToolCode className="tc-output" text={text || t('timeline.result.empty')} /></>;
}

export function ToolComputerActions({ actions }: { actions: { label: string; detail: string }[] }) {
  return <div className="tc-kv tc-batch">{actions.map(({ label, detail }, index) =>
    <ToolComputerAction key={index} label={label} detail={detail} />)}</div>;
}

function waitTime(milliseconds: number) {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function ComputerWait({ title, since, open }: { title: string; since: number; open?: () => void }) {
  return <>
    <div className="ln">
      <span className="tc-label">{t('timeline.computer.verb.wait')}</span>
      <span className="tc-main tc-wrap">{title ? t('timeline.computer.wait.text', { title }) : t('timeline.computer.wait.textUntitled')}</span>
      <span className="tc-res"><RunningMark title={t('timeline.computer.wait.running')} /><ToolElapsed since={since} format={waitTime} /></span>
    </div>
    {open && <div className="wait-ln"><Button className="btn" onClick={open}>{t('timeline.computer.wait.go')}</Button></div>}
  </>;
}

function ToolComputerAction({ label, detail }: { label: string; detail: string }) {
  return <><span className="k">{label}</span><span className="v">{detail}</span></>;
}

export function ToolResultReason({ text, stopped, unverified }: { text: string; stopped?: boolean; unverified?: boolean }) {
  return <span className={['tc-errline', (stopped || unverified) && 'tc-reason', unverified && 'tc-unv-line'].filter(Boolean).join(' ')} title={text}>
    {text}{unverified && <>{' '}<Button className="tc-unv-open" onClick={event => {
      event.stopPropagation();
      document.dispatchEvent(new CustomEvent('pleiad-open-settings', { detail: { page: 'access/computer' } }));
    }}>{t('timeline.computer.unverified.open', { page: `${t('settings.nav.access')} › ${t('settings.tab.computer')}` })}</Button></>}
  </span>;
}

export function ToolLoadNote({ failed, retry }: { failed: boolean; retry: () => void }) {
  return failed ? <><span role="alert">{t('timeline.tool.inputFailed')}</span>
    <Button className="btn btn-quiet" onClick={retry}>{t('timeline.tool.inputRetry')}</Button></>
    : <span className="rm-skel" role="status" aria-label={t('timeline.tool.inputLoading')} />;
}

export type ToolInputDetail =
  | { kind: 'diff'; changes: [string, string][]; folded?: boolean }
  | { kind: 'prompt'; text: string }
  | { kind: 'command'; text: string; lines: number }
  | { kind: 'todos'; items: { status?: string; content?: string }[] };

export function ToolInputDetails({ detail }: { detail: ToolInputDetail }) {
  switch (detail.kind) {
    case 'diff':
      return detail.changes.map(([before, after], index) => {
        const content = <ToolDiff key={index} before={before} after={after} />;
        if (!detail.folded) return content;
        const { del, add } = diffLines(before, after);
        return <details key={index} className="tc-fold"><summary>{index + 1}. {t('timeline.tool.diff', {
          del: fmt.number(del.length), add: fmt.number(add.length),
        })}</summary><div className="tc-fold-body">{content}</div></details>;
      });
    case 'prompt':
      return <details className="tc-fold"><summary>{t('timeline.tool.prompt')}</summary>
        <ToolCode className="tc-fold-body" language="md" text={clip(detail.text, 8000)} />
      </details>;
    case 'command':
      return <div className="tc-sec">
        <div className="tc-section-label">{t('timeline.tool.fullCommand', { count: detail.lines, n: fmt.number(detail.lines) })}</div>
        <ToolCode className="tc-sec-body" language="bash" text={clip(detail.text, 8000)} />
      </div>;
    case 'todos': {
      const marks = new Map([['completed', '✓'], ['in_progress', '▸'], ['pending', '・']]);
      return <details className="tc-fold"><summary>{t('timeline.tool.todoItems', { n: fmt.number(detail.items.length) })}</summary>
        <div className="tc-fold-body"><div className="tc-todo">{detail.items.slice(0, 50).map((item, index) => {
          const status = item?.status ?? '';
          return <div key={index} className={`tc-todo-item tc-todo-${marks.has(status) ? status : 'other'}`}>
            <span className="tc-todo-mark">{marks.get(status) ?? '・'}</span><span>{String(item?.content ?? '')}</span>
          </div>;
        })}</div></div>
      </details>;
    }
  }
}

export function ToolResultFiles({ files }: { files: { full: string; short: string; path?: string; line?: number }[] }) {
  const more = files.length - 40;
  return <>
    {files.slice(0, 40).map((file, index) => <li key={index}>{file.path
      ? <a className="tc-main tc-code file-link tc-file" href={`/local-file?path=${encodeURIComponent(file.path)}`}
        data-file-path={file.path} data-file-line={file.line || undefined} title={file.full}>{file.short}</a>
      : <code className="tc-code tc-main" title={file.full}>{file.short || t('timeline.tool.noPath')}</code>}</li>)}
    {more > 0 && <li className="tc-diff-more">{t('timeline.tool.diffMore', { count: more, n: fmt.number(more) })}</li>}
  </>;
}

export function ToolResultImage({ src, caption, path, mediaHost }: { src: string; caption?: string; path?: string; mediaHost?: string | null }) {
  const html = path ? whereHtml(path) : '';
  // ほかのホストの会話の /local-file の画像は、その会話のホストから読む（手元は src のまま。web/host-media.mjs）
  const hosted = useHostMediaSrc(src, { hostId: mediaHost ?? null });
  return <><img src={hosted.src} alt={caption || t('timeline.result.generatedImage')} loading="lazy" data-file-path={path} />
    {path && <div ref={node => { if (node) mountRenderedMarkdown(node, html); }} />}</>;
}

// The two tab panes sit in the same place; a switch fades the old one out, then the new one in.
function ToolPanes({ selected, output, input }: { selected: 'main' | 'input'; output?: ReactNode; input?: ReactNode }) {
  const [main, inputPane] = useExchangeMotion<HTMLDivElement, HTMLDivElement>(selected === 'main');
  return <>
    <div ref={main} className={selected === 'main' ? 'tc-pane tc-pane-main on' : 'tc-pane tc-pane-main'}>{output}</div>
    <div ref={inputPane} className={selected === 'input' ? 'tc-pane tc-pane-input on' : 'tc-pane tc-pane-input'}>{input}</div>
  </>;
}

export function ToolLog({ id, tool, compact, computer, open, toggle, headline, summary, output, input,
  tabLabel, inputTabIcon, selected = 'main', select, timing, approval, delegation, lazyInput, requestInput }: {
  id?: string; tool: string; compact?: boolean; computer?: boolean; open: boolean; toggle: (open: boolean) => void;
  headline: ReactNode; summary?: ReactNode; output?: ReactNode; input?: ReactNode; tabLabel?: ReactNode; inputTabIcon?: ReactNode;
  selected?: 'main' | 'input'; select?: (id: 'main' | 'input') => void;
  timing?: ReactNode; approval?: ReactNode; delegation?: ReactNode;
  lazyInput?: 'loading' | 'failed'; requestInput?: () => void;
}) {
  const details = useShownMotion<HTMLDetailsElement>(approval == null);
  return <div className={['tc', compact && 'tc-compact', computer && 'tc-computer',
    lazyInput === 'loading' && 'tc-lazy-loading'].filter(Boolean).join(' ')}
    data-tool={tool} data-id={id}>
    <details ref={details} className="tc-fold tc-details" open={open} onToggle={event => {
      if (event.currentTarget.open !== open) toggle(event.currentTarget.open);
    }}>
      <summary className="tc-head"><span className="tc-line">{headline}</span>{summary}{delegation}</summary>
      <div className="tc-details-body">
        {lazyInput === 'loading' && <div className="tc-lazy-note" role="status" aria-label={t('timeline.tool.inputLoading')}><span className="rm-skel" aria-hidden="true" /></div>}
        {lazyInput === 'failed' && <div className="tc-lazy-note" role="alert">
          <span>{t('timeline.tool.inputFailed')}</span>
          <Button className="btn btn-quiet" onClick={requestInput}>{t('timeline.tool.inputRetry')}</Button>
        </div>}
        {tabLabel !== undefined && select ? <Tabs label={t('timeline.tool.content')}
          items={[{ id: 'main', label: tabLabel }, { id: 'input', label: <>{inputTabIcon}{t('timeline.tool.tab.input')}</> }]}
          selected={selected} onSelect={id => select(id === 'input' ? 'input' : 'main')}
          className="seg tc-tabs">
          <ToolPanes selected={selected} output={output} input={input} />
        </Tabs> : <div className="tc-pane tc-pane-main on">{output}</div>}
      </div>
    </details>
    <div className="tc-when-pop">{timing}</div>
    {approval}
  </div>;
}
