import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import { Input, Select } from '../../components/Input';
import { blockedPreviewOrigins, onBlockedPreviewOrigins } from '../../../preview-confirm.mjs';
import { createCombo } from '../../../combo.mjs';
import { profileKey, noteOf, browserLabel, validProfileRef, profileLabel, NOTE_MAX } from '../../../chrome-profile-model.mjs';
import type { Translate } from '../types';

type ProfileRef = { browser: string; dir: string };
type Profile = ProfileRef & { name?: string };
type Site = { origin: string; agent?: string; profile?: string; mode?: 'always' | 'ask' };
type Prefs = {
  confirmExternalLoads?: boolean; confirmAgentSites?: boolean;
  chromeIdleCloseMinutes?: number;
  chromeWindowReuse?: WindowReuse; chromeWindowBackground?: boolean;
  externalSitePermissions?: Site[]; agentSitePermissions?: Site[];
  chromeNewProfile?: ProfileRef; chromeProfileNotes?: (ProfileRef & { note: string })[];
};
type ChromeState = { state: string; reason?: string; enableReason?: string; product?: string; assist?: string; enable?: boolean };
type Snapshot = { prefs: Prefs; chromeCapability: boolean | 'available' | 'unsupported' | null; chromeWaiting: readonly string[]; hostRevision?: number };
type ChromeAction = 'chromeConnect' | 'chromeDisconnect' | 'chromeEnable' | 'chromeConsent' | 'chromeRaiseDialog';
type PermissionKey = 'externalSitePermissions' | 'agentSitePermissions';
// 会話の Chrome の窓の使い回し（core/chrome/window-reuse.mjs と同じ値・既定）
type WindowReuse = 'conversation' | 'routine' | 'bot';
const WINDOW_REUSE: readonly WindowReuse[] = ['bot', 'routine', 'conversation'];
const DEFAULT_WINDOW_REUSE: WindowReuse = 'bot';
const normalizeWindowReuse = (value?: string): WindowReuse => WINDOW_REUSE.find(v => v === value) ?? DEFAULT_WINDOW_REUSE;
const chromeAddress = 'chrome://inspect/#remote-debugging';
const DEFAULT_IDLE_MINUTES = 1440;
const PRESET_IDLE_MINUTES = [5, 15, 30, 60, 180, 360, 720, 1440, 0] as const;
function normalizeIdleMinutes(value?: number) {
  if (value === 0) return 0;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10080) return value;
  return DEFAULT_IDLE_MINUTES;
}
function idleCloseOptions(current: number) {
  const positive: number[] = PRESET_IDLE_MINUTES.filter(v => v > 0);
  if (current > 0 && !positive.includes(current)) {
    positive.push(current);
    positive.sort((a, b) => a - b);
  }
  return [...positive, 0];
}
function idleCloseLabel(minutes: number, t: Translate) {
  if (minutes === 0) return t('settings.browser.agentBrowser.idleClose.never');
  if (minutes % 60 === 0) return t('settings.browser.agentBrowser.idleClose.hours', { count: minutes / 60 });
  return t('settings.browser.agentBrowser.idleClose.minutes', { count: minutes });
}
const chromeTitle = (product?: string) => {
  const parts = /^(\w+)\/(\d+)/.exec(product ?? '');
  return parts ? `${parts[1]} ${parts[2]}` : 'Chrome';
};

export interface BrowserSettingsOptions {
  available: boolean;
  source: {
    getSnapshot: () => Snapshot;
    subscribe: (listener: () => void) => () => void;
    onChrome: (listener: (state: ChromeState) => void) => () => void;
    status: () => Promise<ChromeState>;
    profiles: () => Promise<Profile[]>;
    save: <K extends keyof Prefs>(key: K, value: Prefs[K] | null) => Promise<unknown>;
    command: (action: ChromeAction) => Promise<unknown>;
  };
  getAgentLabel: (id: string) => string;
}

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="browser-setting"><span>{label}</span>
    <Input className="cx-sw" type="checkbox" role="switch" checked={checked} onChange={event => onChange(event.currentTarget.checked)} />
  </label>;
}

