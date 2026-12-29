// 接続先の 1 行と、外す前の確かめ。設定 › 接続先 › エージェントの一覧で、全部の持ち主が同じ形で使う。
// 形: 名前（既定の札）と状態の 1 行 | 操作の組。組が横に収まらなければ、組ごと状態の行の下へ回る（web/manage-panel.css の .cc）。
import type { KeyboardEvent, ReactNode, Ref } from 'react';
import { Button } from '../components/Button';
import { WarnMark } from '../patterns/WarnMark';
import { t } from '../../i18n.mjs';

export type ConnAction = {
  label: string; onClick: () => void; act?: string; primary?: boolean; quiet?: boolean; aria?: string; disabled?: boolean;
} | null | false | undefined;

/** 名前の後ろの「既定」の札（新しい会話で使う接続先 1 つだけに付く） */
export function DefaultBadge() { return <span className="def">{t('conn.isDefault')}</span>; }

/**
 * 1 行。warn は直しが要る状態（「!」と強い字）、detail はその後ろに続ける弱い字。note は押した操作の失敗の一文（状態の行の下に赤で出す）。
 * className にはカードの追加の class（is-open・conn-kinds など）、data は data-* の組を渡す。
 */
export function ConnCard({ name, isDefault = false, status = '', warn = false, detail = '', actions = [], extra = null, data = {}, confirming = false, note = '', className = '', onKeyDown, cardRef }: {
  name: string; isDefault?: boolean; status?: string; warn?: boolean; detail?: string; actions?: ConnAction[]; extra?: ReactNode;
  data?: Record<string, string>; confirming?: boolean; note?: string; className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void; cardRef?: Ref<HTMLDivElement>;
}) {
  const dataAttrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) dataAttrs[`data-${key}`] = value;
  return <div ref={cardRef} className={`mp-card mp-acct cc${className ? ` ${className}` : ''}`} onKeyDown={onKeyDown} {...dataAttrs}>
    <div className="mp-row mp-head">
      <div className="mp-card-info">
        <div className="mp-name"><strong title={name.length > 20 ? name : undefined}>{name}{isDefault ? <DefaultBadge /> : null}</strong></div>
        {status ? <small className="mp-ln">{warn ? <b className="warn"><WarnMark />{status}</b> : status}{detail && ` · ${detail}`}</small> : null}
      </div>
      <div className={`mp-card-actions${confirming ? ' away' : ''}`}>
        {actions.map((action, index) => action ? <Button key={action.act ?? index} type="button"
          className={`btn${action.primary ? ' btn-primary' : action.quiet ? ' btn-quiet' : ''}`}
          data-act={action.act} aria-label={action.aria} disabled={action.disabled || undefined}
          onClick={event => { event.stopPropagation(); action.onClick(); }}>{action.label}</Button> : null)}
      </div>
    </div>
    {extra}
    {note ? <p className="mp-state" role="alert">{note}</p> : null}
  </div>;
}

/**
 * 外す前の確かめ（カードの下に出す）。既定は削除の文（withKey は「保存したキーも消えます。」を足す）。
 * text を渡すとその文で確かめる（Antigravity のログアウトなど）。Esc は［やめる］と同じ
 */
export function ConnConfirm({ name = '', text = null, withKey = false, onNo, onYes, yesLabel = t('conn.delete'), label }: {
  name?: string; text?: string | null; withKey?: boolean; onNo: () => void; onYes: () => void; yesLabel?: string; label?: string;
}) {
  return <div className="mp-confirm" role="group" aria-label={label} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onNo(); }
  }}>
    <p>{text ?? `${t('conn.confirmDelete', { name })}${withKey ? t('conn.keyAlsoDeleted') : ''}`}</p>
    <div className="mp-card-actions">
      <Button type="button" className="btn" data-confirm="no" onClick={onNo}>{t('conn.cancel')}</Button>
      <Button type="button" className="btn danger" data-confirm="yes" onClick={onYes}>{yesLabel}</Button>
    </div>
  </div>;
}
