import { applySettingLocally, resetSettingLocally } from '../../data/browser-settings.mjs';
import { useSettingChanges } from '../../patterns/SettingSave';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Input, Radio, Select } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow, formatSettingResetLabel, formatSettingSourceNote } from '../../patterns/SettingRow';
import { browserAccessOf, browserSitesOf } from '../../../operation-access.mjs';
import { profileKey, noteOf, browserLabel, validProfileRef, profileLabel, NOTE_MAX } from '../../../chrome-profile-model.mjs';
import { blockedPreviewOrigins, onBlockedPreviewOrigins } from '../../../preview-confirm.mjs';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { ChromeConnection, type ChromeAction, type ChromeState } from './ChromeConnection';
import { ComputerSettings } from './ComputerSettings';
import type { Translate } from '../types';
import './operation-access.css';

type ProfileRef = { browser: string; dir: string };
type Profile = ProfileRef & { name?: string; note?: string; allowed?: boolean };
type Site = { origin: string; mode: 'always' | 'ask' };
type Prefs = {
  browserAccess?: 'always' | 'ask' | 'off';
  confirmExternalLoads?: boolean; confirmAgentSites?: boolean;
  chromeIdleCloseMinutes?: number;
  chromeWindowReuse?: WindowReuse; chromeWindowBackground?: boolean;
  externalSitePermissions?: unknown[]; agentSitePermissions?: unknown[];
  chromeNewProfile?: ProfileRef | null; chromeProfiles?: ProfileRef[] | null;
  chromeProfileNotes?: (ProfileRef & { note: string })[];
};
type Snapshot = { prefs: Prefs; chromeCapability: boolean | 'available' | 'unsupported' | null; chromeWaiting: readonly string[]; hostRevision?: number };
// 会話の Chrome の窓の使い回し（core/chrome/window-reuse.mjs と同じ値・既定）
type WindowReuse = 'conversation' | 'routine' | 'bot';
const WINDOW_REUSE: readonly WindowReuse[] = ['bot', 'routine', 'conversation'];
const DEFAULT_WINDOW_REUSE: WindowReuse = 'bot';
const normalizeWindowReuse = (value?: string): WindowReuse => WINDOW_REUSE.find(v => v === value) ?? DEFAULT_WINDOW_REUSE;
const WINDOW_REUSE_LABEL: Record<WindowReuse, string> = {
  bot: 'settings.browser.agentBrowser.windowReuse.bot',
  routine: 'settings.browser.agentBrowser.windowReuse.routine',
  conversation: 'settings.browser.agentBrowser.windowReuse.conversation',
};

export interface BrowserSettingsOptions {
  available: boolean;
  source: {
    getSnapshot: () => Snapshot;
    subscribe: (listener: () => void) => () => void;
    onChrome: (listener: (state: ChromeState) => void) => () => void;
    status: () => Promise<ChromeState>;
    profiles: () => Promise<Profile[]>;
    setSetting: (key: string, value: unknown) => Promise<unknown>;
    resetSetting: (key: string) => Promise<unknown>;
    command: (action: ChromeAction) => Promise<unknown>;
  };
  getAgentLabel: (id: string) => string;
  computer?: ReturnType<typeof createDeviceSettings>['computer'];
}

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

const has = (prefs: Prefs, key: keyof Prefs) => Object.prototype.hasOwnProperty.call(prefs, key);
const hostSource = (custom: boolean, t: Translate) => custom
  ? { kind: 'local' as const, scopeName: t('pattern.scope.host') }
  : { kind: 'default' as const };

function normalizeSiteOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return null;
    if (url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}

function ResetIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 12a8 8 0 1 0 2.4-5.7" />
    <path d="M4 4v4.5h4.5" />
  </svg>;
}

function ChevronRightIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 7l5 5-5 5" />
  </svg>;
}

function ChevronLeftIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="m14 6-6 6 6 6" />
  </svg>;
}

