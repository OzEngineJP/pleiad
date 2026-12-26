// bot 全体の ToDo（正本の kind `todo`）。項目の形は core/todos.mjs が中で扱う形で、読み書きの決まりもそちら。ここは正本との間だけを持つ。
// 正本に居ない bot（組み込みの bot・移す前）の ToDo と、会話・スレッド・リストの ToDo は、今までの表のまま（core/todos.mjs）。
//
// 持ち主の版（ifRev）は置き場には無いので、このホストが覚える: その bot の項目が最後に変わった番号（消した時も含む）。
// 画面が新しいものだけを映せるように、手元にためた書き込みや裏で送っている書き込みで中身が変わった時も、必ず前より大きくする。
import { isDeepStrictEqual } from 'node:util';
import { inWorkspace } from '../../../web/workspace-key.mjs';
import { BotStoreError, readOldBots } from '../../bots/store.mjs';
import { concernThread, followUpTable } from '../../brain/follow-ups.mjs';
import { openData } from '../../data-schema.mjs';
import { todoTable } from '../../db.mjs';
import { fromStored } from '../../todos.mjs';

const KIND = 'todo';

/** 項目 → 正本の中身。held（今の中身）にある知らない欄は残す */
function toData(botId, item, held, hostId) {
  const followUp = item.external?.followUp;
  // 初めて共有する時だけ、スレッドのあるホストを残す。ほかのホストからの編集で引き取らない。
  const thread = concernThread(followUp);
  const external = followUp?.type === 'concern' && thread && !followUp.threadHostId && !concernThread(held?.external?.followUp) && hostId
    ? { ...item.external, followUp: { ...followUp, threadHostId: hostId } } : item.external;
  const { external: _external, ...kept } = held ?? {};
  return {
    ...(!held && hostId ? { h: hostId } : {}),
    ...kept, botId, title: item.title ?? '', text: item.text ?? '', status: item.status, order: item.order, after: item.after ?? [], links: item.links ?? [],
    by: item.by ?? null, updatedBy: item.updatedBy ?? null, createdAt: item.createdAt ?? null, updatedAt: item.updatedAt ?? null,
    ...(external ? { external } : {}),
  };
}
const fromData = (id, data) => ({
  id, text: data.text, title: data.title || null, status: data.status, order: data.order, after: data.after, links: data.links,
  external: data.external ?? null, by: data.by ?? null, updatedBy: data.updatedBy ?? null, createdAt: data.createdAt ?? null, updatedAt: data.updatedAt ?? null,
});
const byOrder = (a, b) => a.order - b.order || (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id);

/** 前と後の並びの違いを、画面へ配る changed にする（並び順の振り直しだけの項目は入れない） */
function changesBetween(before, after) {
  const held = new Map(before.map(item => [item.id, item]));
  const changed = [];
  for (const item of after) {
    const was = held.get(item.id);
    held.delete(item.id);
    if (!was) changed.push({ id: item.id, action: 'added' });
    else if (was.status !== item.status) changed.push({ id: item.id, action: item.status === 'done' ? 'done' : item.status === 'doing' ? 'started' : 'reopened' });
    else if (!isDeepStrictEqual({ ...was, order: 0, updatedAt: 0, updatedBy: 0 }, { ...item, order: 0, updatedAt: 0, updatedBy: 0 })) changed.push({ id: item.id, action: 'updated' });
    else if (was.updatedAt !== item.updatedAt) changed.push({ id: item.id, action: 'moved' });
  }
  return [...changed, ...[...held.keys()].map(id => ({ id, action: 'removed' }))];
}

/**
 * bot 全体の ToDo の、このホストから見た読み書き。
 * @param {{ of: (workspaceId: string|null) => object, all: (kind: string) => object[], onChange: (listener: Function) => () => void }} places core/place/index.mjs
 * @param {object} [o]
 * @param {() => string|null} [o.hostId] 今のこのホストの id（core/place/this-host.mjs）
 * @param {(id: string) => boolean} [o.isThisHost]
 * @param {(code: string) => void} [o.onError] 裏で送った書き込みが通らなかった時。中身は渡さない
 */
