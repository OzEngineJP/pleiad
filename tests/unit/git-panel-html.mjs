// git パネルのファイル行と ref のデータ: 悪意のある名前（パス・ブランチ・題・作者）をそのままデータとして安全に持ち、
// 行の識別子（data-key）にパスを入れないこと。
import { fileRowModel, refModel } from '../../web/git-panel.mjs';

export const name = 'git-panel-html';
export const title = 'git パネルのデータ: 悪意のあるパス・ブランチ・題でも安全に扱い、識別子にパスを入れない';

const EVIL = [
  'a"><img src=x onerror=window.__xss=1>.js',
  "b' onmouseover='window.__xss=2",
  '<script>window.__xss=3</script>',
  'nul\u0000name\nnewline\r.txt',
  '"><svg onload=window.__xss=4>',
];

export default async function (t) {
  for (const evil of EVIL) {
    for (const kind of ['head', 'branch', 'tag', 'remote']) {
      const ref = refModel({ kind, name: evil, pleiad: true });
      t.ok(`ref の札（${kind}）: ${JSON.stringify(evil).slice(0, 24)}…`, ref.name === evil && ref.title.includes(evil) && ['branch', 'tag', 'cloud'].includes(ref.icon));
    }
  }
  // 識別子にパスを入れない・状態と数は決まった形にそろえる
  const row = fileRowModel({ path: 'p"q', state: '"><x', add: '<b>', del: NaN }, 'w3:u:2');
  t.ok('行の識別子はパスを含めない・状態は M にそろう・数は 0', row.key === 'w3:u:2' && row.state === 'M' && row.added === 0 && row.removed === 0, row);
  const tag = refModel({ kind: 'tag', name: 'v1' });
  t.ok('ref の札: 名前と、種類を含むツールチップを渡す', tag.name === 'v1' && tag.title.endsWith(': v1'));
}