function AccessSelect({ id, value, label, onChange, t }: { id: string; value: string; label: string; onChange: (value: string) => void; t: Translate }) {
  return <Select id={id} className="oa-access" aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>
    {(['always', 'ask', 'off'] as const).map(level => <option key={level} value={level}>{t(`settings.accessLevel.${level}`)}</option>)}
  </Select>;
}

function SiteRow({ site, save, t }: { site: Site; save: (mode?: Site['mode']) => void; t: Translate }) {
  return <div className="oa-site-row">
    <span className="oa-site-name" title={site.origin}>{site.origin}</span>
    <div className="oa-site-actions">
      <div className="seg sec" role="group" aria-label={site.origin}>
        {(['always', 'ask'] as const).map(mode => <Button key={mode} className={site.mode === mode ? 'on' : undefined}
          aria-pressed={site.mode === mode} onClick={() => save(mode)}>{t(`settings.browser.confirm.${mode}`)}</Button>)}
      </div>
      <Button className="btn btn-quiet oa-remove-btn" aria-label={t('settings.operationAccess.removeSite', { origin: site.origin })}
        onClick={() => save()}>{t('settings.browser.confirm.remove')}</Button>
    </div>
  </div>;
}

function ProfileNote({ value, onSave, label, placeholder }: {
  value: string; onSave: (value: string) => void; label: string; placeholder: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input className="oa-note-input" value={draft ?? value} autoComplete="off" maxLength={NOTE_MAX} aria-label={label} placeholder={placeholder}
    onChange={event => setDraft(event.currentTarget.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
    onBlur={() => {
      if (draft === null) return;
      const next = draft.trim();
      setDraft(null);
      if (next !== value) onSave(next);
    }} />;
}

function ChromeProfiles({ prefs, profiles, save, reset, t }: {
  prefs: Prefs;
  profiles: Profile[];
  save: (key: string, value: unknown, keepError?: boolean) => Promise<unknown> | void;
  reset: (key: string) => Promise<unknown> | void;
  t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const radioName = useId();
  const summaryRef = useRef<HTMLButtonElement>(null);
  const radiosRef = useRef(new Map<string, HTMLInputElement>());
  const wasOpenRef = useRef(false);
  const restoreFocusRef = useRef(false);

  const multiBrowser = new Set(profiles.map(p => p.browser)).size > 1;
  const nameOf = (p: Profile) => multiBrowser ? `${browserLabel(p.browser)} · ${profileLabel(p, profiles)}` : profileLabel(p, profiles);
  const explicit = validProfileRef(prefs.chromeNewProfile) ? profileKey(prefs.chromeNewProfile!) : '';
  const limited = Array.isArray(prefs.chromeProfiles) ? new Set(prefs.chromeProfiles.filter(validProfileRef).map(profileKey)) : null;
  const allowedOf = (p: Profile) => limited ? limited.has(profileKey(p)) : true;
  const allowedCount = profiles.filter(allowedOf).length;
  const defaultProfile = explicit ? profiles.find(p => profileKey(p) === explicit) : undefined;
  const summary = defaultProfile ? nameOf(defaultProfile) : t('settings.browser.profiles.lastUsed');
  const hasCustomDefault = Boolean(defaultProfile);
  const hasCustomAllowed = limited !== null && allowedCount < profiles.length;
  const custom = hasCustomDefault || hasCustomAllowed;

  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!wasOpen && open) {
      const firstKey = defaultProfile ? profileKey(defaultProfile) : profiles[0] ? profileKey(profiles[0]) : '';
      radiosRef.current.get(firstKey)?.focus({ preventScroll: true });
    } else if (wasOpen && !open && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      summaryRef.current?.focus({ preventScroll: true });
    }
  }, [open, defaultProfile, profiles]);

  const closePanel = (restore = true) => {
    restoreFocusRef.current = restore;
    setOpen(false);
  };

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  };

  const saveAllowed = async (p: Profile, allowed: boolean) => {
    const key = profileKey(p);
    const ref = { browser: p.browser, dir: p.dir };
    const current = limited
      ? profiles.filter(row => limited.has(profileKey(row))).map(row => ({ browser: row.browser, dir: row.dir }))
      : profiles.map(row => ({ browser: row.browser, dir: row.dir }));
    if (!allowed) {
      const next = current.filter(row => profileKey(row) !== key);
      if (next.length > 0) await save('chromeProfiles', next);
    } else if (limited) {
      const next = current.some(row => profileKey(row) === key) ? current : [...current, ref];
      await save('chromeProfiles', next.length >= profiles.length ? null : next);
    }
  };

  const chooseDefault = async (p: Profile) => {
    const ref = { browser: p.browser, dir: p.dir };
    if (!allowedOf(p)) {
      const current = limited
        ? profiles.filter(row => limited.has(profileKey(row))).map(row => ({ browser: row.browser, dir: row.dir }))
        : [];
      const next = [...current, ref];
      await save('chromeProfiles', next.length >= profiles.length ? null : next, true);
    }
    await save('chromeNewProfile', ref);
  };

  const resetAll = async () => {
    if (limited !== null) await reset('chromeProfiles');
    if (validProfileRef(prefs.chromeNewProfile)) await reset('chromeNewProfile');
  };

  const saveNote = (p: Profile, note: string) => {
    const rows = (prefs.chromeProfileNotes ?? []).filter(row => profileKey(row) !== profileKey(p));
    void save('chromeProfileNotes', note ? [...rows, { browser: p.browser, dir: p.dir, note }] : rows);
  };

  const sourceNote = formatSettingSourceNote(hostSource(custom, t));
  const resetLabel = formatSettingResetLabel({ targetValue: t('settings.browser.profiles.lastUsed') });

  if (!open) {
    return <div className={custom ? 'oa-chrome-summary-wrap' : 'oa-chrome-summary-wrap oa-chrome-inherited'}>
      <Button ref={summaryRef} className="prow oa-chrome-summary" aria-expanded={false} aria-controls="oaChromeProfiles"
        onClick={() => setOpen(true)}>
        <span className="oa-chrome-label">
          <span className="setting-row-label">{t('settings.browser.profiles.title')}</span>
          <span className="setting-row-note">{sourceNote}</span>
        </span>
        <span className="oa-chrome-val">
          <span className="oa-chrome-name">{summary}</span>
          <span className="oa-chrome-count">{t('settings.operationAccess.usableCount', { count: allowedCount })}</span>
        </span>
        <span className="end" aria-hidden="true"><ChevronRightIcon /></span>
      </Button>
      {custom && <Button className="btn btn-icon setting-row-reset" aria-label={resetLabel} title={resetLabel}
        onClick={() => void resetAll()}><ResetIcon /></Button>}
    </div>;
  }

  return <div className="host-picker host-picker-panel oa-chrome-panel" id="oaChromeProfiles" onKeyDown={handlePanelKeyDown}>
    <div className="plist">
      <Button className="prow backhead host-picker-back" aria-label={t('settings.operationAccess.backToProfiles')}
        onClick={() => closePanel(true)}>
        <span className="ic" aria-hidden="true"><ChevronLeftIcon /></span>
        <span className="lb oa-chrome-back-label">{t('settings.browser.profiles.title')}</span>
        <span className="val" />
        <span className="end" aria-hidden="true" />
      </Button>
    </div>
    <div className="host-picker-grid oa-profile-grid" role="group" aria-label={t('settings.operationAccess.profileGroupLabel')}>
      <span className="chead">{t('settings.operationAccess.defaultColumn')}</span>
      <span className="chead host-picker-child-cell">{t('settings.operationAccess.usableColumn')}</span>
      {profiles.map(p => {
        const key = profileKey(p);
        const isDefault = key === explicit;
        const allowed = allowedOf(p);
        const locked = isDefault || (allowed && allowedCount <= 1);
        const title = isDefault ? t('settings.operationAccess.defaultLocked') : locked ? t('settings.operationAccess.lastLocked') : undefined;
        return <div className="host-picker-row" key={key}>
          <label className="copt host-picker-option">
            <Radio ref={node => { if (node) radiosRef.current.set(key, node); else radiosRef.current.delete(key); }}
              name={radioName} value={key} checked={isDefault}
              aria-label={t('settings.operationAccess.makeDefault', { name: nameOf(p) })}
              onChange={() => void chooseDefault(p)} />
            <span className="tick" aria-hidden="true">{isDefault ? '✓' : ''}</span>
            <span className="cbody">
              <span className="main">{nameOf(p)}</span>
              <span className="sub">{p.dir}</span>
            </span>
          </label>
          <Checkbox className="host-picker-child-cell"
            aria-label={t('settings.operationAccess.allowProfile', { name: nameOf(p) })}
            checked={allowed} disabled={locked} title={title}
            onChange={event => void saveAllowed(p, event.currentTarget.checked)} />
        </div>;
      })}
    </div>
    <div className="oa-notes">
      <h4 className="oa-subhead">{t('settings.browser.profiles.notesTitle')}</h4>
      <p className="browser-setting-note">{t('settings.browser.profiles.notesNote')}</p>
      {profiles.map(p => <label className="oa-note-row" key={profileKey(p)}>
        <span className="oa-note-name" title={p.dir}>{nameOf(p)}</span>
        <ProfileNote value={noteOf(prefs.chromeProfileNotes ?? [], p)} placeholder={t('settings.browser.profiles.notePlaceholder')}
          label={t('settings.browser.profiles.noteLabel', { name: p.name || p.dir })} onSave={note => saveNote(p, note)} />
      </label>)}
    </div>
  </div>;
}

