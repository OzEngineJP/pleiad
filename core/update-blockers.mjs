// 更新・再起動を止める理由と、人を待つカードの扱いの正本。
// 新しい止め方・新しい待ち種別を足すときは、ここで「なぜ引き継げないか」「どこに見えるか」を先に決める。
// tests/lint-update-blockers.mjs と tests/unit/update-blocker-contract.mjs が、表に無い止め方・見えない止め方を CI で落とす。

const reason = (layer, i18nKey, handover, surface, preNotice, retryable, extra = {}) => Object.freeze({
  layer, i18nKey, handover, surface, preNotice, retryable, ...extra,
});

/**
 * 更新を止める理由。key は update-lock の答え（reasons[].id）にも使う。
 * layer: server / desktop / renderer。handover: なぜ引き継がず止めるのか。
 * surface: sessions（開ける会話を必ず返す）/ fixed-guidance（会話でなく案内を返す）。
 * preNotice: 更新を押す前の印（running の updateStops）に載せる長期の理由か。
 * retryable: desktop/switch.cjs が自動でやり直すか（auto / manual / none）。
 * drain: true のものは、新規着手を止めて短時間だけ終わるのを待ってから改めて判じる過渡期の理由。
 */
export const UPDATE_BLOCKER_REASONS = Object.freeze({
  turns: reason('server', 'server:updateLock.turns', 'cannot-preserve', 'sessions', true, 'manual'),
  nonResumable: reason('server', 'server:updateLock.nonResumable', 'cannot-preserve', 'sessions', true, 'manual'),
  truncated: reason('server', 'server:updateLock.truncated', 'cannot-preserve', 'sessions', true, 'manual'),
  approvals: reason('server', 'server:updateLock.approvals', 'cannot-preserve', 'sessions', true, 'manual'),
  delegation: reason('server', 'server:updateLock.delegation', 'cannot-preserve', 'sessions', true, 'manual'),
  background: reason('server', 'server:updateLock.background', 'cannot-preserve', 'sessions', true, 'manual'),
  steer: reason('server', 'server:updateLock.steer', 'drain-timeout', 'sessions', false, 'auto', { drain: true }),
  switching: reason('server', 'server:updateLock.switching', 'drain-timeout', 'sessions', false, 'auto', { drain: true }),
  turnPreparing: reason('server', 'server:updateLock.turnPreparing', 'drain-timeout', 'sessions', false, 'auto', { drain: true }),
  operation: reason('server', 'server:updateLock.operation', 'drain-timeout', 'fixed-guidance', false, 'auto', { drain: true }),
  other: reason('server', 'server:updateLock.other', 'drain-timeout', 'fixed-guidance', false, 'auto', { drain: true }),

  unsupportedStore: reason('desktop', 'desktop:lifecycle.store', 'env-constraint', 'fixed-guidance', false, 'none'),
  unsupportedDistribution: reason('desktop', 'desktop:lifecycle.distribution', 'env-constraint', 'fixed-guidance', false, 'none'),
  unsupportedIndependent: reason('desktop', 'desktop:lifecycle.independent', 'env-constraint', 'fixed-guidance', false, 'none'),
  updateUnavailable: reason('desktop', 'desktop:update.unavailable', 'env-constraint', 'fixed-guidance', false, 'none'),
  updateBusy: reason('desktop', 'desktop:update.busy', 'drain-timeout', 'fixed-guidance', false, 'auto', { drain: true }),
  updateNotDownloaded: reason('desktop', 'desktop:update.notDownloaded', 'env-constraint', 'fixed-guidance', false, 'manual'),
  versionChanged: reason('desktop', 'desktop:lifecycle.versionChanged', 'env-constraint', 'fixed-guidance', false, 'manual'),
  serverVersionRetry: reason('desktop', 'desktop:lifecycle.serverVersionRetry', 'env-constraint', 'fixed-guidance', false, 'auto'),
  serverVersionPending: reason('desktop', 'desktop:lifecycle.serverVersionPending', 'env-constraint', 'fixed-guidance', false, 'auto'),
  draftNotKept: reason('renderer', 'ui:app.update.draftNotKept', 'cannot-preserve', 'fixed-guidance', false, 'manual'),
  runningCheckFailed: reason('desktop', 'desktop:errors.runningCheckFailed', 'env-constraint', 'fixed-guidance', false, 'auto'),
  lifecycleDisconnected: reason('server', 'server:lifecycle.disconnected', 'env-constraint', 'fixed-guidance', false, 'auto'),
});

