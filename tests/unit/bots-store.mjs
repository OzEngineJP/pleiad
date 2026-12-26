// bot の定義の出し入れ（core/bots/store.mjs）: 追加・更新・削除・名前の一意（NFKC・大小）・予約名・このホストに残すファイルを読めなければ書かない・
// 同時の書き込み・フォルダーの整え方・前の形のファイルの読み方。2 台のホストで動かす分は bots-two-hosts。docs/specs/host.md
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { memoryStore } from '../lib/places.mjs';
import { testPlaces } from '../lib/test-places.mjs';
import { readOld } from '../../core/place/kinds/bot.mjs';
import { createBotStore, normalizeBot, normalizeFolders, nameProblem, iconProblem, colorProblem, personaProblem, nameKey, BotStoreError, PERSONA_MAX_CHARS } from '../../core/bots/store.mjs';

export const name = 'bots-store';
export const title = 'bot の定義の保存: 名前の一意・予約名・読めないファイルは上書きしない・同時の作成・前の形の読み方';

const bot = (id, name, extra = {}) => ({ id, name, icon: '🦉', persona: '', backend: 'fake', model: '', effort: '', mode: 'default', folders: [], sendToOthers: true,
  dmChannelId: '', createdAt: 1, updatedAt: 1, ...extra });
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e instanceof BotStoreError ? e.code : `other:${e?.message}`; } };

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bots-store-'));
  try {
    const place = memoryStore();
    const open = async (dataDir, options = {}) => createBotStore({ dataDir, places: await testPlaces({ store: place, ...options }), hostId: () => 'h1' });
    const fresh = (dataDir) => open(dataDir, { store: memoryStore() });
    const store = await open(dir);
    await store.load();
    t.ok('無ければ空で始まる', store.list().length === 0 && store.problem === null);

    // ---- 追加・取得
    await store.put(bot('b_1', 'Owl', { persona: 'のんびり' }));
    await store.put(bot('b_2', 'Fox'));
    t.ok('追加した bot を list・get・byName で引ける', store.list().length === 2 && store.get('b_1')?.persona === 'のんびり' && store.byName('Fox')?.id === 'b_2');
    t.ok('get は写し（書き換えても保存側は変わらない）', (() => { const b = store.get('b_1'); b.name = 'X'; return store.get('b_1').name === 'Owl'; })());

    // ---- 名前の一意（NFKC・大小を区別しない）
    t.ok('同じ名前は BOT_NAME_TAKEN', (await code(() => store.put(bot('b_3', 'Owl')))) === 'BOT_NAME_TAKEN');
    t.ok('大小・全角半角が違うだけの名前も重なる', (await code(() => store.put(bot('b_3', 'ＯＷＬ')))) === 'BOT_NAME_TAKEN' && (await code(() => store.put(bot('b_3', 'owl')))) === 'BOT_NAME_TAKEN');
    t.ok('自分の名前のままの置き換えは通る', (await code(() => store.put(bot('b_1', 'Owl', { persona: '変えた' })))) === null && store.get('b_1').persona === '変えた');
    t.ok('update で別の bot の名前にはできない', (await code(() => store.update('b_1', (b) => ({ ...b, name: 'fox' })))) === 'BOT_NAME_TAKEN' && store.get('b_1').name === 'Owl');
    t.ok('nameKey は NFKC・小文字', nameKey(' ＯＷＬ ') === 'owl');

    // ---- 名前・アイコン・人格の検査
    t.ok('名前: 空・前後の空白・空白を含む・@ や句読点・長すぎる・予約名を断る',
      ['', ' a', 'a b', 'a@b', 'a,b', 'a。', 'あ'.repeat(33), 'you', 'あなた', 'YOU', 'here', 'everyone', 'ＨＥＲＥ'].every((n) => nameProblem(n) !== null));
    t.ok('名前: 普通の名前・日本語・絵文字を含まない記号は通る', ['Owl', 'ふくろう', 'bot-1', 'レビュアー_2'].every((n) => nameProblem(n) === null));
    t.ok('アイコン: 未設定または絵文字 1 つ', iconProblem('🦉') === null && iconProblem('') === null && iconProblem('🦉🦊') !== null && iconProblem('a') !== null);
    t.ok('色: 1〜8 の整数', colorProblem(1) === null && colorProblem(8) === null && colorProblem(0) !== null && colorProblem(9) !== null && colorProblem(1.5) !== null);
    t.ok('人格: 上限を超えると断る', personaProblem('あ'.repeat(PERSONA_MAX_CHARS)) === null && personaProblem('あ'.repeat(PERSONA_MAX_CHARS + 1)) !== null);

    // ---- update は直列化の中で現在の値を読む
    await store.update('b_2', (b) => ({ ...b, persona: 'a' }));
    await Promise.all([1, 2, 3, 4, 5].map((n) => store.update('b_2', (b) => ({ ...b, persona: `${b.persona}${n}`, updatedAt: b.updatedAt + 1 }))));
    t.ok('同時の update が互いを巻き戻さない（5 回とも反映）', store.get('b_2').persona === 'a12345' && store.get('b_2').updatedAt === 6, store.get('b_2').persona);
    t.ok('update は id を変えられない', (await code(() => store.update('b_2', (b) => ({ ...b, id: 'b_9' })))) === 'BOT_INVALID');
    t.ok('無い bot の update は BOT_NOT_FOUND', (await code(() => store.update('b_nope', (b) => b))) === 'BOT_NOT_FOUND');

    // ---- 同時の作成: 同じ名前は 1 つだけ
    const race = await Promise.all(['Hawk', 'hawk', 'ＨＡＷＫ'].map((n, i) => code(() => store.put(bot(`b_h${i}`, n)))));
    t.ok('同じ名前の同時の作成は 1 つだけ通る', race.filter((r) => r === null).length === 1 && race.filter((r) => r === 'BOT_NAME_TAKEN').length === 2, race.join());

    await store.update('b_1', (b) => ({ ...b, icon: '' }));
    await store.update('b_2', (b) => ({ ...b, icon: '🤖' }));

    // ---- 読み直し（再起動）
    const again = await open(dir);
    await again.load();
    t.ok('読み直しても同じ', again.list().length === store.list().length && again.get('b_2').persona === 'a12345');

    t.ok('再起動後も未設定と既存の明示的なロボットを区別して保つ', again.get('b_1').icon === '' && again.get('b_2').icon === '🤖');

    // ---- 削除
    await again.remove('b_1', () => []);
    t.ok('remove で消え、無ければ BOT_NOT_FOUND', again.get('b_1') === null && (await code(() => again.remove('b_1', () => []))) === 'BOT_NOT_FOUND');
    t.ok('消した名前は使い回せる', (await code(() => again.put(bot('b_9', 'Owl')))) === null);

    // ---- このホストに残す物
    const plain = await fresh(path.join(dir, 'plain'));
    await plain.load();
    await plain.put(bot('b_plain', 'Agent', { plain: true }));
    await plain.put(bot('b_i', 'Icon', { iconImage: '/i.png' }));
    const local = JSON.parse(await fs.readFile(plain.file, 'utf8'));
    t.ok('組み込みの bot と顔の画像は、このホストのファイルに入る', local.version === 1 && local.plain[0].id === 'b_plain' && local.bots.b_i.iconImage === '/i.png' && plain.get('b_i').iconImage === '/i.png');
    await plain.update('b_i', (b) => ({ ...b, iconImage: '' }));
    t.ok('顔の画像を外すと、このホストの行も消える', plain.get('b_i').iconImage === '' && !('b_i' in JSON.parse(await fs.readFile(plain.file, 'utf8')).bots));

    // ---- 読めないファイルは上書きしない
    const write = async (name_, file, text) => { const at = path.join(dir, name_); await fs.mkdir(at, { recursive: true }); await fs.writeFile(path.join(at, file), text); return at; };
    for (const file of ['bots.host.json', 'bots.json']) {
      const brokenDir = await write(`broken-${file}`, file, '{ not json');
      const broken = await fresh(brokenDir);
      t.ok(`${file}: 壊れた JSON は BOTS_CORRUPT で止まる`, (await code(() => broken.load())) === 'BOTS_CORRUPT' && broken.problem?.code === 'BOTS_CORRUPT');
      t.ok(`${file}: 止まっている間は書かない`, (await code(() => broken.put(bot('b_1', 'Owl')))) === 'BOTS_CORRUPT' && (await code(() => broken.put(bot('b_p', 'Agent', { plain: true })))) === 'BOTS_CORRUPT'
        && (await fs.readFile(path.join(brokenDir, file), 'utf8')) === '{ not json');
      const future = await fresh(await write(`future-${file}`, file, JSON.stringify({ version: 2, bots: [] })));
      t.ok(`${file}: 知らない版は BOTS_UNSUPPORTED_VERSION で止まる`, (await code(() => future.load())) === 'BOTS_UNSUPPORTED_VERSION');
    }
    // S-7: 一時的に読めない（ENOENT 以外の読み取りの失敗）だけで 0 件と見なして、次の保存で消さない。
    // ファイルの位置にフォルダーがある → EISDIR（読み取りの失敗の代わり。ウイルス対策の EBUSY・EACCES の再現は難しい）
    const unreadable = path.join(dir, 'unreadable');
    await fs.mkdir(path.join(unreadable, 'bots.host.json'), { recursive: true });
    const { createBotService } = await import('../../core/bots/service.mjs');
    const svc = createBotService({ dataDir: unreadable, places: await testPlaces(), hostId: () => 'h1' });
    await svc.start();
    t.ok('S-7: bots サービスは起動で読めなくても落ちず、problem を出し、作成を断る', svc.problem?.code === 'BOTS_UNREADABLE'
      && await svc.create({ name: 'Owl', backend: 'fake' }).then(() => false, (e) => e.code === 'BOTS_UNREADABLE') && (await fs.stat(path.join(unreadable, 'bots.host.json'))).isDirectory());

    // ---- 保存に失敗したら巻き戻す
    const blocker = path.join(dir, 'blocker');
    const failing = await fresh(blocker);
    await failing.load();
    await fs.writeFile(blocker, 'x');
    t.ok('保存できなければ追加は巻き戻る', (await code(() => failing.put(bot('b_p', 'Agent', { plain: true })))) !== null && failing.list().length === 0);
    await fs.unlink(blocker);
    t.ok('置き場が戻れば次の操作は通る', (await code(() => failing.put(bot('b_p', 'Agent', { plain: true })))) === null && failing.list().length === 1);

    // ---- 前の形のファイル（readOld）
    const oldBots = async (name_, bots, files = {}) => {
      const at = await write(name_, 'bots.json', JSON.stringify({ version: 1, bots }));
      for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(at, file), text);
      return at;
    };
    const dataOf = async (at, options = {}) => Object.fromEntries((await readOld(at, { hostId: 'h1', ...options })).filter((w) => w.kind === 'bot').map((w) => [w.id, w.data]));
    const legacy = await dataOf(await oldBots('legacy', [
      bot('b_late', 'Late', { createdAt: 20, updatedAt: 20 }), bot('b_early', 'Early', { createdAt: 10, updatedAt: 10 }), bot('b_plain', 'Agent', { createdAt: 5, updatedAt: 5, plain: true })]));
    t.ok('色の無い前の版の bot は createdAt 順に 1・2。組み込みの bot は入らない', legacy.b_early.color === 1 && legacy.b_late.color === 2 && !legacy.b_plain);
    const logged = [];
    const origError = console.error;
    console.error = (...a) => { logged.push(a.join(' ')); };
    try { await dataOf(await oldBots('drop', [bot('b_ok', 'Ok'), { name: 'id が無い' }, { id: 'b_noname' }])); } finally { console.error = origError; }
    t.ok('S-7: id か name が無い行は移さないので、捨てた件数をログへ出す', logged.some((l) => /2 row\(s\)/.test(l)), logged.join('\n'));
    const rows = [bot('b_a', 'Aa'), bot('b_b', 'Bb', { memory: { autoLearn: false, paused: false, at: '05:00', backend: '', since: 0 } })];
    const prefs = { memoryAutoLearn: true, memoryLearnAt: '03:30', memoryLearnBackend: 'claude', memoryLearnFrom: 99 };
    const seeded = await dataOf(await oldBots('seed', rows), { prefs });
    t.ok('memory を持たない bot にだけ、全体の設定を写す', JSON.stringify(seeded.b_a.memory) === JSON.stringify({ autoLearn: true, paused: false, at: '03:30', backend: 'claude', since: 99 }) && seeded.b_b.memory.at === '05:00' && !seeded.b_b.memory.autoLearn);
    const marked = await dataOf(await oldBots('marked', rows, { 'bots.memory-seeded': '{}' }), { prefs });
    t.ok('1 度写した後に memory の消えた bot は、止めたまま', marked.b_a.memory.autoLearn === false && marked.b_a.memory.since === 0);
    const teams = [bot('b_p', 'Personal'), bot('b_t', 'Team', { workspaceId: 'tenant-a' }), bot('b_o', 'Old')];
    const teamDir = await oldBots('teams', teams, { 'bots.workspaces.json': JSON.stringify({ version: 1, bots: { b_t: 'tenant-a', b_o: 'tenant-a' } }) });
    t.ok('組織の bot は、行か控えのワークスペースに分ける', Object.keys(await dataOf(teamDir)).join() === 'b_p' && Object.keys(await dataOf(teamDir, { workspaceId: 'tenant-a' })).join() === 'b_t,b_o');
    const lost = await oldBots('lost', teams, { 'bots.workspaces.json': '{ broken' });
    const lostStore = await fresh(lost);
    t.ok('控えが読めなければ、組織の bot を個人の bot として移さない。起動は止めない', (await code(() => readOld(lost, { hostId: 'h1' }))) === 'BOTS_UNREADABLE' && (await code(() => lostStore.load())) === null);

    // ---- 整え方（古い・足りない欄・知らない欄）
    t.ok('id か name が無い行は捨てる', normalizeBot({ name: 'x' }) === null && normalizeBot({ id: 'b' }) === null && normalizeBot(null) === null);
    const n = normalizeBot({ id: 'b_x', name: 'X', extra: 1, sendTargets: ['s'], sendTargetSources: { s: 'shown' }, folders: [{ path: '/a' }, '/a/', { path: '/b', access: 'ro' }] }, 5);
    t.ok('足りない欄は既定・知らない欄は捨てる・sendToOthers の既定は true', n.icon === '' && n.persona === '' && n.sendToOthers === true && n.createdAt === 5 && !('extra' in n) && !('dmSessionId' in normalizeBot({ id: 'b_x', name: 'X', dmSessionId: 's_old' })));
    t.ok('保存済みの宛先一覧と追加経緯は読み込み時に無視する', !('sendTargets' in n) && !('sendTargetSources' in n));
    t.ok('sendToOthers: false は保たれる', normalizeBot({ id: 'b', name: 'n', sendToOthers: false }).sendToOthers === false);
    t.ok('bot のアカウント: 無い・文字列でない古い行は \'\'（ログイン中）、id は保たれる',
      n.account === '' && normalizeBot({ id: 'b', name: 'n', account: 7 }).account === '' && normalizeBot({ id: 'b', name: 'n', account: 'acc-oz' }).account === 'acc-oz');
    t.ok('bot の互換の接続先: 無い・文字列でない古い行は \'\'（公式）、id は保たれる（bots.json の版は上げない）',
      n.endpoint === '' && normalizeBot({ id: 'b', name: 'n', endpoint: 7 }).endpoint === '' && normalizeBot({ id: 'b', name: 'n', endpoint: 'ep-1' }).endpoint === 'ep-1');
    const folders = normalizeFolders(['/a', '/a/', { path: '/b', access: 'ro' }, { path: '' }, { path: '/c', access: 'zzz' }, 5]);
    t.ok('フォルダー: 重複（末尾の区切り）は先を残し、access は rw か ro（既定 rw）', folders.map((f) => `${f.path}:${f.access}`).join() === '/a:rw,/b:ro,/c:rw', folders.map((f) => f.path).join());
    t.ok('フォルダーは 20 まで', normalizeFolders(Array.from({ length: 30 }, (_, i) => `/f${i}`)).length === 20);

    // ---- 記憶の自動整理の設定（bot ごと）
    t.ok('memory が無い行は止めたまま・02:00・backend なし・since 0', JSON.stringify(n.memory) === JSON.stringify({ autoLearn: false, paused: false, at: '02:00', backend: '', since: 0 }), JSON.stringify(n.memory));
    const mem = normalizeBot({ id: 'b', name: 'n', memory: { autoLearn: true, paused: true, at: '03:30', backend: 'codex', since: 1234 } }).memory;
    t.ok('memory は保たれる（時刻は HH:MM・since は正の数）', mem.autoLearn && mem.paused && mem.at === '03:30' && mem.backend === 'codex' && mem.since === 1234);
    const badMem = normalizeBot({ id: 'b', name: 'n', memory: { autoLearn: 'yes', at: '25:99', since: -1 } }).memory;
    t.ok('真偽値でないものは止めたまま・読めない時刻は 02:00・負の since は 0', !badMem.autoLearn && badMem.at === '02:00' && badMem.since === 0);
    t.ok('normalizeBot は workspaceId を残す（空・文字列でないものは持たない＝個人）', normalizeBot({ id: 'b', name: 'n', workspaceId: 'tenant-a' }).workspaceId === 'tenant-a'
      && !('workspaceId' in normalizeBot({ id: 'b', name: 'n', workspaceId: '' })) && !('workspaceId' in normalizeBot({ id: 'b', name: 'n', workspaceId: 7 })) && !('workspaceId' in normalizeBot({ id: 'b', name: 'n' })));
    const wsStore = await open(path.join(dir, 'ws'), { store: memoryStore(), workspaces: [null, 'tenant-a'] });
    await wsStore.put(bot('b_p', 'Personal'));
    await wsStore.put(bot('b_t', 'Team', { workspaceId: 'tenant-a' }));
    t.ok('bot はそのワークスペースの正本に入り、一覧はまとめて出る', wsStore.get('b_t').workspaceId === 'tenant-a' && wsStore.get('b_p').workspaceId === undefined && wsStore.list().length === 2);
    t.ok('名前はワークスペースをまたいでも一意', (await code(() => wsStore.put(bot('b_x', 'team')))) === 'BOT_NAME_TAKEN');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
