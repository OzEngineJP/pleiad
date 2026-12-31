// 端末（デスクトップ版）のローカルのサーバーの側: この PC の AI から、リモートのホストへ作業を任せる
// （docs/specs/host.md、docs/specs/remote-relay.md）。
//
//   parentPortRemoteAgent(port)   main との口。ホストへの依頼（request）・人の答え（answer）・経過の読み出し（view）・つなぎ直しの同期（sync）と、ホストの便りの受け取り
//   createRemoteDelegation(deps)  pleiad_delegate の host・ホストのタスクの写し（agent-tasks の host の行）の追跡と追いつき・中継された承認のカード
//
// 守り: 承認の答え（answer）は、画面（human）の resolvePermission の処理（core/server.mjs）が answerCard を呼んだときだけ作る。
// 経過の読み出し（view）は、画面（human）の操作 delegation.hostView（MCP・CLI には出さない）が view を呼んだときだけ作る。
// AI が呼べる道具（MCP の pleiad_delegate・pleiad_task_*）から answer・view を作る道は無い（taskCall は答えも読み出しも運ばない）。
import { modePosition } from './modes.mjs';
import { REMOTE_TASK_FIELDS } from './remote/agent-protocol.mjs';
import { instructionView } from '../web/task-instructions.mjs';
import { cleanAccountLabel, readRemoteTaskAccount } from '../web/task-account.mjs';

export const RESULT_PAGE_MAX = 20;   // 完了した結果の続きを読むページ数の上限（16,000 字 × 20）

// ---- main との口 ------------------------------------------------------------------------------------------------

/**
 * main への口（core/main-port.mjs）の上の口。port が無い（Electron でない）ときは null。
 * main が付け直す口（名前付きパイプ。port.resumable）では、main が居ない間（更新・切り替えの間）の扱いを持つ（docs/specs/desktop.md）:
 * ホストへの線は main のものなので居ない間は無く、依頼は待たせずに OFFLINE で失敗にし（ホストがオフラインのときの扱いに乗る）、ホストは全部オフライン扱いにする。
 * 戻ったときは、main が一覧と、つながっている線の ready を送り直す（desktop/remote-agent-bridge.cjs）ので、追いつき（catchUp）はそれで走る
 */
export function parentPortRemoteAgent(port, { timeoutMs = 70_000 } = {}) {
  if (!port) return null;
  const pending = new Map();
  let seq = 0;
  let hosts = [];
  const refreshing = new Map();
  const listeners = { event: new Set(), state: new Set(), hosts: new Set(), ready: new Set() };
  const fire = (kind, ...args) => { for (const fn of [...listeners[kind]]) { try { fn(...args); } catch { /* 聞き手の失敗で口は止めない */ } } };
  const offline = () => Object.assign(new Error('the host is not available (Pleiad is restarting)'), { code: 'OFFLINE' });
  // 一覧の更新（remote-agent-hosts）は状態の便りより遅れて届くので、状態の便りで先に今の状態を写す
  const setState = (kind, hostId, st) => {
    hosts = hosts.map(h => (h.hostId === hostId ? { ...h, state: st.state, allowed: st.allowed,
      ...(st.view !== undefined ? { view: st.view === true } : {}), ...(st.features !== undefined ? { features: st.features } : {}) } : h));
    fire(kind, hostId, st);
  };
  port.on('message', event => {
    const m = event?.data ?? event;
    switch (m?.type) {
      case 'remote-agent': {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) {
          if (p.action === 'hosts' && Array.isArray(m.hosts)) {
            hosts = m.hosts;
            fire('hosts', hosts);
          }
          p.resolve(m);
        } else p.reject(Object.assign(new Error(m.error || 'remote agent failed'), { code: m.code || 'ERROR' }));
        return;
      }
      case 'remote-agent-event': fire('event', m.hostId, m.event); return;
      case 'remote-agent-state': case 'remote-agent-ready':
        setState(m.type === 'remote-agent-ready' ? 'ready' : 'state', m.hostId, { state: m.state, allowed: m.allowed === true, view: m.view === true, features: m.features ?? null, hostName: m.hostName ?? '' });
        return;
      case 'remote-agent-hosts': hosts = Array.isArray(m.hosts) ? m.hosts : []; fire('hosts', hosts); return;
      default:
    }
  });
  if (port.resumable) {
    port.on('disconnect', () => {
      // 答えの待ちは、線ごと無くなった。OFFLINE で返す（ホストの線が切れたときと同じ）
      for (const [id, p] of [...pending]) { pending.delete(id); clearTimeout(p.timer); p.reject(offline()); }
      for (const h of hosts) if (h.state !== 'offline') setState('state', h.hostId, { state: 'offline', allowed: h.allowed === true, hostName: h.hostName ?? '' });
    });
  }
  const call = (action, payload = {}, { signal, timeoutMs: ms = timeoutMs } = {}) => new Promise((resolve, reject) => {
    if (port.resumable && port.connected === false) return reject(offline());
    const id = `ra${++seq}`;
    const timer = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error('the host did not answer'), { code: 'TIMEOUT' })); }, ms);
    timer.unref?.();
    const onAbort = () => {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      port.postMessage({ type: 'remote-agent', action: 'abort', target: id });
      reject(Object.assign(new Error('aborted'), { code: 'ABORTED' }));
    };
    pending.set(id, { action, resolve, reject, timer });
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
    if (port.postMessage({ type: 'remote-agent', id, action, ...payload }) === false) {
      pending.delete(id);
      clearTimeout(timer);
      reject(offline());
    }
  });
  const on = kind => fn => { listeners[kind].add(fn); return () => listeners[kind].delete(fn); };
  return {
    /** main が最後に知らせたホストの一覧 [{ hostId, name, hostName, state, allowed, view, pending }]。view はホストが経過の読み出しを知っているか、pending は線が張り直しの最中か */
    get hosts() { return hosts; },
    /** main との口が使えるか（更新の引き継ぎの間は false）。false の間のオフラインは、ホストの不通ではない */
    get connected() { return !port.resumable || port.connected !== false; },
    refresh: ({ timeoutMs: ms = timeoutMs } = {}) => {
      // 同じ上限の確認をまとめる。起動時の確認と委譲直前の確認はそれぞれの上限で待つ。
      if (!refreshing.has(ms)) {
        refreshing.set(ms, call('hosts', {}, { timeoutMs: ms })
          .then(() => hosts).finally(() => { refreshing.delete(ms); }));
      }
      return refreshing.get(ms);
    },
    /** 委譲の操作のどれか（ホストの答えの result で解決。失敗は code 付きの Error）。ms は main がホストの答えを待つ上限 */
    request: async (hostId, op, args, requester, { signal, timeoutMs: ms = 60_000 } = {}) =>
      (await call('request', { hostId, op, args, requester, timeoutMs: ms }, { signal, timeoutMs: ms + 10_000 })).result,
    /** 承認の中継への人の答え。{ ok, code? } */
    answer: async (hostId, relay) => (await call('answer', { hostId, relay }, { timeoutMs: 30_000 })).result,
    /** 任せた子の会話の経過の読み出し（ホストの viewed の result）。画面（human）の delegation.hostView からだけ呼ぶ */
    view: async (hostId, taskId, cursor = null) => (await call('view', { hostId, taskId, cursor }, { timeoutMs: 30_000 })).result,
    sync: async (hostId, taskIds) => (await call('sync', { hostId, taskIds }, { timeoutMs: 15_000 })).result === true,
    /** main が持つ AI の線の状態（読むだけ）。[{ hostId, via, link: { state, since, retryAt, running }, agent: { state, allowed, since } }] */
    lines: async ({ timeoutMs: ms = 3000 } = {}) => {
      const r = (await call('lines', {}, { timeoutMs: ms })).result;
      return Array.isArray(r) ? r : [];
    },
    onEvent: on('event'), onState: on('state'), onHosts: on('hosts'), onReady: on('ready'),
  };
}

