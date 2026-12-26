// 状態の見出し（core/place/kinds/heading.mjs。正本の kind `heading`）。ワークスペースごとの作成・アイコン・改名、
// 2 台のホストが 1 つの正本を見る形、前の形のファイル（statuses.json・statuses.workspaces.json）からの移し元を見る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isHostWideWriteOp } from '../../core/ops/workspace-scope.mjs';
import { createHeading, headingEntries, readOld, renameHeading, setHeadingIcon } from '../../core/place/kinds/heading.mjs';
import { memoryStore } from '../lib/places.mjs';
import { headingChange, headingRenames, renamedStatus } from '../../relay/items/headings.mjs';
import { testPlaces } from '../lib/test-places.mjs';

export const name = 'statuses-workspaces';
export const title = '状態の見出し: ワークスペースごとの作成・アイコン・改名と、前の形のファイルからの移し元';

const A = 'tenant-a', B = 'tenant-b';

export default async function (t) {
  const store = memoryStore();
  const workspaces = [null, A, B];
  const places = await testPlaces({ store, workspaces });
  const other = await testPlaces({ store, workspaces });
  const of = (ws) => places.of(ws);
  const entries = (ws) => headingEntries(of(ws));

  await createHeading(of(null), '共有状態', 1000);
  await createHeading(of(null), '共有状態', 9000);
  t.ok('作った見出しには作った時刻が残り、作り直しても変わらない', entries(null)['共有状態']?.createdAt === new Date(1000).toISOString(), JSON.stringify(entries(null)));
  t.ok('アイコンは前後の空白を落とし、空で「なし」', await setHeadingIcon(of(null), '共有状態', ' 個 ') === '個' && entries(null)['共有状態'].icon === '個'
    && await setHeadingIcon(of(null), '共有状態', '') === null && !entries(null)['共有状態'].icon);
  await setHeadingIcon(of(null), '共有状態', '個');
  await setHeadingIcon(of(null), '無かった見出し', '新');
  t.ok('無い見出しへのアイコンは見出しを足す', entries(null)['無かった見出し']?.icon === '新');

  for (const ws of [A, B]) {
    await createHeading(of(ws), '共有状態', 2000);
    await setHeadingIcon(of(ws), '共有状態', ws === A ? 'A' : 'B');
  }
  await renameHeading(of(A), '共有状態', '改めた');
  t.ok('A での改名は A だけに効き、B と個人の同じ名前とアイコンは残る',
    entries(A)['改めた']?.icon === 'A' && !entries(A)['共有状態'] && entries(B)['共有状態']?.icon === 'B' && entries(null)['共有状態']?.icon === '個',
    JSON.stringify({ a: entries(A), b: entries(B), personal: entries(null) }));

  await createHeading(of(A), '古い方', 500);
  await renameHeading(of(A), '古い方', '改めた');
  t.ok('行き先があれば合わせる: アイコンは行き先のもの、作った時刻は早い方',
    entries(A)['改めた']?.icon === 'A' && entries(A)['改めた'].createdAt === new Date(500).toISOString() && !entries(A)['古い方'], JSON.stringify(entries(A)));
  const before = JSON.stringify(entries(A));
  await renameHeading(of(A), '無い', '改めた');
  await renameHeading(of(A), '改めた', '改めた');
  t.ok('無い見出し・同じ名前への改名は何も変えない', JSON.stringify(entries(A)) === before);

  await renameHeading(of(B), '共有状態', null);
  t.ok('行き先が空なら削除', !entries(B)['共有状態']);

  // もう 1 台のホストには、同じ正本の変化が届く
  await new Promise((resolve) => setTimeout(resolve, 50));
  t.ok('ほかのホストの写しにも、改名と削除が届く',
    headingEntries(other.of(A))['改めた']?.icon === 'A' && !headingEntries(other.of(A))['共有状態'] && !headingEntries(other.of(B))['共有状態'],
    JSON.stringify([headingEntries(other.of(A)), headingEntries(other.of(B))]));

  t.ok('状態の作成・アイコン・改名は共有ホストのメンバーには閉じたまま',
    ['statuses.create', 'statuses.setIcon', 'statuses.rename'].every((id) => isHostWideWriteOp({ id, risk: 'write' })) && !isHostWideWriteOp({ id: 'statuses.list', risk: 'read' }));

  const second = other.of(A);
  const firstWrite = headingChange(of(A), '改めた', '先');
  const competing = headingChange(second, '改めた', '後');
  await of(A).write(firstWrite);
  await second.write(competing);
  await second.connect(store);
  const changes = headingRenames(second);
  const final = renamedStatus(changes, '共有状態', 0);
  t.ok('同じ名前から別々に改名すると、先に確定した名前だけが残り、再適用しても動かない',
    final?.to === '先' && !renamedStatus(changes, final.to, final.at)
    && headingEntries(second)['先'] && !headingEntries(second)['後'] && !entries(A)['後']);
  t.ok('後から同じ名前を付けた会話は残り、90 日を超えた記録は適用しない',
    !renamedStatus(changes, '共有状態', final.at + 1) && !headingRenames(second, final.at + 91 * 86400000).length);

  // ── 前の形のファイル ──
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-headings-old-'));
  const put = (file, value) => fs.writeFile(path.join(dir, file), typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  const table = async (workspaceId) => Object.fromEntries((await readOld(dir, { workspaceId })).map((w) => [w.id, w.data]));
  try {
    t.ok('ファイルが無ければ何も無い', (await readOld(dir)).length === 0);
    const long = 'x'.repeat(201);
    await put('statuses.json', { '共有状態': { icon: '◎', createdAt: '2026-03-01T00:00:00.000Z' }, version: { icon: 'v' }, workspaces: {}, [long]: {} });
    await put('statuses.workspaces.json', { version: 2, workspaces: { [A]: { 'Aだけ': { icon: 'A' } } } });
    const personal = await table(null);
    t.ok('平らな statuses.json は個人の見出し（"version"・"workspaces" という名前もそのまま）。置き場の id にできない長さは移さない',
      Object.keys(personal).sort().join() === ['version', 'workspaces', '共有状態'].sort().join() && personal['共有状態'].icon === '◎'
      && personal['共有状態'].order === Date.parse('2026-03-01T00:00:00.000Z') && personal.version.icon === 'v' && personal.version.order === 0, JSON.stringify(personal));
    t.ok('組織の見出しはその組織にだけ', (await table(A))['Aだけ']?.icon === 'A' && (await readOld(dir, { workspaceId: B })).length === 0);
    const writes = await readOld(dir);
    t.ok('書き込みは base 0 の heading で、同じファイルからは同じ物になる', writes.every((w) => w.kind === 'heading' && w.base === 0)
      && JSON.stringify(writes) === JSON.stringify(await readOld(dir)));
    const fresh = await testPlaces();
    await fresh.of(null).write(() => writes);
    t.ok('そのまま置き場に書けて、同じ見出しが読める', headingEntries(fresh.of(null))['共有状態']?.icon === '◎');

    await put('statuses.json', { version: 2, workspaces: { personal: { P: { icon: 'p' } }, [A]: { 'Aだけ': { icon: 'old' }, '消す': {} } } });
    await put('statuses.workspaces.json', { version: 2, workspaces: { [A]: { 'Aだけ': { icon: 'new' } } } });
    const split = await table(A);
    t.ok('開発中の版の 1 ファイルの形も読む（組織は両方を合わせ、同じ名前は組織のファイルが勝つ）',
      (await table(null)).P?.icon === 'p' && split['Aだけ']?.icon === 'new' && Object.hasOwn(split, '消す'), JSON.stringify(split));

    await put('statuses.json', '{ broken');
    await fs.rm(path.join(dir, 'statuses.workspaces.json'));
    t.ok('壊れたファイルは空として扱い、ファイルは変えない',
      (await readOld(dir)).length === 0 && await fs.readFile(path.join(dir, 'statuses.json'), 'utf8') === '{ broken');
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
