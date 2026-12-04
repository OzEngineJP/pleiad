import { mergeToolTurns } from '../../web/tool-turns.mjs';

export const name = 'tool-turns';
export const title = '委譲した子の詳細: ツールだけの発言が続いたら、本文が来るまで 1 つの発言にまとめる';

const tool = (id) => ({ id, name: 'Read', input: { file_path: `/a/${id}` } });
const ai = (o) => ({ role: 'assistant', ...o });

export default async function (t) {
  const a = [ai({ toolCalls: [tool('1')] }), ai({ toolCalls: [tool('2')] }), ai({ toolCalls: [tool('3')] }), ai({ text: '読み終えました' })];
  const merged = mergeToolTurns(a);
  t.ok('ツールだけの発言が続くと 1 つにまとまり、続く本文はその発言の本文になる', merged.length === 1 && merged[0].toolCalls.length === 3 && merged[0].text === '読み終えました');
  t.ok('元の配列は変えない', a.length === 4 && a[0].toolCalls.length === 1);

  const b = mergeToolTurns([ai({ text: '始めます', toolCalls: [tool('1')] }), ai({ toolCalls: [tool('2')] }), ai({ toolCalls: [tool('3')] })]);
  t.ok('本文とツールの発言に、ツールだけの発言が続けば、同じ発言のツールとして続く', b.length === 1 && b[0].toolCalls.length === 3 && b[0].text === '始めます');

  const c = mergeToolTurns([ai({ toolCalls: [tool('1')] }), ai({ text: '途中', toolCalls: [tool('2')] })]);
  t.ok('本文の前にツールがある発言（本文のあとにツールが続く）は区切りのまま', c.length === 2);

  const d = mergeToolTurns([ai({ toolCalls: [tool('1')] }), ai({ thinking: '考える', toolCalls: [tool('2')] })]);
  t.ok('考えた内容を持つ発言は区切りのまま', d.length === 2);

  const e = mergeToolTurns([ai({ toolCalls: [tool('1')] }), { role: 'user', text: '追加' }, ai({ toolCalls: [tool('2')] })]);
  t.ok('人の発言をまたいではまとめない', e.length === 3);

  const f = mergeToolTurns([ai({ text: 'a' }), ai({ text: 'b' })]);
  t.ok('本文だけの発言は何もしない', f.length === 2);

  // 長い子の窓に手前を足すとき（作業の詳細のサブエージェント）。まとめ方は先頭から順に決まるので、
  // ツールと本文が交互に続く記録は、手前を足すと境目がずれて前からある行の印（最初の発言の位置）が全部変わる
  const alternate = Array.from({ length: 12 }, (_, i) => i % 2 === 0 ? ai({ toolCalls: [tool(String(i))] }) : ai({ text: `記録 ${i}` }));
  const tailStarts = [], fullStarts = [], cutStarts = [];
  mergeToolTurns(alternate.slice(6), tailStarts);
  mergeToolTurns(alternate, fullStarts);
  const cut = mergeToolTurns(alternate, cutStarts, new Set([6]));
  const shifted = tailStarts.map(s => s + 6);
  t.ok('（前提）区切りが無いと、手前を足した後の行の始まりは窓だけのときとずれる', shifted.some(s => !fullStarts.includes(s)), `${shifted} / ${fullStarts}`);
  t.ok('splits の位置からは新しい発言になり、そこから後ろの行の始まりは窓だけのときと同じ',
    JSON.stringify(cutStarts.filter(s => s >= 6)) === JSON.stringify(shifted) && cut.length === cutStarts.length, `${cutStarts} / ${shifted}`);
  t.ok('splits が無ければ今までと同じ', JSON.stringify(mergeToolTurns(alternate)) === JSON.stringify(mergeToolTurns(alternate, null, null)));
}
