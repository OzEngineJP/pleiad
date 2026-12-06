// 設定 › エージェントの「接続先」の一覧の面（灰色の面 1 枚: CLI のログイン → ChatGPT → 登録したアカウント → 互換の接続先 →［＋ 接続先を追加］）。
// 状態と操作は web/ui/data/connections/ の controller と 3 つの store が持ち、ここは描くだけ。
// docs/design-system.md「接続先の一覧」
import { useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { AuthLinkContents } from '../components/AuthLinkContents';
import { ConnCard, ConnConfirm } from './ConnCard';
import { ClaudeAccountsPanel } from './ClaudeAccountsPanel';
import { AgentAccountsPanel } from './AgentAccountsPanel';
import { CompatEndpointsPanel } from './CompatEndpointsPanel';
import { KIND, KIND_LABEL, PRESETS } from '../../compat-presets.mjs';
import type { Translate } from '../frame/types';

type Backend = { id: string; label: string; capabilities?: Record<string, any>; [key: string]: any };
type Auth = Record<string, any>;
// 各 store の型は .mjs の戻り値（型を持たない）。ここは開け閉めの読みと各パネルへの受け渡しだけなので、細かい型は各パネルが持つ
type Store = any;

/** 一覧の面が使う、controller と store（持ち主は web/agent-connections.mjs） */
export interface ConnectionPanelsSource {
  conn: Record<string, any>;
  stores: { claudeAccounts: Store; agentAccounts: Store; compatEndpoints: Store };
  isRemote: () => boolean;
  plusSignedIn: () => boolean;
  openPlusPage: () => void;
  read: () => { logoutNote: Map<string, string> };
}

const useStore = (store: Store) => useSyncExternalStore(store.subscribe, () => store.state.version);

function LogoutGuide({ b, t }: { b: Backend; t: Translate }) {
  // 外すコマンド（logoutCommand）があれば 1 文 + コマンドと［コピー］、無いものは、その CLI 側で外す説明の 1 行だけ
  if (!b.logoutCommand) return <div className="mp-note conn-guide">{t('conn.logoutElsewhere', { agent: b.label })}</div>;
  return <div className="mp-note conn-guide">
    <span>{t('conn.logoutGuide')}</span>
    <div className="auth-links"><AuthLinkContents value={b.logoutCommand} className="btn" /></div>
  </div>;
}

/** CLI のログインの接続先のカード（一覧の先頭。［ログインする］［既定にする］［ログアウト］。ログイン中のメールは状態の行） */
function CliLoginCard({ b, st, source, t }: { b: Backend; st: Auth; source: ConnectionPanelsSource; t: Translate }) {
  const c = source.conn;
  const remote = source.isRemote();
  const isDef = c.connIsDefault(b.id, 'cli');
  if (b.defaultConnectionLabel) {
    const signedIn = b.managedConnection || source.plusSignedIn();
    return <ConnCard name={b.defaultConnectionLabel} isDefault={isDef} data={{ conn: 'cli' }}
      status={signedIn ? t('conn.official') : t('conn.signedOut')} warn={!signedIn}
      actions={[
        !signedIn && !remote && { label: t('conn.login'), act: 'login', quiet: true, onClick: source.openPlusPage },
        !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => c.setConnDefault(b.id, { endpoint: '' }) },
      ]} />;
  }
  const status = !st.supported ? (st.error ? t('settings.agents.statusError', { error: st.error }) : t('settings.agents.loginUnsupported'))
    : st.pending ? t('conn.pending')
    : st.expired ? t('conn.expired')
    : st.loggedIn ? (st.account ? t('conn.officialAs', { email: st.account }) : t('conn.signedIn'))
    : st.checkFailed ? t('settings.agents.checkFailed')
    : st.unconfirmed ? t('settings.agents.unconfirmed')
    : remote ? `${t('conn.signedOut')} · ${t('remote.loginOnHostShort')}` : t('conn.signedOut');
  const warn = Boolean(st.supported && !st.pending && !st.unconfirmed && (!st.loggedIn || st.expired));
  // ログインを待っている間の［やめる］は頭の行（初回の案内の行と同じ部品）が持つ
  const canLogin = !remote && st.supported && !st.pending && (!st.loggedIn || st.expired);
  // ログイン済みで外せる場面。Pleiad から外せるエージェント（能力の印 logout）は［ログアウト］、外せないもの（OpenCode・Antigravity）は押しても失敗するので
  // ボタンを出さず、状態の行の下に外し方を案内する
  const signedIn = !remote && st.supported && st.loggedIn && !st.pending;
  // 状態が口の無いことを知らせたとき（logout: false。ACP の logout を返さない古い agy）は出さない
  const canLogout = Boolean(b.capabilities?.logout) && st.logout !== false;
  // 外す前に確かめるエージェント（記述の logoutConfirm。1 つ目のログインをほかのアプリと共用する Antigravity）は、削除と同じ確かめをカードの中に出す
  // i18n-dynamic: conn.logoutConfirm.
  const asking = signedIn && canLogout && Boolean(b.logoutConfirm) && c.logoutAsking === b.id;
  const busy = c.loggingOut.has(b.id);
  return <ConnCard name={t('conn.cliLogin')} isDefault={isDef} status={status} warn={warn} data={{ conn: 'cli' }} confirming={asking}
    note={source.read().logoutNote.get(b.id) ?? ''}
    actions={[
      canLogin && { label: st.expired ? t('conn.relogin') : t('conn.login'), act: 'login', quiet: true, onClick: () => c.login(b) },
      !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => c.setConnDefault(b.id, { account: '' }) },
      signedIn && canLogout && { label: t('conn.logout'), act: 'logout', disabled: busy, onClick: () => c.askLogout(b) },
    ]}
    extra={<>
      {asking && <ConnConfirm text={t(b.logoutConfirm)} yesLabel={t('conn.logout')} onNo={() => c.cancelLogoutAsk(b)} onYes={() => c.confirmLogout(b)} />}
      {signedIn && !canLogout && <LogoutGuide b={b} t={t} />}
    </>} />;
}