export const UPDATE_BLOCKER_REASON_KEYS = Object.freeze(Object.keys(UPDATE_BLOCKER_REASONS));

const card = (blocksUpdate, visibleIn, extra = {}) => Object.freeze({ blocksUpdate, visibleIn: Object.freeze(visibleIn), ...extra });

/**
 * runtime.waiting に入るカードの種別。kind は登録時の必須タグ。
 * blocksUpdate は「この種別の元カードが、状況によって更新を止められるか」。中継の写し・複製と、ターンを止めない detached は false。
 * visibleIn は利用者に見える場所（runningWork / inbox / blockers / card）。blocksUpdate の種別は、開ける場所（blockers か inbox）を必ず持つ。
 * copyOf は複製・写しの印。attachToTurn は保持役の札へ乗せてよい元カードの印。countsAsWork は実行中の承認待ちの数に入れる印。
 */
export const WAITING_CARD_POLICY = Object.freeze({
  nativeReplayable: card(true, ['runningWork', 'inbox', 'blockers', 'card'], { countsAsWork: true, attachToTurn: true }),
  serverMcpTool: card(true, ['runningWork', 'inbox', 'blockers', 'card'], { countsAsWork: true, attachToTurn: true }),
  chromeHandoff: card(true, ['runningWork', 'inbox', 'blockers', 'card'], { countsAsWork: true, attachToTurn: true }),
  detachedSetting: card(false, ['runningWork', 'inbox', 'card'], { countsAsWork: false, attachToTurn: false }),
  detachedSecret: card(false, ['runningWork', 'inbox', 'card'], { countsAsWork: false, attachToTurn: false }),
  detachedThreadCwd: card(false, ['runningWork', 'inbox', 'card'], { countsAsWork: false, attachToTurn: false }),
  localRelay: card(false, ['runningWork', 'inbox', 'card'], { copyOf: 'local', countsAsWork: false, attachToTurn: false }),
  remoteRelay: card(false, ['runningWork', 'inbox', 'card'], { copyOf: 'remote', countsAsWork: false, attachToTurn: false }),
});

export function waitingCardPolicy(kind) {
  return WAITING_CARD_POLICY[kind] ?? null;
}

/** runtime.waiting へ登録するカードの kind。payload と待ちの属性から一意に決める（呼び出し側で手書きしない） */
export function waitingCardKind({ payload = {}, relay = false, remote = null, detached = false, replayable = false } = {}) {
  if (remote) return 'remoteRelay';
  if (relay) return 'localRelay';
  if (detached) {
    if (payload.secretRequest) return 'detachedSecret';
    if (payload.thread) return 'detachedThreadCwd';
    return 'detachedSetting';
  }
  if (payload.browserHandoff || payload.chromeWait) return 'chromeHandoff';
  if (replayable) return 'nativeReplayable';
  return 'serverMcpTool';
}

export function assertWaitingCardKind(kind) {
  if (!WAITING_CARD_POLICY[kind]) throw new Error(`undeclared waiting card kind: ${String(kind)}`);
  return kind;
}

/** 更新を止める側でだけ使う待ち（中継の写し・複製と detached は除く） */
export function waitBlocksUpdate(wait) {
  const policy = waitingCardPolicy(wait?.kind);
  return Boolean(policy?.blocksUpdate);
}

/** 実行中の承認待ちの件数に入れる待ちか（中継の写し・複製は入れない） */
export function waitCountsAsWork(wait) {
  return waitingCardPolicy(wait?.kind)?.countsAsWork === true;
}

/** 保持役の札に乗せる、会話のターンが開いた元の待ちか */
export function waitAttachesToTurn(wait) {
  return waitingCardPolicy(wait?.kind)?.attachToTurn === true;
}
