import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input } from '../../components/Controls';
import type { MenuItem } from '../../components/Menu';
import type { Page } from '../model';
import { CopyButton } from './CopyButton';
import { PickMenu } from './PickMenu';
import { date, label, levelName, levels, type Candidates, type Grants, type Guest, type Invitation, type Sender, type Settings } from './api';

export type Act = (action: () => Promise<unknown>) => Promise<void>;
type Props = {
  page: Page; grants: Grants; settings: Settings; send: Sender; run: Act; busy: boolean;
  /** Where the reason for a refusal goes (with the way to the policy for an admin). */
  reason: (text: string) => ReactNode;
  invitation?: Invitation; onInvited: (invitation: Invitation | undefined) => void;
};

/** The levels a person or a role can be given, from the widest, then "no access" (a refusal Plus keeps) apart from clearing the setting. */
function levelItems(current: number | null | undefined, choose: (access: string | null) => void, inherited?: number | null): MenuItem[] {
  return [
    ...[...levels].reverse().map(name => ({ label: label(name), checked: current === levels.indexOf(name) + 1, onClick: () => choose(name) })),
    { label: label('none'), checked: current === 0, onClick: () => choose('none') },
    { sep: true as const },
    { label: label('clear'), hint: inherited === undefined ? undefined : label(levelName(inherited ?? 0)), onClick: () => choose(null) },
  ];
}

function Row({ name, meta, children }: { name: string; meta?: string; children?: ReactNode }) {
  return <li className="wp-sharing-row">
    <span className="wp-sharing-avatar" aria-hidden="true">{[...name][0]}</span>
    <div className="wp-sharing-who"><span className="wp-sharing-name">{name}</span>{meta && <span className="wp-sharing-meta">{meta}</span>}</div>
    {children}
  </li>;
}