// ---- 委譲の本体 -------------------------------------------------------------------------------------------------

const DELEGATE_KEYS = ['kind', 'task', 'title', 'backend', 'account', 'context', 'cwd', 'model', 'effort', 'difficulty', 'isolate'];
const FINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const ACTIVE = new Set(['queued', 'running', 'cancelling']);
// send の答えで先に知った指示の記録（early）の上限: 1 タスクの件数（ホストの読み出しが運ぶ件数
// core/remote/agent-view.mjs の VIEW_LIMITS.instructions と同じ）と、記録を持つタスクの件数（known と同じ）
const EARLY_INSTRUCTIONS = 20;
const EARLY_TASKS = 500;

class DelegationError extends Error {
  constructor(message, code = 'ERROR') { super(message); this.code = code; }
}

/**
 * @param deps.bridge        parentPortRemoteAgent の戻り値（無ければ null: この口を使えない起動）
 * @param deps.tasks         () => createAgentTasks の戻り値（後から決まるので関数）
 * @param deps.agentT        (locale, key, params) => エージェントに返す文（agent 名前空間）
 * @param deps.titleOf       async (sessionId) => 会話の題（依頼元としてホストへ送る）
 * @param deps.cards         承認のカードの口: open(card) → cardId / close(cardId, resolution) / online(hostId, bool)
 * @param deps.locale        () => 言語。依頼元の会話がまだ分からない場所のエージェント向けの文に使う
 * @param deps.changed       () => void。承認の待ちが変わった（pleiad_task_wait を起こす・実行中の配信）
 * @param deps.log           (line) => void
 * @param deps.deliverNotice async (ownerSessionId, build(lng) => 文) => 'ok' | 'requeue' | 'error'。依頼元の会話へ内部のターンで知らせる（無音の通知と同じ道）
 * @param deps.now           () => ms。時計（試験で偽物にする）
 * @param deps.childHostsOf  async (依頼元の会話) => hostId の配列 | null。「子にも許可」のホスト（孫の委譲は根の会話の一覧）。null は一覧の制限なし。既定は制限なし
 * @param deps.billingOf     async (依頼元の会話) => { workspaceId: string|null } | { unavailable: true } | null。依頼元の会話の AI の料金の払い先
 *                           （ホストの難しさの判定と、ホストに作る子の会話の作業場所に使う）。null は送らない（配線の既定。本番は必ず載せる。載せないとホスト（クラウド以外）は開始前に断る）。
 *                           読めない（例外）ときは unavailable を送る（個人へ寄せない）
 * @param deps.offlineMinutes       ホストがこの分数オフラインのままなら、走っている子のある依頼元へ知らせる（0 で知らせない）
 * @param deps.offlineRepeatMinutes  同じオフラインが続くとき、最初の通知からこの分数あけて、もう 1 回だけ知らせる
 * @param deps.syncWaitMs            つながり直した後、追いつきの答え（synced）を待つ上限
 */
