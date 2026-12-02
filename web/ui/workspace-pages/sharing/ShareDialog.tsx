import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { t } from '../../../i18n.mjs';
import { Button, Input, Select } from '../../components/Controls';
import { Dialog, DialogClose } from '../../components/Dialog';
import type { Database } from '../database/model';
import { pageName, type Page } from '../model';
import type { WorkspaceClient } from '../workspace-client';

// i18n-dynamic: workspacePages.sharing.
const label = (name: string) => t(`workspacePages.sharing.${name}`);
const roles = ['owner', 'admin', 'member', 'guest'];
const databaseRoles = roles.filter(role => role !== 'guest');
const levels = ['read', 'comment', 'edit', 'share'];
const grantLevels = ['none', ...levels];
const date = (value: string) => new Date(value).toLocaleString();
type Policy = { webPublishing: boolean; guestInvites: boolean };
type Publication = { publication_id: string; view_id: string | null; expires_at: string | null; include_children: boolean; indexable: boolean };
// Plus names the people it lists (member name, else the part of the email before @; null once they left); the raw user ID is never shown
type Guest = { invite_id: string; used_by: string | null; used_by_name?: string | null; expires_at: string; access: string; include_children: boolean };
type Settings = { policy: Policy; publicDelivery?: boolean; publications: Publication[]; guests: Guest[] };
type Grants = { restricted: boolean; grants: { principal_kind: string; principal: string; name?: string | null; access: number }[] };
type Invitation = { invite_id: string; mailto: string; link: string };

/** A named field: the visible name above, the shared control below (the control carries the same name for reading aloud). */
function Field({ text, children }: { text: string; children: ReactNode }) {
  return <div className="wp-sharing-field"><span aria-hidden="true">{text}</span>{children}</div>;
}

function Choice({ name, choices, value, onChange }: {
  name: string; choices: string[]; value?: string; onChange?: (value: string) => void;
}) {
  return <Field text={label(name)}>
    <Select name={name} aria-label={label(name)} defaultValue={value} onChange={event => onChange?.(event.currentTarget.value)}>
      {choices.map(key => <option key={key} value={key}>{label(key)}</option>)}
    </Select>
  </Field>;
}

function Text({ name, text, ...props }: { name: string; text: string; type?: string; required?: boolean; maxLength?: number }) {
  return <Field text={text}><Input name={name} aria-label={text} {...props} /></Field>;
}

/** A link that was made here, shown whole so it can be copied, with the way to open it beside it. */
function Link({ text, href, open, newTab }: { text: string; href: string; open: { href: string; text: string }; newTab?: boolean }) {
  return <Field text={text}><div className="wp-sharing-link">
    <Input aria-label={text} readOnly value={href} onFocus={event => event.currentTarget.select()} />
    <a className="btn" href={open.href} {...newTab ? { target: '_blank', rel: 'noreferrer' } : {}}>{open.text}</a>
  </div></Field>;
}

function Check({ name, value }: { name: string; value?: boolean }) {
  return <label className="wp-sharing-check"><Input type="checkbox" name={name} defaultChecked={value} />{label(name)}</label>;
}

function Form({ action, submit, children, line = false }: {
  action: string; submit: (data: FormData) => void; children: ReactNode; line?: boolean;
}) {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(new FormData(event.currentTarget));
  }
  return <form className={line ? 'wp-sharing-line' : 'wp-sharing-form'} onSubmit={onSubmit}>
    {children}<Button className="btn btn-quiet" type="submit">{label(action)}</Button>
  </form>;
}

const guestScope = (data: FormData) => ({ access: data.get('access'), includeChildren: data.has('children') });

