// 承認モードの強さの比べ方（bot が別の bot を起こすときの確認）。範囲（scope）・自律（autonomy）のどちらかが上なら強い。
// modes() の 1 エントリ（core/modes.mjs の宣言）を渡す。宣言が無いものは弱い側に倒す（modePosition）。
import { agentT } from '../i18n.mjs';
import { modePosition, scopeRank, autonomyRank } from '../modes.mjs';
import { widerChildHosts } from '../remote/agent-protocol.mjs';

/** target の承認モードが subject より強いか。どちらかの軸が上なら真（片方が下でも、上の軸があれば強い） */
export function strongerMode(target, subject) {
  const t = modePosition(target), s = modePosition(subject);
  return scopeRank(t.scope) > scopeRank(s.scope) || autonomyRank(t.autonomy) > autonomyRank(s.autonomy);
}

/** 作業場所に書けて毎回聞く（既定の弱いモード）より強いか。新しい bot の承認カードの「弱くない」の判定 */
export const looserThanDefault = (entry) => strongerMode(entry, { scope: 'workspace', autonomy: 'ask' });

/**
 * 起こす相手を止める理由を返す。止めないなら null。
 * reason: 'mode'（承認モードが強い）・'childHosts'（「子にも許可」の PC が広い）・'both'（両方）。
 * childHosts を含むときは targetHosts と callerHosts も一緒に返す
 */
export function wakeHoldReason(modeStronger, targetHosts, callerHosts) {
  const hostsWider = widerChildHosts(targetHosts, callerHosts);
  if (!modeStronger && !hostsWider) return null;
  const reason = modeStronger && hostsWider ? 'both' : hostsWider ? 'childHosts' : 'mode';
  return { reason, ...(hostsWider ? { targetHosts, callerHosts } : {}) };
}

/** 「子にも許可」の PC 一覧を人に見える短い文字列にする（null は「すべての PC」、空は「なし」） */
export function formatChildHosts(hosts, lng, hostNameOf = null) {
  if (!Array.isArray(hosts)) return agentT(lng, 'channel.childHosts.all');
  if (!hosts.length) return agentT(lng, 'channel.childHosts.none');
  return [...new Set(hosts)].map((id) => hostNameOf?.(id) || id).join(', ');
}
