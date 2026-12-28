// 入力欄・一覧・作成画面で共有する組織のホストを読む。個人は null。
// 「つないだ」は Plus がホストごとに返す workspaces（共有）で決める（core/server.mjs の workspaceHosts）。
// ほかの人の共有変更は workspaceHostsChanged が届かない。組織を表示している間だけ補う。
import { currentWorkspaceId, currentWorkspaceName, currentWorkspaceReady, onCurrentWorkspace } from './current-workspace.mjs';

// 読み直しの間隔（回数 = 要素数）。起動直後の一時的な失敗と、サーバーが組織の種類を覚え直すのを待つ。合わせて約 15 秒で打ち切る
const WORKSPACE_HOSTS_RETRY_MS = [1000, 2000, 4000, 8000];
const TEAM_REFRESH_MS = 60_000;

/**
 * @param {object} o
 * @param {(command: string, args?: object) => Promise<any>} o.request 手元のサーバーへの問い合わせ
 * @param {() => boolean} o.enabled ホストを絞る画面か。false なら読まない
 * @param {boolean} [o.includePersonal] PC 版では個人でも一覧を取る
 * @param {() => void} [o.onError] 一覧の取得失敗を知らせる（続けて失敗しても 1 回）
 * @param {() => void} o.onChange 値が変わったとき（入力欄の描き直し）
 * @param {(workspaceId: string) => Promise<any> | any} [o.read] 値の読み方（既定は手元のサーバーの workspaceHosts。ブラウザー版は Plus のホストの一覧から組む）
 * @param {() => Promise<void>} [o.refreshHosts] ブラウザー版で Plus の一覧を更新する（subscribeHosts が load を呼ぶ）
 * @param {{ addEventListener?: Function, document?: Document, setTimeout?: Function, clearTimeout?: Function }} [o.target] 出来事を受ける窓（試験で差し替える）
 * @param {number[]} [o.retryMs] 読めなかったとき・組織の違う答えのときの読み直しの間隔（ミリ秒。要素数が上限の回数。試験で差し替える）
 *   答えの pending: true は「ログインを読み終えていない」。0 台とは覚えず、workspaceHostsChanged で読み直す
 */
