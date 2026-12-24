import { remoteBridge } from '../../../shell-bridge.mjs';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { createRemoteSettings } from '../../../remote-settings-source.mjs';
import {
  approverName, chainedDevices, connectionFailed, deviceRow, formatCode, lockedReason, ownRelayAdded, partitionRemoteDevices,
  plusRelayAdded, plusRemoteLine, plusRemoteShown, plusRemoteToggleMode, qrPath, relayHost, remaining,
} from '../../../remote-state.mjs';
import { fmt } from '../../../i18n.mjs';
import { openExternalLink } from '../../../link-open.mjs';
import { inMobileShell } from '../../../remote-shell.mjs';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Controls';
import { Dialog, DialogClose } from '../../components/Dialog';
import { Input } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow } from '../../patterns/SettingRow';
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

/** 中継先・端末の絵。Pleiad Plus は色つきのロゴ、そのほかは線の絵 */
function Icon({ name }: { name: string }) {
  if (name === 'plus') {
    return <svg className="hs-icon" viewBox="0 0 96 96" width="18" height="18" aria-hidden="true">
      <g transform="translate(0 -3)">
        <path className="hs-icon-fill-ink" d="M8 8H57C77 8 88 22 88 42C88 48 87 53 84 58C78 68 65 72 48 75L30 78C30 85 20 91 8 94V73C8 64 16 58 30 55L50 50C61 47 66 36 55 32H31C16 32 8 24 8 8Z" />
        <path className="hs-icon-fill-accent" d="M55 32C68 33 80 44 84 58C78 68 65 72 48 75L30 78V55L50 50C61 47 66 36 55 32Z" />
        <path className="hs-icon-fill-primary" d="M30 55V78C30 85 20 91 8 94V73C8 64 16 58 30 55Z" />
      </g>
    </svg>;
  }
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {name === 'server' && <><rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="18" height="6" rx="2" /><path d="M7 7h.01M7 17h.01" /></>}
    {name === 'phone' && <><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18h2" /></>}
    {name === 'tablet' && <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M11 18h2" /></>}
    {name === 'laptop' && <path d="M5 17V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10M2.5 19.5h19" />}
    {name === 'monitor' && <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M9 20h6M12 16v4" /></>}
  </svg>;
}

function Spinner() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" /><path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

function WaitLine({ children }: { children: ReactNode }) {
  return <p className="rm-wait" role="status"><Spinner />{children}</p>;
}

const dateText = (when: string) => fmt.dateTime(when, { year: 'numeric', month: 'long', day: 'numeric' });

/** WSL の区画の一覧を読み直す間隔（開いている間、実行中・停止に追いつく） */
const WSL_POLL_MS = 30_000;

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
  return <div className="hs-sub" id="hs-other-pcs">
    <div className="hs-sub-head">
      <h4>{t('settings.remote.relays.otherTitle')}</h4>
      <Button className="btn" data-fk="add" onClick={() => void source.openAddOtherPc()}>{t('settings.remote.addHost')}</Button>
    </div>
    <p className="hs-empty">{t('settings.remote.relays.otherHint')}</p>
    <div ref={body} className="hs-other" />
  </div>;
}

/** WSL のディストロの 1 行（desktop/wsl-connections.cjs の pleiad:wsl-hosts） */
type WslDistro = { hostId: string; name: string; state: string; awake?: boolean | null; nodeOk?: boolean | null; installed?: boolean | null };

/** WSL のディストロの行の添え書き（実行中・起動中・Node の判定・写したか） */
function wslStateText(d: WslDistro, t: Translate) {
  if (d.state === 'running') return t('settings.remote.wsl.running');
  if (d.state === 'starting') return t('settings.remote.wsl.starting');
  if (d.state === 'needNode') return t('settings.remote.wsl.needNode');
  if (d.state === 'unknown') return t('settings.remote.wsl.unknown');
  // 止まっているディストロは中を読まない（一覧を見ただけで WSL を起こさない）ので、写したかは分からないことがある
  if (d.installed === true) return t('settings.remote.wsl.installed');
  if (d.installed === false) return t('settings.remote.wsl.notInstalled');
  return t('settings.remote.wsl.stopped');
}

/** WSL（この PC の WSL の中の Pleiad。Windows の配布版だけ）。使うのは作業場所のホストから。ここは止める・写したファイルを消すだけ */
function WslHosts({ source, t }: { source: RemoteSettingsSource; t: Translate }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const wsl = state.wsl;
  const busyFor = wsl.busy;
  useEffect(() => {
    void source.refreshWsl();
    const timer = setInterval(() => void source.refreshWsl(), WSL_POLL_MS); // wait: 開いている間、実行中・停止に追いつくための読み直し
    return () => clearInterval(timer);
  }, [source]);
  if (wsl.phase === 'unavailable') return null;
  const working = busyFor !== '';
  return <div className="hs-sub" id="hs-wsl">
    <div className="hs-sub-head">
      <h4>{t('settings.remote.wsl.title')}</h4>
    </div>
    <p className="hs-empty">{t('settings.remote.wsl.hint')}</p>
    {wsl.phase === 'loading' && <p className="rm-wait" role="status"><Spinner /></p>}
    {wsl.phase === 'error' && <p className="hs-empty hs-warn" role="alert">{wsl.listError}</p>}
    {wsl.phase === 'ready' && wsl.distros.length === 0 && <p className="hs-empty">{t('settings.remote.wsl.empty')}</p>}
    {wsl.phase === 'ready' && wsl.distros.map((d: WslDistro) => {
      const busy = busyFor === d.name;
      // 写したと分かっているものだけ（止まっているディストロは中を読まないので分からない。消すために WSL を起こさない）
      const canRemove = d.installed === true && d.state !== 'starting';
      return <SettingRow key={d.name} icon={<Icon name="server" />} label={d.name} description={wslStateText(d, t)}>
        {busy
          ? <Spinner />
          : <>
              {d.state === 'running' && <Button className="btn" disabled={working} onClick={() => void source.stopWsl(d.name)}>
                {t('settings.remote.wsl.stop')}
              </Button>}
              {canRemove && <Button className="btn" disabled={working} title={t('settings.remote.wsl.removeHint')} onClick={() => void source.removeWsl(d.name)}>
                {t('settings.remote.wsl.remove')}
              </Button>}
            </>}
      </SettingRow>;
    })}
    {wsl.message && <p className="hs-empty hs-warn" role="alert">{wsl.message}</p>}
  </div>;
}

/** focusWorkspace: 入力欄の「この PC をつなぐ」から来たとき、この PC のワークスペースの一覧を開いて、その組織のチェックに焦点を当てる */
export function RemoteSettings({ source, t, focusWorkspace }: { source: RemoteSettingsSource; t: Translate; focusWorkspace?: string }) {
  return <HostRemote source={source} t={t} focusWorkspace={focusWorkspace} />;
}

function HostRemote({ source, t, focusWorkspace }: { source: RemoteSettingsSource; t: Translate; focusWorkspace?: string }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { status, plusStatus, hostScreen, reviewMode, busy, message } = state;
  const [adding, setAdding] = useState(false);
  const [ownForm, setOwnForm] = useState(false);
  const [deviceFor, setDeviceFor] = useState<'plus' | 'own' | null>(null);
  const [removing, setRemoving] = useState<Removing | null>(null);
  /** 詳しい項目を開いている端末（device:<id> / revoked:<key>）。1 つだけ */
  const [detail, setDetail] = useState('');
  const [workspacesOpen, setWorkspacesOpen] = useState(false);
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
    if (line.kind === 'getPlus' && inMobileShell()) return <span className="hs-warn">{t('settings.remote.plus.account')}</span>;
    return line.kind === 'text' || line.kind === 'settings' ? <span className="hs-warn">{line.text}</span> : line.text;
  }
  function ownSub() {
    if (connectionFailed(status)) return <span className="hs-warn">{t('settings.remote.failed')}</span>;
    if (status?.connection?.state === 'connected') return t('settings.remote.relays.ownConnected');
    if (status?.configured === false || !status?.relayUrl) return t('settings.remote.state.notSet');
    return t('settings.remote.plus.connecting');
  }

  const method = (via?: string) => via === 'plus' ? t('settings.remote.groups.plus') : t('settings.remote.groups.own');
  const detailToggle = (key: string) => <Button className="btn" aria-expanded={detail === key} onClick={() => setDetail(detail === key ? '' : key)}>{t('settings.remote.relays.detail')}</Button>;

  // 描き直しのたびに部品の型が変わると行が作り直され、押したボタンから焦点が外れる。関数として呼んで同じ型のまま描く
  function renderDevice(device: Device) {
    const row = deviceRow(device, status);
    const key = `device:${device.id}`;
    const stateText = device.reapprove ? t('settings.remote.groups.reapprove')
      : row.offline ? t('settings.remote.offline') : device.connected ? t('settings.remote.relays.online') : '';
    return <Fragment key={device.id}>
      <SettingRow className="hs-device" icon={<Icon name={row.icon} />} label={row.name} description={stateText}>
        {detailToggle(key)}
        <Button className="btn" disabled={busy || reviewMode} onClick={() => setRemoving({ kind: 'device', id: device.id })}>{t('settings.remote.relays.detach')}</Button>
      </SettingRow>
      {detail === key && <Details pairs={[
        [t('settings.remote.detail.method'), method(device.via)],
        [t('settings.remote.detail.relay'), device.via === 'plus' ? '' : relayHost(status?.relayUrl)],
        [t('settings.remote.detail.approvedBy'), device.reapprove ? '' : approverName(device.approvedBy, device.approvedByName)],
        [t('settings.remote.detail.added'), device.createdAt ? dateText(device.createdAt) : ''],
        [t('settings.remote.detail.lastSeen'), device.lastSeenAt ? fmt.relative(device.lastSeenAt) : t('settings.remote.detail.never')],
      ]} />}
    </Fragment>;
  }

  function renderRelay({ which, icon, name, sub, devices, extra, note, removable = true }: {
    which: 'plus' | 'own'; icon: string; name: string; sub: ReactNode; devices: Device[]; extra?: ReactNode; note?: string; removable?: boolean;
  }) {
    return <div className="hs-relay-group" data-relay={which} key={which}>
      <SettingRow className="hs-relay" icon={<Icon name={icon} />} label={name} description={sub}>
        {extra}
        {editable && <>
          <Button className="btn" disabled={busy} onClick={() => setDeviceFor(which)}>{t('settings.remote.addDevice')}</Button>
          {removable && <Button className="btn" disabled={busy} onClick={() => setRemoving({ kind: 'relay', which })}>{t('settings.remote.relays.detach')}</Button>}
        </>}
      </SettingRow>
      {note && <p className="hs-empty">{note}</p>}
      {devices.length > 0 && <div className="hs-devices">{devices.map(renderDevice)}</div>}
    </div>;
  }

  const plusLine = plusRemoteLine(plusStatus, status);
  const noRelays = !plusAdded && !ownAdded;
  // 中継先を外したあとも、その中継で登録した端末は残る。つながっていない中継の端末として取り消せるようにする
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
  const focusBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusWorkspace || !thisPcId || focusedFor.current === focusWorkspace) return;
    if (!workspacesOpen) { setWorkspacesOpen(true); void source.loadPcWorkspaces(thisPcId); return; }
    const box = focusBox.current;
    if (!box) return;
    focusedFor.current = focusWorkspace;
    box.scrollIntoView({ block: 'center' });
    box.focus();
  }, [focusWorkspace, thisPcId, workspacesOpen, pcRows, source]);

  function plusExtra(): ReactNode {
    if (plusLine.kind === 'login') return <Button className="btn" onClick={() => void source.loginPlus()}>{t('settings.remote.plus.loginButton')}</Button>;
    if (plusLine.kind === 'settings') return <Button className="btn" onClick={() => source.openPage('plus')}>{t('settings.remote.relays.openPlusSettings')}</Button>;
    if (plusLine.kind !== 'getPlus') return null;
    if (inMobileShell()) {
      return plusStatus?.urls?.profile ? <Button className="btn" onClick={() => openExternalLink(plusStatus.urls.profile)}>{t('settings.remote.relays.manageAccount')}</Button> : null;
    }
    return <Button className="btn" onClick={() => openExternalLink(new URL('/plus', plusStatus?.urls?.account).href)}>{plusLine.text}</Button>;
  }

  return <section className="hs-section">
    <SettingRow label={t('settings.remote.allow')}
      toggle={{ checked: enabled, disabled: busy || !status || !hostScreen, onChange: () => void source.toggleAllow() }} />
    {locked && <p className="mp-state" role="alert">{locked}</p>}
    {!enabled && status && <p className="hs-gate-note">{t('settings.remote.relays.gated')}</p>}
    <div className={enabled ? 'hs-sub' : 'hs-sub hs-gated'} inert={!enabled}>
      <div className="hs-sub-head">
        <h4>{t('settings.remote.relays.title')}</h4>
        {editable && <Button className="btn" disabled={busy} onClick={() => setAdding(true)}>{t('settings.remote.relays.add')}</Button>}
      </div>
      {noRelays && <p className="hs-empty">{t('settings.remote.relays.empty')}</p>}
      {plusAdded && renderRelay({ which: 'plus', icon: 'plus', name: t('settings.remote.groups.plus'), sub: plusSub(), devices: plusDevices, extra: plusExtra() })}
      {ownAdded && renderRelay({ which: 'own', icon: 'server', name: relayName('own'), sub: ownSub(), devices: ownDevices,
        removable: relayStored, note: relayStored ? undefined : t('settings.remote.relays.removeRelayEnv', { name: relayName('own') }) })}
      {paused?.until && <div className="hs-actions-row">
        <p className="hs-warn">{t('settings.remote.plus.paused', { time: fmt.dateTime(paused.until, { hour: 'numeric', minute: '2-digit' }) })}</p>
        {editable && <Button className="btn" disabled={busy} onClick={() => void source.resumePlus()}>{t('settings.remote.plus.resume')}</Button>}
      </div>}
    </div>
    {orphans.length > 0 && <div className="hs-sub" data-orphans>
      <div className="hs-sub-head"><h4>{t('settings.remote.relays.orphanTitle')}</h4></div>
      <p className="hs-empty">{t('settings.remote.relays.orphanHint')}</p>
      {orphans.map(renderDevice)}
    </div>}
    {(status?.revoked ?? []).length > 0 && <div className="hs-sub">
      <div className="hs-sub-head"><h4>{t('settings.remote.groups.revoked')}</h4></div>
      {status.revoked.map((k: Revoked) => {
        const key = `revoked:${k.key}`;
        return <Fragment key={k.key}>
          <SettingRow icon={<Icon name={deviceRow({ id: k.key, name: k.name, platform: k.platform }, status).icon} />} label={k.name || t('settings.remote.devices.unnamed')}
            description={k.revokedAt ? dateText(k.revokedAt) : undefined}>
            {detailToggle(key)}
            <Button className="btn" disabled={busy || reviewMode} onClick={() => void source.hideRevoked(k.key)}>{t('settings.remote.detail.hideRevoked')}</Button>
          </SettingRow>
          {detail === key && <Details pairs={[
            [t('settings.remote.detail.method'), method(k.via)],
            [t('settings.remote.detail.approvedBy'), approverName(k.approvedBy, k.approvedByName)],
            [t('settings.remote.detail.revokedAt'), k.revokedAt ? dateText(k.revokedAt) : ''],
            [t('settings.remote.detail.revokedBy'), approverName(k.by, k.byName)],
          ]} />}
        </Fragment>;
      })}
    </div>}
    {message && !adding && !ownForm && !removing && <p className="mp-state" role="alert">{message}</p>}
    {hostScreen && <div className="hs-sub">
      {source.openWorkspaceHosts && <SettingRow label={t('settings.remote.relays.workspaceHost')}>
        <Button className="btn" onClick={() => source.openWorkspaceHosts?.()}>{t('settings.remote.relays.workspaceLink')}</Button>
      </SettingRow>}
      {thisPcId && <>
        <SettingRow label={t('settings.remote.workspaces.title')} description={status?.hostName || undefined}>
          <Button className="btn" aria-expanded={workspacesOpen} aria-label={t('settings.remote.workspaces.button', { name: status?.hostName || t('settings.remote.detail.thisPc') })}
            onClick={() => { if (!workspacesOpen) void source.loadPcWorkspaces(thisPcId); setWorkspacesOpen(!workspacesOpen); }}>
            {t('settings.remote.relays.detail')}
          </Button>
        </SettingRow>
        {workspacesOpen && <fieldset className="hs-workspaces" aria-busy={pcBusy} aria-label={t('settings.remote.workspaces.title')}>
          {pcRows.map(w => <label key={w.id} className="hs-workspace">
            <Checkbox checked={w.enabled} disabled={pcBusy || w.reason !== null} data-workspace={w.id}
              ref={w.id === focusWorkspace ? focusBox : undefined}
              onChange={event => void source.requestPcWorkspace(thisPcId, w, event.currentTarget.checked)} />
            <span>{isPersonalKind(w.kind) ? t('settings.remote.workspaces.personal') : w.name}</span>
            {w.reason === 'pc_not_allowed' && <small>{t('settings.remote.workspaces.pcNotAllowed')}</small>}
          </label>)}
          {pcBusy && pcRows.length === 0 && <p className="hs-empty" role="status">{t('settings.remote.workspaces.loading')}</p>}
          {pcFailed && <p className="hs-empty hs-warn" role="alert">{t('settings.remote.workspaces.failed')}</p>}
        </fieldset>}
      </>}
    </div>}
    {source.hasOtherPcs && <OtherPcs source={source} t={t} />}
    {source.hasWsl && <WslHosts source={source} t={t} />}
    {inMobileShell() && typeof remoteBridge(window)?.openPair === 'function' && (
      <div className="hs-sub" id="hs-other-pcs">
        <div className="hs-sub-head">
          <h4>{t('settings.workspace.addOwnRelay')}</h4>
          <Button className="btn" data-fk="add" onClick={() => void remoteBridge(window)?.openPair?.()}>
            {t('settings.remote.relays.addAction')}
          </Button>
        </div>
        <p className="hs-empty">{t('settings.workspace.addOwnRelayHint')}</p>
      </div>
    )}

    {adding && !ownForm && <AddRelay source={source} state={state} t={t} plusAdded={plusAdded} ownAdded={ownAdded}
      onOwn={() => setOwnForm(true)} onClose={closeAll} />}
    {ownForm && <OwnRelayForm source={source} state={state} t={t} onClose={closeAll} />}
    {deviceFor && <AddDevice source={source} state={state} t={t} which={deviceFor} onClose={() => setDeviceFor(null)} />}
    {removing && <RemoveConfirm source={source} state={state} t={t} removing={removing} relayName={relayName} onClose={closeAll} />}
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
      {plusRemoteShown(plusStatus, status) && <SettingRow icon={<Icon name="plus" />} label={t('settings.remote.groups.plus')}
        description={t('settings.remote.relays.plusHint')}>{plusAction}</SettingRow>}
      <SettingRow icon={<Icon name="server" />} label={t('settings.remote.groups.own')} description={t('settings.remote.relays.ownHint')}>
        <Button className="btn" disabled={busy} onClick={onOwn}>{ownAdded ? t('settings.remote.relay.edit') : t('settings.remote.relays.addAction')}</Button>
      </SettingRow>
      {message && <p className="mp-state" role="alert">{message}</p>}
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
    try { await navigator.clipboard.writeText(offer?.payload ?? ''); setCopied(t('settings.remote.pair.copied')); }
    catch { setCopied(t('settings.remote.pair.copyFailed')); }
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
      <p className="hs-warn">⚠ {t('settings.remote.fullAccess')}</p>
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
  if (removing.kind === 'relay') {
    const name = relayName(removing.which);
    return <ConfirmDialog danger title={t('settings.remote.relays.removeRelayTitle')} message={t('settings.remote.relays.removeRelay', { name })}
      confirmLabel={t('settings.remote.relays.detach')} confirmDisabled={busy} onClose={onClose} error={message || undefined}
      onConfirm={() => void (removing.which === 'plus' ? source.setPlusConnect(false) : source.removeRelay()).then(() => { if (!source.getSnapshot().message) onClose(); })} />;
  }
  const devices: Device[] = status?.devices ?? [];
  const device = devices.find(d => d.id === removing.id);
  if (!device) return null;
  const chained = chainedDevices(device.id, devices) as Device[];
  const tasks = [device, ...chained].reduce((sum, d) => sum + (d.agent?.active ?? 0), 0);
  const quoted = (d: Device) => t('settings.remote.devices.quoted', { name: d.name || t('settings.remote.devices.unnamed') });
  return <ConfirmDialog danger title={t('settings.remote.relays.removeDeviceTitle')} confirmLabel={t('settings.remote.relays.detach')} confirmDisabled={busy}
    onClose={onClose} error={message || undefined}
    message={<>
      {t('settings.remote.relays.removeDevice', { name: device.name || t('settings.remote.devices.unnamed') })}
      {chained.length > 0 && <><br />{t('settings.remote.devices.revokeChain', { names: chained.map(quoted).join('、') })}</>}
      {tasks > 0 && <><br />{t('settings.remote.devices.revokeTasks', { count: tasks })}</>}
    </>}
    onConfirm={() => void source.revoke(device.id).then(() => { if (!source.getSnapshot().message) onClose(); })} />;
}
