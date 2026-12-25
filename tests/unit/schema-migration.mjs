// データ置き場の形式番号の扱い（core/data-schema.mjs・core/schema-migration.mjs）。
// 最低の対応版（MIN_SUPPORTED）より前の形式は移行せず、「その版を一度入れてから更新して」と案内して起動を止める（データには触れない）。
// 最低の対応版の形式（6）は今の形式まで上がる。新しい版の形式は開かない。形式が今の番号でも、DB が使えなければ止める
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureDataSchema, ensureDataSchemaSync, openData, DATA_SCHEMA, MIN_SUPPORTED } from '../../core/data-schema.mjs';
import { dbPath } from '../../core/db.mjs';

export const name = 'schema-migration';
export const title = 'データ置き場の形式番号: 最低の対応版より前は止める（データに触れない）・最低の対応版の形式は今の形式へ上がる・新しい形式は開かない・DB が使えなければ止める';

const read = file => fs.readFile(file, 'utf8').catch(() => null);
const schemaOf = async dir => JSON.parse(await read(path.join(dir, 'data-schema.json')))?.schema;
const names = async dir => (await fs.readdir(dir)).filter(n => !n.startsWith('pleiad.lock')).sort().join();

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
      t.ok(`形式 ${MIN_SUPPORTED.dataSchema}（最低の対応版）は今の形式まで上がり、移行前の写しを残す`, !!result?.backup && (await schemaOf(dir)) === DATA_SCHEMA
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
      t.ok('形式 8 は番号だけを上げる（写しを作らない・会話のファイルに触らない）', (await ensureDataSchema(dir)) === null && (await schemaOf(dir)) === DATA_SCHEMA
        && !(await names(dir)).includes('backup') && (await read(path.join(dir, 'conversations', 'a.json'))) === '{"messages":[]}', await names(dir));
      const bad = await tmp('conversation-files-bad-db');
      await fs.writeFile(path.join(bad, 'data-schema.json'), '{"schema":8}\n');
      await fs.writeFile(dbPath(bad), 'this is not a sqlite database');
      t.ok('形式 8 でも DB が使えなければ止め、番号を変えない', await ensureDataSchema(bad).then(() => false, () => true) && (await schemaOf(bad)) === 8);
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
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
