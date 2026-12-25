// bot の定義の保存（core/bots/store.mjs。bots.json）: 追加・更新・削除・名前の一意（NFKC・大小）・予約名・読めない版は上書きしない・
// 同時の書き込みの直列化・保存に失敗したら巻き戻す・フォルダーの整え方。docs/specs/host.md
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createBotStore, normalizeBot, normalizeFolders, nameProblem, iconProblem, colorProblem, personaProblem, nameKey, BotStoreError, PERSONA_MAX_CHARS } from '../../core/bots/store.mjs';

export const name = 'bots-store';
export const title = 'bot の定義の保存: 名前の一意・予約名・読めない bots.json は上書きしない・同時の作成の直列化・保存失敗の巻き戻し';

const bot = (id, name, extra = {}) => ({ id, name, icon: '🦉', persona: '', backend: 'fake', model: '', effort: '', mode: 'default', folders: [], sendToOthers: true,
  dmChannelId: '', createdAt: 1, updatedAt: 1, ...extra });
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e instanceof BotStoreError ? e.code : `other:${e?.message}`; } };

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bots-store-'));
  try {
    const file = path.join(dir, 'bots.json');
    const store = createBotStore({ file });
    await store.load();
    t.ok('無ければ空で始まる', store.list().length === 0 && store.problem === null);

    // ---- 追加・取得
    await store.put(bot('b_1', 'Owl', { persona: 'のんびり' }));
    await store.put(bot('b_2', 'Fox'));
    t.ok('追加した bot を list・get・byName で引ける', store.list().length === 2 && store.get('b_1')?.persona === 'のんびり' && store.byName('Fox')?.id === 'b_2');
    t.ok('get は写し（書き換えても保存側は変わらない）', (() => { const b = store.get('b_1'); b.name = 'X'; return store.get('b_1').name === 'Owl'; })());
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    t.ok('bots.json は { version: 1, bots }', saved.version === 1 && saved.bots.length === 2);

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
    const again = createBotStore({ file });
    await again.load();
    t.ok('読み直しても同じ', again.list().length === store.list().length && again.get('b_2').persona === 'a12345');

    t.ok('再起動後も未設定と既存の明示的なロボットを区別して保つ', again.get('b_1').icon === '' && again.get('b_2').icon === '🤖');

    // ---- 削除
    t.ok('remove は消した bot を返し、無ければ null', (await again.remove('b_1'))?.id === 'b_1' && (await again.remove('b_1')) === null && again.get('b_1') === null);
    t.ok('消した名前は使い回せる', (await code(() => again.put(bot('b_9', 'Owl')))) === null);

    // ---- 前の版（色を持たない）の bot は、作った順の色を読み込みで補う。次の保存で残り、消しても既存の色はずれない
    const legacyFile = path.join(dir, 'legacy', 'bots.json');
    await fs.mkdir(path.dirname(legacyFile), { recursive: true });
    await fs.writeFile(legacyFile, JSON.stringify({ version: 1, bots: [
      bot('b_late', 'Late', { createdAt: 20, updatedAt: 20 }), bot('b_early', 'Early', { createdAt: 10, updatedAt: 10 }), bot('b_plain', 'Agent', { createdAt: 5, updatedAt: 5, plain: true })] }));
    const legacy = createBotStore({ file: legacyFile });
    await legacy.load();
    t.ok('色の無い前の版の bot は createdAt 順に 1・2（plain は付けない）', legacy.get('b_early').color === 1 && legacy.get('b_late').color === 2 && legacy.get('b_plain').color === null);
    await legacy.update('b_early', (b) => ({ ...b, persona: '色を残す' }));
    const legacySaved = JSON.parse(await fs.readFile(legacyFile, 'utf8'));
    t.ok('補った色は次の保存で bots.json に残る', legacySaved.bots.find((b) => b.id === 'b_early')?.color === 1 && legacySaved.bots.find((b) => b.id === 'b_late')?.color === 2);

    // ---- 読めない bots.json は上書きしない
    const brokenFile = path.join(dir, 'broken', 'bots.json');
    await fs.mkdir(path.dirname(brokenFile), { recursive: true });
    await fs.writeFile(brokenFile, '{ not json');
    const broken = createBotStore({ file: brokenFile });
    t.ok('壊れた JSON は BOTS_CORRUPT で止まる', (await code(() => broken.load())) === 'BOTS_CORRUPT' && broken.problem?.code === 'BOTS_CORRUPT');
    t.ok('止まっている間は書かない（put・update・remove）', (await code(() => broken.put(bot('b_1', 'Owl')))) === 'BOTS_CORRUPT'
      && (await code(() => broken.update('b_1', (b) => b))) === 'BOTS_CORRUPT' && (await code(() => broken.remove('b_1'))) === 'BOTS_CORRUPT');
    t.ok('壊れたファイルはそのまま残る', (await fs.readFile(brokenFile, 'utf8')) === '{ not json');
    const futureFile = path.join(dir, 'future', 'bots.json');
    await fs.mkdir(path.dirname(futureFile), { recursive: true });
    await fs.writeFile(futureFile, JSON.stringify({ version: 2, bots: [] }));
    const future = createBotStore({ file: futureFile });
    t.ok('知らない版は BOTS_UNSUPPORTED_VERSION で止まり、上書きしない', (await code(() => future.load())) === 'BOTS_UNSUPPORTED_VERSION'
      && (await code(() => future.put(bot('b_1', 'Owl')))) === 'BOTS_UNSUPPORTED_VERSION' && JSON.parse(await fs.readFile(futureFile, 'utf8')).version === 2);

    // ---- S-7: 一時的に読めない（ENOENT 以外の読み取りの失敗）だけで「bot が 0 件」と見なして、次の保存で消さない
    const unreadableFile = path.join(dir, 'unreadable', 'bots.json');
    await fs.mkdir(unreadableFile, { recursive: true });   // ファイルの位置にフォルダーがある → EISDIR（読み取りの失敗の代わり。ウイルス対策の EBUSY・EACCES の再現は難しい）
    const unreadable = createBotStore({ file: unreadableFile });
    t.ok('S-7: ENOENT 以外の読み取りの失敗は BOTS_UNREADABLE で止まる（broken が立つ）', (await code(() => unreadable.load())) === 'BOTS_UNREADABLE' && unreadable.problem?.code === 'BOTS_UNREADABLE');
    t.ok('S-7: 止まっている間は書かない。bots.json の位置のものはそのまま', (await code(() => unreadable.put(bot('b_1', 'Owl')))) === 'BOTS_UNREADABLE'
      && (await code(() => unreadable.update('b_1', (b) => b))) === 'BOTS_UNREADABLE' && (await fs.stat(unreadableFile)).isDirectory());
    const hasBots = path.join(dir, 'hasbots');
    await fs.mkdir(path.join(hasBots, 'bots.json'), { recursive: true });
    const { createBotService } = await import('../../core/bots/service.mjs');
    const svc = createBotService({ dataDir: hasBots });
    await svc.start();
    t.ok('S-7: bots サービスは起動で読めなくても落ちず、problem を出し、bots.create は bots.json を上書きしない', svc.problem?.code === 'BOTS_UNREADABLE'
      && await svc.create({ name: 'Owl', backend: 'fake' }).then(() => false, (e) => e.code === 'BOTS_UNREADABLE') && (await fs.stat(path.join(hasBots, 'bots.json'))).isDirectory());
    const dropFile = path.join(dir, 'drop', 'bots.json');
    await fs.mkdir(path.dirname(dropFile), { recursive: true });
    await fs.writeFile(dropFile, JSON.stringify({ version: 1, bots: [bot('b_ok', 'Ok'), { name: 'id が無い' }, { id: 'b_noname' }] }));
    const logged = [];
    const origError = console.error;
    console.error = (...a) => { logged.push(a.join(' ')); };
    try { await createBotStore({ file: dropFile }).load(); } finally { console.error = origError; }
    t.ok('S-7: id か name が無い行は読み込まれない（次の保存で消える）ので、捨てた件数をログへ出す', logged.some((l) => /2 row\(s\)/.test(l)), logged.join('\n'));

    // 親がファイルのとき、Linux は ENOTDIR、Windows は ENOENT を返す。
    const blockedParent = path.join(dir, 'blocked-parent');
    await fs.writeFile(blockedParent, 'x');
    const blockedPath = path.join(blockedParent, 'bots.json');
    const readError = await fs.readFile(blockedPath).then(() => null, (e) => e.code);
    const blocked = createBotStore({ file: blockedPath });
    const loadError = await code(() => blocked.load());
    t.ok('親がファイルで ENOTDIR なら broken を立て、上書きしない', readError === 'ENOENT' ? loadError === null
      : readError === 'ENOTDIR' && loadError === 'BOTS_UNREADABLE' && blocked.problem?.code === 'BOTS_UNREADABLE'
        && (await code(() => blocked.put(bot('b_1', 'Owl')))) === 'BOTS_UNREADABLE' && (await fs.readFile(blockedParent, 'utf8')) === 'x', String(readError));

    // ---- 読み込み後に置き場が使えなくなって保存に失敗したら巻き戻す
    const blocker = path.join(dir, 'blocker');
    await fs.mkdir(blocker);
    const failing = createBotStore({ file: path.join(blocker, 'bots.json') });
    await failing.load();
    await fs.rmdir(blocker);
    await fs.writeFile(blocker, 'x');
    const failure = await code(() => failing.put(bot('b_1', 'Owl')));
    t.ok('保存できなければ追加は巻き戻る', failure !== null && failing.list().length === 0, String(failure));
    await fs.unlink(blocker);
    await fs.mkdir(blocker);
    t.ok('置き場が戻れば次の操作は通る', (await code(() => failing.put(bot('b_1', 'Owl')))) === null && failing.list().length === 1);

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

    // ---- 記憶の自動整理の設定（bot ごと）。前の版の bot へは、全体の設定を 1 回だけ写す
    t.ok('memory が無い行は止めたまま・02:00・backend なし・since 0', JSON.stringify(n.memory) === JSON.stringify({ autoLearn: false, paused: false, at: '02:00', backend: '', since: 0 }), JSON.stringify(n.memory));
    const mem = normalizeBot({ id: 'b', name: 'n', memory: { autoLearn: true, paused: true, at: '03:30', backend: 'codex', since: 1234 } }).memory;
    t.ok('memory は保たれる（時刻は HH:MM・since は正の数）', mem.autoLearn && mem.paused && mem.at === '03:30' && mem.backend === 'codex' && mem.since === 1234);
    const badMem = normalizeBot({ id: 'b', name: 'n', memory: { autoLearn: 'yes', at: '25:99', since: -1 } }).memory;
    t.ok('真偽値でないものは止めたまま・読めない時刻は 02:00・負の since は 0', !badMem.autoLearn && badMem.at === '02:00' && badMem.since === 0);
    const seedFile = path.join(dir, 'seed-bots.json');
    await fs.writeFile(seedFile, JSON.stringify({ version: 1, bots: [bot('b_a', 'Aa'), bot('b_b', 'Bb', { memory: { autoLearn: false, paused: false, at: '05:00', backend: '', since: 0 } }), bot('b_c', 'Cc')] }));
    const seeding = createBotStore({ file: seedFile });
    await seeding.load();
    t.ok('読んだだけでは memory を書き足さない（行のまま）', JSON.parse(await fs.readFile(seedFile, 'utf8')).bots.every((b) => b.id === 'b_b' || !('memory' in b)));
    const seeded = await seeding.seedMemory({ autoLearn: true, paused: false, at: '03:30', backend: 'claude', since: 99 });
    t.ok('memory を持たない bot にだけ全体の設定を写す（持つ bot は上書きしない）', seeded === 2 && seeding.get('b_a').memory.autoLearn === true && seeding.get('b_a').memory.at === '03:30' && seeding.get('b_a').memory.since === 99
      && seeding.get('b_c').memory.backend === 'claude' && seeding.get('b_b').memory.at === '05:00' && seeding.get('b_b').memory.autoLearn === false);
    t.ok('写した内容は bots.json に残り、2 回目は何も写さない', (await seeding.seedMemory({ autoLearn: true, at: '09:00' })) === 0
      && JSON.parse(await fs.readFile(seedFile, 'utf8')).bots.find((b) => b.id === 'b_a').memory.at === '03:30');
    const reread = createBotStore({ file: seedFile });
    await reread.load();
    t.ok('読み直しても対象にならない（もう memory を持つ）', (await reread.seedMemory({ autoLearn: true, at: '09:00' })) === 0 && reread.get('b_c').memory.at === '03:30');
    // 前の版が bots.json を書き直して memory を落としても、写し終えた印は bots.json の外に残る。全体の設定（まだ ON）を再び写して、止めた bot を ON に戻さない
    const rewritten = JSON.parse(await fs.readFile(seedFile, 'utf8'));
    for (const b of rewritten.bots) delete b.memory;
    await fs.writeFile(seedFile, JSON.stringify(rewritten));
    const back = createBotStore({ file: seedFile });
    await back.load();
    t.ok('旧版が memory を落とした行は、印のあとは止めたまま入れる（全体の設定の ON を再び写さない）',
      (await back.seedMemory({ autoLearn: true, paused: false, at: '09:00', backend: 'claude', since: 7 })) === 0
      && back.list().every((b) => b.memory.autoLearn === false && b.memory.since === 0)
      && JSON.parse(await fs.readFile(seedFile, 'utf8')).bots.every((b) => b.memory?.autoLearn === false));
    // 全体の設定を読めなかった（null）ときは写さず、印も付けない。読めた次の起動でやり直す
    const noPrefsDir = path.join(dir, 'fail');
    await fs.mkdir(noPrefsDir, { recursive: true });
    const noPrefsFile = path.join(noPrefsDir, 'bots.json');
    await fs.writeFile(noPrefsFile, JSON.stringify({ version: 1, bots: [bot('b_f', 'Ff')] }));
    const noPrefsStore = createBotStore({ file: noPrefsFile });
    await noPrefsStore.load();
    t.ok('全体の設定を読めなかった起動は何も写さず、印も付けない', (await noPrefsStore.seedMemory(null)) === 0
      && !(await fs.access(path.join(noPrefsDir, 'bots.memory-seeded')).then(() => true, () => false)) && !('memory' in JSON.parse(await fs.readFile(noPrefsFile, 'utf8')).bots[0]));
    const retried = createBotStore({ file: noPrefsFile });
    await retried.load();
    t.ok('次の起動で読めれば、そのとき 1 回だけ写して印を付ける', (await retried.seedMemory({ autoLearn: true, at: '04:00' })) === 1 && retried.get('b_f').memory.autoLearn === true
      && await fs.access(path.join(noPrefsDir, 'bots.memory-seeded')).then(() => true, () => false));

    // ---- bot のワークスペース: 行と bots.workspaces.json の控えの両方に持ち、旧版が書き直して消えても控えから戻す
    t.ok('normalizeBot は workspaceId を残す（空・文字列でないものは持たない＝個人）', normalizeBot({ id: 'b', name: 'n', workspaceId: 'tenant-a' }).workspaceId === 'tenant-a'
      && !('workspaceId' in normalizeBot({ id: 'b', name: 'n', workspaceId: '' })) && !('workspaceId' in normalizeBot({ id: 'b', name: 'n', workspaceId: 7 })) && !('workspaceId' in normalizeBot({ id: 'b', name: 'n' })));
    const wsDir = path.join(dir, 'ws');
    await fs.mkdir(wsDir, { recursive: true });
    const wsFile = path.join(wsDir, 'bots.json');
    const sideFile = path.join(wsDir, 'bots.workspaces.json');
    const exists = (p) => fs.access(p).then(() => true, () => false);
    const wsStore = createBotStore({ file: wsFile });
    await wsStore.load();
    await wsStore.put(bot('b_p', 'Personal'));
    t.ok('どの bot もチームに属さなければ控えは作らない', !(await exists(sideFile)));
    await wsStore.put(bot('b_t', 'Team', { workspaceId: 'tenant-a' }));
    const sideData = JSON.parse(await fs.readFile(sideFile, 'utf8'));
    t.ok('チームの bot は bots.json の行と控えの両方に workspaceId が残る', JSON.parse(await fs.readFile(wsFile, 'utf8')).bots.find((b) => b.id === 'b_t').workspaceId === 'tenant-a'
      && sideData.version === 1 && JSON.stringify(sideData.bots) === JSON.stringify({ b_t: 'tenant-a' }) && wsStore.get('b_p').workspaceId === undefined);
    // 旧版（normalizeBot が workspaceId を知らない）が bots.json を書き直した形: 行から workspaceId が消え、控えは残る
    const oldRewrite = JSON.parse(await fs.readFile(wsFile, 'utf8'));
    for (const b of oldRewrite.bots) delete b.workspaceId;
    await fs.writeFile(wsFile, JSON.stringify(oldRewrite));
    const afterOld = createBotStore({ file: wsFile });
    await afterOld.load();
    t.ok('旧版が書き直して行から消えた workspaceId を、控えから戻す（個人の bot は個人のまま）', afterOld.get('b_t').workspaceId === 'tenant-a' && afterOld.get('b_p').workspaceId === undefined);
    await afterOld.put({ ...afterOld.get('b_p'), persona: '更新' });
    t.ok('次の保存で bots.json の行にも書き戻す', JSON.parse(await fs.readFile(wsFile, 'utf8')).bots.find((b) => b.id === 'b_t').workspaceId === 'tenant-a');
    await afterOld.remove('b_t');
    t.ok('チームの bot を消すと控えも消える（残る bot がすべて個人なら控えのファイルごと）', !(await exists(sideFile)));
    await afterOld.put(bot('b_t2', 'Team2', { workspaceId: 'tenant-b' }));
    await fs.writeFile(sideFile, '{ broken');
    const rewritten2 = JSON.parse(await fs.readFile(wsFile, 'utf8'));
    for (const b of rewritten2.bots) delete b.workspaceId;
    await fs.writeFile(wsFile, JSON.stringify(rewritten2));
    const brokenSide = createBotStore({ file: wsFile });
    await brokenSide.load();
    t.ok('控えが読めなければ戻さない（個人のまま。起動は止めない）', brokenSide.problem === null && brokenSide.get('b_t2').workspaceId === undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
