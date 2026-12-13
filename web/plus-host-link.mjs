// Plus のブラウザーが張るホストの接続（web/plus-host-transport.mjs の plusHost）を、入口の「接続の状態」と開始・片付けにつなぐ。
// 再接続・ホストの選び方・承認・版の確かめは plusHost が持つ。ここは、その状態を入口（web/connection-status.mjs）に写し、
// 会話や Channels の画面に入るときに接続を始め・つなげていなければ 1 回やり直し、画面を閉じるときに接続を片付ける。
//
// 状態は 4 つに分けて見せる（「接続が切れました」は、つながっていたものが本当に切れたときだけ）:
//   つなぐ途中（idle・loading-hosts・connecting）: 何も変えない
//   待っている・止まっている（クラウドのホストが止まっている・起動中・使えるホストが無い・PC の許可が要る…）: 理由と次の一手の案内（notice）
//   待っても戻らない（ログアウト・権限・版）: 止まった案内（HELD）
//   本当に切れた（reconnecting）: 「接続が切れました。再接続しています…」
//
// PC の許可: このブラウザーの鍵をまだ許可していない PC は、窓を出さない受け入れ（admit）を断る（approval-required）。
// ブラウザーにはホストの一覧が無いので、止まった案内にせず「許可を頼む」を出す。押すと plusHost.approve() が PC の画面に
// 許可の窓と確認コードを出し（approval-waiting）、ここでは同じ確認コードと PC の名前を見せて、PC で許可されるのを待つ。

/** 待っても戻らない状態（connection-status の STOP_STATES の語に写す。文言は app.remoteStop.*） */
const HELD = { 'sign-in-required': 'signed-out', 'access-denied': 'blocked', 'version-mismatch': 'update' };
/** つなぐ途中。まだ「切れた」とも「止まっている」とも言わない */
const PENDING = new Set(['idle', 'loading-hosts', 'connecting']);
/** 画面に入ったとき、つなげていないなら 1 回やり直す状態（待ちは、押された操作・自動の起動だけが進める） */
const RETRY_ON_ENTER = new Set(['error', 'stopped', 'host-offline', 'no-host', 'cloud-unavailable', 'update-required']);
/** クラウドのホストが起動できない理由（Plus の cloud-hosts.mjs・lifecycle.mjs の reason）→ 案内の id（文言は app.hostNotice.<id>.*） */
const COULD_NOT_START = { capacity: 'capacity', tenant_credit_exhausted: 'credit', tenant_host_limit: 'hostLimit' };

/** Plus の cloud-runner/lifecycle.mjs と同じ: retryAt が無いか、その時刻を過ぎていれば起こしてよい */
function canWake(status, nowMs) {
  if (!status.retryAt) return true;
  const at = Date.parse(status.retryAt);
  return !Number.isFinite(at) || at <= nowMs;
}

/**
 * 今の状態を、入口に出す案内（待ち・次の一手）に直す。案内が要らない状態は null
 * @returns {null | { id: string, wait?: boolean, action?: 'start'|'retry'|'confirm'|'approve', dialog?: boolean, poll?: boolean, sendable?: boolean, params?: object }}
 */
export function noticeOf({ state, readOnly, reason, cloudEnabled, host, code, name }) {
  switch (state) {
    // 選んだ PC の Pleiad が古く、ブラウザーから開けない（PC で更新すれば、やり直しでつながる）
    case 'update-required': return { id: 'updatePc', action: 'retry', params: { host: host?.name || name || host?.id || '' } };
    case 'approval-required': return { id: 'approve', action: 'approve', params: { host: host?.name || host?.id || '' } };
    case 'approval-waiting': return { id: 'approving', params: { host: host?.name || host?.id || '', code: code ?? '' } };
    case 'cloud-starting': return null;
    case 'cloud-stopped':
    case 'cloud-unavailable': {
      // 名簿の外・空きが無い・クレジット切れ・台数上限は、そのままでは起こせない案内
      if (reason === 'cloud_hosts_pending') return { id: 'cloudPending', action: 'retry' };
      if (COULD_NOT_START[reason]) return { id: COULD_NOT_START[reason], action: 'start' };
      // cloud-stopped の一時停止（runtime_exited / startup_container_exited / startup_failed / relay_timeout / host_unreachable /
      // egress_policy_changed / storage_archiving / storage_unavailable / storage_full・未知の理由）は起こしてみる
      if (state === 'cloud-stopped') {
        if (readOnly) return null;
        if (!cloudEnabled) return { id: 'cloudOff' };
        // 止まっていることは案内しない。送るときに起こす
        return null;
      }
      // cloud-unavailable（runner_unavailable / host_revoked / reconciling・理由なし）は状態を見直す
      return { id: 'unavailable', action: 'retry' };
    }
    case 'no-host': return { id: 'noHost', action: 'retry' };
    case 'host-offline': return { id: 'hostOffline', action: 'retry', poll: true };
    case 'error': return { id: 'error', action: 'retry' };
    case 'stopped': return { id: reason === 'browser_halted' ? 'browserHalted' : 'closed', action: 'retry' };
    case 'access-denied':
      if (reason === 'cloud_hosts_pending') return { id: 'cloudPending', action: 'retry' };
      // URL の ?workspace= がこのアカウントに無い（別のワークスペースは自動で開かない）
      if (reason === 'workspace_not_found') return { id: 'workspaceMissing' };
      // ワークスペースから外された共有ホスト。つなぎ直しても戻らないので、やり直しのボタンは付けない
      if (reason === 'host_removed') return { id: 'hostRemoved' };
      if (reason === 'host_unavailable') return { id: 'hostUnavailable', action: 'retry' };
      return null;
    default: return null;
  }
}

