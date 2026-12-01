import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createDb, dbPath, openReadOnly, memoryStateTable } from '../../core/db.mjs';
import { ensureDataSchemaSync, DATA_SCHEMA } from '../../core/data-schema.mjs';
import { createMemoryStore } from '../../core/memory/store.mjs';

export const name = 'bot-delete-migration';
export const title = '記憶履歴の形式移行: 写し・照合・中断再開・旧版拒否・共通の記憶の層の削除（形式 5→6）';
const rows = [
  { rev: 1, op: 'add', layer: 'user', id: 'm_user', text: 'common', by: { kind: 'human' } },
  { rev: 4, op: 'add', layer: 'b_other', id: 'm_other', text: 'other', by: { kind: 'human' } },
  { rev: 7, op: 'forget', layer: 'b_deleted', id: 'm_private', text: 'private', fp: 'private', entry: { id: 'm_private', layer: 'b_deleted', text: 'private' } },
];
export default async function(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-delete-migration-'));
  const seed = async name => {
    const dir = path.join(root, name); await fs.mkdir(path.join(dir, 'memory'), { recursive: true });
    const db = createDb(dbPath(dir)); memoryStateTable(db).save([['meta', 'lastRunAt', 99]]); db.close();
    await fs.writeFile(path.join(dir, 'data-schema.json'), '{"schema":2}\n');
    await fs.writeFile(path.join(dir, 'memory/log.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    return dir;
  };
  const schema = async dir => JSON.parse(await fs.readFile(path.join(dir, 'data-schema.json'), 'utf8')).schema;
  const history = dir => { const db = openReadOnly(dir); try { return memoryStateTable(db).ofKind('memory.log'); } finally { db.close(); } };
  try {
    const dir = await seed('success');
    const rollback = path.join(root, 'rollback'); await fs.cp(dir, rollback, { recursive: true });
    // 起動検査の対応形式を旧版と同じ2に固定して、同じ入口が書き込み前に拒否することを確認する。
    const source = (await fs.readFile(new URL('../../core/data-schema.mjs', import.meta.url), 'utf8'))
      .replace('export const DATA_SCHEMA = ' + DATA_SCHEMA + ';', 'export const DATA_SCHEMA = 2;')
      .replace(/from '(\.\/[^']+)'/g, (_all, relative) => `from '${new URL(relative, new URL('../../core/data-schema.mjs', import.meta.url)).href}'`);
    // 一時のファイルから読む。data: URL だと、エラーの見出しと stack の行ごとに URL（約 8 KB）が載り、出力が約 16 KB になる。
    // spawnSync の子の stderr はソケットで、書き込みは非同期。macOS の送り口は 8192 バイトなので、子が例外で終わると
    // 先頭の 8192 バイトしか届かない（後ろの拒否の文が届かない）
    const oldModule = path.join(root, 'data-schema-v2.mjs');
    await fs.writeFile(oldModule, source);
    const oldStart = target => spawnSync(process.execPath, ['--input-type=module', '-e', `const {ensureDataSchemaSync}=await import(${JSON.stringify(pathToFileURL(oldModule).href)});ensureDataSchemaSync(${JSON.stringify(target)});`], { encoding: 'utf8' });
    const before = await fs.readFile(path.join(dir, 'memory/log.jsonl'));
    const result = ensureDataSchemaSync(dir);
    t.ok('写しの履歴は元とバイト一致し、形式2の番号とDBも退避', (await fs.readFile(path.join(result.backup, 'memory/log.jsonl'))).equals(before)
      && await schema(result.backup) === 2 && (await fs.stat(path.join(result.backup, 'pleiad.db'))).size > 0);
    // 形式 5 → 6 で共通の層（user）の行だけが消え、purge の行が最大の rev（7）の次の 8 に足される（欠番は詰めない）
    const migrated = Object.values(history(dir));
    t.ok('他bot・忘れた記憶の履歴と欠番を含むrevを保持し、共通の層の行だけ消えてpurgeの行が足される', JSON.stringify(migrated.slice(0, -1)) === JSON.stringify(rows.slice(1))
      && migrated.at(-1)?.op === 'purge' && migrated.at(-1).layer === 'user' && migrated.at(-1).rev === 8 && await schema(dir) === DATA_SCHEMA);
    const db = openReadOnly(dir); t.ok('既存の整理進捗は保持', memoryStateTable(db).get('meta', 'lastRunAt') === 99); db.close();
    const memory = createMemoryStore({ dir: path.join(dir, 'memory') });
    // 履歴だけのfixtureなので syncせず、revは初回の読み込み後に検査。
    await memory.purgeLayer('b_deleted');
    t.ok('移行後の専用履歴だけを削除しrevを単調増加', memory.rev() === 9 && memory.recordsSince(0).filter(r => r.op !== 'purge').length === 1 && !JSON.stringify(memory.recordsSince(0)).includes('private'));
    memory.close();
    const old = oldStart(dir);
    t.ok('形式2までの起動入口は更新済みデータを拒否', old.status !== 0 && /別の形式|different format/.test(old.stderr) && await schema(dir) === DATA_SCHEMA);
    t.ok('全体の退避を戻せば形式2の起動検査を通り元の履歴が読める', oldStart(rollback).status === 0 && (await fs.readFile(path.join(rollback, 'memory/log.jsonl'))).equals(before));

    for (const mismatch of [false, true]) {
      const failed = await seed(mismatch ? 'mismatch' : 'failure');
      let error;
      try { ensureDataSchemaSync(failed, { afterMemoryImport: db => { if (mismatch) db.exec("DELETE FROM memory_state WHERE kind='memory.log' AND id='4'"); else throw new Error('injected failure'); } }); } catch (e) { error = e; }
      t.ok(`${mismatch ? '照合不一致' : '保存失敗'}では番号と元の履歴を変えない`, !!error && await schema(failed) === 2 && (await fs.readFile(path.join(failed, 'memory/log.jsonl'))).equals(before) && Object.keys(history(failed)).length === 0);
      ensureDataSchemaSync(failed);
      t.ok('原因解消後は再移行できる', await schema(failed) === DATA_SCHEMA && Object.keys(history(failed)).length === 3);
    }
    const interrupted = await seed('interrupted');
    try { ensureDataSchemaSync(interrupted, { afterMemoryCommit: () => { throw new Error('interrupted before version'); } }); } catch {}
    const extra = { rev: 8, op: 'add', layer: 'b_other', id: 'm_later', text: 'old app append' };
    await fs.appendFile(path.join(interrupted, 'memory/log.jsonl'), JSON.stringify(extra) + '\n');
    t.ok('番号更新前の中断では旧版用の原本が残る', await schema(interrupted) === 2);
    ensureDataSchemaSync(interrupted);
    t.ok('中断後に旧版が追記した履歴も再開時に取り込む', history(interrupted)['8']?.text === extra.text && await schema(interrupted) === DATA_SCHEMA);

    const cleanup = await seed('cleanup');
    try { ensureDataSchemaSync(cleanup, { remove: () => { throw new Error('locked'); } }); } catch {}
    const reopened = createMemoryStore({ dir: path.join(cleanup, 'memory') });
    await reopened.purgeLayer('b_deleted'); reopened.close();
    t.ok('番号更新後の旧ログ削除中断から再開できる', await schema(cleanup) === DATA_SCHEMA && !await fs.access(path.join(cleanup, 'memory/log.jsonl')).then(() => true, () => false));
    const changed = await seed('unexpected-log');
    try { ensureDataSchemaSync(changed, { remove: () => { throw new Error('locked'); } }); } catch {}
    await fs.appendFile(path.join(changed, 'memory/log.jsonl'), JSON.stringify(extra) + '\n');
    const refused = createMemoryStore({ dir: path.join(changed, 'memory') });
    let error; try { await refused.init(); } catch (e) { error = e; } finally { refused.close(); }
    t.ok('番号更新後に別内容が追記された旧ログは黙って消さず停止', !!error && (await fs.readFile(path.join(changed, 'memory/log.jsonl'), 'utf8')).includes(extra.text));

    // ── 形式 5 → 6: 全 bot 共通の記憶の層（user）を無くす（ADR 0385）。共通の記憶は捨てる（各 bot にも指示にも移さない）
    const has = file => fs.access(file).then(() => true, () => false);
    const sharedRows = [
      { rev: 1, at: 1, op: 'add', layer: 'user', id: 'm_user', text: 'common', by: { kind: 'human' } },
      { rev: 2, at: 2, op: 'add', layer: 'b_other', id: 'm_other', text: 'other', by: { kind: 'human' } },
      { rev: 5, at: 5, op: 'edit', layer: 'user', id: 'm_user', text: 'common 2', by: { kind: 'human' } },
    ];
    // journal: 'db' = 履歴が DB の行（bot の削除か 2→3 の取り込みの後）、'file' = 旧ログ memory/log.jsonl が正本のまま
    const seed5 = async (name, { journal, only = sharedRows }) => {
      const dir = path.join(root, name); await fs.mkdir(path.join(dir, 'memory/bots'), { recursive: true });
      const db = createDb(dbPath(dir));
      memoryStateTable(db).save([['meta', 'lastRunAt', 99], ...(journal === 'db'
        ? [...only.map(r => ['memory.log', String(r.rev), r]), ['memory.log.meta', 'migrated', true]] : [])]);
      db.close();
      await fs.writeFile(path.join(dir, 'data-schema.json'), '{"schema":5}\n');
      await fs.writeFile(path.join(dir, 'memory/user.md'), '- common 2\n');
      await fs.writeFile(path.join(dir, 'memory/bots/b_other.md'), '- other\n');
      if (journal === 'file') await fs.writeFile(path.join(dir, 'memory/log.jsonl'), only.map(r => JSON.stringify(r)).join('\n') + '\n');
      return dir;
    };
    const shape = dir => JSON.stringify(Object.values(history(dir)).map(r => [r.rev, r.op, r.layer]));
    for (const journal of ['db', 'file']) {
      const label = journal === 'db' ? '履歴が DB の行' : '履歴が旧ログのまま';
      const dir5 = await seed5(`shared-${journal}`, { journal });
      const done = ensureDataSchemaSync(dir5);
      t.ok(`${label}: 共通の層の行だけ消え、他botの行とrevは残り、purgeの行が最大revの次に足される`,
        shape(dir5) === JSON.stringify([[2, 'add', 'b_other'], [6, 'purge', 'user']]) && await schema(dir5) === DATA_SCHEMA);
      t.ok(`${label}: user.md を外し、bots/ の層には触れず、旧ログも残さない`,
        !await has(path.join(dir5, 'memory/user.md')) && await fs.readFile(path.join(dir5, 'memory/bots/b_other.md'), 'utf8') === '- other\n'
        && !await has(path.join(dir5, 'memory/log.jsonl')));
      t.ok(`${label}: 移行前の DB・形式番号・user.md を backup-schema5-* へ写す`,
        /backup-schema5-/.test(done?.backup ?? '') && await schema(done.backup) === 5
        && await fs.readFile(path.join(done.backup, 'memory/user.md'), 'utf8') === '- common 2\n'
        && (journal === 'db' ? shape(done.backup) === JSON.stringify(sharedRows.map(r => [r.rev, r.op, r.layer])) : await has(path.join(done.backup, 'memory/log.jsonl'))));
      const memory5 = createMemoryStore({ dir: path.join(dir5, 'memory') });
      await memory5.init();
      t.ok(`${label}: 移行後の起動は共通の層を読まず、共通の層の偽の forget も足さない`,
        !memory5.layers().includes('user') && memory5.recordsSince(0).every(r => r.layer !== 'user' || r.op === 'purge'));
      memory5.close();
    }

    const failed5 = await seed5('shared-failure', { journal: 'db' });
    let error5; try { ensureDataSchemaSync(failed5, { afterMemoryDelete: () => { throw new Error('injected failure'); } }); } catch (e) { error5 = e; }
    t.ok('履歴の行を消した後・確定前の失敗では、番号・履歴・user.md を変えない',
      !!error5 && await schema(failed5) === 5 && shape(failed5) === JSON.stringify(sharedRows.map(r => [r.rev, r.op, r.layer])) && await has(path.join(failed5, 'memory/user.md')));
    ensureDataSchemaSync(failed5);
    t.ok('原因解消後は再移行できる', await schema(failed5) === DATA_SCHEMA && shape(failed5) === JSON.stringify([[2, 'add', 'b_other'], [6, 'purge', 'user']]));

    const interrupted5 = await seed5('shared-interrupted', { journal: 'db' });
    try { ensureDataSchemaSync(interrupted5, { afterMemoryCommit: () => { throw new Error('interrupted before version'); } }); } catch {}
    t.ok('確定後・番号更新前の中断では、番号は 5 のまま、行は消えて user.md は残る',
      await schema(interrupted5) === 5 && shape(interrupted5) === JSON.stringify([[2, 'add', 'b_other'], [6, 'purge', 'user']]) && await has(path.join(interrupted5, 'memory/user.md')));
    ensureDataSchemaSync(interrupted5);
    t.ok('再開しても purge の行は 1 つのまま、user.md を外して番号を 6 にする',
      await schema(interrupted5) === DATA_SCHEMA && shape(interrupted5) === JSON.stringify([[2, 'add', 'b_other'], [6, 'purge', 'user']]) && !await has(path.join(interrupted5, 'memory/user.md')));

    const locked5 = await seed5('shared-locked', { journal: 'file' });
    try { ensureDataSchemaSync(locked5, { remove: () => { throw new Error('locked'); } }); } catch {}
    t.ok('user.md を外せなければ番号を 5 のままにして止める（旧ログは取り込み済みの写しと同じ中身のまま残る）',
      await schema(locked5) === 5 && await has(path.join(locked5, 'memory/user.md')) && await has(path.join(locked5, 'memory/log.jsonl')));
    ensureDataSchemaSync(locked5);
    t.ok('原因解消後の起動で、user.md と取り込み済みの旧ログを外して番号を 6 にする',
      await schema(locked5) === DATA_SCHEMA && !await has(path.join(locked5, 'memory/user.md')) && !await has(path.join(locked5, 'memory/log.jsonl'))
      && shape(locked5) === JSON.stringify([[2, 'add', 'b_other'], [6, 'purge', 'user']]));

    const none5 = await seed5('shared-none', { journal: 'file', only: [sharedRows[1]] });
    const noneLog = await fs.readFile(path.join(none5, 'memory/log.jsonl'));
    ensureDataSchemaSync(none5);
    t.ok('共通の層の行が無い置き場は、履歴（旧ログ）に触れず、user.md だけ外す',
      await schema(none5) === DATA_SCHEMA && (await fs.readFile(path.join(none5, 'memory/log.jsonl'))).equals(noneLog)
      && !await has(path.join(none5, 'memory/user.md')) && shape(none5) === '[]');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
