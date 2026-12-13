// 入力欄・一覧・作成画面で共有する組織のホストを読む。個人は null。
// 「つないだ」は Plus がホストごとに返す workspaces（共有）で決める（core/server.mjs の workspaceHosts）。
// 読み直すのは、ワークスペースを切り替えたときと、この PC の共有を変えたとき（出来事 workspaceHostsChanged）。
import { currentWorkspaceId, currentWorkspaceName, currentWorkspaceReady, onCurrentWorkspace } from './current-workspace.mjs';

/**
 * @param {object} o
 * @param {(command: string, args?: object) => Promise<any>} o.request 手元のサーバーへの問い合わせ
 * @param {() => boolean} o.enabled ホストを絞る画面か。false なら読まない
 * @param {boolean} [o.includePersonal] PC 版では個人でも一覧を取る
 * @param {() => void} [o.onError] 一覧の取得失敗を知らせる
 * @param {() => void} o.onChange 値が変わったとき（入力欄の描き直し）
 * @param {(workspaceId: string) => Promise<any> | any} [o.read] 値の読み方（既定は手元のサーバーの workspaceHosts。ブラウザー版は Plus のホストの一覧から組む）
 * @param {{ addEventListener?: Function }} [o.target] 出来事を受ける窓（試験で差し替える）
 */
export function createWorkspaceHostGate({ request, enabled, onChange, onError, includePersonal = false, read = null, target = globalThis.window }) {
  /** @type {import('./workspace-hosts.mjs').WorkspaceHosts & { id: string } | null} */
  let value = null;
  let personalHosts = null;
  let seq = 0;

  let pending = null;
  function load() {
    pending = refresh();
    return pending;
  }

  async function refresh() {
    const mine = ++seq;
    const workspaceId = currentWorkspaceId();
    // 同じ個人ワークスペースの再取得中に、ほかの PC の接続通知でクラウドが一覧から消えないようにする。
    if (workspaceId || !currentWorkspaceReady() || !enabled()) personalHosts = null;
    if ((!workspaceId && !(includePersonal && currentWorkspaceReady())) || !enabled()) {
      if (value !== null) { value = null; onChange(); }
      return;
    }
    // request/read が同期で投げても（手元のサーバーにまだつないでいない等）、読めなかったのと同じに扱う（load の Promise を reject させない）
    const answer = await Promise.resolve().then(() => read ? read(workspaceId) : request('workspaceHosts', {})).catch(() => null);
    if (mine !== seq) return;
    if (!Array.isArray(answer?.hosts)) onError?.();
    // 読めなかったとき・別のワークスペースの答えは使わない（workspaceScope が組織の候補を空にする）
    personalHosts = !workspaceId && !answer?.workspaceId && Array.isArray(answer?.hosts) ? answer.hosts : null;
    const same = workspaceId && typeof answer?.workspaceId === 'string' && answer.workspaceId.toLowerCase() === workspaceId.toLowerCase();
    value = same ? {
      id: workspaceId,
      name: currentWorkspaceName() || workspaceId,
      localShared: answer.localShared === true,
      pcNotAllowed: answer.pcNotAllowed === true,
      hosts: Array.isArray(answer.hosts) ? answer.hosts : [],
    } : null;
    onChange();
  }

  onCurrentWorkspace(() => { void load(); });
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
      || (includePersonal && (personalHosts === null || personalHosts.length > 0))); },
    /** 今の組織のホスト（組織でない・読めていないときは null）。ワークスペースを切り替えた直後の古い値は返さない */
    get value() {
      const id = currentWorkspaceId();
      return value && id && value.id.toLowerCase() === id.toLowerCase() ? value : null;
    },
  };
}
