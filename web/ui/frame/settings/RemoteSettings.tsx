import { useHostView } from '../SettingsHost';
import { useShows } from '../../patterns/useShows';
import { remoteBridge } from '../../../shell-bridge.mjs';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { createRemoteSettings } from '../../../remote-settings-source.mjs';
import {
  approverName, chainedDevices, connectionFailed, deviceRow, formatCode, lockedReason, ownRelayAdded, partitionRemoteDevices,
  plusRelayAdded, plusRemoteLine, plusRemoteShown, plusRemoteToggleMode, qrPath, relayHost, remaining,
} from '../../../remote-state.mjs';
import { fmt } from '../../../i18n.mjs';
import { writeClipboard } from '../../../clipboard.mjs';
import { openExternalLink } from '../../../link-open.mjs';
import { inMobileShell } from '../../../remote-shell.mjs';
import { Button } from '../../components/Button';
import { Dialog, DialogClose } from '../../components/Dialog';
import { Input } from '../../components/Input';
import { Switch } from '../../components/Switch';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { FoldMark, SettingRow } from '../../patterns/SettingRow';
import { SettingSection } from '../../patterns/SettingSection';
import { formatJaSpacing } from '../../patterns/jaSpacing';
import { shortDate } from '../../patterns/shortDate';
import { WarnMark } from '../../patterns/WarnMark';
import { PlusIcon } from '../icons';
import { DeviceIcon } from './DeviceIcon';
import type { Translate } from '../types';
import { isPersonalKind } from '../../../workspace-key.mjs';
import './remote-settings.css';

export type RemoteSettingsSource = ReturnType<typeof createRemoteSettings>;

type State = ReturnType<RemoteSettingsSource['getSnapshot']>;
type Device = {
  id: string; name?: string; platform?: string; via?: string; connected?: boolean; reapprove?: boolean; agent?: { active?: number };
  approvedBy?: string; approvedByName?: string; createdAt?: string; lastSeenAt?: string;
};
type Revoked = {
  key: string; name?: string; platform?: string; via?: string; revokedAt?: string; by?: string; byName?: string; approvedBy?: string; approvedByName?: string;
};
type PcWorkspace = { id: string; name: string; kind: string; enabled: boolean; reason: string | null };
type Removing = { kind: 'relay'; which: 'plus' | 'own' } | { kind: 'device'; id: string };

function Spinner() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" /><path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

function WaitLine({ children }: { children: ReactNode }) {
  return <p className="rm-wait" role="status"><Spinner />{children}</p>;
}

const dateText = (when: string) => fmt.dateTime(when, { year: 'numeric', month: 'long', day: 'numeric' });

/** つながらない・使えない理由（強い字と「!」の丸） */
function Warn({ children }: { children: ReactNode }) {
  return <span className="hs-warn"><WarnMark />{children}</span>;
}

/** 項目と値の表。値が空の行は出さない */
function Details({ pairs }: { pairs: [string, string][] }) {
  return <dl className="hs-detail">
    {pairs.filter(([, value]) => value).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
  </dl>;
}

/** ほかの PC へ（手元のアプリでつないだ PC の一覧） */
function OtherPcs({ source, t }: { source: RemoteSettingsSource; t: Translate }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => body.current ? source.attachOtherPcs(body.current) : undefined, [source]);
  return <div id="hs-other-pcs">
    <div ref={body} className="hs-other" />
    <Button className="btn hs-add" data-fk="add" onClick={() => void source.openAddOtherPc()}><PlusIcon />{t('settings.remote.addHost')}</Button>
  </div>;
}

/** この PC につなぐ・ほかの PC・組織と共有。省くと全部を並べる */
export type RemoteTab = 'allow' | 'hosts' | 'share';

/** focusWorkspace: 入力欄の「この PC をつなぐ」から来たとき、この PC のワークスペースの一覧を開いて、その組織のチェックに焦点を当てる */
export function RemoteSettings({ source, t, tab, focusWorkspace }: { source: RemoteSettingsSource; t: Translate; tab?: string; focusWorkspace?: string }) {
  return <HostRemote source={source} t={t} tab={tab as RemoteTab | undefined} focusWorkspace={focusWorkspace} />;
}

const noWorkspaceHosts = () => false;
const watchNothing = () => () => {};

