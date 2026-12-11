// 共有ホストのメンバーの範囲（第 2 段 B1-5。docs/specs/remote-relay.md「共有ホストのメンバーのチャンネル・顔・知らせ・通話の合図」）:
// メンバーの画面は、自分が people に居る組織のチャンネルだけを見る・書く。入っていないチャンネル・DM・一時チャット・ほかの組織のチャンネルは、
// どの op で名指しても無いものと同じ CHANNEL_NOT_FOUND（op の一覧から作るので、新しく増えた op も縛る）。
// 知らせはその人宛ての行だけを見る・数える・既読にする（uid が分からなければ空）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createFixedScopeNarrow, channelHasPerson, isHostWideWriteOp } from '../../core/ops/workspace-scope.mjs';
import { channelFilter } from '../../core/ops/channels.mjs';
import { createNotifications, inboxForRecipient } from '../../core/notifications.mjs';

export const name = 'member-channel-scope';
export const title = '共有ホストのメンバーの範囲: people に居るチャンネルだけ（全部の channels・call の op で、入っていないチャンネルを断る）・その人宛ての知らせだけ';

const ORG = 'org_a';
const OTHER_ORG = 'org_b';
const MEM = 'u_mem';

const CHANNELS = {
  'c-in': { workspaceId: ORG, kind: 'channel', people: [{ uid: MEM }] },
  'c-out': { workspaceId: ORG, kind: 'channel', people: [{ uid: 'u_other' }] },
  'c-nopeople': { workspaceId: ORG, kind: 'channel' },
  'c-dm': { workspaceId: ORG, kind: 'dm', people: [{ uid: MEM }] },
  'c-otherorg': { workspaceId: OTHER_ORG, kind: 'channel', people: [{ uid: MEM }] },
};
const HIDDEN = ['c-out', 'c-nopeople', 'c-dm', 'c-otherorg'];

const belongings = {
  channel: async (id) => CHANNELS[id] ?? null,
  bot: async () => null,
  bots: async () => [],
  routine: async () => null,
  routineWorkspace: async () => ORG,
};

const shapeOf = (schema) => schema?.shape ?? schema?._def?.schema?.shape ?? schema?._def?.innerType?.shape ?? null;

async function codeOf(fn) {
  try { await fn(); return null; } catch (e) { return e?.code ?? String(e); }
}

