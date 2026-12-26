import { isDeepStrictEqual } from 'node:util';
import { isAutomatedOrigin } from './external-origin.mjs';
import { storedWorkspace } from '../web/workspace-key.mjs';

const NORMAL_LIMIT = 100;
const NATIVE_LIST_LIMIT = 500;
export const SESSION_LIST_RECONCILE_MS = 10_000;
/** 外の会話を全部読む（検索のため）ときの、読む範囲を倍にして読み直す回と回の間。1 回ごとに主スレッドを他の処理へ譲る */
export const EXTERNAL_DEEPEN_GAP_MS = 2000;
/**
 * 古い方の読み足しが投げた源を、次に頼み直すまで待つ時間（Codex の一覧の全部の読み直しの間隔と同じ 5 分）。
 * この間は、画面の 10 秒ごとの取り直し・一覧の続きの頼み・探すときの読み込みのどれでも、投げた深い読みを頼み直さない
 */
export const EXTERNAL_DEEPEN_RETRY_MS = 5 * 60_000;
const defaultPause = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); });
const compare = (a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0) || a.tie - b.tie;
const modifiedAt = row => {
  const at = typeof row?.lastModified === 'number' ? row.lastModified : Date.parse(row?.lastModified);
  return Number.isFinite(at) ? at : null;
};

/**
 * デスクトップの画面へ渡す sessionsChanged の知らせ。今いるワークスペースの会話でなければ、行（session）を外して一覧の取り直しの合図だけにする。
 * 作成の知らせは作った所（event.workspaceId。個人は null）を載せる。行がまだ一覧に載っていない作成でも、一覧の引き当て（workspaceOf）は
 * 個人に数えてしまうので、載せた所を先に見る。載せない知らせ（ほかの変更）は一覧の引き当てで決める
 * @returns {object} 渡す知らせ（外した場合は新しい object、そのままなら同じ event）
 */
export function eventForDesktop(event, { workspaceOf, desktopWorkspace }) {
  if (event?.type !== 'sessionsChanged' || !event.session || !event.sessionId) return event;
  const place = event.workspaceId !== undefined ? event.workspaceId : workspaceOf(event.sessionId);
  return place === desktopWorkspace ? event : { ...event, session: undefined };
}

/**
 * 会話の検索（sessions.search）。Pleiad の会話だけを探す（filters.origin が pleiad）とき以外は、外で作った会話を古い方まで読み込み始め
 * （待たない。読み足した分は次の検索から入る。ready: 一覧の用意を待つ）、まだ読み込めていない外の会話が残っていれば、結果を部分結果（partial）にする。
 * 検索の partial は索引に載った会話しか見ないので、読み込めていない外の会話はここで足す
 */
export async function searchWithExternal({ view, ready = async () => {}, search }, input, workspaceId) {
  if (input?.filters?.origin === 'pleiad') return search();
  const scope = { workspaceId, backends: input?.filters?.backends };
  Promise.resolve().then(ready).then(() => view.ensureAll(scope)).catch(() => {});
  const unread = view.externalUnread(scope);
  const result = await search();
  return unread ? { ...result, partial: true } : result;
}

