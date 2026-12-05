import { useEffect, useId, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { isComposingKey } from '../../../keyboard.mjs';
import { Button, Input } from '../../components/Controls';
import type { MenuItem } from '../../components/Menu';
import type { Page } from '../model';
import { CopyButton } from './CopyButton';
import { PickMenu } from './PickMenu';
import { date, label, levelName, levels, type Candidates, type Level, type Grants, type Guest, type Invitation, type Sender, type Settings } from './api';

/** Runs one change and reports whether it went through (a refusal is shown by the dialog; the caller decides what to keep). */
export type Act = (action: () => Promise<unknown>) => Promise<boolean>;
type Props = {
  page: Page; grants: Grants; settings: Settings; send: Sender; run: Act; busy: boolean;
  /** Where the reason for a refusal goes (with the way to the policy for an admin). */
  reason: (text: string) => ReactNode;
  invitation?: Invitation; onInvited: (invitation: Invitation | undefined) => void;
  /** Set by the search box: takes back the typed text, then the picked draft, and says whether it took anything. The dialog asks it before Esc closes. */
  takeBack: MutableRefObject<() => boolean>;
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

type Entry = { key: string; kind: 'role' | 'uid' | 'email'; principal: string; name: string; meta?: string };
/** What was picked and is not yet added: the permission (and for a guest the child pages) is chosen before anything is sent. */
type Draft = Entry & { access: Level; includeChildren: boolean };

/** The person or role picked from the list, with the permission to give, until "add" (or "invite") sends it. */
function DraftRow({ draft, busy, change, commit, discard }: {
  draft: Draft; busy: boolean; change: (next: Draft) => void; commit: () => void; discard: () => void;
}) {
  const items: MenuItem[] = [
    ...[...levels].reverse().map(level => ({ label: label(level), checked: draft.access === level, onClick: () => change({ ...draft, access: level }) })),
    ...(draft.kind === 'email' ? [
      { sep: true as const },
      { label: label('children'), checked: draft.includeChildren, keepOpen: true, onClick: () => change({ ...draft, includeChildren: !draft.includeChildren }) },
    ] : []),
  ];
  // an invitation is listed as "invite <address> as a guest"; once picked, the address itself is who it is for
  const name = draft.kind === 'email' ? draft.principal : draft.name;
  return <div className="wp-sharing-row wp-sharing-draft" role="group" aria-label={label('draft', { name })}>
    <span className="wp-sharing-avatar" aria-hidden="true">{[...name][0]}</span>
    <div className="wp-sharing-who"><span className="wp-sharing-name">{name}</span>
      {draft.meta && <span className="wp-sharing-meta">{draft.meta}</span>}</div>
    <PickMenu ghost name={label('access')} text={label(draft.access)} items={items} disabled={busy} />
    <Button className="btn btn-quiet" disabled={busy} onClick={commit}>{label(draft.kind === 'email' ? 'invite' : 'add')}</Button>
    <Button className="btn btn-icon" aria-label={label('discard')} title={label('discard')} onClick={discard}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </Button>
  </div>;
}

/** The box that finds a person or a role by name, role or email address. Picking one starts a draft; nothing is sent until it is added. */
function Search({ page, send, run, busy, granted, reason, onInvited, takeBack }: Pick<Props, 'page' | 'send' | 'run' | 'busy' | 'reason' | 'onInvited' | 'takeBack'> & { granted: Set<string> }) {
  const listId = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<Candidates>();
  const [active, setActive] = useState(-1);
  const [draft, setDraft] = useState<Draft>();
  const query = text.trim();
  useEffect(() => {
    setFound(undefined);
    setActive(-1);
    if (!query) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      send<Candidates>('candidates', { q: query }, undefined, abort.signal).then(result => { if (!abort.signal.aborted) setFound(result); }).catch(() => {});
    }, 200);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query]);
  const clear = () => { setText(''); setFound(undefined); setActive(-1); };
  const invite = found?.invite;
  // the member role is set in the row of its own; guests come in by an invitation, not by a setting
  const entries: Entry[] = !found ? [] : [
    ...found.roles.filter(role => role.role !== 'member' && role.role !== 'guest' && !granted.has('role:' + role.role))
      .map(role => ({ key: 'role:' + role.role, kind: 'role' as const, principal: role.role, name: role.name, meta: label('roleTag') })),
    ...found.people.filter(person => !granted.has('uid:' + person.uid))
      .map(person => ({ key: 'uid:' + person.uid, kind: 'uid' as const, principal: person.uid, name: person.name })),
    ...(invite?.allowed && page.kind !== 'database'
      ? [{ key: 'email:' + invite.email, kind: 'email' as const, principal: invite.email, name: label('inviteAs', { email: invite.email }), meta: label('guest') }] : []),
  ];
  const open = Boolean(query && found);
  const optionId = (index: number) => `${listId}-${index}`;
  takeBack.current = () => {
    if (text) { clear(); return true; }
    if (draft) { setDraft(undefined); return true; }
    return false;
  };
  useEffect(() => () => { takeBack.current = () => false; }, []);

  function choose(entry: Entry) {
    if (busy) return;
    clear();
    setDraft({ ...entry, access: 'read', includeChildren: false });
  }
  // the draft is kept when Plus refuses, so the person's choices are still there next to the reason
  async function commit(item: Draft) {
    const done = await run(item.kind === 'email'
      ? async () => onInvited(await send<Invitation>('invite', { email: item.principal, access: item.access, includeChildren: item.includeChildren }))
      : () => send('grant', { kind: item.kind, principal: item.principal, access: item.access }));
    if (done) setDraft(undefined);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKey(event)) return;
    if (open && entries.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setActive(current => event.key === 'ArrowDown' ? Math.min(entries.length - 1, current + 1) : Math.max(0, current - 1));
    } else if (event.key === 'Enter' && open && entries[active]) {
      event.preventDefault();
      choose(entries[active]);
    }
  }
  return <div className="wp-sharing-search">
    <Input type="search" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={open && entries[active] ? optionId(active) : undefined}
      aria-label={label('search')} placeholder={label('search')} value={text} maxLength={254} autoComplete="off"
      onChange={event => setText(event.currentTarget.value)} onKeyDown={onKeyDown} />
    {draft && <DraftRow draft={draft} busy={busy} change={setDraft} commit={() => void commit(draft)} discard={() => setDraft(undefined)} />}
    {open && <ul id={listId} className="wp-sharing-found" role="listbox" aria-label={label('searchResults')}>
      {entries.map((entry, index) => <li key={entry.key} id={optionId(index)} role="option" aria-selected={index === active}
        className={index === active ? 'wp-sharing-option on' : 'wp-sharing-option'} aria-disabled={busy || undefined}
        onPointerDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(entry)}>
        <span className="wp-sharing-name">{entry.name}</span>{entry.meta && <span className="wp-sharing-meta">{entry.meta}</span>}
      </li>)}
      {invite && !entries.some(entry => entry.kind === 'email') && <li className="wp-sharing-none" role="presentation">
        {invite.allowed ? <p className="wp-sharing-note">{label('guestsNotOnDatabase')}</p> : reason(label('invitesOff'))}</li>}
      {!entries.length && !invite && <li className="wp-sharing-none" role="presentation"><p className="wp-sharing-note">{label('noMatch')}</p></li>}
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
export function People({ page, grants, settings, send, run, busy, reason, invitation, onInvited, takeBack }: Props) {
  const granted = new Set(grants.grants.map(grant => `${grant.principal_kind}:${grant.principal}`));
  const give = (kind: string, principal: string) => (access: string | null) => void run(() => send('grant', { kind, principal, access }));
  const memberDefault = grants.memberDefault;
  const rows = grants.grants.filter(grant => !(grant.principal_kind === 'role' && grant.principal === 'member'));
  return <>
    <section className="wp-sharing-part" aria-labelledby="wp-sharing-people">
      <Search page={page} send={send} run={run} busy={busy} granted={granted} reason={reason} onInvited={onInvited} takeBack={takeBack} />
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
