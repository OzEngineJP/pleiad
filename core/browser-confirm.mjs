// Site approvals share the ordinary permission wait lifecycle (including delegation).
// 「このサイトは常に」の鍵はエージェント・プロフィール・origin（第 10 段）。プロフィールの無い行は、どのプロフィールにも効く。エージェントの無い行は、どのエージェントにも効く。
// プロフィールはタブのプロフィール（'chrome:<フォルダー名>'。中継が窓の記録から引く）。分からないタブでは「常に」を出さず（一度だけ）、プロフィールの無い行は作らない（作ると全プロフィールに効く）。昔の行は今も効く
// 権限（web/operation-access.mjs の browserAccessOf）: 使用しないは全部断る、常に許可は聞かない、確認するは許可したサイトの「常に」の行だけ通す。
// 同じサイトに「確認する」の行が 1 つでもあれば「常に」の行は効かず、カードにも「常に」を出さない（厳しい方を採る）
// カードに「ログイン済み」（アカウント名）は出さない: Chrome の Cookie を読まないため、内蔵ブラウザーの道でも同じ形にした
import { browserAccessOf, siteVetoed } from '../web/operation-access.mjs';

export function createBrowserSiteApprovals({ getPrefs, getAgent, askPermission, remember, translate: t }) {
  const pending = new Map();
  return async function authorize({ sessionId, url, profile = null }, signal) {
    let origin;
    try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return { allow: false }; origin = parsed.origin; }
    catch { return { allow: false }; }
    const prefs = await getPrefs();
    const access = browserAccessOf(prefs);
    if (access === 'off') return { allow: false };
    if (access === 'always') return { allow: true };
    const agent = await getAgent(sessionId);
    if (!agent || agent.signal?.aborted || signal?.aborted) return { allow: false };
    const vetoed = siteVetoed(prefs, origin);
    if (!vetoed && (prefs.agentSitePermissions ?? []).some(row => (row.agent === undefined || row.agent === agent.id) && row.origin === origin && row.mode === 'always' && (!row.profile || row.profile === profile))) return { allow: true };
    const key = `${sessionId}\n${agent.id}\n${profile ?? ''}\n${origin}`;
    if (pending.has(key)) return pending.get(key);
    const work = (async () => {
      const title = t('permission.browserSite', { agent: agent.label, site: origin });
      const canAlways = Boolean(profile) && !vetoed;
      const answer = await askPermission({ sessionId: agent.sessionId || sessionId, title, toolName: agent.label, input: { url: origin }, kind: 'tool',
        browserSite: { agent: agent.label, origin }, canAlways,
        signal: signal && agent.signal ? AbortSignal.any([signal, agent.signal]) : signal || agent.signal, locale: agent.locale });
      if (answer.allow && answer.always && canAlways) await remember({ agent: agent.id, profile, origin, mode: 'always' });
      return { allow: !!answer.allow, message: answer.message };
    })();
    pending.set(key, work);
    try { return await work; } finally { pending.delete(key); }
  };
}