function HostRemote({ source, t, tab, focusWorkspace }: { source: RemoteSettingsSource; t: Translate; tab?: RemoteTab; focusWorkspace?: string }) {
  const host = useHostView();
  const shows = useShows();
  const manage = shows('remote.manage');
  const on = (name: RemoteTab) => !tab || tab === name;
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { status, plusStatus, hostScreen, reviewMode, busy, message } = state;
  // 「ワークスペース設定」の行は、行き先の設定のページを開けるときだけ出す（ログイン・ログアウトに追いつく）
  const hostsOpenable = useSyncExternalStore(source.workspaceHosts?.subscribe ?? watchNothing, source.workspaceHosts?.available ?? noWorkspaceHosts);
  const [adding, setAdding] = useState(false);
  const [ownForm, setOwnForm] = useState(false);
  const [deviceFor, setDeviceFor] = useState<'plus' | 'own' | null>(null);
  const [removing, setRemoving] = useState<Removing | null>(null);
  /** 詳しい項目を開いている端末（device:<id> / revoked:<key>）。1 つだけ */
  const [detail, setDetail] = useState('');
  const [revokedOpen, setRevokedOpen] = useState(false);
  const [expanded, setWorkspacesOpen] = useState(false);
  const workspacesOpen = tab === 'share' || expanded;
  useEffect(() => { void source.refresh(); }, [source]);

  const enabled = status?.enabled === true;
  const editable = hostScreen && !reviewMode;
  const plusAdded = plusRelayAdded(plusStatus, status);
  const ownAdded = ownRelayAdded(status);
  const parts = partitionRemoteDevices(status?.devices);
  const plusDevices: Device[] = [...parts.plus, ...parts.reapprove.filter((d: Device) => d.via === 'plus')];
  const ownDevices: Device[] = [...parts.own, ...parts.reapprove.filter((d: Device) => d.via !== 'plus')];
  const locked = lockedReason(status);
  const paused = status?.plus?.paused;
  const pendingRequests = hostScreen ? status?.pairing?.requests?.length ?? 0 : 0;

  // 承認のダイアログが出るので、端末を追加する窓は閉じる
  useEffect(() => { if (pendingRequests > 0) setDeviceFor(null); }, [pendingRequests]);

  function closeAll() { source.clearMessage(); source.cancelPcWorkspaceShare(); setAdding(false); setOwnForm(false); setRemoving(null); }

  function relayName(which: 'plus' | 'own') {
    return which === 'plus' ? t('settings.remote.groups.plus') : status?.relayUrl ? relayHost(status.relayUrl) : t('settings.remote.groups.own');
  }

  function plusSub() {
    const line = plusRemoteLine(plusStatus, status);
    if (line.kind === 'ok') return plusStatus?.account?.email ? t('settings.remote.relays.connected', { where: plusStatus.account.email }) : t('settings.remote.relays.connectedPlain');
    if (line.kind === 'getPlus' && inMobileShell()) return <Warn>{t('settings.remote.plus.account')}</Warn>;
    return line.kind === 'text' || line.kind === 'settings' ? <Warn>{line.text}</Warn> : line.text;
  }
  function ownSub() {
    if (connectionFailed(status)) return <Warn>{t('settings.remote.failed')}</Warn>;
    if (status?.connection?.state === 'connected') return t('settings.remote.relays.ownConnected');
    if (status?.configured === false || !status?.relayUrl) return t('settings.remote.state.notSet');
    return t('settings.remote.plus.connecting');
  }

  const approver = (by?: string, byName?: string) => approverName(by, byName, host.remote ? host.name : undefined);
  const method = (via?: string) => via === 'plus' ? t('settings.remote.groups.plus') : t('settings.remote.groups.own');
  const foldOf = (key: string) => ({ open: detail === key, onToggle: () => setDetail(detail === key ? '' : key), title: t('settings.remote.relays.detail') });

  // 描き直しのたびに部品の型が変わると行が作り直され、押したボタンから焦点が外れる。関数として呼んで同じ型のまま描く
  function renderDevice(device: Device, orphan = false) {
    const row = deviceRow(device, status);
    const key = `device:${device.id}`;
    const stateText = device.reapprove ? t('settings.remote.groups.reapprove')
      : orphan ? t('settings.remote.relays.orphanState')
      : row.offline ? t('settings.remote.offline') : device.connected ? t('settings.remote.relays.online') : '';
    return <Fragment key={device.id}>
      <SettingRow unlisted item="remote.connection" icon={<DeviceIcon name={row.icon} />} label={device.id === source.selfDeviceId ? t('settingsHost.self') : row.name} description={stateText} fold={foldOf(key)}>
        <Button className="btn" disabled={busy || reviewMode} onClick={() => setRemoving({ kind: 'device', id: device.id })}>{t('settings.remote.relays.detach')}</Button>
      </SettingRow>
      {host.remote && removing?.kind === 'device' && removing.id === device.id &&
        <RemoveConfirm source={source} state={state} t={t} removing={removing} relayName={relayName} onClose={closeAll} />}
      {detail === key && <Details pairs={[
        [t('settings.remote.detail.method'), method(device.via)],
        [t('settings.remote.detail.relay'), device.via === 'plus' ? '' : relayHost(status?.relayUrl)],
        [t('settings.remote.detail.approvedBy'), device.reapprove ? '' : approver(device.approvedBy, device.approvedByName)],
        [t('settings.remote.detail.added'), device.createdAt ? dateText(device.createdAt) : ''],
        [t('settings.remote.detail.lastSeen'), device.lastSeenAt ? fmt.relative(device.lastSeenAt) : t('settings.remote.detail.never')],
      ]} />}
    </Fragment>;
  }

  function renderRelay({ which, icon, name, sub, extra, note, removable = true }: {
    which: 'plus' | 'own'; icon: string; name: string; sub: ReactNode; extra?: ReactNode; note?: string; removable?: boolean;
  }) {
    return <div className="hs-relay-group" data-relay={which} key={which}>
      <SettingRow unlisted item="remote.connection" className="hs-relay" icon={<DeviceIcon name={icon} />} label={name} description={sub}>
        {extra}
        {editable && <>
          {shows('remote.pair') && <Button className="btn" disabled={busy} onClick={() => setDeviceFor(which)}>{t('settings.remote.addDevice')}</Button>}
          {which === 'own' && <Button className="btn" disabled={busy} onClick={() => setOwnForm(true)}>{t('settings.remote.relay.edit')}</Button>}
          {removable && <Button className="btn" disabled={busy} onClick={() => setRemoving({ kind: 'relay', which })}>{t('settings.remote.relays.detach')}</Button>}
        </>}
      </SettingRow>
      {note && <p className="setting-note">{note}</p>}
    </div>;
  }

  const plusLine = plusRemoteLine(plusStatus, status);
  const noRelays = !plusAdded && !ownAdded;
  // 中継先を外したあとも、その中継で登録した端末は残る。つながっていない中継の端末として取り消せるようにする
  const devices = [...(plusAdded ? plusDevices : []), ...(ownAdded ? ownDevices : [])];
  const orphans: Device[] = [...(plusAdded ? [] : plusDevices), ...(ownAdded ? [] : ownDevices)];
  const relayStored = Boolean((status?.relayUrl && !status.relayUrlFromEnv) || (status?.hasEnrollSecret && !status.enrollSecretFromEnv));
  const plusSettled = hostScreen && plusStatus?.signedIn && plusStatus.host?.state === 'registered' && plusStatus.host.hostId;
  const thisPcId: string = plusSettled ? plusStatus.host.hostId : '';
  const account = plusStatus?.signedIn ? plusStatus.uid ?? plusStatus.account?.email : null;
  const pcEntry = thisPcId ? state.pcWorkspaces[thisPcId] : undefined;
  const pcRows: PcWorkspace[] = pcEntry?.account === account ? pcEntry.rows : [];
  const pcBusy = pcEntry?.account === account && pcEntry.busy === true;
  const pcFailed = pcEntry?.account === account && pcEntry.error === true;
  const focusedFor = useRef('');
  const focusBox = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (workspacesOpen && thisPcId) void source.loadPcWorkspaces(thisPcId);
  }, [source, thisPcId, workspacesOpen]);
  useEffect(() => {
    if (!focusWorkspace || !thisPcId || focusedFor.current === focusWorkspace) return;
    if (!workspacesOpen) { setWorkspacesOpen(true); return; }
    const box = focusBox.current;
    if (!box) return;
    focusedFor.current = focusWorkspace;
    box.scrollIntoView({ block: 'center' });
    box.focus();
  }, [focusWorkspace, thisPcId, workspacesOpen, pcRows, source]);

  function plusExtra(): ReactNode {
    if (plusLine.kind === 'login') return <Button className="btn" onClick={() => void source.loginPlus()}>{t('settings.remote.plus.loginButton')}</Button>;
    if (plusLine.kind === 'settings') return <Button className="btn" onClick={() => source.openPage('profile')}>{t('settings.remote.relays.openPlusSettings')}</Button>;
    if (plusLine.kind !== 'getPlus') return null;
    if (inMobileShell()) {
      return plusStatus?.urls?.profile ? <Button className="btn" onClick={() => openExternalLink(plusStatus.urls.profile)}>{t('settings.remote.relays.manageAccount')}</Button> : null;
    }
    return <Button className="btn" onClick={() => openExternalLink(new URL('/plus', plusStatus?.urls?.account).href)}>{plusLine.text}</Button>;
  }

  return <section className="hs-section">
    {on('allow') && <>
    {!manage && <SettingSection title={t('settings.remote.relays.devices')}>
      {(status?.devices ?? []).map((d: Device) => renderDevice(d))}
    </SettingSection>}
    {manage && <>
    <SettingSection>
      <SettingRow item="remote.connection" label={t('settings.remote.allow')}
        description={<>{t('settings.remote.accessNotice')}{!enabled && <span className="hs-warn">{t('settings.remote.relays.gated')}</span>}</>}
        toggle={{ checked: enabled, disabled: busy || !status || !hostScreen, onChange: () => void source.toggleAllow() }} />
      {locked && <p className="setting-error" role="alert">{locked}</p>}
    </SettingSection>
    <div className={enabled ? 'hs-sub' : 'hs-sub hs-gated'} inert={!enabled}>
      <SettingSection title={t('settings.remote.relays.title')} help={t('settings.remote.relays.help')}
        actions={editable && <Button className="btn hs-add-small" disabled={busy} onClick={() => setAdding(true)}><PlusIcon />{t('settings.remote.relays.add')}</Button>}>
        {noRelays && <p className="setting-note">{t('settings.remote.relays.empty')}</p>}
        {plusAdded && renderRelay({ which: 'plus', icon: 'plus', name: t('settings.remote.groups.plus'), sub: plusSub(), extra: plusExtra() })}
        {ownAdded && renderRelay({ which: 'own', icon: 'server', name: relayName('own'), sub: ownSub(),
          removable: relayStored, note: relayStored ? undefined : t('settings.remote.relays.removeRelayEnv', { name: relayName('own') }) })}
        {paused?.until && <div className="hs-actions-row">
          <p className="setting-error">{t('settings.remote.plus.paused', { time: fmt.dateTime(paused.until, { hour: 'numeric', minute: '2-digit' }) })}</p>
          {editable && <Button className="btn" disabled={busy} onClick={() => void source.resumePlus()}>{t('settings.remote.plus.resume')}</Button>}
        </div>}
      </SettingSection>
      {devices.length > 0 && <SettingSection title={t('settings.remote.relays.devices')}>
        {devices.map(device => renderDevice(device))}
      </SettingSection>}
    </div>
    {orphans.length > 0 && <div data-orphans>
      <SettingSection title={t('settings.remote.relays.orphanTitle')} help={t('settings.remote.relays.orphanHint')}>
        {orphans.map(device => renderDevice(device, true))}
      </SettingSection>
    </div>}
    </>}
    {(status?.revoked ?? []).length > 0 && <div className="hs-revoked">
      <Button className="hs-revoked-toggle" aria-expanded={revokedOpen} onClick={() => setRevokedOpen(!revokedOpen)}>
        {t('settings.remote.groups.revoked', { n: status.revoked.length })}<FoldMark />
      </Button>
      {revokedOpen && status.revoked.map((k: Revoked) => {
        const key = `revoked:${k.key}`;
        return <Fragment key={k.key}>
          <SettingRow unlisted item="remote.connection" icon={<DeviceIcon name={deviceRow({ id: k.key, name: k.name, platform: k.platform }, status).icon} />} label={k.name || t('settings.remote.devices.unnamed')}
            description={k.revokedAt ? formatJaSpacing(t('settings.remote.detail.revokedOn', { date: shortDate(k.revokedAt) })) : undefined} fold={foldOf(key)}>
            <Button className="btn" disabled={busy || reviewMode} onClick={() => void source.hideRevoked(k.key)}>{t('settings.remote.detail.hideRevoked')}</Button>
          </SettingRow>
          {detail === key && <Details pairs={[
            [t('settings.remote.detail.method'), method(k.via)],
            [t('settings.remote.detail.approvedBy'), approver(k.approvedBy, k.approvedByName)],
            [t('settings.remote.detail.revokedAt'), k.revokedAt ? dateText(k.revokedAt) : ''],
            [t('settings.remote.detail.revokedBy'), approver(k.by, k.byName)],
          ]} />}
        </Fragment>;
      })}
    </div>}
    {!manage && <p className="setting-note">{t('settingsHost.relay', { name: host.name ?? '' })}</p>}
    </>}
    {message && !adding && !ownForm && !removing && !state.pendingRemoval && <p className="setting-error" role="alert">{message}</p>}
    {on('share') && hostScreen && (hostsOpenable || thisPcId) && <div className="hs-sub">
      {thisPcId && <>
        {tab === 'share' ? <SettingSection title={t('settings.remote.workspaces.title')} /> : <SettingRow item="remote.connection" label={t('settings.remote.workspaces.title')} description={status?.hostName || undefined}>
          <Button className="btn" aria-expanded={workspacesOpen} aria-label={t('settings.remote.workspaces.button', { name: status?.hostName || t('settings.remote.detail.thisPc') })}
            onClick={() => setWorkspacesOpen(!workspacesOpen)}>
            {t('settings.remote.relays.detail')}
          </Button>
        </SettingRow>}
        {workspacesOpen && <fieldset className="hs-workspaces" aria-busy={pcBusy} aria-label={t('settings.remote.workspaces.title')}>
          {pcRows.map(w => {
            const name = isPersonalKind(w.kind) ? t('settings.remote.workspaces.personal') : w.name;
            return <SettingRow key={w.id} item="remote.connection" unlisted pressable strong label={name}
              description={w.reason === 'pc_not_allowed' ? t('settings.remote.workspaces.pcNotAllowed') : undefined}>
              <Switch aria-label={name} checked={w.enabled} disabled={pcBusy || w.reason !== null} data-workspace={w.id}
                ref={w.id === focusWorkspace ? focusBox : undefined}
                onClick={() => void source.requestPcWorkspace(thisPcId, w, !w.enabled)} />
            </SettingRow>;
          })}
          {pcBusy && pcRows.length === 0 && <p className="setting-note" role="status">{t('settings.remote.workspaces.loading')}</p>}
          {pcFailed && <p className="setting-error" role="alert">{t('settings.remote.workspaces.failed')}</p>}
        </fieldset>}
      </>}
      {hostsOpenable && <SettingRow item="remote.connection" label={t('settings.remote.relays.workspaceHost')}>
        <Button className="btn" onClick={() => source.workspaceHosts?.open()}>{t('settings.remote.relays.workspaceLink')}</Button>
      </SettingRow>}
    </div>}
    {on('hosts') && source.hasOtherPcs && <OtherPcs source={source} t={t} />}
    {on('hosts') && inMobileShell() && typeof remoteBridge(window)?.openPair === 'function' && (
      <div className="hs-sub" id="hs-other-pcs">
        <div className="hs-sub-head">
          <h4>{t('settings.workspace.addOwnRelay')}</h4>
          <Button className="btn" data-fk="add" onClick={() => void remoteBridge(window)?.openPair?.()}>
            {t('settings.remote.relays.addAction')}
          </Button>
        </div>
        <p className="setting-note">{t('settings.workspace.addOwnRelayHint')}</p>
      </div>
    )}

    {adding && !ownForm && <AddRelay source={source} state={state} t={t} plusAdded={plusAdded} ownAdded={ownAdded}
      onOwn={() => setOwnForm(true)} onClose={closeAll} />}
    {ownForm && <OwnRelayForm source={source} state={state} t={t} onClose={closeAll} />}
    {deviceFor && <AddDevice source={source} state={state} t={t} which={deviceFor} onClose={() => setDeviceFor(null)} />}
    {!host.remote && removing && <RemoveConfirm source={source} state={state} t={t} removing={removing} relayName={relayName} onClose={closeAll} />}
    {state.pendingRemoval && <ConfirmDialog danger
      title={formatJaSpacing(t('settings.remote.hosts.detachTitle', { host: state.pendingRemoval.name }))}
      message={formatJaSpacing(state.pendingRemoval.count == null
        ? t('settings.remote.hosts.detachUnknown', { host: state.pendingRemoval.name })
        : state.pendingRemoval.count === 0 ? t('settings.remote.hosts.detachEmpty', { host: state.pendingRemoval.name })
        : t('settings.remote.hosts.detachBody', { host: state.pendingRemoval.name, count: state.pendingRemoval.count }))}
      confirmLabel={t('settings.remote.relays.detach')} confirmDisabled={busy} error={message || undefined}
      onConfirm={() => void source.confirmRemoveHost()} onClose={() => source.cancelRemoveHost()} />}
    {state.pendingShare && <ConfirmDialog
      title={t('settings.remote.workspaces.shareConfirmTitle')}
      message={t('settings.remote.workspaces.shareConfirmBody', { name: state.pendingShare.workspace.name })}
      confirmLabel={t('settings.remote.workspaces.shareConfirmAction')}
      confirmDisabled={busy}
      onConfirm={() => void source.confirmPcWorkspaceShare()}
      onClose={() => source.cancelPcWorkspaceShare()} />}
  </section>;
}

