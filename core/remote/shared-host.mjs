// 共有ホスト（ワークスペースのメンバーがオーナーの PC を使う）の受け入れと、外されたときの受け口。
//
// 受け入れ（docs/specs/remote-relay.md「共有ホスト」）:
//   ・宣言が ON のとき、ホストは登録（PUT /v1/hosts/{hostId}）と host の券（POST /v1/tickets）に capabilities.sharedHost: true を毎回載せる
//     （SHARED_HOST_DECLARED。今は OFF）。載せない・古いホストは Plus が非オーナーを通さない（updateRequired）
//   ・非オーナーの受け入れの券は、組織ワークスペースの券（deviceKind:'browser'・workspaceKind:'organization'）で、
//     uid がこのホストのアカウントと違うもの。Plus が会員であること・ホストが共有されていることを確かめて出す
//   ・非オーナーの接続は常に 'conversation' の範囲（browserAccess）。そのワークスペースの会話だけを使える
//   ・非オーナーの端末は via:'plus'・shared:true・hostUid（ホストのアカウントの uid）で台帳に残る。オーナーが画面で見て取り消せる
//
// 外されたとき:
//   ・GET /v1/hosts の workspaces（共有先）から消えたワークスペースを見つけたら、そのワークスペースのメンバーが始めた
//     動いているターンだけを止める（中断の理由 hostRemoved。会話に「ホストが外されたため止まりました」が残る）
//   ・始めた人はターンごとに持つ（送信待ちの項目・委譲の子・子の完了で起きる依頼元のターンへ引き継ぐ）。オーナーが始めた・分からないターンは止めない
//   ・非オーナーが入っていないワークスペースの会話を名指したときの断りは core/ops/workspace-scope.mjs の firstOutsideSession

/**
 * 共有ホストの宣言と受け入れのスイッチ（ここ 1 か所）。false の間、ホストは Plus へ capabilities.sharedHost を送らず、
 * plus-link.mjs の受け入れでもメンバーの券を account で断る（試験は sharedHost: true / SHARED_HOST_CAPABILITIES_ON を渡して ON で走らせる）。
 * メンバーのターンにオーナーのどこまでの権限を渡すか（B1）が決まるまで OFF のままにする（docs/specs/remote-relay.md「共有ホスト」）
 */
export const SHARED_HOST_DECLARED = false;

/**
 * 試験専用の口: 実サーバー統合試験が共有ホストの受け入れを ON にしてよいか。
 * PLEIAD_TEST_SHARED_HOST=1 に加えて、クラウドの PC（PLEIAD_KIND が設定済み）ではなく、今有効なバックエンドが fake だけのときに限る
 * @param {{ flag?: string, kind?: string, backendIds?: string[] }} p flag: PLEIAD_TEST_SHARED_HOST・kind: 起動時の PLEIAD_KIND・backendIds: listBackends() の id
 */
export function testSharedHostAllowed({ flag, kind, backendIds } = {}) {
  const ids = Array.isArray(backendIds) ? backendIds : [];
  return flag === '1' && !kind && ids.length > 0 && ids.every(id => id === 'fake');
}

/** 宣言が ON のときに載せる中身 */
export const SHARED_HOST_CAPABILITIES_ON = Object.freeze({ sharedHost: true });

/** 登録と host の券に載せる宣言。スイッチが OFF なら空（載せない） */
export const SHARED_HOST_CAPABILITIES = SHARED_HOST_DECLARED ? SHARED_HOST_CAPABILITIES_ON : Object.freeze({});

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
 * 動いているターンの「始めた人」の台帳。ターンの鍵（会話の id）→ { uid, workspace }（メンバーが始めたものだけ）。
 * ターンが始まるとき start(鍵, 始めた人) で載せる（メンバーが始めたものだけ。オーナー・不明は載せない＝止めない）、
 * ターンが終わったら clear(鍵)。ホストが外されたら takeFor(外されたワークスペース) で該当の鍵を取り出す。
 * 始めた人は送信待ちの項目の args（actorUid・actorWorkspace。サーバーだけが入れる）か、委譲の子の依頼元の記録から来る
 */
export function createSharedTurnLedger() {
  const starters = new Map();
  return {
    start(turnKey, starter) {
      if (typeof turnKey !== 'string' || !turnKey) return;
      const uid = typeof starter?.uid === 'string' ? starter.uid : '';
      const workspace = typeof starter?.workspace === 'string' ? starter.workspace.toLowerCase() : '';
      if (uid && workspace) starters.set(turnKey, { uid, workspace });
      else starters.delete(turnKey);
    },
    clear(turnKey) { starters.delete(turnKey); },
    /** 動いているターンの始めた人（無ければ null） */
    get(turnKey) { return starters.get(turnKey) ?? null; },
    /** 外されたワークスペースのメンバーが始めたターンの鍵を取り出す（取り出したものは記録から消す） */
    takeFor(workspaceIds) {
      const gone = workspaceIds instanceof Set ? workspaceIds : new Set(workspaceIds ?? []);
      const out = [];
      for (const [id, s] of starters) if (gone.has(s.workspace)) { out.push(id); starters.delete(id); }
      return out;
    },
    size: () => starters.size,
  };
}

/**
 * メンバーの接続の送信・再開の args に載せる「始めた人」（サーバーだけが作る。画面・WS の入力は読まない）。
 * actorUid は課金の宛て先（Plus の turnBilling）と台帳の始めた人の両方に使う同じ項目。オーナーの接続（印の無い接続）は null
 */
export function actorOf(scope) {
  if (!isNonOwnerScope(scope) || typeof scope?.uid !== 'string' || !scope.uid) return null;
  const ws = typeof scope.tenantId === 'string' ? scope.tenantId.toLowerCase() : '';
  return ws ? { actorUid: scope.uid, actorWorkspace: ws } : null;
}

/** args から始めた人を読む（無ければ null） */
export function actorFromArgs(args) {
  const uid = args?.actorUid;
  const workspace = args?.actorWorkspace;
  return typeof uid === 'string' && uid && typeof workspace === 'string' && workspace
    ? { uid, workspace: workspace.toLowerCase() } : null;
}

/** 始めた人（{ uid, workspace } または { actorUid, actorWorkspace }）をターンの args に載せる形へ。オーナー（null 等）は空 */
export function actorArgs(starter) {
  const uid = typeof starter?.uid === 'string' ? starter.uid : typeof starter?.actorUid === 'string' ? starter.actorUid : '';
  const workspace = typeof starter?.workspace === 'string' ? starter.workspace.toLowerCase()
    : typeof starter?.actorWorkspace === 'string' ? starter.actorWorkspace.toLowerCase() : '';
  return uid && workspace ? { actorUid: uid, actorWorkspace: workspace } : {};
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
