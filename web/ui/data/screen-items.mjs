// 画面が読むチャンネル・bot・見出し・ルーティンの定義の読み元。保存先（自分の中継・Pleiad Plus）の写し（relay/items/mirror.mjs）を持つ。
// 使う保存先が無ければ list は null を返し、画面は今までどおりホストに聞く。DOM にも Node にも触らない。
// relay/ の写しを読むので束の側に置く（素のまま配る web/*.mjs は web/ の外を読めない）。画面の側は generated/react.mjs から受ける。
// 記憶と履歴は読まない（記憶のページはホストに聞く）。未読の数と最後の投稿は正本に無いので、ホストの答えを使う。
import { CLOSED } from '../../../relay/items/contract.mjs';
import { createMirror } from '../../../relay/items/mirror.mjs';
import { ITEMS_CACHE_KEY } from '../../items/cache-key.mjs';
import { createItemsClient } from '../../../relay/items/client.mjs';
import { bridgeWatch, mobileStores } from '../../rows/sources.mjs';

export { ITEMS_CACHE_KEY };
export const SCREEN_KINDS = Object.freeze(['channel', 'heading', 'bot', 'bot_host', 'todo', 'routine']);
// 画面が読むのは個人の物だけ。区切りは置き場が資格から決めるので、ここの値は書く形の検査にだけ使う
const SCOPE = Object.freeze({ workspaceId: null, ownerUid: 'owner' });
const VIEWER = Object.freeze({ uid: 'owner' });
/** この返事の保存先には正本の口が無い。次の sync まで聞き直さない */
const ABSENT = new Set(['NOT_FOUND', 'NO_STORAGE']);

const placeOf = ({ read, write, watch }) => ({
  read: (_scope, _viewer, query) => read(query),
  write: (_scope, _viewer, items) => write(items),
  watch: async (_scope, _viewer, onChange) => watch(onChange),
});

/**
 * 保存先の置き場。Pleiad Plus を先に並べる。変化の合図は一覧の行と同じ線
 * @param {{ mobile?: { rows?: object } | null, desktop?: { rowStores?: object } | null, plusHost?: { rowStore?: { key: string, send: Function } | null } | null }} o web/rows/sources.mjs の storedRows と同じ
 * @returns {Promise<{ key: string, place: object }[]>}
 */
export async function storedPlaces({ desktop = null, plusHost = null, mobile = null }) {
  const bridge = desktop?.rowStores;
  if (bridge) {
    const found = await bridge.list();
    return [...found.filter(s => s.via === 'plus'), ...found.filter(s => s.via !== 'plus')].map(({ key }) => {
      const call = async (name, body) => {
        const reply = await bridge.call(key, name, body);
        if (!reply.ok) throw Object.assign(new Error(`items: ${reply.code}`), { code: reply.code });
        return reply.result;
      };
      return { key, place: placeOf({ read: query => call('itemsRead', query), write: items => call('itemsWrite', items), watch: bridgeWatch(bridge, key) }) };
    });
  }
  const key = plusHost?.rowStore?.key;
  if (!key) return (await mobileStores(mobile)).filter(s => s.items)
    .sort((a, b) => Number(b.plus) - Number(a.plus))
    .map(({ key, send }) => ({ key, place: createItemsClient(send) }));
  // つなぎ直すと send は作り直される。別のアカウントに替わったら、前の人の読み元としては送らない
  const send = async (route, init) => {
    const store = plusHost.rowStore;
    if (store?.key !== key) throw Object.assign(new Error('items: not signed in'), { code: 'UNAUTHORIZED' });
    return store.send(route, init);
  };
  return [{ key, place: createItemsClient(send) }];
}