/** 中継先を足す窓。Pleiad Plus と、自分の中継サーバー */
function AddRelay({ source, state, t, plusAdded, ownAdded, onOwn, onClose }: {
  source: RemoteSettingsSource; state: State; t: Translate; plusAdded: boolean; ownAdded: boolean; onOwn: () => void; onClose: () => void;
}) {
  const { status, plusStatus, busy, message } = state;
  const titleId = useId();
  const line = plusRemoteLine(plusStatus, status);
  const mode = plusRemoteToggleMode(plusStatus, status);
  let plusAction: ReactNode;
  if (plusAdded) plusAction = <Button className="btn" disabled>{t('settings.remote.relays.plusAdded')}</Button>;
  else if (line.kind === 'login') plusAction = <Button className="btn" onClick={() => void source.loginPlus()}>{t('settings.remote.plus.loginButton')}</Button>;
  else if (line.kind === 'getPlus') {
    plusAction = inMobileShell() ? null
      : <Button className="btn" onClick={() => openExternalLink(new URL('/plus', plusStatus?.urls?.account).href)}>{line.text}</Button>;
  } else if (line.kind === 'text' || line.kind === 'settings' || mode === 'disabled') plusAction = <small className="hs-warn">{line.text}</small>;
  else plusAction = <Button className="btn" disabled={busy} onClick={() => void source.setPlusConnect(true).then(() => { if (!source.getSnapshot().message) onClose(); })}>{t('settings.remote.relays.addAction')}</Button>;
  return <Dialog className="confirm-dialog hs-add-dialog" label={t('settings.remote.relays.addTitle')} labelledBy={titleId} onClose={onClose}>
    <header className="hs-dialog-head"><h2 id={titleId}>{t('settings.remote.relays.addTitle')}</h2><DialogClose onClose={onClose} /></header>
    <div className="hs-dialog-body">
      {plusRemoteShown(plusStatus, status) && <SettingRow item="remote.connection" unlisted icon={<DeviceIcon name="plus" />} label={t('settings.remote.groups.plus')}
        description={t('settings.remote.relays.plusHint')}>{plusAction}</SettingRow>}
      <SettingRow item="remote.connection" unlisted icon={<DeviceIcon name="server" />} label={t('settings.remote.groups.own')} description={t('settings.remote.relays.ownHint')}>
        <Button className="btn" disabled={busy} onClick={onOwn}>{ownAdded ? t('settings.remote.relay.edit') : t('settings.remote.relays.addAction')}</Button>
      </SettingRow>
      {message && <p className="setting-error" role="alert">{message}</p>}
    </div>
  </Dialog>;
}

