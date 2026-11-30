import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Input, Textarea } from '../components/Input';
import { isComposingKey } from '../../keyboard.mjs';

type Labels = {
  title: string; cancel: string; save: string; tryRun: string;
  name: string; namePlaceholder: string; state: string; trigger: string; who: string;
  prompt: string; promptPlaceholder: string; mode: string; timeout: string;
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

export function openRoutineDialog(createRoot: MountRoot, labels: Labels, isNew: boolean, clockPath: string, closePath: string, actions: Actions) {
  const root = createRoot(document.createDocumentFragment());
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
  return { dialog, form: mountedForm, close: () => root.unmount() };
}
