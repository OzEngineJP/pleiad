import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Controls';
import { Dialog, DialogClose } from '../components/Dialog';
import { formatStorageSize } from '../storage/size';
import { Icon } from './Icon';
import { pageName, type Page, type Place } from './model';
import type { PagesStore } from './pages-store';
import { withPlace } from './workspace-client';
import { levelName } from './sharing/api';

type Cut = { kind: string; pageId?: string; page?: string; databaseId?: string; database?: string; property?: string; block?: string };
type Plan = {
  to: Place; pages: number; databases: number; rows: number; attachments: number; attachmentBytes: number | null;
  comments: number | null; cut: Cut[]; overCapacity: boolean;
};
type Result = Plan & { rootIds: string[]; pageIds: Record<string, string>; keptOnPlus?: string[]; readOnly?: boolean };
type Usage = { usedBytes: number; limitBytes: number; remainingBytes: number };
type ShareSettings = { publications?: unknown[]; guests?: { used_by_name?: string | null; access?: string }[] };
type ShareGrants = { grants?: { name?: string | null; principal?: string; access: number }[]; memberDefault?: { effective: number } | null };
type ShareInfo = { page: string; settings?: ShareSettings; grants?: ShareGrants };
type PendingMove = { requestId: string; to: Place; pageIds: string[]; state: string };
type MoveStatus = {
  running?: { requestId: string; to: Place; pageIds?: string[]; done: number; total: number; stopping?: boolean; stoppable?: boolean } | null;
  /** The last move that ended with its result: what a dialog opened while that move ran shows when it ends */
  finished?: { requestId: string; to: Place; result: Result } | null;
  pending?: PendingMove[]; kept?: unknown[];
};

// i18n-dynamic: ui:workspacePages.move.
// i18n-dynamic: ui:workspacePages.sharing.
const PROGRESS_POLL_MS = 120; // wait: 移動の進み具合を画面に映す間隔
const DOWNLOAD_URL_REVOKE_MS = 1000; // wait: ブラウザーが保存要求を取り出すまで ZIP の URL を残す
const other = (place: Place): Place => place === 'pc' ? 'plus' : 'pc';
const moveTo = (place: Place) => t(place === 'pc' ? 'workspacePages.move.toPc' : 'workspacePages.move.toPlus');

/** The host refuses in English; these three are what a person meets in ordinary use, so the screen says them in its own words */
function moveFailure(failed: unknown) {
  const text = (failed as Error | undefined)?.message ?? '';
  if (text.startsWith('Another move is running')) return t('workspacePages.move.anotherRunning');
  if (text.startsWith('An earlier move of these pages has not finished')) return t('workspacePages.move.earlierUnfinished');
  if (text.startsWith('Pages changed while they were being moved')) return t('workspacePages.move.changedWhileMoving');
  return text || t('workspacePages.move.failed');
}

function cutText(entry: Cut) {
  if (entry.kind === 'relation') return t('workspacePages.move.cutRelation', { database: entry.database ?? '', property: entry.property ?? '' });
  if (entry.kind === 'column') return t('workspacePages.move.cutColumn', { database: entry.database ?? '', property: entry.property ?? '' });
  return t('workspacePages.move.cutBlock', { page: entry.page ?? '', block: entry.block ?? '' });
}

function countRows(plan: Plan) {
  const rows: ReactNode[] = [
    <div key="p" className="wp-move-line"><Icon name="page" /><span>{t('workspacePages.move.pages')}</span><strong>{plan.pages}</strong></div>,
  ];
  if (plan.databases) rows.push(<div key="d" className="wp-move-line"><Icon name="table" /><span>{t('workspacePages.move.databases')}</span><strong>{t('workspacePages.move.databaseCount', { count: plan.databases, rows: plan.rows })}</strong></div>);
  if (plan.attachments) rows.push(<div key="a" className="wp-move-line"><Icon name="upload" /><span>{t('workspacePages.move.attachments')}</span><strong>{plan.attachmentBytes === null
    ? t('workspacePages.move.attachmentCount', { count: plan.attachments })
    : t('workspacePages.move.attachmentCountBytes', { count: plan.attachments, size: formatStorageSize(plan.attachmentBytes) })}</strong></div>);
  return rows;
}

