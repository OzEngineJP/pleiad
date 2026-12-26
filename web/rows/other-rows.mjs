// ほかのホストの会話とスレッドの行。どのホストを、どこから読むかは、ここだけで決める。
//
//   個人の PC   今の保存先に届いた行だけ。送信途中・旧版と、未移行の PC は区別できない
//   個人のクラウド   Plus を最後まで読んでもそのホストの行が無い間だけ直接読む。停止中は起こさずに読む
//   組織   そのホスト（hostRows）。止まっているクラウドは、起こさずに読めた分
//
// 1 台のホストの行は、1 つの読み元からだけ出す。自分のホスト（この画面を配ったホスト）の行はここに入れない（web/session-list-sync.mjs）。
import { createRowList } from '../row-list.mjs';
import { hostAccessLost } from '../host-connection.mjs';
import { hasNoOwnHost, isOwnHost, ownHostIdOrNull, placeKey } from '../host-ref.mjs';
import { hostRows, ROWS_CACHE_KEY as STORE_KEY } from './sources.mjs';

/** ほかの人の投稿だけの行（返信も状態も作業も無く、投稿そのものが新しい動き。core/channels/service.mjs の threadRows）。チャンネルの未読に使い、脇には出さない */
const isPostOnly = row => row.kind === 'thread' && !row.replyCount && row.newsAt !== null && !row.status && !row.state && !row.folder;

/** 一覧の行（relay/rows/contract.mjs の Row）→ 脇の行の形（web/sidebar-rows.mjs の行と同じ名前の欄）。cwd はフォルダーの末尾の名前だけ */
function sideRow(row, homes) {
  const { hostId, title, status, state, folder, channelId } = row;
  const place = { cwd: folder, worktree: row.worktree ? { origin: folder } : null };
  const times = { createdAt: row.createdAt, lastModified: row.activityAt, completedAt: row.kind === 'chat' || row.replyCount ? row.newsAt : null, readAt: row.readAt };
  if (row.kind === 'chat') return { id: row.id, hostId, title, status, state, backend: row.agent, ...place, ...times };
  return {
    id: `thread:${channelId}:${row.id}`, hostId, title, status, state, ...place, ...times,
    thread: { channelId, threadId: row.id }, bot: { botId: row.botIds.at(-1) ?? null, channelId, threadId: row.id, kind: 'thread' },
    home: homes.has(placeKey(hostId, channelId)),
  };
}

/**
 * @param {object} o
 * @param {() => Promise<object[]>} o.stores 保存先の読み元（storedRows）
 * @param {() => { id: string, state: string, askable: boolean }[]} o.hosts 今見ているワークスペースのホスト
 * @param {(hostId: string) => object} o.connectionOf ホストの口
 * @param {() => string|null} o.workspaceId 見ているワークスペース（個人は null）
 * @param {() => Promise<unknown>} o.workspaceReady どのワークスペースかが分かるまで待つ
 * @param {(hostId: string, channelId: string) => boolean} o.isHome 一時チャットのチャンネルか（ホストから一覧を読めている間だけ分かる）
 * @param {() => void} o.onChange
 * @param {Storage} o.storage この端末の控え（個人の行だけ。200 行まで）
 */
