import { Fragment } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { MarkdownContent } from '../components/MarkdownContent';
import { ContextState, type ContextStatus } from './ContextFindings';
import { type SideToolsTranslation } from './translations';

type Choice = { id: string; summary: string; open: boolean; toggle: () => void; label: string; nextTurn: string;
  options: { path: string; label: string; folder: string; selected: boolean; disabled: boolean; select: () => void }[] };
type Row = { mark: string; name: string; description: string; on?: boolean; amount?: string; choice?: Choice };
type Group = { label: string; rows: Row[] };
type Fold = { label: string; groups?: Group[]; rows?: Row[]; markdown?: string };
type Section = { title: string; owner: string; managed: boolean; hint?: string; status?: ContextStatus | null;
  groups?: Group[]; rows?: Row[]; fold?: Fold; folds?: Fold[];
  settings?: () => void };

function DefinitionChoice({ choice, translate: t }: { choice: Choice; translate: SideToolsTranslation }) {
  return <>
    <div className="ln"><span>{choice.summary}</span>
      <Button className="btn" id={choice.id + '-change'} aria-expanded={choice.open} aria-controls={choice.id} onClick={choice.toggle}>{t('mcp.change')}</Button>
    </div>
    {choice.nextTurn && <div className="p">{choice.nextTurn}</div>}
    <div className="cx-choice" id={choice.id} hidden={!choice.open} role="radiogroup" aria-label={choice.label}>
      {choice.options.map(option => <label key={option.path}>
        <Input type="radio" name={choice.id + '-pick'} checked={option.selected} disabled={option.disabled} onChange={option.select} />
        <span>{option.label}</span><span className="cx-mono">{option.folder}</span>
      </label>)}
    </div>
  </>;
}

function InstructionRows({ rows = [], groups = [], translate }: { rows?: Row[]; groups?: Group[]; translate: SideToolsTranslation }) {
  return <>{rows.map((row, index) => <div className="scx-item" key={index}>
    <span className={`mark${row.on ? ' on' : ''}`} aria-hidden="true">{row.mark}</span>
    <div className="t"><div className="nm">{row.name}</div>{row.description && <div className="p">{row.description}</div>}
      {row.choice && <DefinitionChoice choice={row.choice} translate={translate} />}
    </div>
    {row.amount && <span className="scx-tok">{row.amount}</span>}
  </div>)}{groups.map(group => <Fragment key={group.label}>
    <p className="scx-grp">{group.label}</p><InstructionRows rows={group.rows} translate={translate} />
  </Fragment>)}</>;
}

export function ContextInstructions({ sections, translate: t }: { sections: Section[]; translate: SideToolsTranslation }) {
  return sections.map(section => <section className="scx-kind" key={section.title}>
    <div className="cx-khead"><h4>{section.title}</h4><span className={`scx-who${section.managed ? ' ply' : ''}`}>{section.owner}</span></div>
    {section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {section.status && <ContextState status={section.status} translate={t} />}
    <InstructionRows rows={section.rows} groups={section.groups} translate={t} />
    {!section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {(section.folds ?? (section.fold ? [section.fold] : [])).map((fold, index) => <details className="cx-fold" key={index}><summary>{fold.label}</summary>
      <InstructionRows rows={fold.rows} groups={fold.groups} translate={t} />
      {fold.markdown && <MarkdownContent className="scx-added" source={fold.markdown} translate={t} />}
    </details>)}
    {section.settings && <p className="cx-sub"><Button className="cx-link" onClick={section.settings}>{t('sessionContext.added.settings')}</Button></p>}
  </section>);
}