/** ChatGPT（Codex のアカウントで使う互換の接続先）のカード: 注意の行・サインイン待ち・アカウントごとのカード */
function ChatGptCards({ b, source, t }: { b: Backend; source: ConnectionPanelsSource; t: Translate }) {
  const c = source.conn;
  const { status: chat, action, error, logout } = c.chatGpt;
  const message = error || (chat.note === 'chatgpt.revokeUnconfirmed' ? t('chatgpt.revokeUnconfirmed')
    : chat.note ? t('chatgpt.refreshRequired') : t('chatgpt.firstSignIn'));
  return <>
    {chat.legacy && <p className="mp-note mp-warn">{t('chatgpt.legacy')}</p>}
    {(error || chat.note || chat.firstSignIn) && <p className="mp-note" role="status">{message}</p>}
    {(action === 'login' || chat.pending) && <ConnCard name="ChatGPT" status={t('chatgpt.pending')}
      actions={[{ label: t('conn.cancel'), onClick: () => c.updateChatGpt('cancel') }]} />}
    {(chat.accounts ?? []).map((account: Record<string, any>) => {
      const { id, endpointId, connected, planEnabled, limited, models } = account;
      const busy = Boolean(action || chat.pending);
      const isDefault = c.connIsDefault(b.id, 'endpoint', endpointId);
      const confirming = logout === id;
      const status = !connected ? t('conn.signedOut')
        : limited ? t('chatgpt.limitTurn')
        : !planEnabled ? t('chatgpt.consentRequired')
        : models.length ? t('chatgpt.usingPlan') : t('chatgpt.refreshRequired');
      return <ConnCard key={id} name={account.email ? `ChatGPT · ${account.email}` : 'ChatGPT'}
        status={status} isDefault={isDefault} confirming={confirming} warn={!connected || !planEnabled || limited || !models.length}
        actions={confirming ? [] : [
          !connected && { label: t('chatgpt.signIn'), disabled: busy, onClick: () => c.updateChatGpt('login', { id }) },
          connected && !planEnabled && { label: t('chatgpt.enablePlan'), disabled: busy, onClick: () => c.updateChatGpt('login', { id, consent: true }) },
          connected && planEnabled && !limited && { label: t('chatgpt.refreshModels'), disabled: busy, onClick: () => c.updateChatGpt('models', { id }) },
          limited && { label: t('chatgpt.resume'), disabled: busy, onClick: () => c.updateChatGpt('resume', { id }) },
          connected && planEnabled && !limited && models.length && !isDefault && {
            label: t('conn.makeDefault'), disabled: busy, onClick: () => c.setConnDefault(b.id, { endpoint: endpointId }),
          },
          connected && { label: t('conn.logout'), disabled: busy, onClick: () => c.askChatGptLogout(id) },
        ]}
        extra={<>
          {connected && !confirming && <a className="btn mp-link" href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">{t('chatgpt.manageUsage')}</a>}
          {confirming && <ConnConfirm text={t('chatgpt.logoutConfirm')} yesLabel={t('conn.logout')}
            onNo={() => c.askChatGptLogout('')} onYes={() => { c.askChatGptLogout(''); void c.updateChatGpt('logout', { id }); }} />}
        </>} />;
    })}
  </>;
}

function Preset({ id, name, hint, onClick }: { id: string; name: string; hint: string; onClick: () => void }) {
  return <Button className="mp-preset" data-kind={id} onClick={event => { event.stopPropagation(); onClick(); }}>
    <span>{name}</span><small>{hint}</small>
  </Button>;
}

function KindGroup({ label, children }: { label: string; children: ReactNode }) {
  return <>
    <div className="conn-kind-h">{label}</div>
    <div className="mp-presets" role="group" aria-label={label}>{children}</div>
  </>;
}

/** 一覧の下の［＋ 接続先を追加］と、押した後の「接続先の種類」（公式 1 つ・互換のプリセット）。追加の欄が開いている間は出さない */
function ConnAddArea({ b, source, t }: { b: Backend; source: ConnectionPanelsSource; t: Translate }) {
  const c = source.conn;
  const kind = b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
  if (c.adding(b)) return <div className="conn-add" hidden />;
  if (c.addOpen !== b.id) {
    return <div className="conn-add">
      <Button className="btn mp-link" data-add={b.id} onClick={event => { event.stopPropagation(); c.openAddKinds(b); }}>{t('conn.add')}</Button>
    </div>;
  }
  const chatGpt = c.chatGptAvailable(b);
  const defaultKind = KIND[b.id];
  const presets = PRESETS[b.id] ?? [];
  const multipleKinds = presets.some((p: Record<string, any>) => p.kind && p.kind !== defaultKind);
  const label = multipleKinds ? t('compat.form.apiKey') : t('conn.kindCompat', { kind: KIND_LABEL[defaultKind as keyof typeof KIND_LABEL] ?? '' });
  return <div className="conn-add">
    <ConnCard name={t('conn.kindTitle')} className="is-open conn-kinds"
      actions={[{ label: t('conn.cancel'), onClick: () => c.closeAddKinds(b) }]}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); c.closeAddKinds(b); } }}
      extra={<>
        {kind && <KindGroup label={t('conn.kindOfficial')}>
          <Preset id="official" name={t('conn.officialPreset')} hint={t('conn.officialHint', { agent: b.label })} onClick={() => c.addOfficial(b)} />
        </KindGroup>}
        {chatGpt && <>
          <Button className="btn chatgpt-sign-in" data-oai-siwc-button="" disabled={Boolean(c.chatGpt.action || c.chatGpt.status.pending)}
            onClick={() => c.addChatGpt()}>{t('chatgpt.signIn')}</Button>
          <p className="mp-note">{t('chatgpt.hint')}</p>
        </>}
        {compat && <KindGroup label={label}>
          {presets.map((p: Record<string, any>) => <Preset key={p.id} id={p.id} name={p.name} hint={p.hint ?? ''} onClick={() => c.addCompat(b, p.id)} />)}
        </KindGroup>}
      </>} />
  </div>;
}

