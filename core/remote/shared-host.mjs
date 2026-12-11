// 共有ホスト（ワークスペースのメンバーがオーナーの PC を使う）の受け入れと、外されたときの受け口。
//
// 受け入れ（docs/specs/remote-relay.md「共有ホスト」）:
//   ・宣言が ON のとき、ホストは登録（PUT /v1/hosts/{hostId}）と host の券（POST /v1/tickets）に capabilities.sharedHost: true を毎回載せる
//     （SHARED_HOST_DECLARED。今は OFF）。載せない・古いホストは Plus が非オーナーを通さない（updateRequired）
//   ・非オーナーの受け入れの券は、組織ワークスペースの券（deviceKind:'browser'・workspaceKind:'organization'）で、
//     uid がこのホストのアカウントと違うもの。Plus が会員であること・ホストが共有されていることを確かめて出す
//   ・非オーナーの接続は常に 'conversation' の範囲（browserAccess）。そのワークスペースの会話だけを使える
//   ・非オーナーの端末は via:'plus'・shared:true・hostUid（ホストのアカウントの uid）で台帳に残る。オーナーが画面で見て取り消せる
//   ・組織のクラウドのホスト（plus-link.mjs に cloud { tenantId, generation } を渡したもの）は、PC の券ではなく
//     Plus がクラウドの共有として出した券（cloudSharedTicket: cloudShared:true・workspaceRole なし・その組織・今の世代）だけを受ける。
//     PC は逆にクラウドの共有の券を受けない（sharedBrowserTicket）
//
// 外されたとき:
//   ・GET /v1/hosts の workspaces（共有先）から消えたワークスペースを見つけたら、そのワークスペースのメンバーが始めた
//     動いているターンだけを止める（中断の理由 hostRemoved。会話に「ホストが外されたため止まりました」が残る）
//   ・始めた人はターンごとに持つ（送信待ちの項目・委譲の子・子の完了で起きる依頼元のターンへ引き継ぐ）。オーナーが始めた・分からないターンは止めない
//   ・非オーナーが入っていないワークスペースの会話を名指したときの断りは core/ops/workspace-scope.mjs の firstOutsideSession
//   ・クラウドのホストには GET /v1/hosts の共有先が無いので、上の見直しは走らない。外された人は、受け入れの券（60 秒）が切れたあと
//     Plus が券を出さないこと・Plus の中継が非オーナーの接続を閉じることで入れなくなる。動いているターンはここでは止めない
//     （モデルの券に actorUid を載せるので、止めるのは Plus がモデルの券を出すときの確かめに任せる）

import { isActorProofRef } from '../plus/actor-proofs.mjs';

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
 * 受け入れの券が PC の非オーナーのブラウザーの券として読めるか。クラウドのホストの印（cloudGeneration・cloudShared）・役割（workspaceRole）の付いた券は、
 * PC の非オーナー（uid が違う）では受けない（その広げ方はホストが自分の身元を確かめたオーナー・管理者だけ）
 */
