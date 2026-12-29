// データ置き場の形式番号の扱い（core/data-schema.mjs・core/schema-migration.mjs）。
// 最低の対応版（MIN_SUPPORTED）より前の形式は移行せず、「その版を一度入れてから更新して」と案内して起動を止める（データには触れない）。
// 最低の対応版の形式（6）は今の形式まで上がる。新しい版の形式は開かない。形式が今の番号でも、DB が使えなければ止める。
// 更新前の控え（backup-schema*）は最新の 1 つだけ残して消す。変換した起動では消さない
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ensureDataSchema, ensureDataSchemaSync, openData, DATA_SCHEMA, FILES_SCHEMA, MIN_SUPPORTED } from '../../core/data-schema.mjs';
import { createSchemaBackup, pruneSchemaBackups } from '../../core/schema-migration.mjs';
import { LOCK_DB_FILE } from '../../core/data-lock.mjs';
import { dbPath, loadSqlite, openRaw, sessionTable } from '../../core/db.mjs';
import { firstRun } from '../../core/place/first-run.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { startServer } from '../lib/server.mjs';
import { oldHome } from '../lib/old-home.mjs';

export const name = 'schema-migration';
export const title = 'データ置き場の形式番号: 最低の対応版より前は止める（データに触れない）・最低の対応版の形式は今の形式へ上がる・新しい形式は開かない・DB が使えなければ止める・更新前の控えは最新の 1 つだけ残す';

const read = file => fs.readFile(file, 'utf8').catch(() => null);
const schemaOf = async dir => JSON.parse(await read(path.join(dir, 'data-schema.json')))?.schema;
const names = async dir => (await fs.readdir(dir)).filter(n => !n.startsWith('pleiad.lock')).sort().join();

