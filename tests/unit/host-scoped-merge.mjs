// 複数のホストの Channels・bot・状態の見出しを 1 つの並びにまとめる純粋な関数（web/host-scoped-merge.mjs）
import { mergeHostScoped, HOST_STATES } from '../../web/host-scoped-merge.mjs';

export const name = 'host-scoped-merge';
export const title = 'ホストをまたぐまとめ: 同名の別の行・保存した色のまま・届かないホストの分け方';

// ホストの ID は中継の ID と同じ形（/^[a-z2-7]{26}$/）。HOST_A < HOST_B（hostId 順の確かめに使う）
const HOST_A = 'hostazzzzzzzzzzzzzzw6qh4kg';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_OFF = 'hostoffzzzzzzzzzzzztom3zg4';
const HOST_H = 'hosthzzzzzzzzzzzzzzzzzzzzz';

export default async function (t) {
  const A = { hostId: HOST_A,
    channels: [{ id: 'c1', name: 'general' }, { id: 'c2', name: 'Ops 10' }],
    bots: [{ id: 'b1', name: 'あ', createdAt: '2026-01-02T00:00:00Z', color: 3 }, { id: 'plain', plain: true, createdAt: '2026-01-01T00:00:00Z' }],
    statuses: [{ status: 'レビュー待ち', count: 2, icon: 'eye', firstUsedAt: '2026-01-05T00:00:00Z' }, { status: '作業中', count: 1, firstUsedAt: '2026-01-03T00:00:00Z' }] };
  const B = { hostId: HOST_B,
    channels: [{ id: 'c1', name: 'general' }, { id: 'c9', name: 'Ops 2' }],
    bots: [{ id: 'b1', name: 'い', createdAt: '2026-01-01T12:00:00Z', color: 3 }],
    statuses: [{ status: 'レビュー待ち', count: 3, icon: 'flag', firstUsedAt: '2026-01-04T00:00:00Z' }] };
  const off = { hostId: HOST_OFF, unreached: { state: 'offline' } };

  const merged = mergeHostScoped([B, off, A], { locale: 'ja' });
  const again = mergeHostScoped([A, off, B], { locale: 'ja' });
  t.ok('入ってくる順に結果が左右されない', JSON.stringify(merged) === JSON.stringify(again));

  t.ok('同じ名前でも別のホストの行は別の行（hostId が付く）',
    merged.channels.filter((c) => c.name === 'general').length === 2 && merged.channels.every((c) => c.hostId));
  t.ok('Channels は数字を数として並べる（Ops 2 が Ops 10 より前）',
    merged.channels.findIndex((c) => c.name === 'Ops 2') < merged.channels.findIndex((c) => c.name === 'Ops 10'));
  t.ok('同名は hostId 順', merged.channels.filter((c) => c.name === 'general').map((c) => c.hostId).join() === `${HOST_A},${HOST_B}`);

  const colorOfBot = (hostId, id) => merged.bots.find((b) => b.hostId === hostId && b.id === id)?.color;
  t.ok('保存した色が左の一覧の行にそのまま残る（ホストが違っても同じ色は同じ色）', colorOfBot(HOST_A, 'b1') === 3 && colorOfBot(HOST_B, 'b1') === 3,
    merged.bots.map((b) => `${b.hostId}/${b.id}:${b.color}`).join());
  t.ok('色を割り当て直さない（hostColor を持たない）', merged.bots.every((b) => !('hostColor' in b)));
  t.ok('組み込みの bot（plain）は色を持たないまま', merged.bots.find((b) => b.plain).color === undefined);
  t.ok('bot は作った順', merged.bots.map((b) => `${b.hostId}/${b.id}`).join() === `${HOST_A}/plain,${HOST_B}/b1,${HOST_A}/b1`, merged.bots.map((b) => `${b.hostId}/${b.id}`).join());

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
