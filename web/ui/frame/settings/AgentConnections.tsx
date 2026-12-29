import { useHostView } from '../SettingsHost';
import { SelectedHostKind, useShows } from '../../patterns/useShows';
import { useContext, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react';
import { accountLoginShown } from '../../../setting-shows.mjs';
import { flushSync } from 'react-dom';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { Shown } from '../../components/Shown';
import { AuthLinkContents } from '../../components/AuthLinkContents';
import { RunningMark } from '../../components/RunningMark';
import { useSettingChanges } from '../../patterns/SettingSave';
import { WarnMark } from '../../patterns/WarnMark';
import type { Translate } from '../types';
import { settleFocus } from '../../data/agent-connection-island.mjs';
import { isLoginUrl } from '../../../auth-link-utils.mjs';
import { agentBrand } from '../../../agent-brands.mjs';
import { resendIcon as RECHECK } from '../../../icons.mjs';
import { brandLogoUrl, ensureBrandMark } from '../../../brand-marks.mjs';
import { formatBytes } from '../../../folder-upload.mjs';
import { bodyAction, sdkFailedText, sdkFolded, sdkKey } from '../../../agent-row-core.mjs';
import { ConnectionPanels, type ConnectionPanelsSource } from '../../agents/ConnectionPanels';
import { LoginBox } from '../../agents/LoginBox';
import { CliExecutableRow, CliPending, CommandLine, useCliExecutable, type CliSelectionSource } from './CliExecutable';
import './connections.css';

type Backend = { id: string; label: string; shortLabel?: string | null; capabilities?: Record<string, any> };
type Auth = Record<string, any>;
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

type Line = { text: string; strong?: boolean };

/** 行の下の段に出す状態。直しが要るものは強い字にする */
function bodyLine(body: string, remote: boolean, t: Translate): Line {
  switch (body) {
    case 'noinst': return { text: t('settings.agents.row.missing') };
    case 'waiting-install': return { text: t('settings.agents.row.waitingInstall') };
    case 'nologin': return { text: remote ? t('remote.loginOnHostShort') : t('settings.agents.loggedOut') };
    case 'expired': return { text: t('conn.expired'), strong: true };
    case 'pending': return { text: t('conn.pending') };
    case 'checkFailed': return { text: t('settings.agents.checkFailed'), strong: true };
    case 'ok': return { text: t('settings.agents.stateOn') };
    default: return { text: t('settings.agents.unconfirmed') };
  }
}

const CHEVRON = '<svg class="i" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" /></svg>';
const HOST = '<svg class="i" viewBox="0 0 24 24"><path d="M4 8h13l-3-3M20 16H7l3 3" /></svg>';

const filled = (primary: boolean) => (primary ? 'btn btn-primary' : 'btn btn-quiet');

/** Claude Agent SDK の行（閉じたままでも見える）。取得が済んでログインもできていれば畳む */
function SdkNote({ st, sdk, primary, remote, agent, kit, t }: {
  st: Auth; sdk: string; primary: boolean; remote: boolean; agent: RowAgent; kit: AgentConnectionsSource['agentRows']; t: Translate;
}) {
  const fetching = sdk === 'fetching' ? st.sdk.fetching : null;
  const received = formatBytes(fetching?.received ?? 0);
  const percent = fetching?.total ? Math.min(100, Math.round(((fetching.received ?? 0) / fetching.total) * 100)) : 0;
  return <>
    <div className="agent-note" data-note="sdk">
      <div className="agent-note-text">
        <span>Claude Agent SDK</span>
        <small className={sdk === 'failed' ? 'agent-strong' : undefined}>
          {sdk === 'none' && t('settings.agents.row.sdkNone')}
          {/* 押すことが同意なので、規約への道をここに置く */}
          {sdk === 'none' && !remote && <> · <a className="lnk q" href={kit.termsUrl} target="_blank" rel="noreferrer">{t('settings.agents.claudeSdk.terms')}</a></>}
          {fetching && (fetching.total ? t('settings.agents.claudeSdk.fetching', { received, total: formatBytes(fetching.total) })
            : t('settings.agents.claudeSdk.fetchingUnknown', { received }))}
          {sdk === 'failed' && <><WarnMark />{sdkFailedText(st.sdk.error)}</>}
          {sdk === 'ready' && t('settings.agents.row.sdkReady')}
        </small>
      </div>
      {!remote && (sdk === 'none' || sdk === 'failed') && <Button className={filled(primary)} data-act="sdk" onClick={() => void kit.on.sdk(agent)}>
        {t(sdk === 'none' ? 'settings.agents.claudeSdk.fetch' : 'settings.agents.claudeSdk.retry')}
      </Button>}
    </div>
    {fetching && <span className={`agent-meter${fetching.total ? '' : ' ind'}`} role="progressbar" aria-label={t('settings.agents.claudeSdk.progressLabel')}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: fetching.total ? `${percent}%` : '30%' }} /></span>}
  </>;
}

