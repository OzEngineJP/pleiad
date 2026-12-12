// Pleiad の外で使った Antigravity の会話の一覧（core/backends/antigravity-external.mjs）。要約の DB の見本はすべて作り物。
// 人が使った会話だけを新しい順に出し、内部の会話・サブエージェント・Pleiad が控えた会話を外すこと、読むだけで書き換えないことを見る
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSqlite } from '../../core/db.mjs';
import { summariesDb, summaryTime, summaryCwd, listExternalAntigravity, getExternalAntigravity } from '../../core/backends/antigravity-external.mjs';

export const name = 'antigravity-external';
export const title = 'Antigravity の外の会話: 要約の DB から人が使った会話だけを新しい順に読む（読むだけ）';

export default async function (t) {
  // ---- 時刻・作業ディレクトリ
  t.ok('小数 7 桁の時刻を ms にする', summaryTime('2026-12-07 10:50:24.0162981+00:00') === Date.parse('2026-12-07T10:50:24.016+00:00'));
  t.ok('小数の無い時刻も読む', summaryTime('2026-12-07 10:50:24+00:00') === Date.parse('2026-12-07T10:50:24+00:00'));
  t.ok('読めない時刻は null', summaryTime('') === null && summaryTime(null) === null && summaryTime('昨日') === null);
  const work = path.join(os.tmpdir(), 'ply-ext-agy-work');
  t.ok('workspace_uris の先頭の file: を作業ディレクトリにする', summaryCwd(JSON.stringify(['vscode://x', pathToFileURL(work).href])) === work);
  t.ok('読めない・空の workspace_uris は null', summaryCwd('') === null && summaryCwd('[]') === null && summaryCwd('{') === null && summaryCwd(null) === null);
  t.ok('置き場は ~/.gemini/antigravity-cli の下', summariesDb('/fake/home').replaceAll('\\', '/').endsWith('/.gemini/antigravity-cli/conversation_summaries.db'));

  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-ext-agy-'));
  try {
    const file = path.join(home, 'summaries.db');
    t.ok('DB が無ければ空（落ちない）', listExternalAntigravity({ file }).length === 0 && getExternalAntigravity('a', { file }) === null);

    const { DatabaseSync } = loadSqlite();
    const db = new DatabaseSync(file);
    db.exec(`create table conversation_summaries (
      conversation_id text primary key, title text, preview text, step_count integer, last_modified_time text,
      workspace_uris text, agent_name text, parent_conversation_id text, nesting_depth integer)`);
    const insert = db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const uris = JSON.stringify([pathToFileURL(work).href]);
    insert.run('c-new', '新しい会話', '', 12, '2026-12-08 09:00:00.5000000+00:00', uris, null, null, 0);
    insert.run('c-old', '古い会話', '', 3, '2026-12-01 09:00:00.0000000+00:00', uris, '', '', null);
    insert.run('c-untitled', '', '最初の依頼の文面です', 5, '2026-12-05 09:00:00.0000000+00:00', '[]', null, null, 0);
    insert.run('c-agent', '内部の会話', '', 4, '2026-12-07 09:00:00.0000000+00:00', uris, 'pleiad-bot', null, 0);
    insert.run('c-child', 'サブエージェント', '', 4, '2026-12-07 08:00:00.0000000+00:00', uris, null, 'c-new', 1);
    insert.run('c-nested', '入れ子', '', 4, '2026-12-07 07:00:00.0000000+00:00', uris, null, null, 2);
    insert.run('c-own', 'Pleiad の会話', '', 8, '2026-12-06 09:00:00.0000000+00:00', uris, null, null, 0);
    db.close();
    const before = (await fs.stat(file)).mtimeMs;

    const rows = listExternalAntigravity({ file, isOwn: id => id === 'c-own' });
    t.ok('人が使った会話だけを新しい順に出す', rows.map(row => row.sessionId).join() === 'c-new,c-untitled,c-old', rows.map(row => row.sessionId).join());
    t.ok('内部の会話・サブエージェント・入れ子・Pleiad の会話は出さない', !rows.some(row => ['c-agent', 'c-child', 'c-nested', 'c-own'].includes(row.sessionId)));
    const first = rows[0];
    t.ok('行は題・作業ディレクトリ・最後の更新・ステップ数を持つ', first.title === '新しい会話' && first.cwd === work && first.lastModified === Date.parse('2026-12-08T09:00:00.500+00:00') && first.stepCount === 12);
    t.ok('作成元はターミナル・閲覧用', first.origin.by === 'external' && first.origin.place === 'terminal' && first.viewOnly === true);
    t.ok('題が空なら最初の依頼から付ける・作業ディレクトリが読めなければ null', rows[1].title === '最初の依頼の文面です' && rows[1].cwd === null);
    t.ok('作成日・タグは持たない', first.createdAt === null && first.tag === null);
    t.ok('件数の上限を守る', listExternalAntigravity({ file, limit: 2, isOwn: id => id === 'c-own' }).length === 2);
    t.ok('Pleiad の会話を数えなければ c-own も出る', listExternalAntigravity({ file }).some(row => row.sessionId === 'c-own'));

    const one = getExternalAntigravity('c-old', { file });
    t.ok('1 本を引く', one?.title === '古い会話' && one.stepCount === 3 && one.viewOnly === true);
    t.ok('内部の会話・Pleiad の会話・存在しない会話は引かない', getExternalAntigravity('c-agent', { file }) === null
      && getExternalAntigravity('c-own', { file, isOwn: id => id === 'c-own' }) === null && getExternalAntigravity('c-none', { file }) === null && getExternalAntigravity('', { file }) === null);
    t.ok('DB は書き換えない', (await fs.stat(file)).mtimeMs === before);

    // ---- 頁で読む（全行を読まない）。Pleiad の会話で 1 頁が埋まっても、次の頁から件数を満たす
    const paged = path.join(home, 'paged.db');
    const big = new DatabaseSync(paged);
    big.exec(`create table conversation_summaries (
      conversation_id text primary key, title text, preview text, step_count integer, last_modified_time text,
      workspace_uris text, agent_name text, parent_conversation_id text, nesting_depth integer)`);
    const put = big.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const at = i => new Date(Date.UTC(2026, 11, 8) - i * 60_000).toISOString().replace('T', ' ').replace('Z', '+00:00');
    const id = i => `p-${String(i).padStart(4, '0')}`;
    big.exec('begin');
    for (let i = 0; i < 2100; i++) put.run(id(i), `会話 ${i}`, '', 1, at(i), '[]', null, null, 0);
    put.run('p-nulltime', '時刻の無い会話', '', 1, null, '[]', null, null, 0);
    big.exec('commit');
    big.close();
    const ownFirst = new Set(Array.from({ length: 100 }, (_, i) => id(i)));
    const statement = Object.getPrototypeOf(put);
    const all = statement.all;
    const sizes = [];
    let pageRows, everyRow;
    try {
      statement.all = function (...args) {
        const rows = all.apply(this, args);
        sizes.push(rows.length);
        return rows;
      };
      pageRows = listExternalAntigravity({ file: paged, limit: 5, isOwn: sid => ownFirst.has(sid) });
      const total = sizes.reduce((sum, size) => sum + size, 0);
      t.ok('先頭の自分の会話 100 件を除いて 5 件を得るまでの取得は合計 128 行以内', total >= 105 && total <= 128, String(total));
      sizes.length = 0;
      everyRow = listExternalAntigravity({ file: paged, limit: Number.MAX_SAFE_INTEGER });
      t.ok('全件でも SQLite から一度に読むのは 2000 行まで', sizes.length > 1 && Math.max(...sizes) <= 2000, sizes.join());
    } finally {
      statement.all = all;
    }
    t.ok('自分の会話を除いて新しい順に件数を満たす', pageRows.map(row => row.sessionId).join() === [100, 101, 102, 103, 104].map(id).join());
    t.ok('全部を頼めば、頁を重ねて全行を重複なく返す（時刻の無い行は最後）', everyRow.length === 2101 && new Set(everyRow.map(row => row.sessionId)).size === 2101
      && everyRow.at(-1).sessionId === 'p-nulltime' && everyRow.at(-1).lastModified === null, `${everyRow.length} ${everyRow.at(-1)?.sessionId}`);

    // ---- 読めない DB
    const broken = path.join(home, 'broken.db');
    await fs.writeFile(broken, 'これは SQLite ではありません'.repeat(40));
    t.ok('読めない DB は、ふつうは空', listExternalAntigravity({ file: broken }).length === 0);
    let thrown = null;
    try { listExternalAntigravity({ file: broken, strict: true }); } catch (error) { thrown = error; }
    t.ok('strict なら投げる（一覧の読み直しは前の行を残すため）', thrown !== null);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}