export function sharedBrowserTicket(p) {
  return Boolean(p) && p.deviceKind === 'browser' && p.workspaceKind === 'organization' &&
    p.cloudGeneration === undefined && p.cloudShared === undefined && p.workspaceRole === undefined;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * 受け入れの券が、組織のクラウドのホストの非オーナー（共有のメンバー）の券として読めるか。Plus がクラウドの共有として出す券の形:
 * deviceKind:'browser'・workspaceKind:'organization'・cloudShared:true・workspaceRole なし・tenantId がホストの組織・
 * cloudGeneration がホストの今の世代。cloud はホストが起動時に持つ自分の身元 { tenantId, generation }（無ければ受けない）。
 * 組織は小文字で比べる。役割の付いた券（オーナー・管理者の広げ方）と別の組織・別の世代の券は受けない
 * @param {object} p 確かめ済みの受け入れの券の中身
 * @param {{ tenantId: string, generation: number } | null} cloud
 */
export function cloudSharedTicket(p, cloud) {
  return Boolean(p && cloud) && p.deviceKind === 'browser' && p.workspaceKind === 'organization' &&
    p.cloudShared === true && p.workspaceRole === undefined &&
    typeof cloud.tenantId === 'string' && UUID.test(cloud.tenantId) &&
    typeof p.tenantId === 'string' && p.tenantId.toLowerCase() === cloud.tenantId.toLowerCase() &&
    Number.isInteger(cloud.generation) && cloud.generation >= 0 && p.cloudGeneration === cloud.generation;
}

/** この端末の記録が、今のホストのアカウント（uid）のものか。共有ホストで来たメンバーの端末は hostUid で結ぶ */
export function plusDeviceBelongsTo(d, uid) {
  if (!d || d.via !== 'plus' || !uid) return false;
  return d.plusUid === uid || (d.shared === true && d.hostUid === uid);
}

/** 非オーナーの接続か（ホストのアカウントと別の uid で入った接続）。印の無い接続は今までどおりオーナー扱い */
export const isNonOwnerScope = (scope) => scope?.owner === false;

/**
 * 接続へ送る前の知らせの中身。通知の件数（notificationsChanged の unread・waiting）はホスト全体の数で、持ち主の PC の話なので、
 * 非オーナー（共有ホストのメンバー）の画面へは、その人宛て（recipientUid）の数に差し替える（第 2 段 B1-5）。
 * countsFor(uid) が無い・読めない・uid が無いときは 0（画面は件数の欄を必須とするので、欄は残す）。ほかの知らせ・オーナーはそのまま
 */
export function eventForScope(event, scope, { countsFor } = {}) {
  if (event?.type !== 'notificationsChanged' || !isNonOwnerScope(scope)) return event;
  let own = null;
  if (typeof scope.uid === 'string' && scope.uid && typeof countsFor === 'function') {
    try { own = countsFor(scope.uid); } catch { own = null; }
  }
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return { ...event, unread: n(own?.unread), waiting: n(own?.waiting) };
}

/**
 * 動いているターンの「始めた人」の台帳。ターンの鍵（会話の id）→ { uid, workspace }（メンバーが始めたものだけ）。
 * ターンが始まるとき start(鍵, 始めた人) で載せる（メンバーが始めたものだけ。オーナー・不明は載せない＝止めない）、
 * ターンが終わったら clear(鍵)。ホストが外されたら takeFor(外されたワークスペース) で該当の鍵を取り出す。
 * 始めた人は送信待ちの項目の args（actorUid・actorWorkspace。サーバーだけが入れる）か、委譲の子の依頼元の記録から来る
 */
export function createSharedTurnLedger({ now = Date.now } = {}) {
  const starters = new Map();
  const removed = new Set();
  const shared = new Set();
  let syncedAt = -Infinity;   // 共有先の一覧を最後に読めた時刻（この起動の中で一度も読めていなければ -Infinity）
  const norm = id => (typeof id === 'string' ? id.toLowerCase() : '');
  return {
    start(turnKey, starter) {
      if (typeof turnKey !== 'string' || !turnKey) return;
      const uid = typeof starter?.uid === 'string' ? starter.uid : '';
      const workspace = norm(starter?.workspace);
      // 証の札も持つ（judge・音声など、ターンの間の券も始めた人の送った時点の証で取る）
      if (uid && workspace) starters.set(turnKey, { uid, workspace, ...(isActorProofRef(starter?.proofRef) ? { proofRef: starter.proofRef } : {}) });
      else starters.delete(turnKey);
    },
    clear(turnKey) { starters.delete(turnKey); },
    /** 動いているターンの始めた人（無ければ null） */
    get(turnKey) { return starters.get(turnKey) ?? null; },
    /** 外されたワークスペースを覚える（ターンの開始・送信待ち・WS 命令の拒否に使う） */
    markRemoved(workspaceIds) {
      for (const raw of workspaceIds ?? []) {
        const ws = norm(raw);
        if (!ws) continue;
        removed.add(ws);
        shared.delete(ws);
      }
    },
    /** 今の共有先の一覧を反映する。共有先に戻ったワークスペースは「外された」から外す */
    syncShared(workspaceIds) {
      syncedAt = now();
      shared.clear();
      for (const raw of workspaceIds ?? []) {
        const ws = norm(raw);
        if (!ws) continue;
        shared.add(ws);
        removed.delete(ws);
      }
    },
    /** 外されたワークスペースか */
    isRemoved(workspaceId) { const ws = norm(workspaceId); return Boolean(ws && removed.has(ws)); },
    /** 今共有している組織ワークスペースか */
    isShared(workspaceId) { const ws = norm(workspaceId); return Boolean(ws && shared.has(ws)); },
    /**
     * 共有中と maxAgeMs より新しい一覧で確かめてあるか（外された知らせはすぐ効く）。
     * 偽なら確かめ直してから決める（共有していない・古い・一度も読めていないもの）
     */
    isSharedFresh(workspaceId, maxAgeMs) {
      const ws = norm(workspaceId);
      return Boolean(ws && shared.has(ws) && !removed.has(ws) && now() - syncedAt < maxAgeMs);
    },
    /** 外されたワークスペースのメンバーが始めたターンの鍵を取り出す（取り出したものは記録から消す） */
    takeFor(workspaceIds) {
      const gone = new Set([...(workspaceIds ?? [])].map(norm).filter(Boolean));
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
  if (!ws) return null;
  // その接続の今の証の札（plus-link が hello・取り直しで入れる）。送った時点の札をターンに結び付ける（B1-3）
  const ref = scope.actorProof?.ref;
  return { actorUid: scope.uid, actorWorkspace: ws, ...(isActorProofRef(ref) ? { actorProofRef: ref } : {}) };
}

/** args から始めた人を読む（無ければ null）。結び付いた証の札があれば proofRef に */
export function actorFromArgs(args) {
  const uid = args?.actorUid;
  const workspace = args?.actorWorkspace;
  return typeof uid === 'string' && uid && typeof workspace === 'string' && workspace
    ? { uid, workspace: workspace.toLowerCase(), ...(isActorProofRef(args.actorProofRef) ? { proofRef: args.actorProofRef } : {}) } : null;
}

/**
 * 始めた人（{ uid, workspace, proofRef? } または { actorUid, actorWorkspace, actorProofRef? }）をターンの args に載せる形へ。オーナー（null 等）は空。
 * 証の札も一緒に運ぶ（続きのターンが、始めた人の送った時点の証で券を取る。札の無いメンバーのターンは券が取れず止まる）
 */
export function actorArgs(starter) {
  const uid = typeof starter?.uid === 'string' ? starter.uid : typeof starter?.actorUid === 'string' ? starter.actorUid : '';
  const workspace = typeof starter?.workspace === 'string' ? starter.workspace.toLowerCase()
    : typeof starter?.actorWorkspace === 'string' ? starter.actorWorkspace.toLowerCase() : '';
  const ref = isActorProofRef(starter?.proofRef) ? starter.proofRef : isActorProofRef(starter?.actorProofRef) ? starter.actorProofRef : null;
  return uid && workspace ? { actorUid: uid, actorWorkspace: workspace, ...(ref ? { actorProofRef: ref } : {}) } : {};
}

/** 2 つの「始めた人」が同じか（両方オーナー（null）なら true。メンバーは uid と workspace が一致するときだけ true） */
export function sameActor(a, b) {
  const au = typeof a?.uid === 'string' && a.uid ? a.uid : typeof a?.actorUid === 'string' && a.actorUid ? a.actorUid : null;
  const aw = (typeof a?.workspace === 'string' && a.workspace ? a.workspace : typeof a?.actorWorkspace === 'string' && a.actorWorkspace ? a.actorWorkspace : null)?.toLowerCase() ?? null;
  const bu = typeof b?.uid === 'string' && b.uid ? b.uid : typeof b?.actorUid === 'string' && b.actorUid ? b.actorUid : null;
  const bw = (typeof b?.workspace === 'string' && b.workspace ? b.workspace : typeof b?.actorWorkspace === 'string' && b.actorWorkspace ? b.actorWorkspace : null)?.toLowerCase() ?? null;
  if (!au && !bu) return true;
  return Boolean(au && bu && au === bu && aw && bw && aw === bw);
}

/**
 * 裏のジョブ（pleiad_shell の start・裏に移った run）を始めたターンの払い手の控え（B1-3）。会話の id とジョブの id → { uid, workspace } か null（オーナー）。
 * 終わりの知らせのターンは、始めたターンの払い手で動かす（その間に別の人のターンがあっても付け替えない）。
 * remember は走っているターンがあるときだけ呼ぶ。take は取り出して消す。控えが無い（サーバーを入れ替えて引き取ったジョブなど）ときは undefined
 * （呼び手は会話の最後の払い手に戻す。null はオーナーと分かっている印なので区別する）
 */
export function createJobActors() {
  const starters = new Map();
  const keyOf = (sessionId, jobId) => `${sessionId}\n${jobId}`;
  return {
    remember(sessionId, jobId, starter) {
      if (typeof sessionId === 'string' && sessionId && typeof jobId === 'string' && jobId) starters.set(keyOf(sessionId, jobId), actorFromArgs(actorArgs(starter)));
    },
    take(sessionId, jobId) {
      const key = keyOf(sessionId, jobId);
      if (!starters.has(key)) return undefined;
      const starter = starters.get(key);
      starters.delete(key);
      return starter;
    },
    get size() { return starters.size; },
  };
}

/**
 * まとめて届ける完了通知の「始めた人」（G4）。
 * agent-tasks.mjs が始めた人ごとに分けて渡す前提だが、万が一混ざった場合も持ち主（null）の力にせず最初のメンバーを返す。
 * 全部が持ち主（actor なし）のときだけ null。
 */
export function sharedWakeActor(tasks) {
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const a = actorFromArgs(task?.actor ? actorArgs(task.actor) : null);
    if (a) return a;
  }
  return null;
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
 * @param {() => boolean} [o.hasPending] 動いているターン以外に見直しを続ける理由（送信待ちのメンバー項目・開いているメンバー WS）
 * @param {() => unknown} o.recheck 台帳の見直し（plusHost.recheck）
 * @param {number} [o.intervalMs]
 * @param {() => number} [o.now]
 */
export function createSharedRecheck({ ledger, hasPending = () => false, recheck, intervalMs = SHARED_RECHECK_MS, now = Date.now }) {
  let timer = null;
  let last = -Infinity;
  const activeWork = () => ledger.size() > 0 || Boolean(hasPending());
  const run = () => { last = now(); try { void Promise.resolve(recheck()).catch(() => {}); } catch { /* 見直しの失敗は次の間隔で */ } };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const tick = () => { if (!activeWork()) return stop(); run(); };
  return {
    /** 非オーナーが会話を始めた・送信待ちを積んだ・接続したとき。動く仕事がある間だけ、間隔ごとに見直す */
    watch() {
      if (timer || !activeWork()) return;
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
 * ホストが外されたワークスペースの、非オーナーの接続を閉じ、送信待ちの項目を保留にし、今動いている会話を止める。オーナーの会話は止めない。
 * @param {object} o
 * @param {ReturnType<typeof createSharedTurnLedger>} o.ledger
 * @param {Iterable<string>} o.removed 外されたワークスペースの tenantId
 * @param {(sessionId: string) => boolean} o.running 今動いているターンがあるか
 * @param {(o: { sessionId: string, reason: string }) => Promise<unknown>} o.abort 内部の中断（理由は hostRemoved）
 * @param {(gone: Set<string>) => Promise<unknown>} [o.pauseQueued] 外されたワークスペースの送信待ち項目を保留にする（actorUid は外さない）
 * @param {(gone: Set<string>) => unknown} [o.closeConnections] 外されたワークスペースのメンバー接続を 4401 account で閉じる
 * @returns {Promise<string[]>} 止めた会話の id
 */
export async function stopRemovedSharedTurns({ ledger, removed, running, abort, pauseQueued = null, closeConnections = null }) {
  const gone = new Set([...removed].map((id) => String(id).toLowerCase()).filter(Boolean));
  ledger.markRemoved?.(gone);
  if (closeConnections) await closeConnections(gone);
  if (pauseQueued) await pauseQueued(gone);
  const stopped = [];
  for (const sessionId of ledger.takeFor(gone)) {
    if (!running(sessionId)) continue;
    await abort({ sessionId, reason: HOST_REMOVED_REASON });
    stopped.push(sessionId);
  }
  return stopped;
}
