// 行の保存のお知らせを持ち主が見た記録（設定 rowsNoticeShown）を、個人のクラウドのホストへ足す。
// クラウドを PC の画面の一覧から使う人には、クラウドの画面の案内が出ないため。記録は行き先（Plus のアカウントの uid）で、
// クラウドが持ち主に案内する行き先と一致した分だけを渡す。
// @ts-check
import { isOwnHost } from '../host-ref.mjs';

/**
 * @param {object} o
 * @param {() => { id: string, state: string }[]} o.hosts 今見ているワークスペースのホスト
 * @param {(hostId: string) => { cloud: boolean, request: (op: string, args: object) => Promise<any> }} o.connectionOf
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
    const seen = await shown().catch(() => []);
    if (!seen?.some(uid => uid !== 'relay')) return;
    await Promise.all(clouds.map(async ({ id }) => {
      const link = connectionOf(id);
      const status = await link.request('remote.status', {}).catch(() => null);
      const uid = status?.rowsNotice?.destinations?.find((/** @type {string} */ d) => d !== 'relay' && seen.includes(d));
      if (!uid || done.has(id) || workspaceId() || !hosts().some(h => h.id === id && h.state === 'ready')) return;
      done.add(id);
      await link.request('settings.set', { key: 'rowsNoticeShown', value: [uid] }).catch(() => done.delete(id));
    }));
  };
}
