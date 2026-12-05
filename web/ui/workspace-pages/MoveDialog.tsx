import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Controls';
import { Dialog, DialogClose } from '../components/Dialog';
import { formatStorageSize } from '../storage/size';
import { Icon } from './Icon';
import { pageName, type Page, type Place } from './model';
import type { PagesStore } from './pages-store';
import { withPlace } from './workspace-client';

type Cut = { kind: string; pageId?: string; page?: string; databaseId?: string; database?: string; property?: string; block?: string };
type Plan = {
  to: Place; pages: number; databases: number; rows: number; attachments: number; attachmentBytes: number | null;
  comments: number | null; cut: Cut[]; overCapacity: boolean;
};
type Result = Plan & { rootIds: string[]; pageIds: Record<string, string>; keptOnPlus?: string[]; readOnly?: boolean };
type Usage = { usedBytes: number; limitBytes: number; remainingBytes: number };
type ShareSettings = { publications?: unknown[]; guests?: { used_by_name?: string | null; access?: string }[] };
type ShareGrants = { grants?: { name?: string | null; principal?: string; access: number }[]; memberDefault?: { effective: number } | null };

// i18n-dynamic: ui:workspacePages.move.
const PROGRESS_POLL_MS = 120; // wait: 移動の進み具合を画面に映す間隔
const other = (place: Place): Place => place === 'pc' ? 'plus' : 'pc';
const moveTo = (place: Place) => t(place === 'pc' ? 'workspacePages.move.toPc' : 'workspacePages.move.toPlus');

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

