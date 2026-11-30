import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createReleaseNotes } from '../../../release-notes.mjs';
import { fmt } from '../../../i18n.mjs';
import { updateProgress, type createUpdateSettings } from '../../data/update-settings.mjs';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

type Source = ReturnType<typeof createUpdateSettings>;
const phases = new Set(['idle', 'checking', 'current', 'available', 'downloading', 'downloaded', 'installing', 'error', 'unavailable']);
const histories = new WeakMap<Source, { root: HTMLElement; notes: ReturnType<typeof createReleaseNotes> }>();
const makeReleaseNotes: (root: HTMLElement, options: { reduceMotion: () => boolean }) => ReturnType<typeof createReleaseNotes> =
  createReleaseNotes as (root: HTMLElement, options: { reduceMotion: () => boolean }) => ReturnType<typeof createReleaseNotes>;

export function UpdateSettings({ source, t }: { source: Source; t: Translate }) {
  const { state, info, busy, installing, failure, notesRequest } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [confirm, setConfirm] = useState(false);
  const focus = useRef<'confirm' | 'install' | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const installButton = useRef<HTMLButtonElement>(null);
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    source.setPageOpen(true);
    return () => source.setPageOpen(false);
  }, [source]);
  useEffect(() => {
    if (state?.phase !== 'downloaded') setConfirm(false);
  }, [state?.phase]);
  useLayoutEffect(() => {
    if (focus.current === 'confirm' && confirm) confirmButton.current?.focus();
    if (focus.current === 'install' && !confirm) installButton.current?.focus();
    focus.current = null;
  }, [confirm]);
  useLayoutEffect(() => {
    const host = history.current;
    if (!host) return;
    let retained = histories.get(source);
    if (!retained) {
      const root = document.createElement('div');
      retained = { root, notes: makeReleaseNotes(root, {
        reduceMotion: () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
      }) };
      histories.set(source, retained);
    }
    host.append(retained.root);
    return () => retained.root.remove();
  }, [source]);
  useLayoutEffect(() => {
    const retained = histories.get(source);
    if (!retained) return;
    retained.notes.update({ info, state });
    if ((info || state?.releases?.length) && source.consumeNotesRequest(notesRequest)) {
      if (!retained.notes.scrollToUpdate()) history.current?.scrollIntoView?.();
    }
  }, [source, info, state, notesRequest]);

  const phase = state?.phase ?? 'idle';
  const { applying, downloading, progressing, progress, stage } = updateProgress(state ?? { phase }, installing, t);
  const confirming = confirm && phase === 'downloaded' && !applying;
  const lastChecked = state?.lastChecked ? t('updates.lastChecked', { when: fmt.dateTime(state.lastChecked) }) : '';
  const error = source.remote || state?.store ? '' : failure || state?.error || '';
  let status = '', note = '', strong = false, showLast = false, alert = false;
  if (!state) status = t('settings.updates.loading');
  else if (source.remote) { status = t('remote.updateStatus'); note = t('remote.updateOnHost'); }
  else if (state.store) { status = t('updates.store.status'); note = t('updates.store.hint'); }
  else if (applying) { status = stage; note = t('updates.hint.applying'); }
  else if (confirming) { status = t('settings.updates.confirmTitle'); strong = true; note = t('settings.updates.confirmBody'); }
  else if (downloading) status = stage;
  else if (error) { status = error; strong = alert = true; note = lastChecked; }
  else if (!state.enabled) status = source.desktop ? t('updates.hint.noAutoUpdate') : t('updates.phase.unavailable');
  else {
    // i18n-dynamic: updates.phase.
    status = phase === 'idle' ? '' : t(`updates.phase.${phases.has(phase) ? phase : 'idle'}`) + (state.target ? ` · ${state.target}` : '');
    strong = ['available', 'downloaded'].includes(phase);
    showLast = Boolean(lastChecked) && !state.target;
  }
  const working = busy || ['checking', 'downloading', 'installing'].includes(phase);
  const preferences = { autoCheck: state?.autoCheck !== false, autoDownload: state?.autoDownload === true, channel: state?.channel === 'beta' ? 'beta' : 'stable' };
  function toggle(key: keyof typeof preferences) {
    if (working) return;
    const value = preferences[key];
    void source.action('preferences', { ...preferences, [key]: key === 'channel' ? value === 'beta' ? 'stable' : 'beta' : !value });
  }

  return <>
    <div className="t-head"><div className="t-id">
      <p className="t-ver">Pleiad {state?.version || info?.version || ''}</p>
      <p className={strong ? 't-status strong' : 't-status'} hidden={!status} role={alert ? 'alert' : 'status'} aria-live={alert ? 'assertive' : 'polite'}>
        <span>{status}</span><span className="t-last" hidden={!showLast}>{showLast ? lastChecked : ''}</span>
      </p>
      <div className={applying || progress === null ? 't-bar ind' : 't-bar'} role="progressbar" hidden={!progressing}
        aria-label={downloading && !applying ? t('settings.updates.downloadProgress') : stage} aria-valuenow={downloading && !applying ? progress ?? undefined : undefined}>
        <i style={{ width: downloading && !applying && progress !== null ? `${progress}%` : undefined }} />
      </div>
      <p className="t-note" hidden={!note}>{note}</p>
    </div><div className="t-acts">
      <Button className={phase === 'downloaded' ? 'btn' : 'btn btn-quiet'} disabled={working}
        hidden={!state?.enabled || confirming || ['available', 'downloading', 'installing'].includes(phase)}
        onClick={() => void source.action('check')}>{phase === 'error' ? t('updates.retry') : t('settings.updates.check')}</Button>
      <Button className="btn btn-primary" disabled={working} hidden={phase !== 'available'}
        onClick={() => void source.action('download')}>{t('settings.updates.download')}</Button>
      <Button className="btn btn-primary" ref={installButton} disabled={working}
        hidden={phase !== 'downloaded' || confirming || applying}
        onClick={() => { focus.current = 'confirm'; setConfirm(true); }}>{t('settings.updates.install')}</Button>
      <span id="updateConfirm" hidden={!confirming}>
        <Button className="btn btn-quiet" disabled={working} onClick={() => { focus.current = 'install'; setConfirm(false); }}>{t('settings.updates.later')}</Button>
        <Button className="btn btn-primary" ref={confirmButton} disabled={working}
          onClick={() => { setConfirm(false); void source.action('install'); }}>{t('settings.updates.confirmInstall')}</Button>
      </span>
    </div></div>
    <p className="t-docs"><a className="md-link" href="https://pleiad.dev/docs/" target="_blank" rel="noopener noreferrer">{t('settings.updates.docs')}</a></p>
    <div className="t-prefs" hidden={!state?.enabled}>
      {([['autoCheck', t('settings.updates.autoCheck')], ['autoDownload', t('settings.updates.autoDownload')], ['channel', t('settings.updates.beta')]] as const)
        .map(([key, label]) => <div className={working ? 'rm-mrow off' : 'rm-mrow'} key={key}>
          <span className="rm-lbl">{label}</span>
          <Button className="cx-sw" role="switch" aria-label={label} aria-disabled={working}
            aria-checked={key === 'channel' ? preferences.channel === 'beta' : preferences[key]} onClick={() => toggle(key)} />
        </div>)}
    </div>
    <div className="t-sec"><h3>{t('settings.updates.releaseNotes')}</h3><div ref={history} /></div>
  </>;
}
