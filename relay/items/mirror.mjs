// 正本の置き場（contract.mjs の Place）の写し。ホストと端末が同じ物を使う。DOM にも Node にも触らない。
// 読むのは写しから同期で、書くのは置き場へ。ほかで変わった物は、合図のたびに続きを読んで写しへ重ねる。ワークスペースごとに 1 つ作る。
//
// ためた書き込み（disk を渡した時だけ）: 置き場へ書けない間（つながらない・移行中）の記憶と bot 全体の ToDo は、手元に残してから成功を返し、書けるようになったら順に送る。
//   1 回の write を、変える前の中身と一緒に 1 件のまま持つ。返事を受け取れなかった分が届いていたかは、その回に新しく作った物（記憶なら必ず履歴がある）が置き場にあるかで見分ける。
//   送る時は今の写しに合わせ直す（settle）。物が残っていれば変えた欄だけを今の中身に当て（merge.mjs）、確かに消されていれば捨て、見つからないだけなら届くまで残す。
// ためた分は、つなぎ先（key）を付けて残す。別のつなぎ先へ送られることは無い。
import { childOfBot, CLOSED, ItemError, LIMITS, parseRead, parseWrite } from './contract.mjs';
import { mergeWrite } from './merge.mjs';

/** 置き場へ書けない間も、手元にためて成功にする種類 */
const HELD_KINDS = new Set(['memory', 'memory_log', 'memory_use', 'todo']);
/** 送り直しても通らない断り。ほかの失敗は、つながらないのと同じに扱う */
const REFUSED = new Set(['INVALID', 'FORBIDDEN', 'TOO_LARGE', 'FULL', 'CONFLICT']);
const WRITE_TRIES = 5; // wait: ほかの書き手と食い違い続けた時に、作り直しを止めて断る回数
const RETRY_MS = { min: 1000, max: 60_000 };
const SAVE_COPY_MS = 1000;

/** 後から解ける約束（Promise.withResolvers は、古い端末のブラウザーに無い） */
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const keyOf = ({ kind, id }) => `${kind}\n${id}`;
const markOf = ({ kind, id }) => ({ kind, id });

// ── 写し ────────────────────────────────────────────────────────
// { epoch, seq, kinds: 種類 → id → { id, rev, data }, gone: 消えた物の鍵 → rev }

const emptyCopy = () => ({ epoch: null, seq: 0, kinds: new Map(), gone: new Map() });
const packed = ({ epoch, seq, kinds, gone }) => ({ epoch, seq, items: [...kinds].map(([kind, items]) => [kind, [...items.values()]]), gone: [...gone] });
const unpacked = ({ epoch, seq, items, gone }) => ({ epoch, seq, kinds: new Map(items.map(([kind, list]) => [kind, new Map(list.map(item => [item.id, item]))])), gone: new Map(gone) });

/** 今の番号と中身。消えた物と無い物は data が null */
const look = (copy, kind, id) => copy.kinds.get(kind)?.get(id) ?? { rev: copy.gone.get(keyOf({ kind, id })) ?? 0, data: null };

/** 置き場の 1 件を重ねる。古い番号なら何もしない。見え方が変わった物を marks に足す */
function put(copy, { kind, id, rev, data = null }, marks) {
  const was = look(copy, kind, id);
  if (was.rev >= rev) return;
  if (data) {
    if (!copy.kinds.has(kind)) copy.kinds.set(kind, new Map());
    copy.kinds.get(kind).set(id, { id, rev, data });
    copy.gone.delete(keyOf({ kind, id }));
    marks.push({ kind, id });
    return;
  }
  copy.gone.set(keyOf({ kind, id }), rev);
  if (!was.data) return;
  copy.kinds.get(kind).delete(id);
  marks.push({ kind, id });
  if (kind !== 'bot') return;
  // bot の子は、置き場が同じ取引で消している。その印が届くまでの間も出さない
  for (const [child, items] of copy.kinds) {
    if (!childOfBot(child)) continue;
    for (const item of [...items.values()]) if (item.data.botId === id) { items.delete(item.id); marks.push({ kind: child, id: item.id }); }
  }
}

/** 続きを最後まで読み、reading.copy へ重ねる。最初から読むしかなければ、別の写しに替えて読む。投げた時は、読めた所までが reading.copy に残る */
async function readInto(reading, { place, scope, viewer, kinds, marks }) {
  for (let more = true; more;) {
    const { epoch, seq } = reading.copy;
    const page = await place.read(scope, viewer, parseRead({ kinds, epoch, since: seq, limit: LIMITS.readMax }));
    if (page.reset) { reading.copy = emptyCopy(); continue; }
    for (const item of page.items) put(reading.copy, item, marks);
    for (const mark of page.removed) put(reading.copy, mark, marks);
    reading.copy.epoch = page.epoch;
    reading.copy.seq = page.seq;
    more = page.more;
  }
}

