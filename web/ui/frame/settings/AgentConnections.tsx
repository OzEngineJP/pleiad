import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useSettingChanges } from '../../patterns/SettingSave';
import { Button } from '../../components/Button';
import { Shown } from '../../components/Shown';
import { Input, Radio } from '../../components/Input';
import { AuthLinkContents } from '../../components/AuthLinkContents';
import { RunningMark } from '../../components/RunningMark';
import type { Translate } from '../types';
import { settleFocus } from '../../data/agent-connection-island.mjs';
import { ARC_CENTER } from '../../../run-arc-path.mjs';
import { agentBrand } from '../../../agent-brands.mjs';
import { brandLogoUrl, ensureBrandMark } from '../../../brand-marks.mjs';
import { formatBytes } from '../../../folder-upload.mjs';
import { bodyAction, sdkFailedText, sdkFolded, sdkKey } from '../../../agent-row-core.mjs';
import { ConnectionPanels, type ConnectionPanelsSource } from '../../agents/ConnectionPanels';
import { LoginBox } from '../../agents/LoginBox';

type Backend = { id: string; label: string; shortLabel?: string | null; capabilities?: Record<string, any> };
type Auth = Record<string, any>;
type CliExecutable = {
  path: string; pathDisplay?: string; version?: string; prerelease?: boolean; source?: string;
  missing?: boolean; unreadable?: boolean;
};
type CliSelectionStatus = {
  mode: 'auto' | 'custom' | 'env'; selected: string | null; envCommand: string | null; envName?: string | null;
  missingSelected?: boolean; unreadableSelected?: boolean; newerVersion?: string | null;
  automatic: CliExecutable | null; effective: CliExecutable | null; candidates: CliExecutable[];
  runningExecutable?: CliExecutable | CliExecutable[] | null; executableUpdate?: { available: boolean; unknown?: boolean } | null;
  runningConversations: number; pending: { path: string | null; automatic: boolean } | null;
  switching: boolean; selectable: boolean;
  /** 版の更新。無ければ何も出さない（古くない・環境変数で固定・更新の仕方が分からない） */
  update?: { state: 'ready' | 'running' | 'denied' | 'failed' | 'manual'; command: string | null } | null;
};
type CliSelectionSource = {
  readonly status: CliSelectionStatus | null; readonly error: string; readonly hostName?: string;
  refresh: () => Promise<unknown>; select: (path: string | null) => Promise<CliSelectionStatus>;
  probe: (path: string) => Promise<CliExecutable & { exists?: boolean }>; switchNow: () => Promise<CliSelectionStatus>;
  update: () => Promise<void>;
};
type RowAgent = { id: string; label: string; capabilities?: Record<string, any>; installUrl?: string; installCommand?: string };
type Step = { id: string; step: 'body' | 'sdk' } | null;

/** 設定の画面が使う、認証・接続先の状態と操作。状態の持ち主は共有の認証の部品（web/agent-connections.mjs）で、この画面は描くだけ */
export interface AgentConnectionsSource extends ConnectionPanelsSource {
  read: () => {
    backends: Backend[];
    auth: Map<string, Auth>;
    authNote: Map<string, string>;
    logoutNote: Map<string, string>;
    authUrl: Map<string, { url: string; message?: string }>;
  };
  subscribe: (listener: () => void) => () => void;
  agentRows: {
    on: Record<string, (agent: RowAgent) => unknown>;
    copied: Set<string>;
    termsUrl: string;
    plan: (agents: RowAgent[]) => { near: Step };
    bodyOf: (agent: RowAgent) => string;
  };
  rowAgent: (backend: Backend) => RowAgent;
  checkAuthNow: (backend: Backend) => unknown;
  submitCode: (backend: Backend, input: string) => Promise<boolean>;
  focusTargets: {
    auth: { agent: string; pending: boolean } | null;
    logout: { agent: string; sel: string } | null;
  };
  cliSelection?: (backendId: string) => CliSelectionSource | undefined;
}

