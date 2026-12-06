// 共有ホスト（ワークスペースのメンバーがオーナーの PC を使う）の受け入れと、外されたときの受け口。
//
// 受け入れ（docs/specs/remote-relay.md「共有ホスト」）:
//   ・ホストは登録（PUT /v1/hosts/{hostId}）と host の券（POST /v1/tickets）に capabilities.sharedHost: true を毎回載せる。
//     載せない・古いホストは Plus が非オーナーを通さない（updateRequired）
//   ・非オーナーの受け入れの券は、組織ワークスペースの券（deviceKind:'browser'・workspaceKind:'organization'）で、
//     uid がこのホストのアカウントと違うもの。Plus が会員であること・ホストが共有されていることを確かめて出す
//   ・非オーナーの接続は常に 'conversation' の範囲（browserAccess）。そのワークスペースの会話だけを使える
//   ・非オーナーの端末は via:'plus'・shared:true・hostUid（ホストのアカウントの uid）で台帳に残る。オーナーが画面で見て取り消せる
//
// 外されたとき:
//   ・GET /v1/hosts の workspaces（共有先）から消えたワークスペースを見つけたら、そのワークスペースの非オーナーが始めた
//     動いている会話だけを止める（中断の理由 hostRemoved。会話に「ホストが外されたため止まりました」が残る）
//   ・オーナーが始めた・始めた人が分からない会話は止めない
//   ・非オーナーが入っていないワークスペースの会話を名指したときの断りは core/ops/workspace-scope.mjs の firstOutsideSession

/** 登録と host の券に載せる宣言 */
export const SHARED_HOST_CAPABILITIES = Object.freeze({ sharedHost: true });

/**
 * 共有ホストで受け入れるメンバーの端末の上限（このホストの合計）。オーナー自身の台数の上限（limits.devicesPerHost）とは別に数える。
 * 組織の人数が増えてもオーナーの PC が受ける端末を際限なく増やさないための安全弁で、1 時間の申し込みの数の上限（admitLimit）も同じに掛かる
 */
export const SHARED_DEVICES_PER_HOST = 100;

/** 中断の理由（内部だけ。画面の中断コマンドからは渡せない） */
export const HOST_REMOVED_REASON = 'hostRemoved';

/** GET /v1/hosts の自分の行から、共有している組織ワークスペースの tenantId の集まり */
export function sharedWorkspaceIds(host) {
  const out = new Set();
  for (const w of Array.isArray(host?.workspaces) ? host.workspaces : []) {
    if (w && typeof w.tenantId === 'string' && w.tenantId && w.kind === 'organization' && w.shared === true) out.add(w.tenantId.toLowerCase());
  }
  return out;
}

/**
 * 受け入れの券が非オーナーのブラウザーの券として読めるか。クラウドのホストの印（cloudGeneration）・役割（workspaceRole）の付いた券は、
 * 非オーナー（uid が違う）では受けない（その広げ方はホストが自分の身元を確かめたオーナー・管理者だけ）
 */
export function sharedBrowserTicket(p) {
  return Boolean(p) && p.deviceKind === 'browser' && p.workspaceKind === 'organization' &&
    p.cloudGeneration === undefined && p.workspaceRole === undefined;
}

/** この端末の記録が、今のホストのアカウント（uid）のものか。共有ホストで来たメンバーの端末は hostUid で結ぶ */
export function plusDeviceBelongsTo(d, uid) {
  if (!d || d.via !== 'plus' || !uid) return false;
  return d.plusUid === uid || (d.shared === true && d.hostUid === uid);
}

/** 非オーナーの接続か（ホストのアカウントと別の uid で入った接続）。印の無い接続は今までどおりオーナー扱い */
export const isNonOwnerScope = (scope) => scope?.owner === false;

/**
 * 非オーナーが始めた会話の記録。sessionId → ワークスペースの鍵。
 * 非オーナーが送る・再開するたびに note(id, 鍵)、オーナーが送る・再開するときは note(id, null)（消す）、
 * ターンが終わったら clear(id)。ホストが外されたら takeFor(外されたワークスペース) で該当を取り出す
 */
export function createSharedTurnLedger() {
  const starters = new Map();
  return {
    note(sessionId, workspaceKey) {
      if (typeof sessionId !== 'string' || !sessionId) return;
      if (typeof workspaceKey === 'string' && workspaceKey) starters.set(sessionId, workspaceKey.toLowerCase());
      else starters.delete(sessionId);
    },
    clear(sessionId) { starters.delete(sessionId); },
    /** 外されたワークスペースの会話の id を取り出す（取り出したものは記録から消す） */
    takeFor(workspaceIds) {
      const gone = workspaceIds instanceof Set ? workspaceIds : new Set(workspaceIds ?? []);
      const out = [];
      for (const [id, key] of starters) if (gone.has(key)) { out.push(id); starters.delete(id); }
      return out;
    },
    size: () => starters.size,
  };
}

/**
 * 非オーナーが始めた会話がある間と、非オーナーの接続が切れたときに、ホストの登録（共有先）を見直す。
 * 外されたことは GET /v1/hosts の workspaces の差分で分かる（通知は無い）。30 分ごとの見直し（core/plus/hosts.mjs）だけだと、
 * 非オーナーが画面を閉じたあとに動き続けるターンが最大 30 分残るので、そのときだけ短い間隔で見る（動く会話が無ければ見ない）。
 * 非オーナーの接続が切れる理由に Plus が外した（4401 'account'）があるので、切れたときにも 1 回見る（間隔の中では重ねない）
 */
export const SHARED_RECHECK_MS = 60_000;

/**
 * @param {object} o
 * @param {ReturnType<typeof createSharedTurnLedger>} o.ledger
 * @param {() => unknown} o.recheck 台帳の見直し（plusHost.recheck）
 * @param {number} [o.intervalMs]
 * @param {() => number} [o.now]
 */
export function createSharedRecheck({ ledger, recheck, intervalMs = SHARED_RECHECK_MS, now = Date.now }) {
  let timer = null;
  let last = -Infinity;
  const run = () => { last = now(); try { void Promise.resolve(recheck()).catch(() => {}); } catch { /* 見直しの失敗は次の間隔で */ } };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const tick = () => { if (!ledger.size()) return stop(); run(); };
  return {
    /** 非オーナーが会話を始めたとき。動く会話がある間だけ、間隔ごとに見直す */
    watch() {
      if (timer || !ledger.size()) return;
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    /** 非オーナーの接続が切れたとき。間隔の中なら見直さない */
    nudge() { if (now() - last >= intervalMs) run(); },
    stop,
    active: () => timer !== null,
  };
}

/**
 * ホストが外されたワークスペースの、非オーナーが始めて今動いている会話を止める。オーナーの会話は止めない。
 * @param {object} o
 * @param {ReturnType<typeof createSharedTurnLedger>} o.ledger
 * @param {Iterable<string>} o.removed 外されたワークスペースの tenantId
 * @param {(sessionId: string) => boolean} o.running 今動いているターンがあるか
 * @param {(o: { sessionId: string, reason: string }) => Promise<unknown>} o.abort 内部の中断（理由は hostRemoved）
 * @returns {Promise<string[]>} 止めた会話の id
 */
export async function stopRemovedSharedTurns({ ledger, removed, running, abort }) {
  const stopped = [];
  for (const sessionId of ledger.takeFor(new Set([...removed].map((id) => String(id).toLowerCase())))) {
    if (!running(sessionId)) continue;
    await abort({ sessionId, reason: HOST_REMOVED_REASON });
    stopped.push(sessionId);
  }
  return stopped;
}
