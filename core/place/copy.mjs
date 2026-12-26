// 正本の置き場（relay/items/contract.mjs の Place）の全部を、別の置き場へ写す部品。順番と、途中で落ちた時の始末は move.mjs。
// side は { place, scope, viewer }。例外の文に、中身・題・名前を入れない（見出しは id が名前なので、id も入れない）。
import { createHash } from 'node:crypto';
import { NAME_MAX, nameKey } from '../bots/store.mjs';
import { childOfBot, CLOSED, ItemError, LIMITS, parseWrite } from '../../relay/items/contract.mjs';

/** 移す種類。印は含まない */
const KINDS = ['channel', 'heading', 'bot', 'bot_host', 'memory', 'memory_log', 'memory_use', 'todo', 'routine'];
const TRIES = 5;
const keyOf = ({ kind, id }) => `${kind}\n${id}`;

/** 欄の並び順を問わない要約値（保存先が並びを変えることがある） */
export function hashOf(value) {
  const sorted = v => (Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(key => [key, sorted(v[key])])) : v);
  return createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
}

/** 全部を読む @returns {Promise<{ items: Map<string, { kind: string, id: string, rev: number, data: object }>, gone: Map<string, number> }>} */
export async function readAll({ place, scope, viewer }, kinds = null) {
  for (let tries = 0; tries < TRIES; tries++) {
    const items = new Map(), gone = new Map();
    let epoch = null, since = 0, page;
    do {
      page = await place.read(scope, viewer, { kinds, epoch, since, limit: LIMITS.readMax });
      if (page.reset) break;
      // 読む間に変わった物は、後ろの番号でもう一度届く
      for (const item of page.items) { items.set(keyOf(item), item); gone.delete(keyOf(item)); }
      for (const mark of page.removed) { gone.set(keyOf(mark), mark.rev); items.delete(keyOf(mark)); }
      ({ epoch, seq: since } = page);
    } while (page.more);
    if (!page.reset) return { items, gone };
  }
  throw new ItemError('CONFLICT');
}

/** 手元の写し（relay/items/mirror.mjs）の全部 */
export const mirrorAll = mirror => ({ items: new Map(KINDS.flatMap(kind => mirror.list(kind).map(item => [keyOf({ kind, id: item.id }), { kind, ...item }]))) });

const revOf = ({ items, gone }, item) => items.get(keyOf(item))?.rev ?? gone.get(keyOf(item)) ?? 0;
export const closedOf = all => all.items.get(keyOf({ kind: CLOSED, id: CLOSED })) ?? null;

/** 移行の印を読む @returns {Promise<{ rev: number, data: object }|null>} */
export const readClosed = async side => closedOf(await readAll(side, [CLOSED]));

async function write(side, items) {
  const sent = parseWrite({ items: JSON.parse(JSON.stringify(items)) }, side.scope);
  return side.place.write(side.scope, side.viewer, sent);
}

/**
 * 移行の印を付ける・外す・替える。見た時の番号から変わっていたら書かない（先に書いた 1 つだけが通る）
 * @param {number} base 0 なら、印が無い時だけ
 * @returns {Promise<number|null>} 新しい番号。食い違ったら null
 */
export async function putClosed(side, base, data) {
  const item = { kind: CLOSED, id: CLOSED };
  const now = base ? null : await readAll(side, [CLOSED]);
  if (now && closedOf(now)) return null;
  const { revs } = await write(side, [{ ...item, base: now ? revOf(now, item) : base, data }]);
  return revs?.[0] ?? null;
}

// ── 行き先に合わせる ────────────────────────────────────────────────

/** 置き場に 1 つだけのチャンネル。一時チャットと、bot ごとの DM */
const onlyOne = ({ kind, data }) => (kind !== 'channel' ? null : data.home ? 'home' : data.kind === 'dm' ? `dm\n${data.botId}` : null);

/** 同じ名前に付ける番号。bot の名前に空白は使えない */
function numbered(name, taken) {
  for (let n = 2; ; n++) {
    const tail = `-${n}`, next = [...name].slice(0, NAME_MAX - tail.length).join('') + tail;
    if (!taken.has(nameKey(next))) return next;
  }
}

/**
 * 足す物を決める。行き先にある id は外す（行き先の物が残る）。行き先と同じ名前の bot には番号を付ける。
 * 1 つだけのチャンネルが行き先にもあれば、行き先の方に寄せる。channels は、寄せた元の id → 行き先の id
 */