/** 描き直しで消えうる要素に居たとき、同じカードの同じ役の要素へ戻すための目印 */
function keepSelector(sec: HTMLElement, active: Element | null): { sel: string; agent: string } | null {
  const a = active as HTMLElement | null;
  const card = a?.closest?.('.agent-card') as HTMLElement | null | undefined;
  if (!a || !card || !sec.contains(a)) return null;
  let sel: string | null = null;
  if (a.matches('.connect')) sel = '.connect';
  else if (a.matches('[data-add]')) sel = '[data-add]';
  else if (a.matches('.conn-kinds .mp-preset')) sel = `.conn-kinds .mp-preset[data-kind="${CSS.escape(a.dataset.kind ?? '')}"]`;
  // CLI のログインのカードの中の確かめ（ログアウトの［やめる］［ログアウト］）。描き直しても確かめの中に居させる（Esc が確かめに届くように）
  else if (a.matches('.mp-confirm [data-confirm]')) sel = `[data-conn="cli"] .mp-confirm [data-confirm="${CSS.escape(a.dataset.confirm ?? '')}"]`;
  else {
    const act = (a.closest('[data-act]') as HTMLElement | null)?.dataset.act;
    if (act) sel = `[data-act="${act}"]`;
  }
  return sel && card.dataset.agent ? { sel, agent: card.dataset.agent } : null;
}

/** エージェントのロゴ（14px）。mark 型は文書内の <symbol> を #mark で参照し、色は .row-be-<id>（web/style.css） */
export function BackendLogo({ id, label }: { id: string; label: string }) {
  const brand = agentBrand(id);
  const src = brand ? brandLogoUrl(brand.logo) : null;
  if (!brand || !src) return <span className="row-be" title={label} role="img" aria-label={label}>◇</span>;
  return <span className={`row-be row-be-${id}`} title={label}>
    {brand.mark
      ? <svg viewBox="0 0 24 24" role="img" aria-label={label}><use href={`#${ensureBrandMark(brand.logo)}`} /></svg>
      : <img src={src} alt={label} draggable={false} />}
  </span>;
}

function State({ kind, wait, children }: { kind?: string; wait?: boolean; children: ReactNode }) {
  return <span className={`st${kind ? ` ${kind}` : ''}`}>{wait && <RunningMark />}{children}</span>;
}

function BodyState({ body, remote, t }: { body: string; remote: boolean; t: Translate }) {
  switch (body) {
    case 'noinst': return <State kind="out">{t('settings.agents.notInstalled')}</State>;
    case 'waiting-install': return <State kind="wait" wait>{t('settings.agents.notInstalled')}</State>;
    case 'nologin': return <State kind="out">{remote ? t('remote.loginOnHostShort') : t('settings.agents.loggedOut')}</State>;
    case 'expired': return <State kind="fail">{t('settings.agents.expired')}</State>;
    case 'pending': return <State kind="wait" wait>{t('settings.agents.loginPending')}</State>;
    case 'checkFailed': return <State kind="out">{t('settings.agents.checkFailed')}</State>;
    case 'ok': return <State>{t('settings.agents.stateOn')}</State>;
    default: return <State kind="out">{t('settings.agents.unconfirmed')}</State>;
  }
}

function SdkState({ st, t }: { st: Auth; t: Translate }) {
  const sdk = st.sdk;
  switch (sdkKey(st)) {
    case 'none': return <State kind="out">{t('settings.agents.row.sdkNone')}</State>;
    case 'fetching': {
      const f = sdk.fetching;
      const received = formatBytes(f.received ?? 0);
      const text = f.total
        ? t('settings.agents.claudeSdk.fetching', { received, total: formatBytes(f.total) })
        : t('settings.agents.claudeSdk.fetchingUnknown', { received });
      const pct = f.total ? Math.min(100, Math.round(((f.received ?? 0) / f.total) * 100)) : 0;
      return <>
        <State kind="fetching" wait>{text}</State>
        <span className={`bar mini${f.total ? '' : ' ind'}`} role="progressbar" aria-label={t('settings.agents.claudeSdk.progressLabel')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: f.total ? `${pct}%` : '30%' }} /></span>
      </>;
    }
    case 'failed': return <State kind="fail">{`⚠ ${sdkFailedText(sdk.error)}`}</State>;
    case 'ready': return <State>{t('settings.agents.row.sdkReady')}</State>;
    default: return null;
  }
}

const filled = (primary: boolean) => (primary ? 'btn btn-primary' : 'btn btn-quiet');

function ExternalIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </svg>;
}