/** 自分の中継サーバーの URL と登録用の秘密 */
function OwnRelayForm({ source, state, t, onClose }: { source: RemoteSettingsSource; state: State; t: Translate; onClose: () => void }) {
  const { status, busy, message } = state;
  const [url, setUrl] = useState(status?.relayUrlFromEnv ? '' : status?.relayUrl ?? '');
  const [secret, setSecret] = useState('');
  const [host, setHost] = useState(status?.hostName ?? '');
  const urlLocked = status?.relayUrlFromEnv === true;
  const secretLocked = status?.enrollSecretFromEnv === true;
  const ready = Boolean((url.trim() || status?.relayUrl) && (secret.trim() || status?.hasEnrollSecret));

  function patch() {
    const out: Record<string, string> = {};
    if (!urlLocked && url.trim() !== (status?.relayUrlFromEnv ? '' : status?.relayUrl ?? '')) out.relayUrl = url.trim();
    if (host.trim() && host.trim() !== (status?.hostName ?? '')) out.hostName = host.trim();
    if (!secretLocked && secret.trim() !== '') out.enrollSecret = secret.trim();
    return out;
  }
  async function save() {
    const change = patch();
    if (Object.keys(change).length === 0 && !connectionFailed(status)) { onClose(); return; }
    if (await source.saveRelay(change)) onClose();
  }
  return <ConfirmDialog title={t('settings.remote.groups.own')} confirmLabel={status?.relayUrl ? t('settings.remote.relay.save') : t('settings.remote.relays.addAction')}
    confirmDisabled={busy || !ready} onConfirm={() => void save()} onClose={onClose} error={message || undefined}>
    <label className="confirm-dialog-field">
      <span>{t('settings.remote.relay.url')}</span>
      <Input type="url" name="relayUrl" value={url} disabled={urlLocked} placeholder="https://" autoComplete="off" spellCheck={false}
        onChange={event => setUrl(event.currentTarget.value)} />
      {urlLocked && <small>{t('settings.remote.relay.urlFromEnv')}</small>}
    </label>
    <label className="confirm-dialog-field">
      <span>{t('settings.remote.relay.secret')}</span>
      <Input type="password" name="enrollSecret" value={secret} disabled={secretLocked} autoComplete="off"
        placeholder={status?.hasEnrollSecret ? t('settings.remote.relay.secretSaved') : ''}
        onChange={event => setSecret(event.currentTarget.value)} />
      {secretLocked && <small>{t('settings.remote.relay.secretFromEnv')}</small>}
    </label>
    <label className="confirm-dialog-field">
      <span>{t('settings.remote.relay.hostName')}</span>
      <Input type="text" name="hostName" value={host} autoComplete="off" onChange={event => setHost(event.currentTarget.value)} />
    </label>
  </ConfirmDialog>;
}