const DM = 'c_dmowl001';
const BOT = 'b_owl00001';
const ROOT_POST = 'p_000000001aaaaa';
const post = (id, text, author) => ({ op: 'post', post: { id, channelId: DM, threadId: null, author, text, mentions: [], at: 100, reactions: {}, proxy: null } });
const carOf = dir => {
  const db = openRaw(dbPath(dir), { readOnly: true });
  try { return sessionTable(db).loadAll().s_dm?.bot ?? null; } finally { db.close(); }
};
const writeDm = async (dir, schema) => {
  const gathered = schema >= 10;
  const ops = [post(ROOT_POST, '移行前の話', { kind: 'human' }), post('p_000000002aaaaa', '移行前の返事', { kind: 'bot', botId: BOT })];
  if (gathered) ops.push({ op: 'gather', id: ROOT_POST, to: BOT });
  await fs.writeFile(path.join(dir, 'channels', `${DM}.jsonl`), ops.map(op => `${JSON.stringify(op)}\n`).join(''));
  await fs.writeFile(path.join(dir, 'channels', 'inbox.json'), JSON.stringify({ version: 1, items: [] }));
  const botsFile = path.join(dir, 'bots.json');
  const bots = JSON.parse(await fs.readFile(botsFile, 'utf8'));
  for (const bot of bots.bots) if (bot.id === BOT) Object.assign(bot, { dmChannelId: DM, dmSessionId: 's_dm' });
  await fs.writeFile(botsFile, JSON.stringify(bots));
  const db = openRaw(dbPath(dir));
  try {
    sessionTable(db).writeAll('s_dm', { title: 's_dm', bot: { botId: BOT, kind: gathered ? 'thread' : 'dm', channelId: DM, threadId: gathered ? ROOT_POST : null, delivered: [], postCursor: null } });
  } finally { db.close(); }
};
export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-schema-migration-'));
  const tmp = async label => { const dir = path.join(root, label); await fs.mkdir(dir, { recursive: true }); return dir; };
  try {
    t.ok('最低の対応版は 0.48.0（形式 6）。今の形式はそれより新しい', MIN_SUPPORTED.version === '0.48.0' && MIN_SUPPORTED.dataSchema === 6 && DATA_SCHEMA > MIN_SUPPORTED.dataSchema);

    // ---- 新しい置き場
    {
      const dir = await tmp('fresh');
      t.ok('新しい置き場は移行せず、今の形式番号を書き、DB を作る', (await ensureDataSchema(dir)) === null && (await schemaOf(dir)) === DATA_SCHEMA && !!(await read(dbPath(dir))));
      t.ok('2 回目の起動も何もしない', (await ensureDataSchema(dir)) === null && (await schemaOf(dir)) === DATA_SCHEMA);
    }

    // ---- 最低の対応版より前: 起動を止める。データには 1 バイトも触れない
    {
      for (const old of [1, 2, 3, 4, 5]) {
        const dir = await tmp(`too-old-${old}`);
        await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":${old}}\n`);
        await fs.writeFile(path.join(dir, 'sessions.json'), '{"keep":{"title":"x"}}');
        const error = await ensureDataSchema(dir).then(() => null, e => e);
        t.ok(`形式 ${old}（最低の対応版より前）は起動を止め、入れる版（${MIN_SUPPORTED.version}）を案内する`, /この保存データは Pleiad 0\.48\.0 より前の版/.test(error?.message ?? '') && /Pleiad 0\.48\.0 を一度インストール/.test(error.message), error?.message);
        t.ok(`形式 ${old}: データには触れない（元の JSON・形式番号はそのまま、DB も写しも作らない）`, (await read(path.join(dir, 'sessions.json'))) === '{"keep":{"title":"x"}}'
          && (await schemaOf(dir)) === old && (await names(dir)) === 'data-schema.json,sessions.json');
      }
      // 形式番号の無い導入前の置き場（記録ごとの JSON だけがある）も同じ
      const legacy = await tmp('no-schema-file');
      await fs.writeFile(path.join(legacy, 'sessions.json'), '{"keep":{"title":"x"}}');
      const error = await ensureDataSchema(legacy).then(() => null, e => e);
      t.ok('形式番号が無く、記録ごとの JSON だけがある置き場（導入前の版）も止める。データには触れない', /Pleiad 0\.48\.0 より前の版/.test(error?.message ?? '') && (await names(legacy)) === 'sessions.json');
      // 起動の入口（openData）も同じ。書き込みの前に止まる
      const opened = (() => { try { openData(legacy); return null; } catch (e) { return e; } })();
      t.ok('openData も同じ（どのモジュールが最初に触っても、書き込みの前に止まる）', /Pleiad 0\.48\.0 より前の版/.test(opened?.message ?? '') && (await names(legacy)) === 'sessions.json');
      const sync = (() => { try { ensureDataSchemaSync(legacy); return null; } catch (e) { return e; } })();
      t.ok('同期の入口（ensureDataSchemaSync）も同じ', /Pleiad 0\.48\.0 より前の版/.test(sync?.message ?? ''));
    }

    // ---- 最低の対応版の形式（6）は今の形式まで上がる
    {
      const dir = await tmp('min-supported');
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":${MIN_SUPPORTED.dataSchema}}\n`);
      const result = await ensureDataSchema(dir);
      t.ok(`形式 ${MIN_SUPPORTED.dataSchema}（最低の対応版）は、正本を作り変える手前まで上がり、移行前の写しを残す`, !!result?.backup && (await schemaOf(dir)) === FILES_SCHEMA
        && (await fs.readdir(dir)).some(n => n.startsWith('backup-schema6-')), JSON.stringify(result));
      t.ok('上がった後の起動は何もしない', (await ensureDataSchema(dir)) === null);
    }

    // ---- 8 → 9 は番号だけ（会話のファイルの形。DB は変えないので、DB の写しは作らない）
    {
      const dir = await tmp('conversation-files');
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'data-schema.json'), '{"schema":8}\n');
      await fs.mkdir(path.join(dir, 'conversations'));
      await fs.writeFile(path.join(dir, 'conversations', 'a.json'), '{"messages":[]}');
      t.ok('形式 8 は番号だけを上げる（写しを作らない・会話のファイルに触らない）', (await ensureDataSchema(dir)) === null && (await schemaOf(dir)) === FILES_SCHEMA
        && !(await names(dir)).includes('backup') && (await read(path.join(dir, 'conversations', 'a.json'))) === '{"messages":[]}', await names(dir));
      const bad = await tmp('conversation-files-bad-db');
      await fs.writeFile(path.join(bad, 'data-schema.json'), '{"schema":8}\n');
      await fs.writeFile(dbPath(bad), 'this is not a sqlite database');
      t.ok('形式 8 でも DB が使えなければ止め、番号を変えない', await ensureDataSchema(bad).then(() => false, () => true) && (await schemaOf(bad)) === 8);
    }

    for (const kind of ['missing', 'outside', 'link', 'file']) {
      const dir = await tmp(`invalid-${kind}`);
      await ensureDataSchema(dir);
      const outside = await tmp(`outside-${kind}`);
      const backup = kind === 'outside' ? '../outside-outside' : 'backup-schema8-20260101-000000';
      if (kind === 'link') await fs.symlink(outside, path.join(dir, backup), 'junction');
      if (kind === 'file') await fs.writeFile(path.join(dir, backup), '');
      await fs.writeFile(path.join(dir, 'data-schema.json'), JSON.stringify({ schema: 10, backup }));
      const db = openRaw(dbPath(dir));
      try {
        const made = createSchemaBackup(dir, db, { from: 10, now: new Date() });
        t.ok(`控えの指定が無効（${kind}）なら新しく作る`, path.basename(made).startsWith('backup-schema10-')
          && await schemaOf(made) === 10 && !(await fs.readdir(outside)).length);
      } finally { db.close(); }
    }

    // ---- 同じプロセスで続けて取る控え
    {
      const dir = await tmp('backup-merge');
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), '初回');
      const schemaBefore = await read(path.join(dir, 'data-schema.json'));
      const db = openRaw(dbPath(dir));
      let first, second;
      try {
        first = createSchemaBackup(dir, db, { from: 8, now: new Date('2026-01-01T00:00:00Z'), files: ['a.txt'], texts: { 'texts/original.txt': '初回の文字' } });
        await fs.writeFile(path.join(dir, 'a.txt'), '変えた');
        await fs.writeFile(path.join(dir, 'b.txt'), '後の段');
        await fs.writeFile(path.join(dir, 'data-schema.json'), '{"schema":10}\n');
        second = createSchemaBackup(dir, db, { from: 10, now: new Date('2026-01-01T00:00:01Z'), files: ['a.txt', 'b.txt'], texts: { 'texts/original.txt': '上書き', 'texts/added.txt': '足した文字' } });
      } finally { db.close(); }
      const backupRead = name => read(path.join(first, name));
      t.ok('2 回目は新しい控えを作らず、最初の控えへまだ無いファイルだけ足す', first === second
        && await backupRead('a.txt') === '初回' && await backupRead('b.txt') === '後の段'
        && await backupRead('texts/original.txt') === '初回の文字' && await backupRead('texts/added.txt') === '足した文字'
        && await backupRead('data-schema.json') === schemaBefore, `${first} / ${second}`);
    }
    {
      const dir = await tmp('backup-failure');
      await ensureDataSchema(dir);
      await fs.mkdir(path.join(dir, 'bad-dir'));
      const db = openRaw(dbPath(dir));
      const error = (() => { try { createSchemaBackup(dir, db, { from: 8, now: new Date('2026-01-01T00:00:00Z'), files: ['bad-dir'] }); return null; } catch (e) { return e; } })();
      db.close();
      t.ok('最初の控えを作る途中で失敗したら、その回のフォルダーを消す', !!error && !(await fs.readdir(dir)).some(n => n.startsWith('backup-schema')), error?.message);
    }
    {
      const dir = await tmp('backup-augment-failure');
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), '初回');
      await fs.mkdir(path.join(dir, 'bad-dir'));
      const db = openRaw(dbPath(dir));
      let first, error;
      try {
        first = createSchemaBackup(dir, db, { from: 8, now: new Date('2026-01-01T00:00:00Z'), files: ['a.txt'] });
        await fs.writeFile(path.join(dir, 'b.txt'), '足せた分');
        error = (() => { try { createSchemaBackup(dir, db, { from: 10, now: new Date('2026-01-01T00:00:01Z'), files: ['b.txt', 'bad-dir'] }); return null; } catch (e) { return e; } })();
      } finally { db.close(); }
      const entries = await fs.readdir(first);
      t.ok('最初の控えへ足す途中で失敗しても、その控えを残す（失敗したファイルは残さない）', !!error && entries.includes('pleiad.db') && entries.includes('a.txt') && entries.includes('b.txt')
        && !entries.includes('bad-dir') && await read(path.join(first, 'a.txt')) === '初回', error?.message);
    }

    // ---- 新しい版の形式・壊れた形式番号
    {
      const future = await tmp('future');
      await fs.writeFile(path.join(future, 'data-schema.json'), JSON.stringify({ schema: DATA_SCHEMA + 1 }));
      await fs.writeFile(path.join(future, 'sessions.json'), '{"keep":{"title":"x"}}');
      const rejected = await ensureDataSchema(future).then(() => null, e => e);
      t.ok('新しい版の形式（今の形式 + 1）は開かない。データには触れない', /別の形式/.test(rejected?.message ?? '') && (await read(path.join(future, 'sessions.json'))) === '{"keep":{"title":"x"}}' && !(await read(dbPath(future))));
      const broken = await tmp('broken');
      await fs.writeFile(path.join(broken, 'data-schema.json'), '{}');
      t.ok('壊れた形式番号では黙って作り直さない', await ensureDataSchema(broken).then(() => false, () => true));
    }

    // ---- 形式番号が今の番号でも DB が使えないときは、空の DB を作って起動せず、止める
    {
      const missing = await tmp('current-no-db');
      await fs.writeFile(path.join(missing, 'data-schema.json'), `{"schema":${DATA_SCHEMA}}\n`);
      const noDb = await ensureDataSchema(missing).then(() => null, e => e);
      t.ok('pleiad.db が無ければ、DB を作らずに起動を止める（データには触れない）', /pleiad\.db/.test(noDb?.message ?? '') && /missing/.test(noDb.message) && !(await read(dbPath(missing))), noDb?.message);
      const noDbOpen = (() => { try { openData(missing); return null; } catch (e) { return e; } })();
      t.ok('openData も同じ（store・usage・agent-tasks・conversations が空の DB で始めない）', !!noDbOpen && !(await read(dbPath(missing))), noDbOpen?.message);

      const version = await tmp('bad-version');
      await ensureDataSchema(version);
      const sqlite = (await import('../../core/db.mjs')).loadSqlite();
      const edit = (dir, sql) => { const raw = new sqlite.DatabaseSync(dbPath(dir)); try { raw.exec(sql); } finally { raw.close(); } };
      const userVersion = dir => { const raw = new sqlite.DatabaseSync(dbPath(dir), { readOnly: true }); try { return raw.prepare('PRAGMA user_version').get().user_version; } finally { raw.close(); } };
      edit(version, 'PRAGMA user_version = 7');
      const badVersion = await ensureDataSchema(version).then(() => null, e => e);
      t.ok('user_version が違えば止める（DB の形式番号を書き換えない）', /user_version is 7/.test(badVersion?.message ?? '') && userVersion(version) === 7, badVersion?.message);
      edit(version, 'PRAGMA user_version = 2');
      edit(version, 'DROP TABLE agent_tasks');
      const noTable = await ensureDataSchema(version).then(() => null, e => e);
      t.ok('必要な表が無ければ止める（表を作り足して始めない）', /missing tables: agent_tasks/.test(noTable?.message ?? ''), noTable?.message);
      const garbage = await tmp('garbage');
      await fs.writeFile(path.join(garbage, 'data-schema.json'), `{"schema":${DATA_SCHEMA}}\n`);
      await fs.writeFile(dbPath(garbage), 'this is not a sqlite database');
      t.ok('SQLite でないファイルなら止める（上書きしない）', await ensureDataSchema(garbage).then(() => false, () => true) && (await read(dbPath(garbage))) === 'this is not a sqlite database');
      const orphan = await tmp('db-only-bad');
      await fs.writeFile(dbPath(orphan), 'junk');
      t.ok('形式番号が無く DB だけがあるときは、使える DB でなければ新規作成せずに止める', await ensureDataSchema(orphan).then(() => false, () => true) && !(await read(path.join(orphan, 'data-schema.json'))));
    }

    // ---- 更新前の控え: 最新の 1 つだけ残す
    const backupDirs = async (label, folders) => {
      const dir = await tmp(label);
      for (const folder of folders) {
        await fs.mkdir(path.join(dir, folder), { recursive: true });
        await fs.writeFile(path.join(dir, folder, 'pleiad.db'), folder);
      }
      return dir;
    };
    const left = async dir => (await fs.readdir(dir)).filter(n => !n.startsWith('pleiad.lock')).sort().join();
    const sorted = list => [...list].sort().join();

    {
      const none = await backupDirs('backups-none', []);
      const zero = await pruneSchemaBackups(none);
      t.ok('控え 0 個: 何もしない', zero.removed.length === 0 && zero.failed.length === 0 && (await left(none)) === '');
      const single = await backupDirs('backups-one', ['backup-schema6-20260101-000000']);
      const one = await pruneSchemaBackups(single);
      t.ok('控え 1 個: 残す', one.removed.length === 0 && (await left(single)) === 'backup-schema6-20260101-000000');
      const many = await backupDirs('backups-many', ['backup-schema6-20260301-000000', 'backup-schema7-20260101-000000', 'backup-schema7-20260201-235959']);
      const three = await pruneSchemaBackups(many);
      t.ok('控えが複数: 元の番号でなく名前の日時が最新の 1 つを残す', three.removed.length === 2 && (await left(many)) === 'backup-schema6-20260301-000000', await left(many));
      const sameSecond = await backupDirs('backups-same-second', ['backup-schema6-20260101-000000-3', 'backup-schema7-20260101-000000']);
      await pruneSchemaBackups(sameSecond);
      t.ok('同じ日時で元の番号が違えば、後の段（番号が大きい方）を残す', (await left(sameSecond)) === 'backup-schema7-20260101-000000', await left(sameSecond));
      const numbered = await backupDirs('backups-numbered', ['backup-schema7-20260101-000000', 'backup-schema7-20260101-000000-2', 'backup-schema7-20260101-000000-10', 'backup-schema7-20260101-000000-9']);
      await pruneSchemaBackups(numbered);
      t.ok('同じ日時の連番は数として比べ、一番大きいものを残す', (await left(numbered)) === 'backup-schema7-20260101-000000-10', await left(numbered));
    }
    {
      const others = [
        'restore-20260101-000000', 'backup-schema7-20250101-000000.bak', 'backup-schema7-20250101-000000-copy', 'backup-schema7-20250101-000000-1',
        'backup-schema-20250101-000000', 'backup-schema7-2025011-000000', 'xbackup-schema7-20250101-000000', 'backup-schema7-20250101-000000 (2)', 'conversations.bak',
      ];
      const dir = await backupDirs('backups-similar', [...others, 'backup-schema7-20260101-000000', 'backup-schema7-20260201-000000', path.join('restore-20260101-000000', 'backup-schema6-20240101-000000')]);
      await fs.writeFile(path.join(dir, 'backup-schema6-20250101-000000'), 'a file');
      const result = await pruneSchemaBackups(dir);
      t.ok('名前の形が完全には一致しないフォルダー（restore-*・*.bak など）と、同じ名前のファイル・下の階層には触らない', result.removed.join() === 'backup-schema7-20260101-000000'
        && (await left(dir)) === sorted([...others, 'backup-schema6-20250101-000000', 'backup-schema7-20260201-000000'])
        && !!(await read(path.join(dir, 'restore-20260101-000000', 'backup-schema6-20240101-000000', 'pleiad.db'))), await left(dir));
    }
    {
      const outside = await tmp('backups-outside');
      await fs.writeFile(path.join(outside, 'keep.txt'), 'keep');
      const dir = await backupDirs('backups-junction', ['backup-schema7-20260101-000000', 'backup-schema7-20260201-000000']);
      await fs.symlink(outside, path.join(dir, 'backup-schema7-20250101-000000'), 'junction');
      await fs.symlink(outside, path.join(dir, 'backup-schema7-20270101-000000'), 'junction');
      await fs.symlink(outside, path.join(dir, 'backup-schema7-20260101-000000', 'inner'), 'junction');
      const result = await pruneSchemaBackups(dir);
      t.ok('名前が合うジャンクション（リンク）は消さず、最新の数にも入れない', result.removed.join() === 'backup-schema7-20260101-000000'
        && (await left(dir)) === sorted(['backup-schema7-20250101-000000', 'backup-schema7-20260201-000000', 'backup-schema7-20270101-000000']), await left(dir));
      t.ok('消す控えの中にあるジャンクションも、たどらない（指す先は残る）', (await read(path.join(outside, 'keep.txt'))) === 'keep');
    }
    {
      const dir = await backupDirs('backups-busy', ['backup-schema7-20260101-000000', 'backup-schema7-20260102-000000', 'backup-schema7-20260103-000000']);
      const result = await pruneSchemaBackups(dir, { remove: async target => {
        if (target.endsWith('20260101-000000')) throw new Error('EBUSY');
        await fs.rm(target, { recursive: true, force: true });
      } });
      t.ok('消せない控えがあっても投げず、残りは消して、消せなかった物を返す', result.failed.map(f => f.name).join() === 'backup-schema7-20260101-000000' && /EBUSY/.test(result.failed[0].error.message)
        && result.removed.join() === 'backup-schema7-20260102-000000' && (await left(dir)) === 'backup-schema7-20260101-000000,backup-schema7-20260103-000000', await left(dir));
    }
    {
      const dir = await backupDirs('backups-locked', ['backup-schema7-20260101-000000', 'backup-schema7-20260102-000000']);
      const other = new (loadSqlite().DatabaseSync)(path.join(dir, LOCK_DB_FILE));
      try {
        other.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE t (x); COMMIT');
        const error = await pruneSchemaBackups(dir).then(() => null, e => e);
        t.ok('ほかが置き場のロックを持っていれば、何も消さない', error?.code === 'DATA_LOCKED' && (await left(dir)) === 'backup-schema7-20260101-000000,backup-schema7-20260102-000000', error?.message);
      } finally { other.close(); }
    }

    // ---- 複数段を 1 回の起動で上げたときの控え
    {
      const compareFiles = ['data-schema.json', 'bots.json', 'bots.workspaces.json', 'channels/index.json', 'channels/inbox.json', `channels/${DM}.jsonl`,
        'statuses.json', 'statuses.workspaces.json', 'routines.json', 'memory/log.jsonl', 'memory/bots/b_owl00001.md'];
      const restoreCopy = async (dir, backup, label) => {
        const restore = await tmp(label);
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('backup-schema') || entry.name.startsWith('pleiad.lock') || entry.name.startsWith('pleiad.db') || entry.name.startsWith('place') || entry.name === 'data-place.json') continue;
          await fs.cp(path.join(dir, entry.name), path.join(restore, entry.name), { recursive: true });
        }
        await fs.cp(backup, restore, { recursive: true });
        for (const end of ['-wal', '-shm']) await fs.rm(path.join(restore, `pleiad.db${end}`), { force: true });
        return restore;
      };
      // 起動ごとにプロセスを替え、控えの記憶を引き継がない。
      const boot = (dir, stop = '') => {
        const script = `
          import { ensureDataSchemaSync } from './core/data-schema.mjs';
          import { firstRun } from './core/place/first-run.mjs';
          import { migrateSchema6To7, migrateSchema7To8, pruneSchemaBackups } from './core/schema-migration.mjs';
          import { openItemStore } from './relay/items/sqlite.mjs';
          const [dataDir, stop] = process.argv.slice(1);
          if (stop === '7') migrateSchema6To7(dataDir);
          else if (stop === '8') migrateSchema7To8(dataDir);
          else {
            ensureDataSchemaSync(dataDir, { step: name => { if (name === stop) process.exit(42); } });
            if (stop === '10') process.exit(42);
            await firstRun({ dataDir, hostId: 'h'.repeat(26), prefs: {}, ownerUid: 'a', openStore: file => openItemStore({ file }),
              now: () => { if (stop === 'ledger') process.exit(42); return new Date(); } });
            if (stop === '11') process.exit(42);
            await pruneSchemaBackups(dataDir);
          }`;
        const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script, dir, stop],
          { cwd: new URL('../../', import.meta.url), encoding: 'utf8' });
        if (result.status !== (stop && !['7', '8'].includes(stop) ? 42 : 0)) throw new Error(result.stderr || String(result.error ?? stop));
      };
      for (const stop of ['backup', 'committed', '10', 'ledger', '11', '6→8']) {
        const schema = stop === '6→8' ? 6 : 8;
        const dir = await tmp(`stop-${stop}`);
        await oldHome(dir);
        await writeDm(dir, schema);
        const file = path.join(dir, 'data-schema.json');
        await fs.writeFile(file, JSON.stringify({ schema }));
        const before = await Promise.all(compareFiles.map(name => read(path.join(dir, name))));
        const car = carOf(dir);
        if (schema === 6) { boot(dir, '7'); boot(dir, '8'); }
        else boot(dir, stop);
        if (stop === 'ledger') t.ok('保存先を書いた後、番号 11 の前で停止', await schemaOf(dir) === 10
          && !!(await fs.stat(path.join(dir, 'place.db'))).size && !!(await read(path.join(dir, 'data-place.json'))));
        boot(dir);
        boot(dir);
        const names = (await fs.readdir(dir)).filter(n => n.startsWith('backup-schema'));
        const kept = path.join(dir, names[0]);
        const after = await Promise.all(compareFiles.map(name => read(path.join(kept, name))));
        t.ok(`${stop} で停止し再起動を重ねても、形式 ${schema} の控えだけが残り、投稿・送信待ち・会話の所属・前のファイルが変わらない`,
          names.length === 1 && names[0].startsWith(`backup-schema${schema}-`) && JSON.stringify(before) === JSON.stringify(after)
          && JSON.stringify(carOf(kept)) === JSON.stringify(car), names.join());
        t.ok(`${stop} から移行完了後は控えの名前を残さない`, await schemaOf(dir) === DATA_SCHEMA && !Object.hasOwn(JSON.parse(await read(file)), 'backup'));
      }
      for (const schema of [6, 7, 8, 9, 10]) {
        const dir = await tmp(`upgrade-${schema}`);
        await oldHome(dir);
        await writeDm(dir, schema);
        await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":${schema}}\n`);
        const before = Object.fromEntries(await Promise.all(compareFiles.map(async name => [name, await read(path.join(dir, name))])));
        const beforeCar = carOf(dir);
        await ensureDataSchema(dir);
        const result = await firstRun({ dataDir: dir, hostId: 'h'.repeat(26), prefs: {}, ownerUid: 'a', openStore: file => openItemStore({ file }) });
        const backups = (await fs.readdir(dir)).filter(n => n.startsWith('backup-schema'));
        const backup = result?.backup ?? '';
        const inBackup = name => read(path.join(backup, name));
        t.ok(`形式 ${schema} から 1 回で上げると、控えは元の番号の 1 つで、前のファイルがそろう`, backups.length === 1 && backup.endsWith(backups[0]) && backups[0].startsWith(`backup-schema${schema}-`)
          && (await schemaOf(backup)) === schema
          && await inBackup('bots.json') === before['bots.json'] && await inBackup('channels/index.json') === before['channels/index.json']
          && await inBackup('routines.json') === before['routines.json'] && await inBackup('memory/bots/b_owl00001.md') === before['memory/bots/b_owl00001.md']
          && (schema === 10 || await inBackup(`channels/${DM}.jsonl`) === before[`channels/${DM}.jsonl`]), backups.join());
        const restore = await restoreCopy(dir, backup, `restore-${schema}`);
        const restored = Object.fromEntries(await Promise.all(compareFiles.map(async name => [name, await read(path.join(restore, name))])));
        t.ok(`形式 ${schema} の控えを戻すと、元の形式番号・DB・DM の記録・前のファイルに戻る`, JSON.stringify(restored) === JSON.stringify(before)
          && JSON.stringify(carOf(restore)) === JSON.stringify(beforeCar), JSON.stringify({ schema: await schemaOf(restore), car: carOf(restore), beforeCar }));
      }
    }

    // ---- 形を変換した起動では消さず、次の起動で消す（本物のサーバー）
    {
      const olds = ['backup-schema6-20250101-000000', 'backup-schema6-20250102-000000'];
      const dir = await backupDirs('backups-boot', olds);
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":7}\n`);
      const backups = async () => (await fs.readdir(dir)).filter(n => n.startsWith('backup-schema')).sort();
      const boot = async (line) => {
        const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: dir });
        try { await server.waitLine(line); } finally { await server.stop(); }
      };
      // 片付けの呼び出しは、この行を出す処理より前に済んでいる
      await boot(/MCP gate opened/);
      const first = await backups();
      t.ok('変換が走った起動では、古い控えを消さず、続けて走った段の控えも最初の 1 つにまとめる', first.length === 3 && olds.every(n => first.includes(n)) && (await schemaOf(dir)) === DATA_SCHEMA, first.join());
      await boot(/古い更新前の控えを消した/);
      const second = await backups();
      t.ok('次の起動で、最初の段の控え（更新前の写し）だけを残して消す', second.length === 1 && first.includes(second[0]) && second[0].startsWith('backup-schema7-'), second.join());
    }

    // 同じプロセスで変換した置き場は、呼んでも消さない
    {
      const dir = await backupDirs('backups-migrated', ['backup-schema6-20250101-000000', 'backup-schema6-20250102-000000']);
      await ensureDataSchema(dir);
      await fs.writeFile(path.join(dir, 'data-schema.json'), `{"schema":${MIN_SUPPORTED.dataSchema}}\n`);
      await ensureDataSchema(dir);
      const result = await pruneSchemaBackups(dir);
      const backups = (await fs.readdir(dir)).filter(n => n.startsWith('backup-schema'));
      t.ok('変換を 2 段続けて走らせたプロセスでは、前の控えと最初の段の控えを残し、2 段目は最初の控えに足す', result.removed.length === 0 && backups.length === 3, backups.join());
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
