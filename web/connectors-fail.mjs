// 登録した Claude アカウントの claude.ai のコネクターで止まった会話の、失敗の行の中身。
// 止めた理由の一文と、直す入口・［取り消す］を出す。
//   - 直す入口: 未ログイン・ログイン切れ → ［claude.ai にログイン］、
//     共有の設定フォルダーへの反映の失敗・Mac のキーチェーンを開けない（ロックの解除の後） → ［再送する］、
//     Mac でログインが断られた（ロックか取り消し） → ［再送する］と［claude.ai にログインし直す］。版・OS・ssh からの起動・環境変数・settings.json・履歴の置き場は直す入口が無い（一文で直し方を書く）
//   - ログインが済んだら、発言は渡っていない・ターンで何も出ていないので自動でもう一度送る（「✓ claude.ai にログインし直して、もう一度送りました」）
//   - ［コネクターをオフにして送る］は出さない。コネクターをオフにしたアカウントも同じ条件で止まるため
// 置き場は 2 つ: 送れなかった発言の下（layout: 'outbox'。発言は会話の中の吹き出しに戻っていて、その下の 1 行になる）と、
// ターンの途中で切れたときの会話の失敗の行（layout: 'sys'。.m.sys.turn-failed）。動き（ログイン・送り直し）は呼び手（web/client.mjs）が渡す
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

const KEYS = ['login', 'version', 'platform', 'env', 'settings', 'history', 'profile', 'ownDirLogin', 'ownDirLoginExpired', 'ownDirLinks', 'ownDirLinksWindows', 'ownDirProfile', 'keychain', 'keychainAuth', 'ssh'];
const FIX = { login: 'login', profile: 'resend', ownDirLogin: 'login', ownDirLoginExpired: 'relogin', ownDirProfile: 'resend', keychain: 'resend', keychainAuth: 'resend' };
// 主の入口のあとに並べる 2 つ目の入口。Mac でログインが断られたとき（keychainAuth）は、ロックの解除の後の再送を主に、
// 解除しても続くとき（サーバー側の取り消しかもしれない。は未確認）のログインし直しも出す
const FIX_ALSO = { keychainAuth: 'relogin' };

/** 止めた理由の鍵（env の settings.json の分は settings） */
export function connectorsFailKey(ce) {
  const k = ce?.kind === 'env' && ce?.scope === 'settings' ? 'settings' : ce?.kind;
  // 専用フォルダのログインが無い・切れた。以前ログインしていた（印が付いている）なら「ログインが切れています」
  if (k === 'ownDirLogin' && ce?.params?.expired === true) return 'ownDirLoginExpired';
  return KEYS.includes(k) ? k : 'login';
}

/** 止めた理由の一文。name はアカウントの名前 */
// i18n-dynamic: chat.connectorsFail.why.
export function connectorsFailMessage(ce, name = '') {
  const p = ce?.params ?? {};
  return t(`chat.connectorsFail.why.${connectorsFailKey(ce)}`, { name: name || ce?.accountName || '', cli: p.cli ?? '?', sdk: p.sdk ?? '?', verified: p.verified ?? '?' });
}

/**
 * 失敗の行を描く。node は layout が 'outbox' なら発言の下の .outbox-status、'sys' なら会話の失敗の行（.m.sys）。
 * on: { login() → Promise<'done'|'error'|'cancelled'>, resend({ auto }) → Promise<boolean>, cancel()? }
 */
// i18n-dynamic: chat.connectorsFail.fix.
// i18n-dynamic: chat.connectorsFail.done.
export function paintConnectorsFailure(node, { ce, name = '', layout = 'outbox', present, on = {}, initialDone = false }) {
  const key = connectorsFailKey(ce);
  const fix = FIX[key] ?? null;
  const also = FIX_ALSO[key] ?? null;
  const who = name || ce?.accountName || '';
  const cause = connectorsFailMessage(ce, who);
  node.classList.add(...(layout === 'sys' ? ['turn-failed', 'auth-fail'] : ['outbox-fix', 'conn-fail']));
  const host = el('div', 'cf-host');
  node.replaceChildren(host);
  const show = present(host);
  let phase = 'failed';
  let cancelRequested = false;
  const hadFocus = () => host.contains(document.activeElement) || document.activeElement === document.body;

  const paint = (next, { error = '', done = '', focus = '' } = {}) => {
    phase = next;
    cancelRequested = false;
    render(error, done, focus);
  };

  function render(error, done, focus) {
    show({ layout, cause, phase, error, focus, cancelled: cancelRequested,
      done: done ? t(`chat.connectorsFail.done.${done}`, { name: who }) : '',
      fix: fix && t(`chat.connectorsFail.fix.${fix}`), also: also && t(`chat.connectorsFail.fix.${also}`),
      onFix: action => void runFix(action === 'also' ? also : fix, action),
      cancel: on.cancel && (() => {
        if (cancelRequested) return;
        cancelRequested = true;
        render(error, done, '');
        on.cancel();
      }),
    });
  }

  async function resendAfter(done, focusBack) {
    paint('sending');
    let sent = false, error = '';
    try { sent = await on.resend?.({ auto: true }); } catch (e) { error = e?.message ?? ''; }
    if (!host.isConnected) return;
    if (sent) paint('done', { done });
    else paint('failed', { error: error ? t('chat.connectorsFail.resendFailed', { error }) : '', focus: focusBack });
  }
  async function runFix(which = fix, data = 'fix') {
    const back = hadFocus() ? data : '';
    if (which === 'resend') { await resendAfter('resend', back); return; }
    if (phase === 'waiting') { on.login?.(); return; }   // 面を閉じてしまったときに開き直す（待ちは前のまま）
    paint('waiting');
    let r;
    try { r = await on.login?.(); } catch { r = 'error'; }
    if (!host.isConnected || phase !== 'waiting') return;
    // 送り直さない行（委譲の子・開き直した行）は、ログインが済んだことだけを出す
    if (r === 'done') { if (on.resend) await resendAfter(which, back); else paint('done', { done: 'signedIn' }); }
    else paint('failed', { error: r === 'error' ? t('chat.connectorsFail.loginFailed') : '', focus: back });
  }

  paint(initialDone ? 'done' : 'failed', initialDone ? { done: 'signedIn' } : {});
  return { get phase() { return phase; } };
}
