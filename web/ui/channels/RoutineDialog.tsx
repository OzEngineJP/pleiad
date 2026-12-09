import { useRef, type KeyboardEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Input, Textarea } from '../components/Input';
import { Popover } from '../components/Popover';
import { isComposingKey } from '../../keyboard.mjs';
import { RoutineTrigger } from './RoutineTrigger';

type Labels = {
  title: string; cancel: string; save: string; tryRun: string;
  name: string; namePlaceholder: string; state: string; trigger: string; who: string;
  prompt: string; promptPlaceholder: string; mode: string; timeout: string; notify: string;
};

type Actions = {
  dismiss: () => void;
  cancel: () => void;
  save: () => void;
  tryRun: () => void;
  remove: () => void;
  editName: () => void;
  editPrompt: () => void;
};

type Choice = { key: string; main: string; paintAvatar?: (slot: HTMLElement) => void; sub?: string; on: boolean; pick: () => void };
type Choices = { title: string; width: number; items: readonly Choice[]; opener: HTMLButtonElement; onClose: () => void };

function RoutineChoices({ container, title, width, items, opener, onClose }: Choices & { container: HTMLDialogElement }) {
  const selected = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const bounds = opener.getBoundingClientRect();
  const selectedIndex = Math.max(0, items.findIndex(item => item.on));
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event.nativeEvent) || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const current = items.findIndex(item => rows.current.get(item.key) === event.target);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    event.preventDefault();
    const next = items[Math.max(0, Math.min(items.length - 1, current + step))];
    if (next) rows.current.get(next.key)?.focus();
  }
  return <Popover label={title} className="pop cpop" container={container} opener={opener}
    anchor={{ x: bounds.left, y: bounds.bottom + 6 }} initialFocus={selected} onClose={onClose} onKeyDown={move}>
    <div style={{ width: `min(${width - 16}px, calc(100vw - 32px))` }}>
      <div className="chead">{title}</div>
      <div className="clistbox" role="listbox" aria-label={title}>
        {items.map(({ key, main, paintAvatar, sub, on, pick }, index) =>
          <Button key={key} className="copt" data-key={key} role="option" aria-selected={on}
            ref={node => {
              if (node) rows.current.set(key, node);
              else rows.current.delete(key);
              if (index === selectedIndex) selected.current = node;
            }}
            onClick={() => { onClose(); pick(); }}>
            <span className="tick">{on ? '✓' : ''}</span>
            <span className="cbody">
              <span className={paintAvatar ? 'main hasb' : 'main'}>
                {paintAvatar ? <><span style={{ display: 'contents' }} ref={slot => { if (slot) paintAvatar(slot); }} /><span className="txt">{main}</span></> : main}
              </span>
              {sub && <span className="sub">{sub}</span>}
            </span>
          </Button>,
        )}
      </div>
    </div>
  </Popover>;
}

export function openRoutineDialog(createRoot: MountRoot, labels: Labels, isNew: boolean, clockPath: string, closePath: string, actions: Actions) {
  const root = createRoot(document.createDocumentFragment());
  const choices = createRoot(document.createDocumentFragment());
  const trigger = createRoot(document.createDocumentFragment());
  let form: HTMLFormElement | null = null;
  const fields = [
    ['name', labels.name, <Input id="rsName" className="fin" type="text" maxLength={80}
      autoComplete="off" spellCheck={false} placeholder={labels.namePlaceholder} aria-label={labels.name}
      onInput={actions.editName} onKeyDown={event => {
        if (isComposingKey(event.nativeEvent) && event.key === 'Enter') event.preventDefault();
      }} />],
    ['state', labels.state],
    ['trigger', labels.trigger],
    ['who', labels.who],
    ['prompt', labels.prompt, <Textarea id="rsPrompt" className="fta" rows={3} maxLength={6000}
      spellCheck={false} placeholder={labels.promptPlaceholder} aria-label={labels.prompt}
      onInput={actions.editPrompt} onKeyDown={event => {
        if (isComposingKey(event.nativeEvent) || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        actions.save();
      }} />],
    ['mode', labels.mode],
    ['timeout', labels.timeout],
    ['notify', labels.notify, <><div className="row2" id="rsNotifyRow" /><p className="nt" id="rsNotifyNote" /></>],
  ] as const;
  flushSync(() => root.render(
    <Dialog label={labels.title} className="routine-sheet" dismissOutside={false} onClose={actions.dismiss}>
      <form className="rs-form" noValidate method="dialog" ref={node => { form = node; }}
        onSubmit={event => { event.preventDefault(); actions.save(); }}>
        <h3 id="rsTitle" className="rs-title">
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={clockPath} /></svg>
          {labels.title}<span className="rs-sp" />
          <Button className="btn btn-icon rs-x" title={labels.cancel} aria-label={labels.cancel} onClick={actions.cancel}>
            <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={closePath} /></svg>
          </Button>
        </h3>
        <div className="rs-body">
          {fields.map(([key, label, control]) =>
            <div className="fld" data-fld={key} key={key} hidden={isNew && key === 'state'}>
              <span className="k">{label}</span>
              <div className="v">{control}<span className="fe" role="alert" hidden /></div>
            </div>,
          )}
          <p className="rs-err" role="alert" hidden />
        </div>
        <div className="sheet-foot">
          <Button className="btn btn-quiet rs-delete" id="rsDelete" hidden={isNew} onClick={actions.remove} />
          <span className="res" id="rsTry" role="status" />
          <Button className="btn btn-quiet" id="rsTryBtn" onClick={actions.tryRun}>{labels.tryRun}</Button>
          <Button className="btn" id="rsCancel" onClick={actions.cancel}>{labels.cancel}</Button>
          <Button className="btn btn-primary" type="submit" id="rsSave">{labels.save}</Button>
        </div>
      </form>
    </Dialog>,
  ));
  const mountedForm = form!;
  const dialog = mountedForm.closest('dialog')!;
  dialog.id = 'routineSheet';
  return {
    dialog, form: mountedForm,
    choose: (props: Choices | null) => flushSync(() => choices.render(props && <RoutineChoices {...props} container={dialog} />)),
    paintTrigger: (container: HTMLElement, props: Parameters<typeof RoutineTrigger>[0]) =>
      flushSync(() => trigger.render(createPortal(<RoutineTrigger {...props} />, container))),
    close: () => { choices.unmount(); trigger.unmount(); root.unmount(); },
  };
}
