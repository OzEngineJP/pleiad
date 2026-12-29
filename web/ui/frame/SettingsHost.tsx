import { ConfirmDialog } from '../patterns/ConfirmDialog';
import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { settingsDestination, saveSection, savePath } from '../data/settings-hosts.mjs';
import { RemoteSpinner } from '../components/RemoteSpinner';
import { Button } from '../components/Button';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { HostIcon, HostPickerList, type HostPickerItem } from '../patterns/HostPickerList';
import type { AppRoute } from './types';
import type { DesktopSettingsSources } from './desktopSettings';
import type { createSettingsConnection } from '../data/settings-connection.mjs';

type Connection = ReturnType<typeof createSettingsConnection>;
type Target = ReturnType<Connection['target']>;
type Row = HostPickerItem & { cloud?: boolean; last?: number };
type Sources = DesktopSettingsSources & { dispose?: () => void };
export interface SettingsHosts {
  watchList?(listener: () => void): () => void;
  admit?: (id: string) => Promise<unknown>;
  list(): Row[];
  own(): string;
  open(target: Target, page: string): Promise<Sources>;
  target(id: string): Target;
  subscribe(listener: () => void): () => void;
  jobs(id: string): { section: string; row?: string; error?: string }[];
  counts(): { byHost: Record<string, number> };
}

