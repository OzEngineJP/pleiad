// Plus のブラウザー版（<meta name="pleiad-plus-startup"> がある起動）の、ログインの入口。通常の画面を組む前に走る。
// Plus は、ログインしていない人にも固定版の入口の HTML を返す（rollout.json の retireLegacy。docs/specs/web.md）。
// GET /session が 401 のとき、行き先は次の 3 つ（旧画面 services/api/web/shell/app.mjs の入口と同じ順）:
//   1. URL の # に code・state がある（ログインから戻った） → POST /session/exchange。X-Pleiad-Return があればそこへ置き換える
//   2. それ以外 → 黙って（passive）ログインを 1 回試し、戻り先へ置き換える。アカウント側のログインが残っていれば画面が出ずに戻る
//   3. それ以外（ログアウト直後・アカウント側も切れている・passive が戻された #login=required）→ ログインの画面を出す
// 画面（React）は web/ui/frame/PlusEntrance.tsx。ここは「何を出すか」だけを決め、文言は画面が kind から引く。
import { signOutPlus } from './plus-account.mjs';
import { appReturn, entryContext } from './plus-entrance-return.mjs';

/** 黙ってのログインを試した時刻の印（sessionStorage）。# が落ちても、1 分のうちは 2 度目を試さない（読み直しの繰り返しを防ぐ） */
export const passiveKey = 'pleiad.plus.passive';
// web/transport.mjs が、ログインの期限が切れて読み直した時に付ける印
const reloginKey = 'pleiad.plus.relogin';
const windowMs = 60_000;

/**
 * @typedef {'loading' | 'login' | 'expired' | 'join' | 'inviteOnly' | 'ended' | 'seatLimit' | 'failed' | 'workspaceMissing' | 'mismatch' | 'sso' | 'denied'} EntranceKind
 * @typedef {{ kind: EntranceKind, back?: boolean, plans?: string, logout?: () => Promise<void>, login?: () => Promise<void>, open?: () => void }} EntranceScreen
 *   契約が必要な画面には plans と logout を渡す。back は「アプリに戻る」のリンク。login が投げたら「ログインを開始できませんでした。」。open は workspaceMissing の「自分のワークスペースを開く」
 */

/**
 * @param {{
 *   plusBrowser: { loadSession(options?: { quiet?: boolean }): Promise<any>, admitSession?(): void },
 *   location: Location, history: History, fetch: typeof fetch,
 *   storage?: () => Storage | undefined, now?: () => number,
 *   present: (screen: EntranceScreen | null) => void,
 * }} deps
 * @returns {{ enter(): Promise<any> }} enter はログイン済みのときだけ session で終わる。画面を出した・ほかのページへ移るときは終わらない（通常の画面を始めない）
 */