// ── ためた分 ──────────────────────────────────────────────────────
// 1 回の write ごとに { key, items: Write[], was }。was は items と同じ順の、変える前の中身（無ければ null）

/**
 * ためた 1 回分を、今の置き場に合わせて、送る形にする。もう届いているか、書く物が残っていなければ items は空。
 * waits は、bot か直す物が見つからないだけ（まだ届いていない・見える人から外れた）なので、送らずに残す時
 * @param {(kind: string, id: string) => { rev: number, data: object|null }} see
 * @param {(kind: string, id: string) => boolean} isRemoved
 * @returns {{ items: import('./contract.mjs').Write[], waits: boolean }}
 */
function settle({ items, was }, see, isRemoved) {
  // 使った時刻は、どのホストが作っても同じ id なので、届いたかの目印にしない
  const made = new Set(items.filter(({ kind, data }, n) => data && !was[n] && kind !== 'memory_use').map(keyOf));
  const isMade = item => made.has(keyOf(item));
  // 新しく作った物に、ためた時と違う番号が付いている = この回はもう届いている
  if (items.some(item => isMade(item) && ![0, item.base].includes(see(item.kind, item.id).rev))) return { items: [], waits: false };
  /** その 1 件を書くのに、先に在るはずの物 */
  const needs = (item, n) => {
    const botId = (item.data ?? was[n])?.botId;
    return [
      ...(botId ? [['bot', botId]] : []),
      ...(item.kind === 'memory_use' ? (isMade({ kind: 'memory', id: item.id }) ? [] : [['memory', item.id]]) : botId && !isMade(item) ? [[item.kind, item.id]] : []),
    ];
  };
  const removedMemories = new Set(items.filter(item => item.kind === 'memory' && item.data && !isMade(item) && isRemoved('memory', item.id)).map(item => item.id));
  const left = items.map((item, n) => ({ item, was: was[n], needs: needs(item, n) })).filter(({ item: { kind, id, data }, needs }) => {
    if (needs.some(need => isRemoved(...need))) return false;
    if (kind === 'memory_log') return !removedMemories.has(data?.id);
    return kind !== 'memory_use' || !(see(kind, id).data?.at >= data?.at);
  });
  return {
    items: mergeWrite(left.map(({ item }) => ({ ...item, base: see(item.kind, item.id).rev })), left.map(({ was }) => was), see),
    waits: left.some(({ needs }) => needs.some(need => !see(...need).data)),
  };
}

/**
 * @param {object} o
 * @param {string} o.key つなぎ先の名前。disk に残っていれば、そちらを使う
 * @param {import('./contract.mjs').Scope} o.scope
 * @param {import('./contract.mjs').Viewer} o.viewer
 * @param {string[]|null} [o.kinds] 読む種類を絞る（移行の印は必ず読む）
 * @param {{ load: () => { key: string, queue: object[], copy: object|null }|null, save: (state: { key: string, queue: object[], copy?: () => object }) => void }|null} [o.disk]
 *   手元の保存先。save は同期で、渡した物を全部書き切るか、何も書かずに投げる。copy は写しを返す関数で、無ければ前の写しを残す
 * @param {(error: unknown) => void} [o.onError] 続けられる失敗。文には中身を入れない
 */
