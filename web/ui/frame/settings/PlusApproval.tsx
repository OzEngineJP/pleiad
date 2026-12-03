import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import type { SurfaceRoot } from '../../components/MessageOverlays';
import { Dialog } from '../../components/Dialog';
import { t } from '../../../i18n.mjs';
import { watchPlusApproval } from '../../../plus-approval.mjs';
import { pcPlatform, syncCodeText } from '../../../plus-sync.mjs';
import { Button } from '../../components/Button';

type Request = { hostId: string; code: string; name?: string; platform?: string; app?: string };
type View = { request: Request; note: string; busy: boolean; decide: (request: Request, yes: boolean) => void };

function PlusApproval({ view }: { view: View }) {
  const { request, note, busy, decide } = view;
  const deny = useRef<HTMLButtonElement>(null);
  const name = request.name || t('settings.plus.syncUnnamedPc');
  const os = pcPlatform(request.platform);
  const meta = os && request.app ? t('settings.plus.syncApprove.device', { os, version: request.app }) : os || request.app;

  useLayoutEffect(() => { deny.current?.focus(); }, [request.hostId, request.code]);

  const title = t('settings.plus.syncApprove.title', { name });
  return <Dialog className="rm-dialog" id="plusSyncApproval" label={title} labelledBy="plusSyncApprovalTitle"
    initialFocus={deny}>
    <p className="rm-dialog-kind"><span className="card-kind">◆ {t('settings.plus.syncApprove.mark')}</span></p>
    <h2 id="plusSyncApprovalTitle">{title}</h2>
    {meta && <p className="rm-dialog-meta">{meta}</p>}
    <p className="rm-dialog-label">{t('settings.plus.syncCode')}</p>
    <p className="rm-dialog-code">{syncCodeText(request.code)}</p>
    <p className="rm-dialog-hint">{t('settings.plus.syncApprove.hint', { name })}</p>
    <p className="mp-state rm-dialog-state" role="status">{note}</p>
    <div className="rm-dialog-actions">
      <Button ref={deny} className="btn btn-quiet" data-fk="syncApproveNo" disabled={busy} onClick={() => decide(request, false)}>{t('settings.plus.syncApprove.deny')}</Button>
      <Button className="btn btn-primary" data-fk="syncApproveYes" disabled={busy} onClick={() => decide(request, true)}>{t('settings.plus.syncApprove.approve')}</Button>
    </div>
  </Dialog>;
}

export function mountPlusApproval(root: SurfaceRoot, source: Parameters<typeof watchPlusApproval>[0]) {
  const unwatch = watchPlusApproval(source, (view: View | null) => flushSync(() => root.render(
    view && <PlusApproval view={view} />,
  )));
  return () => { unwatch(); root.unmount(); };
}
