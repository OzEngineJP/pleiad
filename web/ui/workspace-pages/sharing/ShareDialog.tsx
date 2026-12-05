import { useEffect, useState, type ReactNode } from 'react';
import { Button, Switch } from '../../components/Controls';
import { Dialog, DialogClose } from '../../components/Dialog';
import type { Database } from '../database/model';
import { pageName, type Page } from '../model';
import type { WorkspaceClient } from '../workspace-client';
import { CopyButton } from './CopyButton';
import { People } from './People';
import { Publishing } from './Publishing';
import { failure, label, levelName, sender, type Grants, type Invitation, type Policy, type Settings } from './api';

/** The address of the page in the window it is open in (a web address only: the desktop window has none to give). */
function pageLink() {
  return typeof location !== 'undefined' && /^https?:$/.test(location.protocol) ? location.href : undefined;
}

/** The person's own place on the page, for someone who cannot change the sharing: their permission and the link. */
function Viewer({ page }: { page: Page }) {
  const link = pageLink();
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

/** The sharing policy of the workspace, changed by an owner or an admin (Plus refuses anyone else). */
function PolicyPanel({ policy, busy, change }: { policy: Policy; busy: boolean; change: (next: Policy) => void }) {
  return <section className="wp-sharing-part" aria-labelledby="wp-sharing-policy">
    <h3 id="wp-sharing-policy">{label('policy')}</h3>
    <ul className="wp-sharing-list">
      {(['webPublishing', 'guestInvites'] as const).map(name => <li className="wp-sharing-row" key={name}>
        <div className="wp-sharing-who"><span className="wp-sharing-name">{label(name)}</span></div>
        <Switch checked={policy[name]} aria-label={label(name)} disabled={busy} onClick={() => change({ ...policy, [name]: !policy[name] })} />
      </li>)}
    </ul>
  </section>;
}

export function ShareDialog({ page, client, onClose }: { page: Page; client: WorkspaceClient; onClose: () => void }) {
  // Whoever can only read, comment or edit sees their own place; the people and the link are for those with full access. Plus decides it again on every request.
  const manage = (page.access ?? 0) >= 4 || page.viewer?.access === 'share';
  const [settings, setSettings] = useState<Settings>();
  const [grants, setGrants] = useState<Grants>();
  const [views, setViews] = useState<Database['views']>([]);
  const [policy, setPolicy] = useState<Policy>();
  const [policyOpen, setPolicyOpen] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [invitation, setInvitation] = useState<Invitation>();
  const [busy, setBusy] = useState(manage);
  const [error, setError] = useState('');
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
    if (admin) {
      send<Policy>('policy', undefined, undefined, signal)
        .then(result => { if (!signal.aborted) setPolicy(result); })
        .catch(() => {});
    }
    return () => abort.abort();
  }, [client, page.id, manage]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (failed) {
      setError(failure(failed));
    } finally {
      setBusy(false);
    }
  }

  // Why something is switched off by the workspace's policy, and for an admin the way to change that policy
  const reason = (text: string): ReactNode => <p className="wp-sharing-note wp-sharing-reason">{text}
    {admin && policy && <Button className="btn btn-quiet wp-sharing-policy" aria-expanded={policyOpen}
      onClick={() => setPolicyOpen(open => !open)}>{label('openPolicy')}</Button>}</p>;
  const link = pageLink();

  return <Dialog label={label('title')} onClose={onClose} className="wp-sharing">
    <header className="wp-sharing-head">
      <div><h2>{label('title')}</h2><p className="wp-sharing-sub">{pageName(page)}</p></div>
      <DialogClose onClose={onClose} />
    </header>
    {error && <p className="wp-sharing-alert" role="alert">{label(error)}</p>}
    {busy && !settings && <p className="wp-sharing-status" role="status">{label('loading')}</p>}
    {!manage ? <Viewer page={page} /> : settings && grants && <div className="wp-sharing-body" aria-busy={busy}>
      <People page={page} grants={grants} settings={settings} send={send} run={run} busy={busy} reason={reason}
        invitation={invitation} onInvited={setInvitation} />
      <Publishing page={page} settings={settings} views={views} send={send} run={run} busy={busy} reason={reason}
        urls={urls} onUrl={(id, url) => setUrls(current => ({ ...current, [id]: url }))} />
      {link && <div className="wp-sharing-actions"><CopyButton text={link} /></div>}
      {admin && policy && policyOpen && <PolicyPanel policy={policy} busy={busy} change={next => void run(async () => setPolicy(await send<Policy>('setPolicy', next)))} />}
    </div>}
  </Dialog>;
}
