// ほかのホストの会話とスレッドの行。どのホストを、どこから読むかは、ここだけで決める。
//
//   PC・個人のクラウド                      保存先（storedRows）。つながっていなくても読める
//   組織・保存先に行の無い PC やクラウド     そのホスト（hostRows）。止まっているクラウドは、起こさずに読めた分
//
// 1 台のホストの行は、1 つの読み元からだけ出す。自分のホスト（この画面を配ったホスト）の行はここに入れない（web/session-list-sync.mjs）。
import { createRowList } from '../row-list.mjs';
import { hostAccessLost } from '../host-connection.mjs';
import { isOwnHost, ownHostIdOrNull, placeKey } from '../host-ref.mjs';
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
  const nothing = { rows: [], offline: new Set(), outdated: new Set() };
  const edits = new Map();          // 行 → { fields, base }: 先に見せている変更。base は、済んだ時の行（変わったら外す）
  let shapes = new WeakMap();
  let now = null, turn = 0, view = nothing, seen = {};

  const readable = () => hosts().filter(h => !isOwnHost(h.id) && !h.id.startsWith('cloud:') && !hostAccessLost(h.state));
  /** つながっているか。口か保存先のどちらかで分かればよい。口がつなぎ始めたばかりの間は、保存先が切れていると言わない限り、つながっているとみなす */
  const linked = h => h.state === 'ready' || (now.online.get(h.id) ?? h.state === 'connecting');

  const cached = () => { try { return JSON.parse(storage.getItem(STORE_KEY)); } catch { return null; } };

  // ---- 読み元
  /** 保存先。行のあったホストは、そこから読む（送ったことの無い PC は、保存先に行が無い） */
  function stored(at, source) {
    const note = reply => {
      let found = false;
      for (const { hostId, online } of reply.hosts ?? []) at.online.set(hostId, online);
      for (const { hostId } of reply.rows ?? []) if (!isOwnHost(hostId) && !at.owners.has(hostId)) { at.owners.set(hostId, source.key); found = true; }
      if (found) update(at);
      return reply;
    };
    const answered = () => { if (at.waiting.delete(source.key)) update(at); };
    const ask = call => call.then(note, error => { answered(); throw error; });
    return { ...source,
      async list(query) {
        const page = await ask(source.list(query));
        if (!page.next) answered();
        return page;
      },
      changes: query => ask(source.changes(query)),
    };
  }

  function sourcesOf(at) {
    const list = [...at.stored];
    for (const h of readable()) {
      if (at.owners.has(h.id)) continue;
      const askable = h.askable || h.state === 'cloud-stopped';
      if (!at.links.has(h.id)) {
        if (!askable) continue;
        // クラウドは自分の中継には送らないので、その返事は待たない
        const waiting = connectionOf(h.id).cloud ? at.stored.some(s => s.via === 'plus' && at.waiting.has(s.key)) : at.waiting.size;
        if (waiting) continue;
      }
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
    const whole = new Set(parts.filter(part => !part.next).map(part => part.key));
    const at = now = {
      key, workspace,
      owners: new Map(),                     // ホスト → 行のあった保存先
      links: new Map(),                      // そのまま読むホスト → { connection, source }
      waiting: new Set(sources.map(s => s.key).filter(k => !whole.has(k))),   // まだ最後まで読んでいない保存先
      online: new Map(),
      homes: new Set(parts.length ? cache.homes : []),
    };
    at.stored = sources.map(source => stored(at, source));
    for (const part of parts) {
      if (sources.some(s => s.key === part.key)) for (const { hostId } of part.rows) at.owners.set(hostId, part.key);
      else at.links.set(part.key, {});
    }
    shapes = new WeakMap();
    at.list = createRowList({
      sources: sourcesOf(at), owner: hostId => isOwnHost(hostId) ? null : at.owners.get(hostId) ?? hostId, onChange,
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
    const sources = workspace ? [] : await stores().catch(() => null);
    if (mine !== turn || !sources || !ownHostIdOrNull()) return;
    const key = JSON.stringify([workspace, ...sources.map(s => s.key)]);
    if (now?.key === key) update(now);
    else {
      now?.list.stop();
      open(key, sources, workspace);
    }
    onChange();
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
      if (!current().offline.has(hostId) || (connectionOf(hostId).cloud && !now.owners.has(hostId))) return false;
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
