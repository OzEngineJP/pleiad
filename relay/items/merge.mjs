// 書いている間に、ほかの端末が同じ物を変えていた時の合わせ方（記憶と bot 全体の ToDo）。写し（mirror.mjs）が、ためた分を送る時と、食い違って書き直す時に使う。
//   直す: 変える前と比べて、変えた欄だけを今の中身に当てる。同じ欄をほかの端末も変えていれば、置き場にある方を残す。
//     並びの欄（LISTS）を両方が変えていれば、1 件ずつ、足した物は足し、外した物は外す。
//   消す・忘れる: 変える前と比べて、本文か題が変わっていれば取りやめる。
//   記憶の履歴: 一緒に書く履歴を、実際に残る中身に合わせる。当てなかった本文は unapplied: { op, text } に残し、何も当たらなければ op を 'kept' にする。
import { equal } from './contract.mjs';

/** 変わっていたら、消すのを取りやめる欄 */
const CONTENT = { memory: ['text'], todo: ['title', 'text'] };
/** 分けると意味が変わるので、どちらかの物をまとめて使う欄（本文とその書き手、段とその作業場所） */
const TOGETHER = { memory: [['text', 'by', 'origBy'], ['tier', 'workspace']], todo: [] };
/** 出どころ 1 件の同一判定の鍵（発言・投稿の場所と引用） */
export const sourceKey = (s) => JSON.stringify([s?.kind, s?.sessionId, s?.messageId, s?.channelId, s?.postId, s?.quote]);
/** 1 件ずつ合わせる並びの欄と、同じ物かを見る鍵。リンクの id は足すたびに作られるので、id と題を除いて見る */
const LISTS = { memory: { sources: sourceKey }, todo: { after: id => id, links: ({ id, title, ...target }) => JSON.stringify(target) } };
/** 最後に直した印。後の方を使う */
const STAMPS = ['updatedAt', 'updatedBy'];

/** 並びの was から mine への足し引きを now に当てる。順番は now のままで、足した物は後ろに付ける */
function mergeList(keyOf, was = [], mine = [], now = []) {
  const same = (list, item) => list.find(other => keyOf(other) === keyOf(item));
  const list = now.filter(item => !same(was, item) || same(mine, item))
    .map(item => (equal(same(was, item), item) ? same(mine, item) : item));   // 題など、中身だけを直した物
  for (const item of mine) if (!same(was, item) && !same(list, item)) list.push(item);
  return list;
}

/** was から mine への変更を now に当てる。lost は当てなかった欄（まとまりの先頭）、kept は変えた欄がどれも当たらなかった時 */
function mergeFields(kind, was, mine, now) {
  const joined = TOGETHER[kind].flat();
  const alone = [...new Set([...Object.keys(was), ...Object.keys(mine)])].filter(field => !joined.includes(field) && !STAMPS.includes(field));
  const data = { ...now }, lost = [];
  let applied = 0;
  for (const fields of [...TOGETHER[kind], ...alone.map(field => [field])]) {
    const differ = (a, b) => fields.some(field => !equal(a[field], b[field]));
    if (!differ(was, mine)) continue;
    const both = differ(was, now) && differ(mine, now), [field] = fields, keyOf = LISTS[kind][field];
    if (both && !keyOf) { lost.push(field); continue; }
    applied++;
    if (both) data[field] = mergeList(keyOf, was[field], mine[field], now[field]);
    else for (const field of fields) if (mine[field] === undefined) delete data[field]; else data[field] = mine[field];
  }
  const kept = lost.length > 0 && !applied;
  if (!kept && mine.updatedAt > (now.updatedAt ?? 0)) for (const field of STAMPS) if (mine[field] !== undefined) data[field] = mine[field];
  return { data, lost, kept };
}

/** 記憶と一緒に書く履歴を、実際に残る中身に合わせる */
function mergeRecord(record, { data, lost, kept, text }, now) {
  const { fp, place, before, after, entry, ...rest } = record;
  const unapplied = { op: record.op, ...(lost.includes('text') ? { text } : {}) };
  if (kept) return { ...rest, op: 'kept', text: now.text, unapplied };
  if (!data) return { ...record, ...(entry ? { entry: now } : {}) };
  return {
    ...rest, text: data.text,
    ...(fp && record.text === data.text ? { fp } : {}),
    ...(place && !lost.includes('tier') ? { place } : {}),
    ...(after ? { before: now, after: data } : {}),
    ...(unapplied.text === undefined ? {} : { unapplied }),
  };
}

/**
 * 1 回の書き込みを、今の中身に合わせ直す。並びと数は変えない（取りやめた物は、今と同じ中身になる）
 * @param {import('./contract.mjs').Write[]} items
 * @param {(object|null)[]} was items と同じ順の、変える前の中身（無ければ null）
 * @param {(kind: string, id: string) => { rev: number, data: object|null }} see 今の中身
 * @returns {import('./contract.mjs').Write[]}
 */
export function mergeWrite(items, was, see) {
  const cancelled = new Set();   // 消すのを取りやめた物の id
  items.forEach(({ kind, id, data }, n) => {
    const now = see(kind, id).data;
    if (!data && was[n] && now && CONTENT[kind]?.some(field => !equal(was[n][field], now[field]))) cancelled.add(id);
  });
  const outcomes = new Map();    // 記憶の id → 合わせた結果と、当てようとした（忘れる時は、忘れようとした）本文
  const merged = items.map((item, n) => {
    const { kind, id } = item, now = see(kind, id).data;
    if (!now) return item;
    if (!item.data) {
      const kept = cancelled.has(id);
      if (kind === 'memory') outcomes.set(id, { data: null, lost: kept ? ['text'] : [], kept, text: was[n]?.text });
      return kept ? { ...item, data: now } : item;
    }
    if (!CONTENT[kind]) return item;
    let mine = item.data;
    // 消すのを取りやめた ToDo は、それを待つ順も外さない
    if (kind === 'todo' && was[n]?.after.some(before => cancelled.has(before))) mine = { ...mine, after: was[n].after };
    const outcome = mergeFields(kind, was[n] ?? {}, mine, now);
    if (kind === 'memory') outcomes.set(id, { ...outcome, text: mine.text });
    return { ...item, data: outcome.data };
  });
  return merged.map((item) => {
    const outcome = item.kind === 'memory_log' && item.data && outcomes.get(item.data.id);
    return outcome ? { ...item, data: mergeRecord(item.data, outcome, see('memory', item.data.id).data) } : item;
  });
}