export function createRemoteDelegation({ bridge, tasks, agentT, titleOf = async () => '', cards = null, changed = () => {}, locale = () => 'en', log = () => {},
  deliverNotice = async () => 'ok', now = Date.now, childHostsOf = async () => null, billingOf = async () => null,
  offlineMinutes = Number(process.env.PLEIAD_OFFLINE_MINUTES ?? 10), offlineRepeatMinutes = Number(process.env.PLEIAD_OFFLINE_REPEAT_MINUTES ?? 60),
  syncWaitMs = 20_000 }) {
  const open = new Map();         // `${hostId}:${relayId}` → { cardId, hostId, relayId, taskId, receipt }
  const byCard = new Map();       // cardId → 同じ項目
  const orphans = new Map();      // taskId → { event, at }。adopt より先に届いた便り（res と task の順が入れ替わったとき）
  const unplaced = new Map();     // `${hostId}:${relayId}` → { hostId, relay }。adopt より先に届いた中継（子が始まってすぐ聞くとき）
  const syncing = new Set();      // hostId。同期の最中の二重実行を避ける
  const offlineAt = new Map();    // hostId → 線が使えなくなった時刻。画面の「オフライン · HH:MM までの分」（経過の読み出しが最後に届いた分の目安）
  const seenOffline = new Map();  // hostId → Pleiad が初めてオフラインと知った時刻（起動した時にはもう落ちていたホストの、不通の通知の起点）
  const told = new Map();         // hostId → Map(依頼元の会話 → { at, n, taskIds })。不通を知らせた記録。つながり直して追いつきを知らせたら消す
  const catching = new Map();     // hostId → { unknown: Set, timer }。つながり直した後、追いつきの答え（synced）を待っている
  const working = new Set();      // 反映の途中の task の便り（追いつきの知らせは、それが済んでから）
  const known = new Map();        // 経過の読み出しで知ったホストの子孫の taskId → hostId（読み出しの宛先を引く。端末の台帳には保存しない）
  const early = new Map();        // taskId → Map（指示の id → 表示契約の形の記録）。新しいホストは send の答えに受け付けた指示を添えるので、次の読み出しを待たずに出せるよう持つ
                                  // （ホストの答えに同じ id が来たら消す。終わった・ホストが知らない・一覧から外れた・上限で押し出された分も捨てるので溜まり続けない）

  const hostsNow = () => bridge?.hosts ?? [];
  const hostById = hostId => hostsNow().find(h => h.hostId === hostId) ?? null;
  const usable = h => Boolean(h) && h.allowed === true && h.state === 'ready';

  /**
   * pleiad_delegate の説明に載せる、任せられるホスト（ホストが「ほかの端末からの操作を許可する」を入れているもの）。オフラインは online: false。
   * childHosts（会話の「子にも許可」の実効の一覧。null は制限なし）があれば、その一覧に入るホストだけにする（選んでも断られるホストを案内しない）
   */
  function describe(childHosts = null) {
    // 名前は AI の道具の説明に入るので、改行・制御文字を空白にして短くする（ホストが名乗る名前をそのまま信じない）
    return hostsNow().filter(h => h.allowed === true && (!Array.isArray(childHosts) || childHosts.includes(h.hostId))).map(h => ({ name: String(h.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40), online: h.state === 'ready' }));
  }

  /**
   * 名前から任せ先のホストを決める。childHosts は依頼元の会話に付いた「子にも許可」のホスト（hostId の配列。null は一覧の制限なし）。
   * 名指しされたホストが一覧に無ければ、つながりの状態を見る前に断る（オフラインでも許可の外なら許可の外と返す）
   */
  async function findHost(name, lng, childHosts = null, { needs = null, difficulty = false } = {}) {
    const wanted = String(name ?? '').trim().toLowerCase();
    const unknown = () => new DelegationError(agentT(lng, 'delegation.remote.hostUnknown', { host: String(name), hosts: describe(childHosts).map(h => h.name).join(', ') || '-' }), 'HOST_UNKNOWN');
    if (!wanted) throw unknown();
    const matches = () => hostsNow().filter(h => h.name.toLowerCase() === wanted || h.hostId.toLowerCase() === wanted || (h.hostName ?? '').toLowerCase() === wanted);
    let hits = matches();
    // main がすでに知っている状態だけを聞き直す。ホストへの再接続は待たない。
    if (hits.length <= 1 && !usable(hits[0]) && bridge && bridge.connected !== false) {
      await bridge.refresh({ timeoutMs: 250 }).catch(() => {});
      hits = matches();
    }
    if (hits.length > 1) throw new DelegationError(agentT(lng, 'delegation.remote.hostAmbiguous', { host: String(name) }), 'HOST_AMBIGUOUS');
    const host = hits[0];
    if (!host) throw unknown();
    if (Array.isArray(childHosts) && !childHosts.includes(host.hostId)) throw new DelegationError(agentT(lng, 'delegation.remote.childHostNotAllowed', { host: host.name }), 'HOST_NOT_ALLOWED');
    // つながっているのに受けない・口が無いのは、ホストの Pleiad が古いとき（許可を切ったホストは中継から離れるので、オフラインに見える）
    if (host.state === 'unsupported' || (host.state === 'ready' && !host.allowed)) throw new DelegationError(agentT(lng, 'delegation.remote.hostNotAllowed', { host: host.name }), 'HOST_NOT_ALLOWED');
    // オフラインは待たずに失敗する（走り出す前に分かる失敗を、AI に待たせない）。線が張り直し・ハンドシェイクの最中（pending）だけは送り、
    // main が送る直前に少し待つ（core/remote/device.mjs の agentReady。待ち切れなければ OFFLINE で返り、依頼は一度も送られない）
    if (!usable(host) && host.pending !== true) throw new DelegationError(agentT(lng, 'delegation.remote.hostOffline', { host: host.name }), 'HOST_OFFLINE');
    // 一覧の制限がある依頼は、一覧を確かめられるホストにだけ送る。古いホストは一覧を読めず、孫への委譲で制限を守れないので送らない
    // ただし線が張り直しの最中（pending）で機能の印をまだ読めていない（features: null）ときは、古いホストとは区別がつかない。「更新が要る」と誤って断らず、つながり直すのを待つ側（オフラインの断り）に倒す
    if (Array.isArray(childHosts) && host.pending === true && host.features === null) throw new DelegationError(agentT(lng, 'delegation.remote.hostOffline', { host: host.name }), 'HOST_OFFLINE');
    if (Array.isArray(childHosts) && host.features?.childHosts !== true) throw new DelegationError(agentT(lng, 'delegation.remote.hostUpdateRequired', { host: host.name }), 'HOST_UPDATE_REQUIRED');
    // ホストの接続先（account・usage）を使う依頼は、それを確かめられるホストにだけ送る。古いホストは account を黙って捨てる（別のアカウントで走る）・usage を知らないので、
    // 無視させず更新を求めて断る。機能の印をまだ読めない接続中のホストは、上と同じく古いホストと区別がつかないのでオフラインの断りに倒す
    if (needs || difficulty) {
      if (host.pending === true && host.features === null) throw new DelegationError(agentT(lng, 'delegation.remote.hostOffline', { host: host.name }), 'HOST_OFFLINE');
      if (difficulty && host.features?.difficulty !== true) throw new DelegationError(agentT(lng, 'delegation.remote.hostDifficultyUpdateRequired', { host: host.name }), 'HOST_UPDATE_REQUIRED');
      if (needs && host.features?.[needs] !== true) throw new DelegationError(agentT(lng, 'delegation.remote.hostAccountsUpdateRequired', { host: host.name }), 'HOST_UPDATE_REQUIRED');
    }
    return host;
  }

  /**
   * ホストへ送る依頼元（端末の会話）。承認モードの位置は手元の委譲が子へ継ぐのと同じ形（core/modes.mjs の modePosition）。
   * 一覧を読めなかったときは、制限なしとは見なさず断る（HOST_NOT_ALLOWED）。一覧を載せずに送ると、受ける側は制限なしの古い端末と区別できない
   */
  async function requesterOf(owner, turn, lng, childHosts = undefined, hostName = '') {
    const hosts = childHosts === undefined ? await readChildHosts(owner, lng, hostName) : childHosts;
    // 料金の払い先。古いホストは知らない項目を捨てる（= 従来どおり個人に付く）。読めなければ個人と言わず unavailable を送る
    const billing = await billingOf(owner).catch(() => ({ unavailable: true }));
    return {
      sessionId: owner, title: (await titleOf(owner).catch(() => '')) || '', locale: lng,
      backend: turn?.backend?.id ?? '', mode: modePosition(turn?.backend?.modes?.()[turn?.info?.mode]),
      // 一覧の制限がある会話だけ載せる（無ければ載せない = 古いホストと同じ形）
      ...(Array.isArray(hosts) ? { childHosts: hosts } : {}),
      ...(billing ? { billing } : {}),
    };
  }

  /** 会話の「子にも許可」の実効の一覧。読めなければ HOST_NOT_ALLOWED（制限なしに倒さない） */
  async function readChildHosts(owner, lng, hostName = '') {
    try { return await childHostsOf(owner); }
    catch { throw new DelegationError(agentT(lng, 'delegation.remote.childHostNotAllowed', { host: String(hostName ?? '') }), 'HOST_NOT_ALLOWED'); }
  }

  const patchOf = ev => {
    const final = FINAL.has(ev.rawStatus ?? ev.status);
    const telemetry = ev.telemetry?.version === 1 && Number.isFinite(ev.telemetry.lastActivityAt)
      ? ev.telemetry : null;
    // ホスト側で解決したアカウント・接続先の名前。ホストのアカウント id はこの PC に写さず（account: null のまま）、
    // 名前だけを伏せて上限長で受ける。便りがアカウントについて何も言わないとき（名前の一覧を読み終える前のホスト・古いホスト）は
    // 写さない（前に届いた名前を「不明」で上書きしない。何も届いていなければ読む側で unknown になる）
    const remoteAccount = readRemoteTaskAccount(ev);
    const toldAccount = ev.accountKind != null || remoteAccount.accountKind !== 'unknown';
    const patch = {
      status: ev.rawStatus ?? ev.status, hostWaiting: ev.status === 'waiting',
      // 追加指示の出来事は写しの項目ではない。agent-tasks の mirror・adopt が ID ごとに 1 回だけ取り込む（古いホストは載せない）
      ...(Array.isArray(ev.events) ? { hostEvents: ev.events } : {}),
      ...(toldAccount ? { accountKind: remoteAccount.accountKind, accountLabel: remoteAccount.accountLabel } : {}),
      routing: ev.routing ? { mode: 'host', kind: ev.routing.kind ?? null, decidedBy: 'host',
        target: { backend: ev.routing.backend ?? null, model: ev.routing.model ?? null, account: null,
          ...(toldAccount ? { accountKind: remoteAccount.accountKind } : {}),
          ...(remoteAccount.accountLabel ? { accountLabel: remoteAccount.accountLabel } : {}) },
        ...(Array.isArray(ev.routing.limitSwitches) ? { limitSwitches: ev.routing.limitSwitches.filter(target =>
          typeof target?.backend === 'string' && typeof target?.model === 'string').map(({ backend, model, account, accountLabel, reason }) => {
            const label = cleanAccountLabel(accountLabel);
            return {
              backend: backend.slice(0, 40), model: model.slice(0, 200),
              ...(typeof account === 'string' && account ? { account: account.slice(0, 64) } : {}),
              ...(label ? { accountLabel: label } : {}),
              ...(reason === 'login_expired' ? { reason } : {}),
            };
          }) } : {}) } : undefined,
      ...(final ? { result: ev.result ?? '', resultLength: ev.resultLength ?? 0, hostUpdatedAt: ev.updatedAt } : {}),
      ...(!telemetry && !final ? { hostTelemetry: null, hostBackground: null, hostLockWaiting: null,
        lastActivityAt: null, lastOutputAt: null, activeCommands: null } : {}),
      ...(telemetry ? { hostTelemetry: true, lastActivityAt: telemetry.lastActivityAt,
        lastOutputAt: Number.isFinite(telemetry.lastOutputAt) ? telemetry.lastOutputAt : null,
        activeCommands: Array.isArray(telemetry.activeCommands) ? telemetry.activeCommands.slice(0, 8).filter(c => c && typeof c.noticeId === 'string' && typeof c.command === 'string')
          .map(c => ({ ...c, notified: false })) : [],
        hostLockWaiting: telemetry.lockWaiting === true,
        hostBackground: Number.isFinite(telemetry.background?.since) && Array.isArray(telemetry.background?.tasks)
          ? { since: telemetry.background.since, tasks: telemetry.background.tasks.slice(0, 8),
            reply: typeof telemetry.background.reply === 'string' ? telemetry.background.reply.slice(0, 4000) : '' } : null } : {}),
    };
    // 値をそのまま写す項目（便りに無ければ写しから消す）。対応の正本は core/remote/agent-protocol.mjs の REMOTE_TASK_FIELDS
    for (const f of REMOTE_TASK_FIELDS) if (f.plain) patch[f.mirror ?? f.wire] = ev[f.wire] ?? undefined;
    return patch;
  };

  /** 完了した結果が最初のページより長いとき、続きをホストから読んで行に写す（上限 RESULT_PAGE_MAX ページ） */
  async function completeResult(host, ev, requester, signal) {
    let text = tasks().mirroredResult(host.hostId, ev) ?? '';
    const total = ev.resultLength ?? text.length;
    let pages = 1;
    while (text.length < total && pages < RESULT_PAGE_MAX) {
      let page;
      try { page = await bridge.request(host.hostId, 'status', { taskId: ev.taskId, offset: text.length }, requester, { signal, timeoutMs: 20_000 }); }
      catch (error) { if (signal?.aborted) throw error; break; }
      if ((page?.resultOffset ?? text.length) !== text.length || (page?.resultLength ?? total) !== total) break;
      const more = String(page?.result ?? '');
      if (!more) break;
      text += more;
      pages++;
    }
    return text;
  }

  /** ホストのタスクの便り（task）を、写しの行へ。行がまだ無ければ（delegate の応答より先に届いた）取り置く */
  async function onTask(hostId, ev) {
    if (!ev || typeof ev.taskId !== 'string') return;
    const t = tasks();
    const row = t?.get(ev.taskId);
    if (!row?.host || row.host.hostId !== hostId) {
      if (!row) { orphans.set(ev.taskId, { event: ev, at: Date.now(), hostId }); if (orphans.size > 50) orphans.delete(orphans.keys().next().value); }
      return;
    }
    const host = hostById(hostId);
    let patch = patchOf(ev);
    const final = FINAL.has(patch.status);
    // 終わったタスクの早期記録は捨てる（経過の読み出しで確かめなくても残らない）
    if (final) early.delete(ev.taskId);
    if (final && (ev.resultLength ?? 0) > (ev.result ?? '').length && usable(host)) {
      const requester = await requesterOf(row.parentSessionId, null, null).catch(() => null);
      const full = await completeResult(host, ev, requester ?? { sessionId: row.parentSessionId });
      patch = { ...patch, result: full, resultLength: ev.resultLength ?? full.length };
    }
    await t.mirror(ev.taskId, patch);
    changed();
  }

  // ---- 中継された承認 ----

  /** ホストの Chrome の操作待ちの印（relay.chromeWait）を、カードに載せる形へ。知らない値は落とす */
  const cleanChromeWait = (w, askedAt = null) => {
    if (!w || typeof w !== 'object') return null;
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
    return { reason: str(w.reason, 40), state: str(w.state, 20), dialog: w.dialog === true, message: typeof w.message === 'string' ? w.message : null,
      ...(typeof askedAt === 'string' ? { since: askedAt } : {}) };
  };

  function updateRelay(hostId, relayId, chromeWait) {
    const held = unplaced.get(`${hostId}:${relayId}`);
    if (held?.relay.chromeWait && chromeWait) held.relay = { ...held.relay, chromeWait };
    const entry = open.get(`${hostId}:${relayId}`);
    const next = entry?.chromeWait && cleanChromeWait(chromeWait);
    if (next) cards?.update?.(entry.cardId, { chromeWait: next });
  }

  function openRelay(hostId, relay) {
    if (!cards || !relay || typeof relay.id !== 'string') return;
    const key = `${hostId}:${relay.id}`;
    // つなぎ直しで送り直された中継は、開いたままのカードの中身だけ最新に替える（カードも通知も増やさない）
    if (open.has(key)) return updateRelay(hostId, relay.id, relay.chromeWait);
    const row = tasks()?.get(relay.taskId);
    // 行がまだ無いだけなら取っておく。捨てると、つなぎ直すまで誰も答えられない
    if (!row) { unplaced.set(key, { hostId, relay }); if (unplaced.size > 50) unplaced.delete(unplaced.keys().next().value); return; }
    // 自分が任せたタスク（この会話の写し）の承認だけを出す。知らないタスクの承認は出さない
    if (!row.host || row.host.hostId !== hostId || row.parentSessionId !== relay.requesterSessionId) return;
    // もう止めた・終わったタスク（止める予定を含む）の承認は出さない。つなぎ直しで送り直されても、止めたものを動かし直す入口にしない
    if (FINAL.has(row.status) || row.cancelPending) return;
    const host = hostById(hostId);
    const kind = ['question', 'hostOnly'].includes(relay.kind) ? relay.kind : 'tool';
    const cardId = cards.open({
      sessionId: row.parentSessionId, hostId, hostName: host?.name ?? row.host.name, relayId: relay.id, taskId: relay.taskId, kind, hostOnly: kind === 'hostOnly',
      toolName: relay.toolName, input: relay.input, questions: kind === 'question' ? relay.questions : undefined,
      // Chrome の操作待ちのカードは、題に「委譲先「…」」だけを出す（ホスト側の依頼の題は、本文の最初の 1 行が言う）
      title: relay.chromeWait ? null : relay.title ?? null, childTitle: row.title || relay.childTitle || '',
      askedAt: relay.askedAt, online: usable(host),
      ...(typeof relay.childSessionId === 'string' && relay.childSessionId.length <= 200 ? { childSessionId: relay.childSessionId } : {}),
      ...(relay.chromeWait && typeof relay.chromeWait === 'object' ? { chromeWait: cleanChromeWait(relay.chromeWait, relay.askedAt) } : {}),
    });
    const entry = { cardId, hostId, relayId: relay.id, taskId: relay.taskId, receipt: relay.receipt, hostOnly: kind === 'hostOnly', chromeWait: Boolean(relay.chromeWait) };
    open.set(key, entry);
    byCard.set(cardId, entry);
    changed();
  }

  function closeRelay(hostId, relayId, resolution) {
    unplaced.delete(`${hostId}:${relayId}`);
    const entry = open.get(`${hostId}:${relayId}`);
    if (!entry) return;
    open.delete(`${hostId}:${relayId}`);
    byCard.delete(entry.cardId);
    // 子が待つのをやめた（abort）は、Chrome の操作待ちのカードだけ「子が待つのをやめました」と残す。ほかの中継は誰が答えたか分からない決着として下げる
    const by = resolution.by === 'abort' && !entry.chromeWait ? null : resolution.by;
    cards?.close(entry.cardId, { ...resolution, by, hostName: hostById(hostId)?.name ?? '' });
    changed();
  }

  /** ホストが今待っている中継する承認の全部（つなぎ直し・sync の答え）。無いものは畳み、足りないものは出す */
  function reconcile(hostId, relays) {
    const live = new Set((relays ?? []).map(r => r.id));
    for (const entry of [...open.values()]) if (entry.hostId === hostId && !live.has(entry.relayId)) closeRelay(hostId, entry.relayId, { by: null, allow: null });
    dropUnplaced(hostId, live);
    for (const r of relays ?? []) openRelay(hostId, r);
  }

  function dropUnplaced(hostId, live = new Set()) {
    for (const [key, held] of unplaced) if (held.hostId === hostId && !live.has(held.relay.id)) unplaced.delete(key);
  }

  function onEvent(hostId, ev) {
    switch (ev?.t) {
      case 'task': {
        const work = onTask(hostId, ev.task).catch(e => log(`remote delegation: ${e?.message ?? e}`)).finally(() => working.delete(work));
        working.add(work);
        return work;
      }
      case 'relays': return reconcile(hostId, ev.relays);
      case 'synced': return unknownTasks(hostId, ev.unknown).then(() => caughtUp(hostId, ev.unknown));
      case 'relay': return openRelay(hostId, ev.relay);
      case 'relayUpdate': return updateRelay(hostId, ev.id, ev.chromeWait);
      case 'relayEnd': return closeRelay(hostId, ev.id, { by: ['device', 'host', 'abort'].includes(ev.by) ? ev.by : null, allow: ev.allow === true });
      default:
    }
  }

  /** つなぎ直した（ready）。動いているタスクの今の状態と、待っている中継する承認を求める。ホストが許可していなければ、動いていた写しを止まったことにする */
  async function catchUp(hostId, status) {
    if (syncing.has(hostId)) return;
    syncing.add(hostId);
    try {
      cards?.online(hostId, status.state === 'ready' && status.allowed);
      if (status.state === 'ready' && status.allowed) {
        const rows = tasks()?.rowsWhere(r => r.host?.hostId === hostId) ?? [];
        // オフライン中に止めた分（cancelPending）は、つながり直したここで送る。成功したら予定を外す
        for (const r of rows.filter(x => x.cancelPending)) {
          cancelHost(r).then(ok => { if (ok) return tasks().mirror(r.taskId, { cancelPending: null }); }).catch(() => {});
        }
        // 動いているもの・追えなくなっていたもの（hostLost）の今の状態を求める。ホストが知らない ID は synced の unknown で返る
        const live = rows.filter(r => !FINAL.has(r.status) || r.hostLost);
        bridge.sync(hostId, live.map(r => r.taskId)).catch(() => {});
      } else if (stopped(status)) await retire(hostId, 'stopped');
    } finally { syncing.delete(hostId); }
  }

  /**
   * ホストがもう依頼を受けていない（許可を切った・取り消した・古い版）か、この PC 側で任せる設定を切った・ホストを消した。
   * 動いていた写しは、理由つきで終わらせる（失敗。ホストの作業は止まっているか続いているか分からない）。追えなくなった印（hostLost）を付けるので、
   * つながり直した・設定を入れ直したときの sync で、ホストの状態に戻せる
   */
  const stopped = st => st.state === 'revoked' || st.state === 'unsupported' || (st.state === 'ready' && !st.allowed);
  async function retire(hostId, reason = 'stopped') {
    const live = (tasks()?.rowsWhere(r => r.host?.hostId === hostId) ?? []).filter(r => !FINAL.has(r.status));
    for (const r of live) {
      const error = reason === 'unlinked' ? agentT(locale(), 'delegation.remote.hostUnlinked', { host: r.host.name }) : agentT(locale(), 'delegation.remote.hostStopped', { host: r.host.name });
      await tasks().mirror(r.taskId, { status: 'failed', hostWaiting: false, hostLost: true, error });
    }
    for (const entry of [...open.values()]) if (entry.hostId === hostId) closeRelay(hostId, entry.relayId, { by: null, allow: null });
    dropUnplaced(hostId);
  }
  async function suspendTelemetry(hostId) {
    for (const r of tasks()?.rowsWhere(x => x.host?.hostId === hostId && ACTIVE.has(x.status) && x.hostTelemetry) ?? [])
      await tasks().mirror(r.taskId, { hostTelemetry: null, hostBackground: null, hostLockWaiting: null,
        activeCommands: null, lastActivityAt: null, lastOutputAt: null });
  }

  /** sync の答えの「ホストが知らない ID」。ホストのデータが消えた・別の端末として組み直した、など。動いているつもりの写しを、記録が無いものとして終わらせる */
  async function unknownTasks(hostId, ids) {
    for (const id of Array.isArray(ids) ? ids : []) {
      const row = tasks()?.get(String(id));
      if (!row?.host || row.host.hostId !== hostId || (FINAL.has(row.status) && !row.hostLost)) continue;
      early.delete(row.taskId);
      await tasks().mirror(row.taskId, { status: 'failed', hostWaiting: false, cancelPending: null, error: agentT(locale(), 'delegation.remote.hostNoRecord', { host: row.host.name }) });
    }
    changed();
  }

  // ---- 依頼元の会話への通知（ホストが落ちたままのとき） ----

  const hhmm = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const itemsOf = (rows, state) => rows.map(r => `- ${r.title || r.taskId} (${r.taskId})${state ? `: ${state(r)}` : ''}`).join('\n');
  const stillRunning = hostId => (tasks()?.rowsWhere(r => r.host?.hostId === hostId && !FINAL.has(r.status)) ?? []);
  const byParent = rows => { const m = new Map(); for (const r of rows) m.set(r.parentSessionId, [...(m.get(r.parentSessionId) ?? []), r]); return m; };
  const sending = new Set();

  /** 通知を 1 通送る。'requeue'（会話が受け取れない）なら false を返し、記録しない（次の確認でもう一度） */
  async function say(owner, build) {
    const key = `${owner}`;
    if (sending.has(key)) return false;
    sending.add(key);
    try { return (await deliverNotice(owner, build)) !== 'requeue'; }
    catch (e) { log(`remote delegation: ${e?.message ?? e}`); return true; }
    finally { sending.delete(key); }
  }

  let checking = false;
  /**
   * 定期の確認。走っている子（終わっていないホストの行）があるホストが offlineMinutes 以上オフラインのままなら、その依頼元の会話へ 1 通
   * （ホストと依頼元の組ごと。子ごとではない）。続くなら offlineRepeatMinutes あけてもう 1 回。口が無い間（更新の引き継ぎ）は数えない
   */
  async function checkOffline() {
    const offlineMs = offlineMinutes * 60000, repeatMs = offlineRepeatMinutes * 60000;
    if (checking || !bridge || !(offlineMs > 0) || bridge.connected === false) return;
    checking = true;
    try {
      const at = now();
      for (const h of hostsNow()) if (h.state === 'offline' && !offlineAt.has(h.hostId) && !seenOffline.has(h.hostId)) seenOffline.set(h.hostId, at);
      const ids = new Set([...offlineAt.keys(), ...seenOffline.keys()]);
      for (const hostId of ids) {
        const host = hostById(hostId);
        if (!host || host.state === 'ready') continue;
        const since = offlineAt.get(hostId) ?? seenOffline.get(hostId);
        if (at - since < offlineMs) continue;
        for (const [owner, rows] of byParent(stillRunning(hostId))) {
          const mine = told.get(hostId) ?? new Map();
          const rec = mine.get(owner);
          if (rec && (rec.n >= 2 || !(repeatMs > 0) || at - rec.at < repeatMs)) continue;
          const name = host.name ?? rows[0].host.name;
          const build = lng => agentT(lng, 'delegation.hostOfflineNotice', { host: name, since: hhmm(since), minutes: Math.round((at - since) / 60000),
            count: rows.length, items: itemsOf(rows) });
          if (!await say(owner, build)) continue;
          mine.set(owner, { at, n: (rec?.n ?? 0) + 1, taskIds: new Set([...(rec?.taskIds ?? []), ...rows.map(r => r.taskId)]) });
          told.set(hostId, mine);
        }
      }
    } finally { checking = false; }
  }

  /** つながり直した。不通を知らせたホストなら、追いつきの答え（synced）を待って（上限 syncWaitMs）まとめて知らせる */
  function reconnected(hostId) {
    offlineAt.delete(hostId); seenOffline.delete(hostId);
    if (!told.has(hostId) || catching.has(hostId)) return;
    const entry = { unknown: new Set(), timer: null };
    entry.timer = setTimeout(() => { report(hostId).catch(e => log(`remote delegation: ${e?.message ?? e}`)); }, syncWaitMs);
    entry.timer.unref?.();
    catching.set(hostId, entry);
  }

  /** synced が届いた（ホストが知らない ID を含む）。追いつきの待ちがあれば知らせる */
  async function caughtUp(hostId, unknown) {
    const entry = catching.get(hostId);
    if (!entry) return;
    for (const id of Array.isArray(unknown) ? unknown : []) entry.unknown.add(String(id));
    await report(hostId);
  }

  /** 追いつきの結果を、不通を知らせた依頼元ごとに 1 通で知らせる。走っている・終わった（結果は完了通知で届く）・ホストに記録が無い、の別 */
  async function report(hostId) {
    const entry = catching.get(hostId);
    const mine = told.get(hostId);
    if (!entry || !mine) return;
    catching.delete(hostId); told.delete(hostId);
    clearTimeout(entry.timer);
    await Promise.all([...working]);
    const name = hostById(hostId)?.name ?? '';
    for (const [owner, rec] of mine) {
      const rows = [...rec.taskIds].map(id => tasks()?.get(id)).filter(r => r?.host?.hostId === hostId);
      if (!rows.length) continue;
      const build = lng => {
        const label = r => (entry.unknown.has(r.taskId) ? agentT(lng, 'delegation.hostBackLost')
          : FINAL.has(r.status) ? agentT(lng, 'delegation.hostBackEnded', { status: r.status }) : agentT(lng, 'delegation.hostBackRunning'));
        return agentT(lng, 'delegation.hostBackNotice', { host: name || rows[0].host.name, items: itemsOf(rows, label) });
      };
      await say(owner, build);
    }
  }

  let unsubscribe = [];
  let ticker = null;
  function start() {
    if (!bridge || unsubscribe.length) return;
    unsubscribe = [
      bridge.onEvent(onEvent),
      bridge.onState((hostId, status) => {
        if (status.state === 'ready') { offlineAt.delete(hostId); seenOffline.delete(hostId); } else if (!offlineAt.has(hostId)) offlineAt.set(hostId, now());
        if (status.state !== 'ready') { const c = catching.get(hostId); if (c) { clearTimeout(c.timer); catching.delete(hostId); } }
        cards?.online(hostId, status.state === 'ready' && status.allowed);
        const done = stopped(status) ? retire(hostId).catch(e => log(`remote delegation: ${e?.message ?? e}`))
          : status.state !== 'ready' ? suspendTelemetry(hostId).catch(e => log(`remote delegation: ${e?.message ?? e}`)) : null;
        Promise.resolve(done).finally(changed);
      }),
      bridge.onReady((hostId, status) => { reconnected(hostId); return catchUp(hostId, status).catch(e => log(`remote delegation: ${e?.message ?? e}`)); }),
      // 一覧が変わった。ホストを消したら、そのホストの動いていた写しは追えない（理由つきで終わらせる）
      bridge.onHosts(list => {
        // 中継の承認が一覧より先に届くと、カードはホストを知らないまま（オフラインの印で）開く。一覧が届いたら印を合わせる
        for (const h of list) cards?.online(h.hostId, usable(h));
        const gone = new Set();
        for (const r of tasks()?.rowsWhere(x => x.host && !FINAL.has(x.status)) ?? []) {
          const h = list.find(x => x.hostId === r.host.hostId);
          if (!h) gone.add(r.host.hostId);
        }
        // 一覧から外れたホスト（消した）のタスクの早期記録も捨てる（もう追えない）
        for (const id of [...early.keys()]) {
          const h = list.find(x => x.hostId === tasks()?.get(id)?.host?.hostId);
          if (!h) early.delete(id);
        }
        Promise.all([...gone].map(id => retire(id, 'unlinked'))).catch(e => log(`remote delegation: ${e?.message ?? e}`)).finally(changed);
      }),
    ];
    bridge.refresh().catch(() => {});
    ticker = setInterval(() => { checkOffline().catch(e => log(`remote delegation: ${e?.message ?? e}`)); }, 60_000);
    ticker.unref?.();
  }

  // ---- pleiad_delegate の host ----

  /**
   * pleiad_delegate { host, … }。ホストが子を作り、その写しを端末の台帳に足す。承認モードの引き上げが要るときは、ホストが計画を返し、
   * 依頼元の会話で 1 回だけ確かめる（askPermission。常に許可は出さない）。許可されたら同じ鍵で確定する。戻りは AI へ返す JSON
   */
  async function delegate({ owner, turn, args, lng, signal, askPermission, permissionTitle }) {
    // 依頼元の会話（孫の委譲なら、根の会話）の「子にも許可」のホスト。読めなければ、制限なしとは見なさず断る
    const childHosts = await readChildHosts(owner, lng, args.host);
    const host = await findHost(args.host, lng, childHosts, { needs: args.account !== undefined ? 'accounts' : null, difficulty: args.difficulty !== undefined });
    const clean = {};
    for (const k of DELEGATE_KEYS) if (args[k] !== undefined) clean[k] = args[k];
    // 移行中は新規委譲だけ、台帳と気がかりの両方で新番号を扱えると伝える。旧ホストは無視する。
    const requester = { ...await requesterOf(owner, turn, lng, childHosts), supportsPleiadTaskIds: true };
    let res;
    try { res = await bridge.request(host.hostId, 'delegate', clean, requester, { signal }); }
    catch (e) { throw wrapped(e, host, lng); }
    if (res?.plan) {
      const answer = await askPermission({ plan: res.plan, host: host.name, title: permissionTitle?.(res.plan, host) });
      if (answer?.withdrawn) throw new DelegationError(answer.message, 'WITHDRAWN');
      if (!answer?.allow) throw new DelegationError(agentT(lng, 'delegation.denied'), 'DENIED');
      try { res = await bridge.request(host.hostId, 'delegate', { ...clean, confirm: res.plan.key }, requester, { signal }); }
      catch (e) { throw wrapped(e, host, lng); }
      if (res?.plan) throw new DelegationError(agentT(lng, 'delegation.remote.planChanged'), 'PLAN_CHANGED');
    }
    const ev = res?.task;
    if (!ev?.taskId) throw new DelegationError(agentT(lng, 'delegation.remote.badResponse', { host: host.name }), 'BAD_RESPONSE');
    const row = await tasks().adopt({
      taskId: ev.taskId, parentSessionId: owner, host: { hostId: host.hostId, name: host.name }, title: ev.title ?? clean.title ?? null,
      task: clean.task, ...(clean.context !== undefined ? { context: clean.context } : {}), kind: clean.kind ?? null, ...patchOf(ev),
    }, lng);
    const orphan = orphans.get(ev.taskId);
    orphans.delete(ev.taskId);
    if (orphan && (orphan.event.updatedAt ?? 0) >= (ev.updatedAt ?? 0)) await onTask(host.hostId, orphan.event);
    for (const held of [...unplaced.values()]) {
      if (held.relay.taskId !== ev.taskId) continue;
      unplaced.delete(`${held.hostId}:${held.relay.id}`);
      openRelay(held.hostId, held.relay);
    }
    changed();
    return present(tasks().get(ev.taskId) ?? row, host.name);
  }

  /**
   * pleiad_usage { host, backend? }: そのホストの接続先（account の名前・runnable・使用枠）を読む。読むだけ（子は作らない）。
   * 戻りは { host: 名前, backends }。account はここに出た名前を pleiad_delegate { host, backend, account } に書く
   */
  async function usage({ owner, turn, args, lng, signal }) {
    const childHosts = await readChildHosts(owner, lng, args.host);
    const host = await findHost(args.host, lng, childHosts, { needs: 'accounts' });
    const requester = await requesterOf(owner, turn, lng, childHosts);
    let res;
    try { res = await bridge.request(host.hostId, 'usage', args.backend !== undefined ? { backend: args.backend } : {}, requester, { signal }); }
    catch (e) { throw wrapped(e, host, lng); }
    if (!Array.isArray(res?.backends)) throw new DelegationError(agentT(lng, 'delegation.remote.badResponse', { host: host.name }), 'BAD_RESPONSE');
    return { host: host.name, backends: res.backends };
  }

  const wrapped = (e, host, lng) => {
    if (e?.code === 'OFFLINE') return new DelegationError(agentT(lng, 'delegation.remote.hostOffline', { host: host.name }), 'HOST_OFFLINE');
    if (e?.code === 'NOT_ALLOWED') return new DelegationError(agentT(lng, 'delegation.remote.hostNotAllowed', { host: host.name }), 'HOST_NOT_ALLOWED');
    if (e?.code === 'TOO_MANY_TASKS') {
      // 古いホストも上限の数はこの英文で返す。端末の設定値ではなくホストの値を伝える。
      const max = /^at most (\d+) tasks at a time$/.exec(e.message)?.[1];
      if (max) return new DelegationError(agentT(lng, 'delegation.remote.tasksLimit', { host: host.name, max }), e.code);
    }
    return e;
  };

  /** AI へ返すタスクの形（端末の台帳の行から。host の名前・ホストでの会話は hostSessionId） */
  function present(row, hostName) {
    const { host, sessionId, parentSessionId, remoteSessionId, hostWaiting, cancelPending, hostLost, ...rest } = row;
    return { ...rest, host: hostName ?? host?.name ?? null, ...(remoteSessionId ? { hostSessionId: remoteSessionId } : {}), ...notesOf(row, hostName) };
  }

  /** AI に伝えておく事情: 止める依頼がまだホストへ届いていない／承認待ちの理由がホストの画面でしか答えられないもの（設定の変更の承認など） */
  function notesOf(row, hostName) {
    const name = hostName ?? row.host?.name ?? '';
    const hostOnly = [...open.values()].some(e => e.taskId === row.taskId && e.hostOnly);
    return {
      ...(row.cancelPending ? { cancelPending: true, note: agentT(locale(), 'delegation.remote.cancelPending', { host: name }) } : {}),
      ...(hostOnly ? { hostOnlyApproval: agentT(locale(), 'delegation.remote.hostOnlyApproval', { host: name }) } : {}),
    };
  }

  /**
   * ホストのタスクへの pleiad_task_status・pleiad_task_wait・pleiad_task_send・pleiad_task_cancel（写しの行があるもの）。
   * つながっていれば、ホストの答えを写しに反映して返す。つながっていない間は、status・wait は最後に分かっている状態を、send・cancel は失敗を返す。
   */
  async function taskCall({ owner, turn, name, args, signal, lng }) {
    const t = tasks();
    const offset = name === 'pleiad_task_status' ? args.offset ?? 0 : 0;
    const row = t.get(String(args.taskId ?? ''), offset);
    if (!row?.host || !await t.owns(owner, row.taskId)) throw new DelegationError(agentT(lng, 'tasks.notOwned'), 'NOT_OWNED');
    const host = hostById(row.host.hostId);
    const hostName = host?.name ?? row.host.name;
    const op = { pleiad_task_status: 'status', pleiad_task_wait: 'wait', pleiad_task_send: 'send', pleiad_task_cancel: 'cancel' }[name];
    if (!op) throw new DelegationError(agentT(lng, 'tasks.unknownTool'), 'UNKNOWN_TOOL');
    if (op === 'send' && ['backend', 'model', 'effort', 'account'].some(k => args[k] !== undefined)) throw new DelegationError(agentT(lng, 'delegation.remote.settingsUnsupported'), 'UNSUPPORTED');
    // 走り出している子は、一覧から外れても続ける（status・wait・cancel・走っている間の send は通す）。終わった子への send は
    // 子を起こし直す（新しい実行）ことなので、そのホストがもう「子にも許可」に無ければ断る
    if (op === 'send' && FINAL.has(row.status)) {
      const allowed = await childHostsOf(owner).catch(() => []);
      if (Array.isArray(allowed) && !allowed.includes(row.host.hostId)) throw new DelegationError(agentT(lng, 'delegation.remote.childHostNotAllowed', { host: hostName }), 'HOST_NOT_ALLOWED');
    }
    if (!usable(host)) {
      // wait は待つ約束なので、つながり直す（ready）か seconds が過ぎるまで待ってから返す（短い間隔で回らせない）
      if (op === 'wait') {
        await untilReady(row.host.hostId, (Number.isInteger(args.seconds) ? args.seconds : 30) * 1000, signal);
        if (usable(hostById(row.host.hostId))) return taskCall({ owner, turn, name, args: { ...args, seconds: 1 }, signal, lng });
      }
      if (op === 'status' || op === 'wait') {
        return { ...present(t.get(row.taskId, offset) ?? row, hostName), hostOffline: true, note: agentT(lng, 'delegation.remote.statusOffline', { host: hostName }) };
      }
      // 止めるは、つながっていなくても約束する: 端末の写しを止めた状態にして「止める予定」を残し、つながり直したらホストへ送る（catchUp）
      if (op === 'cancel') {
        await t.cancel(row.taskId, { by: 'parent' });
        return { ...present(t.get(row.taskId) ?? row, hostName), hostOffline: true };
      }
      throw new DelegationError(agentT(lng, 'delegation.remote.hostOffline', { host: hostName }), 'HOST_OFFLINE');
    }
    // 止めるは一覧を広げも狭めもしない。一覧を読めなくても止められるよう、一覧を載せずに送る（暴走した子を止める道を残す）。それ以外は読めなければ断る
    const baseRequester = op === 'cancel'
      ? await requesterOf(owner, turn, lng, await childHostsOf(owner).catch(() => null))
      : await requesterOf(owner, turn, lng, undefined, hostName);
    // ホストの台帳の親は委譲した時の会話のまま。依頼元が置き換わっていても、古いホストの持ち主の判定が通るよう記録の親の id で送る
    const requester = { ...baseRequester, sessionId: row.parentSessionId };
    const wire = {};
    for (const k of ['taskId', 'seconds', 'message']) if (args[k] !== undefined) wire[k] = args[k];
    // 同じ ID の依頼をホストが知らない（ホストの台帳が消えた）などの失敗はそのまま返す
    let out;
    try { out = await bridge.request(host.hostId, op, wire, requester, { signal, timeoutMs: op === 'wait' ? ((args.seconds ?? 30) + 15) * 1000 : 60_000 }); }
    catch (e) {
      if (e?.code === 'OFFLINE' && (op === 'status' || op === 'wait')) return { ...present(row, hostName), hostOffline: true, note: agentT(lng, 'delegation.remote.statusOffline', { host: hostName }) };
      throw wrapped(e, host, lng);
    }
    // ホストと端末では伏せる値が違う。ホストの位置で写しをつなぎ、端末の位置で読む。
    if (out?.task) {
      const patch = patchOf(out.task);
      if (patch.result && patch.resultLength > patch.result.length) patch.result = await completeResult(host, out.task, requester, signal);
      await t.mirror(row.taskId, patch);
    }
    const fresh = t.get(row.taskId, offset) ?? row;
    const { task: _task, parentSessionId: _p, sessionId: hostSession, ...rest } = out ?? {};
    if (op === 'status' || op === 'wait') {
      const { result, resultOffset, resultLength, nextOffset } = fresh;
      Object.assign(rest, { result, resultOffset, resultLength, nextOffset });
    }
    // 新しいホストは send の答えに受け付けた指示の記録を添える（view の読み出しを待たずに指示の行を出せるように。古いホストは添えない）
    if (op === 'send' && !FINAL.has(fresh.status) && out?.instruction && typeof out.instruction === 'object' && typeof out.instruction.id === 'string') {
      let list = early.get(row.taskId);
      if (!list) early.set(row.taskId, list = new Map());
      // ホストが送ったままではなく、表示契約の形（web/task-instructions.mjs の INSTRUCTION_FIELDS）に射影して持つ
      const ins = instructionView(out.instruction);
      list.set(ins.id, ins);
      while (list.size > EARLY_INSTRUCTIONS) list.delete(list.keys().next().value);
      while (early.size > EARLY_TASKS) early.delete(early.keys().next().value);
    }
    // 依頼元が終わった結果を受け取った。同じ結果の完了通知を後から送らない。終わったタスクの早期記録も捨てる
    if (op === 'status' || op === 'wait' || op === 'cancel') { if (FINAL.has(fresh.status)) { await t.markRead(row.taskId); early.delete(row.taskId); } }
    return { ...rest, host: hostName, taskId: row.taskId, ...(hostSession ? { hostSessionId: hostSession } : {}), ...notesOf(fresh, hostName) };
  }

  /** ホストがつながり直す（ready）か ms が過ぎるまで待つ（abort でも戻る） */
  function untilReady(hostId, ms, signal) {
    return new Promise(resolve => {
      let off = () => {};
      const done = () => { clearTimeout(timer); off(); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      off = bridge.onReady(id => { if (id === hostId) done(); });
      signal?.addEventListener('abort', done, { once: true });
      if (signal?.aborted) done();
    });
  }

  /** pleiad_task_list の戻りの行を、pleiad_task_status と同じ形（host は名前）にする */
  function presentList(out) {
    if (!out?.tasks) return out;
    return { ...out, tasks: out.tasks.map(r => (r.host ? present(r) : r)) };
  }

  /** 会話の中断・取り消しで写しの行を止めるとき、ホストのタスクも止める（つながっていれば。最善の努力） */
  async function cancelHost(row) {
    const host = hostById(row?.host?.hostId);
    if (!usable(host)) return false;
    const requester = { sessionId: row.parentSessionId, title: '', locale: 'en', mode: modePosition(null) };
    try { await bridge.request(host.hostId, 'cancel', { taskId: row.taskId }, requester, { timeoutMs: 2500 }); return true; }
    catch { return false; }
  }

  /**
   * 中継されたカードへの人の答え。画面（human）の resolvePermission の処理からだけ呼ぶ（core/server.mjs）。
   * ホストが受け取れば { ok: true }（カードは畳む）。つながっていない・もう決着していたなら { ok: false, code }
   */
  async function answerCard(cardId, { allow, message, answers, annotations, response } = {}) {
    const entry = byCard.get(cardId);
    if (!entry) return { ok: false, code: 'NOT_FOUND' };
    if (entry.hostOnly) return { ok: false, code: 'HOST_ONLY' };
    const host = hostById(entry.hostId);
    if (!usable(host)) return { ok: false, code: 'OFFLINE' };
    let r;
    try { r = await bridge.answer(entry.hostId, { id: entry.relayId, receipt: entry.receipt, allow: allow === true, ...(message ? { message } : {}),
      ...(answers != null ? { answers } : {}), ...(annotations != null ? { annotations } : {}), ...(response != null ? { response } : {}) }); }
    catch (e) { return { ok: false, code: e?.code === 'OFFLINE' ? 'OFFLINE' : 'ERROR' }; }
    if (r?.ok) closeRelay(entry.hostId, entry.relayId, { by: 'device', allow: allow === true });
    return { ok: r?.ok === true, code: r?.code ?? null };
  }

  /**
   * 経過の読み出し（画面（human）の操作 delegation.hostView からだけ。AI の道具には無い）。taskId は端末の台帳にあるホストのタスク（根）か、
   * 読み出しで知ったその子孫。見せる範囲の絞り込みはホストがする（この端末が任せた子とその子孫だけ）。
   * 戻りは { state: 'ok' | 'offline' | 'unsupported' | 'denied' | 'failed', … }。ok のときだけホストの答え（task・messages・descendants など）を載せる
   */
  async function view({ taskId, hostId: asked = null, cursor = null }) {
    const row = tasks()?.get(taskId);
    const hostId = row?.host?.hostId ?? known.get(taskId) ?? null;
    if (!hostId || (asked && asked !== hostId)) return { state: 'failed', code: 'NOT_FOUND' };
    const host = hostById(hostId);
    if (!host) return { state: 'failed', code: 'NOT_FOUND' };
    if (host.state !== 'ready') return { state: 'offline', since: offlineAt.get(hostId) ?? null };
    if (!host.allowed) return { state: 'denied' };
    if (host.view !== true) return { state: 'unsupported' };
    try {
      const r = await bridge.view(hostId, taskId, cursor);
      const cleanSummaryAccount = row => {
        if (!row || typeof row !== 'object') return row;
        const { accountKind, accountLabel } = readRemoteTaskAccount(row);
        return { ...row, accountKind, ...(accountLabel ? { accountLabel } : { accountLabel: null }) };
      };
      if (r?.task) r.task = cleanSummaryAccount(r.task);
      if (Array.isArray(r?.descendants)) r.descendants = r.descendants.map(cleanSummaryAccount);
      for (const d of r?.descendants ?? []) {
        if (typeof d?.taskId !== 'string') continue;
        known.delete(d.taskId); known.set(d.taskId, hostId);
        if (known.size > 500) known.delete(known.keys().next().value);
      }
      // send の答えで先に知った指示を、読み出しの指示の一覧に足す（同じ id はホストの分を残す。古いホストからは来ない）
      const sent = early.get(taskId);
      if (sent?.size && r) {
        const listed = Array.isArray(r.instructions) ? r.instructions : [];
        const seen = new Set(listed.map(i => i?.id));
        // 一覧が上限いっぱいで載っていない分は、古い側へ押し出された（状態が追えない）ので捨てる
        for (const id of [...sent.keys()]) if (seen.has(id) || listed.length >= EARLY_INSTRUCTIONS) sent.delete(id);
        if (sent.size) r.instructions = [...listed, ...sent.values()]; else early.delete(taskId);
      }
      return { state: 'ok', ...r };
    } catch (e) {
      if (e?.code === 'OFFLINE') return { state: 'offline', since: offlineAt.get(hostId) ?? null };
      if (e?.code === 'UNSUPPORTED') return { state: 'unsupported' };
      if (e?.code === 'NOT_ALLOWED') return { state: 'denied' };
      return { state: 'failed', code: e?.code ?? 'ERROR', error: String(e?.message ?? e).slice(0, 200) };
    }
  }

  return {
    enabled: Boolean(bridge),
    start, checkOffline, describe, delegate, usage, taskCall, cancelHost, answerCard, presentList, view,
    /** 線が使えなくなった時刻（使えるなら null。つながっていなかった間に起きたものは分からず null） */
    offlineSince: hostId => offlineAt.get(hostId) ?? null,
    isRemoteCard: cardId => byCard.has(cardId),
    /** そのタスクが、依頼元の会話に中継された承認を待っているか */
    waitingFor: taskId => [...open.values()].some(e => e.taskId === taskId),
    hostName: hostId => hostById(hostId)?.name ?? null,
    usable: hostId => usable(hostById(hostId)),
    /** 試験用: 開いている中継のカード */
    get openRelays() { return [...open.values()]; },
  };
}
