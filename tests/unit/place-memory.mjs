// bot の記憶を前の形から正本へ移す（core/place/kinds/memory.mjs の readOld）: 件数・中身・履歴・使った時刻・手で直した分・途中で落ちた分。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readOld as readOldBots } from '../../core/place/kinds/bot.mjs';
import { readOld } from '../../core/place/kinds/memory.mjs';
import { fingerprintOf } from '../../core/memory/store.mjs';
import { parseWrite } from '../../relay/items/contract.mjs';
import { oldLine, writeOldMemory } from '../lib/old-memory.mjs';
import { testPlaces } from '../lib/test-places.mjs';

export const name = 'place-memory';
export const title = '記憶を正本へ移す: 件数も中身も同じ・使った時刻・手で直した分・落ちた整理・重なった id・何度読んでも同じ';

const [OWL, CAT, GONE, TEAM] = ['b_owl12345', 'b_cat12345', 'b_gone1234', 'b_team1234'];
const [MINE, PAST, OTHER] = ['a', 'b', 'c'].map((c) => c.repeat(26));
const HUMAN = { kind: 'human' };
const BOT = { kind: 'bot', botId: OWL };
const same = (a, b) => isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

const row = (id, text, extra = {}) => ({ id, text, at: 10, updatedAt: 20, by: HUMAN, sources: [], ...extra });
const record = (rev, op, layer, id, text, extra = {}) => ({ rev, at: rev * 100, op, layer, id, text, fp: fingerprintOf(text), by: HUMAN, ...extra });

