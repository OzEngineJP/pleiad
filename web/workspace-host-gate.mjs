// 組織のワークスペースで、入力欄が使ってよいホスト（その組織につないだホスト）を手元のサーバーから読んで持つ。
// 読むのはデスクトップの手元（この PC が本当に手元）で、組織のワークスペースを選んでいるときだけ。個人・ブラウザーの土台は null（今のまま）。
// 「つないだ」は Plus がホストごとに返す workspaces（共有）で決める（core/server.mjs の workspaceHosts）。
// 読み直すのは、ワークスペースを切り替えたときと、この PC の共有を変えたとき（出来事 workspaceHostsChanged）。
import { currentWorkspaceId, currentWorkspaceName, currentWorkspaceReady, onCurrentWorkspace } from './current-workspace.mjs';

/**
 * @param {object} o
 * @param {(command: string, args?: object) => Promise<any>} o.request 手元のサーバーへの問い合わせ
 * @param {() => boolean} o.enabled ホストを絞る画面か。false なら読まない
 * @param {() => void} o.onChange 値が変わったとき（入力欄の描き直し）
 * @param {(workspaceId: string) => Promise<any> | any} [o.read] 値の読み方（既定は手元のサーバーの workspaceHosts。ブラウザー版は Plus のホストの一覧から組む）
 * @param {{ addEventListener?: Function }} [o.target] 出来事を受ける窓（試験で差し替える）
 */
export function createWorkspaceHostGate({ request, enabled, onChange, read = null, target = globalThis.window }) {
  /** @type {import('./workspace-hosts.mjs').WorkspaceHosts & { id: string } | null} */
  let value = null;
  let seq = 0;

  async function load() {
    const mine = ++seq;
    const workspaceId = currentWorkspaceId();
    if (!workspaceId || !enabled()) {
      if (value !== null) { value = null; onChange(); }
      return;
    }
    // request/read が同期で投げても（手元のサーバーにまだつないでいない等）、読めなかったのと同じに扱う（load の Promise を reject させない）
    const answer = await Promise.resolve().then(() => read ? read(workspaceId) : request('workspaceHosts', {})).catch(() => null);
    if (mine !== seq) return;
    // 読めなかったとき・別のワークスペースの答えは使わない（画面では絞らず、サーバーが送るときに確かめる）
    const same = typeof answer?.workspaceId === 'string' && answer.workspaceId.toLowerCase() === workspaceId.toLowerCase();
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
    /**
     * この PC が手元で、組織のワークスペースを選んでいる（ホストの答えが届く前でも真）。
     * 選択がまだ読めていない間も真（起動の直後。個人と分かるまでは組織かもしれないとして扱う）
     */
    get active() { return enabled() && (!currentWorkspaceReady() || Boolean(currentWorkspaceId())); },
    /** 今の組織のホスト（組織でない・読めていないときは null）。ワークスペースを切り替えた直後の古い値は返さない */
    get value() {
      const id = currentWorkspaceId();
      return value && id && value.id.toLowerCase() === id.toLowerCase() ? value : null;
    },
  };
}
