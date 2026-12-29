// ほかのホストの会話の行に、手元と同じ右クリックのメニュー（web/sidebar-menus.mjs）と移動・削除（web/sidebar-writes.mjs）を当てる。
// 部品は手元と同じもので、ここが替えるのは読み書きの先だけ（行・操作・語彙を、その会話のホストにする）。ホストごとに 1 組を、使うときに作る。
import { createRowConnectionMenu } from '../sidebar-menus.mjs';
import { endpointOf } from '../agent-connections.mjs';
import { pickMode } from '../mode-defaults.mjs';
import { placeKey } from '../host-ref.mjs';

/**
 * @param {object} o
 * @param {(overrides: object) => { writes: object, menus: object }} o.mount 手元と同じ部品を、読み書きの先を替えて組み立てる（web/sidebar-writes.mjs の mountFor）
 * @param {object} o.otherRows web/rows/other-rows.mjs
 * @param {(command: string, args: object, options?: object) => Promise<any>} o.requestHost
 * @param {Function} o.getAgents web/host-agents.mjs
 * @param {() => string|null} o.currentHostId 開いている会話のホスト
 * @param {() => string|null} o.currentId 開いている会話
 * @param {() => object|null} o.openRemote 開いている、ほかのホストの会話の行（web/open-remote-session.mjs）
 * @param {(id: string, hostId: string) => unknown} o.open
 * @param {(id: string) => unknown} o.closeDeleted 開いていた会話を消したときの片付け
 */
export function createHostSidebars({ mount, otherRows, requestHost, getAgents, getAccounts, createSidebarActions, currentHostId, currentId, openRemote, open, closeDeleted,
  loadVocab, effortsLoader, labelOf, sideNote, t }) {
  const hosts = new Map();

  function create(hostId) {
    const hostAgents = getAgents();
    const isCurrent = id => currentHostId() === hostId && currentId() === id;
    const rows = () => otherRows.view().rows.filter(row => row.hostId === hostId && !row.thread);
    const invoke = (command, args, options) => requestHost(command, { ...args, hostId }, options);
    const rename = (id, title) => {
      const row = otherRows.find(hostId, id);
      const send = () => invoke('setTitle', { sessionId: id, title, reasonKey: 'menu' });
      return (row ? otherRows.change(row, { title }, send) : send()).catch(e => sideNote(t('session.titleFailed', { error: e.message })));
    };
    /** 保存が済んだ値を一覧の行へ。開いている会話は、見出しと入力欄が読む行にも */
    const patch = ({ rows: changes = [], removed = [] }) => {
      for (const { id, ...fields } of changes) {
        const row = otherRows.find(hostId, id);
        if (row) void otherRows.change(row, fields, () => Promise.resolve());
        if (isCurrent(id)) openRemote()?.patch(id, fields);
      }
      for (const id of removed) {
        otherRows.drop(hostId, id);
        if (isCurrent(id)) closeDeleted(id);
      }
    };
    const actions = createSidebarActions(invoke, () => hostId);
    const refresh = async () => {
      if (currentHostId() === hostId && currentId()) await openRemote()?.refresh(currentId(), hostId);
    };
    return mount({
      actions,
      sessions: rows,
      patch,
      publishStatuses: () => {},   // 見出しの一覧は手元のもの。行の状態の見出しは、行から出る
      refresh,
      // 脇の行を id で引く演出は、手元の行だけ（web/side.mjs の data-session）
      clearDraft: () => {},
      animateDelete: async () => {},
      bounce: () => {},
      currentId: () => (currentHostId() === hostId ? currentId() : null),
      openConversation: id => open(id, hostId),
      commitTitle: rename,
      capsOf: id => hostAgents.capsOn(hostId, id),
      labelOf: id => hostAgents.listOn(hostId)?.find(b => b.id === id)?.label ?? labelOf(id),
      forkTail: id => invoke('fork', { sessionId: id })
        .then(({ sessionId }) => open(sessionId, hostId))
        .catch(e => sideNote(t('chat.fork.failed', { error: e.message }))),
      selectedMode: (s, bid, modes) => {
        const prefs = hostAgents.prefsOn(hostId);
        const own = (prefs.backends ? prefs.backends[bid] : prefs) ?? {};
        return pickMode(modes, s.nextSettings?.mode ?? (s.backend === bid ? s.mode : own.mode));
      },
      loadVocab: (backend, account, cwd) => loadVocab(backend, account, cwd, hostId),
      effortsLoader: { load: args => effortsLoader.load({ ...args, hostId }) },
      rowConnItems: async s => {
        const source = getAccounts?.(hostId);
        if (!source) return [];
        const menu = createRowConnectionMenu({ ...source, endpointOf, sidebarActions: actions, sideNote, refresh });
        const row = isCurrent(s.id) ? openRemote()?.peek(s.id) ?? s : s;
        const items = await menu.rowConnItems(row);
        const bid = row.nextSettings?.backend ?? row.backend;
        const caps = source.capsOf(bid);
        return source.allowed() && (!caps.accounts || source.hasAccounts(bid))
          && (!caps.compatEndpoints || source.hasEndpoints()) ? items : [];
      },
    });
  }

  function of(hostId) {
    let made = hosts.get(hostId);
    if (!made) hosts.set(hostId, made = create(hostId));
    return made;
  }

  return {
    of,
    /** 保存中の移動と削除を重ねた、ほかのホストの行。重ねるものが無ければ同じ物を返す */
    view(view) {
      const busy = [...hosts].filter(([, { writes }]) => writes.pendingRows.size);
      if (!busy.length) return view;
      const changed = new Map(busy.flatMap(([, { writes }]) => writes.visibleSessionRows().map(row => [placeKey(row.hostId, row.id), row])));
      return { ...view, rows: view.rows.map(row => changed.get(placeKey(row.hostId, row.id)) ?? row) };
    },
    /** 手元の行の印（id が鍵）に、ほかのホストの行の印（ホストと id が鍵）を足す */
    pendingRows(own) {
      let all = own;
      for (const [hostId, { writes }] of hosts) {
        for (const [id, entry] of writes.pendingRows) {
          if (all === own) all = new Map(own);
          all.set(placeKey(hostId, id), entry);
        }
      }
      return all;
    },
    dispose() {
      for (const { writes, menus } of hosts.values()) { writes.dispose(); menus.dispose(); }
      hosts.clear();
    },
  };
}
