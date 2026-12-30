// 画面の読み元（web/ui/data/screen-items.mjs）と、ホストの答え・ホストの操作の重ね方。DOM にも Node にも触らない。
// 保存先を使う時、顔ぶれと定義は保存先の物、未読・最後の投稿・行き先のホストはホストの答えの物。使わない時は、どれも渡した物のまま。
import { HOST_READY } from '../host-connection.mjs';
import { hasNoOwnHost, ownHostIdOrNull } from '../host-ref.mjs';
import { isTimed, nextFireAt, zoneOf } from '../channels/routine-schedule.mjs';

const NO_COUNTS = { unread: 0, mentions: 0, unreadThreads: 0 };
// 保存先に無ければ「無い」の欄。ホストの行に残っている値は使わない
const OPTIONAL = ['home', 'archivedAt', 'notify', 'botId', 'people', 'createdBy'];
const BOT_FIELDS = ['name', 'icon', 'color', 'persona', 'createdAt', 'updatedAt'];
/** ホストに届かない時に、保存先へ直接書ける操作と欄 */
const WRITES = {
  'channels.update': { kind: 'channel', key: 'channelId', fields: ['name', 'purpose', 'memo', 'notify', 'members'] },
  'bots.update': { kind: 'bot', key: 'botId', fields: ['name', 'icon', 'color', 'persona'] },
};

const byId = rows => new Map(rows.map(row => [row.id, row]));

/**
 * 脇の一覧（web/host-scoped-merge.mjs の結果。同じ id は 1 行）に保存先を重ねる
 * @param {{ list: (kind: string) => object[]|null, workspaceId?: () => string|null }|null|undefined} items
 * @param {{ channels: object[], bots: object[] }} merged
 */
export function storedDirectory(items, merged, defaultHost = ownHostIdOrNull) {
  const channels = items?.list('channel');
  if (!channels) return merged;
  const bots = items.list('bot');
  const fallback = defaultHost() ?? undefined;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const channelRows = byId(merged.channels), botRows = byId(merged.bots);
  const dms = new Map(channels.filter(c => c.kind === 'dm').map(c => [c.botId, c.id]));
  return {
    ...merged,
    channels: channels.map(def => {
      const row = { ...channelRows.get(def.id) };
      for (const field of OPTIONAL) delete row[field];
      // fromPlace: 保存先から読んだ行。ホストに属さないので、脇はホスト名を添えない（web/side.mjs）
      return { ...NO_COUNTS, ...row, ...def, hostId: row.hostId ?? fallback, ...row.lastPostAt && { lastPostAt: row.lastPostAt }, fromPlace: true };
    }).sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
    bots: [
      ...bots.map(def => {
        const row = botRows.get(def.id);
        const dmChannelId = row?.dmChannelId ?? dms.get(def.id);
        return { ...row, id: def.id, ...Object.fromEntries(BOT_FIELDS.map(field => [field, def[field]])),
          hostId: row?.hostId ?? (items.workspaceId?.() ? fallback : def.usualHostId ?? fallback), ...dmChannelId && { dmChannelId }, fromPlace: true };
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
 * そのホストから今は読めないか（止まっている・切れている・つなぎ始め）。止まっているクラウドは起こさずに読める（web/stopped-cloud-read.mjs）。
 * 自分のホストが無い画面の宛先なし（null）は、読む相手がいない
 */
export function hostUnreadable(hosts, hostId) {
  const at = hostId ?? ownHostIdOrNull();
  if (!at) return hasNoOwnHost();
  const state = hosts().find(h => h.id === at)?.state;
  return Boolean(state) && state !== HOST_READY && state !== 'cloud-stopped';
}

// 現在の保存先にある定義だけを使う。スレッドの本文は対象外。
export function storedDefinition(items, kind, id) {
  if (!items?.current() || (kind !== 'channel' && kind !== 'bot')) return null;
  return items.list(kind)?.find(row => row.id === id) ?? null;
}

const botResult = def => ({ ...def.run, folders: [], ...def });

/**
 * ホストから読めない時に、保存先の定義で答える読み。投稿の本文はホストにだけあるので、流れの読みは答えない
 * （流れは呼ぶ側が空にして、スレッドは web/channels/feed-others.mjs が行から並べる）。違えば null
 */
export function storedRead(items, hosts, hostId, op, args = {}, unavailable = false) {
  if (!items?.current() || !(unavailable || hostUnreadable(hosts, hostId))) return null;
  if (op === 'bots.list') {
    const bots = items.list('bot');
    return bots ? Promise.resolve({ bots: bots.map(botResult) }) : null;
  }
  if (op !== 'channels.get') return null;
  const row = storedDefinition(items, 'channel', args.channelId);
  return row ? Promise.resolve({ ...NO_COUNTS, ...row, fromPlace: true }) : null;
}

/**
 * ホストの routines.list が読めないときの、保存先のルーティン定義の一覧。
 * 写しには last・armedAt が無いので、次の時刻はどのホストの分も今から数える。
 * @returns {object[]|null} null は使う保存先が無い。空配列は保存先にルーティンが無い
 */
export function storedRoutines(items, hostId, now = Date.now()) {
  const routines = items?.list('routine') ?? (items?.unwrittenWorkspace?.() ? [] : null);
  return routines?.map(routine => {
    const timed = isTimed(routine.trigger);
    return {
      ...routine,
      runsHere: routine.hostId === hostId,
      nextAt: routine.paused || !timed ? null : nextFireAt(routine.trigger, now),
      timeZone: timed ? zoneOf(routine.trigger) : null,
    };
  }) ?? null;
}

/**
 * ホストに届かない時の、チャンネル・bot の書き換え。保存先へ直接書けるなら書いて、書いた後の定義を返す約束を返す。
 * 違えば null（今までどおりホストに頼む）
 */
export function storedOperation(items, hosts, hostId, op, args = {}) {
  const write = Object.hasOwn(WRITES, op) ? WRITES[op] : null;
  const readBot = op === 'bots.get';
  const kind = readBot ? 'bot' : write?.kind;
  if (!kind || !items?.current() || !items.workspaceId?.() && !unreachable(hosts, hostId)) return null;
  const row = storedDefinition(items, kind, args[readBot ? 'botId' : write.key]);
  if (!row) return null;
  const result = value => kind === 'bot' ? botResult(value) : value;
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
    const workspaceId = stored?.workspaceId?.() ?? null;
    if (stored?.current() && (workspaceId || down()) && await write(stored, ...args)) return { workspaceId };
    return actions[name](...args);
  };
  return {
    ...actions,
    renameStatus: through('renameStatus', (s, from, to) => (to ? s.renameHeading(from, to) : s.removeHeading(from))),
    setIcon: through('setIcon', (s, status, icon) => s.setHeadingIcon(status, icon ?? '')),
    createStatus: through('createStatus', (s, status) => s.addHeading(status)),
  };
}
