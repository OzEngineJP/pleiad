import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { t } from '../../../i18n.mjs';
import { Button, Input, Select as SelectControl } from '../../components/Controls';
import { Dialog } from '../../components/Dialog';
import type { Database } from '../database/model';
import { pageName, type Page } from '../model';
import type { WorkspaceClient } from '../workspace-client';

// i18n-dynamic: workspacePages.sharing.
const label = (name: string) => t(`workspacePages.sharing.${name}`);
const roles = ['owner', 'admin', 'member', 'guest'];
const levels = ['read', 'comment', 'edit', 'share'];
const grantLevels = ['none', ...levels];
const date = (value: string) => new Date(value).toLocaleString();
type Policy = { webPublishing: boolean; guestInvites: boolean };
type Publication = { publication_id: string; view_id: string | null; expires_at: string | null; include_children: boolean; indexable: boolean };
type Guest = { invite_id: string; used_by: string | null; expires_at: string; access: string; include_children: boolean };
type Settings = { policy: Policy; publicDelivery?: boolean; publications: Publication[]; guests: Guest[] };
type Grants = { restricted: boolean; grants: { principal_kind: string; principal: string; access: number }[] };
type Invitation = { invite_id: string; mailto: string; link: string };

function Select({ name, choices, value, onChange }: {
  name: string; choices: string[]; value?: string; onChange?: (value: string) => void;
}) {
  return <label>{label(name)}<SelectControl name={name} defaultValue={value} onChange={event => onChange?.(event.target.value)}>
    {choices.map(key => <option value={key} key={key}>{label(key)}</option>)}
  </SelectControl></label>;
}

function Check({ name, value }: { name: string; value?: boolean }) {
  return <label className="wp-sharing-check"><Input type="checkbox" name={name} defaultChecked={value} />{label(name)}</label>;
}

function Form({ action, submit, children }: {
  action: string; submit: (data: FormData) => void; children: ReactNode;
}) {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(new FormData(event.currentTarget));
  }
  return <form onSubmit={onSubmit}>{children}<Button type="submit">{label(action)}</Button></form>;
}

const guestScope = (data: FormData) => ({ access: data.get('access'), includeChildren: data.has('children') });