function shareRows(entries: ShareInfo[]) {
  const rows: ReactNode[] = [];
  const people = new Map<string, { name: string; access: string; page: string }>();
  const accessLabel = (access: number | string | undefined) => {
    const level = typeof access === 'number' ? levelName(access) : access;
    return level ? t(`workspacePages.sharing.${level}`) : '';
  };
  for (const entry of entries) {
    for (const grant of entry.grants?.grants ?? []) {
      const name = grant.name ?? grant.principal ?? '';
      if (name) people.set(`${entry.page}:${name}`, { name, access: accessLabel(grant.access), page: entry.page });
    }
    for (const guest of entry.settings?.guests ?? []) {
      const name = guest.used_by_name ?? '';
      if (name) people.set(`${entry.page}:${name}`, { name, access: accessLabel(guest.access), page: entry.page });
    }
  }
  const many = entries.length > 1;
  for (const person of people.values()) {
    const shown = many ? `${person.page} / ${person.name}` : person.name;
    rows.push(<div key={shown} className="wp-move-line"><Icon name="people" /><span>{shown}</span><strong>{person.access}</strong></div>);
  }
  for (const entry of entries) {
    if (entry.settings?.publications?.length) {
      const shown = many ? `${entry.page} / ${t('workspacePages.move.webPublication')}` : t('workspacePages.move.webPublication');
      rows.push(<div key={`${entry.page}:publication`} className="wp-move-line"><Icon name="link" /><span>{shown}</span><strong>{t('workspacePages.move.published')}</strong></div>);
    }
  }
  if (!rows.length) rows.push(<div key="none" className="wp-move-line"><Icon name="people" /><span>{t('workspacePages.move.noSharing')}</span></div>);
  return rows;
}

function zipCrc32() {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  return (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
}

function makeZip(files: Record<string, Uint8Array>) {
  const encoder = new TextEncoder();
  const crc32 = zipCrc32();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (value: number) => new Uint8Array([value & 255, value >>> 8 & 255]);
  const u32 = (value: number) => new Uint8Array([value & 255, value >>> 8 & 255, value >>> 16 & 255, value >>> 24 & 255]);
  for (const [path, data] of Object.entries(files)) {
    const name = encoder.encode(path);
    const crc = crc32(data);
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)]);
    const record = new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]);
    chunks.push(local, name, data);
    central.push(record, name);
    offset += local.length + name.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(Object.keys(files).length), ...u16(Object.keys(files).length), ...u32(size), ...u32(offset), ...u16(0)]);
  return new Blob([...chunks, ...central, end] as BlobPart[], { type: 'application/zip' });
}

