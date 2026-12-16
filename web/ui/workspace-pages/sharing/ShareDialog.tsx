import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Controls';
import { Dialog, DialogClose } from '../../components/Dialog';
import type { Database } from '../database/model';
import { pageName, type Page } from '../model';
import { pageLink } from '../page-link';
import type { WorkspaceClient } from '../workspace-client';
import { CopyButton } from './CopyButton';
import { People } from './People';
import { Publishing } from './Publishing';
import { failure, label, levelName, sender, type Grants, type Invitation, type Settings } from './api';

/**
 * The link of the page being shared, made the one way every page link is (page-link.ts): a Plus page opens in the Plus web app with its
 * workspace, never at this window's address (a desktop window's is 127.0.0.1 with its sign-in token). It is the page's own id, so a panel
 * that shows a database row shares the row's page even while the address bar still shows the database.
 */
function shareLink(page: Page, workspaceId?: string) {
  const plus = page.place !== 'pc' && Boolean(workspaceId);
  if (!plus && (typeof location === 'undefined' || !/^https?:$/.test(location.protocol))) return;
  return pageLink(page, workspaceId);
}

/** The person's own place on the page, for someone who cannot change the sharing: their permission and the link. */
function Viewer({ page, workspaceId }: { page: Page; workspaceId?: string }) {
  const link = shareLink(page, workspaceId);
  const access = page.viewer?.access ?? levelName(page.access ?? 0);
  return <section className="wp-sharing-part" aria-labelledby="wp-sharing-you">
    <h3 id="wp-sharing-you">{label('yourAccess')}</h3>
    <ul className="wp-sharing-list"><li className="wp-sharing-row">
      <div className="wp-sharing-who"><span className="wp-sharing-name">{label('you')}</span>
        {page.viewer?.role && <span className="wp-sharing-meta">{label(page.viewer.role)}</span>}</div>
      <span className="wp-sharing-level">{label(access)}</span>
    </li></ul>
    <p className="wp-sharing-note">{label('viewerNote')}</p>
    {link && <div className="wp-sharing-actions"><CopyButton text={link} /></div>}
  </section>;
}

export function ShareDialog({ page, client, openPolicy, onClose }: {
  page: Page; client: WorkspaceClient; onClose: () => void;
  /** Goes to the workspace's sharing policy in the settings. The policy applies to the whole workspace, so it is never changed from inside this dialog. */
  openPolicy: (tenantId?: string) => void;
}) {
  // Whoever can only read, comment or edit sees their own place; the people and the link are for those with full access. Plus decides it again on every request.
  const manage = (page.access ?? 0) >= 4 || page.viewer?.access === 'share';
  const [settings, setSettings] = useState<Settings>();
  const [grants, setGrants] = useState<Grants>();
  const [views, setViews] = useState<Database['views']>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [invitation, setInvitation] = useState<Invitation>();
  const [busy, setBusy] = useState(manage);
  const [error, setError] = useState('');
  // Esc first takes back what is half done in the dialog (typed text, a picked person); only then does it close
  const takeBack = useRef<() => boolean>(() => false);
  const send = sender(client, page.id);
  const workspace = client.workspaces?.getState();
  const admin = Boolean(workspace?.items.some(item => item.id === workspace.current && ['owner', 'admin'].includes(item.role)));

  async function refresh(signal?: AbortSignal) {
    const [nextSettings, nextGrants, database] = await Promise.all([
      send<Settings>('settings', undefined, undefined, signal),
      send<Grants>('grants', undefined, undefined, signal),
      page.kind === 'database' ? client.request<Database>('getDatabase', { id: page.id }, { signal }) : undefined,
    ]);
    if (signal?.aborted) return;
    setSettings(nextSettings);
    setGrants(nextGrants);
    setViews(database?.views ?? []);
  }

  useEffect(() => {
    if (!manage) return;
    const abort = new AbortController();
    const { signal } = abort;
    refresh(signal).catch(() => { if (!signal.aborted) setError('failed'); })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [client, page.id, manage]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
      return true;
    } catch (failed) {
      setError(failure(failed));
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Why something is switched off by the workspace's policy. An admin is shown the way to the policy; anyone else is told to ask one.
  const reason = (text: string): ReactNode => <p className="wp-sharing-note wp-sharing-reason">{text}
    {admin
      ? <Button className="btn btn-quiet wp-sharing-policy" onClick={() => { onClose(); openPolicy(workspace?.current); }}>{label('openPolicy')}</Button>
      : <span>{label('askAdmin')}</span>}</p>;
  const link = shareLink(page, workspace?.current);

  return <Dialog label={label('title')} onClose={onClose} escape={() => !takeBack.current()} className="wp-sharing">
    <header className="wp-sharing-head">
      <div><h2>{label('title')}</h2><p className="wp-sharing-sub">{pageName(page)}</p></div>
      <DialogClose onClose={onClose} />
    </header>
    {error && <p className="wp-sharing-alert" role="alert">{label(error)}</p>}
    {busy && !settings && <p className="wp-sharing-status" role="status">{label('loading')}</p>}
    {!manage ? <Viewer page={page} workspaceId={workspace?.current} /> : settings && grants && <div className="wp-sharing-body" aria-busy={busy}>
      <People page={page} grants={grants} settings={settings} send={send} run={run} busy={busy} reason={reason}
        invitation={invitation} onInvited={setInvitation} takeBack={takeBack} />
      <Publishing page={page} settings={settings} views={views} send={send} run={run} busy={busy} reason={reason}
        urls={urls} onUrl={(id, url) => setUrls(current => ({ ...current, [id]: url }))} />
      {link && <div className="wp-sharing-actions"><CopyButton text={link} /></div>}
    </div>}
  </Dialog>;
}
