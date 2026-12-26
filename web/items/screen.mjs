// 画面の読み元（web/ui/data/screen-items.mjs）と、ホストの答え・ホストの操作の重ね方。DOM にも Node にも触らない。
// 保存先を使う時、顔ぶれと定義は保存先の物、未読・最後の投稿・行き先のホストはホストの答えの物。使わない時は、どれも渡した物のまま。
import { HOST_READY } from '../host-connection.mjs';
import { isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

const COUNTS = ['unread', 'mentions', 'unreadThreads'];
// 保存先に無ければ「無い」の欄。ホストの行に残っている値は使わない
const OPTIONAL = ['home', 'archivedAt', 'notify', 'botId', 'people', 'createdBy'];
const BOT_FIELDS = ['name', 'icon', 'color', 'persona', 'createdAt', 'updatedAt'];
/** ホストに届かない時に、保存先へ直接書ける操作と欄 */
const WRITES = {
  'channels.update': { kind: 'channel', key: 'channelId', fields: ['name', 'purpose', 'memo', 'notify', 'members'] },
  'bots.update': { kind: 'bot', key: 'botId', fields: ['name', 'icon', 'color', 'persona'] },
};

const byId = rows => {
  const found = new Map();
  for (const row of rows) {
    if (!found.has(row.id)) found.set(row.id, []);
    // 同じ物を何台も持つ時は、手元の PC の行を先にする
    if (isOwnHost(row.hostId)) found.get(row.id).unshift(row); else found.get(row.id).push(row);
  }
  return found;
};

/**
 * 脇の一覧（web/host-scoped-merge.mjs の結果）に保存先を重ねる
 * @param {{ list: (kind: string) => object[]|null }|null|undefined} items
 * @param {{ channels: object[], bots: object[], unreached: object[] }} merged
 */
export function storedDirectory(items, merged) {
  const channels = items?.list('channel');
  if (!channels) return merged;
  const bots = items.list('bot');
  const own = ownHostIdOrNull() ?? undefined;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const channelRows = byId(merged.channels), botRows = byId(merged.bots);
  const dms = new Map(channels.filter(c => c.kind === 'dm').map(c => [c.botId, c.id]));
  return {
    ...merged,
    channels: channels.map(def => {
      const rows = channelRows.get(def.id) ?? [];
      const row = { ...rows[0] };
      for (const field of OPTIONAL) delete row[field];
      for (const field of COUNTS) row[field] = rows.reduce((sum, r) => sum + (r[field] ?? 0), 0);
      const lastPostAt = Math.max(0, ...rows.map(r => r.lastPostAt ?? 0));
      return { ...row, ...def, hostId: rows[0]?.hostId ?? own, ...lastPostAt && { lastPostAt } };
    }).sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
    bots: [
      ...bots.map(def => {
        const rows = botRows.get(def.id) ?? [];
        const row = rows.find(r => r.hostId === def.usualHostId) ?? rows[0];
        const dmChannelId = row?.dmChannelId ?? dms.get(def.id);
        return { ...row, id: def.id, ...Object.fromEntries(BOT_FIELDS.map(field => [field, def[field]])),
          hostId: row?.hostId ?? def.usualHostId ?? own, ...dmChannelId && { dmChannelId } };
      }),
      // 組み込みの bot（bot なし）は保存先に無い。投稿の名前を引くので残す
      ...merged.bots.filter(b => b.plain && !bots.some(def => def.id === b.id)),
    ].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : 1)),
  };
}

/**
 * そのホストに今は頼めないか（止まっている・切れている）。分からなければ頼める扱い
 * @param {() => { id: string, state: string }[]} hosts 脇の一覧と同じ行（web/workspace-hosts.mjs の channelHosts）
 */
export function unreachable(hosts, hostId) {
  const at = hostId ?? ownHostIdOrNull();
  const rows = hosts();
  const state = rows.find(h => h.id === at)?.state;
  return state ? state !== HOST_READY : rows.every(h => h.state && h.state !== HOST_READY);
}

/**
 * ホストに届かない時の、チャンネル・bot の書き換え。保存先へ直接書けるなら書いて、書いた後の定義を返す約束を返す。
 * 違えば null（今までどおりホストに頼む）
 */
export function storedOperation(items, hosts, hostId, op, args = {}) {
  const write = Object.hasOwn(WRITES, op) ? WRITES[op] : null;
  const readBot = op === 'bots.get';
  const kind = readBot ? 'bot' : write?.kind;
  if (!kind || !items?.current() || !unreachable(hosts, hostId)) return null;
  const row = items.list(kind).find(x => x.id === args[readBot ? 'botId' : write.key]);
  if (!row) return null;
  const result = value => kind === 'bot' ? { ...value.run, folders: [], ...value } : value;
  if (readBot) return Promise.resolve(result(row));
  const { [write.key]: id, ...patch } = args;
  // 作業フォルダーは PC ごとの設定。設定画面は変更していない時もこの欄を送る。
  if (kind === 'channel' && patch.cwd == null) delete patch.cwd;
  if (!Object.keys(patch).every(field => write.fields.includes(field))) return null;
  return items.update(kind, id, patch).then(ok => {
    const next = ok && items.list(kind)?.find(x => x.id === id);
    if (!next) throw new Error('NOT_FOUND');
    return result(next);
  });
}

/**
 * 状態の見出しの操作（web/ui/data/sidebar-actions.mjs）に、ホストに届かない時の道を足す。会話の状態の付け替えは、ホストが保存先の見出しに合わせる
 * @param {object} actions
 * @param {() => object|null|undefined} items 画面の読み元
 * @param {() => boolean} down 手元の操作を頼むホストに届かないか
 */
export function storedHeadingActions(actions, items, down) {
  const through = (name, write) => async (...args) => {
    const stored = items();
    if (stored?.current() && down() && await write(stored, ...args)) return { workspaceId: null };
    return actions[name](...args);
  };
  return {
    ...actions,
    renameStatus: through('renameStatus', (s, from, to) => (to ? s.renameHeading(from, to) : s.removeHeading(from))),
    setIcon: through('setIcon', (s, status, icon) => s.setHeadingIcon(status, icon ?? '')),
    createStatus: through('createStatus', (s, status) => s.addHeading(status)),
  };
}
