// スレッドの入力欄の「子にも許可」: 会話ごとの読み込み結果の入れ物と、画面の状態の組み立て（DOM を持たない。試験は tests/unit/thread-child-hosts.mjs）。
// 取りに行くのは描画の外だけ: ポップを開いたとき・スレッドを読み終えたとき・知らせ（channelThread）を受けたとき。
// 組み立て（childHostsView）は入れ物を読むだけで、描画のたびに取得を始めない（描画 → 取得 → 描き直し → 取得 の連鎖を作らない）。
import { t } from '../i18n.mjs';
import { ownHostIdOrNull } from '../host-ref.mjs';

/**
 * 入れ物。entry は { status: 'loading' | 'loaded' | 'error', hosts, seq }。
 * hosts: 一覧（配列）・null（一覧未設定 = 制限なし）・undefined（まだ分からない）。
 * error のとき hosts は持たない（強制の取り直しが失敗したのに、前の一覧を最新のように見せない）
 */
export function createChildHostsCache({ invoke, onChange = () => {} }) {
  const entries = new Map();
  let seq = 0;

  /** 取りに行く。force でなければ、取得中・取得済みの会話は何もしない（error は取り直す） */
  function ensure(sessionId, { force = false } = {}) {
    if (!sessionId || typeof invoke !== 'function') return;
    const current = entries.get(sessionId);
    if (!force && current && (current.status === 'loading' || current.status === 'loaded')) return;
    const mine = ++seq;
    // 取り直しの間は前の一覧を見せてよい（loading）。失敗したら捨てる
    entries.set(sessionId, { status: 'loading', hosts: current?.status === 'error' ? undefined : current?.hosts, seq: mine });
    let request;
    try { request = Promise.resolve(invoke('sessions.childHosts', { sessionId })); } catch (err) { request = Promise.reject(err); }
    request.then((got) => {
      if (entries.get(sessionId)?.seq !== mine) return;
      entries.set(sessionId, { status: 'loaded', hosts: Array.isArray(got?.hosts) ? got.hosts : null, seq: mine });
      onChange(sessionId);
    }, () => {
      if (entries.get(sessionId)?.seq !== mine) return;
      entries.set(sessionId, { status: 'error', hosts: undefined, seq: mine });
      onChange(sessionId);
    });
  }

  /** 保存の結果を、取り直さずにそのまま入れる */
  function store(sessionId, hosts) {
    entries.set(sessionId, { status: 'loaded', hosts: Array.isArray(hosts) ? hosts : null, seq: ++seq });
  }

  return { ensure, store, get: (sessionId) => entries.get(sessionId), clear: () => entries.clear() };
}

/**
 * 「子にも許可」の画面の状態（入れ物を読むだけ。取得は始めない）。
 * 会話が無い新しいスレッドは未選択なら []（0 台）。既存の会話は入れ物の結果を使い、一覧が無い（null）ときは全ホストに展開せず「子への制限なし」で表示する。
 * 読めなかった（error）ときは、前の一覧があっても出さず、読めなかった旨を出して触れなくする
 */
export function childHostsView({ cache, session, savedHosts, hosts, hasThread }) {
  const mainHostId = hosts[0]?.id ?? ownHostIdOrNull();
  const noOtherHosts = hosts.length < 2 || !hasThread;
  if (!session?.sessionId) {
    return {
      childHostIds: Array.isArray(savedHosts) ? savedHosts.filter((id) => id !== mainHostId) : [],
      childDisabled: noOtherHosts,
    };
  }
  const entry = cache.get(session.sessionId);
  if (entry?.status === 'error') {
    return {
      childHostIds: [],
      childDisabled: true,
      summaryNote: t('ui:composer.place.childLoadFailedSummary'),
      explanation: t('ui:composer.place.childLoadFailed'),
    };
  }
  if (entry?.hosts === null) {
    return {
      childHostIds: [],
      childDisabled: noOtherHosts,
      summaryNote: t('ui:composer.place.childUnrestricted'),
      explanation: t('ui:composer.place.childUnrestrictedNote'),
    };
  }
  if (Array.isArray(entry?.hosts)) {
    return {
      childHostIds: entry.hosts.filter((id) => id !== mainHostId),
      childDisabled: noOtherHosts,
    };
  }
  return {
    childHostIds: [],
    childDisabled: true,
    summaryNote: t('ui:composer.place.childLoadingSummary'),
    explanation: t('ui:composer.place.childLoading'),
  };
}
