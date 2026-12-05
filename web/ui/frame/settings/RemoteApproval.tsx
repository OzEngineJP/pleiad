import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { SurfaceRoot } from '../../components/MessageOverlays';
import { Dialog } from '../../components/Dialog';
import { fmt, t } from '../../../i18n.mjs';
import { formatCode, platformName } from '../../../remote-state.mjs';
import { Button } from '../../components/Button';
import type { RemoteSettingsSource } from './RemoteSettings';

type Request = { id: string; code: string; name?: string; platform?: string; app?: string; via?: string; again?: boolean; addedAt?: string };

/** 端末がつなぎたいと言ってきたときの許可の確認。ホストの画面にだけ出る（閉じて逃げられない） */
function RemoteApproval({ source }: { source: RemoteSettingsSource }) {
  const { status, hostScreen } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const deny = useRef<HTMLButtonElement>(null);
  const request: Request | undefined = hostScreen ? status?.pairing?.requests?.[0] : undefined;

  useLayoutEffect(() => { deny.current?.focus(); setNote(''); }, [request?.id]);
  if (!request) return null;

  const name = request.name || t('settings.remote.devices.unnamed');
  const title = request.again ? t('settings.remote.approve.titleAgain', { name }) : t('settings.remote.approve.title', { name });
  const meta = [
    platformName(request.platform), request.app,
    request.via === 'plus' ? t('settings.remote.groups.plus') : '',
    request.again && request.addedAt
      ? t('settings.remote.approve.addedOn', { date: fmt.dateTime(request.addedAt, { year: 'numeric', month: 'long', day: 'numeric' }) }) : '',
  ].filter(Boolean).join(' · ');

  async function decide(yes: boolean) {
    setBusy(true);
    setNote('');
    try { await source.answer(request!.id, yes); }
    catch (error) { setNote(String((error as Error).message || error)); }
    finally { setBusy(false); }
  }

  return <Dialog className="rm-dialog" id="remoteApproval" label={title} labelledBy="remoteApprovalTitle" initialFocus={deny}>
    <p className="rm-dialog-kind"><span className="card-kind">◆ {t('settings.remote.approve.mark')}</span></p>
    <h2 id="remoteApprovalTitle">{title}</h2>
    {meta && <p className="rm-dialog-meta">{meta}</p>}
    <p className="rm-dialog-label">{t('settings.remote.approve.codeLabel')}</p>
    <p className="rm-dialog-code">{formatCode(request.code)}</p>
    <p className="rm-dialog-hint">{t('settings.remote.approve.hint')}</p>
    <p className="rm-dialog-hint">⚠ {t('settings.remote.fullAccess')}</p>
    <p className="mp-state rm-dialog-state" role="status">{note}</p>
    <div className="rm-dialog-actions">
      <Button ref={deny} className="btn btn-quiet" data-fk="remoteApproveNo" disabled={busy} onClick={() => void decide(false)}>{t('settings.remote.approve.deny')}</Button>
      <Button className="btn btn-primary" data-fk="remoteApproveYes" disabled={busy} onClick={() => void decide(true)}>{t('settings.remote.approve.approve')}</Button>
    </div>
  </Dialog>;
}

export function mountRemoteApproval(root: SurfaceRoot, source: RemoteSettingsSource) {
  flushSync(() => root.render(<RemoteApproval source={source} />));
  return () => root.unmount();
}
