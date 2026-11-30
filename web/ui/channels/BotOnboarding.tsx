import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Input, Textarea } from '../components/Input';

type Draft = { step: number; name: string; color: number; persona: string };
type Screen = {
  draft: Draft; busy: boolean; error: string; focus: boolean;
  go: (step: number) => void; create: () => void; pick: (color: number) => void;
  icon: (slot: HTMLElement, color: number, className: string, size: number) => void;
  labels: {
    title: string; name: string; namePlaceholder: string; color: string; colors: string[];
    persona: string; personaPlaceholder: string; back: string; next: string; create: string;
  };
};

function BotFace({ color, className, icon }: Pick<Screen, 'icon'> & { color: number; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    icon(ref.current!, color, className, 32);
  }, [color, className, icon]);
  return <span ref={ref} />;
}

function BotOnboarding({ draft, focus, busy, error, labels, icon, go, create, pick }: Screen) {
  const [name, setName] = useState(draft.name);
  const focusControl = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (focus) focusControl.current?.focus();
  }, [focus, draft.step]);
  return <>
    <div className="bp-ob-face"><BotFace color={draft.color} icon={icon} className="bp-ob-av" /></div>
    <h3 className="bp-ob-t">{labels.title}</h3>
    <div className="bp-ob-dots" aria-hidden="true">
      {[1, 2, 3].map(number => <i key={number} className={number === draft.step ? 'on' : undefined} />)}
    </div>
    <div className="bp-ob-step">
      {draft.step === 1 ? <>
        <label className="bp-ob-l" htmlFor="botObName">{labels.name}</label>
        <Input ref={node => { if (node) focusControl.current = node; }} className="bp-ob-in" id="botObName" type="text" maxLength={64} autoComplete="off"
          spellCheck={false} placeholder={labels.namePlaceholder} value={name}
          onChange={event => { draft.name = event.currentTarget.value; setName(draft.name); }}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent) || event.key !== 'Enter') return;
            event.preventDefault();
            if (name.trim()) go(2);
          }} />
      </> : draft.step === 2 ? <>
        <span className="bp-ob-l">{labels.color}</span>
        <div className="bp-swatches" role="group" aria-label={labels.color}>
          {labels.colors.map((label, index) => <Button key={label} className="bp-swatch" data-color={index + 1}
            ref={node => { if (node && index + 1 === draft.color) focusControl.current = node; }}
            title={label} aria-label={label} aria-pressed={index + 1 === draft.color} onClick={() => pick(index + 1)}>
            <BotFace color={index + 1} icon={icon} className="bp-swatch-face" />
          </Button>)}
        </div>
      </> : <>
        <label className="bp-ob-l" htmlFor="botObPersona">{labels.persona}</label>
        <Textarea ref={node => { if (node) focusControl.current = node; }} className="bp-ob-in bp-ob-persona" id="botObPersona" rows={4} maxLength={6000}
          spellCheck={false} placeholder={labels.personaPlaceholder} defaultValue={draft.persona}
          onChange={event => { draft.persona = event.currentTarget.value; }} />
      </>}
      <div className="bp-ob-actions">
        {draft.step > 1 && <Button className="btn" onClick={() => go(draft.step - 1)}>{labels.back}</Button>}
        {draft.step < 3
          ? <Button className="btn btn-primary" disabled={draft.step === 1 && !name.trim()}
              onClick={() => go(draft.step + 1)}>{labels.next}</Button>
          : <Button className="btn btn-primary bp-create" disabled={busy} onClick={create}>{labels.create}</Button>}
      </div>
    </div>
    <p className="bp-err" role="alert" hidden={!error}>{error}</p>
  </>;
}

export function createBotOnboarding(createRoot: MountRoot, element: HTMLElement) {
  const root = createRoot(element);
  let previous: Draft | undefined;
  let revision = 0;
  return (props: Screen) => {
    if (props.draft !== previous) revision++;
    previous = props.draft;
    flushSync(() => root.render(<BotOnboarding key={revision} {...props} />));
  };
}
