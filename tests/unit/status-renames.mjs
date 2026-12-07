// 状態グループの改名の記録（core/store.mjs の status-renames.json）。複数のホストの画面が、届かなかったホストの旧名を直すのに使う。
// 古い版は statuses.json の最上位のキーを全部「状態の名前」として読むので、記録は別のファイルに置く（statuses.json は触らない）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const name = 'status-renames';
export const title = '状態グループの改名の記録: 人の操作だけ・90 日と 200 件で落とす・statuses.json（古い版が読む）に混ざらない';

const DAY = 24 * 60 * 60 * 1000;
let instance = 0;

async function openStore(dir) {
  const previous = process.env.AGENT_HOST_DATA;
  process.env.AGENT_HOST_DATA = dir;
  try { return await import(`../../core/store.mjs?status-renames=${++instance}`); }
  finally {
    if (previous === undefined) delete process.env.AGENT_HOST_DATA;
    else process.env.AGENT_HOST_DATA = previous;
  }
}

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-status-renames-'));
  try {
    const store = await openStore(dir);
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();

    t.ok('記録が無いときは空', (await store.getStatusRenames({ now })).length === 0);

    const a = await store.recordStatusRename({ from: '旧', to: '新', at: iso(now - 1000), now });
    t.ok('人の改名は残る（from / to / at / by）', a?.from === '旧' && a.to === '新' && a.by === 'human' && Date.parse(a.at) === now - 1000, JSON.stringify(a));
    const del = await store.recordStatusRename({ from: '消す', to: '', at: iso(now - 500), now });
    t.ok('空の行き先は削除（to が null）', del?.to === null, JSON.stringify(del));
    t.ok('AI の操作は残さない', (await store.recordStatusRename({ from: 'x', to: 'y', by: 'agent', now })) === null);
    t.ok('旧名が空のものは残さない', (await store.recordStatusRename({ from: '', to: 'y', now })) === null);

    const list = await store.getStatusRenames({ now });
    t.ok('読むと古い順に 2 件', list.length === 2 && list[0].from === '旧' && list[1].from === '消す', JSON.stringify(list));

    // 同じ from/to の記録は重ねない（最新の時刻の 1 件だけを残す）
    await store.recordStatusRename({ from: '旧', to: '新', at: iso(now - 200), now });
    const deduped = await store.getStatusRenames({ now });
    t.ok('同じ from/to の記録は重ねず 1 件にまとまる',
      deduped.length === 2 && deduped.filter((r) => r.from === '旧' && r.to === '新').length === 1
      && Date.parse(deduped.find((r) => r.from === '旧').at) === now - 200, JSON.stringify(deduped));

    // 同じ改名でもワークスペースごとに残し、読むときはそのワークスペースだけに絞れる
    await store.recordStatusRename({ from: '共有', to: 'A新', at: iso(now - 100), now, workspaceId: 'tenant-a' });
    await store.recordStatusRename({ from: '共有', to: 'B新', at: iso(now - 90), now, workspaceId: 'tenant-b' });
    const scopedA = await store.getStatusRenames({ now, workspaceId: 'tenant-a' });
    const scopedPersonal = await store.getStatusRenames({ now, workspaceId: null });
    t.ok('改名の記録はワークスペースごとに読める',
      scopedA.some((r) => r.to === 'A新') && !scopedA.some((r) => r.to === 'B新') && !scopedPersonal.some((r) => r.to === 'A新' || r.to === 'B新'),
      JSON.stringify({ scopedA, scopedPersonal }));

    // 古い版との互換: statuses.json には何も足さない（最上位のキーが全部グループ名として読まれるため）
    const names = await fs.readdir(dir);
    t.ok('記録は status-renames.json に置く', names.includes('status-renames.json'), names.join());
    const statusesRaw = await fs.readFile(path.join(dir, 'statuses.json'), 'utf8').catch(() => null);
    t.ok('statuses.json に renames を足さない（古い版が空のグループとして読まない）',
      statusesRaw === null || !Object.hasOwn(JSON.parse(statusesRaw), 'renames'), String(statusesRaw));
    t.ok('古い版が読む一覧にも出ない', !Object.hasOwn(await store.getStatusEntries(), 'renames'));

    // 保持: 90 日を過ぎたものは読むときに出ない・書くときに落ちる
    await store.recordStatusRename({ from: '古い', to: '古い2', at: iso(now - 91 * DAY), now });
    t.ok('90 日より古い記録は残らない', !(await store.getStatusRenames({ now })).some((r) => r.from === '古い'));
    const edge = await store.recordStatusRename({ from: '端', to: '端2', at: iso(now - 89 * DAY), now });
    t.ok('90 日の内は残る', edge && (await store.getStatusRenames({ now })).some((r) => r.from === '端'));
    t.ok('時が進めば読むときにも落ちる', !(await store.getStatusRenames({ now: now + 2 * DAY })).some((r) => r.from === '端'));

    // 上限: 200 件。多ければ古い方から落ちる
    for (let i = 0; i < store.STATUS_RENAME_MAX + 20; i++) {
      await store.recordStatusRename({ from: `n${i}`, to: `m${i}`, at: iso(now - 80 * DAY + i * 1000), now });
    }
    const capped = await store.getStatusRenames({ now });
    t.ok('200 件を超えない', capped.length === store.STATUS_RENAME_MAX, String(capped.length));
    t.ok('落ちるのは古い方（いちばん新しいものは残る）', capped.some((r) => r.from === `n${store.STATUS_RENAME_MAX + 19}`) && !capped.some((r) => r.from === 'n0' || r.from === '端'));
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'status-renames.json'), 'utf8'));
    t.ok('ファイルの形は { version: 2, renames }', raw.version === 2 && Array.isArray(raw.renames) && raw.renames.length === store.STATUS_RENAME_MAX);
    t.ok('記録にはワークスペース（個人は null）が残る', raw.renames.every((r) => Object.hasOwn(r, 'workspaceId')));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
