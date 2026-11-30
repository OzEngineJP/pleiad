import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { SurfaceRoot as Root } from '../components/MessageOverlays';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Popover } from '../components/Popover';

type Result = { confirm?: Record<string, string>; task?: unknown };
type Choice = { id: string; name: string; detail: string; icon: HTMLElement };
type Translate = (key: string, options?: Record<string, string>) => string;
type Retry = {
  t: Translate;
  choices: Choice[];
  running: boolean;
  run: (args: { candidate: string; stop?: boolean; approved?: boolean }) => Promise<Result>;
  close: (result?: Result) => void;
};
// i18n-dynamic: routing.retry.none
export function RoutingIcon({ node }: { node: HTMLElement }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    host.current?.append(node);
    return () => node.remove();
  }, [node]);
  return <span className="support-host" ref={host} />;
}

function RetryForm({ t, choices, running, run, close, initialFocus }: Retry & { initialFocus: RefObject<HTMLElement | null> }) {
  const name = useId();
  const [chosen, choose] = useState(0);
  const [confirm, setConfirm] = useState<{ text: string; stop: boolean }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const action = useRef<HTMLButtonElement>(null);
  const needsFocus = useRef(false);
  useLayoutEffect(() => {
    if (!pending && needsFocus.current) { needsFocus.current = false; action.current?.focus(); }
  }, [pending]);
  async function submit(stop: boolean) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const result = await run({ candidate: choices[chosen].id, ...(running ? { stop } : {}), ...(confirm ? { approved: true } : {}) });
      if (!result?.confirm) { close(result); return; }
      setConfirm({ text: t('routing.retry.escalation', result.confirm), stop });
    } catch (failure) {
      setError(t('routing.retry.failed', { error: failure instanceof Error ? failure.message : String(failure) }));
    }
    needsFocus.current = true;
    setPending(false);
  }
  return <>
    <div className="rt-retry-title">{t('routing.retry.title')}</div>
    {choices.length ? <div className="rt-retry-list" role="radiogroup" aria-label={t('routing.retry.title')}>
      {choices.map(({ id, name: title, detail, icon }, index) => <label className="rt-option" key={id}>
        <Input type="radio" name={name} value={id} checked={index === chosen} disabled={pending}
          ref={index === 0 ? node => { initialFocus.current = node; } : undefined}
          onChange={() => { choose(index); setConfirm(undefined); }} />
        <span className="rt-option-text"><span className="rt-option-name"><RoutingIcon node={icon} /><span>{title}</span></span>
          <small>{detail}</small></span>
      </label>)}
    </div> : <p className="rt-retry-empty">{t('routing.retry.none')}</p>}
    {!!choices.length && running && <p className="rt-retry-running">{t('routing.retry.running')}</p>}
    {confirm && <p className="rt-retry-warn">⚠ {confirm.text}</p>}
    <div className="rt-retry-actions">
      {!!choices.length && <Button className="btn-primary" ref={action} disabled={pending}
        onClick={() => void submit(confirm?.stop ?? running)}>
        {confirm ? t('routing.retry.approve') : running
          ? t('routing.retry.stopAndRun', { name: choices[chosen].name }) : t('routing.retry.run', { name: choices[chosen].name })}
      </Button>}
      {!!choices.length && running && !confirm && <Button disabled={pending} onClick={() => void submit(false)}>{t('routing.retry.keepAndRun')}</Button>}
      <Button disabled={pending} ref={!choices.length ? node => { initialFocus.current = node; } : undefined}
        onClick={() => close()}>{t('routing.retry.cancel')}</Button>
    </div>
    <p className="rt-retry-note" role="status">{error}</p>
  </>;
}

