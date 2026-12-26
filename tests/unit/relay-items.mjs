// 中継側の正本（relay/items/、docs/specs/remote-relay.md）。
// 置き場の決まりは共通の試験（relay/items/conformance.mjs）を SQLite に流し、ここではファイルの扱いと、移行の大きさだけを見る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { change, checkContract, checkPlace, checkTeamPlace } from '../../relay/items/conformance.mjs';
import { parseRead, parseWrite } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { openTeamPlace } from '../lib/team-place.mjs';

export const name = 'relay-items';
export const title = '中継側の正本: 口の決まり・SQLite の置き場・移行・復元';

const scope = { workspaceId: null, ownerUid: 'owner' }, viewer = { uid: 'owner' };

function openSqlite(dir) {
  let n = 0;
  return async (options) => {
    const file = path.join(dir, `items-${++n}.db`);
    const open = () => openItemStore({ file, ...options });
    let place = open();
    return {
      place, scope, viewer,
      outside: { scope: { workspaceId: 'org', ownerUid: 'owner' }, viewer },
      async reopen() { place.close(); return place = open(); },
      async rollback(write) {
        place.close();
        fs.copyFileSync(file, `${file}.bak`);
        place = open();
        await write(place);
        place.close();
        fs.copyFileSync(`${file}.bak`, file);
        return place = open();
      },
      async close() { place.close(); },
    };
  };
}

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-relay-items-'));
  try {
    checkContract(t);
    const open = openSqlite(dir);
    await checkPlace(t, open);
    await checkTeamPlace(t, async () => openTeamPlace(openItemStore({ file: path.join(dir, 'team.db') })));

    const { place, close } = await open({});
    const count = 20_000;
    const items = parseWrite({ items: [change('bot', 'b1', 0), ...Array.from({ length: count }, (_, n) => change('memory', `big-${n}`, 0, { text: 'x'.repeat(500) }))] }, scope);
    const { revs } = await place.write(scope, viewer, items);
    const again = await place.write(scope, viewer, items);
    const page = await place.read(scope, viewer, parseRead({ limit: 5000 }));
    t.ok('今の数十倍の量を 1 回で移せ、送り直しても増えない', revs.length === count + 1 && JSON.stringify(again.revs) === JSON.stringify(revs) && page.more && page.items.length === 5000);
    await close();

    const newer = path.join(dir, 'newer.db');
    const db = new DatabaseSync(newer);
    db.exec('PRAGMA user_version = 99');
    db.close();
    let refused = false;
    try { openItemStore({ file: newer }); } catch { refused = true; }
    t.ok('新しい版の保存先は、壊さずに開くのをやめる', refused);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
