// 送れなかった発言の行（docs/design-system.md「エージェントの行」の「送れなかったとき」）。
// 送れなかった原因が「エージェントがまだ使えない」ことなら、原因の一文と、設定と同じ形の行（ロゴの列なし）をその場に出す。
// 直したら「再送する」が塗りになる（自動では送らない。押したときに、同じ発言を送り直す）。
//   本体も SDK も残る: 原因 = 本体の段（見つかりません / ログインが要る）。行は 2 つ並び、塗りは本体の一歩・SDK は静かなボタン
//   本体が済んで SDK が残る: SDK の一文と、SDK の行（「取得する」が塗り）
//   SDK を持たないエージェントの未ログイン: 原因 1 行と、塗りの「ログイン」（待つ間は「ログインを待っている」と「やめる」）
//   どちらも済んだ: 「再送する」が塗り
import { t } from './i18n.mjs';
import { bodyAction } from './agent-row.mjs';

/** 直せる原因か（usableReport の levels の 1 件）。分からない・使えるものは触らない */
export const fixable = (lv) => Boolean(lv) && (lv.level === 'no' || lv.reason === 'sdkFetching') && lv.reason !== 'unconfirmed' && lv.reason !== 'checkFailed';

export function sendFailureRecovery({ agent, st, kit, level }) {
  if (level?.level === 'usable') return { ready: true };
  const body = kit.bodyOf(agent);
  const missing = body === 'noinst' || body === 'waiting-install';
  const authNeed = t('app.authNeed', { agents: agent.label });
  if (st?.sdk && body === 'ok') return {
    cause: t('chat.sendFail.sdkNeed', { version: st.sdk.version ?? '' }),
    buildRows: () => kit.build(agent, { logo: false, near: { id: agent.id, step: 'sdk' }, sdkOnly: true }),
  };
  if (st?.sdk || missing) return {
    cause: missing ? t('chat.sendFail.notFound', { agent: agent.label }) : authNeed,
    buildRows: () => kit.build(agent, {
      logo: false, sdkOnly: false, near: ['noinst', 'nologin', 'expired'].includes(body) ? { id: agent.id, step: 'body' } : null,
    }),
  };
  return {
    cause: authNeed, waiting: body === 'pending', action: bodyAction(agent, body, { primary: true, on: kit.on }),
  };
}