/** 端末を追加する窓。自分の中継サーバーは QR とコード、Pleiad Plus は端末側の手順 */
function AddDevice({ source, state, t, which, onClose }: {
  source: RemoteSettingsSource; state: State; t: Translate; which: 'plus' | 'own'; onClose: () => void;
}) {
  const { status, plusStatus, offer, offerEnd, offerError, starting } = state;
  const titleId = useId();
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState('');
  const baseline = useRef(new Set<string>((status?.devices ?? []).filter((d: Device) => d.via === 'plus').map((d: Device) => d.id)));
  const connected = status?.enabled === true && status.connection?.state === 'connected';

  useEffect(() => { return () => source.closeOffer(); }, [source]);
  useEffect(() => {
    if (which === 'own' && connected && !offer && !offerEnd && !starting && !offerError) void source.startOffer();
  }, [source, which, connected, offer, offerEnd, starting, offerError]);
  useEffect(() => {
    if (!offer || offerEnd) return;
    const timer = setInterval(() => setNow(Date.now()), 1000); // wait: 「残り m:ss」の表示を 1 秒ごとに進める（離れたら止める）
    return () => clearInterval(timer);
  }, [offer, offerEnd]);

  const ended = offerEnd === 'expired' || offerEnd === 'cancelled' || (offer && !offerEnd && Date.parse(offer.expiresAt) <= now);

  async function copy() {
    setCopied(await writeClipboard(offer?.payload) ? t('settings.remote.pair.copied') : t('settings.remote.pair.copyFailed'));
  }

  let body: ReactNode;
  if (which === 'plus') {
    const line = plusRemoteLine(plusStatus, status);
    const newDevice = (status?.devices ?? []).find((d: Device) => d.via === 'plus' && !baseline.current.has(d.id));
    if (line.kind === 'login') body = <>
      <p className="rm-lead">{t('settings.remote.plus.signingIn')}</p>
      <Button className="btn btn-primary" onClick={() => void source.loginPlus()}>{t('settings.remote.plus.loginButton')}</Button>
    </>;
    else if (line.kind === 'getPlus' || line.kind === 'text' || line.kind === 'settings') body = <p className="hs-warn" role="alert">{line.text}</p>;
    else body = <>
      <ol className="rm-todo">
        <li className="done"><span className="rm-n"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7" /></svg></span>
          <span className="rm-rt"><span>{t('settings.remote.plus.todo.install.phone')}</span></span></li>
        <li className={newDevice ? 'done' : undefined}><span className="rm-n">{newDevice
          ? <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7" /></svg> : '2'}</span>
          <span className="rm-rt"><span>{t('settings.remote.plus.todo.login.phone')}</span>
            {plusStatus?.account?.email && <span className="rm-sub">{plusStatus.account.email}</span>}</span></li>
      </ol>
      {newDevice ? <p className="rm-live rm-live-ok" role="status">{t('settings.remote.wizard.done', { name: newDevice.name || t('settings.remote.devices.unnamed') })}</p>
        : <WaitLine>{t('settings.remote.plus.waiting.phone')}</WaitLine>}
    </>;
  } else if (offerError) {
    body = <><p className="hs-warn" role="alert">{offerError}</p>
      <Button className="btn btn-quiet" onClick={() => void source.startOffer()}>{t('settings.remote.pair.again')}</Button></>;
  } else if (!connected) {
    body = connectionFailed(status) ? <p className="hs-warn" role="alert">{t('settings.remote.failed')}</p> : <WaitLine>{t('settings.remote.wizard.connecting')}</WaitLine>;
  } else if (offerEnd === 'connecting') {
    body = <WaitLine>{t('settings.remote.pair.connecting')}</WaitLine>;
  } else if (ended) {
    body = <><p>{t('settings.remote.pair.expired')}</p>
      <Button className="btn btn-quiet" onClick={() => void source.startOffer()}>{t('settings.remote.pair.again')}</Button></>;
  } else if (!offer) {
    body = <WaitLine>{t('settings.remote.wizard.connecting')}</WaitLine>;
  } else {
    const qr = qrPath(offer.payload);
    body = <>
      <div className="hs-qr-row">
        <svg className="rm-qr" width="152" height="152" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={t('settings.remote.pair.qrLabel')} shapeRendering="crispEdges">
          <rect className="rm-qr-bg" width={qr.size} height={qr.size} /><path className="rm-qr-fg" d={qr.d} />
        </svg>
        <div className="rm-stack">
          <p className="rm-lead">{t('settings.remote.wizard.scan')}</p>
          <p className="rm-weak rm-left">{t('settings.remote.wizard.left', { time: remaining(offer.expiresAt, now) })}</p>
        </div>
      </div>
      <div className="rm-code">
        <span className="rm-code-v">{offer.payload}</span>
        <Button className="btn btn-quiet" onClick={() => void copy()}>{t('settings.remote.wizard.copy')}</Button>
      </div>
      {copied && <p className="rm-weak" role="status">{copied}</p>}
      <p className="hs-warn"><WarnMark />{t('settings.remote.fullAccess')}</p>
    </>;
  }
  const close = () => { source.closeOffer(); onClose(); };
  return <Dialog className="confirm-dialog hs-add-dialog" label={t('settings.remote.addDevice')} labelledBy={titleId} onClose={close}>
    <header className="hs-dialog-head"><h2 id={titleId}>{t('settings.remote.addDevice')}</h2><DialogClose onClose={close} /></header>
    <div className="hs-dialog-body">{body}</div>
  </Dialog>;
}

/** 中継先・端末を外す確認 */
function RemoveConfirm({ source, state, t, removing, relayName, onClose }: {
  source: RemoteSettingsSource; state: State; t: Translate; removing: Removing; relayName: (which: 'plus' | 'own') => string; onClose: () => void;
}) {
  const { status, busy, message } = state;
  const host = useHostView();
  if (removing.kind === 'relay') {
    const name = relayName(removing.which);
    // 自分の中継サーバーを外すと、この PC に保存した登録用の秘密も消える（環境変数の秘密は消えない）
    const secretGoes = removing.which === 'own' && status?.hasEnrollSecret && !status.enrollSecretFromEnv;
    return <ConfirmDialog danger title={t('settings.remote.relays.removeRelayTitle')}
      message={secretGoes ? t('settings.remote.relays.removeRelaySecret', { name }) : t('settings.remote.relays.removeRelay', { name })}
      confirmLabel={t('settings.remote.relays.detach')} confirmDisabled={busy} onClose={onClose} error={message || undefined}
      onConfirm={() => void (removing.which === 'plus' ? source.setPlusConnect(false) : source.removeRelay()).then(() => { if (!source.getSnapshot().message) onClose(); })} />;
  }
  const devices: Device[] = status?.devices ?? [];
  const device = devices.find(d => d.id === removing.id);
  if (!device) return null;
  const chained = chainedDevices(device.id, devices) as Device[];
  const tasks = [device, ...chained].reduce((sum, d) => sum + (d.agent?.active ?? 0), 0);
  const quoted = (d: Device) => t('settings.remote.devices.quoted', { name: d.name || t('settings.remote.devices.unnamed') });
  if (host.remote) {
    const name = device.id === source.selfDeviceId ? t('settingsHost.self') : device.name || t('settings.remote.devices.unnamed');
    return <div className="settings-revoke" role="group">
      <strong>{t('settingsHost.detach', { host: host.name ?? '', device: name })}
        {chained.length > 0 && t('settings.remote.devices.revokeChain', { names: chained.map(quoted).join('、') })}
        {tasks > 0 && <> {t('settings.remote.devices.revokeTasks', { count: tasks })}</>}
        {message}</strong>
      <Button className="btn" onClick={onClose}>{t('conn.cancel')}</Button>
      <Button className="btn btn-primary" disabled={busy} onClick={() => void source.revoke(device.id).then(() => {
        if (!source.getSnapshot().message) onClose();
      })}>{t('settings.remote.relays.detach')}</Button>
    </div>;
  }
  return <ConfirmDialog danger title={t('settings.remote.relays.removeDeviceTitle')} confirmLabel={t('settings.remote.relays.detach')} confirmDisabled={busy}
    onClose={onClose} error={message || undefined}
    message={<>
      {t('settings.remote.relays.removeDevice', { name: device.name || t('settings.remote.devices.unnamed') })}
      {chained.length > 0 && <><br />{t('settings.remote.devices.revokeChain', { names: chained.map(quoted).join('、') })}</>}
      {tasks > 0 && <><br />{t('settings.remote.devices.revokeTasks', { count: tasks })}</>}
    </>}
    onConfirm={() => void source.revoke(device.id).then(() => { if (!source.getSnapshot().message) onClose(); })} />;
}