function shareRows(settings?: ShareSettings, grants?: ShareGrants) {
  const rows: ReactNode[] = [];
  const people = new Map<string, string>();
  for (const grant of grants?.grants ?? []) {
    const name = grant.name ?? grant.principal ?? '';
    if (name) people.set(name, String(grant.access));
  }
  for (const guest of settings?.guests ?? []) {
    const name = guest.used_by_name ?? '';
    if (name) people.set(name, guest.access ?? '');
  }
  for (const [name, access] of people) rows.push(<div key={name} className="wp-move-line"><Icon name="people" /><span>{name}</span><strong>{access}</strong></div>);
  if (settings?.publications?.length) rows.push(<div key="pub" className="wp-move-line"><Icon name="link" /><span>{t('workspacePages.move.webPublication')}</span><strong>{t('workspacePages.move.published')}</strong></div>);
  if (!rows.length && (settings || grants)) rows.push(<div key="share" className="wp-move-line"><Icon name="people" /><span>{t('workspacePages.move.sharing')}</span><strong>{t('workspacePages.move.removed')}</strong></div>);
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
  const [sharing, setSharing] = useState<{ settings?: ShareSettings; grants?: ShareGrants }>({});
  const [result, setResult] = useState<Result>();
  const [running, setRunning] = useState<{ requestId: string; done: number; total: number }>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const request = useRef('');
  const download = useRef<HTMLAnchorElement>(null);
  const client = store.client.places ? withPlace(store.client, 'plus') : store.client;

  useEffect(() => {
    const controller = new AbortController();
    store.client.request<Plan>('movePlan', { pageIds: roots, to }, { signal: controller.signal }).then(setPlan, failed => {
      if (!controller.signal.aborted) setError((failed as Error).message || t('workspacePages.move.failed'));
    });
    if (to === 'plus') client.request<Usage>('storageUsage', {}, { signal: controller.signal }).then(setUsage, () => {});
    if (to === 'pc') {
      const shareClient = store.clientOf(roots[0]);
      Promise.all([
        shareClient.request<ShareSettings>('pageSharing', { action: 'settings', pageId: roots[0] }, { signal: controller.signal }).catch(() => undefined),
        shareClient.request<ShareGrants>('pageSharing', { action: 'grants', pageId: roots[0] }, { signal: controller.signal }).catch(() => undefined),
      ]).then(([settings, grants]) => { if (!controller.signal.aborted) setSharing({ settings, grants }); });
    }
    return () => controller.abort();
  }, [store, to, roots.join()]);

  useEffect(() => {
    if (!running || result) return;
    const timer = window.setInterval(() => {
      void store.client.request<{ running?: { done: number; total: number } | null }>('moveStatus', {}).then(status => {
        if (status.running) setRunning(current => current ? { ...current, ...status.running } : current);
      }).catch(() => {});
    }, PROGRESS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [Boolean(running), Boolean(result), store]);

  async function start() {
    if (!plan || plan.overCapacity) return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setError('');
    setRunning({ requestId, done: 0, total: Math.max(1, plan.pages + plan.attachments) });
    try {
      const moved = await store.client.request<Result>('movePages', { pageIds: roots, to, requestId });
      setResult(moved);
      setRunning(undefined);
      store.retry('tree');
    } catch (failed) {
      setRunning(undefined);
      const code = (failed as { code?: string }).code;
      setError(code === 'STOPPED' ? t('workspacePages.move.stopped') : (failed as Error).message || t('workspacePages.move.failed'));
      store.retry('tree');
    }
  }

  async function stop() {
    if (!request.current) return;
    await store.client.request('moveStop', { requestId: request.current }).catch(() => {});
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
      URL.revokeObjectURL(url);
    } finally { setExporting(false); }
  }

  const movingTitle = result ? t(to === 'pc' ? 'workspacePages.move.donePc' : 'workspacePages.move.donePlus')
    : running ? t(to === 'pc' ? 'workspacePages.move.movingPc' : 'workspacePages.move.movingPlus')
      : moveTo(to);
  const close = running ? undefined : onClose;
  return <Dialog label={movingTitle} onClose={close} dismissOutside={!running} className="wp-sharing wp-move-dialog">
    <a ref={download} className="wp-sr-only" aria-hidden="true" />
    <header className="wp-sharing-head">
      <div><h2>{movingTitle}</h2><p className="wp-sharing-sub">{pages.length > 1 ? t('workspacePages.move.pageCount', { count: pages.length }) : title}</p></div>
      {!running && <DialogClose onClose={onClose} />}
    </header>
    {error && <p className="wp-sharing-alert" role="alert">{error}</p>}
    {running ? <div className="wp-move-progress" role="status">
      <div className="wp-move-bar"><span style={{ width: `${Math.min(100, running.total ? running.done / running.total * 100 : 0)}%` }} /></div>
      <p>{t('workspacePages.move.progress', { done: running.done, total: running.total })}</p>
      <div className="wp-sharing-actions"><Button type="button" className="btn" onClick={() => void stop()}>{t('workspacePages.move.stop')}</Button></div>
    </div> : result ? <>
      <section className="wp-move-section"><h3>{t('workspacePages.move.moved')}</h3>{countRows({ ...plan!, ...result })}</section>
      {result.cut.length > 0 && <section className="wp-move-section"><h3>{t('workspacePages.move.removedRelations', { count: result.cut.length })}</h3>
        {result.cut.map((entry, index) => <div key={index} className="wp-move-line"><Icon name="link" /><span>{cutText(entry)}</span></div>)}
      </section>}
      {to === 'pc' && <section className="wp-move-section"><h3>{t('workspacePages.move.removedThings')}</h3>{shareRows(sharing.settings, sharing.grants)}</section>}
      {result.keptOnPlus?.length ? <p className="wp-sharing-note">{t('workspacePages.move.keptOnPlus')}</p> : null}
      <div className="wp-sharing-actions">
        {to === 'pc' && <Button type="button" className="btn" disabled={exporting} onClick={() => void exportZip()}>{t('workspacePages.move.export')}</Button>}
        <Button type="button" className="btn btn-primary" onClick={() => {
          const first = Object.values(result.pageIds)[0];
          onClose();
          if (first) onOpen?.(first);
        }}>{t('workspacePages.move.open')}</Button>
      </div>
    </> : plan ? <>
      <section className="wp-move-section"><h3>{t('workspacePages.move.whatMoves')}</h3>{countRows(plan)}</section>
      {to === 'pc' && <section className="wp-move-section"><h3>{t('workspacePages.move.sharingRemoved')}</h3>{shareRows(sharing.settings, sharing.grants)}</section>}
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
