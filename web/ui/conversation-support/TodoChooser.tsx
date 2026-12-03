import { Fragment, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { Input, Select } from '../components/Input';
import type { SurfaceRoot } from '../components/MessageOverlays';

type Choice = {
  key: string; name: string; detail?: string; arrow?: boolean; current?: boolean;
  pick: () => void; remove?: () => void; removeLabel?: string;
};
type Notice = { text: string; actionLabel?: string; onAction?: () => void };
type Form = {
  nameLabel: string; submitLabel: string; maxLength: number;
  targets?: { name: string }[]; targetLabel?: string; chooseLabel?: string;
  cancelLabel?: string; cancel?: () => void;
  submit: (name: string, target: number) => Promise<string | undefined>;
};
type Content = { kind: 'notice'; notice: Notice } | { kind: 'form'; form: Form }
  | { kind: 'search'; searchLabel: string; noMatches: string; choices: Choice[] }
  | { kind: 'choices'; choices: Choice[]; rows?: boolean; recent?: Choice[]; recentLabel?: string };
type Picker = {
  panelId: string; epoch: number; title: string; backLabel?: string; back: () => void;
  closeLabel: string; close: () => void; content: Content;
};

function ChoiceButton({ choice, recent = false, register }: {
  choice: Choice; recent?: boolean; register?: (node: HTMLButtonElement | null) => void;
}) {
  return <Button className="td-tab-option" ref={register} aria-current={choice.current ? 'true' : undefined}
    data-recent-key={recent ? choice.key : undefined} onClick={choice.pick}>
    <span className="td-tab-option-text">{choice.name}{choice.detail && <small>{choice.detail}</small>}</span>
    {choice.arrow && <span className="td-tab-chevron">
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
    </span>}
  </Button>;
}

function Search({ content }: { content: Extract<Content, { kind: 'search' }> }) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLocaleLowerCase();
  const matches = content.choices.filter(choice => `${choice.name} ${choice.detail ?? ''}`.toLocaleLowerCase().includes(term));
  return <>
    <Input className="field td-tab-search" type="search" placeholder={content.searchLabel} aria-label={content.searchLabel}
      value={search} onChange={event => setSearch(event.currentTarget.value)} />
    <div>{matches.length ? matches.map(choice => <ChoiceButton key={choice.key} choice={choice} />)
      : <p className="td-tab-state" role="status">{content.noMatches}</p>}</div>
  </>;
}

function CreateForm({ form, focusField }: { form: Form; focusField: (node: HTMLElement | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const selectTarget = (form.targets?.length ?? 0) > 1;
  const button = <Button type="submit" className={form.cancel ? 'btn btn-primary' : 'td-tab-action'} disabled={saving}>{form.submitLabel}</Button>;

  return <>
    <form className="td-tab-form" onSubmit={async event => {
      event.preventDefault();
      const name = input.current?.value.trim();
      const target = select.current ? Number(select.current.value) : 0;
      if (!name || busy.current) return;
      busy.current = true;
      setSaving(true);
      setError('');
      try {
        const message = await form.submit(name, target);
        if (message) setError(message);
      } finally {
        busy.current = false;
        const field = input.current;
        setSaving(false);
        if (field && field.ownerDocument.activeElement === field.ownerDocument.body) field.focus({ preventScroll: true });
      }
    }}>
      {selectTarget && <label>{form.targetLabel}
        <Select className="field" required disabled={saving} defaultValue="" ref={node => {
          select.current = node;
          focusField(node);
        }}>
          <option disabled value="">{form.chooseLabel}</option>
          {form.targets?.map((target, index) => <option key={index} value={index}>{target.name}</option>)}
        </Select>
      </label>}
      <label>{form.nameLabel}<Input className="field" required autoComplete="off" maxLength={form.maxLength}
        readOnly={saving} ref={node => { input.current = node; if (!selectTarget) focusField(node); }} /></label>
      {form.cancel ? <div className="td-tab-form-actions">
        <Button className="btn" onClick={form.cancel}>{form.cancelLabel}</Button>{button}
      </div> : button}
    </form>
    <p className="td-tab-state" role="status">{error}</p>
  </>;
}

export function mountTodoChooser(root: SurfaceRoot) {
  const choices = new Map<string, HTMLElement>();
  let heading: HTMLElement | null = null;
  let field: HTMLElement | null = null;
  return {
    show(picker: Picker | null) {
      flushSync(() => root.render(picker && <Fragment key={picker.epoch}>
        <div className="td-tab-pickerhead">
          {picker.backLabel && <Button className="td-tab-tool" aria-label={picker.backLabel} onClick={picker.back}>‹</Button>}
          <h3 id={picker.panelId + '-chooser-title'} tabIndex={-1} ref={node => { heading = node; }}>{picker.title}</h3>
          <Button className="td-tab-tool" aria-label={picker.closeLabel} onClick={picker.close}>×</Button>
        </div>
        <div className="td-tab-options">
          {picker.content.kind === 'notice' && <>
            <p className="td-tab-state" role="status">{picker.content.notice.text}</p>
            {picker.content.notice.actionLabel && <Button className="td-tab-action"
              onClick={picker.content.notice.onAction}>{picker.content.notice.actionLabel}</Button>}
          </>}
          {picker.content.kind === 'form' && <CreateForm form={picker.content.form} focusField={node => { field = node; }} />}
          {picker.content.kind === 'search' && <Search content={picker.content} />}
          {picker.content.kind === 'choices' && <>
            {picker.content.recent && <div className="td-tab-recents">
              {picker.content.recent.length > 0 && <h4>{picker.content.recentLabel}</h4>}
              {picker.content.recent.map(choice => <ChoiceButton key={choice.key} choice={choice} recent register={node => {
                if (node) choices.set(choice.key, node); else choices.delete(choice.key);
              }} />)}
            </div>}
            {picker.content.rows ? picker.content.choices.map(choice => <div key={choice.key} className="td-tab-option-row">
              <ChoiceButton choice={choice} register={node => {
                if (node) choices.set(choice.key, node); else choices.delete(choice.key);
              }} />
              {choice.remove && <Button className="td-tab-close" title={choice.removeLabel} aria-label={choice.removeLabel}
                onClick={choice.remove}>×</Button>}
            </div>) : picker.content.choices.map(choice => <ChoiceButton key={choice.key} choice={choice} />)}
          </>}
        </div>
      </Fragment>));
    },
    heading: () => heading,
    focusHeading() { heading?.focus({ preventScroll: true }); },
    focusField() { field?.focus({ preventScroll: true }); },
    focusChoice(key?: string, fallback?: string) {
      (choices.get(key ?? '') ?? choices.get(fallback ?? '') ?? heading)?.focus({ preventScroll: true });
    },
  };
}
