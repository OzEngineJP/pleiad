// 起動の読み込み（load）の途中に書き込みが入る競合と、agy の控えの保存の rename の失敗。
//   - ルーティン・bot の、このホストに残す物の保存: load と同時に始めた put が、load の完了で消えない（メモリにもファイルにも残る）。
//     タイミングに頼らず、readFile / mkdir を差し替えて「読んでいる途中」「put が mkdir を待っている途中」に load / put を差し込む
//   - agy の控え: Windows で置き換え先を開いている間だけ rename が EPERM になる。再試行して最後の本文を残す（core/atomic-file.mjs の writeAtomic）
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRoutineStore } from '../../core/routines/store.mjs';
import { createBotStore, normalizeBot, placeBot } from '../../core/bots/store.mjs';
import { testPlaces } from '../lib/test-places.mjs';

export const name = 'store-load-races';
export const title = '起動の読み込みと書き込みの競合（ルーティン・bot）: 読み込みの途中の作成が消えない／agy の控えは rename の EPERM を再試行して残す';

const IDS = ['x1', 'old', 'new', 'x'];
const routine = (id) => ({ name: id, botId: 'b_1', channelId: 'c_1', hostId: 'h1', prompt: 'まとめて', trigger: { kind: 'cron', expr: '* * * * *' }, mode: '', approvalTimeoutMin: 60, notify: 'all', paused: false, createdBy: { kind: 'human' }, createdAt: 1 });
const bot = (id) => placeBot(normalizeBot({ id, name: id, color: 1 }), 'h1').bot;
const idsOf = (list) => list.map((x) => x.id).sort().join();
const fileIds = async (file, key) => Object.keys(JSON.parse(await fs.readFile(file, 'utf8'))[key]).sort().join();

/** fs.promises の関数を一時的に差し替える（store は `fs.xxx` を呼ぶ時に引くので効く）。戻す関数を返す */
function patch(name, make) {
  const original = fs[name];
  fs[name] = make(original);
  return () => { fs[name] = original; };
}
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