function binary(value: string) {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

/** The move dialog: confirmation, progress (only "中止"), and the result with what was cut. */
export function MoveDialog({ store, pages, to, onClose, onOpen, openPlan }: {
  store: PagesStore; pages: Page[]; to: Place; onClose: () => void; onOpen?: (id: string) => void; openPlan?: () => void;
}) {
  const roots = pages.map(page => page.id);
  const title = pageName(pages[0] ?? { kind: 'page', title: '' });
  const [plan, setPlan] = useState<Plan>();
  const [usage, setUsage] = useState<Usage>();
  const [sharing, setSharing] = useState<ShareInfo[]>([]);
  const [result, setResult] = useState<Result>();
  const [running, setRunning] = useState<{ requestId: string; done: number; total: number }>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [interrupted, setInterrupted] = useState<PendingMove>();
  const [stopState, setStopState] = useState<'asked' | 'late' | 'failed'>();
  const [unstoppable, setUnstoppable] = useState(false);
  const [notice, setNotice] = useState('');
  const [abandoning, setAbandoning] = useState(false);
  // The move that ran (or runs) here: a move that stopped earlier can be continued from any dialog, in its own direction
  const [moved, setMoved] = useState<{ place: Place; own: boolean; count: number }>();
  const request = useRef('');
  // True while this dialog only watches a move that was started before it opened (another dialog or a reloaded screen started it)
  const following = useRef(false);
  const download = useRef<HTMLAnchorElement>(null);
  const client = store.client.places ? withPlace(store.client, 'plus') : store.client;

  useEffect(() => {
    const controller = new AbortController();
    void refreshInterrupted(true);
    store.client.request<Plan>('movePlan', { pageIds: roots, to }, { signal: controller.signal }).then(setPlan, failed => {
      if (!controller.signal.aborted) setError((failed as Error).message || t('workspacePages.move.failed'));
    });
    if (to === 'plus') client.request<Usage>('storageUsage', {}, { signal: controller.signal }).then(setUsage, () => {});
    if (to === 'pc') {
      Promise.all(pages.map(async page => {
        const shareClient = store.clientOf(page.id);
        const [settings, grants] = await Promise.all([
          shareClient.request<ShareSettings>('pageSharing', { action: 'settings', pageId: page.id }, { signal: controller.signal }).catch(() => undefined),
          shareClient.request<ShareGrants>('pageSharing', { action: 'grants', pageId: page.id }, { signal: controller.signal }).catch(() => undefined),
        ]);
        return { page: pageName(page), settings, grants };
      })).then(entries => { if (!controller.signal.aborted) setSharing(entries); });
    }
    return () => controller.abort();
  }, [store, to, roots.join()]);

  useEffect(() => {
    if (!running || result) return;
    const timer = window.setInterval(() => {
      void store.client.request<MoveStatus>('moveStatus', {}).then(status => {
        const now = status.running;
        // A watched move ends when the host no longer runs it; this dialog did not start it, so no request of its own brings the end
        if (following.current && now?.requestId !== request.current) { settle(status); return; }
        if (!now) return;
        setRunning(current => current ? { ...current, done: now.done, total: now.total } : current);
        if (now.stoppable === false) setUnstoppable(true);
      }).catch(() => {});
    }, PROGRESS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [Boolean(running), Boolean(result), store]);

  /** The watched move ended: its result if the host kept one, else the move that stopped half way, else the pages stayed where they were */
  function settle(status: MoveStatus) {
    const id = request.current;
    following.current = false;
    setRunning(undefined);
    const ended = status.finished?.requestId === id ? status.finished : undefined;
    if (ended) {
      setResult(ended.result);
      setInterrupted(undefined);
      request.current = '';
    } else {
      const pending = status.pending?.find(move => move.requestId === id);
      setInterrupted(pending);
      if (pending) setError(t('workspacePages.move.failed'));
      else { request.current = ''; setError(t('workspacePages.move.stopped')); }
    }
    store.retry('tree');
  }

  /** A move that stopped half way is still on the host: the same request ID finishes it, giving up puts the pages back. A move that still runs is watched from here (follow) */
  async function refreshInterrupted(follow = false) {
    const status = await store.client.request<MoveStatus>('moveStatus', {}).catch(() => undefined);
    const now = status?.running;
    if (follow && now?.requestId && !request.current) {
      const ids = now.pageIds ?? roots;
      request.current = now.requestId;
      following.current = true;
      setMoved({ place: now.to, own: now.to === to && ids.length === roots.length && ids.every(id => roots.includes(id)), count: ids.length });
      setUnstoppable(now.stoppable === false);
      setRunning({ requestId: now.requestId, done: now.done, total: now.total });
      return undefined;
    }
    const pending = status?.pending?.find(move => move.requestId === request.current) ?? status?.pending?.[0];
    setInterrupted(pending);
    if (pending) request.current = pending.requestId;
    return pending;
  }

  async function run(requestId: string, ids: string[], place: Place, total: number) {
    request.current = requestId;
    following.current = false;
    setError('');
    setNotice('');
    setStopState(undefined);
    setUnstoppable(false);
    setMoved({ place, own: place === to && ids.length === roots.length && ids.every(id => roots.includes(id)), count: ids.length });
    setRunning({ requestId, done: 0, total });
    try {
      const finished = await store.client.request<Result>('movePages', { pageIds: ids, to: place, requestId });
      setResult(finished);
      setInterrupted(undefined);
      request.current = '';
      setRunning(undefined);
      store.retry('tree');
    } catch (failed) {
      setRunning(undefined);
      const code = (failed as { code?: string }).code;
      setError(code === 'STOPPED' ? t('workspacePages.move.stopped') : moveFailure(failed));
      if (code === 'STOPPED') request.current = '';
      await refreshInterrupted();
      store.retry('tree');
    }
  }

  async function start() {
    if (!plan || plan.overCapacity) return;
    await run(request.current || crypto.randomUUID(), roots, to, Math.max(1, plan.pages + plan.attachments));
  }

  async function resume() {
    if (!interrupted) return;
    await run(interrupted.requestId, interrupted.pageIds, interrupted.to, Math.max(1, interrupted.pageIds.length));
  }

  async function giveUp() {
    if (!interrupted || abandoning) return;
    setAbandoning(true);
    try {
      const given = await store.client.request<{ keptOnPc?: string[]; leftOnPlus?: string[] }>('moveAbandon', { requestId: interrupted.requestId });
      request.current = '';
      setInterrupted(undefined);
      setError('');
      // Only a move that put every page back says so; what stayed where is said by place
      const notes = [
        given?.keptOnPc?.length ? t('workspacePages.move.givenUpKeptOnPc', { count: given.keptOnPc.length }) : '',
        given?.leftOnPlus?.length ? t('workspacePages.move.givenUpLeftOnPlus', { count: given.leftOnPlus.length }) : '',
      ].filter(Boolean);
      setNotice(notes.length ? notes.join(' ') : t('workspacePages.move.givenUp'));
      store.retry('tree');
    } catch (failed) {
      setError(moveFailure(failed));
    } finally { setAbandoning(false); }
  }

  async function stop() {
    if (!request.current || stopState === 'asked') return;
    setStopState('asked');
    try {
      const answer = await store.client.request<{ stopping?: boolean; stoppable?: boolean }>('moveStop', { requestId: request.current });
      if (answer?.stoppable === false || answer?.stopping === false) { setStopState('late'); setUnstoppable(true); }
    } catch { setStopState('failed'); }
  }

  async function exportZip() {
    if (!result || exporting) return;
    setExporting(true);
    try {
      const local = store.client.places ? withPlace(store.client, 'pc') : store.client;
      const answer = await local.request<{ files: Record<string, string>; attachments: Record<string, { bytes: string }> }>('exportMarkdown', { pageIds: result.rootIds });
      const encoder = new TextEncoder();
      const files: Record<string, Uint8Array> = {};
      for (const [path, text] of Object.entries(answer.files)) files[path] = encoder.encode(text);
      for (const [path, item] of Object.entries(answer.attachments)) files[path] = binary(item.bytes);
      const url = URL.createObjectURL(makeZip(files));
      const link = download.current;
      if (link) {
        link.href = url;
        link.download = `${title || 'pages'}.zip`;
        link.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_REVOKE_MS);
    } catch (failed) {
      setError((failed as Error).message || t('workspacePages.move.exportFailed'));
    } finally { setExporting(false); }
  }

  const direction = moved?.place ?? to;
  // What was planned and what the sharing screen listed are about this dialog's pages; a continued move of other pages has neither
  const own = moved?.own ?? true;
  const movedCounts: Plan = own && plan ? { ...plan, ...result! } : { to: direction, pages: Object.keys(result?.pageIds ?? {}).length,
    databases: 0, rows: 0, attachments: 0, attachmentBytes: null, comments: null, cut: result?.cut ?? [], overCapacity: false };
  const movingTitle = result ? t(direction === 'pc' ? 'workspacePages.move.donePc' : 'workspacePages.move.donePlus')
    : running ? t(direction === 'pc' ? 'workspacePages.move.movingPc' : 'workspacePages.move.movingPlus')
      : moveTo(to);
  // A move of other pages (watched or continued) is named by its count; this dialog's page title is not about it
  const subtitleCount = own ? pages.length : moved?.count ?? pages.length;
  const subtitle = subtitleCount > 1 ? t('workspacePages.move.pageCount', { count: subtitleCount }) : own ? title : '';
  const close = running ? undefined : onClose;
  return <Dialog label={movingTitle} onClose={close} dismissOutside={!running} className="wp-sharing wp-move-dialog">
    <a ref={download} className="wp-sr-only" aria-hidden="true" />
    <header className="wp-sharing-head">
      <div><h2>{movingTitle}</h2><p className="wp-sharing-sub">{subtitle}</p></div>
      {!running && <DialogClose onClose={onClose} />}
    </header>
    {error && <p className="wp-sharing-alert" role="alert">{error}</p>}
    {notice && <p className="wp-sharing-note" role="status">{notice}</p>}
    {running ? <div className="wp-move-progress" role="status">
      <div className="wp-move-bar"><span style={{ width: `${Math.min(100, running.total ? running.done / running.total * 100 : 0)}%` }} /></div>
      <p>{t('workspacePages.move.progress', { done: running.done, total: running.total })}</p>
      {(stopState === 'late' || unstoppable) && <p className="wp-sharing-note">{t('workspacePages.move.stopLate')}</p>}
      {stopState === 'asked' && !unstoppable && <p className="wp-sharing-note">{t('workspacePages.move.stopAsked')}</p>}
      {stopState === 'failed' && <p className="wp-sharing-alert" role="alert">{t('workspacePages.move.stopFailed')}</p>}
      <div className="wp-sharing-actions"><Button type="button" className="btn" disabled={stopState === 'asked' || unstoppable} onClick={() => void stop()}>{t('workspacePages.move.stop')}</Button></div>
    </div> : result ? <>
      <section className="wp-move-section"><h3>{t('workspacePages.move.moved')}</h3>{countRows(movedCounts)}</section>
      {result.cut.length > 0 && <section className="wp-move-section"><h3>{t('workspacePages.move.removedRelations', { count: result.cut.length })}</h3>
        {result.cut.map((entry, index) => <div key={index} className="wp-move-line"><Icon name="link" /><span>{cutText(entry)}</span></div>)}
      </section>}
      {direction === 'pc' && own && <section className="wp-move-section"><h3>{t('workspacePages.move.removedThings')}</h3>{shareRows(sharing)}</section>}
      {result.keptOnPlus?.length ? <p className="wp-sharing-note">{t('workspacePages.move.keptOnPlus')}</p> : null}
      <div className="wp-sharing-actions">
        {direction === 'pc' && <Button type="button" className="btn" disabled={exporting} onClick={() => void exportZip()}>{t('workspacePages.move.export')}</Button>}
        <Button type="button" className="btn btn-primary" onClick={() => {
          const first = Object.values(result.pageIds)[0];
          onClose();
          if (first) onOpen?.(first);
        }}>{t('workspacePages.move.open')}</Button>
      </div>
    </> : interrupted ? <>
      <section className="wp-move-section"><h3>{t('workspacePages.move.interrupted')}</h3>
        <p className="wp-sharing-note">{t('workspacePages.move.interruptedBody', { count: interrupted.pageIds.length, place: moveTo(interrupted.to) })}</p>
      </section>
      <div className="wp-sharing-actions">
        <Button type="button" className="btn" disabled={abandoning} onClick={() => void giveUp()}>{t('workspacePages.move.giveUp')}</Button>
        <Button type="button" className="btn btn-primary" disabled={abandoning} onClick={() => void resume()}>{t('workspacePages.move.resume')}</Button>
      </div>
    </> : plan ? <>
      <section className="wp-move-section"><h3>{t('workspacePages.move.whatMoves')}</h3>{countRows(plan)}</section>
      {to === 'pc' && <section className="wp-move-section"><h3>{t('workspacePages.move.sharingRemoved')}</h3>{shareRows(sharing)}</section>}
      {plan.cut.length > 0 && <section className="wp-move-section"><h3>{t('workspacePages.move.cutRelationsTitle', { count: plan.cut.length })}</h3>
        {plan.cut.map((entry, index) => <div key={index} className="wp-move-line"><Icon name="link" /><span>{cutText(entry)}</span></div>)}
      </section>}
      {to === 'plus' && usage && <section className="wp-move-section"><h3>{t('workspacePages.move.plusCapacity')}</h3>
        <div className="wp-move-line"><Icon name="cloud" /><span>{plan.overCapacity
          ? <strong className="wp-move-short">{t('workspacePages.move.short', { size: formatStorageSize((plan.attachmentBytes ?? 0) - usage.remainingBytes) })}</strong>
          : t('workspacePages.move.after')}</span><strong>{t('workspacePages.move.capacity', { used: formatStorageSize(usage.usedBytes + (plan.attachmentBytes ?? 0)), limit: formatStorageSize(usage.limitBytes) })}</strong></div>
        {plan.overCapacity && openPlan && <div className="wp-move-plan"><Button type="button" className="btn" onClick={openPlan}>{t('workspacePages.move.planManage')}</Button></div>}
      </section>}
      {to === 'pc' && <p className="wp-move-pcnote">{t('workspacePages.move.onlyThisPc')}</p>}
      <div className="wp-sharing-actions"><Button type="button" className="btn btn-primary" disabled={plan.overCapacity} onClick={() => void start()}>{t('workspacePages.move.move')}</Button></div>
    </> : !error && <p className="wp-sharing-status" role="status">{t('workspacePages.actions.loading')}</p>}
  </Dialog>;
}

/** Whether a page can move: only between the two places of the personal workspace, never from a team workspace. */
export function moveTargetOf(page: Page | undefined, sections: boolean, plusReady: boolean): Place | undefined {
  if (!sections || !page?.place) return undefined;
  if (page.place === 'pc') return plusReady ? 'plus' : undefined;
  return 'pc';
}
