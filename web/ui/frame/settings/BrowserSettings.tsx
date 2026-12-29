import { useHostView, usePermissionConfirmation } from '../SettingsHost';
import { useShows } from '../../patterns/useShows';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { chevRightIcon, closeIcon, plusIcon } from '../../../icons.mjs';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { Input, Select } from '../../components/Input';
import { Switch } from '../../components/Switch';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { SettingRow } from '../../patterns/SettingRow';
import { applySettingLocally, resetSettingLocally } from '../../data/browser-settings.mjs';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import { browserAccessOf, browserSitesOf } from '../../../operation-access.mjs';
import { profileKey, noteOf, browserLabel, validProfileRef, profileLabel, NOTE_MAX } from '../../../chrome-profile-model.mjs';
import { blockedPreviewOrigins, onBlockedPreviewOrigins } from '../../../preview-confirm.mjs';
import { ChromeConnection, type ChromeAction, type ChromeState } from './ChromeConnection';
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
type Snapshot = {
  prefs: Prefs; chromeCapability: boolean | 'available' | 'unsupported' | null; chromeWaiting: readonly string[]; hostRevision?: number;
  /** ホストの PC の OS（process.platform）。答えない版のホストでは undefined */
  hostPlatform?: string;
};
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

function AccessSelect({ id, value, label, onChange, t }: { id: string; value: string; label: string; onChange: (value: string) => void; t: Translate }) {
  return <Select id={id} className="oa-select" aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>
    {(['always', 'ask', 'off'] as const).map(level => <option key={level} value={level}>{t(`settings.accessLevel.${level}`)}</option>)}
  </Select>;
}