/** 接続先の一覧の面。管理の面（アカウント・互換）は、そのエージェントの一覧が開いている間だけ中身を出す */
export function ConnectionPanels({ b, st, accounts, endpoints, source, t }: {
  b: Backend; st: Auth; accounts: boolean; endpoints: boolean; source: ConnectionPanelsSource; t: Translate;
}) {
  const { claudeAccounts, agentAccounts, compatEndpoints } = source.stores;
  useStore(claudeAccounts); useStore(agentAccounts); useStore(compatEndpoints);
  const kind = b.capabilities?.accounts;
  // 環境変数の API キーは、どの接続先を選んでもそちらが使われる（事故になるので、そのときだけ 1 行）
  const envKey = kind === 'token' && claudeAccounts.envApiKey();
  return <div className="mp-panel conn-panel">
    {envKey && <p className="mp-note mp-warn conn-env">{t('conn.envKey')}</p>}
    <CliLoginCard b={b} st={st} source={source} t={t} />
    {source.conn.chatGptAvailable(b) && <ChatGptCards b={b} source={source} t={t} />}
    {accounts && <section className="conn-sec" data-sec="accounts">
      <div className="conn-slot">
        {kind === 'token' && claudeAccounts.openAgent === b.id && <ClaudeAccountsPanel store={claudeAccounts} />}
        {kind === 'agent' && agentAccounts.openAgent === b.id && <AgentAccountsPanel store={agentAccounts} agentId={b.id} onAddEnd={() => source.conn.addEnding()} />}
      </div>
    </section>}
    {endpoints && <section className="conn-sec" data-sec="endpoints">
      <div className="conn-slot">
        {compatEndpoints.openAgent === b.id && <CompatEndpointsPanel store={compatEndpoints} />}
      </div>
    </section>}
    {(accounts || endpoints) && <ConnAddArea b={b} source={source} t={t} />}
  </div>;
}