export function createBotTodos(places, { hostId = () => null, isThisHost = id => id === hostId(), onError = () => {} } = {}) {
  const sending = new Map();   // 項目の id → { botId, data（消すなら null）, token }。stage で裏へ回し、まだ終わっていないもの
  const listeners = new Set();
  const seen = new Map();      // botId → { rev, items }（最後に見た並び）

  const botOf = botId => places.all('bot').find(bot => bot.id === botId);
  const mirrorOf = botId => { const bot = botOf(botId); return bot ? places.of(bot.workspaceId) : null; };

  /** 全部の bot の項目: id → { botId, data, rev } */
  function rows() {
    const out = new Map(places.all(KIND).map(({ id, rev, data }) => [id, { botId: data.botId, data, rev }]));
    for (const [id, { botId, data }] of sending) if (data) out.set(id, { botId, data, rev: out.get(id)?.rev ?? 0 }); else out.delete(id);
    return out;
  }
  function byBot() {
    const out = new Map();
    for (const [id, { botId, data, rev }] of rows()) {
      if (!out.has(botId)) out.set(botId, { items: [], top: 0 });
      const list = out.get(botId);
      list.items.push(fromData(id, data));
      list.top = Math.max(list.top, rev);
    }
    for (const { items } of out.values()) items.sort(byOrder);
    return out;
  }
  const list = botId => structuredClone(seen.get(botId)?.items ?? []);

  /** 並びを見直し、中身が変わった bot の版を進めて知らせる */
  function refresh() {
    const now = byBot();
    for (const botId of new Set([...now.keys(), ...seen.keys()])) {
      const { items, top } = now.get(botId) ?? { items: [], top: 0 };
      const was = seen.get(botId) ?? { rev: 0, items: [] };
      if (isDeepStrictEqual(was.items, items) && top <= was.rev) continue;
      // 消えた項目の番号は、写しが消えた物の番号として持っている
      const mirror = mirrorOf(botId);
      const kept = new Set(items.map(item => item.id));
      const gone = mirror ? was.items.filter(item => !kept.has(item.id)).map(item => mirror.change(KIND, item.id, null).base) : [];
      const rev = Math.max(was.rev + 1, top, ...gone);
      seen.set(botId, { rev, items });
      const changed = changesBetween(was.items, items);
      const changedIds = new Set(changed.map(c => c.id));
      const by = items.find(item => changedIds.has(item.id))?.updatedBy ?? null;
      for (const listener of listeners) try { listener(botId, { rev, items, changed, by }); } catch { onError('LISTENER'); }
    }
  }
  for (const [botId, { items, top }] of byBot()) seen.set(botId, { rev: top, items });
  places.onChange((_workspaceId, marks) => { if (!marks || marks.some(({ kind }) => kind === KIND || kind === 'bot')) refresh(); });

  return {
    /** この bot の ToDo が正本にあるか（bot が正本に居る） */
    has: botId => Boolean(botOf(botId)),
    isThisHost,
    list,
    rev: botId => seen.get(botId)?.rev ?? 0,
    /** 全部の bot の項目 */
    all: () => [...seen].flatMap(([botId, { items }]) => items.map(item => ({ botId, item }))),
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /**
     * 書く。build() は今の並びから { items（足す・変える項目）, removed（消す id） } を作る（何も無ければ null）。
     * 食い違えば続きを読み、build をもう一度呼ぶ
     */
    async write(botId, build) {
      const target = mirrorOf(botId);
      await target.write((mirror) => {
        const next = build();
        if (!next) return [];
        const removed = next.removed.filter(id => mirror.get(KIND, id)).map(id => mirror.change(KIND, id, null));
        return [...removed, ...next.items.flatMap((item) => {
          const held = mirror.get(KIND, item.id)?.data;
          const data = JSON.parse(JSON.stringify(toData(botId, item, held, hostId())));
          return isDeepStrictEqual(held, data) ? [] : [mirror.change(KIND, item.id, data)];
        })];
      });
    },

    /**
     * 裏で書く（呼び元を待たせない所）。読む側にはすぐ見える。返る約束は、置き場へ書けたら（手元にためた時も）true、通らなければ false。
     * 同じ id の物をもう一度書いても同じになる
     */
    stage(botId, { items = [], removed = [] }) {
      const target = mirrorOf(botId);
      const token = Symbol('todo');
      const entries = [
        ...removed.map(id => [id, null]),
        ...items.map(item => [item.id, JSON.parse(JSON.stringify(toData(botId, item, target.get(KIND, item.id)?.data, hostId())))]),
      ];
      for (const [id, data] of entries) sending.set(id, { botId, data, token });
      refresh();
      const written = target.write(mirror => entries.filter(([id, data]) => data || mirror.get(KIND, id)).map(([id, data]) => mirror.change(KIND, id, data)));
      return written.then(() => true, (error) => { onError(String(error?.code ?? error?.name ?? 'Error')); return false; })
        .then((ok) => {
          for (const [id] of entries) if (sending.get(id)?.token === token) sending.delete(id);
          refresh();
          return ok;
        });
    },
  };
}

/**
 * このワークスペースの bot の ToDo を、前の形（pleiad.db の表）から作る。組み込みの bot の分は、このホストの表に残す。
 * @param {string} dataDir
 * @param {{ hostId?: string, workspaceId?: string|null }} [o] null は個人
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>}
 */
export async function readOld(dataDir, { hostId, workspaceId = null } = {}) {
  const all = (await readOldBots(dataDir)).filter(bot => !bot.plain);
  if (all.some(bot => bot.workspaceUnavailable)) throw new BotStoreError('BOTS_UNREADABLE', 'bots.workspaces.json could not be read');
  const bots = all.filter(bot => inWorkspace(bot, workspaceId));
  if (!bots.length) return [];
  const handle = openData(dataDir);
  try {
    // 気がかり・予約が ToDo の行になる前の版のデータは、ここで行にする（本体が最初に開く時と同じ 1 回だけの移し）
    followUpTable(handle.db, Date.now);
    const table = todoTable(handle.db);
    return bots.flatMap(bot => table.list('bot', bot.id).map(fromStored).map(item => ({ kind: KIND, id: item.id, base: 0, data: toData(bot.id, item, null, hostId) })));
  } finally { handle.release(); }
}