/** 別のホストを選んでいる間の、できないログインの案内。away はアカウントのログインならこの画面からできる。クラウドには「その前」が無い */
function loginElsewhere(away: boolean, cloud: boolean, name: string, t: Translate) {
  if (away) return cloud ? t('settingsHost.cloudCliAuth') : t('settingsHost.cliAuth', { name });
  return cloud ? t('settingsHost.cloudAuth', { name }) : t('settingsHost.auth', { name });
}

/** 1 つのエージェント。行（状態・版・操作）と、閉じたままでも見える知らせと、開いた中（接続先・実行ファイル） */
function AgentCard({ b, st, near, accounts, endpoints, hasConns, source, toUpdate, nodeRef, t }: {
  b: Backend; st: Auth; near: Step; accounts: boolean; endpoints: boolean; hasConns: boolean;
  source: AgentConnectionsSource; toUpdate: boolean; nodeRef: (node: HTMLElement | null) => void; t: Translate;
}) {
  const kit = source.agentRows, conn = source.conn, state = source.read();
  const agent = source.rowAgent(b);
  const host = useHostView();
  const shows = useShows();
  const cloud = useContext(SelectedHostKind) === 'cloud';
  const remote = source.isRemote();
  const body = kit.bodyOf(agent);
  const sdk = sdkKey(st);
  const exe = useCliExecutable(b.capabilities?.cliSelection ? source.cliSelection?.(b.id) : undefined, b, toUpdate, t);
  const nearHere = near?.id === b.id ? near.step : null;
  // クラウドが止まっている間は確かめ直せない。最後に確かめた日時を添え、一度も確かめていないものだけ［取り直す］で起こして読む
  const { stopped, refresh } = useSettingChanges();

  // 接続先の一覧を持つ行は、接続先の数か、直しが要る数を出す。登録したアカウントが使えるだけで CLI のログインが無い行も、数で見せる
  const counted = hasConns && (['ok', 'nologin', 'expired'].includes(body)
    || (body === 'unconfirmed' && st.accountReady && !st.loggedIn && !st.unconfirmed));
  const counts: { n: number; fix: number } | null = counted ? conn.connCounts(b, st) : null;
  // CLI のログインを直せば使えるエージェントでは、一覧を開かずにここからログインできる
  const noLogin = body === 'nologin' || body === 'expired';
  const ownLogin = !(b as Backend & { defaultConnectionLabel?: string }).defaultConnectionLabel;
  const onlyLogin = Boolean(counts && counts.n === 1 && noLogin && ownLogin);
  const loginHere = noLogin && (!hasConns || (ownLogin && (onlyLogin || conn.connIsDefault(b.id, 'cli'))));

  const status = exe.status;
  const missing = status?.missingSelected === true;
  const unreadable = !missing && status?.unreadableSelected === true;
  const line: Line = stopped && (st.checkFailed || st.error || body === 'unconfirmed') ? { text: t('stopped.background') } : counts && !onlyLogin ? (counts.fix ? { text: t('conn.needFix', { n: counts.fix }), strong: true } : { text: t('conn.count', { n: counts.n }) })
    : bodyLine(body, remote && !host.remote, t);
  const version = exe.version || st.cliVersion || '';
  const account = !hasConns && st.loggedIn && st.account;
  // 選んだファイルが無くても、自動で選んだ版があればそれで動く。そのときは接続先の状態と、動いている版も出す
  const usable = !missing || Boolean(exe.shown);
  const parts: ReactNode[] = [
    missing && <span key="missing" data-part="missing">{exe.tr('missingRow')}</span>,
    usable && <span key="state" data-part="state">{line.text}</span>,
    st.installed === false && !shows('agents.install') ? <span key="installAt">{t('settingsHost.install', { name: host.name ?? '' })}</span>
      // 開いた中では、出していないログイン（CLI のログインと、手元で終えられない方式のアカウント）の理由を添える
      : !shows('agents.cli') && (noLogin || (conn.openAgent === b.id && (st.loggedIn || accounts))) && <span key="loginAt">{loginElsewhere(accountLoginShown(b, shows), cloud, host.name ?? '', t)}</span>,
    usable && account && <span key="account" data-part="account">{account}</span>,
    exe.cli?.hostName && <span key="host" className="agent-host" data-part="host"><Glyph markup={HOST} /><span>{exe.cli.hostName}</span></span>,
    unreadable ? <span key="version" data-part="unreadable">{exe.tr('unreadable')}</span>
      : usable && version && <span key="version" data-part="version">{version}</span>,
    status?.switching ? <span key="news" role="status"><RunningMark />{exe.tr('switchingAria')}</span>
      : exe.updating ? <span key="news" role="status"><RunningMark />{exe.tr('updating')}</span>
      : exe.newer && <span key="news" data-part="newer">{exe.tr('newer', { version: exe.newer })}</span>,
    stopped && st.lastReadAt && <span key="read">{t('stopped.lastRead', { time: new Date(st.lastReadAt).toLocaleString() })}</span>,
    exe.runningVersion !== null && <span key="differs">{exe.tr('runningDiff', { version: exe.runningVersion })}</span>,
  ].filter(Boolean);
  const strong = line.strong || unreadable || missing;

  // 待っている間の、ログインの画面を開く・リンクを写す入口（URL はホストの窓にだけ届く）
  const pending = shows('agents.cli') ? state.authUrl.get(b.id) : undefined;
  const url = st.pending && pending?.url || '';
  const loginPage = isLoginUrl(url);
  const action = bodyAction(agent, body, { primary: nearHere === 'body' || body === 'expired', remote, on: kit.on });
  const failed = !st.pending && state.authNote.get(b.id);
  const unread = stopped && !st.lastReadAt && Boolean(failed || st.error || st.checkFailed || st.unconfirmed || !state.auth.has(b.id));
  const main = !host.remote && action && (action.act !== 'login' || loginHere) && !(unread && action.act === 'check') ? action : null;
  const canCheck = !unread && st.supported && !st.pending && (!remote || host.remote) && st.installed !== false;
  const signOut = !hasConns && st.supported && st.loggedIn && !st.pending && !remote;
  const buttons = [
    loginPage && <a key="open" className="btn btn-primary" data-act="open-login" href={url} target="_blank" rel="noreferrer">{t('settings.agents.openLoginPage')}</a>,
    main && <Button key={main.act} className={main.act === 'reopen' ? 'btn' : main.className} data-act={main.act} aria-label={main.act === 'reopen' ? undefined : main.aria}
      onClick={event => {
        if (main.act === 'cancel') event.currentTarget.disabled = true;
        main.run();
      }}>{main.act === 'reopen' ? main.aria : main.label}</Button>,
    !remote && body === 'waiting-install' && <Button key="check" className="btn btn-quiet" data-act="check" onClick={() => source.checkAuthNow(b)}>{t('settings.agents.checkStatus')}</Button>,
    exe.canUpdate && <Button key="update" ref={exe.updateButton} className="btn btn-quiet" data-act="update" onClick={() => void exe.cli?.update()}>{exe.tr('update')}</Button>,
    unread && <Button key="fetch" className="btn" onClick={() => void refresh?.().catch(() => {})}>{t('stopped.fetch')}</Button>,
    signOut && <Button key="logout" className="btn" data-act="login" onClick={() => conn.askLogout(b)}>{t('settings.agents.signOut')}</Button>,
  ].filter(Boolean);

  const hasExe = Boolean(status || st.cliPath);
  const canOpen = hasConns || hasExe;
  const open = canOpen && conn.openAgent === b.id;
  const toggleName = hasConns ? t('conn.toggle', { agent: b.label }) : t('cliSelection.aria', { agent: b.label });

  // 接続先の一覧を持たないエージェントのログアウトの失敗は、押したこの行に出す（一覧を持つものは CLI のログインの行が出す）
  const outFailed = !hasConns && state.logoutNote.get(b.id);
  const install = !remote && body === 'waiting-install' && agent.installCommand;
  const showSdk = sdk && !sdkFolded(body, sdk);
  // 選択の失敗は開いた中の実行ファイルの行の近くに、切り替え待ちの失敗は知らせの近くに出す
  const exeError = status && exe.cli?.error;
  const errorInside = open && !status?.pending;
  const notes = [
    install && <CommandLine key="install" command={install} copied={kit.copied.has(b.id)} onCopy={() => void kit.on.copy(agent)} t={t} />,
    showSdk && <SdkNote key="sdk" {...{ st, sdk, remote, agent, kit, t }} primary={nearHere === 'sdk'} />,
    status?.pending && <CliPending key="switch" exe={exe} />,
    exeError && !errorInside && <p key="error" className="auth-note" role="alert">{exeError}</p>,
    exe.updateFailed && <p key="failed" className="auth-note" role="alert">{exe.tr(exe.update?.state === 'denied' ? 'updateDenied' : 'updateFailed')}</p>,
    exe.update?.command && <CommandLine key="command" command={exe.update.command} t={t} />,
    !stopped && failed && <p key="auth" className="auth-note">{failed}</p>,
    outFailed && <p key="logout" className="auth-note" role="alert">{outFailed}</p>,
    url && <div key="links" className="auth-links"><AuthLinkContents value={url} className="btn" copyOnly={loginPage} /></div>,
    pending && <LoginBox key="box" backend={b} pending={pending} submitCode={source.submitCode} t={t} />,
  ].filter(Boolean);

  return <article className={`agent-card${open ? ' open' : ''}`} data-agent={b.id} ref={nodeRef}>
    <div className={`agent-row${buttons.length > 1 ? ' agent-row-multi' : ''}`} data-row={b.id} data-sig={`${body}/${sdk ?? ''}`}>
      <BackendLogo id={b.id} label={b.label} />
      <div className="agent-row-text">
        <span className="agent-row-name">{b.label}</span>
        <small className={`agent-row-line${strong ? ' agent-strong' : ''}${exe.flash ? ' flash' : ''}`}>{strong && <WarnMark />}{parts.flatMap((part, i) => i ? [' · ', part] : [part])}</small>
      </div>
      <div className="agent-row-actions">
        {buttons}
        {canCheck && main?.act !== 'check' && <Button className="btn btn-icon" data-act="check" title={t('settings.agents.recheckOne')}
          aria-label={t('settings.agents.recheckOf', { agent: b.label })} onClick={() => source.checkAuthNow(b)}><Glyph markup={RECHECK} /></Button>}
        {canOpen && <Button className="btn btn-icon connect" aria-expanded={open} aria-label={toggleName} title={toggleName}
          onClick={() => conn.toggleAgentConn(b)}><Glyph markup={CHEVRON} /></Button>}
      </div>
    </div>
    {notes.length > 0 && <div className="agent-notes">{notes}</div>}
    {canOpen && <Shown className="agent-conn" shown={open}>
      {hasConns && <ConnectionPanels b={b} st={st} accounts={accounts} endpoints={endpoints} source={source} t={t} />}
      {hasExe && <CliExecutableRow exe={exe} fallbackPath={st.cliPath} t={t}
        title={!status && st.cliVersion ? t('settings.agents.cliVersion', { agent: b.label, version: st.cliVersion }) : undefined} />}
      {exeError && errorInside && <p className="auth-note" role="alert">{exeError}</p>}
    </Shown>}
  </article>;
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
 * 設定 › 接続先 › エージェント。エージェントごとの行（状態・版・操作・SDK と切り替え待ちの知らせ）と、
 * 開け閉めする中身（CLI のログイン・アカウント・互換の接続先・実行ファイル）を並べる。
 * 一覧の中身は ConnectionPanels（状態は web/ui/data/connections/ の controller と store）。開け閉めはカードごとに Shown（hidden と薄れ）で切り替え、木は作り直さない
 */
export function AgentConnections({ source, agent, account, toUpdate = false, live, t }: {
  source: AgentConnectionsSource; agent?: string; account?: string; toUpdate?: boolean; live: (text: string) => void; t: Translate;
}) {
  const { stopped } = useSettingChanges();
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
  const cards = targets.map(b => {
    const st = state.auth.get(b.id) ?? {};
    // 接続先の一覧を持つエージェント（アカウント・互換）。持たないものは、開くと実行ファイルだけが出る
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
    if (!toUpdate) {
      if (account) source.conn.revealAgentConns(agent, account);
      else source.conn.revealAgentConns(agent);
    }
    cardNodes.current.get(agent)?.scrollIntoView?.({ block: 'nearest' });
  }, [agent, account, toUpdate, source]);
  useLayoutEffect(() => () => source.conn.closeAgentConns(), [source]);

  return <Shown id="authSec" ref={sec} shown={targets.length > 0}>
    {targets.length > 0 && <div className="agent-list">
      {cards.map(card => <AgentCard key={card.b.id} {...card} {...{ source, t }} near={plan.near} toUpdate={toUpdate && agent === card.b.id}
        nodeRef={node => { if (node) cardNodes.current.set(card.b.id, node); else cardNodes.current.delete(card.b.id); }} />)}
    </div>}
  </Shown>;
}
