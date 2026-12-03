import { Fragment } from 'react';
import { Button } from '../components/Button';
import { MarkdownContent } from '../components/MarkdownContent';
import { ContextState, type ContextStatus } from './ContextFindings';
import { type SideToolsTranslation } from './translations';

type Row = { mark: string; name: string; description: string; on?: boolean; amount?: string };
type Group = { label: string; rows: Row[] };
type Section = { title: string; owner: string; managed: boolean; hint?: string; status?: ContextStatus | null;
  groups?: Group[]; rows?: Row[]; fold?: { label: string; groups?: Group[]; rows?: Row[]; markdown?: string };
  settings?: () => void };

function InstructionRows({ rows = [], groups = [] }: { rows?: Row[]; groups?: Group[] }) {
  return <>{rows.map((row, index) => <div className="scx-item" key={index}>
    <span className={`mark${row.on ? ' on' : ''}`} aria-hidden="true">{row.mark}</span>
    <div className="t"><div className="nm">{row.name}</div>{row.description && <div className="p">{row.description}</div>}</div>
    {row.amount && <span className="scx-tok">{row.amount}</span>}
  </div>)}{groups.map(group => <Fragment key={group.label}>
    <p className="scx-grp">{group.label}</p><InstructionRows rows={group.rows} />
  </Fragment>)}</>;
}

export function ContextInstructions({ sections, translate: t }: { sections: Section[]; translate: SideToolsTranslation }) {
  return sections.map(section => <section className="scx-kind" key={section.title}>
    <div className="cx-khead"><h4>{section.title}</h4><span className={`scx-who${section.managed ? ' ply' : ''}`}>{section.owner}</span></div>
    {section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {section.status && <ContextState status={section.status} translate={t} />}
    <InstructionRows rows={section.rows} groups={section.groups} />
    {!section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {section.fold && <details className="cx-fold"><summary>{section.fold.label}</summary>
      <InstructionRows rows={section.fold.rows} groups={section.fold.groups} />
      {section.fold.markdown && <MarkdownContent className="scx-added" source={section.fold.markdown} translate={t} />}
    </details>}
    {section.settings && <p className="cx-sub"><Button className="cx-link" onClick={section.settings}>{t('sessionContext.added.settings')}</Button></p>}
  </section>);
}
