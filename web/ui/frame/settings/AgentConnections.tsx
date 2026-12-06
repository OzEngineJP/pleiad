import { useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { AuthLinkContents } from '../../components/AuthLinkContents';
import { RunningMark } from '../../components/RunningMark';
import type { Translate } from '../types';
import { placeConnectionLists, settleFocus } from '../../data/agent-connection-island.mjs';
import { agentBrand } from '../../../agent-brands.mjs';
import { brandLogoUrl, ensureBrandMark } from '../../../brand-marks.mjs';
import { isLoginUrl } from '../../../auth-links.mjs';
import { isComposingKey } from '../../../keyboard.mjs';
import { formatBytes } from '../../../folder-upload.mjs';
import { bodyAction, sdkFailedText, sdkFolded, sdkKey } from '../../../agent-row.mjs';

type Backend = { id: string; label: string; capabilities?: Record<string, any> };
type Auth = Record<string, any>;
type RowAgent = { id: string; label: string; capabilities?: Record<string, any>; installUrl?: string; installCommand?: string };
type Step = { id: string; step: 'body' | 'sdk' } | null;

/** 設定の画面が使う、認証・接続先の状態と操作。状態の持ち主は共有の認証の部品（web/agent-connections.mjs）で、この画面は描くだけ */
export interface AgentConnectionsSource {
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
  isRemote: () => boolean;
  askConnLists: (backend: Backend) => unknown;
  connCounts: (backend: Backend, auth: Auth) => { n: number; fix: number };
  checkAuthNow: (backend: Backend) => unknown;
  askLogout: (backend: Backend) => unknown;
  toggleAgentConn: (backend: Backend) => unknown;
  /** 接続先の一覧の中身（CLI のログインのカード・アカウント・互換の接続先の枠。ほかの画面と共有する DOM の部品） */
  connPanel: (backend: Backend, auth: Auth, kinds: { accounts: unknown; endpoints: unknown }) => Node;
  submitCode: (backend: Backend, input: string) => Promise<boolean>;
  parkConnPanels: (sec: HTMLElement) => FocusMemo;
  restoreConnPanels: (sec: HTMLElement) => void;
  restoreConnFocus: (memo: FocusMemo) => void;
  closeAgentConns: (sec?: HTMLElement) => void;
  openAgent: (agent: string, sec: HTMLElement) => void;
  focusTargets: {
    auth: { agent: string; pending: boolean } | null;
    logout: { agent: string; sel: string } | null;
  };
}
type FocusMemo = { el: HTMLElement; start: number | null; end: number | null } | null;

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

function AgentRow({ backend, st, near, hasConns, source, t }: {
  backend: Backend; st: Auth; near: Step; hasConns: boolean; source: AgentConnectionsSource; t: Translate;
}) {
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
  const counts = counted ? source.connCounts(backend, st) : null;
  const terms = sdk === 'none' && !remote;
  return <div className={`arow ar2`} data-row={agent.id} data-sig={`${body}/${sdk ?? ''}`}>
    <BackendLogo id={agent.id} label={agent.label} />
    <div className="ar2-m ar2-h">
      <span className="arow-n">{agent.label}</span>
      <span className="arow-s">
        {counts
          ? <span className={counts.fix ? 'st fail' : 'st'}>{counts.fix ? t('conn.needFix', { n: counts.fix }) : t('conn.count', { n: counts.n })}</span>
          : <BodyState body={body} remote={remote} t={t} />}
      </span>
    </div>
    <div className="ar2-a">
      {bodyButton && <Button className={bodyButton.className} data-act={bodyButton.act} aria-label={bodyButton.aria}
        onClick={event => { event.stopPropagation(); bodyButton.run(); }}>
        {bodyButton.label}{bodyButton.act === 'reopen' && <ExternalIcon />}
      </Button>}
      {hasConns
        ? showCheck && bodyButton?.act !== 'check' && checkButton
        : st.supported && st.loggedIn && !st.pending && !remote && <>
          <Button className="btn" data-act="login" onClick={event => { event.stopPropagation(); source.askLogout(backend); }}>
            {t('settings.agents.signOut')}
          </Button>
          {/* 受動の確認では接続やモデルが空のまま残ることがあるため、人の明示操作で確かめ直せる入口を残す */}
          {checkButton}
        </>}
      {hasConns && <Button className="btn connect" aria-expanded="false" onClick={event => { event.stopPropagation(); source.toggleAgentConn(backend); }}>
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

/** ログインの途中の、端末で打つコマンドの案内と、コールバックを取れないときの認可コードの手貼り */
function LoginBox({ backend, pending, source, t }: {
  backend: Backend; pending: { url: string; message?: string }; source: AgentConnectionsSource; t: Translate;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    const input = value.trim();
    if (!input) return;
    setBusy(true);
    if (!(await source.submitCode(backend, input))) setBusy(false);
  }
  // ブラウザーで開く URL は入口のボタンだけで足りる。端末で打つコマンドは、どこで打つかの案内を添える。
  // 貼り戻しを受けられるバックエンドにだけ入力欄を出す（受け取る口が無いのに出すと、貼っても何も起きない欄になる）
  const message = pending.message && !isLoginUrl(pending.url) ? pending.message : '';
  const paste = Boolean(pending.message && backend.capabilities?.submitCode);
  if (!message && !paste) return null;
  return <>
    {message && <div className="auth-url">{message}</div>}
    {paste && <div className="auth-paste">
      <Input className="field" value={value} placeholder={t('settings.agents.pasteCode')}
        onChange={event => setValue(event.target.value)}
        onKeyDown={event => { if (isComposingKey(event.nativeEvent)) return; if (event.key === 'Enter') { event.preventDefault(); void submit(); } }} />
      <Button className="btn" disabled={busy} onClick={event => { event.stopPropagation(); void submit(); }}>{t('settings.agents.submitCode')}</Button>
    </div>}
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
 * 一覧の中身は、会話の入力欄・初回の案内と共有する DOM の部品が作る（持ち主は web/agent-connections.mjs）。この画面はそれを枠の中へ置く
 */
export function AgentConnections({ source, agent, live, t }: {
  source: AgentConnectionsSource; agent?: string; live: (text: string) => void; t: Translate;
}) {
  const sec = useRef<HTMLDivElement>(null);
  const keep = useRef<{ sel: string; agent: string } | null>(null);
  const spoken = useRef(new Map<string, string>());
  const [version, bump] = useReducer((n: number) => n + 1, 0);

  // 描き直す前に居た場所を覚える（押したボタンが入れ替わるカードで、同じ役の要素へ戻すため）
  useLayoutEffect(() => source.subscribe(() => {
    if (sec.current) keep.current = keepSelector(sec.current, document.activeElement);
    // 共有の部品は描き直した直後に焦点や枠を触る（描き直しは同期で終わる前提）ので、その場で描く
    flushSync(bump);
  }), [source]);

  const state = source.read();
  const targets = state.backends;
  const plan = source.agentRows.plan(targets.map(source.rowAgent));
  const cards = targets.map(b => {
    const st = state.auth.get(b.id) ?? {};
    // 接続先の一覧を持つエージェント（アカウント・互換）。持たない Devin の頭の行は今のまま
    const accounts = Boolean(b.capabilities?.accounts) && st.installed !== false;
    const endpoints = Boolean(b.capabilities?.compatEndpoints) && st.installed !== false;
    const hasConns = st.installed !== false && Boolean(accounts || endpoints || (b as Backend & { defaultConnectionLabel?: string }).defaultConnectionLabel);
    return { b, st, accounts, endpoints, hasConns };
  });

  // 接続先の一覧の中身を置く・面を枠へ戻す・焦点を戻す。React が触らない枠（.agent-conn）へ、描くたびに作り直す
  useLayoutEffect(() => {
    const root = sec.current;
    if (!root) return;
    placeConnectionLists(root, cards, source);
    // 押したボタンが消えたカード・確かめを開閉したカードでは、入れ替わったボタンへ
    settleFocus(root, { focusTargets: source.focusTargets, authState: state.auth, keep: keep.current });
    keep.current = null;
    // 状態が変わったカードだけ読み上げる（初めて描くときは読まない）
    for (const c of cards) {
      const failed = !c.st.pending && state.authNote.get(c.b.id);
      const said = [statusText(c.st, t), failed].filter(Boolean).join(' ');
      if (spoken.current.has(c.b.id) && spoken.current.get(c.b.id) !== said) live(`${c.b.label}: ${said}`);
      spoken.current.set(c.b.id, said);
    }
  }, [version, source, t]);

  // 外から開く（入力欄の「接続先を管理…」など）。最初に描いた後に、そのエージェントの一覧を開く
  useLayoutEffect(() => {
    if (agent && sec.current) source.openAgent(agent, sec.current);
  }, [agent, source]);
  useLayoutEffect(() => () => source.closeAgentConns(), [source]);

  return <div id="authSec" ref={sec} hidden={targets.length === 0}>
    {targets.length > 0 && <div className="agent-list">
      {cards.map(({ b, st, hasConns }) => {
        const failed = !st.pending && state.authNote.get(b.id);
        // 接続先の一覧を持たないエージェントのログアウトの失敗は、頭の行の［ログアウト］を押したこのカードに出す
        const outFailed = !hasConns && state.logoutNote.get(b.id);
        // 待っている間の、ログインの画面を開く・リンクを写す入口（URL はホストの窓にだけ届く）
        const pending = state.authUrl.get(b.id);
        const url = st.pending && pending?.url;
        const accountMeta = !hasConns && st.loggedIn && st.account;
        return <article className="agent-card" data-agent={b.id} key={b.id}>
          <AgentRow backend={b} st={st} near={plan.near} hasConns={hasConns} source={source} t={t} />
          {(accountMeta || st.cliPath) && <div className="agent-meta">
            {accountMeta && <span className="acct">{st.account}</span>}
            {accountMeta && st.cliPath && <span className="sep">·</span>}
            {st.cliPath && <span className="path"
              title={st.cliVersion ? t('settings.agents.cliVersion', { agent: b.label, version: st.cliVersion }) : undefined}>{st.cliPath}</span>}
          </div>}
          {hasConns && <div className="agent-conn" hidden />}
          {failed && <div className="auth-note">{failed}</div>}
          {outFailed && <div className="auth-note" role="alert">{outFailed}</div>}
          {url && <div className="auth-links"><AuthLinkContents value={url} className="btn" /></div>}
          {pending && <LoginBox backend={b} pending={pending} source={source} t={t} />}
        </article>;
      })}
    </div>}
  </div>;
}
