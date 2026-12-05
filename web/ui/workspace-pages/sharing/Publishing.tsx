import { useState, type ReactNode } from 'react';
import { Button, Checkbox, Input, Switch } from '../../components/Controls';
import type { Database } from '../database/model';
import type { Page } from '../model';
import { CopyButton } from './CopyButton';
import type { Act } from './People';
import { PickMenu } from './PickMenu';
import { date, label, type Published, type Publication, type Sender, type Settings } from './api';

const periods = ['never', '86400', '604800', '2592000'];
type Props = {
  page: Page; settings: Settings; views: Database['views']; send: Sender; run: Act; busy: boolean;
  reason: (text: string) => ReactNode;
  /** The addresses made in this window: Plus keeps only a fingerprint of a link, so an older one cannot be shown again. */
  urls: Record<string, string>; onUrl: (id: string, url: string) => void;
};

/** Public now (on), expired (the entry stays but is off) or not public (no entry): the switch is on only while it is public. */
const live = (item?: Publication) => Boolean(item && (!item.expires_at || Date.parse(item.expires_at) > Date.now()));

/** One thing that can be public (the page, or one view of a database): its switch, its link, and the settings of the link. */
function Item({ name, viewId, page, settings, send, run, busy, urls, onUrl }: Omit<Props, 'views' | 'reason'> & { name: string; viewId: string | null }) {
  const entry = settings.publications.find(item => (item.view_id ?? '') === (viewId ?? ''));
  const open = live(entry);
  const allowed = settings.policy.webPublishing && settings.publicDelivery !== false;
  // an expired date cannot be kept: publishing again starts from "never"
  const saved = open && entry?.expires_at ? 'keep' : 'never';
  const [expires, setExpires] = useState(saved);
  const [children, setChildren] = useState(entry?.include_children ?? false);
  const [indexable, setIndexable] = useState(entry?.indexable ?? false);
  const changed = Boolean(entry) && (expires !== saved || children !== entry!.include_children || indexable !== entry!.indexable);
  const publish = (options: { expires: string; children: boolean; indexable: boolean }) => run(async () => {
    const expiresIn = options.expires === 'keep' && entry?.expires_at
      ? Math.max(1, Math.floor((Date.parse(entry.expires_at) - Date.now()) / 1000)) : Number(options.expires) || null;
    const result = await send<Published>('publish', { viewId, includeChildren: viewId ? false : options.children, indexable: options.indexable, expiresIn });
    onUrl(result.publication_id, result.url);
  });
  const url = entry && urls[entry.publication_id];
  const expiry = expires === 'keep' && entry?.expires_at ? label('expiresOn', { date: date(entry.expires_at) }) : label(expires);
  return <li className="wp-sharing-public">
    <div className="wp-sharing-row">
      <div className="wp-sharing-who"><span className="wp-sharing-name">{name}</span>
        {entry && !open && <span className="wp-sharing-meta">{label('expired')}</span>}</div>
      <Switch checked={open} aria-label={name} disabled={busy || (!open && !allowed)}
        onClick={() => entry && open ? void run(() => send('stop', undefined, entry.publication_id))
          : void publish({ expires: entry ? expires : 'never', children: entry ? children : false, indexable: entry ? indexable : false })} />
    </div>
    {entry && allowed && <div className="wp-sharing-options">
      {open && (url
        ? <div className="wp-sharing-link">
          <Input aria-label={label('link')} readOnly value={url} onFocus={event => event.currentTarget.select()} />
          <CopyButton text={url} />
          <a className="btn" href={url} target="_blank" rel="noreferrer">{label('open')}</a>
        </div>
        : <p className="wp-sharing-note">{label('reissueHint')}</p>)}
      <div className="wp-sharing-opt">
        <span>{label('expires')}</span>
        <PickMenu ghost name={label('expires')} text={expiry} disabled={busy} items={[
          ...(open && entry.expires_at ? [{ label: label('keepExpiry'), checked: expires === 'keep', onClick: () => setExpires('keep') }] : []),
          ...periods.map(period => ({ label: label(period), checked: expires === period, onClick: () => setExpires(period) })),
        ]} />
      </div>
      {!viewId && <label className="wp-sharing-check"><Checkbox checked={children} disabled={busy} onChange={event => setChildren(event.currentTarget.checked)} />{label('children')}</label>}
      <label className="wp-sharing-check"><Checkbox checked={indexable} disabled={busy} onChange={event => setIndexable(event.currentTarget.checked)} />{label('indexable')}</label>
      <div className="wp-sharing-actions">
        {changed || !open
          ? <Button className="btn" disabled={busy} onClick={() => void publish({ expires, children, indexable })}>{label(open ? 'applyPublic' : 'publishAgain')}</Button>
          : <Button className="btn" disabled={busy} onClick={() => void run(async () => {
            const result = await send<Published>('reissue', {}, entry.publication_id);
            onUrl(result.publication_id, result.url);
          })}>{label('reissue')}</Button>}
      </div>
      {changed && <p className="wp-sharing-note">{label('applyHint')}</p>}
    </div>}
  </li>;
}

/** Publishing on the web: one switch for the page, or one for each view of a database. */
export function Publishing({ page, settings, views, reason, ...rest }: Props) {
  if (page.kind === 'row') return null;
  const allowed = settings.policy.webPublishing && settings.publicDelivery !== false;
  // what is saved for a thing is part of its key, so that what was staged for it starts over when Plus answers with something else
  const keyed = (viewId: string | null) => {
    const entry = settings.publications.find(item => (item.view_id ?? '') === (viewId ?? ''));
    return [viewId, entry?.publication_id, entry?.expires_at, entry?.include_children, entry?.indexable].join(':');
  };
  const items = page.kind === 'database'
    ? views.map(view => <Item key={keyed(view.id)} name={view.name} viewId={view.id} page={page} settings={settings} {...rest} />)
    : [<Item key={keyed(null)} name={label('publicSwitch')} viewId={null} page={page} settings={settings} {...rest} />];
  return <section className="wp-sharing-part" aria-labelledby="wp-sharing-public">
    <h3 id="wp-sharing-public">{label('public')}</h3>
    {settings.publicDelivery === false ? <p className="wp-sharing-note">{label('unavailable')}</p>
      : !settings.policy.webPublishing && reason(label('publishingOff'))}
    {(allowed || settings.publications.length > 0) && <ul className="wp-sharing-list">{items}</ul>}
  </section>;
}
