import { useId, useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { Textarea } from '../components/Input';
import { Shown } from '../components/Shown';
import { t } from './history-text';
import { ApprovalHeading, CardResult, type CardStatus } from './HistoryCard';
import type { settingApprovalPresentation } from '../../setting-change.mjs';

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
    <InlinePermissionContents heading={heading} editor={editor} canAlways={canAlways} status={status}
      decide={choice => decide(choice.allow && editedInput !== undefined ? { ...choice, editedInput } : choice)} />
  </div>;
}

export function InlinePermissionContents({ heading, parts, editor, editableText, canAlways, status, decide }: {
  heading?: ReactNode; parts?: { className: string; text: string; title?: string }[]; editor?: ReactNode;
  editableText?: string; canAlways?: boolean; status?: CardStatus; decide: (choice: PermissionChoice) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return <>
    <div className="h">{t('chat.approval.headingMark')}</div>
    <div className="ln">{heading ?? parts?.map(part => <span key={part.className} className={part.className} title={part.title}>{part.text}</span>)}</div>
    {editor}
    {editableText !== undefined && <details><summary>{t('chat.approval.editInput')}</summary>
      <Textarea className="code" aria-label={t('chat.approval.editInput')} data-approval-input="" rows={5} style={{ width: '100%' }}
        value={draft ?? editableText} onChange={event => setDraft(event.currentTarget.value)} />
    </details>}
    <div className="acts"><CardResult status={status} />
      <PermissionButtons always={canAlways} disabled={Boolean(status?.sending)}
        decide={(allow, always) => decide(allow && draft !== undefined && draft !== editableText
          ? { allow, always, editedInput: draft } : { allow, always })} />
    </div>
  </>;
}

export function ActionApproval({ body, heading, allowLabel, alwaysLabel, status, settled, inlineId, decide }: {
  body: ReactNode; heading: string; allowLabel: string; alwaysLabel?: string; status?: CardStatus;
  settled?: { text: string; at: string }; inlineId?: string;
  decide: (choice: 'allow' | 'always' | 'deny') => void;
}) {
  const props = { body, heading, allowLabel, alwaysLabel, status, settled, inlineId, decide };
  if (inlineId !== undefined) {
    const mark = t('chat.approval.headingMark');
    return settled ? null : <div className={status?.sending ? 'tc-appr sending' : 'tc-appr'} role="group"
      data-perm-id={inlineId} data-sending={status?.sending ? '1' : undefined} aria-label={`${mark}: ${heading}`}>
      <ActionApprovalContents {...props} />
    </div>;
  }
  return <div className={settled ? 'm card done' : 'm card'}><ActionApprovalContents {...props} /></div>;
}

export function ActionApprovalContents({ body, heading, allowLabel, alwaysLabel, status, settled, inlineId, decide,
  offline, openDetail }: {
  body: ReactNode; heading: string; allowLabel: string; alwaysLabel?: string; status?: CardStatus;
  settled?: { text: string; at?: string }; inlineId?: string; offline?: string; openDetail?: () => void;
  decide: (choice: 'allow' | 'always' | 'deny') => void;
}) {
  const disabled = Boolean(status?.sending || offline);
  const actions = <div className={inlineId !== undefined ? 'acts' : 'card-actions cu-actions'}>
    {openDetail && <Button className="btn btn-quiet" onClick={openDetail}>{t('chat.approval.relay.viewDetail')}</Button>}
    {offline ? <span className="res strong" role="status">{offline}</span> : <CardResult status={status} />}
    {alwaysLabel && <Button className="btn" disabled={disabled} onClick={() => decide('always')}>{alwaysLabel}</Button>}
    <Button className="btn btn-quiet" disabled={disabled} onClick={() => decide('deny')}>{t('chat.approval.deny')}</Button>
    <Button className="btn btn-primary" disabled={disabled} onClick={() => decide('allow')}>{allowLabel}</Button>
  </div>;
  if (inlineId !== undefined) {
    return <><div className="h">{t('chat.approval.headingMark')}</div>{body}{actions}</>;
  }
  return <div className={settled ? 'card done' : offline ? 'card relay-offline' : 'card'}>
    <div className="card-head">{settled ? <>
      <span className="card-kind">{t('chat.approval.done')}</span><span className="desc">{heading}</span>
      <span className="res" data-at={settled.at}>{settled.at ? `${settled.text} · ${settled.at}` : settled.text}</span>
    </> : <ApprovalHeading />}</div>
    {!settled && <>{body}{actions}</>}
  </div>;
}

export function ComputerApprovalBody({ approval, heading, extra }: {
  approval: { apps: { name: string; where?: string }[]; reason?: string; high?: boolean; first?: boolean };
  heading: string; extra?: string;
}) {
  return <div className="cu-ap">
    <div className="ln"><span className="lbl">{t('chat.computerApproval.label')}</span><span className="q">
      <svg className="appic" viewBox="0 0 16 16" aria-hidden="true"><rect x={1.5} y={2.5} width={13} height={11} rx={2} />
        <path d="M1.5 5.5h13" /></svg><span className="qt">{heading}</span></span></div>
    {extra && <div className="sub">{extra}</div>}
    {approval.apps.map(({ name, where }, index) => where && <div key={index} className="sub mono" title={where}>
      {approval.apps.length > 1 ? `${name} · ${where}` : where}</div>)}
    {approval.reason && <div className="sub">{t('chat.computerApproval.reason', { reason: approval.reason })}</div>}
    {approval.high && <div className="warn">{t('chat.computerApproval.warn')}</div>}
    {approval.first && <div className="expl">{t('chat.computerApproval.explain')}</div>}
  </div>;
}

export function SettingApprovalBody({ setting, heading, extra }: {
  setting: ReturnType<typeof settingApprovalPresentation>; heading: string; extra?: string;
}) {
  return <div className="cu-ap">
    <div className="ln"><span className="lbl">{setting.label}</span><span className="q"><span className="qt">{heading}</span></span></div>
    {extra && <div className="sub">{extra}</div>}
    {setting.section && <div className="sub">{setting.section}</div>}
    {setting.rows.map((row, index) => <div key={index} className="ap-row" role="group" aria-label={row.label}>
      {row.name && <div className={row.mono ? 'sub ap-key mono' : 'sub ap-key'}>{row.name}</div>}
      {row.section && <div className="sub">{row.section}</div>}
      {row.code !== null && <div className="sub ap-chg"><code className="ap-now mono">{row.code}</code></div>}
      {row.changes.map(change => <div className="sub ap-chg" key={change.tag}>
        <span className="ap-tag">{change.tag}</span><span className="ap-now">{change.value}</span>
      </div>)}
      {row.code === null && !row.changes.length && <div className={row.mono ? 'sub ap-chg mono' : 'sub ap-chg'}>
        <span className={row.beforeUnset ? 'ap-was ap-unset' : 'ap-was'}>{row.before}</span><span className="ap-arrow">→</span>
        <span className={row.afterUnset ? 'ap-now ap-unset' : 'ap-now'}>{row.after}</span>
      </div>}
    </div>)}
    {setting.note && <div className="sub">{setting.note}</div>}
    {setting.reason && <div className="sub">{setting.reason}</div>}
    {setting.warning && <div className="warn">{setting.warning}</div>}
  </div>;
}

export function HostApprovalNotice({ title, host, desktop, settled, openDetail }: {
  title: string; host: string; desktop: boolean; settled?: string; openDetail?: () => void;
}) {
  return <div className={settled ? 'card done' : 'card'}>
    <div className="card-head">
      {settled ? <span className="card-kind">{t('chat.approval.done')}</span> : <ApprovalHeading />}
      <span className="desc">{title}</span>
      <span className="relay-host">{t('chat.approval.relay.host', { host })}</span>
      {settled && <span className="res">{settled}</span>}
    </div>
    {!settled && <>
      <p className="relay-note strong">{desktop ? t('chat.approval.relay.hostOnlyDesktop') : t('chat.approval.relay.hostOnly')}</p>
      <div className="card-actions">
        {openDetail && <Button className="btn btn-quiet" onClick={openDetail}>{t('chat.approval.relay.viewDetail')}</Button>}
        <span className="res" />
      </div>
    </>}
  </div>;
}

/** 組織のチャンネルで、ほかの人が答える承認の知らせ（答えるボタンは無い。docs/specs/host.md「承認のカードに答えられる人」） */
export function OthersApprovalNotice({ title, waitingOn, settled }: { title: string; waitingOn?: string; settled?: string }) {
  return <div className={settled ? 'card done' : 'card'}>
    <div className="card-head">
      {settled ? <span className="card-kind">{t('chat.approval.done')}</span> : <ApprovalHeading />}
      <span className="desc">{title}</span>
      {settled && <span className="res">{settled}</span>}
    </div>
    {!settled && <p className="relay-note strong">
      {waitingOn ? t('chat.approval.waitingOn', { person: waitingOn }) : t('chat.approval.waitingOnSomeone')}
      {' '}{t('chat.approval.answerersNote')}
    </p>}
  </div>;
}

export function PermissionCard(props: Parameters<typeof PermissionCardContents>[0]) {
  return <div className={props.settled === undefined ? 'm card' : 'm card done'}><PermissionCardContents {...props} /></div>;
}

export function PermissionCardContents({ title = '', tool = '', input, inputPreview, browserSite, canAlways, host, device,
  disabled, status, settled, target, editor, editedInput, editableText, offline, openDetail, loadInput, inputLoaded, inputLoading, inputFailed, decide }: {
  title?: string; tool?: string; input?: unknown; inputPreview?: string; browserSite?: boolean; canAlways?: boolean;
  host?: string; device?: string; disabled?: boolean; status?: CardStatus; settled?: string; target?: string;
  editor?: ReactNode; editedInput?: string; loadInput?: () => void; inputLoaded?: boolean; inputLoading?: boolean; inputFailed?: boolean;
  editableText?: string; offline?: string; openDetail?: () => void;
  decide: (choice: PermissionChoice) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string>();
  const bodyId = useId();
  const done = settled !== undefined;
  const fold = done && !browserSite;
  const preview = (!inputLoaded ? inputPreview : undefined) ?? JSON.stringify(input ?? {}, null, 2);
  const code = <div className="code-block"><pre><code>{preview.length > 1200 && !inputLoaded ? preview.slice(0, 1200) + '\n…' : preview}</code></pre>
    {!done && !inputLoaded && loadInput && <Button className="btn btn-quiet approval-input-load" disabled={inputLoading}
      onClick={() => loadInput()}>{inputLoading ? <><span className="rm-skel" aria-hidden="true" /><span className="visually-hidden">{t('timeline.tool.inputLoading')}</span></> : inputFailed
        ? `${t('timeline.tool.inputFailed')} · ${t('timeline.tool.inputRetry')}` : t('dialog.work.showFull')}</Button>}
  </div>;
  const toggle = () => setExpanded(value => !value);
  return <div className={['card', browserSite && 'browser-site-approval', done && 'done', offline && !done && 'relay-offline', fold && expanded && 'open'].filter(Boolean).join(' ')} data-sending={status?.sending ? '1' : undefined}>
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
      {!done && device !== undefined && <p className="relay-note">{t('chat.approval.relay.hostCanAnswer', { device })}</p>}
      {fold && <Shown className="done-body" id={bodyId} shown={expanded}>{code}</Shown>}
      {!done && <>
        {!browserSite && code}
        {editor}
        {editableText !== undefined && <details><summary>{t('chat.approval.editInput')}</summary>
          <Textarea className="code" aria-label={t('chat.approval.editInput')} data-approval-input="" rows={5} style={{ width: '100%' }}
            value={draft ?? editableText} onChange={event => setDraft(event.currentTarget.value)} />
        </details>}
        <div className="card-actions">
          {openDetail && <Button className="btn btn-quiet" disabled={Boolean(offline)} onClick={openDetail}>{t('chat.approval.relay.viewDetail')}</Button>}
          {offline ? <span className="res strong" role="status">{offline}</span>
            : <CardResult status={status}>{browserSite ? '' : t('chat.approval.blocking')}</CardResult>}
          <PermissionButtons site={browserSite} always={canAlways} disabled={disabled || Boolean(offline || status?.sending)}
            decide={(allow, always) => {
              const edited = draft !== undefined && draft !== editableText ? draft : editedInput;
              decide(allow && edited !== undefined ? { allow, always, editedInput: edited } : { allow, always });
            }} />
        </div>
      </>}
  </div>;
}