export function openRoutingRetry(root: Root, button: HTMLButtonElement, options: Retry) {
  let disposed = false;
  const close: Retry['close'] = result => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    root.unmount();
    options.close(result);
  };
  const observer = new MutationObserver(() => { if (!button.isConnected || !button.getClientRects().length) close(); });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
  const { left, bottom } = button.getBoundingClientRect();
  const dialog = button.closest<HTMLDialogElement>('dialog[open]');
  const initialFocus: RefObject<HTMLElement | null> = { current: null };
  flushSync(() => root.render(<Popover className="pop rt-retry" role="dialog" label={options.t('routing.retry.title')}
    anchor={{ x: left, y: bottom + 4 }} container={dialog} opener={button} initialFocus={initialFocus} onClose={() => close()}>
    <RetryForm {...options} close={close} initialFocus={initialFocus} />
  </Popover>));
  return close;
}

type Candidate = { index: number; used: boolean; name: string; state: string; icon: HTMLElement; usage?: HTMLElement; notes: string[] };
type Retried = { id: string; icon: HTMLElement; name: string; state: string; open: () => void };
type RoutingFailure = {
  groups: { id: string; title: string; description: string; action?: { label: string; run: () => void } | null }[];
  candidates: { id: string; tier: string; name: string; reason: string; accounts: string[] }[];
  title: string;
  empty: string;
};

export function mountRoutingFailure(root: Root) {
  return ({ groups, candidates, title, empty }: RoutingFailure) => root.render(<>
    <ul className="tc-why">
      {groups.map(({ id, title, description, action }) => <li key={id}>
        <b>{title}</b><span className="n">{description}</span>
        {action && <Button className="btn link" onClick={event => { event.stopPropagation(); action.run(); }}>{action.label}</Button>}
      </li>)}
      {empty && <li className="n">{empty}</li>}
    </ul>
    {!!candidates.length && <details className="tc-fold tc-cands-fold">
      <summary>{title}</summary>
      <ul className="tc-cands">{candidates.map((item, index) => <li key={`${item.id}:${index}`} title={item.id}>
        <span className="tier">{item.tier}</span><span className="nm">{item.name}</span><span className="rs">{item.reason}</span>
        {item.accounts.map((line, index) => <small key={index} className="n">{line}</small>)}
      </li>)}</ul>
    </details>}
  </>);
}

export function showRoutingCandidates(root: Root, candidates: Candidate[]) {
  root.render(candidates.map(item => <div key={item.index} className={`rt-cand${item.used ? ' used' : ''}`}>
    <div className="rt-cand-head"><span className="rt-n">{item.index}</span><RoutingIcon node={item.icon} />
      <b>{item.name}</b><span className={`rt-state${item.used ? ' used' : ''}`}>{item.state}</span></div>
    {item.usage && <RoutingIcon node={item.usage} />}
    {item.notes.map((line, index) => <small key={index} className="rt-note">{line}</small>)}
  </div>));
}

const retriedRoots = new WeakMap<HTMLElement, Root>();
function RetryEntry({ label, toggle }: { label: string; toggle: (button: HTMLButtonElement) => Promise<string | undefined> }) {
  const [error, setError] = useState('');
  return <>
    <Button className="btn rt-retry-open" aria-haspopup="dialog" aria-expanded={false} onClick={async event => {
      setError(await toggle(event.currentTarget) ?? '');
    }}>{label}</Button>
    {error && <p className="rt-retry-note rt-retry-fail" role="status">{error}</p>}
  </>;
}

export function mountRetryEntry(root: Root, label: string, toggle: (button: HTMLButtonElement) => Promise<string | undefined>) {
  root.render(<RetryEntry label={label} toggle={toggle} />);
}

export function showRetriedTasks(createRoot: (host: HTMLElement) => Root, host: HTMLElement, retries: Retried[], t: Translate) {
  let root = retriedRoots.get(host);
  if (!root) { root = createRoot(host); retriedRoots.set(host, root); }
  root.render(retries.map(item => <div key={item.id} className="rt-retried-row">
    <span className="rt-retried-label">{t('routing.detail.retried')}</span><RoutingIcon node={item.icon} />
    <span className="rt-retried-model">{item.name}</span><span className="rt-retried-state">{item.state}</span>
    <Button className="btn" onClick={item.open}>{t('dialog.work.open')}</Button>
  </div>));
}
