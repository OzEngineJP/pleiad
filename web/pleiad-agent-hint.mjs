// エージェントを選ぶ一覧に、このホストで選べない Pleiad Agent の行を出すときの中身（web/composer-controls.mjs の agent の面）。
// PC のホストは AGENT_HOST_BACKENDS に pleiad-agent を書いたときだけ Pleiad Agent を登録する（core/backends/agents.mjs の
// DEFAULT_AGENT_IDS）。Pleiad Agent が既定で入るのはクラウドのホストだけなので、PC につないだ画面では一覧に出ず、
// 「使う方法が無い」ように見えていた。ここでは、選べない訳と、その場で取れる次の一手を返す:
//   Plus のブラウザーで、クラウドのホストを使えるアカウント: 「クラウドで使う」（そのホストを選び直して読み込み直す）
//   Plus のブラウザーで、クラウドのホストを使えないアカウント: Plus のクラウドで使えることだけ
//   デスクトップ（とその遠隔の窓）: 試験中であることと、この PC で試す方法
import { t as translate } from './i18n.mjs';

export const PLEIAD_AGENT = 'pleiad-agent'; // backend-allow: PC のホストが既定で載せない Pleiad Agent だけの案内

/**
 * @param {object} o
 * @param {{ id: string }[]} o.backends  このホストで選べるエージェント
 * @param {{ status: any, choose(hostId: string): boolean } | null} [o.plusHost]  Plus のブラウザーのホストの接続（無ければデスクトップ）
 * @param {() => void} [o.reload]  ホストを選び直したあと、読み込み直す
 * @returns {null | { id: string, label: string, status: string, action?: { label: string, run: () => void } }}
 */
export function pleiadAgentHint({ backends, plusHost = null, reload = () => location.reload(), t = translate }) {
  if (!backends?.length || backends.some((b) => b.id === PLEIAD_AGENT)) return null;
  const row = { id: PLEIAD_AGENT, label: 'Pleiad Agent' };
  if (!plusHost) return { ...row, status: t('composer.pleiadAgent.desktop') };
  const status = plusHost.status ?? {};
  // クラウドのホストは Pleiad Agent を必ず持つ。持たないのは版の食い違いなので、行を出さない（出しても次の一手が無い）
  if (status.host?.kind === 'cloud') return null;
  const cloud = (status.hosts ?? []).find((host) => host.kind === 'cloud');
  if (!cloud) return { ...row, status: t('composer.pleiadAgent.plusOnly') };
  return { ...row, status: t('composer.pleiadAgent.useCloud'),
    action: { label: t('composer.pleiadAgent.toCloud'), run: () => { if (plusHost.choose(cloud.id)) reload(); } } };
}
