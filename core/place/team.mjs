// チームの物を、この PC の中から Plus の組織へ移す。置き場は Plus の組織しか無いので、人には聞かない。
// 組織ごとに、ログイン中の人が今入っている組織だけを開き、抜けた・ログアウトした・別の人になった時は閉じる。
//
// 移す順番は個人（move.mjs）と同じ: 行き先を読む → 元に印 → 写す → 読み戻して比べる → 元の印に移り先 → つなぎ先を替える。
// 元はこの PC だけの物で、行き先には何台もが足す。行き先に書いた物は、途中で止まっても外さない（ほかの人がもう使っているかもしれない）。
// 代わりに書いた物を覚えておき、やり直す時に、書いたままの物だけを今の中身に合わせる。
//
// 全部を書けるのは管理者の共有ホストだけ。ほかは持ち主本人か、自分の印で書ける物を足し、残りは PC に置いたまま、件数を status で見せる。
// その後 isTeamHost が真になれば、残りを足す。
import { randomUUID } from 'node:crypto';
import { canWriteItems, childOfBot, hostMarkOf, isTeamHost, ItemError, viewerOf } from '../../relay/items/contract.mjs';
import { OWNER } from '../rows/place.mjs';
import { withHostMark } from './this-host.mjs';
import { checkItems, closedOf, copyItems, keyOf, offerItems, putClosed, readAll, readClosed } from './copy.mjs';
import { NONE, PC, scopeOf, viewer } from './index.mjs';
import { team as newTeam } from './ledger.mjs';

/**
 * ホストの持ち主の uid が分からない時に作り変えた物へ、今の持ち主を入れる。自分の行は、自分が足した物にする（本人として書く時の形）
 * @param {{ items: Map<string, object> }} all
 */
function ownedBy(all, uid, hostId) {
  const known = person => person.uid === uid;
  const people = list => (list.some(known) ? list.filter(person => person.uid !== OWNER) : list.map(person => (person.uid === OWNER ? { ...person, uid } : person)))
    .map(person => (known(person) ? { ...person, addedBy: person.addedBy ?? uid } : person));
  return { items: new Map([...all.items].map(([key, item]) => {
    const { kind, id, data } = item;
    if (kind === 'channel') return [key, { ...item, data: {
      ...data, people: people(data.people), ...(data.createdBy === OWNER && { createdBy: uid }),
    } }];
    if (!['memory', 'memory_log', 'memory_use', 'todo'].includes(kind) || hostMarkOf(item)) return [key, item];
    const memory = kind === 'memory_log' ? data.id : id;
    const parent = kind === 'todo' ? null : all.items.get(keyOf({ kind: 'memory', id: memory }));
    return [key, { ...item, data: { ...data, h: parent?.data.h ?? hostId } }];
  })) };
}

/** 持ち主本人として書ける物を、1 回で送る組に分ける。bot は DM・記憶などと一緒に、ほかは 1 件ずつ */
const groupsFor = person => function* groups(items, there) {
  const at = (kind, id) => there.get(keyOf({ kind, id }));
  const markOf = (kind, id) => hostMarkOf({ kind, data: at(kind, id)?.data });
  const may = writes => canWriteItems(person, writes, (kind, id) => at(kind, id)?.data, () => true, markOf);
  const groups = Map.groupBy(items.filter(item => item.kind !== 'routine'), ({ kind, id, data }) => (childOfBot(kind) || (kind === 'channel' && data.kind === 'dm') ? keyOf({ kind: 'bot', id: data.botId }) : keyOf({ kind, id })));
  // チャンネルを先に送り、記憶はその履歴・使用時刻と一緒に送る。
  for (const [key, group] of groups) {
    const root = group.filter(item => keyOf(item) === key && may([item]));
    const children = group.filter(item => keyOf(item) !== key);
    const memories = children.filter(item => item.kind === 'memory' && may([...root, item]));
    const byId = new Map(memories.map(item => [item.id, item]));
    const rest = children.filter(item => {
      if (item.kind === 'memory') return false;
      const parent = item.kind === 'memory_log' ? byId.get(item.data.id) : item.kind === 'memory_use' ? byId.get(item.id) : null;
      return may(parent ? [parent, item] : [...root, item]);
    });
    if (root.length || memories.length || rest.length) yield [...root, ...memories, ...rest];
  }
  for (const item of items) if (item.kind === 'routine' && may([item])) yield [item];
};