function AgentRow({ backend, st, near, hasConns, open, source, t }: {
  backend: Backend; st: Auth; near: Step; hasConns: boolean; open: boolean; source: AgentConnectionsSource; t: Translate;
}) {
  const { stopped } = useSettingChanges();
  const kit = source.agentRows;
  const agent = source.rowAgent(backend);
  const remote = source.isRemote();
  const body = kit.bodyOf(agent);
  const sdk = sdkKey(st);
  const action = bodyAction(agent, body, { primary: near?.id === agent.id && near.step === 'body', remote, on: kit.on });
  // 接続先の一覧を持つエージェントのログインは、一覧の CLI のログインのカードへ移す
  const bodyButton = action && !(hasConns && action.act === 'login') ? action : null;
  const showCheck = st.supported && !st.pending && !remote;
  const checkButton = (
    <Button className="btn" data-act="check" onClick={event => { event.stopPropagation(); source.checkAuthNow(backend); }}>
      {t('settings.agents.checkStatus')}
    </Button>
  );
  // 頭の行の状態は「● 接続先 N」か「⚠ 対応が要る接続先 N」。登録したアカウントが使えるだけで CLI のログインが無い行も、数で見せる
  const counted = hasConns && (['ok', 'nologin', 'expired'].includes(body)
    || (body === 'unconfirmed' && st.accountReady && !st.loggedIn && !st.unconfirmed));
  const counts = counted ? source.conn.connCounts(backend, st) : null;
  const terms = sdk === 'none' && !remote;
  return <div className={`arow ar2`} data-row={agent.id} data-sig={`${body}/${sdk ?? ''}`}>
    <BackendLogo id={agent.id} label={agent.label} />
    <div className="ar2-m ar2-h">
      <span className="arow-n">{agent.label}</span>
      <span className="arow-s">
        {stopped && (st.checkFailed || st.error || body === 'unconfirmed')
          ? <State>{t('stopped.background')}</State> : counts
          ? <span className={counts.fix ? 'st fail' : 'st'}>{counts.fix ? t('conn.needFix', { n: counts.fix }) : t('conn.count', { n: counts.n })}</span>
          : <BodyState body={body} remote={remote} t={t} />}
      </span>
    </div>
    <div className="ar2-a">
      {bodyButton && <Button key={bodyButton.act} className={bodyButton.className} data-act={bodyButton.act} aria-label={bodyButton.aria}
        onClick={event => {
          event.stopPropagation();
          if (bodyButton.act === 'cancel') event.currentTarget.disabled = true;
          bodyButton.run();
        }}>
        {bodyButton.label}{bodyButton.act === 'reopen' && <ExternalIcon />}
      </Button>}
      {hasConns
        ? showCheck && bodyButton?.act !== 'check' && checkButton
        : st.supported && st.loggedIn && !st.pending && !remote && <>
          <Button className="btn" data-act="login" onClick={event => { event.stopPropagation(); source.conn.askLogout(backend); }}>
            {t('settings.agents.signOut')}
          </Button>
          {/* 受動の確認では接続やモデルが空のまま残ることがあるため、人の明示操作で確かめ直せる入口を残す */}
          {checkButton}
        </>}
      {hasConns && <Button className="btn connect" aria-expanded={open} onClick={event => { event.stopPropagation(); source.conn.toggleAgentConn(backend); }}>
        <span className="t">{t('conn.toggle')}</span>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </Button>}
    </div>
    {!remote && body === 'waiting-install' && agent.installCommand && <div className="ar2-w">
      <div className="ar2-cmd">
        <code>{agent.installCommand}</code>
        <Button className="btn" data-act="copy" onClick={event => { event.stopPropagation(); void kit.on.copy(agent); }}>
          {kit.copied.has(agent.id) ? t('settings.agents.commandCopied') : t('settings.agents.copyCommand')}
        </Button>
      </div>
    </div>}
    {sdk && !sdkFolded(body, sdk) && <>
      <div className="ar2-m ar2-h ar2-sub" data-path="sdk">
        <span className="ar2-sn">Claude Agent SDK</span>
        <span className="arow-s"><SdkState st={st} t={t} /></span>
      </div>
      <div className="ar2-a ar2-sub-a">
        {!remote && (sdk === 'none' || sdk === 'failed') && <Button className={filled(near?.id === agent.id && near.step === 'sdk')} data-act="sdk"
          onClick={event => { event.stopPropagation(); void kit.on.sdk(agent); }}>
          {t(sdk === 'none' ? 'settings.agents.claudeSdk.fetch' : 'settings.agents.claudeSdk.retry')}
        </Button>}
      </div>
      {/* 押すことが同意なので、規約への道をここに置く */}
      {terms && <div className="ar2-w ar2-d">
        <a className="lnk q" href={kit.termsUrl} target="_blank" rel="noreferrer">{t('settings.agents.claudeSdk.terms')}</a>
      </div>}
    </>}
  </div>;
}

