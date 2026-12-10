import { Fragment } from 'react';
import { Button } from '../components/Button';
import { Radio } from '../components/Input';
import { MarkdownContent } from '../components/MarkdownContent';
import { RunningMark } from '../components/RunningMark';
import { Switch } from '../components/Switch';
import { useShownMotion } from '../components/useShownMotion';
import { ContextState, type ContextStatus } from './ContextFindings';
import { type SideToolsTranslation } from './translations';

type Choice = { id: string; summary: string; open: boolean; toggle: () => void; label: string; nextTurn: string;
  options: { path: string; label: string; folder: string; selected: boolean; disabled: boolean; select: () => void }[] };
type Action = { label: string; run: () => void; className?: string };
type Row = { mark?: string; name: string; description: string; on?: boolean; amount?: string; choice?: Choice;
  path?: string; edit?: { label: string; title: string; run: () => void }; dot?: string; dim?: boolean; plainName?: boolean;
  detail?: { lead?: string; className?: string; url?: string; link?: string }; extra?: string; action?: Action;
  toggle?: { checked: boolean; label: string; busy: boolean; saving?: string; change: () => void };
  lock?: (host: HTMLDivElement | null) => void; trailingLock?: (host: HTMLDivElement | null) => void };
type Group = { label: string; rows: Row[] };
type Fold = { label: string; groups?: Group[]; rows?: Row[]; markdown?: string };
type Section = { title: string; owner: string; managed: boolean; hint?: string; status?: ContextStatus | null;
  groups?: Group[]; rows?: Row[]; fold?: Fold; folds?: Fold[]; followingGroups?: Group[];
  lead?: string; warnings?: string[]; note?: string; add?: { label: string; run: () => void };
  connectors?: { title: string; state?: string; note?: string; action?: Action; rows?: Row[]; foot?: string; link?: Action };
  notice?: string;
  settings?: () => void };

function DefinitionChoice({ choice, translate: t }: { choice: Choice; translate: SideToolsTranslation }) {
  const options = useShownMotion<HTMLDivElement>(choice.open);
  return <>
    <div className="ln"><span>{choice.summary}</span>
      <Button className="btn" id={choice.id + '-change'} aria-expanded={choice.open} aria-controls={choice.id} onClick={choice.toggle}>{t('mcp.change')}</Button>
    </div>
    {choice.nextTurn && <div className="p">{choice.nextTurn}</div>}
    <div className="cx-choice" id={choice.id} ref={options} role="radiogroup" aria-label={choice.label}>
      {choice.options.map(option => <label key={option.path}>
        <Radio name={choice.id + '-pick'} checked={option.selected} disabled={option.disabled} onChange={option.select} />
        <span>{option.label}</span><span className="cx-mono">{option.folder}</span>
      </label>)}
    </div>
  </>;
}

function InstructionRows({ rows = [], groups = [], translate }: { rows?: Row[]; groups?: Group[]; translate: SideToolsTranslation }) {
  return <>{rows.map((row, index) => <div className={row.dim ? 'scx-item off' : 'scx-item'} key={index}>
    <span className={row.mark ? `mark${row.on ? ' on' : ''}` : `cx-dot ${row.dot ?? 'off'}`} aria-hidden="true">{row.mark}</span>
    <div className="t"><div className={row.plainName ? undefined : 'nm'}>{row.name}</div>
      {(row.description || row.detail) && <div className="p">
        {row.detail?.lead && <span className={row.detail.className}>{row.detail.lead}</span>}{row.description}
        {row.detail?.url && <a className="cx-link" href={row.detail.url} target="_blank" rel="noreferrer">{row.detail.link}</a>}
      </div>}
      {row.extra && <div className="p">{row.extra}</div>}
      {row.choice && <DefinitionChoice choice={row.choice} translate={translate} />}
      {row.path && <div className="p cx-mono">{row.path}</div>}
      {row.edit && <div className="acts"><Button className="btn" aria-label={row.edit.title} onClick={row.edit.run}>{row.edit.label}</Button></div>}
      {(row.action || row.toggle || row.lock) && <div className="acts">
        {row.action && <Button className={row.action.className} onClick={row.action.run}>{row.action.label}</Button>}
        {row.lock && <div ref={row.lock} style={{ display: 'contents' }} />}
        {row.toggle && <Switch checked={row.toggle.checked} aria-label={row.toggle.label} disabled={row.toggle.busy} onClick={row.toggle.change} />}
        {row.toggle?.saving && <span className="pending-label"><RunningMark />{row.toggle.saving}</span>}
      </div>}
    </div>
    {row.amount && <span className="scx-tok">{row.amount}</span>}
    {row.trailingLock && <div className="acts" ref={row.trailingLock} />}
  </div>)}{groups.map(group => <Fragment key={group.label}>
    <p className="scx-grp">{group.label}</p><InstructionRows rows={group.rows} translate={translate} />
  </Fragment>)}</>;
}

export function ContextInstructions({ sections, translate: t }: { sections: Section[]; translate: SideToolsTranslation }) {
  return sections.map(section => <section className="scx-kind" key={section.title}>
    <div className="cx-khead"><h4>{section.title}</h4><span className={`scx-who${section.managed ? ' ply' : ''}`}>{section.owner}</span></div>
    {section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {section.status && <ContextState status={section.status} translate={t} />}
    {section.lead && <p className="cx-sub">{section.lead}</p>}
    {section.warnings?.map((warning, index) => <p className="cx-strong" key={index}>{warning}</p>)}
    <InstructionRows rows={section.rows} groups={section.groups} translate={t} />
    {!section.status && section.hint && <p className="cx-sub">{section.hint}</p>}
    {(section.folds ?? (section.fold ? [section.fold] : [])).map((fold, index) => <details className="cx-fold" key={index}><summary>{fold.label}</summary>
      <InstructionRows rows={fold.rows} groups={fold.groups} translate={t} />
      {fold.markdown && <MarkdownContent className="scx-added" source={fold.markdown} translate={t} />}
    </details>)}
    <InstructionRows groups={section.followingGroups} translate={t} />
    {section.note && <p className="cx-sub">{section.note}</p>}
    {section.add && <p className="cx-sub"><Button className="cx-link" onClick={section.add.run}>{section.add.label}</Button></p>}
    {section.connectors && <>
      <p className="scx-grp">{section.connectors.title}</p>
      {section.connectors.state && <div className="scx-state" role="status">
        <span>{section.connectors.state}</span>
        {section.connectors.action && <Button className={section.connectors.action.className} onClick={section.connectors.action.run}>{section.connectors.action.label}</Button>}
      </div>}
      {section.connectors.note && <p className="cx-sub">{section.connectors.note}</p>}
      <InstructionRows rows={section.connectors.rows} translate={t} />
      {section.connectors.link && <p className="scx-cx-foot">{section.connectors.foot}
        <Button className="cx-link" onClick={section.connectors.link.run}>{section.connectors.link.label}</Button>
      </p>}
    </>}
    {section.notice && <p className="cx-strong">{section.notice}</p>}
    {section.settings && <p className="cx-sub"><Button className="cx-link" onClick={section.settings}>{t('sessionContext.added.settings')}</Button></p>}
  </section>);
}
