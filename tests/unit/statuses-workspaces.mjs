// 状態グループの保存（core/store.mjs の statuses.json）のワークスペースごとの分かれと、古い形の移行。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isHostWideWriteOp } from '../../core/ops/workspace-scope.mjs';

export const name = 'statuses-workspaces';
export const title = '状態グループの保存: 古い平らな statuses.json は個人へ移し、グループとアイコンはワークスペースごと';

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

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-statuses-ws-'));
  try {
    // 古い版の形（最上位がそのまま状態名）を置く。個人のワークスペースへ移る
    await fs.writeFile(path.join(dir, 'statuses.json'), JSON.stringify({ '共有状態': { icon: '◎' }, '個人だけ': {} }), 'utf8');
    const store = await openStore(dir);
    const personal = await store.getStatusEntries(null);
    t.ok('古い平らな statuses.json は個人のワークスペースへ移る', personal['共有状態']?.icon === '◎' && Object.hasOwn(personal, '個人だけ'), JSON.stringify(personal));
    t.ok('組織のワークスペースには移らない', Object.keys(await store.getStatusEntries('tenant-a')).length === 0);

    const raw = JSON.parse(await fs.readFile(path.join(dir, 'statuses.json'), 'utf8'));
    t.ok('書き戻した形は version 2 で workspaces の下に入る',
      raw.version === 2 && raw.workspaces?.personal?.['共有状態']?.icon === '◎' && !Object.hasOwn(raw, '共有状態'), JSON.stringify(raw).slice(0, 300));
    const names = await fs.readdir(dir);
    t.ok('移す前の写し（statuses.pre-workspaces-*.json）を残す', names.some((name) => name.startsWith('statuses.pre-workspaces-') && name.endsWith('.json')), names.join());

    // 同じ名前の状態でも、作る・アイコン・改名はワークスペースごと
    await store.createStatus('共有状態', 'tenant-a');
    await store.createStatus('共有状態', 'tenant-b');
    await store.setStatusIcon('共有状態', 'A', 'tenant-a');
    await store.setStatusIcon('共有状態', 'B', 'tenant-b');
    await store.moveStatus('共有状態', '改めた', 'tenant-a');
    const a = await store.getStatusEntries('tenant-a');
    const b = await store.getStatusEntries('tenant-b');
    const afterPersonal = await store.getStatusEntries(null);
    t.ok('A での改名は A だけに効き、B と個人の同じ名前とアイコンは残る',
      a['改めた']?.icon === 'A' && !Object.hasOwn(a, '共有状態') && b['共有状態']?.icon === 'B' && afterPersonal['共有状態']?.icon === '◎',
      JSON.stringify({ a, b, personal: afterPersonal }));

    // 状態の書く操作は、ワークスペースごとに分けても、共有ホストのメンバー（持ち主ではない人）には閉じたまま（HOST_OWNER_ONLY）
    t.ok('状態の作成・アイコン・改名は共有ホストのメンバーには閉じたまま',
      ['statuses.create', 'statuses.setIcon', 'statuses.rename'].every((id) => isHostWideWriteOp({ id, risk: 'write' })) && !isHostWideWriteOp({ id: 'statuses.list', risk: 'read' }));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