/**
 * @param {object} o
 * @param {Awaited<ReturnType<import('./index.mjs').openPlaces>>} o.places
 * @param {ReturnType<import('./ledger.mjs').openLedger>} o.ledger
 * @param {() => string} o.hostId
 * @param {() => { workspaceId: string, shared: boolean, role: string|null }[]|null} o.teams このホストが今入っている組織と、持ち主の役割。まだ分からなければ null
 * @param {(uid: string) => boolean} o.noticed Plus へ保存するお知らせを、もう見せたか
 * @param {(moved: { channels: Record<string, string>, pages: Record<string, string> }) => Promise<void>} o.onMoved
 * @param {(error: unknown) => void} o.onError
 */
export function createTeamPlaces({ places, ledger, hostId, teams, noticed, onMoved, onError, now }) {
  function side(hold, workspaceId) {
    const place = places.placeOf(hold);
    if (!place) throw new ItemError('OFFLINE');
    return { place, scope: scopeOf(workspaceId), viewer };
  }
  // 移行済みの PC の中身はもう変わらない。読み直すのは起動時だけ。
  const loaded = new Set();
  const recordOf = workspaceId => ledger.state.teams[workspaceId];
  const save = (workspaceId, part) => ledger.update((state) => { Object.assign(state.teams[workspaceId], part); });
  async function show(workspaceId, hold) {
    if (places.targetOf(workspaceId) !== hold) await places.switchTo(workspaceId, hold);
  }

  /** 足して確かめる @returns {Promise<{ channels: object, left: { kind: string, id: string }[] }>} left は、受け取られなかった物 */
  async function add(workspaceId, source, to, team) {
    const sent = recordOf(workspaceId).wrote, before = wrote => save(workspaceId, { wrote });
    const { wrote, channels, left = [] } = isTeamHost(team)
      ? await copyItems(source, to, { sent, before })
      : await offerItems(source, to, { sent, before, groupsOf: groupsFor(viewerOf({ uid: ledger.state.user, role: team.role, shared: team.shared, hostId: hostId() })) });
    await checkItems(to, wrote);
    return { channels, left };
  }

  async function move(workspaceId, team) {
    const uid = ledger.state.user, pc = side(PC, workspaceId), to = side(`plus:${uid}`, workspaceId);
    await readAll(to);   // つながらない・入れないなら、元に触らずに終わる
    const mark = { at: now(), by: hostId(), to: null, token: randomUUID() };
    const rev = await putClosed(pc, 0, mark);
    const { channels, left } = await add(workspaceId, ownedBy(await readAll(pc), uid, hostId()), to, team);
    save(workspaceId, { channels, left, joinedAt: now() });
    if (await putClosed(pc, rev, { ...mark, to: `plus:${uid}` }) === null) throw new ItemError('CONFLICT', 'closed');
  }

  /** もう移したか。途中で止まった印は外して、元を書けるようにする */
  async function isMoved(workspaceId) {
    const pc = side(PC, workspaceId), closed = await readClosed(pc);
    if (closed && !closed.data.to) await putClosed(pc, closed.rev, null);
    return Boolean(closed?.data.to);
  }

  // 移行元は閉じたまま。元の印は closed.by にある。台帳の鍵は元のままにして、
  // 読む時と追加する時にだけ現在の番号を使う（bot_host は行の id も変わる）。
  async function leftSource(workspaceId, uid) {
    const pc = await readAll(side(PC, workspaceId)), from = closedOf(pc)?.data.by;
    const { items } = ownedBy(pc, uid, from ?? hostId());
    const kept = new Map(recordOf(workspaceId).left.map(keyOf).map(key => [key, items.get(key)]));
    return id => {
      const rows = new Map(), originals = new Map();
      for (const item of recordOf(workspaceId).left) {
        const key = keyOf(item), original = kept.get(key);
        if (!original) continue;
        const row = from && from !== id ? withHostMark(original, mark => mark === from, id) : original;
        rows.set(keyOf(row), row);
        originals.set(keyOf(row), key);
      }
      return { rows, originals };
    };
  }

  /** 前は受け取られなかった物を足す。その後に消された bot の物は、もう要らない */
  async function addLeft(workspaceId, team) {
    const uid = ledger.state.user, to = side(`plus:${uid}`, workspaceId);
    const read = await leftSource(workspaceId, uid), there = await readAll(to);
    const { rows: items } = read(hostId()), wanted = new Set(items.keys());
    const alive = ({ kind, data }) => !childOfBot(kind) || [there.items, wanted].some(held => held.has(keyOf({ kind: 'bot', id: data.botId })));
    // 初回の移行直後に落ちた時も、今回の対象外の物を取り消さない。
    const record = recordOf(workspaceId);
    save(workspaceId, { wrote: record.wrote.filter(item => wanted.has(keyOf(item))) });
    const { channels } = await add(workspaceId, { items: new Map([...items].filter(([key, item]) => wanted.has(key) && alive(item))) }, to, team);
    save(workspaceId, { channels: { ...record.channels, ...channels }, wrote: [] });
    // 既に Plus を開いていても、残りを読み直してから PC の補いを外す。
    await places.switchTo(workspaceId, `plus:${uid}`);
    places.setLeft(workspaceId, `plus:${uid}`, []);
    save(workspaceId, { left: [] });
  }

  async function showLeft(workspaceId, uid) {
    const { left } = recordOf(workspaceId);
    if (!left.length || loaded.has(workspaceId)) return;
    const read = await leftSource(workspaceId, uid);
    const install = id => {
      const { rows, originals } = read(id);
      places.setLeft(workspaceId, `plus:${uid}`, [...rows.values()], taken => {
        const keys = new Set(taken.map(item => originals.get(keyOf(item))));
        save(workspaceId, { left: recordOf(workspaceId).left.filter(item => !keys.has(keyOf(item))) });
      }, next => { if (next !== id && ledger.state.user === uid) install(next); });
    };
    install(hostId());
    loaded.add(workspaceId);
  }

  async function settle(workspaceId) {
    const uid = ledger.state.user, list = teams(), team = list?.find(item => item.workspaceId === workspaceId), at = places.targetOf(workspaceId);
    if (uid === null || (list && !team)) return show(workspaceId, NONE);
    const owner = recordOf(workspaceId)?.owner;
    // 起動した直後・つながらない間は、同じ人が前に開いていた物のまま
    if (!list) {
      if (at === `plus:${uid}`) return owner === uid ? showLeft(workspaceId, uid) : undefined;
      return at === PC && (owner === uid || owner === null) ? undefined : show(workspaceId, NONE);
    }
    if (!owner) {
      ledger.update((state) => { state.teams[workspaceId] = newTeam(uid); });
    } else if (owner !== uid) {
      // この PC の中にあるのは、別の人が作った物
      return show(workspaceId, noticed(uid) ? `plus:${uid}` : NONE);
    }
    if (!await isMoved(workspaceId)) {
      if (!noticed(uid)) return show(workspaceId, PC);
      try { await move(workspaceId, team); } catch (error) {
        // 決まった後の失敗なら、続ける
        if (!await isMoved(workspaceId)) {
          await show(workspaceId, PC);
          throw error;
        }
      }
    }
    await showLeft(workspaceId, uid);
    if (recordOf(workspaceId).left.length && isTeamHost(team)) await addLeft(workspaceId, team);
    await show(workspaceId, `plus:${uid}`);
    const { channels } = recordOf(workspaceId);
    if (Object.keys(channels).length) await onMoved({ channels, pages: {} });
    return save(workspaceId, { wrote: [], channels: {} });
  }

  return {
    /** 起動した時・つながった時・人や組織や役割が変わった時・お知らせを見せた時に呼ぶ。何度やってもよい @returns {Promise<boolean>} 全部済んだか */
    async catchUp() {
      let done = true;
      for (const workspaceId of new Set([...places.workspaces(), ...Object.keys(ledger.state.teams), ...(teams() ?? []).map(team => team.workspaceId)])) {
        if (workspaceId === null) continue;
        try { await settle(workspaceId); } catch (error) {
          done = false;
          onError(error);
        }
      }
      return done;
    },
    /** 前の人の物を閉じる */
    async closeAll() {
      for (const workspaceId of places.workspaces()) if (workspaceId !== null) await show(workspaceId, NONE);
    },
    /** 今の人が入っている組織ごとに、もう Plus にあるか。left は、受け取られずにこの PC に残っている物の数（種類 → 件数） */
    status: () => (ledger.state.user === null ? [] : teams() ?? []).map(({ workspaceId }) => {
      const record = recordOf(workspaceId), mine = record?.owner === ledger.state.user, left = {};
      for (const { kind } of mine ? record.left : []) left[kind] = (left[kind] ?? 0) + 1;
      return { workspaceId, moved: places.targetOf(workspaceId) === `plus:${ledger.state.user}`, left };
    }),
  };
}