/**
 * @param {object} o
 * @param {any} o.plusHost  createClientTransport が返す、Plus のホストの接続
 * @param {ReturnType<typeof import('./connection-status.mjs').createConnectionStatus>} o.connStatus
 * @param {() => void} o.offline  つながっていない状態に入った（画面の「切れている」の印と、承認の待ちの片付け）
 * @param {() => void} o.online   つながった
 * @param {(status: any) => void} o.versionMismatch  ホストの protocolVersion が合わない（1 回の不一致につき 1 回）
 * @param {number} [o.pollMs]      PC が起きていない間、見に行く間隔
 * @param {number} [o.retryGapMs]  画面に入るたびのやり直しの最短の間隔
 */
export function createPlusHostLink({ plusHost, connStatus, offline, online, versionMismatch,
  setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now(),
  pollMs = 10_000, retryGapMs = 3000 }) {
  let phase = 'up';         // up（つながっている・まだ失敗していない）| notice（待っている・止まっている）| lost（切れた・止まった）
  let mismatched = false;
  let pending = false;      // 状態の変化を待たずに出した待ちの案内が出ている
  let lastRetry = -Infinity;
  let pollTimer = null;

  function enterPhase(next) {
    if (phase === next) return;
    const was = phase;
    phase = next;
    // 一度も開かなかった接続として数えない（数えると、Plus の入口に無い HTTP の確かめが走る）
    if (was === 'up') offline();
    if (next === 'lost') { connStatus.opened(); connStatus.closed(); }
  }

  function show(notice) {
    connStatus.setHostNotice({ ...notice, run: act });
  }
  function wait(id) {
    pending = true;
    enterPhase('notice');
    show({ id, wait: true });
  }

  function apply(status) {
    const { state } = status;
    if (state === 'ready') {
      phase = 'up'; mismatched = false; pending = false;
      clearTimer(pollTimer); pollTimer = null;
      connStatus.setHostNotice(null);
      connStatus.setRemoteState(null);
      connStatus.opened();
      online();
      return;
    }
    if (PENDING.has(state)) return;
    pending = false;
    clearTimer(pollTimer); pollTimer = null;
    const notice = noticeOf(status);
    // 止まっている・起動している最中のクラウドは案内にしない（送るときに起こす。起こせない理由だけは案内が残る）
    if (!notice && (state === 'cloud-starting' || state === 'cloud-stopped')) {
      connStatus.setHostNotice(null);
      connStatus.setRemoteState(null);
      // 止まった・切れた案内が出ていたなら、それも畳む（止まっているクラウドは案内にしない）
      const wasLost = phase === 'lost';
      enterPhase('notice');
      if (wasLost) connStatus.ready();
      return;
    }
    if (notice) {
      connStatus.setRemoteState(null);
      enterPhase('notice');
      show(notice);
      // 案内は替えずに見に行く（待ちの案内に替えると、10 秒ごとに点滅する）
      if (notice.poll) pollTimer = setTimer(() => { pollTimer = null; void plusHost.retry().catch(console.error); }, pollMs);
      return;
    }
    connStatus.setHostNotice(null);
    connStatus.setRemoteState(HELD[state] ?? null);
    if (state === 'version-mismatch' && !mismatched) {
      mismatched = true;
      versionMismatch(status);
    }
    enterPhase('lost');
  }

  /** 操作が状態を変えずに返ったとき、待ちの案内のまま残さない（今の状態から出し直す） */
  async function run(task) {
    try { await task(); } catch (error) { console.error(error); }
    if (pending) { pending = false; apply(plusHost.status); }
  }

  function act(action) {
    if (action === 'start') {
      const { status } = plusHost;
      if (status.state === 'cloud-stopped' && status.reason && !COULD_NOT_START[status.reason] && !canWake(status, now())) {
        return run(() => { wait('connecting'); return plusHost.retry(); });
      }
      return run(() => { wait('starting'); return plusHost.wakeCloud(); });
    }
    if (action === 'retry') return run(() => { wait('connecting'); return plusHost.retry(); });
    // PC の画面に許可の窓を出す（押されたときだけ。窓を出さない受け入れを断った PC にだけ出る）
    if (action === 'approve') return run(() => { wait('connecting'); return plusHost.approve(); });
  }

  const stopStatus = plusHost.subscribeStatus(apply);

  async function openWorkspace() {
    await plusHost.connect();
    const status = plusHost.status;
    // 組織では送信より前にチャンネルや bot を作る。既存のクラウドだけ初回接続時に起こす。
    if (status.tenant?.kind === 'organization' && !status.freshCloud && status.state === 'cloud-stopped'
      && !noticeOf(status) && canWake(status, now())) await act('start');
  }

  return {
    /**
     * 会話・Channels の画面に入ったとき。未接続なら始め、つなげていない状態（エラー・PC が起きていない…）なら 1 回やり直す。
     * つながっている・つなぐ途中・待ちの間は何もしない（connect() は今の接続を作り直すため）
     */
    enter() {
      const { state } = plusHost.status;
      if (state === 'idle') { void openWorkspace().catch(console.error); return; }
      if (!RETRY_ON_ENTER.has(state) || now() - lastRetry < retryGapMs) return;
      lastRetry = now();
      void plusHost.retry().catch(console.error);
    },
    /** 案内のボタン（connection-status の hostAction と同じ） */
    act,
    dispose() {
      clearTimer(pollTimer); pollTimer = null;
      stopStatus();
      plusHost.close();
    },
  };
}