export function BrowserSettings({ available, source, computer, focusConfirmation, focusProfile, t }: BrowserSettingsOptions & {
  focusConfirmation?: boolean; focusProfile?: boolean; t: Translate;
}) {
  const { prefs: saved, chromeCapability, chromeWaiting, hostRevision } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { jobs } = useSettingChanges();
  let prefs = saved;
  for (const job of jobs) {
    if (!job.row || job.error) continue;
    prefs = job.value === undefined ? resetSettingLocally(prefs, job.row) : applySettingLocally(prefs, job.row, job.value);
  }
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [chrome, setChrome] = useState<ChromeState | null>(null);
  const [blocked, setBlocked] = useState(blockedPreviewOrigins);
  const [error, setError] = useState('');
  const [addSiteOpen, setAddSiteOpen] = useState(false);
  const [siteInput, setSiteInput] = useState('');
  const [siteError, setSiteError] = useState('');
  const allowedRef = useRef<HTMLHeadingElement>(null);
  const profilesRef = useRef<HTMLDivElement>(null);
  const addSiteOpener = useRef<HTMLButtonElement>(null);
  const profileRequest = useRef(0);
  const access = browserAccessOf(prefs);
  const sites = browserSitesOf(prefs);

  const save = (key: string, value: unknown, keepError = false) => {
    if (!keepError) setError('');
    return source.setSetting(key, value).catch(err => { if (!err.settingFailed) setError(t('settings.browser.saveFailed', { error: err.message })); });
  };
  const reset = (key: string) => {
    setError('');
    return source.resetSetting(key).catch(err => { if (!err.settingFailed) setError(t('settings.browser.saveFailed', { error: err.message })); });
  };
  const saveSites = (next: Site[]) => void save('browserSites', next);
  // 切り替えた行は、一覧の元の位置のまま。新しいサイトだけ末尾に足す
  const setSiteMode = (origin: string, mode?: Site['mode']) => {
    if (!mode) { saveSites(sites.filter(site => site.origin !== origin)); return; }
    saveSites(sites.some(site => site.origin === origin)
      ? sites.map(site => site.origin === origin ? { origin, mode } : site)
      : [...sites, { origin, mode }]);
  };
  const allowSite = (origin: string) => setSiteMode(origin, 'always');

  const accessCustom = access !== 'always';
  const idleMinutes = normalizeIdleMinutes(prefs.chromeIdleCloseMinutes);
  const idleCustom = has(prefs, 'chromeIdleCloseMinutes') && idleMinutes !== DEFAULT_IDLE_MINUTES;
  const windowReuse = normalizeWindowReuse(prefs.chromeWindowReuse);
  const reuseCustom = has(prefs, 'chromeWindowReuse') && windowReuse !== DEFAULT_WINDOW_REUSE;
  const windowBackground = prefs.chromeWindowBackground !== false;
  const backgroundCustom = has(prefs, 'chromeWindowBackground') && !windowBackground;
  const showProfiles = available && access !== 'off' && chromeCapability === 'available' && profiles.length > 0;
  const pendingOrigins = blocked.filter(origin => !sites.some(site => site.origin === origin && site.mode === 'always'));
  // 接続の節は、使用しないでは隠す（つながっている時だけは、切れるように残す）
  const showConnection = available && Boolean(chromeCapability) && chrome !== null && (access !== 'off' || chrome.state === 'connected');

  useLayoutEffect(() => {
    if (!focusConfirmation || access !== 'ask') return;
    allowedRef.current?.focus({ preventScroll: true });
    allowedRef.current?.scrollIntoView?.({ block: 'start' });
  }, [focusConfirmation, access]);

  useLayoutEffect(() => {
    if (!focusProfile || !showProfiles) return;
    profilesRef.current?.focus({ preventScroll: true });
    profilesRef.current?.scrollIntoView?.({ block: 'start' });
  }, [focusProfile, showProfiles]);

  useEffect(() => {
    const stop = onBlockedPreviewOrigins(() => setBlocked(blockedPreviewOrigins()));
    return () => { stop(); };
  }, []);

  // プロフィールの一覧と Chrome の接続の状態。つながった時にも一覧を取り直す
  useEffect(() => {
    if (!available || chromeCapability == null || chromeCapability === false) { setProfiles([]); return; }
    let mounted = true;
    let eventReceived = false;
    let previous: string | undefined;
    const loadProfiles = () => {
      const request = ++profileRequest.current;
      if (chromeCapability !== 'available') { setProfiles([]); return; }
      void source.profiles().then(rows => {
        if (mounted && request === profileRequest.current) setProfiles(rows);
      }, () => { if (mounted && request === profileRequest.current) setProfiles([]); });
    };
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

  const closeAddSite = () => {
    setAddSiteOpen(false);
    setSiteInput('');
    setSiteError('');
  };

  const confirmAddSite = () => {
    const origin = normalizeSiteOrigin(siteInput);
    if (!origin) {
      setSiteError(t('settings.operationAccess.siteInvalid'));
      return;
    }
    allowSite(origin);
    closeAddSite();
  };

  return <>
    <div className="oa-rows">
      <SettingRow item="browserAccess" label={t('settings.browser.access')}
        source={hostSource(accessCustom, t)}
        reset={accessCustom ? { onReset: () => void reset('browserAccess'), targetValue: t('settings.accessLevel.always') } : undefined}>
        <AccessSelect id="oaBrowserAccess" label={t('settings.browser.access')} value={access} t={t}
          onChange={value => void save('browserAccess', value)} />
      </SettingRow>
      {access === 'ask' && <div className="oa-allow">
        <div className="oa-subbar">
          <h4 className="oa-subhead" ref={allowedRef} tabIndex={-1}>{t('settings.browser.confirm.sites')}</h4>
          <Button ref={addSiteOpener} className="linkbtn oa-sub-action" onClick={() => setAddSiteOpen(true)}>
            {t('settings.operationAccess.addSite')}
          </Button>
        </div>
        <div className="oa-allow-rows">
          {sites.map(site => <SiteRow key={site.origin} site={site} t={t} save={mode => setSiteMode(site.origin, mode)} />)}
          {!sites.length && <div className="oa-empty">{t('settings.computer.empty')}</div>}
        </div>
        {pendingOrigins.length > 0 && <>
          <div className="oa-subbar"><h4 className="oa-subhead">{t('settings.browser.confirm.stopped')}</h4></div>
          <div className="oa-allow-rows">
            {pendingOrigins.map(origin => <div className="oa-site-row" key={origin}>
              <span className="oa-site-name" title={origin}>{origin}</span>
              <div className="oa-site-actions">
                <Button className="btn" aria-label={t('settings.operationAccess.permitSite', { origin })}
                  onClick={() => allowSite(origin)}>{t('settings.browser.confirm.permit')}</Button>
              </div>
            </div>)}
          </div>
        </>}
      </div>}
      {showProfiles && <div ref={profilesRef} tabIndex={-1}>
        <ChromeProfiles prefs={prefs} profiles={profiles} save={save} reset={reset} t={t} />
      </div>}
      {access !== 'off' && <SettingRow item="chromeIdleCloseMinutes" label={t('settings.browser.agentBrowser.idleClose.label')}
        description={t('settings.browser.agentBrowser.idleClose.note')}
        source={hostSource(idleCustom, t)}
        reset={idleCustom ? { onReset: () => void reset('chromeIdleCloseMinutes'), targetValue: idleCloseLabel(DEFAULT_IDLE_MINUTES, t) } : undefined}>
        <Select className="oa-idle" aria-label={t('settings.browser.agentBrowser.idleClose.label')} value={idleMinutes}
          onChange={event => void save('chromeIdleCloseMinutes', Number(event.currentTarget.value))}>
          {idleCloseOptions(idleMinutes).map(minutes => <option key={minutes} value={minutes}>{idleCloseLabel(minutes, t)}</option>)}
        </Select>
      </SettingRow>}
      {access !== 'off' && <SettingRow item="chromeWindowReuse" label={t('settings.browser.agentBrowser.windowReuse.label')}
        description={t('settings.browser.agentBrowser.windowReuse.note')}
        source={hostSource(reuseCustom, t)}
        reset={reuseCustom ? { onReset: () => void reset('chromeWindowReuse'), targetValue: t(WINDOW_REUSE_LABEL[DEFAULT_WINDOW_REUSE]) } : undefined}>
        <Select aria-label={t('settings.browser.agentBrowser.windowReuse.label')} value={windowReuse}
          onChange={event => void save('chromeWindowReuse', normalizeWindowReuse(event.currentTarget.value))}>
          {WINDOW_REUSE.map(value => <option key={value} value={value}>{t(WINDOW_REUSE_LABEL[value])}</option>)}
        </Select>
      </SettingRow>}
      {access !== 'off' && <SettingRow item="chromeWindowBackground" label={t('settings.browser.agentBrowser.windowBackground.label')}
        description={t('settings.browser.agentBrowser.windowBackground.note')}
        source={hostSource(backgroundCustom, t)}
        reset={backgroundCustom ? { onReset: () => void reset('chromeWindowBackground') } : undefined}
        toggle={{ checked: windowBackground, onChange: () => void save('chromeWindowBackground', !windowBackground) }} />}
      {showConnection && chrome && <ChromeConnection chrome={chrome} waiting={chromeWaiting} command={source.command} t={t} />}
    </div>
    {addSiteOpen && <ConfirmDialog
      title={t('settings.operationAccess.addSiteTitle')}
      confirmLabel={t('settings.operationAccess.add')}
      opener={() => addSiteOpener.current}
      onClose={closeAddSite}
      onConfirm={confirmAddSite}
      error={siteError || undefined}
      input={{
        label: t('settings.operationAccess.siteField'),
        value: siteInput,
        placeholder: 'https://example.com',
        required: true,
        onChange: next => { setSiteInput(next); setSiteError(''); },
      }}
    />}
    {computer && <ComputerSettings source={computer} t={t} />}
    {error && <p className="oa-error" role="status">{error}</p>}
  </>;
}
