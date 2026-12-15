import fs from 'node:fs/promises';
import { exists, sh, withWorktreesEnv } from '../lib/worktrees-env.mjs';

export const name = 'worktree-id';
export const title = '専用作業場所の新規番号と新旧の一時名からの復旧';

export default async function (t) {
  await withWorktreesEnv(async ({ repo, realRepo, ledgerPath, make }) => {
    const { entry } = await make().create({ cwd: repo });
    const shape = (id) => ({ ...entry, id, path: `${realRepo}.pleiad/${id}`, branch: `pleiad/${id}` });
    t.ok('新規番号は pleiad- と16進数4桁', /^pleiad-[0-9a-f]{4}$/.test(entry.id));

    const old = shape(entry.id.replace('pleiad-', 'ply-'));
    sh(repo, 'worktree', 'add', '-q', '-b', old.branch, old.path);
    const ledger = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
    for (const [e, suffix] of [[entry, '.pleiad-removing'], [old, '.ply-removing']]) {
      ledger.entries[e.id] = { ...e, state: 'removing' };
      await fs.rename(e.path, e.path + suffix);
    }
    await fs.writeFile(ledgerPath, JSON.stringify(ledger));

    const moves = [];
    const wts = make({ io: { ...fs, async rename(from, to) {
      moves.push([from, to]);
      await fs.rename(from, to);
    } } });
    const report = await wts.reconcile();
    const list = await wts.list();
    for (const e of [entry, old]) {
      const row = list.find((x) => x.id === e.id);
      t.ok(`${e.id} を元の場所と枝で一覧に戻す`, report.restored.includes(e.id) && await exists(`${e.path}/core/a.mjs`)
        && row?.state === 'ready' && row.path === e.path && row.branch === e.branch && wts.owned(row));
    }
    t.ok('規格外の番号や枝・場所の不一致は所有対象外',
      ['other-ab12', 'ply-abc', 'pleiad-123456789abcd', 'pleiad-ab12.tmp', 'ply-abcg'].every((id) => !wts.owned(shape(id)))
      && !wts.owned({ ...old, branch: entry.branch }) && !wts.owned({ ...entry, path: old.path }));

    await wts.settle(old.id);
    t.ok('旧番号でも新たな一時名は .pleiad-removing', moves.some(([from, to]) => from === old.path && to === old.path + '.pleiad-removing'));

    for (const id of ['ply-cafee', 'pleiad-abcde', 'other-ab12', 'ply-cafee.ply-removing', 'pleiad-ab12.pleiad-removing']) {
      await fs.mkdir(shape(id).path);
    }
    const found = await wts.discover({ repoDirs: [realRepo], only: true });
    t.ok('台帳外の一覧に新旧の番号だけを載せ、一時名と規格外の名前を除く',
      found.map((e) => e.id).sort().join() === 'pleiad-abcde,ply-cafee');
  });
}
