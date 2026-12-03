import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MountRoot } from '../entry';
import { mermaidImage } from '../../md-mermaid.mjs';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';

type Image = { svg: string; width: number; height: number };
type Result = Image | { reason: string };
type Labels = { diagram: string; code: string; showDiagram: string; expand: string; close: string };
type Targets = { host: HTMLElement; block: HTMLElement; actions: HTMLElement; pre: HTMLElement; copy: HTMLElement };

function DiagramDialog({ image, labels, opener, onClose }: {
  image: Image; labels: Labels; opener: HTMLButtonElement | null; onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  return <Dialog label={labels.diagram} className="md-mermaid-dialog" opener={opener}
    initialFocus={close} onClose={onClose} dismissOutside={false}>
    <div className="md-mermaid-dialog-bar">
      <Button ref={close} className="btn btn-icon" aria-label={labels.close} title={labels.close} onClick={onClose}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button>
    </div>
    <div className="md-mermaid-dialog-scroll" tabIndex={0}>
      <img className="md-mermaid-image" alt={labels.diagram} {...mermaidImage(image, 1.5)} />
    </div>
  </Dialog>;
}

function MermaidDiagram({ targets, result, labels, error }: {
  targets: Targets; result: Result; labels: Labels; error: string;
}) {
  const [sourceMode, setSourceMode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const image = 'svg' in result ? result : null;
  const available = Boolean(image);
  const showSource = !available || sourceMode;
  const { host, block, actions, pre, copy } = targets;
  useLayoutEffect(() => {
    block.classList.toggle('md-mermaid-ready', available);
    pre.hidden = copy.hidden = !showSource;
    return () => {
      block.classList.remove('md-mermaid-ready');
      pre.hidden = copy.hidden = false;
    };
  }, [block, pre, copy, available, showSource]);
  useLayoutEffect(() => { if (!available) setExpanded(false); }, [available]);

  if (!image) return createPortal(<div className="md-mermaid-error" role="status">{error}</div>, host);
  const toggle = showSource ? labels.showDiagram : labels.code;
  return <>
    {createPortal(<>
      <Button className="btn md-mermaid-switch" aria-label={toggle} title={toggle} onClick={() => setSourceMode(value => !value)}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16" /></svg>
        <span>{toggle}</span>
      </Button>
      <Button ref={expand} className="btn btn-icon md-mermaid-expand" aria-label={labels.expand} title={labels.expand} onClick={() => setExpanded(true)}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></svg>
      </Button>
    </>, actions)}
    {createPortal(<div className="md-mermaid-preview" hidden={showSource}>
      <img className="md-mermaid-image" alt={labels.diagram} {...mermaidImage(image)} />
    </div>, block)}
    {expanded && <DiagramDialog image={image} labels={labels} opener={expand.current} onClose={() => setExpanded(false)} />}
  </>;
}

export function presentMermaid(root: ReturnType<MountRoot>, targets: Targets, labels: Labels) {
  return {
    update: (result: Result, error: string) => root.render(<MermaidDiagram targets={targets} labels={labels} result={result} error={error} />),
    destroy: () => root.unmount(),
  };
}