export function additions(source, dest) {
  const from = [...source.items.values()].filter(({ kind }) => kind !== CLOSED), there = [...dest.items.values()];
  const kept = new Map(there.filter(onlyOne).map(item => [onlyOne(item), item.id]));
  const channels = Object.fromEntries(from.filter(item => kept.has(onlyOne(item)) && kept.get(onlyOne(item)) !== item.id).map(item => [item.id, kept.get(onlyOne(item))]));
  const added = from.filter(item => !dest.items.has(keyOf(item)) && !(item.kind === 'channel' && channels[item.id]));

  const names = items => items.filter(({ kind }) => kind === 'bot').map(({ data }) => nameKey(data.name));
  const theirs = new Set(names(there)), taken = new Set([...theirs, ...names(from)]);
  const renamed = new Map();
  for (const { kind, id, data } of added) {
    if (kind !== 'bot' || !theirs.has(nameKey(data.name))) continue;
    const to = numbered(data.name, taken);
    taken.add(nameKey(to));
    renamed.set(id, { from: data.name, to });
  }
  const items = added.map(({ kind, id, data }) => {
    if (kind === 'bot') {
      const channelId = channels[data.pulse.channelId];
      return { kind, id, data: { ...data, ...(renamed.has(id) && { name: renamed.get(id).to }), ...(channelId && { pulse: { ...data.pulse, channelId } }) } };
    }
    if (kind === 'routine' && channels[data.channelId]) return { kind, id, data: { ...data, channelId: channels[data.channelId] } };
    const bot = kind === 'channel' && data.kind === 'dm' ? renamed.get(data.botId) : null;
    return { kind, id, data: bot && data.name === bot.from ? { ...data, name: bot.to } : data };
  });
  return { items, channels, renamed: [...renamed.values()] };
}

// ── 写す・確かめる・外す ───────────────────────────────────────────────

/**
 * 足す物を 1 回で書く。行き先がほかで変わったら、読み直して決め直す。
 * @param {boolean} replace 行き先は移行済みの控えなので、そこにある物を全部置き換える
 * @param {(wrote: { kind: string, id: string, hash: string }[]) => void} before 書く直前に呼ぶ（返事を受け取れなくても、書いた物を後で見分けるため）
 */
export async function copyItems(source, dest, { replace, before }) {
  for (let tries = 0; tries < TRIES; tries++) {
    const there = await readAll(dest);
    if (closedOf(there)) throw new ItemError('CLOSED');
    const plan = additions(source, replace ? { items: new Map() } : there);
    const wrote = plan.items.map(({ kind, id, data }) => ({ kind, id, hash: hashOf(data) }));
    const kept = new Set(plan.items.map(keyOf));
    // bot の子は、bot を消すと一緒に消える
    const dropped = !replace ? [] : [...there.items.values()]
      .filter(item => !kept.has(keyOf(item)) && !(childOfBot(item.kind) && !kept.has(keyOf({ kind: 'bot', id: item.data.botId }))));
    const items = [...plan.items, ...dropped.map(({ kind, id }) => ({ kind, id, data: null }))].map(item => ({ ...item, base: revOf(there, item) }));
    before(wrote);
    const { revs } = items.length ? await write(dest, items) : { revs: [] };
    if (revs) return { ...plan, wrote: wrote.map((item, n) => ({ ...item, rev: revs[n] })) };
  }
  throw new ItemError('CONFLICT');
}

/** 読み戻して、件数と中身を比べる。書いた後にほかで変わった物は、番号が進んでいるので合っているとみなす */
export async function checkItems(dest, wrote) {
  const there = await readAll(dest);
  const missing = wrote.filter((item) => {
    if (revOf(there, item) > item.rev) return false;
    const found = there.items.get(keyOf(item));
    return !found || hashOf(found.data) !== item.hash;
  });
  if (missing.length) throw new ItemError('MISMATCH', `${missing.length}/${wrote.length}`);
}

/** やめた移行が書いた物を、行き先から外す。書いた後にほかで変わった物と、ほかの人が子を足した bot は残す */
export async function removeItems(dest, wrote) {
  const ours = new Map(wrote.map(item => [keyOf(item), item.hash]));
  for (let tries = 0; tries < TRIES; tries++) {
    const there = await readAll(dest);
    const untouched = item => ours.get(keyOf(item)) === hashOf(item.data);
    const live = [...there.items.values()], keptBots = new Set();
    for (const item of live) if (childOfBot(item.kind) && !untouched(item)) keptBots.add(item.data.botId);
    const removed = live.filter(item => untouched(item) && !keptBots.has(item.kind === 'bot' ? item.id : item.data.botId));
    const bots = new Set(removed.filter(({ kind }) => kind === 'bot').map(({ id }) => id));
    const items = removed.filter(item => !(childOfBot(item.kind) && bots.has(item.data.botId))).map(({ kind, id, rev }) => ({ kind, id, base: rev, data: null }));
    if (!items.length || (await write(dest, items)).revs) return;
  }
  throw new ItemError('CONFLICT');
}

/**
 * 移行済みの控えの中身を全部消し、移り先の印だけを残す。途中で落ちても、もう一度呼べば済む。
 * 控えになった後に書かれた物があれば、今の保存先としてまた使われているので、それと印には触らない
 * @param {{ rev: number, data: object }} closed 控えになった時の印
 * @returns {Promise<boolean>} 控えのままか
 */
export async function eraseItems(side, closed) {
  const now = await readClosed(side);
  if (now && now.data.to !== closed.data.to) return false;
  if (now && await putClosed(side, now.rev, null) === null) throw new ItemError('CONFLICT');
  const live = [...(await readAll(side)).items.values()], old = live.filter(({ rev }) => rev < closed.rev);
  if (old.length < live.length) return false;
  const bots = new Set(old.filter(({ kind }) => kind === 'bot').map(({ id }) => id));
  const items = old.filter(({ kind, data }) => !(childOfBot(kind) && bots.has(data.botId))).map(({ kind, id, rev }) => ({ kind, id, base: rev, data: null }));
  if (items.length && !(await write(side, items)).revs) throw new ItemError('CONFLICT');
  await putClosed(side, 0, closed.data);
  return true;
}
