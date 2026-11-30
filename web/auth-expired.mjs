// 会話の中の「ログインの期限切れ」の失敗の行（#53。docs/design-system.md「ログインの期限切れ」、ADR 0212）。
// ターンが 401（turnResult の kind: 'auth'。server が auth: { mode: cli | token } を添える）で失敗したときだけ、
// ふつうの「✕ 失敗 <エラー文>」の代わりに、何が切れたかの一文と直す入口を出す:
//   - CLI のログイン（mode: cli）: ［ログインし直す］（設定の「ログイン」と同じ authLogin）→ 回る印と「ブラウザーでログインしてください…」・［やめる］
//     （URL が届いたら［ログインの画面を開く］［リンクをコピー］も。web/auth-links.mjs、ADR 0243）
//     → 済んだら、この行から始めた・失敗したターンで何も出ていない（pristine）・前と同じアカウント、がそろえば自動でもう一度送り
//       （「✓ ログインし直して、もう一度送りました」）、そろわなければ「✓ ログインしました」と［もう一度送る］
//   - ADR 0353 より前に保存された、Claude のアカウントの会話用のトークンの中断（mode: token）: ［ログインし直す］（Claude のアカウントの面を開いて
//     claude.ai のログインし直しを始める）。自動では送らない。いまの Claude のアカウントの失敗は mode: connectorsLogin（web/connectors-fail.mjs）
//   - リモートの窓は CLI のログインを始めない（ログインの戻り先はホストの PC）。ボタンの代わりに remote.loginOnHost の一文
// 行は会話の流れの中だけ（ほかの失敗の行と同じく、開き直すと出ない）。動き（ログイン・送り直し・面を開く）は呼び手（web/client.mjs）が渡す
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

/** 「✕ 失敗」に続く一文。agent はエージェントの名前（Claude Code）、accountName は名前が添えられていないときの控え（アカウントの一覧） */
export function authFailureMessage(auth, { agent = '', accountName = '' } = {}) {
  if (auth?.mode === 'account') return t('chat.authExpired.account', { agent, name: auth.name || accountName });
  if (auth?.mode === 'token') {
    const name = auth.name || accountName;
    return name ? t('chat.authExpired.token', { name }) : t('chat.authExpired.tokenUnnamed');
  }
  return auth?.email ? t('chat.authExpired.login', { agent, email: auth.email }) : t('chat.authExpired.loginNoEmail', { agent });
}

/**
 * ログインし直したあと、失敗した発言を自動でもう一度送るか。3 つがそろったときだけ:
 * この行の［ログインし直す］から始めた（fromRow）・失敗したターンでツールの実行も返答も出ていない（pristine）・
 * ログインし直したアカウントが前と同じ（before・after のメールアドレス。どちらかが分からなければ送らない）
 */
export function shouldAutoResend({ fromRow = false, pristine = false, before = null, after = null } = {}) {
  return Boolean(fromRow && pristine === true && before && after && String(before) === String(after));
}

/**
 * 失敗の行を描く。node は会話の出来事の行（.m.sys）。返すのは { signedIn(), authUrl(url) }: ほか（設定）からのログインが済んだ・ログインの URL が届いたと伝える口
 * opts:
 *   auth, pristine, agent, accountName, before（失敗した時点のアカウント）, remote（リモートの窓）
 *   login() → Promise<{ account }>（authLogin。失敗は reject、取り消しは code: 'CANCELLED'）, cancel()
 *   resend({ auto }) → Promise<boolean>（送れたら true）, reissue(), project(props)（React の描画口）
 */
export function paintAuthFailure(node, opts) {
  const { auth, pristine = false, agent = '', accountName = '', before = null, remote = false, login, cancel, resend, reissue, project } = opts;
  node.classList.add('turn-failed', 'auth-fail');
  let phase = 'expired';
  let url = '';   // 待っている間に届いたログインの URL（端末のコマンドのことも）
  let cancelPending = false;
  let resendPending = false;

  // focus: 押したボタンが消えるときの行き先（［ログインし直す］→［やめる］、［やめる］→［ログインし直す］）
  const paint = (next, { error = '', focus = false } = {}) => {
    phase = next;
    project({ auth, agent, accountName, remote, phase, url, error, cancelPending, resendPending,
      focusAction: focus ? next === 'waiting' ? 'cancel' : 'login' : undefined,
      login: start, cancel: stop, resend: sendAgain, reissue });
  };

  function stop() {
    if (cancelPending) return;
    cancelPending = true;
    paint('waiting');
    cancel?.();
  }

  async function sendAgain() {
    if (resendPending) return;
    resendPending = true;
    paint('manual');
    const sent = await resend?.({ auto: false }).catch(() => false);
    if (!sent && node.isConnected) { resendPending = false; paint('manual'); }
  }

  async function start() {
    if (phase === 'waiting' || !login) return;
    url = '';
    cancelPending = false;
    paint('waiting', { focus: true });
    let after;
    try { after = await login(); }
    catch (e) {
      if (!node.isConnected) return;
      // やめたときは何も言わずに［ログインし直す］へ戻し、焦点もそこへ
      const cancelled = e?.code === 'CANCELLED';
      paint('expired', { error: cancelled ? '' : t('chat.authExpired.loginFailed', { error: e?.message ?? '' }), focus: cancelled && node.contains(document.activeElement) || document.activeElement === document.body });
      return;
    }
    if (!node.isConnected) return;
    if (!shouldAutoResend({ fromRow: true, pristine, before, after: after?.account })) { paint('manual'); return; }
    paint('resending');
    const sent = await resend?.({ auto: true }).catch(() => false);
    // 送り直すと、この行は消えた範囲（巻き戻した発言の後ろ）に入る。呼び手が送り直した発言の手前に「送りました」の行を置く
    if (node.isConnected) paint(sent ? 'resent' : 'manual');
  }

  paint('expired');
  return {
    get phase() { return phase; },
    /** 設定やほかの窓からログインが済んだ。自動では送らず［もう一度送る］にする（期限切れのまま待っている行だけ） */
    signedIn() { if (phase === 'expired' && auth?.mode === 'cli' && node.isConnected) paint('manual'); },
    /** この行から始めたログインの URL が届いた。待っている間だけ、開く・写す入口を足す（焦点は動かさない） */
    authUrl(next) {
      url = String(next ?? '');
      if (phase !== 'waiting' || !node.isConnected) return;
      paint('waiting');
    },
  };
}

/** 自動で送り直したあと、送り直した発言の手前に置く一行（元の失敗の行は巻き戻した範囲と一緒に消える） */
export function resentNote(auth, { agent = '' } = {}) {
  const node = el('div', 'm sys turn-failed auth-fail');
  const head = el('div');
  head.append(el('b', null, t('timeline.result.failed')), document.createTextNode(` ${authFailureMessage(auth, { agent })}`));
  const acts = el('div', 'acts', t('chat.authExpired.resent'));
  acts.setAttribute('role', 'status');
  node.append(head, acts);
  return node;
}