export function createOtherRows({ stores, hosts, connectionOf, workspaceId, workspaceReady, isHome, onChange, storage }) {
  const listeners = new Set();
  function changed() {
    onChange();
    for (const listener of listeners) listener();
  }
  const nothing = { rows: [], offline: new Set(), outdated: new Set() };
  const edits = new Map();          // 行 → { fields, base }: 先に見せている変更。base は、済んだ時の行（変わったら外す）
  let shapes = new WeakMap();
  let now = null, turn = 0, view = nothing, seen = {};

  const readable = () => hosts().filter(h => !isOwnHost(h.id) && !h.id.startsWith('cloud:') && !hostAccessLost(h.state));
  /** つながっているか。口か保存先のどちらかで分かればよい。口がつなぎ始めたばかりの間は、保存先が切れていると言わない限り、つながっているとみなす */
  const linked = h => h.state === 'ready' || (now.online.get(h.id) ?? h.state === 'connecting');

  /** 止まっている間に開いた口は、ホストが戻っても自分ではつなぎ直さない。保存先がオンラインと言った時に 1 回だけ張り直す */
  const reconnect = hostId => {
    if (readable().find(h => h.id === hostId)?.state === 'offline') connectionOf(hostId)?.retry?.();
  };

  const cached = () => { try { return JSON.parse(storage.getItem(STORE_KEY)); } catch { return null; } };

  // ---- 読み元
  function stored(at, source) {
    const note = reply => {
      for (const { hostId, online } of reply.hosts ?? []) {
        const was = at.online.get(hostId);
        at.online.set(hostId, online);
        if (at === now && online && was !== true) reconnect(hostId);
      }
      if (source.plus) {
        let switched = false;
        for (const { hostId } of reply.rows ?? []) {
          at.storedHosts.add(hostId);
          if (at.links.delete(hostId)) switched = true;
        }
        if (switched) update(at);
      }
      return reply;
    };
    return { ...source,
      list: query => source.list(query).then(note),
      changes: query => source.changes(query).then(note),
    };
  }

  function sourcesOf(at) {
    if (!at.workspace && !at.plusReady) return at.stored;
    const list = [...at.stored];
    for (const h of readable()) {
      if (!at.workspace && (at.storedHosts.has(h.id) || !connectionOf(h.id)?.cloud)) continue;
      const askable = h.askable || h.state === 'cloud-stopped';
      if (!at.links.has(h.id) && !askable) continue;
      const connection = connectionOf(h.id), held = at.links.get(h.id);
      if (held?.connection !== connection) at.links.set(h.id, { connection, source: { key: h.id, ...hostRows(connection, at.workspace) }, renewed: Boolean(held) });
      list.push(at.links.get(h.id).source);
    }
    return list;
  }

  function update(at) {
    if (at !== now) return;
    const list = sourcesOf(at), renewed = new Set();
    // 口が作り直されたホストは、前の読み元を外してから入れ直す（同じ key の読み元は、createRowList が使い続けるため）
    for (const [key, link] of at.links) if (link.renewed) { renewed.add(key); link.renewed = false; }
    if (renewed.size) at.list.setSources(list.filter(s => !renewed.has(s.key)));
    at.list.setSources(list);
  }

  function open(key, sources, workspace) {
    const cacheKey = sources.length ? key : null;
    const cache = workspace ? null : cached();
    const parts = cache?.cacheKey === cacheKey ? cache.parts : [];
    const at = now = {
      key, workspace, removed: new Set(),
      links: new Map(),
      plusReady: false,
      storedHosts: new Set(parts.filter(p => p.key === sources[0]?.key).flatMap(p => p.rows.map(r => r.hostId))),
      online: new Map(),
      homes: new Set(parts.length ? cache.homes : []),
    };
    at.stored = sources.map(source => stored(at, source));
    shapes = new WeakMap();
    at.list = createRowList({
      sources: sourcesOf(at),
      owner: hostId => isOwnHost(hostId) || at.removed.has(hostId) ? null : workspace || at.links.has(hostId) ? hostId : sources[0]?.key,
      onChange(snapshot) {
        // 控えが先頭のページだけなら、続きと差分を読み終わってから直接読むか決める。
        if (sources[0]?.plus && !at.plusReady && snapshot.complete) {
          at.plusReady = true;
          update(at);
        }
        changed();
      },
      ...(workspace ? {} : { cacheKey, storage: {
        get: () => cache,
        set(value) {
          const homes = value.parts.flatMap(part => part.rows).filter(r => r.kind === 'thread')
            .map(r => [placeKey(r.hostId, r.channelId), isHome(r.hostId, r.channelId)]).filter(([place, home]) => home || at.homes.has(place));
          storage.setItem(STORE_KEY, JSON.stringify({ ...value, homes: [...new Set(homes.map(([place]) => place))] }));
        },
        remove: () => storage.removeItem(STORE_KEY),
      } }),
    });
    for (const link of at.links.values()) link.renewed = false;
  }

  /** ホストの一覧・ログイン・ワークスペースが変わるたびに呼ぶ。同じ読み元はそのまま使う */
  async function sync() {
    const mine = ++turn;
    await workspaceReady();   // 組織の画面に、個人の行を一瞬でも出さない
    const workspace = workspaceId();
    const sources = workspace ? [] : await stores().catch(() => []);
    // 自分の ID がまだ分からない間は読まない（自分の行が、ほかのホストの行として二重に出る）。自分のホストが無い画面は待たない
    if (mine !== turn || (!ownHostIdOrNull() && !hasNoOwnHost())) return;
    const key = JSON.stringify([workspace, ...sources.map(s => s.key)]);
    if (now?.key === key && now.stored[0]?.target === sources[0]?.target) update(now);
    else {
      now?.list.stop();
      open(key, sources, workspace);
    }
    changed();
  }

  // ---- 行
  function shape(row) {
    let made = shapes.get(row);
    if (!made) shapes.set(row, made = sideRow(row, now.homes));
    if (!edits.size) return made;
    const key = placeKey(made.hostId, made.id), edit = edits.get(key);
    if (!edit) return made;
    if (edit.base && edit.base !== row) { edits.delete(key); return made; }
    if (edit.row !== row) { edit.row = row; edit.shown = { ...made, ...edit.fields }; }
    return edit.shown;
  }

  function current() {
    if (now?.workspace !== workspaceId()) return nothing;
    const snapshot = now.list.snapshot(), known = readable();
    const sig = JSON.stringify(known.map(h => [h.id, linked(h)]));
    if (seen.snapshot === snapshot && seen.sig === sig && !edits.size) return view;
    seen = edits.size ? {} : { snapshot, sig };
    const ids = new Set(known.map(h => h.id));
    return view = {
      rows: snapshot.rows.filter(row => ids.has(row.hostId) && !isPostOnly(row)).map(shape),
      offline: new Set(known.filter(h => !linked(h)).map(h => h.id)),
      outdated: new Set([...snapshot.errors].filter(([, code]) => code === 'UPDATE_REQUIRED').map(([key]) => key)),
    };
  }

  const rowOf = ({ hostId, id }) => now?.list.snapshot().rows.find(row => row.hostId === hostId && shapes.get(row)?.id === id);

  return {
    sync,
    /** 脇に出す行と、つながっていないホスト・版が古くて読めないホスト。変わらなければ同じ物を返す */
    view: current,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    countOthers(target) {
      if (!target || now?.stored[0]?.target !== target || now.workspace || workspaceId()) return null;
      const snapshot = now.list.snapshot();
      return snapshot.complete && !snapshot.errors.size ? current().rows.length : null;
    },
    countHost(hostId) {
      if (!now || now.workspace || workspaceId()) return null;
      const snapshot = now.list.snapshot();
      return snapshot.complete && !snapshot.errors.size ? snapshot.rows.filter(r => r.hostId === hostId && !isPostOnly(r)).length : null;
    },
    forgetHost(hostId) {
      if (!now || now.workspace) return;
      now.removed.add(hostId);
      now.list.forgetHost(hostId);
    },
    find: (hostId, id) => current().rows.find(row => row.hostId === hostId && row.id === id) ?? null,
    offline: hostId => current().offline.has(hostId),
    /** チャンネルのスレッドの行を、ほかのホストごとに返す（つながっているホストは、行が無くても入る。投稿だけの行も入る）。省くと全部のチャンネル */
    channel(channelId) {
      const { offline } = current();
      const hosts = new Map(now?.workspace === workspaceId() ? readable().map(({ id }) => [id, { hostId: id, offline: offline.has(id), rows: [] }]) : []);
      if (hosts.size) for (const row of now.list.snapshot().rows) {
        if (row.kind === 'thread' && (channelId === undefined || row.channelId === channelId)) hosts.get(row.hostId)?.rows.push({ ...row, ...edits.get(placeKey(row.hostId, shape(row).id))?.fields });
      }
      return [...hosts.values()];
    },
    /**
     * 止まっているホストの既読を、保存先と手元の行へ書く（ホストは、戻った時に保存先から取り込む）。保存先に行の無いクラウドには書かない。
     * それ以外のホストなら何もせず false を返す（既読はそのホストへ送る）
     * @param {[id: string, readAt: number][]} reads id は会話か、スレッドの根
     */
    readOffline(hostId, reads) {
      if (!current().offline.has(hostId) || (connectionOf(hostId).cloud && !now.storedHosts.has(hostId))) return false;
      now.list.read(reads.map(([id, readAt]) => ({ hostId, id, readAt })));
      return true;
    },
    /** 題・状態の変更を先に見せて送る。断られたら元の行に戻す */
    async change(row, fields, send) {
      const key = placeKey(row.hostId, row.id), edit = { fields, base: null };
      edits.set(key, edit);
      onChange();
      try {
        await send();
        edit.base = rowOf(row) ?? row;
      } catch (error) {
        if (edits.get(key) === edit) edits.delete(key);
        onChange();
        throw error;
      }
    },
    dispose() {
      turn++;
      now?.list.stop();
      now = null;
    },
  };
}