export function createPlusEntrance({ plusBrowser, location, history, fetch: send, storage = () => globalThis.sessionStorage,
  now = Date.now, present }) {
  const context = entryContext(location);
  const startHash = location.hash;
  const wait = () => new Promise(() => {});

  const recent = key => { try { return now() - Number(storage()?.getItem(key)) < windowMs; } catch { return false; } };
  function mayTryPassive() {
    try {
      const memory = storage();
      if (!memory || recent(passiveKey)) return false;
      memory.setItem(passiveKey, String(now()));
      return true;
    } catch {
      return false; // 記録できなければ試さない（繰り返しになりうるため）
    }
  }

  async function post(path, body) {
    const response = await send(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw await failureOf(response);
    return response;
  }

  async function failureOf(response) {
    const json = await response.json().catch(() => null);
    const error = json?.error ?? json ?? {};
    return Object.assign(new Error(error.message ?? `HTTP ${response.status}`), { status: response.status, reason: error.code });
  }

  /** POST /session/login。Plus が返したログインの URL（アカウント側）へ移る。passive で 204（ログアウトの印がある）なら false */
  async function login(tenantId, { passive = false, switchAccount } = {}) {
    const ask = returnTo => post('/session/login', { passive, ...(tenantId && { tenantId }), returnTo, switchAccount });
    const response = await ask(context.returnTo).catch(error => {
      // tab を知らない Plus は断る（400）ので、外して頼み直す
      if (error.status === 400 && context.plainReturnTo !== context.returnTo) return ask(context.plainReturnTo);
      throw error;
    });
    if (response.status === 204) return false;
    const url = new URL((await response.json()).redirect, location.href);
    if (!/^https?:$/.test(url.protocol)) throw new Error('Invalid login redirect');
    location[passive ? 'replace' : 'assign'](url.href);
    return true;
  }

  function screen(kind, { tenantId, switchAccount, back = false } = {}) {
    present({ kind, back, ...(kind !== 'inviteOnly' && { login: async () => {
      if (!await login(tenantId, { switchAccount })) throw new Error('Login did not start');
    } }) });
    return wait();
  }

  /** URL の ?workspace=（古い名前の ?tenant= も）を外して開き直す。保存してあるいつものワークスペースで開く */
  function openOwnWorkspace() {
    const url = new URL(location.href);
    url.searchParams.delete('workspace');
    url.searchParams.delete('tenant');
    location.assign(url.href);
  }

  function failure(error) {
    if (error.status === 403 && error.reason === 'account_disabled') return screen('stopped', { switchAccount: true });
    if (error.status === 403 && error.reason === 'not_plus') return screen('inviteOnly');
    // URL のワークスペースがこのアカウントに無い。ログインし直しても同じなので、ログインのボタンは出さない（別のワークスペースへは勝手に移らない）
    if (error.status === 403 && error.reason === 'workspace_not_found') {
      present({ kind: 'workspaceMissing', open: openOwnWorkspace });
      return wait();
    }
    // 組織の席が無い（サーバーのメッセージが seat_limit）
    if (error.message === 'seat_limit' || error.reason === 'seat_limit') return screen('seatLimit');
    return screen('failed');
  }

  async function loggedOut() {
    if (!startHash && !context.joinTenant && mayTryPassive()) {
      present({ kind: 'loading' });
      try {
        if (await login(null, { passive: true })) return wait();
      } catch {
        // 黙ってのログインを始められなくても、手動のログインを残す
      }
    }
    if (context.joinTenant) return screen('join', { tenantId: context.joinTenant });
    return screen(recent(reloginKey) ? 'expired' : 'login');
  }

  /** ログインから戻った（# に code・state）ときの引き換え。移る先があればその URL、このまま続けるなら null */
  async function exchange() {
    const fragment = new URLSearchParams(startHash.slice(1));
    if (!fragment.has('code') && !fragment.has('state')) return null;
    present({ kind: 'loading' });
    history.replaceState(null, '', location.pathname + location.search);
    const response = await post('/session/exchange', { code: fragment.get('code'), state: fragment.get('state') });
    const target = response.headers.get('X-Pleiad-Return');
    if (target) {
      const url = new URL(target, location.href);
      if (url.origin !== location.origin) throw new Error('Invalid return target');
      return url.href;
    }
    // 戻り先が無く、いま居る URL が入口の URL でもない（/auth/browser/callback）ときは / へ
    return appReturn(context.entryPath) ? null : '/';
  }

  /** 設定のリンクを開く権限（アカウント・組織の認証・ワークスペースの役割）。通れば何もしない */
  async function checkSetting() {
    const ask = path => send('/session/navigation?' + new URLSearchParams({ path }),
      { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    let response = await ask(context.entryPath);
    // tab を知らない Plus は断る（400）ので、外して聞き直す
    if (response.status === 400 && context.plainPath !== context.entryPath) response = await ask(context.plainPath);
    if (!response.ok) throw await failureOf(response);
  }

  function settingFailure(error) {
    if (error.reason === 'account_mismatch') return screen('mismatch', { switchAccount: true, back: true });
    if (error.reason === 'sso_required' && context.settingsTenant) return screen('sso', { tenantId: context.settingsTenant, back: true });
    return screen('denied', { back: true });
  }

  async function enter() {
    let session;
    try {
      const target = await exchange();
      if (target) {
        location.replace(target);
        return wait();
      }
      // quiet: 401 のとき、読み直し（web/transport.mjs reloadForLogin）はしない。入口がここで受ける
      session = await plusBrowser.loadSession({ quiet: true });
    } catch (error) {
      return error.status === 401 ? loggedOut() : failure(error);
    }
    if (context.joinTenant && !(session.account.tenants ?? []).some(item => item.id === context.joinTenant)) {
      return screen('join', { tenantId: context.joinTenant });
    }
    if (session.account.status === 'disabled') return screen('stopped', { switchAccount: true });
    const access = session.account.personalAccess;
    if (access?.mode === 'blocked' && !session.tenant) {
      present({
        kind: access.reason === 'never_used' ? 'inviteOnly' : 'ended',
        plans: new URL('/billing/plans', session.account.accountUrl).href,
        // Admission stays closed while the panel covers the app. Logout uses the already verified session.
        logout: () => signOutPlus({ loadSession: async () => session }, { fetch: send, leave: url => location.assign(url) }),
      });
      return wait();
    }
    if (context.settingsRoute) {
      try {
        await checkSetting();
      } catch (error) {
        return error.status === 401 ? loggedOut() : settingFailure(error);
      }
    }
    // ログイン済みと決まった。ここから通常の読み込み（quiet でない。401 で「期限切れ」の印を付けて読み直す）を始めてよい
    plusBrowser.admitSession?.();
    present(null);
    return session;
  }

  return { enter };
}
