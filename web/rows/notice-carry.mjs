// 行の保存のお知らせを持ち主が見た記録（設定 rowsNoticeShown）を、個人のクラウドのホストへ足す。
// クラウドを PC の画面の一覧から使う人には、クラウドの画面の案内が出ないため。記録は行き先（Plus のアカウントの uid）で、
// クラウドは自分の持ち主の uid があるときだけ行を送る（ほかの人の共有のクラウドに足しても送らない）。
// @ts-check
import { isOwnHost } from '../host-ref.mjs';

/**
 * @param {object} o
 * @param {() => { id: string, state: string }[]} o.hosts 今見ているワークスペースのホスト
 * @param {(hostId: string) => { cloud: boolean, request: (command: string, args: object) => Promise<unknown> }} o.connectionOf
 * @param {() => string|null} o.workspaceId 見ているワークスペース（個人は null）
 * @param {() => Promise<string[]>} o.shown 自分のホストの記録
 */
export function createNoticeCarry({ hosts, connectionOf, workspaceId, shown }) {
  const done = new Set();
  return async function carry() {
    if (workspaceId()) return;
    // 書き込みは止まっているクラウドを起こすので、つながっている間だけ
    const clouds = hosts().filter(h => h.state === 'ready' && !isOwnHost(h.id) && !done.has(h.id) && connectionOf(h.id).cloud);
    if (!clouds.length) return;
    const value = (await shown().catch(() => [])).filter(destination => destination !== 'relay');
    if (!value.length) return;
    for (const { id } of clouds) {
      done.add(id);
      connectionOf(id).request('setPref', { key: 'rowsNoticeShown', value }).catch(() => done.delete(id));
    }
  };
}
