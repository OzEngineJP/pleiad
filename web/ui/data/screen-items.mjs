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
const VIEWER = Object.freeze({ uid: 'owner' });
/** この返事の保存先には正本の口が無い。次の sync まで聞き直さない */
const ABSENT = new Set(['NOT_FOUND', 'NO_STORAGE']);

/** 一覧の行と同じ資格と変化の合図を使う。target は place.status の current.id。 */
export async function storedPlaces({ desktop = null, plusHost = null, mobile = null, target = null }) {
  const bridge = desktop?.rowStores;
  if (bridge) {
    const found = await bridge.list(target);
    return found.map(({ key, selected, via }) => {
      const call = async (name, body) => {
        const reply = await bridge.call(key, name, body);
        if (!reply.ok) throw Object.assign(new Error(`items: ${reply.code}`), { code: reply.code });
        return reply.result;
      };
      return { key, target: selected ? target : null, via, place: {
        read: ({ workspaceId }, _viewer, value) => call('itemsRead', { workspaceId, value }),
        write: ({ workspaceId }, _viewer, value) => call('itemsWrite', { workspaceId, value }),
        watch: async (_scope, _viewer, change) => bridgeWatch(bridge, key)(change),
      } };
    });
  }
  const key = plusHost?.rowStore?.key;
  if (!key) return (await mobileStores(mobile, target)).filter(s => s.items)
    .map(({ key, send, via, selected }) => ({ key, via, target: selected ? target : null, place: createItemsClient(send) }));
  // つなぎ直すと send は作り直される。別のアカウントに替わったら、前の人の読み元としては送らない
  const send = async (route, init) => {
    const store = plusHost.rowStore;
    if (store?.key !== key) throw Object.assign(new Error('items: not signed in'), { code: 'UNAUTHORIZED' });
    return store.send(route, init);
  };
  return [{ key, target: key, via: 'plus', place: createItemsClient(send) }];
}

/**
 * 個人は手元のホストが選んだ保存先（ブラウザー版は Plus）、組織は Plus のその組織。
 * 同時に購読するのは表示中の 1 つだけ。控えは接続先・アカウント・組織ごとに分ける。
 */
export function createScreenItems({ places, status, hostId = () => null, account, throughHost,
  workspaceId = () => null, storage = null, onError = () => {} }) {
  const listeners = new Set();
  let uid;
  let entry, last, generation = 0, closed = false;
  const notify = () => { for (const listener of listeners) try { listener(); } catch (error) { onError(error); } };
  const readDisk = () => { try { return JSON.parse(storage.getItem(ITEMS_CACHE_KEY)) ?? {}; } catch { return {}; } };
  function save(all) {
    try { storage?.setItem(ITEMS_CACHE_KEY, JSON.stringify(all)); } catch (error) { onError(error); }
  }

  const matches = () => entry && entry.workspace === workspaceId() && entry.account === account?.() && entry.host === hostId();
  const pending = () => matches() && !entry.mirror.initialized ? (entry.failed ? 'down' : 'loading') : null;
  function active() {
    if (!matches()) return null;
    const { mirror, workspace } = entry;
    if (throughHost && entry.stopped) return null;
    if (mirror.get(CLOSED, CLOSED)?.data.to) return null;
    // 組織で一度も書き込みがない間だけホストの答えを使う。移行の印だけでも番号が進む。
    if (!mirror.initialized || (workspace && !mirror.seq)) return null;
    return mirror;
  }

  function drop() {
    const old = entry;
    old?.off();
    old?.mirror.close();
    entry = null;
  }

  async function sync() {
    if (closed) return;
    const run = ++generation, workspace = workspaceId(), user = account?.(), host = hostId();
    if (entry && (entry.workspace !== workspace || entry.account !== user || entry.host !== host)) {
      drop();
      notify();
    }
    const current = !workspace && status ? await status().then(s => s.current).catch(() => null) : null;
    const known = last ?? readDisk().last;
    const found = await places(current?.id ?? known?.current?.id);
    if (closed || generation !== run || workspace !== workspaceId() || account?.() !== user || host !== hostId()) return;
    const plus = found.find(p => p.via === 'plus');
    const identity = JSON.stringify([host, plus?.key ?? uid]);
    if (current) last = { identity, current: { id: current.id, kind: current.kind } };
    const selected = current ?? (known?.identity === identity ? known.current : null);
    const target = workspace || !status ? plus?.target : selected?.id;
    let source = workspace ? plus : found.find(p => target && p.target === target);
    if (!workspace && !source && !selected && (!status || throughHost)) source = plus ?? found[0];
    if (!source && host && throughHost && (workspace || selected && selected.kind !== 'this-pc')) {
      source = { ...throughHost(host, workspace, target), rowKind: workspace ? 'plus' : selected.kind };
    }
    const key = source && JSON.stringify([source.key, workspace, throughHost ? uid : null]);
    const switching = entry?.key !== key || entry?.stopped;
    if (switching) drop();
    const all = readDisk();
    if (storage) {
      const valid = new Set(found.map(p => p.key));
      if (source) valid.add(source.key);
      const keep = Object.fromEntries(Object.entries(all).filter(([, v]) => valid.has(v?.source)));
      if (last || all.last) keep.last = last ?? all.last;
      if (current && (all.last?.identity !== identity || all.last?.current?.id !== current.id) || Object.keys(keep).length !== Object.keys(all).length) save(keep);
    }
    if (!switching) {
      if (entry && throughHost && !entry.mirror.online) void entry.mirror.connect(source.place);
      return;
    }
    if (source) {
      const disk = !storage || throughHost && workspace && !uid ? null : {
        load: () => all[key],
        save(state) {
          if (entry?.key !== key) return;
          const cache = readDisk();
          const copy = state.copy?.();
          save({ ...cache, [key]: { ...cache[key], ...state, ...(copy && { copy }), source: source.key } });
        },
      };
      const mirror = createMirror({ key, scope: { workspaceId: workspace, ownerUid: 'owner' }, viewer: VIEWER,
        kinds: SCREEN_KINDS, disk, onError(error) {
          if (entry?.mirror === mirror && !mirror.initialized) { entry.failed = true; notify(); }
          if (entry?.mirror === mirror && ABSENT.has(error?.code)) {
            entry.stopped = true;
            void mirror.connect(null);
            notify();
          }
          onError(error);
        } });
      entry = { key, target, sourceKey: source.key, rowKind: source.rowKind, mirror, workspace, host, account: user, off: mirror.onChange(notify) };
      void mirror.connect(source.place);
    }
    notify();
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
    sync: () => sync().catch(onError),
    accountChanged(next) {
      if (account || uid === next && next !== undefined) return;
      uid = next;
      last = null;
      drop();
      notify();
      return sync().catch(onError);
    },
    workspaceId,
    pending,
    rowTarget: () => matches() ? entry.target : null,
    rowKind: () => matches() ? entry.rowKind : null,
    sourceKey: () => matches() && (active() || pending() || entry.rowKind) ? entry.sourceKey : null,
    localOnly: () => !workspaceId() && Boolean(status) && !active() && !pending() && !(matches() && entry.rowKind),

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
      drop();
      listeners.clear();
    },
  };
}