// 定義は中継側の正本にあり、ファイルに残るのは「最後の実行」「画像」だけ
const STORES = [
  {
    label: 'ルーティン', key: 'routines', kind: 'routine', item: routine, file: 'routines.host.json', create: createRoutineStore,
    put: (store, id) => store.setLast(id, () => ({ at: 1, runId: id, state: 'ok' })), kept: (row) => row.last,
  },
  {
    label: 'bot', key: 'bots', kind: 'bot', item: bot, file: 'bots.host.json', create: createBotStore,
    put: (store, id) => store.setLocal(id, { iconImage: `${id}.png` }), kept: (row) => row.iconImage,
  },
];

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'store-load-races-'));
  const savedData = process.env.PLEIAD_DATA;
  try {
    for (const s of STORES) {
      const places = await testPlaces();
      for (const id of IDS) await places.put(s.kind, id, s.item(id));
      const create = (file) => s.create({ dataDir: path.dirname(file), places, hostId: () => 'h1' });
      const keptIds = (store) => idsOf(store.list().filter(s.kept));
      // ---- 1. 保存の途中（mkdir を待っている間）に load が入る。ファイルが無い場合
      {
        const file = path.join(root, 'a', s.file);
        const store = create(file);
        const mkdirGate = gate();
        const restore = patch('mkdir', (orig) => async (...args) => { await mkdirGate.p; return orig(...args); });
        let put, load;
        try {
          put = s.put(store, 'x1');
          load = store.load();
          await new Promise((r) => setTimeout(r, 30));   // put が mkdir を待ち、load が走れる状態になるまで
          mkdirGate.open();
          await Promise.all([put, load]);
        } finally { restore(); }
        assert.equal(keptIds(store), 'x1', `${s.label}: 保存の途中の load で作ったものがメモリから消えない`);
        assert.equal(await fileIds(file, s.key), 'x1', `${s.label}: 保存の途中の load で作ったものがファイルから消えない`);
      }

      // ---- 2. 保存の途中に load が入る。ファイルに先の 1 件がある場合（読み込みの結果と合わさる）
      {
        const file = path.join(root, 'b', s.file);
        const first = create(file);
        await first.load();
        await s.put(first, 'old');
        const store = create(file);
        const mkdirGate = gate();
        const restore = patch('mkdir', (orig) => async (...args) => { await mkdirGate.p; return orig(...args); });
        try {
          const put = s.put(store, 'new');
          const load = store.load();
          await new Promise((r) => setTimeout(r, 30));
          mkdirGate.open();
          await Promise.all([put, load]);
        } finally { restore(); }
        assert.equal(keptIds(store), 'new,old', `${s.label}: 先にあった 1 件と作った 1 件がメモリで揃う`);
        assert.equal(await fileIds(file, s.key), 'new,old', `${s.label}: ファイルでも揃う`);
      }

      // ---- 3. 読んでいる途中（readFile が返る前）に put が入る
      {
        const file = path.join(root, 'c', s.file);
        const first = create(file);
        await first.load();
        await s.put(first, 'old');
        const store = create(file);
        const readGate = gate();
        const restore = patch('readFile', (orig) => async (...args) => {
          const text = await orig(...args);   // 古い内容を読み終えたところで止める
          await readGate.p;
          return text;
        });
        let load, put;
        try {
          load = store.load();
          await new Promise((r) => setTimeout(r, 30));
          put = s.put(store, 'new');
          await new Promise((r) => setTimeout(r, 30));
          readGate.open();
          await Promise.all([load, put]);
        } finally { restore(); }
        assert.equal(keptIds(store), 'new,old', `${s.label}: 読み込みの途中に作ったものが、読み込みの完了で消えない`);
        assert.equal(await fileIds(file, s.key), 'new,old', `${s.label}: 読み込みの途中に作ったものがファイルに残る`);
      }

      // ---- 4. 読めない版の load は、待たせていた書き込みを断る（上書きして消さない）
      {
        const file = path.join(root, 'd', s.file);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, '{ not json');
        const store = create(file);
        const load = store.load().then(() => null, (e) => e.code);
        const put = s.put(store, 'x').then(() => null, (e) => e.code);
        assert.match(String(await load), /CORRUPT/, `${s.label}: 壊れた JSON は load が止める`);
        assert.match(String(await put), /CORRUPT/, `${s.label}: 壊れたままの保存へ書き込まない`);
        assert.equal(await fs.readFile(file, 'utf8'), '{ not json', `${s.label}: 壊れたファイルは上書きしない`);
      }
      t.ok(`${s.label}の保存: 読み込みと同時・途中の作成が、読み込みの完了で消えない（メモリにもファイルにも残る）`, true);
    }

    // ---- agy の控え: rename が一時的に EPERM でも最後の本文が残る
    process.env.PLEIAD_DATA = path.join(root, 'data');
    const agy = await import('../../core/backends/antigravity-store.mjs');
    const id = 'conv-eperm';
    const msg = (uuid, text) => ({ uuid, role: 'assistant', text });
    await agy.appendMessages(id, { cwd: root, messages: [msg('m1', '前置き。')] });
    let failures = 0;
    const restore = patch('rename', (orig) => async (from, to) => {
      if (String(to).endsWith(`${id}.json`) && failures < 2) { failures++; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); }
      return orig(from, to);
    });
    try { await agy.appendMessages(id, { cwd: root, messages: [msg('m2', '終わり。')] }); }
    finally { restore(); }
    assert.equal(failures, 2, 'rename は 2 回 EPERM で失敗させた');
    assert.deepEqual((await agy.getMessages(id)).map((m) => m.text), ['前置き。', '終わり。'], 'agy の控え: rename の EPERM を再試行して最後の本文が残る');
    const left = (await fs.readdir(path.join(root, 'data', 'antigravity'))).filter((n) => n.endsWith('.tmp'));
    assert.deepEqual(left, [], 'agy の控え: 一時ファイルを残さない');
    t.ok('agy の控え: 置き換え先を開かれていて rename が EPERM でも、再試行して最後の本文を保存する（一時ファイルは残さない）', true);
  } finally {
    if (savedData === undefined) delete process.env.PLEIAD_DATA; else process.env.PLEIAD_DATA = savedData;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
  }
}