function ChromeConnection({ chrome, idleCloseMinutes, waiting, saveIdleClose, windowReuse, windowBackground, saveReuse, saveBackground, command, t }: {
  chrome: ChromeState; idleCloseMinutes: number; waiting: readonly string[];
  saveIdleClose: (minutes: number) => void;
  windowReuse: WindowReuse; windowBackground: boolean;
  saveReuse: (value: WindowReuse) => void; saveBackground: (value: boolean) => void;
  command: BrowserSettingsOptions['source']['command']; t: Translate;
}) {
  const [error, setError] = useState('');
  const [copy, setCopy] = useState<'ready' | 'copied' | 'failed'>('ready');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const k = 'settings.browser.agentBrowser.';
  const { state, reason } = chrome;
  const note = (suffix: string, className = '') => <p className={`browser-setting-note ${className}`}>{t(k + suffix)}</p>;
  const action = (suffix: string, name: ChromeAction, style = '') => <Button className={`btn ${style}`} onClick={() => {
    setError('');
    void command(name).catch(error => setError(t(k + 'failed', { error: error.message })));
  }}>{t(k + suffix)}</Button>;
  const giveUp = action('giveUp', 'chromeDisconnect', 'btn-quiet');
  let status: string;
  let actions: ReactNode;
  let details: ReactNode;
  if (state === 'unsupported') {
    status = t(k + (reason === 'platform' ? 'unsupportedOs' : 'unsupportedEnv'));
  } else if (state === 'setup' && chrome.assist === 'enabling') {
    status = t(k + 'enable.working');
    actions = giveUp;
  } else if (state === 'setup') {
    const failed = chrome.assist === 'enable-failed';
    const canEnable = chrome.enable === true && !failed;
    status = t(k + (failed ? 'enable.failed' : reason === 'unreachable' ? 'setup.unreachable' : 'setup.status'));
    const permissionNotes: Record<string, string> = {
      'screen-permission': 'macScreenPermission', 'accessibility-permission': 'macAccessibilityPermission',
      'chrome-data-permission': 'macChromeDataPermission',
    };
    const permission = permissionNotes[chrome.enableReason ?? ''];
    const steps = <><ol className="browser-conn-steps">
      <li><span className="n">1</span><span>{t(k + 'setup.step1')}</span><code>{chromeAddress}</code></li>
      <li><span className="n">2</span><span>{t(k + 'setup.step2')}</span></li>
    </ol>{note('setup.note')}</>;
    details = <>
      {permission && note('enable.' + permission)}
      {canEnable ? <>{note('enable.note')}<details className="browser-conn-manual"><summary>{t(k + 'enable.manual')}</summary>{steps}</details></>
        : <>{reason === 'unreachable' && note('setup.unreachableNote')}{steps}</>}
      {copy === 'failed' && note('setup.copyFailed')}
    </>;
    const copyButton = <Button className="btn btn-primary" onClick={async () => {
      clearTimeout(timer.current);
      try {
        await navigator.clipboard.writeText(chromeAddress);
        setCopy('copied');
        timer.current = setTimeout(() => setCopy('ready'), 2000);
      } catch { setCopy('failed'); }
    }}>{t(k + (copy === 'copied' ? 'setup.copied' : 'setup.copy'))}</Button>;
    actions = <>{canEnable ? action('enable.connect', 'chromeEnable', 'btn-primary') : <>
      {chrome.enable && failed && action('denied.retry', 'chromeEnable', 'btn-primary')}{copyButton}
    </>}{giveUp}</>;
  } else if (state === 'consent') {
    status = t(k + 'consent.status');
    actions = <>{action('consent.allow', 'chromeConsent', 'btn-primary')}{giveUp}</>;
  } else if (state === 'permission') {
    const allowing = chrome.assist === 'allowing';
    status = t(k + (allowing ? 'permission.allowing' : 'permission.status'));
    actions = <>{!allowing && action('permission.raise', 'chromeRaiseDialog', 'btn-primary')}{giveUp}</>;
    if (!allowing) details = note('permission.note');
  } else if (state === 'denied') {
    status = t(k + 'denied.status');
    actions = <>{action('denied.retry', 'chromeConnect', 'btn-primary')}{giveUp}</>;
  } else if (state === 'connected') {
    status = t(k + 'connected.status', { browser: chromeTitle(chrome.product) });
    actions = action('connected.disconnect', 'chromeDisconnect');
    details = note('connected.note');
  } else {
    status = t(k + 'off.status');
    actions = action('off.connect', 'chromeConnect', 'btn-primary');
    const reasons: Record<string, string> = { 'chrome-closed': 'chromeClosed', revoked: 'revoked', protocol: 'protocol' };
    const suffix = reasons[reason ?? ''];
    if (suffix) details = note('off.' + suffix);
  }
  const isWaiting = waiting.length > 0 && ['setup', 'consent', 'permission', 'denied'].includes(state);
  return <section className="browser-confirm-settings browser-chrome-setting">
    <h3>{t(k + 'title')}</h3>
    <div className="browser-conn-row">
      <span className="browser-conn-mark" aria-hidden="true"><svg className="i" viewBox="0 0 16 16">
        <circle cx={8} cy={8} r={6.5} /><circle cx={8} cy={8} r={2.6} />
        <path d="M8 5.4h5.9M10.25 9.3l-2.98 5.16M5.75 9.3 2.77 4.14" />
      </svg></span>
      <span className="nm"><strong>{t(k + 'name')}</strong><small>{isWaiting
        ? t(k + 'waiting', { title: waiting.join(' · ') }) : t(k + 'description')}</small></span>
      <span className={state === 'connected' ? 'stt on' : 'stt'} role="status">{status}</span>{actions}
    </div>
    {details}
    {state !== 'unsupported' && <>
      <label className="browser-setting"><span>{t('settings.browser.agentBrowser.idleClose.label')}</span>
        <Select className="browser-idle-select" aria-label={t('settings.browser.agentBrowser.idleClose.label')}
          value={String(idleCloseMinutes)} onChange={event => saveIdleClose(Number(event.currentTarget.value))}>
          {idleCloseOptions(idleCloseMinutes).map(minutes => <option key={minutes} value={String(minutes)}>{idleCloseLabel(minutes, t)}</option>)}
        </Select>
      </label>
      <p className="browser-setting-note browser-idle-close-note">{t('settings.browser.agentBrowser.idleClose.note')}</p>
      <label className="browser-setting"><span>{t(k + 'windowReuse.label')}</span>
        <Select className="browser-window-reuse-select" aria-label={t(k + 'windowReuse.label')}
          value={windowReuse} onChange={event => saveReuse(normalizeWindowReuse(event.currentTarget.value))}>
          {WINDOW_REUSE.map(value => <option key={value} value={value}>{t(k + 'windowReuse.' + value)}</option>)}
        </Select>
      </label>
      <p className="browser-setting-note">{t(k + 'windowReuse.note')}</p>
      <Switch label={t(k + 'windowBackground.label')} checked={windowBackground} onChange={saveBackground} />
      <p className="browser-setting-note">{t(k + 'windowBackground.note')}</p>
    </>}
    <p className="browser-setting-note browser-chrome-error" role="status">{error}</p>
  </section>;
}