/**
 * 画面の読み元。個人のワークスペースで、画面に出す物が入っている保存先があれば、それを使う（Plus が先）。
 * 移った先がある保存先（closed.to）は使わない。
 * @param {object} o
 * @param {() => Promise<{ key: string, place: object }[]>} o.places storedPlaces。ホストやログインが変わったら sync で呼び直す
 * @param {() => string|null} [o.workspaceId] 見ているワークスペース（null は個人）
 * @param {Pick<Storage, 'getItem'|'setItem'>|null} [o.storage] 控えを残す先
 * @param {(error: unknown) => void} [o.onError]
 */
export function createScreenItems({ places, workspaceId = () => null, storage = null, onError = () => {} }) {
  const held = new Map();   // 鍵 → { mirror, place, off, stopped }
  const listeners = new Set();
  let order = [], syncing = null, again = false, closed = false;

  const notify = () => { for (const listener of listeners) try { listener(); } catch (error) { onError(error); } };

  const readDisk = () => { try { return JSON.parse(storage.getItem(ITEMS_CACHE_KEY)) ?? {}; } catch { return {}; } };
  const writeDisk = all => storage.setItem(ITEMS_CACHE_KEY, JSON.stringify(all));
  const diskOf = key => storage && {
    load: () => readDisk()[key] ?? null,
    save({ copy, ...state }) {
      if (!held.has(key)) return; // ログアウト後に close が書き戻す控えは捨てる
      const all = readDisk();
      if (copy) state.copy = copy();
      writeDisk({ ...all, [key]: { ...all[key], ...state } });
    },
  };

  function active() {
    if (!order.length || workspaceId() !== null) return null;
    for (const key of order) {
      const entry = held.get(key);
      if (entry?.selected && !entry.mirror.get(CLOSED, CLOSED)?.data.to) return entry.mirror;
    }
    return null;
  }

  function open({ key, place }) {
    const entry = { place, stopped: false };
    entry.mirror = createMirror({ key, scope: SCOPE, viewer: VIEWER, kinds: SCREEN_KINDS, disk: diskOf(key), onError(error) {
      if (ABSENT.has(error?.code) && !entry.stopped) {
        entry.stopped = true;
        queueMicrotask(() => { if (held.get(key) === entry) void entry.mirror.connect(null); });
      }
      onError(error);
    } });
    // 一度使い始めた保存先は、最後の 1 件を消した時にもホストの古い一覧へ戻さない。
    const select = () => { entry.selected ||= SCREEN_KINDS.some(kind => entry.mirror.list(kind).length); };
    select();
    entry.off = entry.mirror.onChange(() => { select(); notify(); });
    held.set(key, entry);
    void entry.mirror.connect(place);
  }

  async function reconcile() {
    const found = await places();
    if (closed) return;
    const keys = new Set(found.map(p => p.key));
    let changed = found.some(({ key }, i) => order[i] !== key);
    for (const [key, entry] of held) {
      if (keys.has(key)) continue;
      held.delete(key);
      entry.off();
      entry.mirror.close();
      changed = true;
    }
    for (const one of found) {
      const entry = held.get(one.key);
      if (!entry) { open(one); changed = true; }
      else if (entry.stopped) { entry.stopped = false; void entry.mirror.connect(entry.place); }
    }
    order = found.map(p => p.key);
    // ログアウトした保存先の控えは残さない。1 つも分からない時（起動直後・つながらない）は消さない
    if (storage && keys.size) {
      const all = readDisk();
      const kept = Object.entries(all).filter(([key]) => keys.has(key));
      if (kept.length !== Object.keys(all).length) try { writeDisk(Object.fromEntries(kept)); } catch (error) { onError(error); }
    }
    if (changed) notify();
  }

  /** 見出しの 1 回の書き込み。保存先を使っていなければ false */
  async function writeHeadings(build) {
    const mirror = active();
    if (!mirror) return false;
    await mirror.write(build);
    return true;
  }

  return {
    /** 保存先を調べ直す。起動と、ホスト・ログイン・ワークスペースが変わった時に呼ぶ */
    sync() {
      if (closed) return Promise.resolve();
      if (syncing) { again = true; return syncing; }
      syncing = (async () => {
        do { again = false; await reconcile(); } while (again && !closed);
      })().catch(onError).finally(() => { syncing = null; });
      return syncing;
    },

    /** 使っている写し。使う保存先が無ければ null。細かい書き込みは mirror.write を使う */
    current: active,

    /**
     * @param {string} kind SCREEN_KINDS の 1 つ
     * @returns {(object & { id: string })[]|null} null は使う保存先が無い（今までどおりホストに聞く）
     */
    list(kind) {
      return active()?.list(kind).map(({ id, data }) => ({ ...data, id })) ?? null;
    },

    /** @param {() => void} listener 読み元の中身が変わった時。返り値でやめる */
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /**
     * 1 件の欄を書き換える（チャンネル・bot の名前など）。ホストが全部止まっていても書ける。
     * @returns {Promise<boolean>} false は、使う保存先が無いか、その物が保存先に無い（今までどおりホストに頼む）。
     *   書けなければ ItemError（OFFLINE・CLOSED など）
     */
    async update(kind, id, patch) {
      const mirror = active();
      if (!mirror) return false;
      let found = false;
      await mirror.write(seen => {
        const at = seen.get(kind, id);
        found = Boolean(at);
        return at ? [seen.change(kind, id, { ...at.data, ...patch, ...kind === 'bot' && { updatedAt: Date.now() } })] : [];
      });
      return found;
    },

    /** 見出しの改名。行き先の見出しがあれば、そちらに寄せる @returns {Promise<boolean>} */
    renameHeading: (from, to) => writeHeadings(seen => {
      const at = from === to ? null : seen.get('heading', from);
      if (!at) return [];
      const target = seen.get('heading', to)?.data;
      const createdAt = [at.data.createdAt, target?.createdAt].filter(Boolean).sort()[0];
      const data = target ? { ...at.data, ...target, icon: target.icon || at.data.icon,
        order: Math.min(at.data.order, target.order), ...(createdAt && { createdAt }) } : at.data;
      return [seen.change('heading', from, null), seen.change('heading', to, data)];
    }),

    /** @returns {Promise<boolean>} */
    setHeadingIcon: (name, icon) => writeHeadings(seen => {
      const at = seen.get('heading', name);
      return [seen.change('heading', name, { ...at?.data, icon, order: at?.data.order ?? Date.now() })];
    }),

    /** @returns {Promise<boolean>} */
    addHeading: name => writeHeadings(seen => (seen.get('heading', name) ? [] : [seen.change('heading', name, { icon: '', order: Date.now(), createdAt: new Date().toISOString() })])),

    /** @returns {Promise<boolean>} */
    removeHeading: name => writeHeadings(seen => (seen.get('heading', name) ? [seen.change('heading', name, null)] : [])),

    /**
     * ホストの状態の一覧（listStatuses の行）に、保存先の見出しを重ねる。順・アイコン・器が残るかは保存先が決め、件数はホストの物。
     * 使う保存先が無ければ、渡した配列をそのまま返す
     * @param {{ status: string }[]} statuses
     */
    withHeadings(statuses) {
      const mirror = active();
      if (!mirror) return statuses;
      const headings = mirror.list('heading').sort((a, b) => a.data.order - b.data.order || (a.id < b.id ? -1 : 1));
      const counted = new Map(statuses.map(row => [row.status, row]));
      const named = new Set(headings.map(h => h.id));
      return [
        ...headings.map(h => ({ count: 0, currentCount: 0, ...counted.get(h.id), status: h.id, kept: true, icon: h.data.icon || null })),
        ...statuses.filter(row => !named.has(row.status)).map(row => ({ ...row, kept: false })),
      ];
    },

    close() {
      closed = true;
      for (const entry of held.values()) { entry.off(); entry.mirror.close(); }
      held.clear();
      listeners.clear();
    },
  };
}