// Rebuildable view of the two saved conversation sources. An entry is replaced, never
// mutated after publication, so the WebSocket can reuse its presentation and fingerprint.
export function createSessionList({ ownsChats = () => true, backends, backendOf, compose, isInternal, checkPlace, onExternalChange, onPlaceChange,
  deepenGapMs = EXTERNAL_DEEPEN_GAP_MS, deepenRetryMs = EXTERNAL_DEEPEN_RETRY_MS, pause = defaultPause, now = Date.now }) {
  const side = new Map();
  const managed = new Map();
  const owners = new Map();
  // depth: 今までにバックエンドへ頼んだ件数の最大。exhausted: その件数で全部を読み切った（これより古い会話は無い）
  // retryAt: 古い方の読み足しが投げたとき、次に頼み直せる時刻。投げても読み切りにはしない（古い方が残っている）
  const native = new Map(backends.map(b => [b.id, {
    backend: b, rows: new Map(), recent: new Set(), current: null, edits: new Map(),
    depth: NATIVE_LIST_LIMIT, exhausted: false, retryAt: 0, deepening: null, loadingAll: null,
  }]));
  // まだ古い方を読み足すか: 読み切っておらず、投げた後の待ち（deepenRetryMs）の中でもない
  const deepenable = source => !source.exhausted && now() >= source.retryAt;
  const entries = new Map();
  const ordered = [];
  const places = new Map();
  let sequence = 0;

  function visible(id, source) {
    const owner = owners.get(id);
    return !source?.isDeletedNative(id) && (!owner || owner === id || !managed.has(owner));
  }

  /** 会話のワークスペース（info.workspaceId。個人・Pleiad が持たない会話は null）。conversationWorkspaceAccess と同じ決まり */
  function workspaceOf(id) {
    return storedWorkspace((managed.get(id) ?? managed.get(owners.get(id)))?.info?.workspaceId);
  }

  // ネイティブ id を名指されても、元の会話と同じ判定。外で始めた会話は最初の PC の組に限る。
  function originOf(id) {
    const record = managed.get(id) ?? managed.get(owners.get(id));
    return record?.hold ?? side.get(owners.get(id) ?? id)?.hold;
  }
  function canSee(id, owns = ownsChats) {
    const record = managed.get(id) ?? managed.get(owners.get(id));
    return Boolean(storedWorkspace(record?.info?.workspaceId)) || owns(originOf(id));
  }

  /** 読み込んだ記録の行に刻まれた作成元（外で作った・自動で走った会話だけが持つ。Pleiad の会話は持たない） */
  function nativeOriginOf(id) {
    for (const source of native.values()) {
      const origin = source.rows.get(id)?.origin;
      if (origin) return origin;
    }
    return null;
  }

  // 外で作った会話は、Pleiad が会話として持つ（managed）までは、画面の件数の指定（externalLimit・automated）に従って出す。
  // 開く・検索の索引で、どのエージェントの会話かの覚え（side の backend。resolveBackendForSession が付ける）が付いても、
  // 一覧に居座らせない（居座ると、外の会話が全部、件数の指定も自動の会話の除外も抜けて出る）
  function listedIndependentlyOfNativeHistory(id) {
    if (managed.has(id)) return true;
    return !nativeOriginOf(id) && Boolean(backendOf(side.get(id)?.backend));
  }

  function detachPlace(entry) {
    const group = places.get(entry?.place);
    group?.ids.delete(entry.id);
    if (group && !group.ids.size) places.delete(entry.place);
  }

  function refreshPlace(place, group, announce) {
    if (group.pending) return group.pending;
    group.pending = Promise.resolve().then(() => checkPlace(place)).then(exists => {
      if (places.get(place) !== group || exists === group.exists) return;
      group.exists = exists;
      const changes = [];
      for (const id of group.ids) {
        const entry = entries.get(id);
        entry.row = exists ? entry.composed : { ...entry.composed, place: null };
        if (announce && !entry.hidden && canSee(id)) changes.push({ id, place: entry.row.place });
      }
      if (changes.length) onPlaceChange(changes);
    }).finally(() => { group.pending = null; });
    return group.pending;
  }

  function update(id, { deferOrder = false, announcePlace = true } = {}) {
    const meta = side.get(id);
    const record = managed.get(id);
    const old = entries.get(id);
    let backend, info;
    if (record) {
      backend = backendOf(record.backend);
      info = managedInfo(id, record, meta);
      // Pleiad で続けた後も、元が外で作った会話なら印を残す（作った場所は変わらない）
      const origin = externalOriginOf(id, record);
      if (origin) info = { ...info, origin };
    } else {
      for (const source of native.values()) {
        if (source.rows.has(id) && visible(id, source.backend)) {
          backend = source.backend;
          info = source.rows.get(id);
        }
      }
      backend ??= backendOf(meta?.backend);
    }
    if (backend?.isDeletedNative(id)) backend = null;
    const composed = backend ? compose(backend, info, meta, id) : null;
    const hidden = isInternal(meta) || isInternal(side.get(owners.get(id)));
    if (old && composed && hidden === old.hidden && isDeepStrictEqual(old.composed, composed)) return false;
    if (old && (!composed || old.place !== composed.place)) detachPlace(old);
    if (!composed) {
      if (!old) return false;
      entries.delete(id);
      ordered.splice(ordered.indexOf(old), 1);
      return true;
    }

    const place = composed.place;
    let group = places.get(place);
    if (place && !group) {
      group = { ids: new Set(), exists: false, pending: null };
      places.set(place, group);
      refreshPlace(place, group, announcePlace);
    }
    group?.ids.add(id);
    const entry = old ?? { id, tie: sequence++ };
    const moved = !old || old.lastModified !== composed.lastModified;
    if (old && moved) ordered.splice(ordered.indexOf(old), 1);
    Object.assign(entry, { hidden, place, composed, lastModified: composed.lastModified,
      row: group && !group.exists ? { ...composed, place: null } : composed });
    entries.set(id, entry);
    if (moved) {
      if (deferOrder) ordered.push(entry);
      else {
        let low = 0, high = ordered.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (compare(entry, ordered[mid]) < 0) high = mid;
          else low = mid + 1;
        }
        ordered.splice(low, 0, entry);
      }
    }
    return true;
  }

  // 一度見えた「外で作った」印は覚えておく（元の行が読み込みの範囲から外れても消えない）
  const heldOrigins = new Map();
  function externalOriginOf(id, record) {
    for (const nativeId of [id, ...idsOf(record)]) {
      for (const source of native.values()) {
        const origin = source.rows.get(nativeId)?.origin;
        if (origin?.by === 'external') { heldOrigins.set(id, origin); return origin; }
      }
    }
    return heldOrigins.get(id) ?? null;
  }

  function managedInfo(id, record, meta = {}) {
    const info = record.info ?? {};
    const field = key => Object.hasOwn(meta, key) ? meta[key] : info[key];
    return { sessionId: id, title: field('title'), cwd: field('cwd'),
      createdAt: field('createdAt'), lastModified: field('lastModified'),
      parent: field('parent'), tag: Object.hasOwn(meta, 'status') ? meta.status : info.tag };
  }

  const idsOf = (r) => new Set([r?.nativeId, ...(r?.segments ?? []).map(s => s?.nativeId)].filter(Boolean));
  function setManaged(id, record) {
    const before = idsOf(managed.get(id));
    const after = idsOf(record);
    for (const n of before) if (owners.get(n) === id && !after.has(n)) owners.delete(n);
    for (const n of after) owners.set(n, id);
    if (record) managed.set(id, record);
    else managed.delete(id);
    return new Set([id, ...before, ...after]);
  }

  async function reconcileSource(source, limit) {
    const next = await source.backend.listNativeSessions(limit);
    const incoming = new Map(next.filter(row => row?.sessionId).map(row => [row.sessionId, row]));
    // 画面の初めの 100 件は Pleiad の会話（印の無い行）だけで数える。外で作った会話は別に数える（list の externalLimit）
    const recent = new Set([...incoming].filter(([, row]) => !row.origin).map(([id]) => id).slice(0, NORMAL_LIMIT));
    // A backend without a reliable snapshot contract may silently return a partial
    // view. Keep previously observed rows in that case. Tombstones still win.
    if (!source.backend.nativeListReliable) {
      for (const [id, previous] of source.rows) {
        if (incoming.has(id)) continue;
        incoming.set(id, previous);
        if (source.recent.has(id)) recent.add(id);
      }
    }
    // 古い会話を読み足したあと、ふだんの読み直し（浅い読み）で、その分を捨てない。
    // 浅い読みが届く最も古い行より古い行だけを残す（それより新しい行は、浅い読みが正本）。
    // 時刻の読めない行は、源が新しい順の最後に並べる（agy の要約 DB の null）ので、浅い読みの外にあれば古い側として残す。
    // 浅い読みに時刻の読める行が 1 つも無ければ、どこまで届いたか分からないので、時刻の読める行は残さない
    if (limit >= source.depth) {
      source.depth = limit;
      source.exhausted = next.length < limit;
    } else if (next.length >= limit) {
      let floor = -Infinity;
      for (const row of incoming.values()) {
        const at = modifiedAt(row);
        if (at !== null && (floor === -Infinity || at < floor)) floor = at;
      }
      for (const [id, previous] of source.rows) {
        if (incoming.has(id)) continue;
        const at = modifiedAt(previous);
        if (at === null || at <= floor) incoming.set(id, previous);
      }
    }
    for (const [id, edit] of source.edits) {
      if (incoming.has(id) || edit.sessionId === id) incoming.set(id, { ...incoming.get(id), ...edit });
    }
    const dirty = new Set();
    for (const id of source.rows.keys()) if (!incoming.has(id)) dirty.add(id);
    for (const [id, row] of incoming) if (!isDeepStrictEqual(row, source.rows.get(id))) dirty.add(id);
    // Managed and saved rows are listed independently of the native recent set.
    const listedRecent = ids => new Set([...ids].filter(id => !listedIndependentlyOfNativeHistory(id)));
    const membershipChanged = !isDeepStrictEqual(listedRecent(source.recent), listedRecent(recent));
    source.rows = incoming;
    source.recent = recent;
    let changed = membershipChanged;
    for (const id of dirty) {
      if (update(id)) changed = true;
      // Pleiad で続けた会話は、元の行の印（外で作った）が後から届くことがある
      const owner = owners.get(id);
      if (owner && owner !== id && update(owner)) changed = true;
    }
    return changed;
  }

  function refresh(source, limit = NATIVE_LIST_LIMIT) {
    if (!source.current) {
      source.current = reconcileSource(source, limit).then(changed => {
        if (changed) onExternalChange();
      }).finally(() => {
        source.current = null;
        source.edits.clear();
      });
    }
    return source.current;
  }

  // 読み込みの範囲を倍にして読み直す（1 つの源に 1 本だけ。ふだんの読み直しが走っていれば終わりを待つ）
  function deepen(source) {
    source.deepening ??= (async () => {
      while (source.current) await source.current.catch(() => {});
      source.current = reconcileSource(source, source.depth * 2).then(changed => {
        if (changed) onExternalChange();
      }).finally(() => {
        source.current = null;
        source.edits.clear();
      });
      await source.current;
    })().finally(() => { source.deepening = null; });
    return source.deepening;
  }

  // gapMs: 2 回目からは、前の回との間を空けてから読む（人が待っていない読み足し用。待っている画面の読み足しは空けない）
  async function deepenUntil(source, enough, gapMs = 0) {
    let rounds = 0;
    while (deepenable(source) && !enough()) {
      if (rounds++ > 0 && gapMs > 0) {
        await pause(gapMs);
        if (!deepenable(source) || enough()) return;
      }
      const before = source.depth;
      try { await deepen(source); } catch {
        // 読めなかった。読み切り（exhausted）とは分け、古い方は残っているものとする（検索は部分結果になる）。
        // deepenRetryMs の間は頼み直さない: 画面が続きを頼み続けない（externalMore が false）。ふだんの浅い読み直しが通っても待ちは解かない
        // （深い読みだけが投げ続ける源で、10 秒ごとに深い読みを繰り返して PC が重くなった。#771）。待ちが明ければ、同じ深さから読み直す。
        // 読み込み済みの行とふだんの読み直しはそのまま
        source.retryAt = now() + deepenRetryMs;
        return;
      }
      if (source.depth === before) return;
    }
  }

  /** 源 1 つを最後まで読み足す。同じ源で走っているものがあればそれを待つ（呼ぶたびに別の読み足しを起こさない） */
  function loadAll(source) {
    source.loadingAll ??= deepenUntil(source, () => false, deepenGapMs).finally(() => { source.loadingAll = null; });
    return source.loadingAll;
  }

  const externalSources = ({ workspaceId, backends } = {}) => workspaceId != null ? [] : [...native.values()]
    .filter(({ backend }) => backend.listsExternal && (!backends?.length || backends.includes(backend.id)));

  /** 源ごとの、一覧に出せる「外で作った会話」の数（Pleiad が持った会話・内部の会話は数えない。automated: 自動で走った会話も数える） */
  function externalCounts({ automated = false, workspaceId } = {}) {
    const counts = new Map();
    for (const entry of ordered) {
      const origin = entry.row.origin;
      if (!canSee(entry.id) || !origin || entry.hidden || listedIndependentlyOfNativeHistory(entry.id)) continue;
      if (isAutomatedOrigin(origin) && !automated) continue;
      if (workspaceId !== undefined && workspaceOf(entry.id) !== workspaceId) continue;
      counts.set(entry.row.backend, (counts.get(entry.row.backend) ?? 0) + 1);
    }
    return counts;
  }

  let ready = false;
  return {
    initialize(all, subscribe) {
      for (const [id, meta] of Object.entries(all)) side.set(id, meta);
      return subscribe((id, record, deleted) => {
        const affected = record === undefined ? [id, ...deleted] : setManaged(id, record);
        if (ready) for (const affectedId of affected) update(affectedId);
      }).then(async () => {
        const ids = new Set([...side.keys(), ...managed.keys()]);
        for (const id of ids) update(id, { deferOrder: true, announcePlace: false });
        ordered.sort(compare);
        ready = true;
        await Promise.all([...places.values()].map(group => group.pending));
      });
    },
    saved(id, meta) {
      if (meta) side.set(id, meta);
      else side.delete(id);
      if (!ready) return;
      update(id);
      for (const alias of idsOf(managed.get(id))) if (alias !== id) update(alias);
    },
    update,
    nativeEdit(backend, id, edit) {
      const source = native.get(backend.id);
      if (!source || managed.has(id)) return;
      if (source.current) source.edits.set(id, { ...source.edits.get(id), ...edit });
      const row = source.rows.get(id);
      if (row || edit.sessionId === id) {
        source.rows.set(id, { ...row, ...edit });
        update(id);
      }
    },
    async reconcile() {
      await Promise.allSettled([...native.values()].map(source => refresh(source)));
    },
    async refreshPlaces() {
      await Promise.all([...places].map(([place, group]) => refreshPlace(place, group, true)));
    },
    async everyTag() {
      // This operation explicitly needs the full tag list. Keep the ordinary native
      // membership in place and apply the full result only to this call.
      const sources = [...native.values()].filter(({ backend }) => backend.capabilities?.tag && backend.setTag);
      const lists = await Promise.all(sources.map(async ({ backend }) => {
        const rows = await backend.listNativeSessions(Number.MAX_SAFE_INTEGER).catch(() => []);
        return rows.filter(row => row?.sessionId && canSee(row.sessionId) && !managed.has(row.sessionId) && visible(row.sessionId, backend)
          && !isInternal(side.get(row.sessionId)) && !isInternal(side.get(owners.get(row.sessionId))))
          .map(row => compose(backend, row, side.get(row.sessionId), row.sessionId));
      }));
      const rows = new Map(this.list({ limit: NATIVE_LIST_LIMIT }).map(row => [row.id, row]));
      for (const row of lists.flat()) rows.set(row.id, row);
      return [...rows.values()].sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
    },
    statusRows(backend) {
      const rows = [];
      for (const row of native.get(backend.id)?.rows.values() ?? []) {
        if (canSee(row.sessionId) && !managed.has(row.sessionId) && visible(row.sessionId, backend)) rows.push(row);
      }
      for (const [id, record] of managed) {
        if (record.backend === backend.id && canSee(id)) rows.push(managedInfo(id, record, side.get(id)));
      }
      return rows;
    },
    workspaceOf, canSee, originOf,
    /**
     * 画面の一覧。externalLimit: 外で作った会話を、エージェントごとに新しい方から何件まで出すか（Pleiad の会話の 100 件とは別に数える）。
     * automated: 人が打たずに走った会話（codex exec・claude -p など）も、その数に入れて出す。limit が NORMAL_LIMIT より大きければ、読み込んだ全部
     */
    list({ owns = ownsChats, limit = NORMAL_LIMIT, includeInternal = false, workspaceId, externalLimit = 0, automated = false } = {}) {
      const shown = new Map();
      return ordered.filter(entry => {
        const id = entry.id;
        if (!canSee(id, owns)) return false;
        if (!includeInternal && entry.hidden) return false;
        if (workspaceId !== undefined && workspaceOf(id) !== workspaceId) return false;
        if (listedIndependentlyOfNativeHistory(id)) return true;
        if (limit > NORMAL_LIMIT) return true;
        const origin = entry.row.origin;
        if (origin) {
          if (isAutomatedOrigin(origin) && !automated) return false;
          const count = shown.get(entry.row.backend) ?? 0;
          shown.set(entry.row.backend, count + 1);
          return count < externalLimit;
        }
        return native.get(entry.row.backend)?.recent.has(id);
      }).map(entry => entry.row);
    },
    /**
     * 外で作った会話を、エージェントごとに count 件まで一覧へ出せるよう、足りなければ古い方を読み足す（読み切れば止まる）。
     * 読み足した行は onExternalChange（sessionsChanged）で画面へ知らせる
     */
    async ensureExternal(count, { automated = false, workspaceId } = {}) {
      if (!ownsChats()) return;
      // 外で作った会話は workspaceId を持たず個人扱いなので、組織のワークスペースでは読み足しを始めない
      if (workspaceId !== null && workspaceId !== undefined) return;
      await Promise.all(externalSources().map(source => deepenUntil(source,
        () => (externalCounts({ automated, workspaceId }).get(source.backend.id) ?? 0) >= count)));
    },
    /**
     * 検索のために、外で作った会話をすべて読み込む（読み切れば何もしない）。人が最初に外の会話を探したときに呼ぶ（起動時は呼ばない）。
     * 読む範囲を倍にして読み直す回の間は EXTERNAL_DEEPEN_GAP_MS 空ける（数万件でも、1 回の占有を短く区切って主スレッドを譲る）
     */
    async ensureAll(scope) {
      if (!ownsChats()) return;
      await Promise.all(externalSources(scope).map(loadAll));
    },
    /** 一覧の終わりの先に、まだ読めていない外の会話があるか（画面が続きを読み足すかの判断） */
    externalMore(externalLimit, { automated = false, workspaceId } = {}) {
      if (!ownsChats()) return false;
      // 組織のワークスペースに出る外の会話は無いので、続きは無いものとして画面に読み足させない
      if (workspaceId !== null && workspaceId !== undefined) return false;
      const counts = externalCounts({ automated, workspaceId });
      return externalSources().some(source => deepenable(source) || (counts.get(source.backend.id) ?? 0) > externalLimit);
    },
    /**
     * 外で作った会話に、まだ読み込めていない古い方が残っているか（読み足しの途中・読み足しが投げた後の待ちの間も残る）。
     * 残っていれば、会話の検索の結果は部分結果（searchWithExternal）
     */
    externalUnread(scope) {
      return externalSources(scope).some(source => !source.exhausted);
    },
    get(id) {
      return canSee(id) ? entries.get(id)?.row : undefined;
    },
    refreshWorktree(contains) {
      for (const { id, row } of ordered) if (row.cwd && contains(row.cwd)) update(id);
    },
  };
}
