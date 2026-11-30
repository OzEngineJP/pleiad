import { useId, useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { t } from './history-text';
import { ApprovalHeading, CardResult, type CardStatus } from './HistoryCard';

export interface PermissionChoice {
  allow: boolean;
  always: boolean;
  editedInput?: string;
}

export function PermissionButtons({ site, always, disabled, decide }: {
  site?: boolean; always?: boolean; disabled?: boolean; decide: (allow: boolean, always: boolean) => void;
}) {
  const allow = <Button key="allow" className="btn btn-primary" disabled={disabled} onClick={() => decide(true, false)}>
    {site ? t('settings.browser.confirm.once') : t('chat.approval.allow')}</Button>;
  const forever = always && <Button key="always" className="btn" disabled={disabled} onClick={() => decide(true, true)}>
    {site ? t('settings.browser.confirm.alwaysSite') : t('chat.approval.always')}</Button>;
  const deny = <Button key="deny" className="btn btn-quiet" disabled={disabled} onClick={() => decide(false, false)}>
    {site ? t('settings.browser.confirm.deny') : t('chat.approval.deny')}</Button>;
  return <>{site ? [allow, forever, deny] : [forever, deny, allow]}</>;
}

export function InlinePermission({ id, label, subject, heading, editor, editedInput, canAlways, status, decide }: {
  id: string; label: string; subject: string; heading: ReactNode; editor?: ReactNode;
  editedInput?: string; canAlways?: boolean; status?: CardStatus; decide: (choice: PermissionChoice) => void;
}) {
  const mark = t('chat.approval.headingMark');
  return <div className={status?.sending ? 'tc-appr sending' : 'tc-appr'} role="group"
    data-perm-id={id} data-sending={status?.sending ? '1' : undefined} aria-label={`${mark}: ${label} ${subject}`.trim()}>
    <div className="h">{mark}</div><div className="ln">{heading}</div>{editor}
    <div className="acts"><CardResult status={status} />
      <PermissionButtons always={canAlways} disabled={Boolean(status?.sending)}
        decide={(allow, always) => decide(allow && editedInput !== undefined ? { allow, always, editedInput } : { allow, always })} />
    </div>
  </div>;
}

export function ActionApproval({ body, heading, allowLabel, alwaysLabel, status, settled, inlineId, decide }: {
  body: ReactNode; heading: string; allowLabel: string; alwaysLabel?: string; status?: CardStatus;
  settled?: { text: string; at: string }; inlineId?: string;
  decide: (choice: 'allow' | 'always' | 'deny') => void;
}) {
  const actions = <div className={inlineId !== undefined ? 'acts' : 'card-actions cu-actions'}><CardResult status={status} />
    {alwaysLabel && <Button className="btn" disabled={Boolean(status?.sending)} onClick={() => decide('always')}>{alwaysLabel}</Button>}
    <Button className="btn btn-quiet" disabled={Boolean(status?.sending)} onClick={() => decide('deny')}>{t('chat.approval.deny')}</Button>
    <Button className="btn btn-primary" disabled={Boolean(status?.sending)} onClick={() => decide('allow')}>{allowLabel}</Button>
  </div>;
  if (inlineId !== undefined) {
    const mark = t('chat.approval.headingMark');
    return settled ? null : <div className={status?.sending ? 'tc-appr sending' : 'tc-appr'} role="group"
      data-perm-id={inlineId} data-sending={status?.sending ? '1' : undefined} aria-label={`${mark}: ${heading}`}>
      <div className="h">{mark}</div>{body}{actions}
    </div>;
  }
  return <div className={settled ? 'm card done' : 'm card'}><div className={settled ? 'card done' : 'card'}>
    <div className="card-head">{settled ? <>
      <span className="card-kind">{t('chat.approval.done')}</span><span className="desc">{heading}</span>
      <span className="res" data-at={settled.at}>{`${settled.text} · ${settled.at}`}</span>
    </> : <ApprovalHeading />}</div>
    {!settled && <>{body}{actions}</>}
  </div></div>;
}

export function PermissionCard({ title = '', tool = '', input, inputPreview, browserSite, canAlways, host, device,
  disabled, status, settled, target, editor, editedInput, loadInput, inputLoaded, inputLoading, inputFailed, decide }: {
  title?: string; tool?: string; input?: unknown; inputPreview?: string; browserSite?: boolean; canAlways?: boolean;
  host?: string; device?: string; disabled?: boolean; status?: CardStatus; settled?: string; target?: string;
  editor?: ReactNode; editedInput?: string; loadInput?: () => void; inputLoaded?: boolean; inputLoading?: boolean; inputFailed?: boolean;
  decide: (choice: PermissionChoice) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const done = settled !== undefined;
  const fold = done && !browserSite;
  const preview = (!inputLoaded ? inputPreview : undefined) ?? JSON.stringify(input ?? {}, null, 2);
  const code = <div className="code-block"><pre><code>{preview.length > 1200 && !inputLoaded ? preview.slice(0, 1200) + '\n…' : preview}</code></pre>
    {!done && !inputLoaded && loadInput && <Button className="btn btn-quiet approval-input-load" disabled={inputLoading}
      onClick={() => loadInput()}>{inputLoading ? t('timeline.tool.inputLoading') : inputFailed
        ? `${t('timeline.tool.inputFailed')} · ${t('timeline.tool.inputRetry')}` : t('dialog.work.showFull')}</Button>}
  </div>;
  const toggle = () => setExpanded(value => !value);
  return <div className={done ? 'm card done' : 'm card'}>
    <div className={['card', browserSite && 'browser-site-approval', done && 'done', fold && expanded && 'open'].filter(Boolean).join(' ')}>
      <div className={fold ? 'card-head done-toggle' : 'card-head'} role={fold ? 'button' : undefined} tabIndex={fold ? 0 : undefined}
        aria-expanded={fold ? expanded : undefined} aria-controls={fold ? bodyId : undefined}
        onClick={fold ? toggle : undefined} onKeyDown={fold ? event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
        } : undefined}>
        {fold && <span className="caret" aria-hidden="true">▸</span>}
        {done ? <span className="card-kind">{t('chat.approval.done')}</span> : <ApprovalHeading />}
        {!browserSite && <span className="tool">{tool}</span>}
        {fold && target && <span className="sum" title={target}>{target}</span>}
        <span className="desc">{title}</span>
        {host !== undefined && <span className="relay-host">{t('chat.approval.relay.host', { host })}</span>}
        {done && <span className="res">{settled}</span>}
      </div>
      {device !== undefined && <p className="relay-note">{t('chat.approval.relay.hostCanAnswer', { device })}</p>}
      {fold && <div className="done-body" id={bodyId} hidden={!expanded}>{code}</div>}
      {!done && <>
        {!browserSite && code}
        {editor}
        <div className="card-actions"><CardResult status={status}>{browserSite ? '' : t('chat.approval.blocking')}</CardResult>
          <PermissionButtons site={browserSite} always={canAlways} disabled={disabled || Boolean(status?.sending)}
            decide={(allow, always) => decide(allow && editedInput !== undefined ? { allow, always, editedInput } : { allow, always })} />
        </div>
      </>}
    </div>
  </div>;
}
