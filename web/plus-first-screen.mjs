// Plus のブラウザーの最初の画面（docs/design-system.md「PC の窓」）。
// 既定は、クラウドのホスト（Pleiad Agent の環境）の会話の画面（chats）。前回 Pages を開いたまま閉じた人には Pages。
// URL が ?page= で Pages を指しているときは、いつもそれが先。設定は覚えない（設定は「戻る」先の画面があり、最初の画面にはしない）。
const KEY = 'pleiad.plusFirstScreen.v1';

/**
 * @param {object} [o]
 * @param {Pick<Storage, 'getItem' | 'setItem'>} [o.storage]
 */
export function createFirstScreen({ storage = globalThis.localStorage } = {}) {
  const read = () => { try { return storage?.getItem(KEY) ?? ''; } catch { return ''; } };
  return {
    /**
     * 最初の画面の住所。起動の URL に ?page=（と ?view=）があればその Pages、なければ前回の画面（Pages か、それ以外は会話）
     * @param {{ page?: string | null, view?: string | null }} [query]
     */
    route({ page = null, view = null } = {}) {
      if (page) return { area: 'pages', path: [page, ...(view ? [view] : [])] };
      return read() === 'pages' ? { area: 'pages', path: [] } : { area: 'chats', path: [] };
    },
    /** 画面を移ったとき（pages・chats・channels を覚える。設定・拡張の画面は覚えない） */
    remember(route) {
      const area = route?.area === 'pages' ? 'pages' : route?.area === 'chats' || route?.area === 'channels' ? 'chats' : '';
      if (!area) return;
      try { storage?.setItem(KEY, area); } catch { /* 覚えられなくても動く */ }
    },
  };
}
