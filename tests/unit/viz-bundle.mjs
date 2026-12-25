// 可視化の束（core/viz-bundle.mjs）と、記録の行の束（core/history.mjs）と、束を作る集め役（core/visualize.mjs）。
//   - HTML と同じフォルダーの下を束にする。ドットで始まる名前・node_modules・ジャンクションは入れない。データ置き場の中のものは入れない
//   - 上限（200 ファイル・32 MiB・1 ファイル 8 MiB）を超えたら HTML だけの束にして、行に理由を残す
//   - 中身は sha256 の名前で 1 つだけ。目録のハッシュが束のハッシュ。名前と中身が合わない目録は読まない
//   - 起動の片付け: 記録に名前が出ない束を消す（猶予の内は残す。記録が読めなければ何もしない）。前の片付けから 7 日は記録を読まない
//   - 前の版の記録（束の無い行）は、読むときに HTML だけの束を付ける（記録は書き換えない）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { BLOB_DIR, BUNDLE_LIMITS, blobPath, cleanBundle, collectBundle, entryName, htmlOnlyBundle, manifestText, readManifest, sweepVizBlobs } from '../../core/viz-bundle.mjs';
import { writeConversationText } from '../../core/conversation-file.mjs';
import { createVisualizationCollector } from '../../core/visualize.mjs';
import { PRESENT_MAX_BYTES, storeOriginal } from '../../core/present-file.mjs';
import * as history from '../../core/history.mjs';
import { VISUALIZE_START as S, VISUALIZE_END as E } from '../../web/visualize-reference.mjs';

