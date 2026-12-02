// エージェントを選ぶ一覧に出す、Pleiad Agent の案内（web/composer-controls.mjs の agent の面）。
// PC のホストは AGENT_HOST_BACKENDS に pleiad-agent を書いたときだけ Pleiad Agent を登録する（core/backends/agents.mjs の
// DEFAULT_AGENT_IDS）。環境変数の説明は画面に置かず文書（docs/multi-backend.md）に置く。
//   Plus のブラウザーの PC の窓の中（クラウドを使えるアカウント）: 「クラウドで開く」（土台のクラウドを前に出す。読み込み直さない）
//   Plus のブラウザーの PC の窓の中（クラウドを使えないアカウント）: 何も出さない（案内しても、次の一手が無い）
//   Plus のブラウザーの土台（クラウド）: 何も出さない（Pleiad Agent は必ずある）
//   デスクトップ: この PC で使えないときは一覧に出さない（クラウドのホストは 設定 › リモート › ほかの PC から開く）
import { PLEIAD_AGENT } from './agent-brands.mjs';
import { t as translate } from './i18n.mjs';

export { PLEIAD_AGENT };
/** PC の窓の中の画面 → 窓を開いたページ（Plus のブラウザー）への知らせ */
export const CLOUD_ASK = 'pleiad:cloud-ask';
export const CLOUD_OPEN = 'pleiad:open-cloud';
/** ページ → PC の窓の中の画面への返事（available: クラウドの土台を使えるか） */
export const CLOUD_REPLY = 'pleiad:cloud';

/**
 * PC の窓の中の画面が、窓を開いたページ（Plus のブラウザーの土台）と話す口。窓の外（デスクトップ・土台）では作らない。
 * 知らせに秘密は載せない（クラウドを使えるか・土台を前に出す、だけ）。返事は親の窓からのものだけ受ける。
 * @param {{ win?: Window }} [o]
 * @returns {{ available(): boolean, open(): void }}
 */
export function createCloudLink({ win = window } = {}) {
  let available = false;
  let answered = false;
  const parent = win.parent;
  win.addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== CLOUD_REPLY) return;
    available = event.data.available === true;
    answered = true;
  });
  const ask = () => parent.postMessage({ type: CLOUD_ASK }, '*');
  ask();
  return {
    // 返事がまだ無いときは、見るたびに聞き直す（親が窓の記録を作る前に最初の問いが届いても、次に拾える）
    available() { if (!answered) ask(); return available; },
    open() { parent.postMessage({ type: CLOUD_OPEN }, '*'); },
  };
}

/**
 * 一覧に Pleiad Agent が無いときに出す、選べない案内行（Plus のブラウザーの PC の窓の中だけ）。
 * @param {object} o
 * @param {{ id: string }[]} o.backends  このホストで選べるエージェント
 * @param {object | null} [o.plusHost]  Plus のブラウザーの土台のホストの接続（デスクトップ・窓の中では null）
 * @param {{ available(): boolean, open(): void } | null} [o.cloudLink]  PC の窓の中のときの、土台への口
 * @returns {null | { id: string, label: string, status: string, action?: { label: string, run: () => void } }}
 */
export function pleiadAgentHint({ backends, plusHost = null, cloudLink = null, t = translate }) {
  if (!backends?.length || backends.some((b) => b.id === PLEIAD_AGENT)) return null;
  // 土台はクラウド: Pleiad Agent は必ず持つ。持たないのは版の食い違いなので、行を出さない（出しても次の一手が無い）
  if (plusHost || !cloudLink || !cloudLink.available()) return null;
  return {
    id: PLEIAD_AGENT, label: 'Pleiad Agent',
    status: t('composer.pleiadAgent.useCloud'),
    action: { label: t('composer.pleiadAgent.toCloud'), run: () => cloudLink.open() },
  };
}