export function createWorkspaceHostGate({ request, enabled, onChange, onError, includePersonal = false, read = null, refreshHosts, target = globalThis.window, retryMs = WORKSPACE_HOSTS_RETRY_MS }) {
  /** @type {import('./workspace-hosts.mjs').WorkspaceHosts & { id: string } | null} */
  let value = null;
  let personalHosts = null;
  let seq = 0;

  let pending = null;
  let retryTimer = null;
  let timer, overdue = false;
  let reported = false;
  function schedule() {
    if (currentWorkspaceId() && enabled()) timer = target?.setTimeout?.(check, TEAM_REFRESH_MS);
  }

  async function check() {
    if (!currentWorkspaceId() || !enabled()) return;
    overdue = Boolean(target?.document?.hidden);
    if (overdue) return;
    if (refreshHosts) {
      const before = seq;
      try { await refreshHosts(); } finally {
        if (seq === before) schedule(); // 一覧を受け取れなかった
      }
    } else {
      pending = refresh(0, true);
    }
  }
  target?.document?.addEventListener('visibilitychange', () => { if (overdue) void check(); });
  function load() {
    clearTimeout(retryTimer);
    retryTimer = null;
    pending = refresh(0);
    return pending;
  }

  // 読めなかった・組織の違う答えが返ったときは、間隔を置いて数回だけ読み直す（起動の直後は一時的に届かない・サーバーが種類を覚え直す途中で個人と答えることがある）。
  // 回数に上限を付ける。切り替え・出来事・手動の load はこの数え直しを打ち切って最初からにする
  function scheduleRetry(attempt) {
    if (attempt >= retryMs.length) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      pending = refresh(attempt + 1);
    }, retryMs[attempt]);
    retryTimer?.unref?.();
  }

  async function refresh(attempt, background = false) {
    const mine = ++seq;
    target?.clearTimeout?.(timer);
    overdue = false;
    const workspaceId = currentWorkspaceId();
    // 同じ個人ワークスペースの再取得中に、ほかの PC の接続通知でクラウドが一覧から消えないようにする。
    if (workspaceId || !currentWorkspaceReady() || !enabled()) personalHosts = null;
    if ((!workspaceId && !(includePersonal && currentWorkspaceReady())) || !enabled()) {
      if (value !== null) { value = null; onChange(); }
      return;
    }
    // request/read が同期で投げても（手元のサーバーにまだつないでいない等）、読めなかったのと同じに扱う（load の Promise を reject させない）
    let failure = null;
    const answer = await Promise.resolve().then(() => read ? read(workspaceId) : request('workspaceHosts', {}))
      .catch(error => { failure = error; return null; });
    if (mine !== seq) return;
    if (answer?.pending) { if (background) schedule(); return; }
    const same = workspaceId && typeof answer?.workspaceId === 'string' && answer.workspaceId.toLowerCase() === workspaceId.toLowerCase();
    const answered = Array.isArray(answer?.hosts);
    const valid = same && answered;
    if (valid || background) schedule();
    if (background && !valid) return; // 一時的に届かなくても、表示中の一覧を空にしない
    if (answered) reported = false;
    else if (!reported) { reported = true; onError?.(); }
    // 個人で読めなかったときは、前に読めた一覧を残す。別のワークスペースの答えは使わない（workspaceScope が組織の候補を空にする）
    if (answered || workspaceId) personalHosts = answered && !workspaceId && !answer.workspaceId ? answer.hosts : null;
    const next = same ? {
      id: workspaceId,
      name: currentWorkspaceName() || workspaceId,
      localShared: answer.localShared === true,
      ...(answer.localAccepts !== undefined && { localAccepts: answer.localAccepts === true, localNeedsFolder: answer.localNeedsFolder === true }),
      pcNotAllowed: answer.pcNotAllowed === true,
      hosts: Array.isArray(answer.hosts) ? answer.hosts : [],
    } : null;
    if (valid && JSON.stringify(next) === JSON.stringify(value)) return;
    value = next;
    onChange();
    // 個人は失敗だけ読み直す（読めた 0 台はそのまま）。host_only は恒久の断りなので、読み直しても変わらない
    if (!valid && failure?.code !== 'host_only' && (workspaceId || failure)) scheduleRetry(attempt);
  }

  onCurrentWorkspace(() => { void load(); });
  // 選択の HTTP 応答が先に届くと、上の読み取りは旧接続の切断に巻き込まれる。
  // 通知の移動先や最初のチャンネルが settled() を待つ前に、新接続で読み直す。
  target?.addEventListener?.('pleiad:workspace-switched', () => { void load(); }, { capture: true });
  target?.addEventListener?.('pleiad:workspace-hosts-changed', () => { void load(); });

  return {
    load,
    get personalHosts() { return currentWorkspaceReady() && !currentWorkspaceId() ? personalHosts : null; },
    async settled() {
      while (pending) {
        const reading = pending;
        await reading;
        if (pending === reading) pending = null;
      }
    },
    /**
     * 組織、または PC 版でほかのホストも選べるときは、初回送信まで会話を作らない。
     * 選択がまだ読めていない間も真（起動の直後。個人と分かるまでは組織かもしれないとして扱う）
     */
    get active() { return enabled() && (!currentWorkspaceReady() || Boolean(currentWorkspaceId())
      || (includePersonal && personalHosts?.length > 0)); },
    /** 今の組織のホスト（組織でない・読めていないときは null）。ワークスペースを切り替えた直後の古い値は返さない */
    get value() {
      const id = currentWorkspaceId();
      return value && id && value.id.toLowerCase() === id.toLowerCase() ? value : null;
    },
  };
}