function HostButton({ watch, rows, row, remote, choose, scope, onScope }: {
  watch?: () => (() => void) | undefined; rows: Row[]; row: Row; remote: boolean; choose(id: string): void; scope?: string; onScope?: () => void;
}) {
  const [anchor, show] = useState<OverlayAnchor>();
  useEffect(() => anchor ? watch?.() : undefined, [anchor, watch]);
  const ref = useRef<HTMLButtonElement>(null);
  const selected = !scope || scope === 'host';
  return <>
    <Button ref={ref} className={`btn settings-host${scope && selected ? ' on' : ''}${remote ? ' away' : ''}`}
      aria-pressed={scope ? selected : undefined} aria-expanded={selected ? !!anchor : undefined}
      onClick={event => {
        if (!selected) return onScope?.();
        const rect = event.currentTarget.getBoundingClientRect();
        show(anchor ? undefined : { x: Math.max(8, rect.right - 312), y: rect.bottom + 5 });
      }}>
      {!scope && <HostIcon cloud={row.cloud} />}<span>{row.name}</span>
      {selected && <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" /></svg>}
    </Button>
    {anchor && <Popover anchor={anchor} opener={() => ref.current} onClose={() => show(undefined)}
      label={t('pattern.hostPicker.host')} className="settings-host-menu">
      <HostPickerList open actionMenu hosts={rows} mainHostId={row.id} childHostIds={[]}
        onOpenChange={() => show(undefined)} onSelectMain={id => { show(undefined); choose(id); }} />
    </Popover>}
  </>;
}

type View = { name?: string; button?: ReactNode; status?: ReactNode; blocked?: boolean; frozen?: boolean; sources?: Sources; remote?: boolean; away?: boolean };
export const HostView = createContext<View>({});
export const useHostView = () => useContext(HostView);

function date(at?: number) {
  return at ? new Date(at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

export function useSettingsHost(hosts: SettingsHosts | undefined, page: string, tab: string | undefined, scope: string | undefined,
  hostId: string | undefined, navigate: (route: AppRoute) => void, onScope: () => void) {
  const [, redraw] = useReducer(n => n + 1, 0);
  const [attempt, retry] = useReducer(n => n + 1, 0);
  const [opened, setOpened] = useState<{ page: string; id: string; sources?: Sources; failed?: boolean }>();
  useEffect(() => hosts?.subscribe(redraw), [hosts]);
  const own = hosts?.own();
  const selected = hostId || own;
  const { position, id } = settingsDestination(page, scope, selected, own, tab);
  const counts = hosts?.counts().byHost ?? {};
  const rows = (hosts?.list() ?? []).map(row => ({ ...row, cloud: !!row.cloud, permitted: true, available: true, tip: undefined,
    status: [row.ownerName, row.cloud && row.state === 'connecting' ? t('sessionContext.mcp.starting') : row.status,
      row.state === 'offline' && row.last ? t('settingsHost.last', { date: date(row.last) }) : '',
      counts[row.id] ? t('settingsHost.count', { n: counts[row.id], saving: t('chat.secretRequest.saving').replace(/…$/, '') }) : ''].filter(Boolean).join(' · '),
    ownerName: undefined }));
  const found = rows.find(row => row.id === selected);
  const row: Row = found ?? { id: selected ?? '', name: t('settingsHost.missing'), status: '' };
  const remote = id !== own;
  const target = remote && found ? hosts?.target(id) : undefined;
  const state = target?.pending.waiting() ? 'cloud-stopped' : target?.state ?? 'no-access';
  const ready = state === 'ready' || state === 'cloud-stopped';
  const current = opened?.page === page && opened.id === id ? opened : undefined;
  const frozen = !!current?.sources && (state === 'offline' || state === 'connecting');
  useLayoutEffect(() => {
    if (!hosts || !target || !ready) {
      if (!target) setOpened(undefined);
      return;
    }
    let alive = true;
    let loaded: Sources | undefined;
    setOpened(undefined);
    void hosts.open(target, page).then(sources => {
      if (!alive) return sources.dispose?.();
      loaded = sources;
      setOpened({ page, id, sources });
    }, () => { if (alive) setOpened({ page, id, failed: true }); });
    return () => { alive = false; loaded?.dispose?.(); };
  }, [hosts, target, page, id, ready, attempt]);
  const select = (hostId: string, path = tab ? [page, tab] : [page]) => navigate({ area: 'settings', path, hostId });
  const watch = useCallback(() => hosts?.watchList?.(redraw), [hosts]);
  const button = position && (rows.length > 1 || selected !== own) ?
    <HostButton watch={watch} key="host" rows={rows} row={row} remote={selected !== own} choose={id => select(id)} scope={scope} onScope={onScope} /> : null;
  const blocked = remote && !frozen && (!ready || !current?.sources);
  const name = scope === 'account' ? rows.find(item => item.id === own)?.name ?? t('pattern.scope.host') : row.name;
  const denied = !!target && state === 'no-access' || state === 'approval-required';
  const stopped = state === 'cloud-stopped';
  const snapshot = target?.pending.getSnapshot();
  const at = snapshot?.reads.get(saveSection(page, tab))?.at;
  const status = remote && (blocked || frozen || stopped) && <div className="settings-host-state" role="status">
    {frozen ? t('browser.video.stale') : state === 'connecting' || (ready && !current?.failed && blocked) ? t('chat.attach.host.loading')
      : denied ? <>{t('settingsHost.denied', { name })}{target && <Button className="btn" onClick={() => {
          if (hosts?.admit) void hosts.admit(id).then(target.retry, target.retry);
          else target.approve();
        }}>{t('settingsHost.approve')}</Button>}</>
      : state === 'update-required' ? t('settingsHost.update', { name })
      : blocked ? <><strong>{state === 'offline' ? t('settingsHost.offline', { name }) : t('settingsHost.failed', { name })}
        {row.last && <small>{t('settingsHost.last', { date: date(row.last) })}</small>}</strong>
        <Button className="btn" onClick={() => { target?.retry(); retry(); }}>{t('stopped.retry')}</Button></>
      : snapshot?.jobs.some((job: { error?: string }) => !job.error) ? <><RemoteSpinner />{t('composer.place.startingCloud')}</> :
        <>{at ? t('settingsHost.checked', { date: date(at) }) : t('composer.place.status.cloudStopped')}
          <Button className="btn" onClick={() => void target?.wake()}>{t('settingsHost.wake')}</Button></>}
  </div>;
  const pending = hosts && Object.entries(counts).map(([other, n]) => {
    if (other === id) return null;
    const jobs = hosts.jobs(other);
    const section = jobs[0]?.section;
    const destination = savePath(section, jobs[0]?.row);
    const values = { name: rows.find(r => r.id === other)?.name ?? t('settingsHost.missing'), n };
    return <div key={other} className="settings-host-state" role="status">
      {!jobs.some(job => job.error) && <RemoteSpinner />}
      {jobs.some(job => job.error) ? t('settingsHost.saveFailed', values) : t('settingsHost.saving', values)}
      <Button className="btn" onClick={() => select(other, destination)}>{t('settingsHost.view')}</Button>
    </div>;
  });
  const sources = remote ? current?.sources : undefined;
  // away: 見出しで別の PC を選んでいる。remote は読む宛先で、手元に固定するタブでは away でも false
  return { id, name, position, button, pending, status, blocked, frozen, sources, remote, away: selected !== own, kind: (target?.kind ?? (remote ? 'pc' : undefined)) as 'cloud' | 'pc' | undefined };
}

/** 権限を広げる操作は、確認を出した時点の宛先と変更を一緒に保持する。 */
export function usePermissionConfirmation() {
  const host = useHostView();
  const [pending, setPending] = useState<() => void>();
  const confirm = (broader: boolean, apply: () => void) => {
    if (host.remote && broader) setPending(() => apply);
    else apply();
  };
  const dialog = pending && <ConfirmDialog title={t('settingsHost.permission', { name: host.name ?? '' })}
    confirmLabel={t('settingsHost.permit')} onClose={() => setPending(undefined)}
    onConfirm={() => { setPending(undefined); pending(); }} />;
  return { confirm, dialog };
}
