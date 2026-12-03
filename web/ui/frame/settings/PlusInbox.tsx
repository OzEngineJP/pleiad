import { t } from '../../../i18n.mjs';
import { inboxDiffOps, inboxHiddenNotes, inboxSub, sizeText } from '../../../plus-inbox.mjs';
import { Button } from '../../components/Button';
import { LineDifference } from '../../patterns/LineDifference';

type Item = { id: string; path: string; kind: string; at?: string; fromName?: string };
type Detail = {
  kind: string; before?: string | null; after?: string | null; binary?: boolean;
  size?: number; sha256?: string; baseSize?: number;
};
export type PlusInboxProps = {
  items?: Item[]; open?: string | null; details?: Record<string, Detail>; results?: Record<string, { done?: string; error?: string }>;
  renewed?: Record<string, boolean>; confirming?: string | null; busy?: boolean; loading?: boolean; message?: string;
  onBack?: () => void; onToggle?: (id: string) => void; onTake?: (id: string) => void; onDrop?: (id: string) => void;
  onAskTake?: (id: string) => void; onCancelTake?: () => void;
};

const doneText: Record<string, () => string> = {
  taken: () => t('settings.plus.inboxTaken'), dropped: () => t('settings.plus.inboxDropped'), gone: () => t('settings.plus.inboxGone'),
};
const errorText: Record<string, () => string> = {
  local_changed: () => t('settings.plus.inboxLocalChanged'), not_applied: () => t('settings.plus.inboxNotApplied'),
};

function InboxLoading() {
  return <p className="rm-wait" role="status">
    <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true"><circle className="rm-spin-track" cx="8" cy="8" r="6" />
      <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" /></svg>
    <span>{t('settings.plus.inboxLoading')}</span>
  </p>;
}

function InboxDetail({ detail }: { detail: Detail }) {
  if (detail.binary) return <div className="inx-bin">
    <p className="rm-warn">{t('settings.plus.inboxBinary')}</p>
    {detail.kind !== 'delete' && <>
      <p className="rm-sub">{t('settings.plus.inboxBinaryIncoming', { size: sizeText(detail.size) })}</p>
      {detail.sha256 && <p className="rm-sub mono inx-sha">sha256 {detail.sha256}</p>}
    </>}
    {Number.isFinite(detail.baseSize) && <p className="rm-sub">{t('settings.plus.inboxBinaryLocal', { size: sizeText(detail.baseSize) })}</p>}
  </div>;
  // i18n-dynamic: settings.plus.inboxHidden.
  return <>
    {inboxHiddenNotes(detail).map(note => <p key={note} className="rm-warn">{t(`settings.plus.inboxHidden.${note}`)}</p>)}
    <LineDifference operations={inboxDiffOps(detail)} translate={t} />
  </>;
}

export function PlusInbox({ items = [], open, details = {}, results = {}, renewed = {}, confirming, busy = false, loading = false, message,
  onBack, onToggle, onTake, onDrop, onAskTake, onCancelTake }: PlusInboxProps) {
  return <div>
    <Button className="rm-back" data-fk="back" onClick={onBack}>
      <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m9.5 4-4 4 4 4" /></svg>{t('settings.nav.plus')}
    </Button>
    <h3 className="rm-dt-name"><span>{t('settings.plus.inboxTitle')}</span></h3>
    {message && <p className="rm-err">{message}</p>}
    {loading ? <InboxLoading /> : !items.length ? <p className="rm-weak">{t('settings.plus.inboxEmpty')}</p> :
      <div className="inx-list">{items.map(item => {
        const { id } = item;
        const detail = details[id];
        const { done, error } = results[id] ?? {};
        const isOpen = !done && open === id;
        const confirmBinary = detail?.binary && confirming === id;
        return <div key={id} data-id={id} className={`inx${isOpen ? ' open' : ''}${done ? ' done' : ''}`}>
          <Button className="rm-row inx-h" data-fk={`inx:${id}`} aria-expanded={isOpen} disabled={Boolean(done)} onClick={() => onToggle?.(id)}>
            <span className="rm-rt"><span className="rm-nm mono">{item.path}</span><span className="rm-sub">{inboxSub(item)}</span></span>
            <span className="rm-end"><svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6.5 4 4 4-4" /></svg></span>
          </Button>
          {isOpen && <div className="inx-b">
            {renewed[id] && <p className="rm-warn inx-renewed">{t('settings.plus.inboxRenewed')}</p>}
            {detail ? <InboxDetail detail={detail} /> : <InboxLoading />}
            {error && <p className="rm-err">{Object.hasOwn(errorText, error) ? errorText[error]() : error}</p>}
            {confirmBinary ? <div className="rm-confirm">
              <p>{t('settings.plus.inboxBinaryConfirm')}</p>
              <div className="rm-acts">
                <Button className="btn btn-quiet" data-fk={`takeNo:${id}`} disabled={busy} onClick={onCancelTake}>{t('settings.plus.cancel')}</Button>
                <Button className="btn btn-primary" data-act="takeYes" data-fk={`takeYes:${id}`} disabled={busy} onClick={() => onTake?.(id)}>{t('settings.plus.inboxBinaryConfirmYes')}</Button>
              </div>
            </div> : <div className="rm-acts">
              <Button className="btn btn-quiet" data-act="drop" data-fk={`drop:${id}`} disabled={busy || !detail} onClick={() => onDrop?.(id)}>{t('settings.plus.inboxDrop')}</Button>
              <Button className="btn btn-primary" data-act="take" data-fk={`take:${id}`} disabled={busy || !detail || error === 'local_changed'}
                onClick={() => detail?.binary ? onAskTake?.(id) : onTake?.(id)}>{t('settings.plus.inboxTake')}</Button>
            </div>}
          </div>}
          <p className="inx-done rm-sub" hidden={!done}>{done && (Object.hasOwn(doneText, done) ? doneText[done]() : doneText.gone())}</p>
        </div>;
      })}</div>}
  </div>;
}
