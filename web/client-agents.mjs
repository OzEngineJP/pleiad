import { personalNotice } from './plus-personal-access.mjs';
import { PLEIAD_AGENT, setAgentBrands } from './agent-brands.mjs';
import { preloadBrandMarks } from './brand-marks.mjs';
import { vocabKey } from './composer-vocab.mjs';
import { relTime } from './dom.mjs';
import { subagentToolSet } from './history-sync.mjs';
import { t } from './i18n.mjs';
import { applyToolHints, applySubagentTools } from './render.mjs';

/**
 * @param {{ sessions: () => readonly any[], currentId: () => string | null,
 *   getDefaultBackend: () => string | null, fetchBackends: () => Promise<any[]>,
 *   beforeBrands: () => void, onBackends: (backends: readonly any[]) => void,
 *   getComposerBackend: () => string | null, syncTopbar: () => Promise<unknown>,
 *   sessionStore: ReturnType<typeof import('./session-store.mjs').createSessionStore> }} options
 */
export function createClientAgents({ sessions, currentId, getDefaultBackend, fetchBackends, beforeBrands,
  onBackends, getComposerBackend, syncTopbar, sessionStore,
  currentRow = () => null,
  remoteHost = () => '', remoteDefaultBackend = () => null }) {
  let backends = [];
  const brandListeners = new Set();
  const { vocab: vocabRequests, efforts: effortsLoader } = sessionStore;
  // hostId: ほかのホストのエージェントのモデル一覧（そのホストへ問い合わせ、鍵も手元と分ける）。手元は ''
  const vocabCache = (backend, account, cwd, hostId) => vocabKey({ backend, account: account ?? '', cwd: cwd ?? '', hostId: hostId ?? '' });

  /**
   * 今の会話が続けられない理由。対応を終えたエージェントのもの（core/backends/index.mjs の RETIRED）・削除された bot のもの・
   * Pleiad の外で作った Antigravity の会話（閲覧用。docs/specs/web.md）。続けられるなら null
   */
  function retiredHere() {
    const notice = personalNotice();
    if (notice) return notice;
    const session = currentRow();
    if (session?.deletedBot) return t('deletedBotReadOnly');
    if (session?.viewOnly) return t('session.origin.viewOnly', { agent: labelOf(session.backend) });
    return session?.retired ?? null;
  }

  function activeBackendId() {
    const s = currentRow();
    const host = remoteHost();
    // ほかのホストの会話は、行がまだ読めていなくても手元の既定を先に使わず、そのホストの既定を使う
    return s?.backend ?? (host ? remoteDefaultBackend(host) : null) ?? getDefaultBackend() ?? null;
  }

  function capsOf(id) {
    return backends.find((b) => b.id === id)?.capabilities ?? {};
  }

  /** エージェントが申告した、サブエージェントを呼ぶツール名の集合（describeBackends の subagentTools）。申告が無い・一覧がまだなら既定の一覧（互換） */
  function subagentToolsOf(id) {
    return subagentToolSet(backends.find((b) => b.id === id)?.subagentTools);
  }

  function labelOf(id) {
    return backends.find((b) => b.id === id)?.label ?? (id === PLEIAD_AGENT ? 'Pleiad Agent' : id ?? "");
  }

  /** 一覧に2つ以上並ぶときだけ、どのエージェントのものか出す（1つなら情報にならない）。 */
  function backendLabels() {
    if (backends.length <= 1) return null;
    return Object.fromEntries(backends.map((b) => [b.id, b.label]));
  }

  function receiveBackends(list) {
    backends = list;
    beforeBrands();
    // ロゴと短い名前（エージェントの記述）。脇の行・入口のチップ・入力欄の区切りがここから引く
    if (setAgentBrands(backends)) for (const listener of brandListeners) listener();
    // mark 型のロゴを文書内シンボルとして先に読み始める（開く前に届いていればちかちかしない）
    preloadBrandMarks(backends);
    for (const b of backends) { applyToolHints(b.toolHints); applySubagentTools(b.subagentTools); }
    onBackends(backends);
  }

  async function loadBackends(early = null) {
    if (backends.length) return backends;
    const list = early ?? await fetchBackends().catch(() => []);
    receiveBackends(Array.isArray(list) ? list : []);
    return backends;
  }

  /**
   * エージェントの一覧を取り直す（設定 › 委譲の候補の面を開くたび）。最初の 1 回だけ取る loadBackends だと、
   * 後から入れた・直ったエージェントが次に画面を開き直すまで出てこない。
   * 失敗・空は今の一覧のまま（読めなかったことで候補を消さない）。顔ぶれ（id）が変わらなければ何も起こさない
   * replace: ホストの本物の答えで必ず置き換える（顔ぶれが同じでも）。止まっているクラウドが返した仮の一覧
   * （web/stopped-cloud-read.mjs の agents.list）を、起きたホストの答えに替えるときに使う
   */
  async function reloadBackends({ replace = false } = {}) {
    const list = await fetchBackends().catch(() => null);
    if (!Array.isArray(list) || !list.length) return backends;
    const signature = rows => JSON.stringify(rows.map(b => b.id));
    if (replace || signature(list) !== signature(backends)) receiveBackends(list);
    return backends;
  }

  function subscribeBrands(listener) {
    brandListeners.add(listener);
    return () => brandListeners.delete(listener);
  }

  function peekVocab(backend, account = '', cwd = '', hostId = '') {
    return vocabRequests.peek(vocabCache(backend, account, cwd, hostId)) ?? null;
  }

  function cachedVocabFor(backend, account = '', { exact = false } = {}) {
    return backend ? vocabRequests.find(backend, account ?? '', exact) : null;
  }
  async function loadVocab(id, account = '', cwd = '', hostId = '') {
    return id ? vocabRequests.get(vocabCache(id, account, cwd, hostId)) : { modes: {}, models: {} };
  }

  /**
   * 語彙を裏で取り直す（モデルの面を開いたとき）。codex のモデルは更新や入れ替えで変わる。
   * 届くまでは取得済みの一覧を出す。空（失敗）なら取得済みの方を残す
   */
  function revalidateVocab(id, account = '', cwd = '', hostId = '') {
    if (!id) return;
    const key = vocabCache(id, account, cwd, hostId);
    const before = JSON.stringify(vocabRequests.peek(key));
    sessionStore.refreshVocab(id, account, cwd, hostId).then((v) => {
      const current = JSON.stringify(vocabRequests.peek(key));
      if (before === current || current !== JSON.stringify(v)) return;
      effortsLoader.invalidate(selection => selection.backend === id);
      sessionStore.invalidateHeader();
      syncTopbar().catch(() => {});
    }).catch(() => {});
  }

  /** ログイン・ログアウトの後。使えるモデルはアカウントで変わるので、そのエージェントの覚えた語彙を捨てて描き直す */
  function forgetVocab(id) {
    sessionStore.invalidateVocab(id);
    if (!id || id === getComposerBackend()) {
      sessionStore.invalidateHeader();
      syncTopbar().catch(() => {});
    }
  }

  /** 最近使った作業ディレクトリ。いつ使ったかを添える */
  /** 最近の作業場所。rows は、ほかのホストに作る・書くときのそのホストの会話の行（別の PC のパスを混ぜない） */
  function cwdOptions(rows = sessions()) {
    const seen = new Map();
    for (const s of rows) {
      if (!s.place) continue;
      if (!seen.has(s.place) || (s.lastModified ?? 0) > seen.get(s.place)) seen.set(s.place, s.lastModified ?? 0);
    }
    return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([d, t]) => ({ value: d, hint: relTime(t), time: t }));
  }

  return {
    backends: () => backends,
    retiredHere, activeBackendId, capsOf, subagentToolsOf, labelOf, backendLabels, loadBackends, reloadBackends,
    subscribeBrands, cachedVocabFor, peekVocab, loadVocab, revalidateVocab, forgetVocab, cwdOptions,
  };
}
