// 複数のホストの Channels・bot・状態の見出しを 1 つの並びにまとめる純粋な関数（web/host-scoped-merge.mjs）
import { mergeHostScoped, HOST_STATES } from '../../web/host-scoped-merge.mjs';

export const name = 'host-scoped-merge';
export const title = 'ホストをまたぐまとめ: 同じ id は 1 行・未読の合計・保存した色のまま・届かないホストの分け方';

// ホストの ID は中継の ID と同じ形（/^[a-z2-7]{26}$/）。HOST_A < HOST_B（hostId 順の確かめに使う）
const HOST_A = 'hostazzzzzzzzzzzzzzw6qh4kg';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_OFF = 'hostoffzzzzzzzzzzzztom3zg4';
const HOST_H = 'hosthzzzzzzzzzzzzzzzzzzzzz';

export default async function (t) {
  const A = { hostId: HOST_A,
    channels: [{ id: 'c1', name: 'general', unread: 1, mentions: 1, lastPostAt: 5 }, { id: 'c2', name: 'Ops 10', unread: 4 }],
    bots: [{ id: 'b1', name: 'あ', createdAt: '2026-01-02T00:00:00Z', color: 3 }, { id: 'plain', plain: true, createdAt: '2026-01-01T00:00:00Z' }],
    statuses: [{ status: 'レビュー待ち', count: 2, icon: 'eye', firstUsedAt: '2026-01-05T00:00:00Z' }, { status: '作業中', count: 1, firstUsedAt: '2026-01-03T00:00:00Z' }] };
  const B = { hostId: HOST_B,
    channels: [{ id: 'c1', name: 'general', unread: 2, mentions: 0, lastPostAt: 9 }, { id: 'c9', name: 'Ops 2' }],
    bots: [{ id: 'b1', name: 'あ', createdAt: '2026-01-02T00:00:00Z', color: 3, rowState: 'working' }, { id: 'b2', name: 'い', createdAt: '2026-01-01T12:00:00Z', color: 3 }],
    statuses: [{ status: 'レビュー待ち', count: 3, icon: 'flag', firstUsedAt: '2026-01-04T00:00:00Z' }] };
  const off = { hostId: HOST_OFF, unreached: { state: 'offline' } };

  const merged = mergeHostScoped([B, off, A], { locale: 'ja' });
  const again = mergeHostScoped([A, off, B], { locale: 'ja' });
  t.ok('入ってくる順に結果が左右されない', JSON.stringify(merged) === JSON.stringify(again));

  const general = merged.channels.filter((c) => c.name === 'general');
  t.ok('同じ id のチャンネルは、何台が持っていても 1 行。持っているホストを全部覚える', general.length === 1
    && general[0].hostId === HOST_A && general[0].hosts.join() === `${HOST_A},${HOST_B}`, JSON.stringify(general));
  t.ok('未読と @ は全部のホストの合計、最後の投稿は一番新しい物', general[0].unread === 3 && general[0].mentions === 1 && general[0].lastPostAt === 9, JSON.stringify(general[0]));
  const away = mergeHostScoped([{ ...A, away: true }, B]);
  t.ok('今は届かないホストの前の一覧は、名前などだけを使う（未読は数えず、届いているホストの行を元にする）',
    away.channels.find((c) => c.id === 'c1').hostId === HOST_B && away.channels.find((c) => c.id === 'c1').unread === 2
    && away.channels.find((c) => c.id === 'c2')?.unread === 0 && !away.bots.find((b) => b.id === 'b1').elsewhere, JSON.stringify(away));
  const two = mergeHostScoped([HOST_B, HOST_A].map((hostId, i) => ({ hostId, channels: [{ id: `x${i}`, name: 'same' }] })));
  t.ok('同じ名前でも id が違えば別の行。同名は hostId 順', two.channels.map((c) => c.hostId).join() === `${HOST_A},${HOST_B}`);
  t.ok('Channels は数字を数として並べる（Ops 2 が Ops 10 より前）',
    merged.channels.findIndex((c) => c.name === 'Ops 2') < merged.channels.findIndex((c) => c.name === 'Ops 10'));

  const owl = merged.bots.filter((b) => b.id === 'b1');
  t.ok('同じ id の bot も 1 行。保存した色はそのまま、ほかのホストでの状態は elsewhere', owl.length === 1 && owl[0].color === 3
    && owl[0].hosts.join() === `${HOST_A},${HOST_B}` && owl[0].elsewhere.join() === 'working', JSON.stringify(owl));
  t.ok('色を割り当て直さない（hostColor を持たない）', merged.bots.every((b) => !('hostColor' in b)));
  t.ok('組み込みの bot（plain）は色を持たないまま', merged.bots.find((b) => b.plain).color === undefined);
  t.ok('bot は作った順', merged.bots.map((b) => b.id).join() === 'plain,b2,b1', merged.bots.map((b) => `${b.hostId}/${b.id}`).join());

  const many = mergeHostScoped([{ hostId: HOST_H, bots: Array.from({ length: 10 }, (_, i) => ({ id: `b${String(i).padStart(2, '0')}`, createdAt: i, color: 8 - (i % 8) })) }]);
  t.ok('作った順や人数に関係なく、保存した色のまま', many.bots.map((b) => b.color).join() === '8,7,6,5,4,3,2,1,8,7');

  t.ok('届かないホストは行に混ぜず unreached に', merged.unreached.length === 1 && merged.unreached[0].hostId === HOST_OFF && merged.unreached[0].state === 'offline'
    && !merged.channels.some((c) => c.hostId === HOST_OFF));

  const twice = mergeHostScoped([A, { ...A }, { hostId: '' , channels: [{ id: 'x', name: 'x' }] }]);
  t.ok('同じホストが 2 回来ても行が増えない・hostId が無いホストは捨てる', twice.channels.length === 2 && twice.bots.length === 2);
  const dup = mergeHostScoped([{ hostId: HOST_H, channels: [{ id: 'c', name: 'a' }, { id: 'c', name: 'b' }] }]);
  t.ok('同じ (hostId, id) は先のものだけ', dup.channels.length === 1 && dup.channels[0].name === 'a');

  t.ok('一覧に無い状態は error になる', mergeHostScoped([{ hostId: HOST_H, unreached: { state: 'wat', reason: 'x' } }]).unreached[0].state === 'error');
  t.ok('ホストの状態は 8 つ', HOST_STATES.length === 8 && ['update-required', 'cloud-stopped', 'approval-required'].every((s) => HOST_STATES.includes(s)));
  const empty = mergeHostScoped(undefined);
  t.ok('入力が無くても空で返る', empty.channels.length === 0 && empty.bots.length === 0 && empty.unreached.length === 0);
}