function SiteRow({ site, save, t }: { site: Site; save: (mode?: Site['mode']) => void; t: Translate }) {
  const remove = t('settings.operationAccess.removeSite', { origin: site.origin });
  return <div className="oa-ent oa-fold">
    <span className="oa-name" title={site.origin}>{site.origin}</span>
    <div className="oa-acts">
      <div className="seg sec" role="group" aria-label={site.origin}>
        {(['always', 'ask'] as const).map(mode => <Button key={mode} className={site.mode === mode ? 'on' : undefined}
          aria-pressed={site.mode === mode} onClick={() => save(mode)}>{t(`settings.browser.confirm.${mode}`)}</Button>)}
      </div>
      <Button className="btn btn-icon oa-remove" aria-label={remove} title={remove} onClick={() => save()}><Glyph markup={closeIcon} /></Button>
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

/** 使うプロフィール: 1 行に既定と使える個数、押すとその場に一覧（既定・使える・メモ）を開く */
function ChromeProfiles({ prefs, profiles, save, reset, t }: {
  prefs: Prefs;
  profiles: Profile[];
  save: (key: string, value: unknown, keepError?: boolean) => Promise<unknown> | void;
  reset: (key: string) => Promise<unknown> | void;
  t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const openerRef = useRef<HTMLButtonElement>(null);

  const shows = useShows();
  const manage = shows('chrome.manage');
  const multiBrowser = new Set(profiles.map(p => p.browser)).size > 1;
  const withBrowser = (p: Profile, name: string) => multiBrowser ? `${browserLabel(p.browser)} · ${name}` : name;
  const nameOf = (p: Profile) => withBrowser(p, profileLabel(p, profiles));
  const explicit = validProfileRef(prefs.chromeNewProfile) ? profileKey(prefs.chromeNewProfile!) : '';
  const limited = Array.isArray(prefs.chromeProfiles) ? new Set(prefs.chromeProfiles.filter(validProfileRef).map(profileKey)) : null;
  const allowedOf = (p: Profile) => limited ? limited.has(profileKey(p)) : true;
  const allowedCount = profiles.filter(allowedOf).length;
  const defaultProfile = explicit ? profiles.find(p => profileKey(p) === explicit) : undefined;
  const custom = Boolean(defaultProfile) || (manage && limited !== null && allowedCount < profiles.length);
  const summary = `${defaultProfile ? nameOf(defaultProfile) : t('settings.browser.profiles.lastUsed')} · ${t('settings.operationAccess.usableCount', { count: allowedCount })}`;

  // 開いた一覧の中と、開くボタンの上の Escape は、設定を閉じる前に一覧だけを閉じる
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    openerRef.current?.focus({ preventScroll: true });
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
    if (manage && limited !== null) await reset('chromeProfiles');
    if (validProfileRef(prefs.chromeNewProfile)) await reset('chromeNewProfile');
  };

  const saveNote = (p: Profile, note: string) => {
    const rows = (prefs.chromeProfileNotes ?? []).filter(row => profileKey(row) !== profileKey(p));
    void save('chromeProfileNotes', note ? [...rows, { browser: p.browser, dir: p.dir, note }] : rows);
  };

  return <>
    <SettingRow item="chromeProfiles" className="oa-profile-row" label={t('settings.browser.profiles.title')}
      reset={custom ? { onReset: () => void resetAll(), targetValue: t('settings.browser.profiles.lastUsed') } : undefined}>
      <Button ref={openerRef} className="btn oa-profile-open" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-label={`${t('settings.browser.profiles.title')}: ${summary}`} onClick={() => setOpen(!open)} onKeyDown={closeOnEscape}>
        <span>{summary}</span><Glyph markup={chevRightIcon} />
      </Button>
    </SettingRow>
    {open && <div className="oa-sub oa-profiles" id={listId} role="list" aria-label={t('settings.browser.profiles.title')} onKeyDown={closeOnEscape}>
      {profiles.map((p, index) => {
        const key = profileKey(p);
        const name = nameOf(p);
        const isDefault = key === explicit;
        const allowed = allowedOf(p);
        const locked = isDefault || (allowed && allowedCount <= 1);
        const why = isDefault ? t('settings.operationAccess.defaultLocked') : locked ? t('settings.operationAccess.lastLocked') : undefined;
        return <div className="oa-ent oa-fold" role="listitem" key={key}>
          <span className="oa-avatar" data-color={index % 6 + 1} aria-hidden="true">{Array.from(p.name || p.dir)[0]?.toUpperCase()}</span>
          <span className="oa-name">{withBrowser(p, p.name || p.dir)}
            <small className="oa-dir">{p.dir}</small>
            {isDefault && <span className="oa-badge">{t('settings.operationAccess.defaultBadge')}</span>}</span>
          <div className="oa-acts">
            <ProfileNote value={noteOf(prefs.chromeProfileNotes ?? [], p)} placeholder={t('settings.browser.profiles.notePlaceholder')}
              label={t('settings.browser.profiles.noteLabel', { name })} onSave={note => saveNote(p, note)} />
            {!isDefault && (manage || allowed) && <Button className="btn" aria-label={t('settings.operationAccess.makeDefault', { name })}
              onClick={() => void chooseDefault(p)}>{t('settings.operationAccess.setDefault')}</Button>}
            {/* 外せない理由は、押せないスイッチでも読めるように disabled でなく aria-disabled で止める */}
            {manage && <Switch checked={allowed} aria-disabled={locked || undefined} title={why} aria-description={why}
              aria-label={t('settings.operationAccess.allowProfile', { name })}
              onClick={() => { if (!locked) void saveAllowed(p, !allowed); }} />}
          </div>
        </div>;
      })}
      <p className="oa-lead">{t('settings.browser.profiles.notesNote')}</p>
    </div>}
  </>;
}

export function BrowserSettings({ available, source, focusConfirmation, focusProfile, t }: BrowserSettingsOptions & {
  focusConfirmation?: boolean; focusProfile?: boolean; t: Translate;
}) {
  const host = useHostView();
  const shows = useShows();
  const manage = shows('chrome.manage');
  const { confirm, dialog } = usePermissionConfirmation();
  const { prefs: saved, chromeCapability, chromeWaiting, hostRevision, hostPlatform } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  // 停止中のクラウドで保存を待つ変更は、保存した後の値で見せる
  let prefs = saved;
  for (const job of useSettingChanges().jobs) {
    if (!job.row || job.error) continue;
    prefs = job.value === undefined ? resetSettingLocally(prefs, job.row) : applySettingLocally(prefs, job.row, job.value);
  }
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [chrome, setChrome] = useState<ChromeState | null>(null);
  const [blocked, setBlocked] = useState(() => host.remote ? [] : blockedPreviewOrigins());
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
  const saveSites = (next: Site[]) => confirm(next.some(row => row.mode === 'always' &&
    !sites.some(site => site.origin === row.origin && site.mode === 'always')), () => void save('browserSites', next));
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
  // 効くのは macOS だけ（Windows のウィンドウは、いつも画面の外に隠して開く）。OS の分からないホストでは出す
  const showBackground = !hostPlatform || hostPlatform === 'darwin';
  const canList = available && (!manage || chromeCapability === 'available');
  const showProfiles = canList && access !== 'off' && profiles.length > 0;
  const pendingOrigins = blocked.filter(origin => !sites.some(site => site.origin === origin && site.mode === 'always'));
  // 接続の行は、使わないでは隠す（つながっている時だけは、切れるように残す）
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
    if (host.remote) return;
    const stop = onBlockedPreviewOrigins(() => setBlocked(blockedPreviewOrigins()));
    return () => { stop(); };
  }, []);

  // プロフィールの一覧と Chrome の接続の状態。つながった時にも一覧を取り直す
  useEffect(() => {
    if (!available || (manage && !chromeCapability)) { setProfiles([]); return; }
    let mounted = true;
    let eventReceived = false;
    let previous: string | undefined;
    const loadProfiles = () => {
      const request = ++profileRequest.current;
      if (!canList) { setProfiles([]); return; }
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
    if (manage) void source.status().then(next => {
      if (mounted && !eventReceived) { previous = next.state; setChrome(next); }
    }, () => {});
    loadProfiles();
    return () => { mounted = false; stop(); };
  }, [source, available, chromeCapability, hostRevision, manage, canList]);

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
    <SettingSection>
      <SettingRow item="browserAccess" wide label={t('settings.browser.access')}
        reset={accessCustom ? { onReset: () => confirm(true, () => void reset('browserAccess')), targetValue: t('settings.accessLevel.always') } : undefined}>
        <AccessSelect id="oaBrowserAccess" label={t('settings.browser.access')} value={access} t={t}
          onChange={value => confirm(access === 'off' || value === 'always', () => void save('browserAccess', value))} />
      </SettingRow>
      {access === 'ask' && <div className="oa-sub">
        <div className="oa-subbar">
          <h4 className="oa-subhead" ref={allowedRef} tabIndex={-1} data-setting-label={t('settings.browser.confirm.sites')}>{t('settings.browser.confirm.sites')}</h4>
          <Button ref={addSiteOpener} className="btn oa-add" onClick={() => setAddSiteOpen(true)}>
            <Glyph markup={plusIcon} />{t('settings.operationAccess.addSite')}
          </Button>
        </div>
        {sites.map(site => <SiteRow key={site.origin} site={site} t={t} save={mode => setSiteMode(site.origin, mode)} />)}
        {!sites.length && <p className="oa-lead">{t('settings.computer.empty')}</p>}
        {pendingOrigins.length > 0 && <>
          <div className="oa-subbar"><h4 className="oa-subhead">{t('settings.browser.confirm.stopped')}</h4></div>
          {pendingOrigins.map(origin => <div className="oa-ent" key={origin}>
            <span className="oa-name" title={origin}>{origin}</span>
            <div className="oa-acts">
              <Button className="btn btn-quiet" aria-label={t('settings.operationAccess.permitSite', { origin })}
                onClick={() => allowSite(origin)}>{t('settings.browser.confirm.permit')}</Button>
            </div>
          </div>)}
        </>}
      </div>}
      {dialog}
      {!manage && available && <p className="setting-note">{t('settingsHost.chrome', { name: host.name ?? '' })}</p>}
      {manage && showConnection && chrome && <ChromeConnection chrome={chrome} waiting={chromeWaiting} command={source.command} t={t} />}
      {showProfiles && <div className="oa-profiles-at" ref={profilesRef} tabIndex={-1}>
        <ChromeProfiles prefs={prefs} profiles={profiles} save={save} reset={reset} t={t} />
      </div>}
    </SettingSection>
    {access !== 'off' && <SettingSection item="chromeIdleCloseMinutes" title={t('settings.browser.windows')}>
      <SettingRow item="chromeIdleCloseMinutes" wide label={t('settings.browser.agentBrowser.idleClose.label')}
        help={t('settings.browser.agentBrowser.idleClose.note')}
        reset={idleCustom ? { onReset: () => void reset('chromeIdleCloseMinutes'), targetValue: idleCloseLabel(DEFAULT_IDLE_MINUTES, t) } : undefined}>
        <Select className="oa-select" aria-label={t('settings.browser.agentBrowser.idleClose.label')} value={idleMinutes}
          onChange={event => void save('chromeIdleCloseMinutes', Number(event.currentTarget.value))}>
          {idleCloseOptions(idleMinutes).map(minutes => <option key={minutes} value={minutes}>{idleCloseLabel(minutes, t)}</option>)}
        </Select>
      </SettingRow>
      <SettingRow item="chromeWindowReuse" wide label={t('settings.browser.agentBrowser.windowReuse.label')}
        help={t('settings.browser.agentBrowser.windowReuse.note')}
        reset={reuseCustom ? { onReset: () => void reset('chromeWindowReuse'), targetValue: t(WINDOW_REUSE_LABEL[DEFAULT_WINDOW_REUSE]) } : undefined}>
        <Select className="oa-select" aria-label={t('settings.browser.agentBrowser.windowReuse.label')} value={windowReuse}
          onChange={event => void save('chromeWindowReuse', normalizeWindowReuse(event.currentTarget.value))}>
          {WINDOW_REUSE.map(value => <option key={value} value={value}>{t(WINDOW_REUSE_LABEL[value])}</option>)}
        </Select>
      </SettingRow>
      {showBackground && <SettingRow item="chromeWindowBackground" label={t('settings.browser.agentBrowser.windowBackground.label')}
        help={t('settings.browser.agentBrowser.windowBackground.note')}
        reset={backgroundCustom ? { onReset: () => void reset('chromeWindowBackground'), targetValue: t('pattern.settingRow.on') } : undefined}
        toggle={{ checked: windowBackground, onChange: () => void save('chromeWindowBackground', !windowBackground) }} />}
    </SettingSection>}
    {addSiteOpen && <ConfirmDialog
      title={t('settings.operationAccess.addSite')}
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
    {error && <p className="oa-error" role="status">{error}</p>}
  </>;
}