export function createMirror({ key: firstKey, scope, viewer, kinds = null, disk = null, onError = () => {} }) {
  const from = { scope, viewer, kinds: kinds && [...new Set([...kinds, CLOSED])] };
  const saved = disk?.load();
  let key = saved?.key ?? firstKey, queue = saved?.queue ?? [], copy = saved?.copy ? unpacked(saved.copy) : emptyCopy();
  let pending = new Map();   // ためた分を重ねた見え方。鍵 → { kind, id, rev, data|null }
  let link = null, saveTimer = null;
  let partial = null;        // 最初から読んでいて途中で切れた写し。{ key, copy }。追いつくまでは見せない
  const listeners = new Set();

  const seeCopy = (kind, id) => look(copy, kind, id);
  const see = (kind, id) => pending.get(keyOf({ kind, id })) ?? seeCopy(kind, id);
  const closed = () => Boolean(seeCopy(CLOSED, CLOSED).data);
  const removedIn = seen => (kind, id) => copy.gone.has(keyOf({ kind, id })) && !seen(kind, id).data;
  const isRemoved = removedIn(see);

  function overlay() {
    pending = new Map();
    for (const entry of queue) if (entry.key === key) for (const { kind, id, base, data } of settle(entry, see, isRemoved).items) pending.set(keyOf({ kind, id }), { kind, id, rev: base, data });
  }

  function notify(marks) {
    for (const listener of listeners) try { listener(marks); } catch (error) { onError(error); }
  }

  function saveCopy() {
    clearTimeout(saveTimer);
    saveTimer = null;
    disk.save({ key, queue, copy: () => packed(copy) });
  }

  /** 写しが変わった。写しは作り直せるので、少し待ってまとめて残す */
  function changed(marks) {
    overlay();
    if (disk && link && !saveTimer) {
      saveTimer = setTimeout(() => { try { saveCopy(); } catch (error) { onError(error); } }, SAVE_COPY_MS);
      saveTimer.unref?.();
    }
    notify(marks);
  }

  function setQueue(next) {
    disk.save({ key, queue: next });
    queue = next;
    overlay();
  }

  // ── つながり ─────────────────────────────────────────────────────

  /** つながりを替える。前のつながりで動いている読み書きが終わってから動き出す */
  function relink(place) {
    const last = link;
    const on = link = { place, online: false, tail: last?.tail ?? Promise.resolve(), first: deferred(), nudged: deferred() };
    last?.nudged.resolve();
    if (place) void follow(on); else on.first.resolve();
    return on;
  }

  /** 読み書きを 1 本ずつにする（前の返事を待たずに書くと、自分どうしで食い違う）。待つ間につながりが替わったら、何もせず false */
  function inTurn(on, fn) {
    const running = on.tail.then(async () => {
      if (on !== link) return false;
      await fn();
      return true;
    });
    on.tail = running.catch(() => {});
    return running;
  }

  function cutOff(on) {
    on.online = false;
    on.nudged.resolve();
  }

  /** 置き場を最後まで読む。途中で切れた続きがあればそこから、無ければ start から。切れたら、読めた所までを残して投げる */
  async function readAll(place, forKey, start, marks = []) {
    const reading = partial?.key === forKey ? partial : { key: forKey, copy: start };
    if (reading === partial) partial = null;
    try {
      await readInto(reading, { ...from, place, marks });
    } catch (error) {
      if (reading.copy !== copy) partial = reading;
      throw error;
    }
    return reading.copy;
  }

  async function pull(on) {
    const marks = [], first = !copy.seq;
    let next;
    try {
      next = await readAll(on.place, key, copy.epoch === null ? emptyCopy() : copy, marks);
    } catch (error) {
      if (partial?.key !== key && marks.length) changed(marks);   // 切れる前に読めた所までは入っている
      throw error;
    }
    if (next === copy) {
      if (first && next.seq && !marks.length) return changed(null);
      if (marks.length) return changed(marks);
      return;
    }
    copy = next;
    changed(null);
  }

  /** ためた 1 回分を送り、列から外す @returns {Promise<boolean>} 今は送れずに残した時は false */
  async function deliver(on, entry) {
    for (let tries = 0; tries < WRITE_TRIES; tries++) {
      const { items, waits } = settle(entry, seeCopy, removedIn(seeCopy));
      if (closed() || waits) return false;
      const marks = entry.items.map(markOf);
      if (items.length) {
        const { revs } = await on.place.write(scope, viewer, items);
        if (!revs) { await pull(on); continue; }
        items.forEach((item, n) => put(copy, { ...item, rev: revs[n] }, marks));
      }
      // 後の回が同じ物を作り直しているなら、この回で進んだ番号から続ける
      const done = new Set(entry.items.map(keyOf));
      const follows = item => (done.has(keyOf(item)) ? { ...item, base: seeCopy(item.kind, item.id).rev } : item);
      setQueue(queue.filter(other => other !== entry).map(other => (other.key === key ? { ...other, items: other.items.map(follows) } : other)));
      changed(marks);
      return true;
    }
    throw new ItemError('CONFLICT');
  }

  /** ためた順に送る。断られた回と待つ回は残し、同じ物に触る後の回も待たせる（順が入れ替わると、消した物が戻る） */
  async function flush(on) {
    if (!scope.workspaceId && on.place.personalReadOnly) return;
    const stuck = new Set();
    for (let at = 0; at < queue.length && on === link && !closed();) {
      const entry = queue[at];
      if (entry.key === key && !entry.items.some(item => stuck.has(keyOf(item)))) {
        try {
          if (await deliver(on, entry)) continue;   // 送った回は列から消えている
        } catch (error) {
          if (!REFUSED.has(error?.code)) throw error;
          onError(error);
        }
      }
      if (entry.key === key) for (const item of entry.items) stuck.add(keyOf(item));
      at++;
    }
  }

  /** 合図のたびに追いつく。失敗したら、間をあけて試す */
  async function follow(on) {
    let stop = null, wait = RETRY_MS.min;
    while (on === link) {
      let timer;
      on.nudged = deferred();
      try {
        stop ??= await on.place.watch(scope, viewer, () => on.nudged.resolve());
        await inTurn(on, async () => {
          await pull(on);
          await flush(on);
          const recovered = !on.online;
          on.online = true;
          // 中身が変わらなくても、つながったことは保存先の状態の変化として知らせる
          if (recovered) changed([]);
        });
        wait = RETRY_MS.min;
      } catch (error) {
        on.online = false;
        if (on === link) {
          onError(error);
          timer = setTimeout(() => on.nudged.resolve(), wait);
          timer.unref?.();
          wait = Math.min(wait * 2, RETRY_MS.max);
        }
      }
      on.first.resolve();
      if (on === link) await on.nudged.promise;
      clearTimeout(timer);
    }
    on.first.resolve();
    try { await stop?.(); } catch (error) { onError(error); }
  }

  // ── 書く ────────────────────────────────────────────────────────

  const holdable = items => Boolean(disk) && items.every(({ kind }) => HELD_KINDS.has(kind));
  /** まだ送れていない回と同じ物に触るか */
  const behind = items => queue.some(entry => entry.key === key && entry.items.some(a => items.some(b => keyOf(a) === keyOf(b))));

  /** 手元に残せたら成功 */
  function hold(items, was, code, cause) {
    if (!holdable(items)) throw Object.assign(new ItemError(code), { cause });
    setQueue([...queue, { key, items, was }]);
    notify(items.map(markOf));
    return {};
  }

  async function send(on, build) {
    const seen = new Map();   // 最初に見た中身。食い違ってやり直す時に、その後にほかで変わった欄を見分ける
    for (let tries = 0; tries < WRITE_TRIES; tries++) {
      const wanted = build(mirror);
      if (!wanted.length) return { revs: [] };
      // 置き場を通った後と同じ形（undefined の欄が無い）にし、呼んだ側の物とも切り離す
      const items = parseWrite({ items: JSON.parse(JSON.stringify(wanted)) }, scope);
      for (const item of items) if (!seen.has(keyOf(item))) seen.set(keyOf(item), see(item.kind, item.id).data);
      const was = items.map(item => seen.get(keyOf(item)));
      if (!on.online) return hold(items, was, 'OFFLINE');
      if (closed() && items.some(({ kind }) => kind !== CLOSED)) return hold(items, was, 'CLOSED');
      if (holdable(items) && ((!scope.workspaceId && on.place.personalReadOnly) || behind(items))) return hold(items, was);
      const sent = tries ? mergeWrite(items, was, see) : items;
      let result;
      try {
        result = await on.place.write(scope, viewer, sent);
      } catch (error) {
        // 契約の知らせより先に個人の Plus から拒否が届く場合も、同じ人の記憶と ToDo だけは保持する。
        if (error?.code === 'FORBIDDEN' && holdable(items) && !scope.workspaceId && key.startsWith('plus:')) return hold(items, was);
        if (REFUSED.has(error?.code)) throw error;
        // 届いたかは分からない。build をやり直さず同じ物をためれば、届いていても 1 回になる
        cutOff(on);
        return hold(items, was, 'OFFLINE', error);
      }
      if (result.revs) {
        const marks = [];
        sent.forEach((item, n) => put(copy, { ...item, rev: result.revs[n] }, marks));
        changed(marks);
        return { revs: result.revs };
      }
      try { await pull(on); } catch (error) { cutOff(on); onError(error); }
    }
    throw new ItemError('CONFLICT');
  }

  const mirror = {
    /** 今のつなぎ先の名前 */
    get key() { return key; },
    /** この区切りがまだ一度も書かれていなければ 0。全件消した後や、読める物が無い人にも番号は残る */
    get initialized() { return copy.epoch !== null; },
    get seq() { return copy.seq; },
    /** 置き場に追いついているか */
    get online() { return Boolean(link?.online); },

    /**
     * ほかの道で置き場に届かなかった時に、つながりを確かめ直す。合図の線だけが残って止まると、ここでは気づけない。
     * 切れていると分かった後は、follow の試し直しに任せる
     */
    check() { if (link?.online) link.nudged.resolve(); },

    /** @returns {{ id: string, rev: number, data: object }[]} data は書き換えない。まだ送れていない物の rev は、置き場の今の番号（無ければ 0）で、送れた時に進む */
    list(kind) {
      const found = new Map(copy.kinds.get(kind));
      for (const item of pending.values()) {
        if (item.kind !== kind) continue;
        if (item.data) found.set(item.id, { id: item.id, rev: item.rev, data: item.data }); else found.delete(item.id);
      }
      return [...found.values()];
    },
    get(kind, id) {
      const { rev, data } = see(kind, id);
      return data ? { id, rev, data } : undefined;
    },
    /**
     * 今のつなぎ先で、確かに消された物か。見つからないだけ（読めていない・つなぎ先を替えた・見える人から外れた）なら false。
     * 手元に残した物を消してよいかは、get が無いことではなく、これで決める
     */
    isRemoved,
    /** write へ渡す 1 件。data が null なら消す */
    change: (kind, id, data) => ({ kind, id, base: see(kind, id).rev, data }),

    /**
     * 書く。食い違ったら続きを読み、build をもう一度呼ぶ（何度呼ばれてもよい形にする）。書く物が無ければ空の配列を返す。
     * 記憶と bot 全体の ToDo は、同じ欄をほかの端末が先に変えていれば、そちらが残る（merge.mjs）。実際に入った中身は get で読む。
     * 断りは ItemError。contract.mjs の ERRORS のほかに、OFFLINE（つながらない）・CLOSED（移行中）・CONFLICT（何度やり直しても食い違う）
     * @param {(mirror: object) => import('./contract.mjs').Write[]} build
     * @returns {Promise<{ revs?: number[] }>} revs は、手元にためた時は無い
     */
    async write(build) {
      let result;
      for (let done = false; !done;) {
        const on = link;
        if (!on) throw new ItemError('OFFLINE');
        await on.first.promise;
        done = await inTurn(on, async () => { result = await send(on, build); });
      }
      return result;
    },

    /** @param {(marks: { kind: string, id: string }[]|null) => void} listener null は、全部が替わった時。返り値でやめる */
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /** 今のつなぎ先へつなぐ。null は切る（写しは残る） @returns {Promise<boolean>} 最初の試みで追いつけたか。だめでも、裏で試し続ける */
    async connect(place) {
      const on = relink(place);
      await on.first.promise;
      return on.online;
    },

    /**
     * つなぎ先を替える。先に全部を読み、読めてから、写し・ためた分・つなぎ先の名前を一度に替える。読めなければ、何も変えずに投げる。
     * 元が移行中・移行済みなら、ためた分も持っていく。違えば、元のつなぎ先へ戻った時に送る
     * @param {(() => boolean)|null} [unless] 替える直前、書き込みが止まった所で聞く。true なら替えずに CONFLICT
     */
    async switchTo(nextKey, place, unless = null) {
      const next = await readAll(place, nextKey, emptyCopy());
      const swap = async () => {
        // ログアウトや Plus の別人への切り替えは移行ではない。元の資格も、印の有無も当てにしない。
        const canCarry = nextKey !== 'none' && !(key.startsWith('plus:') && nextKey.startsWith('plus:'));
        // 移行の通知より先に切り替わることがある。印を確認できなければ元の名前で残す。
        if (canCarry && !scope.workspaceId && link.place?.personalReadOnly && !closed() && queue.some(entry => entry.key === key)) {
          try { await pull(link); } catch (error) { onError(error); }
        }
        // 前にも使った置き場なら、そこで消えた物の番号が残っている。作った物は、そこから続ける
        const moved = (item) => { const at = look(next, item.kind, item.id); return { ...item, base: at.data ? 0 : at.rev }; };
        const carried = canCarry && closed() ? queue.map(entry => (entry.key === key ? { ...entry, key: nextKey, items: entry.items.map(moved) } : entry)) : queue;
        if (unless?.()) throw new ItemError('CONFLICT');
        disk?.save({ key: nextKey, queue: carried, copy: () => packed(next) });
        key = nextKey;
        queue = carried;
        copy = next;
        partial = null;
        overlay();
        relink(place);
      };
      while (!await inTurn(link, swap));
      notify(null);
    },

    /** 写しを残して終わる。以後は書けない */
    close() {
      link.nudged.resolve();
      link = null;
      listeners.clear();
      if (saveTimer) saveCopy();
    },
  };
  overlay();
  relink(null);
  return mirror;
}
