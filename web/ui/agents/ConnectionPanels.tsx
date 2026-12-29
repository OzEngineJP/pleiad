// 設定 › 接続先 › エージェントの、開いた中の接続先の一覧（CLI のログイン → 登録したアカウント → 互換の接続先 →［接続先を追加］）。
// 状態と操作は web/ui/data/connections/ の controller と 3 つの store が持ち、ここは描くだけ。
import { useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { AuthLinkContents } from '../components/AuthLinkContents';
import { ConnCard, ConnConfirm } from './ConnCard';
import { ClaudeAccountsPanel } from './ClaudeAccountsPanel';
import { AgentAccountsPanel } from './AgentAccountsPanel';
import { CompatEndpointsPanel } from './CompatEndpointsPanel';
import { KIND, KIND_LABEL, PRESETS } from '../../compat-presets.mjs';
import { useContext } from 'react';
import { SelectedHostKind, useShows } from '../patterns/useShows';
import { accountLoginShown } from '../../setting-shows.mjs';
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

/** CLI のログインの接続先の行（一覧の先頭。［ログイン］［既定にする］［ログアウト］。ログイン中のメールは状態の行） */
function CliLoginCard({ b, st, source, t }: { b: Backend; st: Auth; source: ConnectionPanelsSource; t: Translate }) {
  const c = source.conn;
  const remote = source.isRemote();
  // クラウドには「ホストの PC」が無い（理由は行の文が持つ）
  const cloud = useContext(SelectedHostKind) === 'cloud';
  const isDef = c.connIsDefault(b.id, 'cli');
  if (b.defaultConnectionLabel) {
    const signedIn = b.managedConnection || source.plusSignedIn();
    return <ConnCard name={b.defaultConnectionLabel} isDefault={isDef} data={{ conn: 'cli' }}
      status={signedIn ? t('conn.signedIn') : t('conn.signedOut')} warn={!signedIn && isDef}
      actions={[
        !signedIn && !remote && { label: t('conn.login'), act: 'login', quiet: true, onClick: source.openPlusPage },
        !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => c.setConnDefault(b.id, { endpoint: '' }) },
      ]} />;
  }
  const status = !st.supported ? (st.error ? t('settings.agents.statusError', { error: st.error }) : t('settings.agents.loginUnsupported'))
    : st.pending ? t('conn.pending')
    : st.expired ? t('conn.expired')
    : st.loggedIn ? st.account || t('conn.signedIn')
    : st.checkFailed ? t('settings.agents.checkFailed')
    : st.unconfirmed ? t('settings.agents.unconfirmed')
    : remote && !cloud ? `${t('conn.signedOut')} · ${t('remote.loginOnHostShort')}` : t('conn.signedOut');
  // 直しが要ると数えるのと同じ条件（connection-controller の connCounts）。既定でないログインの切れは、使っていないので強くしない
  const warn = Boolean(isDef && st.supported && !st.pending && !st.unconfirmed && (!st.loggedIn || st.expired));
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

const PLUS = '<svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>';

/** 一覧の下の［接続先を追加］と、押した後の「接続先の種類」（公式 1 つ・互換のプリセット）。追加の欄が開いている間は出さない */
function ConnAddArea({ b, canLogin, source, t }: { b: Backend; canLogin: boolean; source: ConnectionPanelsSource; t: Translate }) {
  const c = source.conn;
  // 公式のアカウントはログインしないと足し終わらない
  const kind = canLogin && b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
  if (!kind && !compat) return null;
  if (c.adding(b)) return <div className="conn-add" hidden />;
  if (c.addOpen !== b.id) {
    return <div className="conn-add">
      <Button className="btn mp-link" data-add={b.id} onClick={event => { event.stopPropagation(); c.openAddKinds(b); }}><Glyph markup={PLUS} />{t('conn.add')}</Button>
    </div>;
  }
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
  // 別のホストを選んでいる間は、手元のブラウザーで終えられる方式のアカウントのログインだけを出す（CLI のログインは相手の前でだけ）
  const canLogin = accountLoginShown(b, useShows());
  // 環境変数の API キーは、どの接続先を選んでもそちらが使われる（事故になるので、そのときだけ 1 行）
  const envKey = kind === 'token' && claudeAccounts.envApiKey();
  return <div className="mp-panel conn-panel">
    {envKey && <p className="mp-warn conn-env">{t('conn.envKey')}</p>}
    <CliLoginCard b={b} st={st} source={source} t={t} />
    {accounts && <section className="conn-sec" data-sec="accounts">
      <div className="conn-slot">
        {kind === 'token' && claudeAccounts.openAgent === b.id && <ClaudeAccountsPanel store={claudeAccounts} canLogin={canLogin} />}
        {kind === 'agent' && agentAccounts.openAgent === b.id && <AgentAccountsPanel store={agentAccounts} agentId={b.id} canLogin={canLogin} onAddEnd={() => source.conn.addEnding()} />}
      </div>
    </section>}
    {endpoints && <section className="conn-sec" data-sec="endpoints">
      <div className="conn-slot">
        {compatEndpoints.openAgent === b.id && <CompatEndpointsPanel store={compatEndpoints} />}
      </div>
    </section>}
    {(accounts || endpoints) && <ConnAddArea b={b} canLogin={canLogin} source={source} t={t} />}
  </div>;
}