export function ShareDialog({ page, client, onClose }: { page: Page; client: WorkspaceClient; onClose: () => void }) {
  const [settings, setSettings] = useState<Settings>();
  const [grants, setGrants] = useState<Grants>();
  const [views, setViews] = useState<Database['views']>([]);
  const [policy, setPolicy] = useState<Policy>();
  const [view, setView] = useState('');
  const [principalKind, setPrincipalKind] = useState('role');
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [invite, setInvite] = useState<Invitation>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  function send<T>(action: string, body?: unknown, id?: string, signal?: AbortSignal) {
    return client.request<T>('pageSharing', { action, pageId: page.id, id, body }, { signal });
  }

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
    setView(current => database?.views.some(item => item.id === current) ? current : database?.views[0]?.id ?? '');
    setRevision(current => current + 1);
  }

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    refresh(signal).catch(() => { if (!signal.aborted) setError('failed'); })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    const workspace = client.workspaces?.getState();
    if (workspace?.items.some(item => item.id === workspace.current && ['owner', 'admin'].includes(item.role))) {
      send<Policy>('policy', undefined, undefined, signal)
        .then(result => { if (!signal.aborted) setPolicy(result); })
        .catch(() => {});
    }
    return () => abort.abort();
  }, [client, page.id]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (error) {
      const status = (error as { status?: number }).status;
      setError(status === 403 ? 'forbidden' : status === 503 ? 'unavailable' : 'failed');
    } finally {
      setBusy(false);
    }
  }

  const selected = settings?.publications.find(item => (item.view_id ?? '') === view && (!item.expires_at || Date.parse(item.expires_at) > Date.now()));
  return <Dialog label={label('title')} onClose={onClose} className="wp-sharing">
    <header><h2>{label('title')}</h2><Button onClick={onClose}>{label('close')}</Button></header>
    <p>{pageName(page)}</p>
    {error && <p role="alert">{label(error)}</p>}
    {busy && <p role="status">{label('loading')}</p>}
    {settings && grants && <fieldset disabled={busy}>
      <section>
        <h3>{label('permissions')}</h3>
        <Form key={'inherit' + revision} action="save" submit={data => void run(() => send('inherit', { restricted: data.has('restricted') }))}>
          <Check name="restricted" value={grants.restricted} />
        </Form>
        {grants.grants.map(grant => <div className="wp-sharing-row" key={grant.principal_kind + ':' + grant.principal}>
          <span>{grant.principal_kind === 'role' ? label(grant.principal) : grant.principal} · {label(grantLevels[grant.access])}</span>
          <Button onClick={() => void run(() => send('grant', { kind: grant.principal_kind, principal: grant.principal, access: null }))}>{label('remove')}</Button>
        </div>)}
        <Form action="saveAccess" submit={data => void run(() => send('grant', {
          kind: principalKind, principal: String(data.get('principal') ?? data.get('role')).trim(), access: data.get('access'),
        }))}>
          <Select name="subject" choices={['role', 'uid']} onChange={setPrincipalKind} />
          {principalKind === 'role' ? <Select name="role" choices={roles} /> : <label>{label('uid')}<Input name="principal" required /></label>}
          <Select name="access" choices={grantLevels} value="read" />
        </Form>
      </section>
      <section>
        <h3>{label('guests')}</h3>
        {settings.policy.guestInvites ? <Form key={'invite' + (invite?.invite_id ?? '')} action="invite" submit={data => void run(async () => {
          setInvite(await send<Invitation>('invite', { email: data.get('email'), ...guestScope(data) }));
        })}>
          <label>{label('email')}<Input name="email" type="email" required maxLength={254} /></label>
          <Select name="access" choices={levels} />
          <Check name="children" />
        </Form> : <p>{label('invitesOff')}</p>}
        {invite && <div className="wp-sharing-row"><label>{label('inviteLink')}<Input readOnly value={invite.link} onFocus={event => event.currentTarget.select()} /></label>
          <a href={invite.mailto}>{label('openMail')}</a></div>}
        {settings.guests.map(item => <div key={item.invite_id + ':' + revision}>
          <strong>{item.used_by ?? (Date.parse(item.expires_at) <= Date.now() ? label('expired') : label('pending') + ' · ' + date(item.expires_at))}</strong>
          <Form action="saveAccess" submit={data => void run(() => send('guest', guestScope(data), item.invite_id))}>
            <Select name="access" choices={levels} value={item.access} /><Check name="children" value={item.include_children} />
          </Form>
          <Button onClick={() => void run(async () => {
            await send('revoke', undefined, item.invite_id);
            if (invite?.invite_id === item.invite_id) setInvite(undefined);
          })}>{label('revoke')}</Button>
        </div>)}
      </section>
      {page.kind !== 'row' && <section>
        <h3>{label('public')}</h3>
        {settings.publications.map(item => <div key={item.publication_id}>
          <strong>{item.view_id ? views.find(candidate => candidate.id === item.view_id)?.name ?? label('view')
            : label(item.include_children ? 'withChildren' : 'pageOnly')}</strong>
          <p>{item.expires_at ? date(item.expires_at) : label('never')} · {label(item.indexable ? 'indexable' : 'unlisted')}</p>
          {urls[item.publication_id] ? <div className="wp-sharing-row">
            <label>{label('link')}<Input value={urls[item.publication_id]} readOnly onFocus={event => event.currentTarget.select()} /></label>
            <a href={urls[item.publication_id]} target="_blank" rel="noreferrer">{label('open')}</a>
          </div> : <p>{label('reissueHint')}</p>}
          <Button onClick={() => void run(() => send('stop', undefined, item.publication_id))}>{label('stop')}</Button>
        </div>)}
        {settings.publicDelivery === false ? <p>{label('unavailable')}</p> : !settings.policy.webPublishing ? <p>{label('publishingOff')}</p>
          : (page.kind !== 'database' || views.length > 0) && <>
            {page.kind === 'database' && <label>{label('view')}<SelectControl value={view} onChange={event => setView(event.target.value)}>
              {views.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </SelectControl></label>}
            <Form key={view + ':' + revision} action={selected ? 'reissue' : 'publish'} submit={data => void run(async () => {
              const expiry = data.get('expires');
              const expiresIn = expiry === 'keepExpiry' && selected?.expires_at
                ? Math.max(1, Math.floor((Date.parse(selected.expires_at) - Date.now()) / 1000)) : Number(expiry) || null;
              const result = await send<{ publication_id: string; url: string }>('publish', {
                viewId: view || null, includeChildren: data.has('children'), indexable: data.has('indexable'),
                expiresIn,
              });
              setUrls(current => ({ ...current, [result.publication_id]: result.url }));
            })}>
              {page.kind !== 'database' && <Check name="children" value={selected?.include_children} />}
              <Check name="indexable" value={selected?.indexable} />
              <Select name="expires" choices={[...(selected?.expires_at ? ['keepExpiry'] : []), 'never', '86400', '604800', '2592000']} />
            </Form>
          </>}
      </section>}
      {policy && <section>
        <h3>{label('policy')}</h3>
        <Form action="save" submit={data => void run(async () => setPolicy(await send<Policy>('setPolicy', {
          webPublishing: data.has('webPublishing'), guestInvites: data.has('guestInvites'),
        })))}>
          <Check name="webPublishing" value={policy.webPublishing} />
          <Check name="guestInvites" value={policy.guestInvites} />
        </Form>
      </section>}
    </fieldset>}
  </Dialog>;
}
