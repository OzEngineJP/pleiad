import { useCallback, type ReactNode } from 'react';
import { codeBlock, mountRenderedMarkdown } from '../../render.mjs';
import { Tabs } from '../components/Tabs';
import { Button } from '../components/Button';
import { t } from './history-text';
import { diffLines } from '../../tool-change.mjs';
import { fmt } from '../../i18n.mjs';
import './tool-log.css';

const clip = (value: string, length: number) => value.length > length ? value.slice(0, length) + '…' : value;
export const toolInputEntries = (input: Record<string, unknown>) => Object.entries(input).filter(([, value]) => value != null).slice(0, 20);

export function ToolInput({ input, rawInput, result, delegated }: {
  input: Record<string, unknown>; rawInput?: Record<string, unknown>; result?: ReactNode; delegated?: boolean;
}) {
  const entries = toolInputEntries(input);
  return <div className="tc-inp">
    {!delegated && entries.length > 0 && <div className="tc-kv"><ToolInputPairs entries={entries} /></div>}
    <ToolInputJson input={rawInput ?? input} result={result} />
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

export function ToolInputJson({ input, result }: { input: unknown; result?: ReactNode }) {
  const html = codeBlock(JSON.stringify(input ?? {}, null, 2), 'json');
  const mount = useCallback((node: HTMLDivElement | null) => {
    if (node) mountRenderedMarkdown(node, html);
  }, [html]);
  return <details className="tc-fold tc-json">
    <summary>{t('timeline.tool.rawJson')}</summary>
    <div className="tc-json-body">
      <div className="tc-section-label">{t('timeline.tool.input')}</div>
      <div className="tc-input" ref={mount} />{result}
    </div>
  </details>;
}

export function ToolLog({ id, tool, compact, computer, open, toggle, headline, summary, output, input,
  tabLabel, inputTabIcon, selected = 'main', select, timing, approval, delegation, lazyInput, requestInput }: {
  id?: string; tool: string; compact?: boolean; computer?: boolean; open: boolean; toggle: (open: boolean) => void;
  headline: ReactNode; summary?: ReactNode; output?: ReactNode; input?: ReactNode; tabLabel?: ReactNode; inputTabIcon?: ReactNode;
  selected?: 'main' | 'input'; select?: (id: 'main' | 'input') => void;
  timing?: ReactNode; approval?: ReactNode; delegation?: ReactNode;
  lazyInput?: 'loading' | 'failed'; requestInput?: () => void;
}) {
  return <div className={['tc', compact && 'tc-compact', computer && 'tc-computer',
    lazyInput === 'loading' && 'tc-lazy-loading'].filter(Boolean).join(' ')}
    data-tool={tool} data-id={id}>
    <details className="tc-fold tc-details" open={open} hidden={approval != null} onToggle={event => {
      if (event.currentTarget.open !== open) toggle(event.currentTarget.open);
    }}>
      <summary className="tc-head"><span className="tc-line">{headline}</span>{summary}{delegation}</summary>
      <div className="tc-details-body">
        {lazyInput === 'loading' && <div className="tc-lazy-note" role="status">{t('timeline.tool.inputLoading')}</div>}
        {lazyInput === 'failed' && <div className="tc-lazy-note" role="alert">
          <span>{t('timeline.tool.inputFailed')}</span>
          <Button className="btn btn-quiet" onClick={requestInput}>{t('timeline.tool.inputRetry')}</Button>
        </div>}
        {tabLabel !== undefined && select ? <Tabs label={t('timeline.tool.content')}
          items={[{ id: 'main', label: tabLabel }, { id: 'input', label: <>{inputTabIcon}{t('timeline.tool.tab.input')}</> }]}
          selected={selected} onSelect={id => select(id === 'input' ? 'input' : 'main')}
          className="seg tc-tabs">
          <div className={selected === 'main' ? 'tc-pane tc-pane-main on' : 'tc-pane tc-pane-main'} hidden={selected !== 'main'}>{output}</div>
          <div className={selected === 'input' ? 'tc-pane tc-pane-input on' : 'tc-pane tc-pane-input'} hidden={selected !== 'input'}>{input}</div>
        </Tabs> : <div className="tc-pane tc-pane-main on">{output}</div>}
      </div>
    </details>
    <div className="tc-when-pop">{timing}</div>
    {approval}
  </div>;
}