const CODEX_FLASH_MS = 700; // wait: 版の入れ替わりを色の変化で見せる（CSS の agent-row-flash と同じ長さ）
const COPIED_MS = 2_000; // wait: 「コピーしました」を読める長さ（ほかのコマンドの行と同じ）
const CUSTOM_PROBE_MS = 600; // wait: パスの入力が止まってから確かめる

function sameExePath(a?: string | null, b?: string | null) {
  if (!a || !b) return false;
  const norm = (value: string) => value.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 裏で待っている印（web/arc.mjs の satMark と同じ形）。実行中の会話が終わるのを待つ切り替えに使う */
function SatMark({ count, label }: { count: number; label: string }) {
  const n = Math.max(1, Math.min(3, Math.floor(count) || 1));
  const orbit = (deg: number) => {
    const a = (deg - 90) * Math.PI / 180;
    return [ARC_CENTER + 4.6 * Math.cos(a), ARC_CENTER + 4.6 * Math.sin(a)];
  };
  return <span className="run sat" role="img" aria-label={label} title={label}><svg viewBox="0 0 14 14">
    {Array.from({ length: n }, (_, i) => { const [cx, cy] = orbit(i * 360 / n); return <circle key={i} r={1.45} cx={cx} cy={cy} />; })}
  </svg></span>;
}

function preTag(version: string | undefined, tr: (key: string, values?: Record<string, string | number>) => string) {
  const lower = String(version ?? '').toLowerCase();
  return lower.includes('alpha') ? tr('alpha') : lower.includes('beta') ? tr('beta') : tr('pre');
}

/** 人が打つコマンドと［コピー］ */
function CommandLine({ command, t }: { command: string; t: Translate }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return <div className="ar2-cmd">
    <code>{command}</code>
    <Button type="button" className="btn" data-act="copy" onClick={() => { void navigator.clipboard.writeText(command).then(() => setCopied(true), () => {}); }}>
      {copied ? t('settings.agents.commandCopied') : t('settings.agents.copyCommand')}
    </Button>
  </div>;
}

/** エージェントの実行ファイルの行と、候補を選ぶ折り畳み（恒久策 E。自動の選び方は恒久策 D）。toUpdate は［更新］へ焦点を置く（モデルの一覧から来たとき） */
function CliSelectionSection({ st, cli, backend, toUpdate, t }: { st: Auth; cli: CliSelectionSource; backend: Backend; toUpdate: boolean; t: Translate }) {
  // i18n-dynamic: ui:cliSelection.
  const status = cli.status ?? null;
  const agentName = backend.shortLabel ?? backend.label;
  const tr = (key: string, values: Record<string, string | number> = {}) => t(`cliSelection.${key}`, { agent: agentName, env: status?.envName ?? '', ...values });
  const radioName = `cli-pick-${backend.id}`;
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [inputProbe, setProbe] = useState<{ path: string; state: 'checking' | 'ok' | 'missing' | 'unreadable'; row: (CliExecutable & { exists?: boolean }) | null } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [flash, setFlash] = useState(false);
  const probeSeq = useRef(0);
  const previousEffective = useRef('');

  useEffect(() => { if (!cli.status) void cli.refresh(); }, [cli]);
  useEffect(() => {
    if (!status?.pending) { setConfirming(false); return; }
    setOpen(true);
  }, [status?.pending]);
  useEffect(() => {
    if (!status || status.mode !== 'custom' || !status.selected) return;
    const listed = status.candidates.some(row => sameExePath(row.path, status.selected));
    if (!listed) setCustom(value => value || status.selected || '');
  }, [status]);
  const effectiveKey = status?.effective ? `${status.effective.path}\n${status.effective.version ?? ''}` : '';
  useEffect(() => {
    if (!effectiveKey) return;
    if (previousEffective.current && previousEffective.current !== effectiveKey) {
      setFlash(true);
      const timer = setTimeout(() => setFlash(false), CODEX_FLASH_MS);
      return () => clearTimeout(timer);
    }
    previousEffective.current = effectiveKey;
  }, [effectiveKey]);

  const update = status?.update ?? null;
  const updating = update?.state === 'running';
  const updateFailed = update?.state === 'denied' || update?.state === 'failed';
  const canUpdate = update?.state === 'ready' || updateFailed;
  const updateButton = useRef<HTMLButtonElement>(null);
  const arrived = useRef(false);
  // 状態が後から届いても、［更新］が出たところで 1 回だけ焦点を置く
  useEffect(() => {
    if (!toUpdate || arrived.current || !updateButton.current) return;
    arrived.current = true;
    updateButton.current.focus({ preventScroll: true });
  }, [toUpdate, canUpdate]);

  const candidates = status?.candidates ?? [];
  const selectedListed = status?.selected ? candidates.find(row => sameExePath(row.path, status.selected)) : null;
  const serverChoice = !status || status.mode === 'auto' ? 'auto' : selectedListed?.path ?? 'custom';
  const checked = choice ?? serverChoice;
  const disabled = !status?.selectable || status?.switching === true;
  const pendingKey = !status?.pending ? null : status.pending.automatic ? 'auto' : status.pending.path;
  const pendingMatches = (key: string) => pendingKey !== null && (key === 'auto' ? pendingKey === 'auto' : sameExePath(pendingKey, key));
  const running = status?.runningConversations ?? 0;

  // 選択済みのパスはサーバーの最新の版を使う。入れ替え中に再検査・再選択しない。
  const selectedCustom = checked === 'custom' && sameExePath(custom.trim(), status?.selected);
  const probe = selectedCustom ? {
    state: status?.missingSelected ? 'missing' : status?.unreadableSelected ? 'unreadable' : 'ok',
    row: status?.effective,
  } : inputProbe;
  useEffect(() => {
    const seq = ++probeSeq.current;
    if (selectedCustom || checked !== 'custom' || !custom.trim()) { setProbe(null); return; }
    const value = custom.trim();
    setProbe({ path: value, state: 'checking', row: null });
    const timer = setTimeout(() => {
      void cli.probe(value).then(async row => {
        if (probeSeq.current !== seq) return;
        const state = row.exists === false ? 'missing' : row.unreadable ? 'unreadable' : 'ok';
        setProbe({ path: value, state, row });
        // 使えるパス（版が読めなくても、警告つきで使える）なら、そのまま選ぶ。見つからないものは選ばない
        if (state !== 'missing') await cli.select(row.path).then(() => setChoice(null)).catch(() => {});
      }).catch(() => { if (probeSeq.current === seq) setProbe({ path: value, state: 'missing', row: null }); });
    }, CUSTOM_PROBE_MS);
    return () => clearTimeout(timer);
  }, [custom, checked, cli, selectedCustom]);

  async function choose(key: string) {
    if (disabled) return;
    if (key === 'custom') {
      setChoice('custom');
      setOpen(true);
      if (probe && probe.state !== 'missing' && probe.row?.path) await cli.select(probe.row.path).then(() => setChoice(null)).catch(() => {});
      return;
    }
    setChoice(key);
    try { await cli.select(key === 'auto' ? null : key); setChoice(null); } catch { setChoice(null); }
  }

  const eff = status?.effective ?? null;
  const runningExe = Array.isArray(status?.runningExecutable) ? status.runningExecutable[0] ?? null : status?.runningExecutable ?? null;
  const runningDiff = Boolean(runningExe && eff && (runningExe.version && eff.version ? runningExe.version !== eff.version : !sameExePath(runningExe.path, eff.path)));
  const shownExe = runningExe ?? eff;
  const displayPath = shownExe?.pathDisplay || shownExe?.path || st.cliPath || '';
  const version = shownExe?.version || (sameExePath(shownExe?.path, eff?.path) && eff?.version) || st.cliVersion || '';
  const warnMissing = status?.missingSelected === true;
  const showNewer = Boolean(status?.newerVersion && eff?.version && status.newerVersion !== eff.version);
  const more = candidates.length;
  const customWarn = probe?.state === 'unreadable';
  const customMissing = probe?.state === 'missing';
  const probeChecking = probe?.state === 'checking';

  function candidateTags(row: CliExecutable) {
    // 自動の切り替え待ちは、自動で選ばれている行の版がまだ動いていない（同じパスのまま中身が新しくなったときも）
    const waiting = pendingMatches(row.path) || (pendingMatches('auto') && sameExePath(row.path, status?.automatic?.path));
    return <>
      {row.prerelease && <span className="tag pre">{preTag(row.version, tr)}</span>}
      {waiting && <span className="tag rec">{tr('pendingBadge')}</span>}
      {sameExePath(row.path, eff?.path) && !waiting && <span className="st">{tr('inUse')}</span>}
    </>;
  }

  return <>
    <div className={`agent-meta${flash ? ' flash' : ''}`}>
      {(status?.switching || updating) && <RunningMark title={status?.switching ? tr('switchingAria') : tr('updatingAria')} />}
      {!status?.switching && !updating && status?.pending && <SatMark count={running} label={tr('pendingAria')} />}
      <span className="pi">
        {version && <span className="ver">{version}</span>}
        {version && <span className="sep arr">·</span>}
        {cli.hostName && <span className="bin-host"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13l-3-3M20 16H7l3 3" /></svg><span>{cli.hostName}</span></span>}
        <span className="path" title={eff?.path || displayPath}>{displayPath}</span>
      </span>
      {warnMissing && <span className="warn">{tr('missingRow')}</span>}
      {!warnMissing && status?.unreadableSelected && <span className="warn">{tr('unreadable')}</span>}
      {updating ? <span className="hint" role="status">{tr('updating')}</span>
        : showNewer && <span className="hint">{tr('newer', { version: status?.newerVersion ?? '' })}</span>}
      {runningDiff && <span className="hint">{tr('runningDiff', { version: runningExe?.version ?? '' })}</span>}
      {canUpdate && <Button ref={updateButton} type="button" className="btn bin-more" data-act="update" onClick={() => void cli.update()}>{tr('update')}</Button>}
      {status && <Button type="button" className="btn bin-more" aria-expanded={open} disabled={!status.selectable && !open}
        onClick={() => setOpen(value => !value)}>{open ? tr('change') : tr('others', { count: more })}</Button>}
    </div>
    {updateFailed && <div className="auth-note" role="alert">{tr(update?.state === 'denied' ? 'updateDenied' : 'updateFailed')}</div>}
    {update?.command && <CommandLine command={update.command} t={t} />}
    {status && <div className="bin-fold"><div className={`mp-fold${open ? ' open' : ''}`}><div className="mp-fold-in">
      {!status.selectable && <p className="mp-note">{tr('envOverride')}</p>}
      {cli.error && <p className="mp-state" role="alert">{cli.error}</p>}
      <div className="bin-pick" role="radiogroup" aria-label={tr('aria')}>
        <label>
          <Radio name={radioName} value="auto" checked={checked === 'auto'} disabled={disabled} onChange={() => void choose('auto')} />
          <span className="bp-main"><span className="bp-t">
            <span>{tr('auto')}</span>
            {status.automatic?.version && <span className="bp-v">{status.automatic.version}</span>}
            <span className="tag rec">{tr('rec')}</span>
            {pendingMatches('auto') && <span className="tag rec">{tr('pendingBadge')}</span>}
            {!status.pending && serverChoice === 'auto' && <span className="st">{tr('inUse')}</span>}
          </span>
          {status.automatic && <span className="cx-mono">{status.automatic.pathDisplay || status.automatic.path}</span>}</span>
        </label>
        {candidates.map(row => <label key={row.path}>
          <Radio name={radioName} value={row.path} checked={checked !== 'custom' && sameExePath(checked, row.path)} disabled={disabled} onChange={() => void choose(row.path)} />
          <span className="bp-main"><span className="bp-t">
            {row.version && <span className="bp-v">{row.version}</span>}
            <span className="bp-k">{tr(`source.${row.source || 'other'}`)}</span>
            {candidateTags(row)}
            {row.unreadable && <span className="warn">{tr('unreadable')}</span>}
          </span>
          <span className="cx-mono">{row.pathDisplay || row.path}</span></span>
        </label>)}
        <label>
          <Radio name={radioName} value="custom" checked={checked === 'custom'} disabled={disabled} onChange={() => void choose('custom')} />
          <span className="bp-main"><span className="bp-t"><span>{tr('custom')}</span>
            {!status.pending && serverChoice === 'custom' && <span className="st">{tr('inUse')}</span>}
          </span></span>
        </label>
        <div className="bp-custom">
          <span className="cpath-wrap">
            <Input className="cpath" type="text" spellCheck={false} autoComplete="off" aria-label={tr('pathAria')}
              placeholder={status.automatic?.path || backend.id} value={custom} disabled={disabled}
              aria-invalid={customMissing || undefined}
              onFocus={() => { if (checked !== 'custom') setChoice('custom'); }}
              onChange={event => { setChoice('custom'); setCustom(event.target.value); }} />
            {probeChecking && <RunningMark title={tr('checkingAria')} />}
          </span>
          {probe && !probeChecking && <div className={`bp-res${customWarn || customMissing ? ' warn' : ''}`}>
            {probe.state === 'ok' && <span>{probe.row?.version}</span>}
            {customWarn && <span>{tr('unreadable')}</span>}
            {customMissing && <span>{tr('missing')}</span>}
          </div>}
        </div>
        {status.pending && running > 0 && <div className="bp-act">
          <Button type="button" className="btn" data-act="switch-now" disabled={status.switching} onClick={() => setConfirming(true)}>{tr('switchNow')}</Button>
        </div>}
        {confirming && status.pending && running > 0 && <div className="mp-confirm" role="group">
          <p className="q">{tr('confirm', { count: running })}</p>
          <div className="acts">
            <Button type="button" className="btn" data-act="cancel" onClick={() => setConfirming(false)}>{tr('cancel')}</Button>
            <Button type="button" className="btn btn-primary" data-act="do-switch" onClick={() => { setConfirming(false); void cli.switchNow().catch(() => {}); }}>{tr('confirmGo')}</Button>
          </div>
        </div>}
      </div>
    </div></div></div>}
  </>;
}

function statusText(st: Auth, t: Translate) {
  return st.installed === false ? t('settings.agents.notInstalled')
    : !st.supported ? (st.error ? t('settings.agents.statusError', { error: st.error }) : t('settings.agents.loginUnsupported'))
    : st.pending ? t('settings.agents.loginPending')
    : st.checkFailed ? t('settings.agents.checkFailed')
    : st.unconfirmed ? t('settings.agents.unconfirmed')
    : st.loggedIn ? t('settings.agents.stateOn')
    : t('settings.agents.loggedOut');
}

/**
 * 設定 › エージェントの接続先の一覧。エージェントごとの行（状態・操作・SDK）と、
 * 開け閉めする接続先の一覧（CLI のログイン・アカウント・互換の接続先）を並べる。
 * 一覧の中身は ConnectionPanels（状態は web/ui/data/connections/ の controller と store）。開け閉めはカードごとに Shown（hidden と薄れ）で切り替え、木は作り直さない
 */
export function AgentConnections({ source, agent, toUpdate = false, live, t }: {
  source: AgentConnectionsSource; agent?: string; toUpdate?: boolean; live: (text: string) => void; t: Translate;
}) {
  const { stopped, refresh } = useSettingChanges();
  const sec = useRef<HTMLDivElement>(null);
  const keep = useRef<{ sel: string; agent: string } | null>(null);
  const spoken = useRef(new Map<string, string>());
  const [version, bump] = useReducer((n: number) => n + 1, 0);

  // 描き直す前に居た場所を覚える（押したボタンが入れ替わるカードで、同じ役の要素へ戻すため）
  useLayoutEffect(() => source.subscribe(() => {
    if (sec.current) keep.current = keepSelector(sec.current, document.activeElement);
    // 共有の部品は描き直した直後に焦点を触る（描き直しは同期で終わる前提）ので、その場で描く
    flushSync(bump);
  }), [source]);

  /** 外から開いたときに寄せるための、エージェントごとのカードの要素 */
  const cardNodes = useRef(new Map<string, HTMLElement>());
  const state = source.read();
  const targets = state.backends;
  const plan = source.agentRows.plan(targets.map(source.rowAgent));
  const openAgent: string = source.conn.openAgent;
  const cards = targets.map(b => {
    const st = state.auth.get(b.id) ?? {};
    // 接続先の一覧を持つエージェント（アカウント・互換）。持たない Devin の頭の行は今のまま
    const accounts = Boolean(b.capabilities?.accounts) && st.installed !== false;
    const endpoints = Boolean(b.capabilities?.compatEndpoints) && st.installed !== false;
    const hasConns = st.installed !== false && Boolean(accounts || endpoints || (b as Backend & { defaultConnectionLabel?: string }).defaultConnectionLabel);
    return { b, st, accounts, endpoints, hasConns };
  });

  // 一覧の数を出すための取得・焦点を戻す・読み上げ
  useLayoutEffect(() => {
    const root = sec.current;
    if (!root) return;
    for (const c of cards) if (c.hasConns) source.conn.askConnLists(c.b);
    // 押したボタンが消えたカード・確かめを開閉したカードでは、入れ替わったボタンへ
    settleFocus(root, { focusTargets: source.focusTargets, authState: state.auth, keep: keep.current });
    keep.current = null;
    // 状態が変わったカードだけ読み上げる（初めて描くときは読まない）
    for (const c of cards) {
      const failed = !c.st.pending && state.authNote.get(c.b.id);
      const said = stopped ? t('stopped.background') : [statusText(c.st, t), failed].filter(Boolean).join(' ');
      if (spoken.current.has(c.b.id) && spoken.current.get(c.b.id) !== said) live(`${c.b.label}: ${said}`);
      spoken.current.set(c.b.id, said);
    }
  }, [version, source, t, stopped]);

  // 外から開く（入力欄の「接続先を管理…」など）。最初に描いた後に、そのエージェントの一覧を開く（版の更新へ来たときは行へ寄せるだけ）
  useLayoutEffect(() => {
    if (!agent || !sec.current) return;
    if (!toUpdate) source.conn.revealAgentConns(agent);
    cardNodes.current.get(agent)?.scrollIntoView?.({ block: 'nearest' });
  }, [agent, toUpdate, source]);
  useLayoutEffect(() => () => source.conn.closeAgentConns(), [source]);

  return <Shown id="authSec" ref={sec} shown={targets.length > 0}>
    {targets.length > 0 && <div className="agent-list">
      {cards.map(({ b, st, accounts, endpoints, hasConns }) => {
        const failed = !st.pending && state.authNote.get(b.id);
        // 接続先の一覧を持たないエージェントのログアウトの失敗は、頭の行の［ログアウト］を押したこのカードに出す
        const outFailed = !hasConns && state.logoutNote.get(b.id);
        // 待っている間の、ログインの画面を開く・リンクを写す入口（URL はホストの窓にだけ届く）
        const pending = state.authUrl.get(b.id);
        const url = st.pending && pending?.url;
        const accountMeta = !hasConns && st.loggedIn && st.account;
        const open = hasConns && openAgent === b.id;
        const cli = b.capabilities?.cliSelection ? source.cliSelection?.(b.id) : undefined;
        return <article className={`agent-card${open ? ' open' : ''}`} data-agent={b.id} key={b.id}
          ref={node => { if (node) cardNodes.current.set(b.id, node); else cardNodes.current.delete(b.id); }}>
          <AgentRow backend={b} st={st} near={plan.near} hasConns={hasConns} open={open} source={source} t={t} />
          {cli
            ? <CliSelectionSection st={st} cli={cli} backend={b} toUpdate={toUpdate && agent === b.id} t={t} />
            : (accountMeta || st.cliPath) && <div className="agent-meta">
              {accountMeta && <span className="acct">{st.account}</span>}
              {accountMeta && st.cliPath && <span className="sep">·</span>}
              {st.cliPath && <span className="path"
                title={st.cliVersion ? t('settings.agents.cliVersion', { agent: b.label, version: st.cliVersion }) : undefined}>{st.cliPath}</span>}
            </div>}
          {hasConns && <Shown className="agent-conn" shown={open}>
            <ConnectionPanels b={b} st={st} accounts={accounts} endpoints={endpoints} source={source} t={t} />
          </Shown>}
          {stopped && st.lastReadAt && <small className="agent-meta">{t('stopped.lastRead', { time: new Date(st.lastReadAt).toLocaleString() })}</small>}
          {stopped && !st.lastReadAt && (failed || st.error || st.checkFailed || st.unconfirmed || !state.auth.has(b.id)) &&
            <Button className="btn" onClick={() => void refresh?.().catch(() => {})}>{t('stopped.fetch')}</Button>}
          {!stopped && failed && <div className="auth-note">{failed}</div>}
          {outFailed && <div className="auth-note" role="alert">{outFailed}</div>}
          {url && <div className="auth-links"><AuthLinkContents value={url} className="btn" /></div>}
          {pending && <LoginBox backend={b} pending={pending} submitCode={source.submitCode} t={t} />}
        </article>;
      })}
    </div>}
  </Shown>;
}