/** The box that finds a person or a role by name, role or email address, and the people it offers. */
function Search({ page, send, run, busy, granted, reason, onInvited }: Pick<Props, 'page' | 'send' | 'run' | 'busy' | 'reason' | 'onInvited'> & { granted: Set<string> }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<Candidates>();
  const query = text.trim();
  useEffect(() => {
    setFound(undefined);
    if (!query) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      send<Candidates>('candidates', { q: query }, undefined, abort.signal).then(result => { if (!abort.signal.aborted) setFound(result); }).catch(() => {});
    }, 200);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query]);
  const clear = () => { setText(''); setFound(undefined); };
  const people = found?.people.filter(person => !granted.has('uid:' + person.uid)) ?? [];
  // the member role is set in the row of its own; guests come in by an invitation, not by a setting
  const roles = found?.roles.filter(role => role.role !== 'member' && role.role !== 'guest' && !granted.has('role:' + role.role)) ?? [];
  const invite = found?.invite;
  return <div className="wp-sharing-search">
    <Input type="search" role="combobox" aria-expanded={Boolean(query && found)} aria-controls="wp-sharing-found" aria-autocomplete="list"
      aria-label={label('search')} placeholder={label('search')} value={text} maxLength={254} autoComplete="off"
      onChange={event => setText(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Escape' && text) { event.stopPropagation(); clear(); } }} />
    {query && found && <ul id="wp-sharing-found" className="wp-sharing-found" role="listbox" aria-label={label('searchResults')}>
      {roles.map(role => <li key={'role:' + role.role} role="option" aria-selected={false}><Button disabled={busy}
        onClick={() => { clear(); void run(() => send('grant', { kind: 'role', principal: role.role, access: 'read' })); }}>
        <span className="wp-sharing-name">{role.name}</span><span className="wp-sharing-meta">{label('roleTag')}</span></Button></li>)}
      {people.map(person => <li key={'uid:' + person.uid} role="option" aria-selected={false}><Button disabled={busy}
        onClick={() => { clear(); void run(() => send('grant', { kind: 'uid', principal: person.uid, access: 'read' })); }}>
        <span className="wp-sharing-name">{person.name}</span></Button></li>)}
      {invite && (invite.allowed && page.kind !== 'database'
        ? <li role="option" aria-selected={false}><Button disabled={busy} onClick={() => {
          clear();
          void run(async () => onInvited(await send<Invitation>('invite', { email: invite.email, access: 'read', includeChildren: false })));
        }}><span className="wp-sharing-name">{label('inviteAs', { email: invite.email })}</span></Button></li>
        : <li className="wp-sharing-none">{invite.allowed ? <p className="wp-sharing-note">{label('guestsNotOnDatabase')}</p> : reason(label('invitesOff'))}</li>)}
      {!roles.length && !people.length && !invite && <li className="wp-sharing-none"><p className="wp-sharing-note">{label('noMatch')}</p></li>}
    </ul>}
  </div>;
}

function GuestRow({ guest, page, send, run, busy }: { guest: Guest } & Pick<Props, 'page' | 'send' | 'run' | 'busy'>) {
  const expired = !guest.used_by && Date.parse(guest.expires_at) <= Date.now();
  const name = guest.used_by ? guest.used_by_name ?? label('formerUser') : expired ? label('expired') : label('pending');
  const change = (access: string, includeChildren: boolean) => void run(() => send('guest', { access, includeChildren }, guest.invite_id));
  const items: MenuItem[] = [
    ...(page.kind === 'database' ? [] : [
      ...[...levels].reverse().map(level => ({ label: label(level), checked: guest.access === level, onClick: () => change(level, guest.include_children) })),
      { label: label('children'), checked: guest.include_children, keepOpen: true, onClick: () => change(guest.access, !guest.include_children) },
      { sep: true as const },
    ]),
    { label: label('revoke'), danger: true, onClick: () => void run(() => send('revoke', undefined, guest.invite_id)) },
  ];
  return <Row name={name} meta={`${label('guest')}${guest.used_by ? '' : ' · ' + date(guest.expires_at)}`}>
    <PickMenu ghost name={label('access')} text={label(guest.access)} items={items} disabled={busy} />
  </Row>;
}

/** The people and roles that can reach the page, in one list, with the default for the workspace's members above it. */
export function People({ page, grants, settings, send, run, busy, reason, invitation, onInvited }: Props) {
  const granted = new Set(grants.grants.map(grant => `${grant.principal_kind}:${grant.principal}`));
  const give = (kind: string, principal: string) => (access: string | null) => void run(() => send('grant', { kind, principal, access }));
  const memberDefault = grants.memberDefault;
  const rows = grants.grants.filter(grant => !(grant.principal_kind === 'role' && grant.principal === 'member'));
  return <>
    <section className="wp-sharing-part" aria-labelledby="wp-sharing-people">
      <Search page={page} send={send} run={run} busy={busy} granted={granted} reason={reason} onInvited={onInvited} />
      {invitation && <div className="wp-sharing-link">
        <Input aria-label={label('inviteLink')} readOnly value={invitation.link} onFocus={event => event.currentTarget.select()} />
        <CopyButton text={invitation.link} />
        <a className="btn" href={invitation.mailto}>{label('openMail')}</a>
      </div>}
      <h3 id="wp-sharing-people">{label('people')}</h3>
      <ul className="wp-sharing-list">
        {rows.map(grant => <Row key={grant.principal_kind + ':' + grant.principal}
          name={grant.principal_kind === 'role' ? label(grant.principal) : grant.name ?? label('formerUser')}
          meta={grant.principal_kind === 'role' ? label('roleTag') : undefined}>
          <PickMenu ghost name={label('access')} text={label(levelName(grant.access))} disabled={busy}
            items={levelItems(grant.access, give(grant.principal_kind, grant.principal))} />
        </Row>)}
        {settings.guests.map(guest => <GuestRow key={guest.invite_id} guest={guest} page={page} send={send} run={run} busy={busy} />)}
      </ul>
    </section>
    {(memberDefault || page.kind !== 'row') && <section className="wp-sharing-part" aria-labelledby="wp-sharing-default">
      {memberDefault && <div className="wp-sharing-row">
        <div className="wp-sharing-who">
          <h3 id="wp-sharing-default">{label('memberDefault')}</h3>
          {memberDefault.access === null && <span className="wp-sharing-meta">{label('unset')}</span>}
        </div>
        <PickMenu ghost name={label('memberDefault')} disabled={busy}
          text={memberDefault.access === null ? label(levelName(memberDefault.effective)) : label(levelName(memberDefault.access))}
          items={levelItems(memberDefault.access, give('role', 'member'), memberDefault.inherited)} />
      </div>}
      {page.kind !== 'row' && <div className="wp-sharing-trail"><PickMenu ghost name={label('inheritance')} text={label('inheritance')} disabled={busy} items={[
        { label: label('inheritOn'), checked: !grants.restricted, onClick: () => grants.restricted && void run(() => send('inherit', { restricted: false })) },
        { label: label('inheritOff'), checked: grants.restricted, onClick: () => !grants.restricted && void run(() => send('inherit', { restricted: true })) },
      ]} /></div>}
    </section>}
  </>;
}
