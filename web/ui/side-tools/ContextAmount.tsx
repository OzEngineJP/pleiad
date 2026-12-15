import { instructionAmount } from '../../instruction-amount.mjs';
import { ContextFindings, ContextReview, ContextState, type ContextFindingsModel, type ContextReviewModel, type ContextStatus } from './ContextFindings';
import './context-amount.css';

export type ContextAmountProps = {
  amount: ReturnType<typeof instructionAmount>;
  estimated: boolean;
  unknown: boolean;
  status: ContextStatus | null;
  findings?: ContextFindingsModel;
  review?: ContextReviewModel | null;
  parts: { id: string; tokens: number }[] | null;
  expanded: boolean;
  onExpand: (open: boolean) => void;
  translate: (key: string, params?: Record<string, unknown>) => string;
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
};

export function ContextAmount({ amount, estimated, unknown, status, findings, review, parts, expanded, onExpand, translate: t, number: n }: ContextAmountProps) {
  const { total, scale, budget, own, user, dir, pleiad, ratio } = amount;
  const pct = (value: number) => `${(scale ? value / scale * 100 : 0).toFixed(2)}%`;
  const budgetPosition = scale ? budget / scale * 100 : 100;
  const segment = [['user', user], ['dir', dir], ['ply', pleiad]] as const;
  const about = (value: number) => t('sessionContext.amount.about', { n: n(value) });
  const estimatedNote = t('sessionContext.amount.estimatedNote');
  const pending = t('sessionContext.amount.plyPending');
  const legend = (side: string, label: string, value: string) => <><span className={`sw sw-${side}`} aria-hidden="true" />
    <span className="n">{label}</span><span className="v">{value}</span></>;
  return <>
    <div className="cx-khead">
      <h4 id="scxAmountTitle">{t('sessionContext.amount.title')}</h4>
      {estimated && <span className="scx-est" title={estimatedNote}>{t('sessionContext.amount.estimated')}</span>}
      <span className="scx-total">{about(total)}</span>
    </div>
    {status ? <ContextState status={status} translate={t} /> : estimated && <p className="cx-sub">{estimatedNote}</p>}
    <div className="scx-meter" role="img" aria-label={t('sessionContext.amount.aria', {
      total: n(total), user: n(user), dir: n(dir), ply: n(pleiad), own: n(own), budget: n(budget),
    })}>
      {own !== 0 && <div className="scx-own" style={{ width: `calc(${pct(own)} - 1px)` }}><span>{t('sessionContext.amount.own', { n: n(own) })}</span></div>}
      <div className="scx-bar">
        {segment.map(([side, value]) => value ? <span key={side} className={`scx-seg sw-${side}`} style={{ flexBasis: pct(value) }} /> : null)}
        <span className={budgetPosition > 80 ? 'scx-limit end' : 'scx-limit'} style={{ left: `${budgetPosition.toFixed(2)}%` }}>
          <b>{t('sessionContext.amount.budget', { n: n(budget) })}</b>
        </span>
      </div>
    </div>
    <ul className="scx-legend">
      <li><span className="scx-li">{legend('user', t('sessionContext.group.user'), unknown ? '—' : about(user))}</span></li>
      <li><span className="scx-li">{legend('dir', t('sessionContext.group.dir'), unknown ? '—' : about(dir))}</span></li>
      <li>{parts ? <details className="scx-ply" open={expanded} onToggle={event => onExpand(event.currentTarget.open)}>
        <summary className="scx-li">{legend('ply', t('sessionContext.amount.ply'), about(pleiad))}</summary>
        <ul className="scx-plylist" aria-label={t('sessionContext.amount.plyAria')}>
          {parts.map(part => <li key={part.id}><span>{t(`sessionContext.amount.part.${part.id}`)}</span><span>{about(part.tokens)}</span></li>)}
          <li className="cx-sub">{t('sessionContext.amount.plyNote')}</li>
        </ul>
      </details> : <span className="scx-li">{legend('ply', t('sessionContext.amount.ply'), pending)}</span>}</li>
    </ul>
    {ratio > 0 && <p className="scx-over"><span className="g" aria-hidden="true">▲</span>
      <span>{t('sessionContext.amount.over', { ratio: n(ratio, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
        <span className="w">{t('sessionContext.amount.overDetail', { own: n(own), budget: n(budget) })}</span>
      </span>
    </p>}
    {findings && <ContextFindings model={findings} translate={t} number={n} />}
    {review && <ContextReview model={review} translate={t} />}
  </>;
}