export default async function (t) {
  const narrowFor = ({ nonOwner, actorUid = MEM }) => createFixedScopeNarrow({
    workspaceId: ORG, delegation: { list: () => [] }, access: async () => () => true, belongings, nonOwner, actorUid, locale: 'ja',
  });
  const member = narrowFor({ nonOwner: true });
  const owner = narrowFor({ nonOwner: false, actorUid: 'u_owner' });
  const human = { by: 'human', via: 'ui' };

  // ---- 全部の channels.*・call.* のうち、channelId を受ける op（一覧から作る）
  const ops = registry.ops.filter((op) => /^(channels|call)\./.test(op.id) && shapeOf(op.input)?.channelId);
  t.ok('channelId を受ける channels・call の op を一覧から拾える（channels.read・call.join・call.signal を含む）',
    ['channels.read', 'channels.post', 'call.join', 'call.signal', 'call.state'].every((id) => ops.some((op) => op.id === id)), ops.map((op) => op.id).join(','));

  const leaks = [];
  const wrongRefusals = [];
  for (const op of ops) {
    for (const id of HIDDEN) {
      const code = await codeOf(() => member(human, { channelId: id }, op));
      if (op.id === 'call.leave') { if (code) wrongRefusals.push(`${op.id}@${id}:${code}`); continue; }
      if (code !== 'CHANNEL_NOT_FOUND') leaks.push(`${op.id}@${id}:${code}`);
    }
    const inCode = await codeOf(() => member(human, { channelId: 'c-in' }, op));
    if (inCode) wrongRefusals.push(`${op.id}@c-in:${inCode}`);
  }
  t.ok('メンバー: 入っていないチャンネル・people の無いチャンネル・DM・ほかの組織のチャンネルを名指すと、どの op も CHANNEL_NOT_FOUND（call.leave だけは確かめない）',
    leaks.length === 0, leaks.join(' '));
  t.ok('メンバー: 自分が people に居るチャンネルは、どの op も断らない（通話の合図も HOST_OWNER_ONLY にしない）', wrongRefusals.length === 0, wrongRefusals.join(' '));

  t.ok('メンバー: uid が分からないと、people に居るチャンネルも見せない',
    await codeOf(() => narrowFor({ nonOwner: true, actorUid: null })(human, { channelId: 'c-in' }, registry.get('channels.read'))) === 'CHANNEL_NOT_FOUND');
  t.ok('メンバー: 無いチャンネルは関所では断らず、op 自身の答えに任せる（在り方を明かさない）',
    await codeOf(() => member(human, { channelId: 'c-none' }, registry.get('channels.read'))) === null);

  // ---- オーナーは今までどおり: 読む op は断らない。ほかの組織のチャンネルへの書き込みは安全網で断る
  t.ok('オーナー: 入っていないチャンネル・DM・people の無いチャンネルを読む・書くのは断らない',
    (await Promise.all(['c-out', 'c-nopeople', 'c-dm'].flatMap((id) => ['channels.read', 'channels.post'].map((op) => codeOf(() => owner(human, { channelId: id }, registry.get(op))))))).every((c) => c === null));
  t.ok('オーナー: ほかの組織のチャンネルを読むのは断らない（今までどおり）',
    await codeOf(() => owner(human, { channelId: 'c-otherorg' }, registry.get('channels.read'))) === null);

  t.ok('通話の合図は、メンバーにも PC 全体の書き込みではない',
    ['call.join', 'call.leave', 'call.state', 'call.signal'].every((id) => registry.get(id) && !isHostWideWriteOp(registry.get(id))));

  // ---- 一覧の絞り込み（channels.list・threads・search が使う channelFilter）
  const scopeOf = async (narrow) => (await narrow(human, {}, registry.get('channels.list')))?.workspaceScope;
  const memberScope = await scopeOf(member);
  const ownerScope = await scopeOf(owner);
  const listed = (scope) => {
    const visible = channelFilter({ workspaceScope: scope });
    return Object.entries(CHANNELS).filter(([, c]) => visible(c)).map(([id]) => id).sort().join(',');
  };
  t.ok('一覧: メンバーには people に居る組織のチャンネルだけ', listed(memberScope) === 'c-in', listed(memberScope));
  t.ok('一覧: オーナーには組織のチャンネルが全部（DM を含む）', listed(ownerScope) === 'c-dm,c-in,c-nopeople,c-out', listed(ownerScope));
  const personalMember = await scopeOf(createFixedScopeNarrow({
    workspaceId: null, delegation: { list: () => [] }, access: async () => () => true, belongings, nonOwner: true, actorUid: MEM, locale: 'ja',
  }));
  t.ok('一覧: 一時チャット（home）はメンバーに見せない（個人の所でも）。オーナーの個人の所では見せる',
    !channelFilter({ workspaceScope: personalMember })({ home: true, kind: 'channel' })
    && channelFilter({ workspaceScope: (await scopeOf(createFixedScopeNarrow({ workspaceId: null, delegation: { list: () => [] }, access: async () => () => true, belongings, nonOwner: false, actorUid: 'u_owner', locale: 'ja' }))) })({ home: true, kind: 'channel' }));
  t.ok('メンバー: 一時チャットの呼び名（home）を読むと CHANNEL_NOT_FOUND',
    await codeOf(() => registry.get('channels.read').handler({ workspaceScope: personalMember, locale: 'ja', actor: human, channels: { home: async () => ({ id: 'h1' }) } }, { channelId: 'home' })) === 'CHANNEL_NOT_FOUND');

  t.ok('channelHasPerson: people に名前で居る通常のチャンネルだけ',
    channelHasPerson(CHANNELS['c-in'], MEM) && !channelHasPerson(CHANNELS['c-out'], MEM) && !channelHasPerson(CHANNELS['c-nopeople'], MEM)
    && !channelHasPerson(CHANNELS['c-dm'], MEM) && !channelHasPerson({ ...CHANNELS['c-in'], home: true }, MEM) && !channelHasPerson(CHANNELS['c-in'], '') && !channelHasPerson(null, MEM));

  // ---- 知らせはその人宛ての行だけ
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'member-channel-scope-'));
  const inbox = createNotifications({ dataDir: tmp, now: () => 10_000 });
  try {
    inbox.add({ kind: 'mention', dedupeKey: 'm:mem', channelId: 'c-in', data: { title: 'to mem', recipientUid: MEM } });
    inbox.add({ kind: 'mention', dedupeKey: 'm:other', channelId: 'c-in', data: { title: 'to other', recipientUid: 'u_other' } });
    inbox.add({ kind: 'done', dedupeKey: 'd:owner', sessionId: 's1', data: { title: 'owner' } });
    const mine = inboxForRecipient(inbox, MEM);
    const rows = mine.list({}).items;
    t.ok('知らせ: メンバーには自分宛ての行だけ（オーナー・ほかの人の行は出さない）', rows.length === 1 && rows[0].title === 'to mem', JSON.stringify(rows.map((r) => r.title)));
    t.ok('知らせ: 件数もその人宛ての行だけ', mine.counts().unread === 1);
    const ownerRows = inbox.list({}).items;
    const ownerOnly = ownerRows.find((r) => r.title === 'owner');
    const otherRow = inbox.list({ recipientUid: 'u_other' }).items[0];
    t.ok('知らせ: ほかの人・オーナーの行を id で名指しても、メンバーは既読にできない',
      mine.markRead({ ids: [ownerOnly.id, otherRow.id] }).changed === 0 && inbox.counts().unread === ownerRows.length && inbox.counts('u_other').unread === 1);
    t.ok('知らせ: 自分宛ての行は id で既読にできる', mine.markRead({ ids: [rows[0].id] }).changed === 1 && mine.counts().unread === 0);
    t.ok('知らせ: すべて既読もその人宛ての行だけ進める', mine.markRead({ all: true }).changed === 0 && inbox.counts('u_other').unread === 1 && inbox.counts().unread === ownerRows.length);
    const nobody = inboxForRecipient(inbox, '');
    t.ok('知らせ: uid が分からないメンバーは空の受信箱（オーナーの行へ落とさない）',
      nobody.list({}).items.length === 0 && nobody.counts().unread === 0 && nobody.markRead({ all: true }).changed === 0
      && inboxForRecipient(inbox, null).list({}).items.length === 0 && inbox.counts().unread === ownerRows.length);
    // 通知の画面（左のアイコン列）が使う list の引数（絞り込み done・未読のみ・検索 q）も、メンバーには自分宛ての行だけ。call も同じ
    inbox.add({ kind: 'call', dedupeKey: 'c:mem', channelId: 'c-in', data: { title: 'call for mem', channelName: 'room', recipientUid: MEM } });
    inbox.add({ kind: 'call', dedupeKey: 'c:other', channelId: 'c-in', data: { title: 'call for other', channelName: 'room', recipientUid: 'u_other' } });
    inbox.add({ kind: 'done', dedupeKey: 'd:mem', sessionId: 's2', data: { title: 'done for mem', recipientUid: MEM } });
    inbox.add({ kind: 'failed', dedupeKey: 'f:other', sessionId: 's3', data: { title: 'failed for other', recipientUid: 'u_other' } });
    const titles = (o) => mine.list(o).items.map((r) => r.title).sort().join('|');
    t.ok('知らせ(画面): 全部・未読のみ・完了と失敗・検索の どれでも、メンバーは自分宛ての行だけ（ほかの人の call・failed は出ない）',
      titles({}) === 'call for mem|done for mem|to mem' && titles({ unread: true }) === 'call for mem|done for mem' && titles({ filter: 'done' }) === 'done for mem'
      && titles({ q: 'for' }) === 'call for mem|done for mem' && titles({ q: 'other' }) === '' && titles({ q: 'owner' }) === '', titles({}));
    t.ok('知らせ(画面): 件数はその人宛てだけ。オーナーには call は出ない', mine.counts().unread === 2 && mine.counts().waiting === 0 && inbox.list({}).items.every((r) => r.kind !== 'call'));
    const mineCall = mine.list({}).items.find((r) => r.kind === 'call');
    const otherCall = inbox.list({ recipientUid: 'u_other' }).items.find((r) => r.kind === 'call');
    const otherUnreadBefore = inbox.counts('u_other').unread;
    t.ok('知らせ(画面): 行を押す既読（ids）はその人の行だけ。ほかの人の call を名指しても既読にならず、自分の call は既読になる',
      mine.markRead({ ids: [otherCall.id] }).changed === 0 && inbox.counts('u_other').unread === otherUnreadBefore
      && mine.markRead({ ids: [mineCall.id] }).changed === 1 && inbox.counts('u_other').unread === otherUnreadBefore);
  } finally {
    inbox.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
