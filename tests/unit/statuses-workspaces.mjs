// 状態グループの保存（core/store.mjs）のワークスペースごとの分かれ。
// statuses.json は古い版が読む個人の平らな表のまま、組織は statuses.workspaces.json。開発中の version 2 の置き場は 1 回だけ分け直す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isHostWideWriteOp } from '../../core/ops/workspace-scope.mjs';

export const name = 'statuses-workspaces';
export const title = '状態グループの保存: statuses.json は個人の平らな表のまま・組織は別ファイル・version 2 は 1 回だけ分け直す';

let instance = 0;
async function openStore(dir) {
  const previous = process.env.AGENT_HOST_DATA;
  process.env.AGENT_HOST_DATA = dir;
  try { return await import(`../../core/store.mjs?statuses-workspaces=${++instance}`); }
  finally {
    if (previous === undefined) delete process.env.AGENT_HOST_DATA;
    else process.env.AGENT_HOST_DATA = previous;
  }
}
const readJson = async (dir, file) => JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
const listing = async (dir) => (await fs.readdir(dir)).sort();
// 古い版が statuses.json を読む形: 最上位のキーを全部「状態の名前」として読む（core/store.mjs の getStatusEntries の昔の形）
const oldBuildGroups = (raw) => Object.keys(raw);

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-statuses-ws-'));
  const migrating = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-statuses-v2-'));
  const resumed = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-statuses-v2-resume-'));
  const named = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-statuses-named-'));
  try {
    // 古い版の形（最上位がそのまま状態名）はそのまま個人の表。書き換えない・写しも作らない
    const flat = { '共有状態': { icon: '◎' }, '個人だけ': {} };
    await fs.writeFile(path.join(dir, 'statuses.json'), JSON.stringify(flat), 'utf8');
    const store = await openStore(dir);
    const personal = await store.getStatusEntries(null);
    t.ok('古い平らな statuses.json は個人のワークスペースの表として読む', personal['共有状態']?.icon === '◎' && Object.hasOwn(personal, '個人だけ'), JSON.stringify(personal));
    t.ok('組織のワークスペースには出ない', Object.keys(await store.getStatusEntries('tenant-a')).length === 0);
    t.ok('読むだけでは何も書き換えず、写しも作らない',
      JSON.stringify(await readJson(dir, 'statuses.json')) === JSON.stringify(flat) && (await listing(dir)).join() === 'statuses.json', (await listing(dir)).join());

    // 個人への書き込みも平らな形のまま。古い版が読む statuses.json に version・workspaces を足さない
    await store.createStatus('個人の新しい器', null);
    await store.setStatusIcon('共有状態', '個', null);
    const afterPersonal = await readJson(dir, 'statuses.json');
    t.ok('statuses.json に version・workspaces が無い（古い版が状態の名前として読まない）',
      !Object.hasOwn(afterPersonal, 'version') && !Object.hasOwn(afterPersonal, 'workspaces')
      && oldBuildGroups(afterPersonal).every((key) => ['共有状態', '個人だけ', '個人の新しい器'].includes(key)), JSON.stringify(afterPersonal));
    t.ok('個人の器とアイコンは古い版と同じ平らな形で入る',
      afterPersonal['共有状態']?.icon === '個' && Object.hasOwn(afterPersonal, '個人の新しい器') && typeof afterPersonal['個人の新しい器'].createdAt === 'string', JSON.stringify(afterPersonal));
    t.ok('個人だけの置き場には組織のファイルを作らない', !(await listing(dir)).includes('statuses.workspaces.json'), (await listing(dir)).join());

    // 同じ名前の状態でも、作る・アイコン・改名はワークスペースごと。組織の分は statuses.workspaces.json に入り、statuses.json は触らない
    const before = await fs.readFile(path.join(dir, 'statuses.json'), 'utf8');
    await store.createStatus('共有状態', 'tenant-a');
    await store.createStatus('共有状態', 'tenant-b');
    await store.setStatusIcon('共有状態', 'A', 'tenant-a');
    await store.setStatusIcon('共有状態', 'B', 'tenant-b');
    await store.moveStatus('共有状態', '改めた', 'tenant-a');
    const a = await store.getStatusEntries('tenant-a');
    const b = await store.getStatusEntries('tenant-b');
    const afterOrg = await store.getStatusEntries(null);
    t.ok('A での改名は A だけに効き、B と個人の同じ名前とアイコンは残る',
      a['改めた']?.icon === 'A' && !Object.hasOwn(a, '共有状態') && b['共有状態']?.icon === 'B' && afterOrg['共有状態']?.icon === '個',
      JSON.stringify({ a, b, personal: afterOrg }));
    const orgFile = await readJson(dir, 'statuses.workspaces.json');
    t.ok('組織の分は statuses.workspaces.json（version 2・tenant id ごと）に入り、個人の key は置かない',
      orgFile.version === 2 && orgFile.workspaces?.['tenant-a']?.['改めた']?.icon === 'A' && orgFile.workspaces?.['tenant-b']?.['共有状態']?.icon === 'B'
      && !Object.hasOwn(orgFile.workspaces, 'personal'), JSON.stringify(orgFile));
    t.ok('組織への書き込みでは statuses.json を 1 バイトも変えない', await fs.readFile(path.join(dir, 'statuses.json'), 'utf8') === before);
    // 作り直した store（再起動）でも、2 つのファイルを合わせて同じ表になる
    const reopened = await openStore(dir);
    t.ok('2 つのファイルを読み合わせて、再起動しても同じ表になる',
      (await reopened.getStatusEntries('tenant-a'))['改めた']?.icon === 'A' && (await reopened.getStatusEntries(null))['共有状態']?.icon === '個');

    // 開発中の version 2（statuses.json が { version: 2, workspaces }）は、最初に読んだとき 1 回だけ分け直す
    const v2 = { version: 2, workspaces: {
      personal: { '共有状態': { icon: '◎', createdAt: '2026-03-01T00:00:00.000Z' }, '個人だけ': {} },
      'tenant-a': { 'Aだけ': { icon: 'A' }, '共有状態': { icon: 'a' } },
      'tenant-b': { 'Bだけ': {} },
    } };
    const v2Text = JSON.stringify(v2);
    await fs.writeFile(path.join(migrating, 'statuses.json'), v2Text, 'utf8');
    const migratedStore = await openStore(migrating);
    const migratedPersonal = await migratedStore.getStatusEntries(null);
    t.ok('version 2 の個人分は個人の表として読める', migratedPersonal['共有状態']?.icon === '◎' && Object.hasOwn(migratedPersonal, '個人だけ'), JSON.stringify(migratedPersonal));
    t.ok('version 2 の組織分はそれぞれの組織の表として読める',
      (await migratedStore.getStatusEntries('tenant-a'))['Aだけ']?.icon === 'A' && Object.hasOwn(await migratedStore.getStatusEntries('tenant-b'), 'Bだけ'));
    const splitFlat = await readJson(migrating, 'statuses.json');
    t.ok('分け直したあとの statuses.json は個人の平らな表（version・workspaces が無い）',
      !Object.hasOwn(splitFlat, 'version') && !Object.hasOwn(splitFlat, 'workspaces') && splitFlat['共有状態']?.icon === '◎'
      && splitFlat['共有状態']?.createdAt === '2026-03-01T00:00:00.000Z' && Object.hasOwn(splitFlat, '個人だけ') && oldBuildGroups(splitFlat).length === 2, JSON.stringify(splitFlat));
    const splitOrg = await readJson(migrating, 'statuses.workspaces.json');
    t.ok('組織分は statuses.workspaces.json へ移り、個人分は入らない',
      splitOrg.version === 2 && splitOrg.workspaces?.['tenant-a']?.['Aだけ']?.icon === 'A' && splitOrg.workspaces?.['tenant-b'] && !Object.hasOwn(splitOrg.workspaces, 'personal'), JSON.stringify(splitOrg));
    const backups = (await listing(migrating)).filter((name) => name.startsWith('statuses.pre-split-') && name.endsWith('.json'));
    t.ok('書き換える前の写し（statuses.pre-split-*.json）が元の version 2 のまま 1 つ残る',
      backups.length === 1 && await fs.readFile(path.join(migrating, backups[0]), 'utf8') === v2Text, backups.join());
    // 2 回目以降は何もしない（写しを増やさない・書き直さない）
    const reopenedMigrated = await openStore(migrating);
    await reopenedMigrated.getStatusEntries(null);
    t.ok('分け直しは 1 回だけ（再起動しても写しを増やさず、個人の表は同じ）',
      (await listing(migrating)).filter((name) => name.startsWith('statuses.pre-split-')).length === 1
      && JSON.stringify(await readJson(migrating, 'statuses.json')) === JSON.stringify(splitFlat));
    await reopenedMigrated.setStatusIcon('個人だけ', 'x', null);
    t.ok('分け直したあとの個人の書き込みも平らなまま', !Object.hasOwn(await readJson(migrating, 'statuses.json'), 'workspaces'));

    // 分け直しの途中で止まった（組織のファイルは書けたが statuses.json はまだ version 2）あとでも、やり直せて組織のファイルの先の値を残す
    await fs.writeFile(path.join(resumed, 'statuses.json'), JSON.stringify({ version: 2, workspaces: { personal: { 'P': { icon: 'p' } }, 'tenant-a': { 'Aだけ': { icon: 'old' }, '消す': {} } } }), 'utf8');
    await fs.writeFile(path.join(resumed, 'statuses.workspaces.json'), JSON.stringify({ version: 2, workspaces: { 'tenant-a': { 'Aだけ': { icon: 'new' } } } }), 'utf8');
    const resumedStore = await openStore(resumed);
    const resumedA = await resumedStore.getStatusEntries('tenant-a');
    t.ok('途中で止まった置き場もやり直せる（組織のファイルにある値を残し、足りない分だけ足す）',
      resumedA['Aだけ']?.icon === 'new' && Object.hasOwn(resumedA, '消す') && (await resumedStore.getStatusEntries(null))['P']?.icon === 'p'
      && !Object.hasOwn(await readJson(resumed, 'statuses.json'), 'version'), JSON.stringify(resumedA));

    // 状態の名前が "version"・"workspaces" でも、平らな個人の表のままで version 2 とは見なさない
    await fs.writeFile(path.join(named, 'statuses.json'), JSON.stringify({ version: { icon: 'v' }, workspaces: { icon: 'w' } }), 'utf8');
    const namedStore = await openStore(named);
    const namedPersonal = await namedStore.getStatusEntries(null);
    t.ok('"version"・"workspaces" という名前の状態は個人の表のまま（分け直しの対象にしない）',
      namedPersonal.version?.icon === 'v' && namedPersonal.workspaces?.icon === 'w' && (await listing(named)).join() === 'statuses.json', JSON.stringify(namedPersonal));

    // 状態の書く操作は、ワークスペースごとに分けても、共有ホストのメンバー（持ち主ではない人）には閉じたまま（HOST_OWNER_ONLY）
    t.ok('状態の作成・アイコン・改名は共有ホストのメンバーには閉じたまま',
      ['statuses.create', 'statuses.setIcon', 'statuses.rename'].every((id) => isHostWideWriteOp({ id, risk: 'write' })) && !isHostWideWriteOp({ id: 'statuses.list', risk: 'read' }));
  } finally {
    for (const folder of [dir, migrating, resumed, named]) await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