function ProfileNote({ value, onSave, label, placeholder }: {
  value: string; onSave: (value: string) => void; label: string; placeholder: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input value={draft ?? value} autoComplete="off" maxLength={NOTE_MAX} aria-label={label} placeholder={placeholder}
    onChange={event => setDraft(event.currentTarget.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
    onBlur={() => {
      if (draft === null) return;
      const next = draft.trim();
      setDraft(null);
      if (next !== value) onSave(next);
    }} />;
}

function ProfilePicker({ value, label, options, onCommit }: {
  value: string; label: string; options: { value: string; label: string }[]; onCommit: (value: string) => void;
}) {
  const mount = useRef<HTMLSpanElement>(null);
  const picker = useRef<ReturnType<typeof createCombo> | null>(null);
  const latest = useRef({ options, onCommit });
  useEffect(() => { latest.current = { options, onCommit }; }, [options, onCommit]);
  useEffect(() => {
    const config = { ariaLabel: label, strict: true, cls: 'browser-pick',
      options: () => latest.current.options, onCommit: (next: string) => latest.current.onCommit(next) };
    const combo = createCombo(config);
    combo.root.id = 'browserNewProfile';
    mount.current?.append(combo.root);
    picker.current = combo;
    return () => { combo.root.remove(); picker.current = null; };
  }, [label]);
  useEffect(() => { picker.current?.set(value); }, [label, value]);
  return <span style={{ display: 'contents' }} ref={mount} />;
}

export function BrowserSettings({ available, source, getAgentLabel, focusConfirmation, focusProfile, t }: BrowserSettingsOptions & {
  focusConfirmation: boolean; focusProfile?: boolean; t: Translate;
}) {
  const { prefs, chromeCapability, chromeWaiting, hostRevision } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [blocked, setBlocked] = useState(blockedPreviewOrigins);
  const [chrome, setChrome] = useState<ChromeState | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [error, setError] = useState('');
  const allowedRef = useRef<HTMLHeadingElement>(null);
  const profilesRef = useRef<HTMLHeadingElement>(null);
  const showAllowed = prefs.confirmExternalLoads || (available && prefs.confirmAgentSites);
  const k = 'settings.browser.confirm.';
  const pk = 'settings.browser.profiles.';
  useEffect(() => {
    const stop = onBlockedPreviewOrigins(() => setBlocked(blockedPreviewOrigins()));
    return () => { stop(); };
  }, []);
  useLayoutEffect(() => {
    if (!focusConfirmation || !showAllowed) return;
    allowedRef.current?.focus({ preventScroll: true });
    allowedRef.current?.scrollIntoView?.({ block: 'start' });
  }, [focusConfirmation, showAllowed]);
  const showProfiles = available && chromeCapability === 'available' && profiles.length > 0;
  useLayoutEffect(() => {
    if (!focusProfile || !showProfiles) return;
    profilesRef.current?.focus({ preventScroll: true });
    profilesRef.current?.scrollIntoView?.({ block: 'start' });
  }, [focusProfile, showProfiles]);
  useEffect(() => {
    if (!available || chromeCapability == null || chromeCapability === false) return;
    let mounted = true;
    let eventReceived = false;
    let request = 0;
    let previous: string | undefined;
    function loadProfiles() {
      const at = ++request;
      if (chromeCapability !== 'available') { setProfiles([]); return; }
      void source.profiles().then(rows => {
        if (mounted && at === request) setProfiles(rows);
      }, () => { if (mounted && at === request) setProfiles([]); });
    }
    const stop = source.onChrome(next => {
      eventReceived = true;
      if (next.state === 'connected' && previous !== 'connected') loadProfiles();
      previous = next.state;
      setChrome(next);
    });
    void source.status().then(next => {
      if (mounted && !eventReceived) { previous = next.state; setChrome(next); }
    }, () => {});
    loadProfiles();
    return () => { mounted = false; stop(); };
  }, [source, available, chromeCapability, hostRevision]);
  function save<K extends keyof Prefs>(key: K, value: Prefs[K] | null) {
    setError('');
    void source.save(key, value).catch(error => setError(t('settings.browser.saveFailed', { error: error.message })));
  }
  function showSite(key: PermissionKey, site: Site, pending = false) {
    const matches = (other: Site) => other.origin === site.origin && other.agent === site.agent && (other.profile ?? '') === (site.profile ?? '');
    const update = (mode?: Site['mode']) => {
      const rows = (source.getSnapshot().prefs[key] ?? []).filter(other => !matches(other));
      save(key, mode ? [...rows, { ...site, mode }] : rows);
    };
    const profile = site.profile && (profiles.find(p => profileKey(p) === site.profile)?.name || site.profile.replace(/^\w+:/, ''));
    return <div key={JSON.stringify([site.origin, site.agent, site.profile, pending])} className="browser-setting browser-site">
      <span className="browser-site-name">{[site.agent && getAgentLabel(site.agent), profile, site.origin].filter(Boolean).join(' · ')}</span>
      {pending ? <Button className="btn" onClick={() => update('always')}>{t(k + 'permit')}</Button> : <>
        <div className="seg sec" role="group" aria-label={site.origin}>
          {(['always', 'ask'] as const).map(mode => <Button key={mode} className={site.mode === mode ? 'on' : undefined}
            aria-pressed={site.mode === mode} onClick={() => update(mode)}>{t(k + mode)}</Button>)}
        </div>
        <Button className="btn btn-quiet" onClick={() => update()}>{t(k + 'remove')}</Button>
      </>}
    </div>;
  }
  const external = prefs.externalSitePermissions ?? [];
  const pending = blocked.filter(origin => !external.some(site => site.origin === origin && site.mode === 'always'));
  const agents = prefs.agentSitePermissions ?? [];
  const multiBrowser = new Set(profiles.map(p => p.browser)).size > 1;
  const nameOf = (p: Profile) => multiBrowser ? `${browserLabel(p.browser)} · ${profileLabel(p, profiles)}` : profileLabel(p, profiles);
  const profile = prefs.chromeNewProfile;
  const wanted = profile && validProfileRef(profile) ? profileKey(profile) : '';
  return <>
    <p>{t(available ? 'settings.browser.description' : 'settings.browser.descriptionRemote')}</p>
    <section className="browser-confirm-settings">
      <h3>{t(k + 'title')}</h3>
      <Switch label={t(k + 'external')} checked={prefs.confirmExternalLoads === true} onChange={value => save('confirmExternalLoads', value)} />
      <p className="browser-setting-note">{t(k + (available ? 'scope' : 'scopeRemote'))}</p>
      {available && <><h3>{t(k + 'agentTitle')}</h3>
        <Switch label={t(k + 'agent')} checked={prefs.confirmAgentSites === true} onChange={value => save('confirmAgentSites', value)} /></>}
      {showAllowed && <h3 ref={allowedRef} id="browserAllowedSites" tabIndex={-1}>{t(k + 'sites')}</h3>}
      {prefs.confirmExternalLoads && <>
        {pending.length > 0 && <><h4>{t(k + 'stopped')}</h4>{pending.map(origin => showSite('externalSitePermissions', { origin }, true))}</>}
        {external.length > 0 && <><h4>{t(k + 'externalList')}</h4>{external.map(site => showSite('externalSitePermissions', site))}</>}
      </>}
      {available && prefs.confirmAgentSites && agents.length > 0 && <>
        <h4>{t(k + 'agentList')}</h4>{agents.map(site => showSite('agentSitePermissions', site))}
      </>}
    </section>
    {available && chromeCapability && chrome && <ChromeConnection chrome={chrome} waiting={chromeWaiting}
      idleCloseMinutes={normalizeIdleMinutes(prefs.chromeIdleCloseMinutes)} saveIdleClose={value => save('chromeIdleCloseMinutes', value)}
      windowReuse={normalizeWindowReuse(prefs.chromeWindowReuse)} windowBackground={prefs.chromeWindowBackground !== false}
      saveReuse={value => save('chromeWindowReuse', value)} saveBackground={value => save('chromeWindowBackground', value)}
      command={source.command} t={t} />}
    {showProfiles && <section className="browser-confirm-settings browser-profile-setting">
      <h3 ref={profilesRef} tabIndex={-1}>{t(pk + 'title')}</h3><p className="browser-setting-note">{t(pk + 'description')}</p>
      <div className="browser-setting"><span>{t(pk + 'newDefault')}</span>
        <ProfilePicker label={t(pk + 'newDefault')} value={profiles.some(p => profileKey(p) === wanted) ? wanted : ''}
          options={[{ value: '', label: t(pk + 'lastUsed') }, ...profiles.map(p => ({ value: profileKey(p), label: nameOf(p) }))]}
          onCommit={value => {
            const p = profiles.find(row => profileKey(row) === value);
            save('chromeNewProfile', p ? { browser: p.browser, dir: p.dir } : null);
          }} />
      </div>
      <h4>{t(pk + 'notesTitle')}</h4><p className="browser-setting-note">{t(pk + 'notesNote')}</p>
      <div className="browser-profile-list">{profiles.map(p => <div className="browser-setting browser-profile" key={profileKey(p)}>
        <span className="browser-site-name"><strong>{nameOf(p)}</strong><small>{p.dir}</small></span>
        <ProfileNote value={noteOf(prefs.chromeProfileNotes ?? [], p)} placeholder={t(pk + 'notePlaceholder')}
          label={t(pk + 'noteLabel', { name: p.name || p.dir })} onSave={note => {
            const rows = (source.getSnapshot().prefs.chromeProfileNotes ?? []).filter(row => profileKey(row) !== profileKey(p));
            save('chromeProfileNotes', note ? [...rows, { browser: p.browser, dir: p.dir, note }] : rows);
          }} />
      </div>)}</div>
    </section>}
    {available && <div className="browser-agent-setting"><strong>{t('settings.browser.agentOperation.title')}</strong>
      <p>{t('settings.browser.agentOperation.bundled', { version: '0.38.1' })}</p></div>}
    <p className="browser-setting-error" role="status">{error}</p>
  </>;
}