export function ShareDialog({ page, client, onClose }: { page: Page; client: WorkspaceClient; onClose: () => void }) {
  // Plus accepts guest invitations for database pages, but guests cannot read the database itself.
  const supportsGuests = page.kind !== 'database';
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
    <header className="wp-sharing-head">
      <div><h2>{label('title')}</h2><p className="wp-sharing-sub">{pageName(page)}</p></div>
      <DialogClose onClose={onClose} />
    </header>
    {error && <p className="wp-sharing-alert" role="alert">{label(error)}</p>}
    {busy && <p className="wp-sharing-status" role="status">{label('loading')}</p>}
    {settings && grants && <fieldset disabled={busy}>
      <section>
        <h3>{label('permissions')}</h3>
        <Form key={'inherit' + revision} line action="save" submit={data => void run(() => send('inherit', { restricted: data.has('restricted') }))}>
          <Check name="restricted" value={grants.restricted} />
        </Form>
        {grants.grants.map(grant => <div className="wp-sharing-row" key={grant.principal_kind + ':' + grant.principal}>
          <span>{grant.principal_kind === 'role' ? label(grant.principal) : grant.name ?? label('formerUser')} · {label(grantLevels[grant.access])}</span>
          <Button className="btn" onClick={() => void run(() => send('grant', { kind: grant.principal_kind, principal: grant.principal, access: null }))}>{label('remove')}</Button>
        </div>)}
        <Form action="saveAccess" submit={data => void run(() => send('grant', {
          kind: principalKind, principal: String(data.get('principal') ?? data.get('role')).trim(), access: data.get('access'),
        }))}>
          <Choice name="subject" choices={['role', 'uid']} onChange={setPrincipalKind} />
          {principalKind === 'role' ? <Choice name="role" choices={supportsGuests ? roles : databaseRoles} /> : <Text name="principal" text={label('uid')} required />}
          <Choice name="access" choices={grantLevels} value="read" />
        </Form>
      </section>
      {(supportsGuests || settings.guests.length > 0) && <section>
        <h3>{label('guests')}</h3>
        {supportsGuests && (settings.policy.guestInvites ? <Form key={'invite' + (invite?.invite_id ?? '')} action="invite" submit={data => void run(async () => {
          setInvite(await send<Invitation>('invite', { email: data.get('email'), ...guestScope(data) }));
        })}>
          <Text name="email" text={label('email')} type="email" required maxLength={254} />
          <Choice name="access" choices={levels} />
          <Check name="children" />
        </Form> : <p className="wp-sharing-note">{label('invitesOff')}</p>)}
        {invite && <Link text={label('inviteLink')} href={invite.link} open={{ href: invite.mailto, text: label('openMail') }} />}
        {settings.guests.map(item => <div className="wp-sharing-item" key={item.invite_id + ':' + revision}>
          <strong>{item.used_by ? item.used_by_name ?? label('formerUser') : (Date.parse(item.expires_at) <= Date.now() ? label('expired') : label('pending') + ' · ' + date(item.expires_at))}</strong>
          {supportsGuests && <Form line action="saveAccess" submit={data => void run(() => send('guest', guestScope(data), item.invite_id))}>
            <Choice name="access" choices={levels} value={item.access} /><Check name="children" value={item.include_children} />
          </Form>}
          <Button className="btn" onClick={() => void run(async () => {
            await send('revoke', undefined, item.invite_id);
            if (invite?.invite_id === item.invite_id) setInvite(undefined);
          })}>{label('revoke')}</Button>
        </div>)}
      </section>}
      {page.kind !== 'row' && <section>
        <h3>{label('public')}</h3>
        {settings.publications.map(item => <div className="wp-sharing-item" key={item.publication_id}>
          <strong>{item.view_id ? views.find(candidate => candidate.id === item.view_id)?.name ?? label('view')
            : label(item.include_children ? 'withChildren' : 'pageOnly')}</strong>
          <p className="wp-sharing-note">{item.expires_at ? date(item.expires_at) : label('never')} · {label(item.indexable ? 'indexable' : 'unlisted')}</p>
          {urls[item.publication_id]
            ? <Link text={label('link')} href={urls[item.publication_id]} open={{ href: urls[item.publication_id], text: label('open') }} newTab />
            : <p className="wp-sharing-note">{label('reissueHint')}</p>}
          <Button className="btn" onClick={() => void run(() => send('stop', undefined, item.publication_id))}>{label('stop')}</Button>
        </div>)}
        {settings.publicDelivery === false ? <p className="wp-sharing-note">{label('unavailable')}</p>
          : !settings.policy.webPublishing ? <p className="wp-sharing-note">{label('publishingOff')}</p>
          : (page.kind !== 'database' || views.length > 0) && <>
            {page.kind === 'database' && <Field text={label('view')}>
              <Select aria-label={label('view')} value={view} onChange={event => setView(event.currentTarget.value)}>
                {views.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Select>
            </Field>}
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
              <Choice name="expires" choices={[...(selected?.expires_at ? ['keepExpiry'] : []), 'never', '86400', '604800', '2592000']} />
              {page.kind !== 'database' && <Check name="children" value={selected?.include_children} />}
              <Check name="indexable" value={selected?.indexable} />
            </Form>
          </>}
      </section>}
      {policy && <section>
        <h3>{label('policy')}</h3>
        <Form line action="save" submit={data => void run(async () => setPolicy(await send<Policy>('setPolicy', {
          webPublishing: data.has('webPublishing'), guestInvites: data.has('guestInvites'),
        })))}>
          <Check name="webPublishing" value={policy.webPublishing} />
          <Check name="guestInvites" value={policy.guestInvites} />
        </Form>
      </section>}
    </fieldset>}
  </Dialog>;
}
