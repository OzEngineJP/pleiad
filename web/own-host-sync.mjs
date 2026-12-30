// 自分のホストの口（手元の口・Plus のブラウザーでは土台のクラウド）の状態を追って、会話の一覧とエージェントの一覧を合わせる。
// 自分の ID は接続の hello（ready フレーム）か、Plus の土台のホストで分かる。クラウドが止まっていると ready は来ないので、
// Plus の状態の知らせでも口を張る。止まっている間は stopped-read で読める（一覧は sessionsOnly、エージェントは仮の 1 つ）。
import { hostAccessLost } from './host-connection.mjs';

/**
 * @param {object} ports
 * @param {() => string | null} ports.ownHostId 自分のホストの ID（まだ分からなければ null）
 * @param {(id: string) => any} ports.connectionOf そのホストの口（web/host-connection.mjs）
 * @param {(listener: (frame: any) => void) => (() => void) | undefined} ports.subscribeFrames 手元の口のフレーム（ready で自分の ID が分かる）
 * @param {(listener: (status: { state: string }) => void) => (() => void) | undefined} ports.subscribeStatus Plus の土台の状態
 * @param {{ invalidate(): void, refresh(options: object): Promise<unknown> }} ports.sessionList
 * @param {{ sessions: boolean, stoppedRetry: (() => unknown) | null }} ports.listLoaded
 * @param {{ sessions: unknown[], backends: unknown[] }} ports.state 入口の state（backends はエージェント欄の候補）
 * @param {() => void} ports.renderSessions
 * @param {(options: { replace: boolean }) => Promise<unknown>} ports.reloadBackends
 * @param {(state: string) => void} ports.onPlusState 止まる・起動中・起きた、のときの描き直し
 * @returns {() => void} 外す
 */
export function mountOwnHostSync(ports) {
  const { ownHostId, connectionOf, subscribeFrames, subscribeStatus, renderSessions, reloadBackends, onPlusState } = ports;
  // 一覧・表示の状態は入口が作り直すことがあるので、使うたびに ports から引く
  const sessionList = { invalidate: () => ports.sessionList.invalidate(), refresh: options => ports.sessionList.refresh(options) };
  const listLoaded = { get stoppedRetry() { return ports.listLoaded.stoppedRetry; }, set stoppedRetry(v) { ports.listLoaded.stoppedRetry = v; }, set sessions(v) { ports.listLoaded.sessions = v; } };
  let local = null;
  let lastState;
  // 止まっている間の一覧は、起こさずに読める仮の答え（agents.list は Pleiad エージェント 1 つ）。
  // 起きたら、手元に残した仮の一覧をホストの本物の答えに替える（一覧は 1 度読んだら読み直さないので、ここで読み直す）
  let stoppedBackends = false;
  const syncLocal = hostState => {
    if (hostState === lastState) return;
    if (local.canReadStopped) {
      // ready が来ない止まったクラウドでは、エージェントの一覧を読む完全更新が走らない。空のままならここで読む
      if (!stoppedBackends && !ports.state.backends?.length) void reloadBackends({ replace: true });
      stoppedBackends = true;
    } else if (stoppedBackends && hostState === 'ready') {
      stoppedBackends = false;
      void reloadBackends({ replace: true });
    }
    if (hostAccessLost(hostState) || local.canReadStopped || lastState === 'cloud-stopped') {
      sessionList.invalidate();
    }
    lastState = hostState;
    listLoaded.stoppedRetry = null;
    if (hostAccessLost(hostState)) {
      ports.state.sessions = [];
      listLoaded.sessions = false;
      renderSessions();
    }
    if (local.canReadStopped) {
      // 一覧の再取得ではなく停止への遷移で一度だけ、設定の控えを読む。
      void ports.sessionList.stoppedPrefs?.();
      const refresh = async () => {
        if (!local.canReadStopped) return;
        if (listLoaded.stoppedRetry) {
          listLoaded.stoppedRetry = null;
          renderSessions();
        }
        try { await sessionList.refresh({ sessionsOnly: true }); }
        catch {
          if (!local.canReadStopped) return;
          listLoaded.stoppedRetry = refresh;
          renderSessions();
        }
      };
      void refresh();
    }
  };
  let offLocal = () => {};
  const attachLocal = () => {
    if (local) return true;
    const id = ownHostId();
    if (!id) return false;
    local = connectionOf(id);
    offLocal = local.onState(syncLocal);
    syncLocal(local.state);
    return true;
  };
  const offHello = attachLocal() ? () => {} : subscribeFrames(frame => { if (frame.kind === 'ready' && attachLocal()) offHello?.(); }) ?? (() => {});
  const offStatus = subscribeStatus(({ state: plusState }) => {
    // 止まったクラウドは ready を出さない。Plus の土台のホストが分かった時点でつなぐ
    attachLocal();
    if (plusState === 'cloud-stopped' || plusState === 'cloud-starting' || plusState === 'ready') onPlusState(plusState);
  });
  return () => { offHello(); offLocal(); offStatus?.(); };
}