export const name = 'viz-bundle';
export const title = '可視化の束（同じフォルダーの下・除くもの・上限・同じ中身は 1 つ・片付け・前の版の記録）';

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const paths = bundle => bundle.files.map(file => file.path).join(',');

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-viz-bundle-')));
  const dataDir = path.join(scratch, 'data');
  const access = { dataDir, uploadDir: path.join(dataDir, 'uploads') };
  try {
    await fs.mkdir(access.uploadDir, { recursive: true });
    const work = path.join(scratch, 'work');
    await fs.mkdir(path.join(work, 'assets', 'deep'), { recursive: true });
    await fs.mkdir(path.join(work, '.git'), { recursive: true });
    await fs.mkdir(path.join(work, 'node_modules', 'x'), { recursive: true });
    const entry = path.join(work, 'chart.html');
    await fs.writeFile(entry, '<img src="assets/a.png">');
    await fs.writeFile(path.join(work, 'assets', 'a.png'), 'PNG');
    await fs.writeFile(path.join(work, 'assets', 'deep', 'b.json'), '{"b":1}');
    await fs.writeFile(path.join(work, '.env'), 'SECRET=1');
    await fs.writeFile(path.join(work, '.git', 'config'), 'x');
    await fs.writeFile(path.join(work, 'node_modules', 'x', 'index.js'), 'x');
    // データ置き場の中を指すジャンクション（たどらない）と、置き場の中の秘密
    await fs.writeFile(path.join(dataDir, 'secret.txt'), 'secret');
    await fs.symlink(dataDir, path.join(work, 'linked'), 'junction');

    // 入口は提示の時点で写した原本（core/present-file.mjs の storeOriginal）。束はそれを読み直さない
    const stored = file => storeOriginal(dataDir, file, { utf8: true });
    const collect = async (file, extra = {}) => collectBundle(file, access, { dataDir, stored: await stored(file), ...extra });
    const bundle = await collect(entry);
    t.ok('HTML と同じフォルダーの下を束にし、ドットで始まる名前・node_modules・ジャンクションの先は入れない',
      bundle.htmlOnly === false && bundle.entry === 'chart.html' && paths(bundle) === 'assets/a.png,assets/deep/b.json,chart.html', paths(bundle));
    const manifest = await readManifest(dataDir, bundle.hash);
    t.ok('束のハッシュは目録の sha256 で、目録は相対パス → 中身の sha256',
      manifest && manifest['assets/a.png'] === sha('PNG') && sha(manifestText(manifest)) === bundle.hash);
    t.ok('中身は viz-blobs/<sha256> にあり、名前どおりの中身', (await fs.readFile(blobPath(dataDir, sha('PNG')), 'utf8')) === 'PNG');

    const before = (await fs.readdir(path.join(dataDir, BLOB_DIR))).length;
    const again = await collect(entry);
    t.ok('同じ中身はもう一度書かない（同じ束のハッシュ・ファイルの数が増えない）',
      again.hash === bundle.hash && (await fs.readdir(path.join(dataDir, BLOB_DIR))).length === before);
    const shown = await stored(entry);
    await fs.writeFile(entry, '<p>あとで書き換えた版</p>');
    const edited = await collectBundle(entry, access, { dataDir, stored: shown });
    t.ok('入口はファイルを読み直さず、提示の時点で写した原本（stored）を使う',
      edited.hash === bundle.hash && (await fs.readFile(blobPath(dataDir, edited.files.find(f => f.path === 'chart.html').sha256), 'utf8')) === '<img src="assets/a.png">');
    await fs.writeFile(entry, '<img src="assets/a.png">');

    // 束の中のファイルも 1 つずつ の検査をかける（データ置き場のアップロードの外は守られる）
    const insideData = path.join(dataDir, 'viz');
    await fs.mkdir(insideData);
    await fs.writeFile(path.join(insideData, 'x.html'), '<p>x</p>');
    let rejected = null;
    await collect(path.join(insideData, 'x.html')).catch(error => { rejected = error; });
    t.ok('データ置き場の中の HTML は束にしない（protected-data）', rejected?.code === 'protected-data', rejected?.code);
    const upload = path.join(access.uploadDir, 'u');
    await fs.mkdir(upload);
    await fs.writeFile(path.join(upload, 'u.html'), '<p>u</p>');
    await fs.writeFile(path.join(upload, 'u.css'), 'p{}');
    const uploaded = await collect(path.join(upload, 'u.html'));
    t.ok('アップロードの中の HTML は、隣のファイルごと束にできる', paths(uploaded) === 'u.css,u.html');

    // 上限
    const many = path.join(scratch, 'many');
    await fs.mkdir(many);
    await fs.writeFile(path.join(many, 'index.html'), '<p>many</p>');
    for (let i = 0; i < 5; i++) await fs.writeFile(path.join(many, `f${i}.txt`), String(i));
    const index = path.join(many, 'index.html');
    const tooMany = await collect(index, { limits: { ...BUNDLE_LIMITS, files: 3 } });
    const tooLarge = await collect(index, { limits: { ...BUNDLE_LIMITS, bytes: 4 } });
    // 入口は自動の収集の上限に数えない。入口と関連ファイルの合計が提示の上限（total）を超えたら HTML だけ
    const entryNotCounted = await collect(index, { limits: { ...BUNDLE_LIMITS, bytes: 5, file: 1 } });
    const overTotal = await collect(index, { total: 12 });
    await fs.writeFile(path.join(many, 'big.bin'), Buffer.alloc(64));
    const fileTooLarge = await collect(index, { limits: { ...BUNDLE_LIMITS, file: 32 } });
    t.ok('上限を超えたら HTML だけの束にし、理由を残す（ファイルの数・合計・1 ファイル）',
      tooMany.htmlOnly && tooMany.reason === 'too-many-files' && paths(tooMany) === 'index.html'
      && tooLarge.htmlOnly && tooLarge.reason === 'too-large' && fileTooLarge.htmlOnly && fileTooLarge.reason === 'file-too-large');
    t.ok('入口は自動の収集の上限に数えず、入口＋関連ファイルが提示の上限を超えたら HTML だけ（too-large）',
      !entryNotCounted.htmlOnly && paths(entryNotCounted) === 'f0.txt,f1.txt,f2.txt,f3.txt,f4.txt,index.html'
      && overTotal.htmlOnly && overTotal.reason === 'too-large' && paths(overTotal) === 'index.html', `${entryNotCounted.reason} ${overTotal.reason}`);
    t.ok('既定の上限は 200 ファイル・32 MiB・1 ファイル 8 MiB（入口は別に 500,000,000 バイトまで）',
      BUNDLE_LIMITS.files === 200 && BUNDLE_LIMITS.bytes === 32 * 1024 * 1024 && BUNDLE_LIMITS.file === 8 * 1024 * 1024 && PRESENT_MAX_BYTES === 500_000_000);

    t.ok('入口の名前は HTML の名前だけ（区切り・ドット・HTML でないものは index.html）',
      entryName('C:/x/a b.html') === 'a b.html' && entryName('/x/.hidden.html') === 'index.html' && entryName('/x/a.txt') === 'index.html' && entryName(null) === 'index.html');
    const clean = cleanBundle({ ...bundle, extra: 'x', reason: 'Evil Reason!', files: [...bundle.files, { path: 'x', sha256: 'nothex' }] });
    t.ok('記録に残す束の形は決まった項目だけ（知らない項目・形の違うファイル・理由の形の違いを落とす）',
      clean && !('extra' in clean) && !('reason' in clean) && clean.files.length === bundle.files.length && cleanBundle({ hash: 'x' }) === null);

    // 目録の名前と中身が合わなければ読まない
    await fs.writeFile(path.join(dataDir, BLOB_DIR, 'f'.repeat(64)), manifestText({ 'a.html': sha('x') }));
    t.ok('名前と中身のハッシュが合わない目録は読まない', (await readManifest(dataDir, 'f'.repeat(64))) === null && (await readManifest(dataDir, '../x')) === null);

    // 片付け: presents/*.jsonl に名前が出る束だけ残す
    await fs.mkdir(path.join(dataDir, 'presents'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'presents', 's1.jsonl'), JSON.stringify({ kind: 'visualization', bundle: cleanBundle(bundle) }) + '\n');
    const tempName = `${'e'.repeat(64)}.${'0'.repeat(12)}.tmp`;
    await fs.writeFile(path.join(dataDir, BLOB_DIR, tempName), 'half');
    const inGrace = await sweepVizBlobs({ dataDir });
    t.ok('猶予（1 時間）の内のものは消さない', inGrace.removed === 0);
    const later = () => Date.now() + 2 * 60 * 60 * 1000;
    const swept = await sweepVizBlobs({ dataDir, now: later });
    const left = await fs.readdir(path.join(dataDir, BLOB_DIR));
    const kept = new Set([bundle.hash, ...Object.values(manifest)]);
    t.ok('猶予を過ぎた、記録に名前が出ない束と書きかけの一時ファイルを消し、記録にある束（目録と中身）は残す',
      swept.removed > 0 && left.length === kept.size && left.every(name => kept.has(name)), `${left.length} / ${kept.size}`);
    await fs.rm(path.join(dataDir, 'presents'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'presents', 'unreadable.jsonl'), { recursive: true });
    const unreadable = await sweepVizBlobs({ dataDir, now: later });
    t.ok('記録が読めなければ片付けない', unreadable.removed === 0 && (await fs.readdir(path.join(dataDir, BLOB_DIR))).length === kept.size);

    // 新しい参照（記録の file.sha256。束の外の原本）も片付けで守る。大きい原本は目録として読まない
    {
      const dir = path.join(scratch, 'originals');
      await fs.mkdir(path.join(dir, 'presents'), { recursive: true });
      const source = path.join(scratch, 'original.bin');
      await fs.writeFile(source, Buffer.alloc(2 * 1024 * 1024, 7));
      const original = await storeOriginal(dir, source);
      const loose = await storeOriginal(dir, path.join(work, 'assets', 'a.png'));
      await fs.writeFile(path.join(dir, 'presents', 's.jsonl'), JSON.stringify({ kind: 'image', id: crypto.randomUUID(),
        file: { name: 'original.bin', mime: 'application/octet-stream', type: 'other', size: original.size, sha256: original.sha256, store: 'blob' } }) + '\n');
      const readsBefore = [];
      const realRead = fs.readFile;
      fs.readFile = (file, ...rest) => { readsBefore.push(String(file)); return realRead.call(fs, file, ...rest); };
      let swept;
      try { swept = await sweepVizBlobs({ dataDir: dir, now: () => Date.now() + 2 * 60 * 60 * 1000 }); } finally { fs.readFile = realRead; }
      const names = await fs.readdir(path.join(dir, BLOB_DIR));
      t.ok('記録の file.sha256 が指す原本は残し、どこからも指されない原本は消す',
        names.includes(original.sha256) && !names.includes(loose.sha256) && swept.removed === 1, names.join(','));
      t.ok('目録より大きい原本（2 MiB）は目録として丸ごと読まない', !readsBefore.some(file => file.endsWith(original.sha256)));
    }

    // 片付けの間隔（minIntervalMs）: 起動のたびに記録を全部読まない。間隔の内は記録を 1 つも開かず、間隔を過ぎたら片付ける
    {
      const DAY = 24 * 60 * 60 * 1000;
      const area = async name => {
        const dir = path.join(scratch, name);
        await fs.mkdir(path.join(dir, 'presents'), { recursive: true });
        await fs.mkdir(path.join(dir, 'conversations'), { recursive: true });
        return dir;
      };
      const html = (dir, text) => htmlOnlyBundle(dir, { entry: 'a.html', body: text, reason: 'legacy' });
      const blobsOf = b => [b.hash, ...b.files.map(f => f.sha256)];
      const listed = async dir => new Set((await fs.readdir(path.join(dir, BLOB_DIR))).filter(n => /^[0-9a-f]{64}$/.test(n)));
      const row = b => ({ kind: 'visualization', bundle: cleanBundle(b) });
      const same = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
      const markFile = dir => path.join(dir, BLOB_DIR, '.swept');
      const exists = file => fs.stat(file).then(() => true, () => false);
      // 記録のファイル（presents・conversations の下）を読んだ回数
      const reads = async fn => {
        const real = fs.readFile;
        let count = 0;
        fs.readFile = (file, ...rest) => { if (/[\\/](presents|conversations)[\\/]/.test(String(file))) count++; return real.call(fs, file, ...rest); };
        try { return { result: await fn(), count }; } finally { fs.readFile = real; }
      };
      const hour2 = () => Date.now() + 2 * 60 * 60 * 1000;           // 猶予（1 時間）を過ぎた時刻
      const week = () => Date.now() + 2 * 60 * 60 * 1000 + 8 * DAY;  // 間隔（7 日）を過ぎた時刻

      const dir = await area('gate');
      const used = await html(dir, '<p>used</p>'), usedInConversation = await html(dir, '<p>conversation</p>');
      const orphan1 = await html(dir, '<p>orphan1</p>');
      await fs.writeFile(path.join(dir, 'presents', 's1.jsonl'), JSON.stringify(row(used)) + '\n');
      const c1 = path.join(dir, 'conversations', 'c1.json');
      await writeConversationText(c1, JSON.stringify({ messages: [], presents: [row(usedInConversation)] }));   // 圧縮した形。ほかは前の版の平文
      for (let i = 0; i < 200; i++) await fs.writeFile(path.join(dir, 'conversations', `many-${i}.json`), JSON.stringify({ messages: [{ role: 'user', text: `m${i}` }], presents: [] }));
      const inUse = new Set([...blobsOf(used), ...blobsOf(usedInConversation)]);

      const first = await reads(() => sweepVizBlobs({ dataDir: dir, now: hour2, minIntervalMs: DAY * 7 }));
      t.ok('間隔を指定した最初の片付けは、記録を全部読み、使われている束（presents・conversations の記録）は残し、使われていない束を消す',
        first.count === 202 && first.result.removed === blobsOf(orphan1).length && same(await listed(dir), inUse), `read ${first.count}, removed ${first.result.removed}`);
      t.ok('片付けを終えたら、時刻を印に書く（束の数には数えない）',
        Number.isFinite(Number(await fs.readFile(markFile(dir), 'utf8'))) && first.result.kept === inUse.size, `kept ${first.result.kept}`);

      const orphan2 = await html(dir, '<p>orphan2</p>');
      const within = await reads(() => sweepVizBlobs({ dataDir: dir, now: hour2, minIntervalMs: DAY * 7 }));
      t.ok('間隔の内の片付けは、記録を 1 つも読まず何もしない（記録が 202 ファイルあっても、読んだのは 0）',
        within.count === 0 && within.result.skipped === true && within.result.removed === 0, `read ${within.count}`);
      t.ok('間隔の内は、使われていない束も消さない（次の間隔の片付けまで残る）', same(await listed(dir), new Set([...inUse, ...blobsOf(orphan2)])));

      const after = await reads(() => sweepVizBlobs({ dataDir: dir, now: week, minIntervalMs: DAY * 7 }));
      t.ok('間隔（7 日）を過ぎたら、また記録を読んで片付ける（使われている束は残し、使われていない束を消す）',
        after.count === 202 && after.result.removed === blobsOf(orphan2).length && same(await listed(dir), inUse) && !after.result.skipped, `read ${after.count}`);
      t.ok('印は片付けで消えず、残した束の数にも数えない', await exists(markFile(dir)) && after.result.kept === inUse.size, `kept ${after.result.kept}`);

      // 時計が戻って印が未来になっても、片付けが止まらない。印が壊れていても片付ける
      const orphan3 = await html(dir, '<p>orphan3</p>');
      await fs.writeFile(markFile(dir), String(Date.now() + 30 * DAY));
      const future = await sweepVizBlobs({ dataDir: dir, now: hour2, minIntervalMs: DAY * 7 });
      t.ok('印の時刻が未来（時計が戻った）なら、間隔を待たずに片付ける', !future.skipped && future.removed === blobsOf(orphan3).length && same(await listed(dir), inUse), `${future.removed}`);
      const orphan4 = await html(dir, '<p>orphan4</p>');
      await fs.writeFile(markFile(dir), 'not a time');
      const broken = await sweepVizBlobs({ dataDir: dir, now: hour2, minIntervalMs: DAY * 7 });
      t.ok('印が読めなければ片付ける', !broken.skipped && broken.removed === blobsOf(orphan4).length && same(await listed(dir), inUse), `${broken.removed}`);

      // 圧縮した会話のファイルが壊れていれば、何が使われているか分からないので 1 つも消さない
      const orphan5 = await html(dir, '<p>orphan5</p>');
      const packed = await fs.readFile(c1);
      await fs.writeFile(c1, packed.subarray(0, packed.length - 6));
      const damaged = await sweepVizBlobs({ dataDir: dir, now: week });
      t.ok('展開できない会話のファイルがあれば、何も片付けない', damaged.removed === 0 && same(await listed(dir), new Set([...inUse, ...blobsOf(orphan5)])), `${damaged.removed}`);
      const mark = Buffer.from(packed); mark[0] ^= 1;
      await fs.writeFile(c1, mark);
      const unmarked = await sweepVizBlobs({ dataDir: dir, now: week });
      t.ok('圧縮の印が 1 ビット違う会話のファイルがあっても、図は 1 つも消えない', unmarked.removed === 0 && same(await listed(dir), new Set([...inUse, ...blobsOf(orphan5)])), `${unmarked.removed}`);
      await fs.writeFile(c1, packed);
      await fs.writeFile(path.join(dir, 'presents', 'empty.jsonl'), '');   // 提示の記録は会話のファイルではない。空でも読む
      await sweepVizBlobs({ dataDir: dir, now: week });
      t.ok('ファイルが戻れば片付け、圧縮した会話が指す図は残る', same(await listed(dir), inUse));

      // 間隔を指定しなければ（0）、毎回片付け、印は書かない
      const plain = await area('gate-plain');
      const plainUsed = await html(plain, '<p>plain used</p>');
      await fs.writeFile(path.join(plain, 'presents', 's1.jsonl'), JSON.stringify(row(plainUsed)) + '\n');
      const p1 = await reads(() => sweepVizBlobs({ dataDir: plain, now: hour2 }));
      const p2 = await reads(() => sweepVizBlobs({ dataDir: plain, now: hour2 }));
      t.ok('間隔を指定しなければ、毎回記録を読み、印は書かない', p1.count === 1 && p2.count === 1 && !(await exists(markFile(plain))));

      // 記録が読めずにやめたときは印を書かない（次の起動でやり直す）
      const stuck = await area('gate-stuck');
      const stuckBundle = await html(stuck, '<p>stuck</p>');
      await fs.mkdir(path.join(stuck, 'presents', 'unreadable.jsonl'));
      const skippedRun = await sweepVizBlobs({ dataDir: stuck, now: hour2, minIntervalMs: DAY * 7 });
      t.ok('記録が読めずにやめたときは、何も消さず、印も書かない', skippedRun.removed === 0 && same(await listed(stuck), new Set(blobsOf(stuckBundle))) && !(await exists(markFile(stuck))));
      await fs.rm(path.join(stuck, 'presents', 'unreadable.jsonl'), { recursive: true });
      const retried = await sweepVizBlobs({ dataDir: stuck, now: hour2, minIntervalMs: DAY * 7 });
      t.ok('読めるようになった次の片付けは、間隔を待たずに片付け、印を書く', retried.removed === blobsOf(stuckBundle).length && await exists(markFile(stuck)));
    }

    // 前の版の記録（束の無い行）。読むときに HTML だけの束を付ける
    const sessionId = `viz-bundle-${Date.now()}`;
    await history.recordPresent(sessionId, { kind: 'visualization', caption: 'c', path: 'C:/w/old.html', content: '<p>old</p>' });
    try {
      const onRows = (await history.loadTranscript(sessionId, null)).presents;
      const onAgain = (await history.loadTranscript(sessionId, null)).presents;
      const stored = await history.readPresents(sessionId);
      t.ok('前の版の行に HTML だけの束（legacy）を付け、記録の行は書き換えない',
        onRows[0].bundle?.htmlOnly === true && onRows[0].bundle.reason === 'legacy' && onRows[0].bundle.entry === 'old.html'
        && onAgain[0].bundle.hash === onRows[0].bundle.hash && !stored[0].bundle);
    } finally {
      await history.forgetPresents(sessionId).catch(() => {});
    }

    // 集め役（core/visualize.mjs）: 入口を写して原本の情報（file）を載せ、束を作って行に載せる。本文（content）は載せない
    const ref = `${S}${JSON.stringify({ path: entry, title: 't' })}${E}`;
    const run = async deps => {
      const saved = [];
      const collector = createVisualizationCollector({ access, publish: p => saved.push(p), ...deps });
      collector.accept({ type: 'text.delta', text: ref }); collector.accept({ type: 'text.end' });
      await collector.close();
      return saved[0];
    };
    const withDir = await run({ dataDir });
    t.ok('集め役は束を作って行に載せ、本文の代わりに原本の情報（store: blob・sha256・大きさ）を載せる',
      withDir.bundle?.entry === 'chart.html' && paths(withDir.bundle) === 'assets/a.png,assets/deep/b.json,chart.html' && !('content' in withDir)
      && withDir.file?.store === 'blob' && withDir.file.type === 'html' && withDir.file.size === 24
      && withDir.file.sha256 === withDir.bundle.files.find(f => f.path === 'chart.html').sha256);
    const recorded = await history.recordPresent(`${sessionId}-2`, withDir);
    t.ok('記録の行は束と原本の情報と提示の id を持つ（決まった形で）', recorded.bundle?.hash === withDir.bundle.hash && recorded.bundle.files.length === 3
      && recorded.file?.sha256 === withDir.file.sha256 && /^[0-9a-f-]{36}$/.test(recorded.id) && !('content' in recorded));
    await history.forgetPresents(`${sessionId}-2`).catch(() => {});
    const failing = await run({ dataDir: path.join(scratch, 'not-a-dir', '\u0000') });
    t.ok('原本を写せなければ、消えずにエラーの札で出す', typeof failing.error === 'string' && !('bundle' in failing));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