/** フォルダーの中の、全部のファイルの中身の印 */
async function printOf(dir) {
  const files = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && !f.name.startsWith('pleiad.')).map((f) => path.join(f.parentPath, f.name)).sort();
  return Promise.all(files.map(async (file) => [file, crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')]));
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'place-memory-'));
  let made = 0;
  const old = async (o) => { const dir = path.join(root, String(++made)); await fs.mkdir(dir); await writeOldMemory(dir, o); return dir; };
  const read = async (dir, o = {}) => {
    const writes = await readOld(dir, { hostId: MINE, ...o });
    const of = (kind) => writes.filter((w) => w.kind === kind);
    return { writes, memory: Object.fromEntries(of('memory').map((w) => [w.id, w.data])), log: of('memory_log').map((w) => w.data), use: Object.fromEntries(of('memory_use').map((w) => [w.id, w.data])) };
  };
  try {
    // ---- そのまま移る
    const source = { kind: 'post', channelId: 'c_abcdef', postId: 'p_abcdef', quote: '「引用」 --> <!--', author: { kind: 'human' }, at: 3 };
    const full = row('m_full001', '本文 --> の <!-- 入り', { by: BOT, origBy: HUMAN, why: '理由', sources: [source], kind: 'decision', weight: 2, status: 'open', tier: 'workspace', workspace: 'D:/dev/x',
      use: 'dated', org: 'human', expires: '2026-12-31', ref: 'issue:a/b#1', scene: '場面', hostId: OTHER, extraMeta: { later: { deep: 1 } } });
    const rows = { [OWL]: [row('m_plain01', '人が書いた'), full, row('m_ai00001', 'AI が書いた', { by: BOT }), row('m_past001', '前の hostId で覚えた', { by: BOT, hostId: PAST }), row('m_here001', '人が場所を付けた', { tier: 'workspace', workspace: 'D:/dev/y' })],
      [CAT]: [row('m_cat0001', '猫の記憶')], [GONE]: [row('m_gone001', '消えた bot の記憶')] };
    const undoable = { ...full, layer: OWL, text: '直す前' };
    const records = [
      record(1, 'add', OWL, 'm_plain01', '人が書いた', { via: 's1' }), record(2, 'add', OWL, 'm_full001', '直す前', { by: BOT }), record(3, 'add', CAT, 'm_cat0001', '猫の記憶'),
      record(4, 'add', OWL, 'm_dead001', '忘れた物', { by: BOT }), record(5, 'add', GONE, 'm_gone001', '消えた bot の記憶'),
      record(6, 'forget', OWL, 'm_dead001', '忘れた物', { entry: { ...row('m_dead001', '忘れた物', { by: BOT }), layer: OWL } }),
      record(7, 'edit', OWL, 'm_full001', full.text, { by: BOT, runId: 'run1', reason: '整理', migration: 'sort:x', place: { from: {}, to: { tier: 'workspace', workspace: 'D:/dev/x' } }, before: undoable, after: { ...full, layer: OWL } }),
      ...['m_ai00001', 'm_past001', 'm_here001'].map((id, n) => record(8 + n, 'add', OWL, id, rows[OWL][2 + n].text)),
    ];
    const asIs = { bots: [{ id: OWL }, { id: CAT }, { id: 'b_plain123', plain: true }], layers: rows, records, uses: { m_full001: 4000, m_plain01: 5000.7, m_cat0001: 6000, m_dead001: 7000 }, ownHosts: [MINE, PAST] };
    const dir = await old(asIs);
    const before = await printOf(dir);
    const moved = await read(dir);
    t.ok('生きている bot の記憶が、件数も並びも同じに移る', Object.keys(moved.memory).join() === [...rows[OWL], ...rows[CAT]].map((r) => r.id).join() || Object.keys(moved.memory).join() === [...rows[CAT], ...rows[OWL]].map((r) => r.id).join(), Object.keys(moved.memory).join());
    const { id: _id, hostId: _hostId, ...fields } = full;
    t.ok('1 件の中身は全部の欄が同じ（知らないメタも残る）', same(moved.memory.m_full001, { ...fields, botId: OWL, h: OTHER }), JSON.stringify(moved.memory.m_full001));
    t.ok('AI・bot が書いた物と場所の付いた物に、このホストの印が付く。人だけの物には付かない', moved.memory.m_ai00001.h === MINE && moved.memory.m_here001.h === MINE && !('h' in moved.memory.m_plain01));
    t.ok('このホストが前に使った hostId の印は、今の hostId になる', moved.memory.m_past001.h === MINE);
    t.ok('履歴は、生きている bot の分が古い順に全部移る', moved.log.map((r) => r.oldRev).join() === '1,2,3,4,6,7,8,9,10');
    const edit = moved.log.find((r) => r.oldRev === 7);
    t.ok('履歴の中身（誰が・理由・移動の前後・整理の前後）が残り、後の中身は今の記憶と同じ形', edit.at === 700 && edit.runId === 'run1' && edit.migration === 'sort:x' && edit.place.to.tier === 'workspace' && edit.before.text === '直す前'
      && same(edit.after, moved.memory.m_full001) && same(edit.before, { ...moved.memory.m_full001, text: '直す前' }));
    const forgot = moved.log.find((r) => r.op === 'forget');
    t.ok('忘れた記録は、戻せる中身と墓石（fp）を持つ', forgot.entry.text === '忘れた物' && forgot.entry.botId === OWL && forgot.fp === fingerprintOf('忘れた物'));
    t.ok('履歴は覚えたホストの印を持ち、忘れた分は最後の写しから取る', moved.log.every(r =>
      r.id === 'm_dead001' ? r.h === MINE : r.h === moved.memory[r.id].h) && !('h' in moved.log[0]));
    t.ok('使った時刻は、今ある記憶の分だけ移る', same(moved.use, { m_full001: { botId: OWL, at: 4000, h: OTHER }, m_plain01: { botId: OWL, at: 5000 }, m_cat0001: { botId: CAT, at: 6000 } }));
    t.ok('もう無い bot の分は返さない', !JSON.stringify(moved.writes).includes(GONE));
    t.ok('元のファイルを変えない', same(before, await printOf(dir)));
    t.ok('何度読んでも同じ', same(moved.writes, (await read(dir)).writes));
    const inDb = await read(await old({ ...asIs, inDatabase: true }));
    t.ok('履歴が DB にある人も同じに移る', same(moved.writes, inDb.writes));

    // ---- 正本へ書ける
    const places = await testPlaces();
    const all = [...await readOldBots(dir, { hostId: MINE }), ...moved.writes];
    parseWrite({ items: JSON.parse(JSON.stringify(all)) }, { workspaceId: null });
    const { revs } = await places.of(null).write(() => all);
    t.ok('bot と一緒の 1 回で書け、全部が入る', revs.length === all.length && ['memory', 'memory_log', 'memory_use'].every((kind) => places.all(kind).length === moved.writes.filter((w) => w.kind === kind).length));
    t.ok('置き場の番号も、履歴の古い順に付く', same(places.all('memory_log').sort((a, b) => a.rev - b.rev).map((r) => r.data.oldRev), moved.log.map((r) => r.oldRev)));

    const originalTexts = ['全角　空白と  半角', 'か\u3099 と が ☕️ 👩‍💻', '引用 <!-- 本文 --> と "記号" & `コード`'];
    const exact = await old({ bots: [{ id: OWL }], layers: { [OWL]: originalTexts.map((text, i) => row('m_exact00' + i, text)) } });
    const target = await testPlaces();
    const batch = [...await readOldBots(exact, { hostId: MINE }), ...await readOld(exact, { hostId: MINE })];
    await target.of(null).write(() => batch);
    t.ok('移行後の本文と追加履歴は空白・結合文字・記号まで元の文と一致する', originalTexts.every((text, i) =>
      target.of(null).get('memory', 'm_exact00' + i)?.data.text === text
      && target.all('memory_log').find(({ data }) => data.id === 'm_exact00' + i)?.data.text === text));

    // ---- ワークスペースごと
    const mixed = await old({ bots: [{ id: OWL }, { id: TEAM, workspaceId: 'tenant-a' }], layers: { [OWL]: [row('m_own0001', '個人')], [TEAM]: [row('m_team001', '組織')] }, uses: { m_team001: 123 } });
    const team = await read(mixed, { workspaceId: 'tenant-a' });
    t.ok('チームの人が書いた記憶・履歴・使った時刻に同じ印が付く', team.memory.m_team001.h === MINE
      && team.log[0].h === MINE && team.use.m_team001.h === MINE && !('h' in (await read(mixed)).memory.m_own0001));
    t.ok('ワークスペースごとに、その bot の分だけを返す', Object.keys((await read(mixed)).memory).join() === 'm_own0001' && Object.keys((await read(mixed, { workspaceId: 'tenant-a' })).memory).join() === 'm_team001');
    await fs.writeFile(path.join(mixed, 'bots.workspaces.json'), '{ broken');
    t.ok('どの組織の bot かが読めなければ、移さずに止まる', await read(mixed).then(() => false, (e) => e.code === 'BOTS_UNREADABLE'));

    // ---- 手で直した分（履歴に無い差）
    const hand = await old({
      bots: [{ id: OWL }], layers: { [OWL]: ['- メタの無い行', '- 壊れたメタ <!-- {"id":"m_zzzzzz" -->', row('m_edit001', '手で直した', { by: BOT }), row('m_edit001', '写した行'), '', '段落は記憶ではない'] },
      records: [record(1, 'add', OWL, 'm_edit001', '直す前'), record(2, 'add', OWL, 'm_cut0001', '手で消した')],
    });
    await fs.utimes(path.join(hand, 'memory', 'bots', `${OWL}.md`), 1700, 1700);
    const byHand = await read(hand);
    const texts = Object.values(byHand.memory).map((m) => m.text);
    t.ok('手で足した・直した記憶は、そのまま移る。同じ id の写しは 1 つ', same(texts, ['メタの無い行', '壊れたメタ', '手で直した']), texts.join());
    t.ok('メタの無い行は、人が書いた物で、時刻はファイルの時刻', Object.values(byHand.memory)[0].by.kind === 'human' && Object.values(byHand.memory)[0].at === 1_700_000);
    const tail = byHand.log.slice(2);
    t.ok('手の直しは、人の変更として履歴の最後に入る', tail.map((r) => `${r.op}:${r.by.kind}:${r.text}`).join() === 'add:human:メタの無い行,add:human:壊れたメタ,edit:human:手で直した,forget:human:手で消した', JSON.stringify(tail));
    t.ok('手で消した記憶も、戻せる', tail[3].entry.text === '手で消した');
    t.ok('手で直した置き場も、何度読んでも同じ', same(byHand.writes, (await read(hand)).writes));

    // ---- 夜の整理の途中（履歴を書いた後、markdown を書く前）で落ちた
    const kept = row('m_kept001', '元の文', { by: BOT });
    const change = { runId: 'run9', reason: '整理', by: { kind: 'system' } };
    const crashed = await read(await old({ bots: [{ id: OWL }], layers: { [OWL]: [kept] }, records: [
      record(1, 'add', OWL, kept.id, kept.text), record(2, 'edit', OWL, kept.id, 'まとめた文', { ...change, before: { ...kept, layer: OWL }, after: { ...kept, layer: OWL, text: 'まとめた文' } }),
      record(3, 'add', OWL, 'm_never01', '書けなかった記憶', { ...change, after: { ...row('m_never01', '書けなかった記憶'), layer: OWL } })] }));
    t.ok('落ちた整理の記録は移さず、記憶は落ちる前のまま。人が忘れた・直した事にもしない', same(Object.values(crashed.memory).map((m) => m.text), ['元の文']) && crashed.log.length === 1 && crashed.log[0].op === 'add', JSON.stringify(crashed.log));

    // ---- 最後の行の書きかけ・同じ id
    const torn = await old({ bots: [{ id: OWL }], layers: { [OWL]: [kept] }, records: [record(1, 'add', OWL, kept.id, kept.text)] });
    await fs.appendFile(path.join(torn, 'memory', 'log.jsonl'), '{"rev":2,"op":"add","id":"m_bro');
    t.ok('履歴の最後の書きかけの行は飛ばす', (await read(torn)).log.length === 1);
    const twice = await read(await old({ bots: [{ id: OWL }, { id: CAT }], layers: { [OWL]: [kept], [CAT]: [oldLine(kept)] }, uses: { [kept.id]: 40 },
      records: [record(1, 'add', OWL, kept.id, kept.text), record(2, 'edit', CAT, kept.id, kept.text)] }));
    t.ok('2 体の bot に同じ id の記憶があっても、両方が残る', Object.keys(twice.memory).length === 2 && same(Object.values(twice.memory).map((m) => m.botId).sort(), [CAT, OWL].sort()) && Object.keys(twice.use).length === 2
      && twice.log.length === 2 && twice.log.every((r) => twice.memory[r.id].botId === r.botId), JSON.stringify(twice.log));

    // ---- 何も無い
    const empty = path.join(root, 'empty');
    await fs.mkdir(empty);
    t.ok('記憶も bot も無い置き場では、何も返さず、何も作らない', (await read(empty)).writes.length === 0 && (await fs.readdir(empty)).length === 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
