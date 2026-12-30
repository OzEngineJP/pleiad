import { useLayoutEffect, useRef } from 'react';
import { Button } from '../components/Button';
import { ModelLabel, type ModelParts } from './WorkList';

export type WorkDetailHeadProps = {
  title: string; request: string; command: boolean; mark: Node | null;
  model: { label: string; parts?: ModelParts; logo: Node } | null; host: Node | null;
  status: string; waiting: boolean; elapsed: string;
  backLabel: string; back: () => void; entries: HTMLElement[];
  remote: { label: string; open: () => void } | null;
  stop: { label: string; text: string; run: (button: HTMLButtonElement) => void } | null;
};

export function Nodes({ nodes }: { nodes: (Node | null)[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = ref.current!;
    const children = nodes.filter(node => node !== null);
    if (children.length !== target.childNodes.length || children.some((node, index) => target.childNodes[index] !== node)) {
      for (const previous of Array.from(target.childNodes)) {
        if (!children.includes(previous)) target.removeChild(previous);
      }
      target.append(...children);
    }
  }, [nodes]);
  return <span ref={ref} style={{ display: 'contents' }} />;
}

export function WorkDetailHead({ title, request, command, mark, model, host, status, waiting, elapsed, backLabel,
  back, entries, remote, stop }: WorkDetailHeadProps) {
  return <>
    <Button className="btn btn-icon bg-back" aria-label={backLabel} onClick={back}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
    </Button>
    <div className="bg-dt">
      <h3 className="bg-dt-title" title={request}><Nodes nodes={[mark]} /><span className={command ? 'mono' : undefined}>{title}</span></h3>
      <div className="bg-dt-meta">
        {model && <span className="bg-model"><Nodes nodes={[model.logo]} />{model.parts ? <ModelLabel parts={model.parts} /> : <span>{model.label}</span>}</span>}
        <Nodes nodes={[host]} />
        {status && <span className={waiting ? 'bg-waiting' : undefined}>{status}</span>}
        {elapsed && <span className="bg-elapsed">{elapsed}</span>}
      </div>
    </div>
    <div className="bg-dt-actions">
      <Nodes nodes={entries} />
      {remote && <Button className="btn btn-icon bg-open" title={remote.label} aria-label={remote.label} onClick={remote.open}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h10v10M19 5L6 18" /></svg>
      </Button>}
      {stop && <Button className="btn btn-quiet work-stop" aria-label={stop.label} onClick={event => stop.run(event.currentTarget)}>{stop.text}</Button>}
    </div>
  </>;
}
