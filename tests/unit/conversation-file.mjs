// 会話の本文のファイル（core/conversation-file.mjs）: 圧縮した形で書き、平文も読み、壊れたファイルを空の会話として扱わない。
// 後半は core/conversations.mjs を通した確かめ（tests/lib/conversation-file-worker.mjs。データ置き場を作業用に向けるため別のプロセスで走らせる）
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { compressPlainFiles, contentLength, isCompressed, readConversationText, unpackSync, writeConversationText } from '../../core/conversation-file.mjs';

export const name = 'conversation-file';
export const title = '会話のファイルは zstd で圧縮して持ち、途中で落ちても・壊れても・平文が残っていても中身を失わない';

const failure = promise => promise.then(() => null, error => error);
const MARK = '.compressed';
const list = async dir => (await fs.readdir(dir)).filter(name => name !== MARK).sort();
const marked = async dir => (await fs.readdir(dir)).includes(MARK);
const body = (id, extra = '') => JSON.stringify({ messages: [{ role: 'user', uuid: id, text: `本文 ${id} 😀 ${extra}` }], presents: [] });
const noise = bytes => crypto.randomBytes(bytes).toString('hex');

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-conversation-file-'));
  const area = async label => { const dir = path.join(root, label); await fs.mkdir(dir); return dir; };
  /** 走らせる。replace は保存の列の代わりに、そのまま commit を呼ぶ */
  const compress = async (dir, { fresh = true, ...options } = {}) => { if (fresh) await fs.rm(path.join(dir, MARK), { force: true }); return compressPlainFiles({ dir, busy: () => false, replace: (_name, commit) => commit(), signal: new AbortController().signal, restRatio: 0, ...options }); };
  try {
    // ---- 書く・読む
    {
      const dir = await area('round-trip');
      const texts = ['{}', body('small'), body('odd', '\ud83d 孤立したサロゲート\u0000\u2028'), body('zeros', '0'.repeat(300_000)), body('large', noise(3_000_000))];
      let same = true, packed = true;
      for (const [i, text] of texts.entries()) {
        const file = path.join(dir, `${i}.json`);
        await writeConversationText(file, text);
        const raw = await fs.readFile(file), bytes = Buffer.from(text, 'utf8');
        same &&= (await readConversationText(file)) === bytes.toString('utf8') && unpackSync(raw).equals(bytes) && contentLength(raw) === bytes.length;
        packed &&= isCompressed(raw);
      }
      t.ok('書いたものは圧縮した形になり、読むと同じバイト列に戻る（空・絵文字・大きい本文）', same && packed);
      const plain = path.join(dir, 'plain.json');
      await fs.writeFile(plain, texts[1]);
      t.ok('前の版が書いた平文もそのまま読める', (await readConversationText(plain)) === texts[1]);
      await writeConversationText(plain, texts[2]);
      t.ok('平文のファイルに保存すると、同じ名前のまま圧縮した形に置き換わる（2 つの形が並ばない）',
        isCompressed(await fs.readFile(plain)) && (await list(dir)).join() === '0.json,1.json,2.json,3.json,4.json,plain.json');
      t.ok('無いファイルは ENOENT のまま', (await failure(readConversationText(path.join(dir, 'none.json'))))?.code === 'ENOENT');
    }

    // ---- 壊れたファイル
    {
      const dir = await area('damaged');
      const file = path.join(dir, 'a.json');
      await writeConversationText(file, body('a', noise(200_000)));
      const good = await fs.readFile(file);
      const flipped = Buffer.from(good); flipped[good.length >> 1] ^= 1;
      const lying = Buffer.from(good); lying[6] ^= 1;
      // 長さの欄（8 バイト）が、あり得ない大きさを指す
      const huge = Buffer.concat([good.subarray(0, 4), Buffer.from([0xe4]), Buffer.alloc(8, 0xff), good.subarray(9)]);
      // 長さを書いていない zstd（この版は必ず書く）
      const unsized = await promisify(zlib.zstdCompress)(Buffer.from(body('a')), {});
      const cases = { 途中で切れた: good.subarray(0, good.length >> 1), 末尾の数十バイトが無い: good.subarray(0, good.length - 40), 先頭の印だけ: good.subarray(0, 4),
        中身が変わった: flipped, 長さの欄が変わった: lying, 長さの欄があり得ない: huge, 長さの欄が無い: unsized };
      for (const [label, bytes] of Object.entries(cases)) {
        await fs.writeFile(file, bytes);
        const error = await failure(readConversationText(file));
        let sync = null; try { unpackSync(bytes); } catch (e) { sync = e; }
        t.ok(`壊れたファイルは投げる: ${label}`, error?.code === 'CONVERSATION_DAMAGED' && sync?.code === 'CONVERSATION_DAMAGED', String(error?.message));
      }
    }

    // ---- 圧縮の印の壊れ: 平文として返さない（返すと、図の片付けが参照を見失う）
    {
      const dir = await area('mark');
      const file = path.join(dir, 'a.json');
      await writeConversationText(file, body('a', noise(2000)));
      const good = await fs.readFile(file);
      const passed = [];
      for (let bit = 0; bit < 32; bit++) {
        const bytes = Buffer.from(good); bytes[bit >> 3] ^= 1 << (bit & 7);
        await fs.writeFile(file, bytes);
        let sync = null; try { unpackSync(bytes); } catch (e) { sync = e; }
        if ((await failure(readConversationText(file)))?.code !== 'CONVERSATION_DAMAGED' || sync?.code !== 'CONVERSATION_DAMAGED') passed.push(bit);
      }
      t.ok('圧縮の印（4 バイト）のどの 1 ビットが違っても投げる', passed.length === 0, passed.join());
      await fs.writeFile(file, '');
      t.ok('空のファイルも投げる', (await failure(readConversationText(file)))?.code === 'CONVERSATION_DAMAGED');
    }

    // ---- 途中で落ちた・書けなかった
    {
      const dir = await area('write-failure');
      const file = path.join(dir, 'a.json');
      await fs.writeFile(file, body('before'));
      const real = { rename: fs.rename, writeFile: fs.writeFile, readFile: fs.readFile };
      const failing = async (method, replacement) => {
        fs[method] = replacement;
        try { return await failure(writeConversationText(file, body('after'))); } finally { fs[method] = real[method]; }
      };
      const intact = async () => (await fs.readFile(file, 'utf8')) === body('before') && (await list(dir)).join() === 'a.json';
      const full = await failing('writeFile', async (tmp, data, options) => { await real.writeFile(tmp, data.subarray(0, 10), options); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
      t.ok('容量不足で書けなければ、元のファイルが残り、書きかけは消える', full?.code === 'ENOSPC' && await intact());
      const wrong = await failing('writeFile', (tmp, data, options) => real.writeFile(tmp, data.subarray(0, data.length - 8), options));
      t.ok('書いたものを読み戻して元と違えば、置き換えない', wrong?.code === 'CONVERSATION_DAMAGED' && await intact(), String(wrong?.message));
      const rename = await failing('rename', async () => { throw Object.assign(new Error('io'), { code: 'EIO' }); });
      t.ok('名前の置き換えに失敗しても、元のファイルが残る', rename?.code === 'EIO' && await intact());
    }

    // ---- 今あるファイルを少しずつ変える
    {
      const dir = await area('convert');
      const put = (file, data) => fs.writeFile(path.join(dir, file), data);
      const get = file => fs.readFile(path.join(dir, file));
      const plain = { 'a.json': body('a'), 'b.json': body('b', noise(400_000)), 'busy.json': body('busy') };
      for (const [file, text] of Object.entries(plain)) await put(file, text);
      await writeConversationText(path.join(dir, 'done.json'), body('done'));
      const done = await get('done.json');
      await put('cut.json', body('cut').slice(0, -4));
      await put('empty.json', '');
      await put('note.txt', '{}');
      const id = () => crypto.randomUUID();
      const old = `a.json.${id()}.tmp`, orphan = `gone.json.${id()}.tmp`, fresh = `b.json.${id()}.tmp`;
      for (const file of [old, orphan, fresh]) await put(file, 'partial');
      const past = new Date(Date.now() - 3_600_000);
      for (const file of [old, orphan]) await fs.utimes(path.join(dir, file), past, past);
      const result = await compress(dir, { busy: file => file === 'busy.json', startedAt: Date.now() - 60_000 });
      t.ok('平文のファイルを圧縮し、展開すると元のバイト列に戻る', result.converted === 2 && result.failed === 0 && isCompressed(await get('a.json')) && isCompressed(await get('b.json'))
        && unpackSync(await get('a.json')).equals(Buffer.from(plain['a.json'])) && unpackSync(await get('b.json')).equals(Buffer.from(plain['b.json'])), JSON.stringify(result));
      t.ok('使っている会話・圧縮済み・途中で切れた・空・会話でないファイルには触らない', (await get('busy.json')).toString() === plain['busy.json'] && (await get('done.json')).equals(done)
        && (await get('cut.json')).toString() === body('cut').slice(0, -4) && (await get('empty.json')).length === 0 && (await get('note.txt')).toString() === '{}');
      const after = await list(dir);
      t.ok('前の起動が残した書きかけだけを消す（本体が無いもの・この起動のものは残す）', !after.includes(old) && after.includes(orphan) && after.includes(fresh), after.join());
      t.ok('平文が残っていれば印を置かない', !(await marked(dir)));
      const again = await compress(dir);
      t.ok('次の起動は残りだけをやる（前に使っていた会話）', again.converted === 1 && unpackSync(await get('busy.json')).equals(Buffer.from(plain['busy.json'])), JSON.stringify(again));
      const isMarked = await marked(dir);
      const stale = `a.json.${id()}.tmp`;
      await put(stale, 'partial');
      await fs.utimes(path.join(dir, stale), past, past);
      const opened = [], realOpen = fs.open;
      fs.open = (...args) => { opened.push(args[0]); return realOpen.apply(fs, args); };
      try { await compress(dir, { fresh: false }); } finally { fs.open = realOpen; }
      t.ok('全部済めば印を置き、次からは会話のファイルを開かない。書きかけは片付ける', isMarked && opened.length === 0 && !(await list(dir)).includes(stale), opened.join());
      t.ok('置き場が無ければ何もしない', (await compress(path.join(root, 'nothing'))).converted === 0);
    }

    // ---- 変えている間の保存・削除・停止・失敗
    {
      const dir = await area('race');
      const file = path.join(dir, 'a.json');
      await fs.writeFile(file, body('old'));
      const saved = await compress(dir, { replace: async (_name, commit) => { await writeConversationText(file, body('new')); return commit(); } });
      t.ok('圧縮している間に保存された会話を、古い中身で上書きしない', saved.converted === 0 && (await readConversationText(file)) === body('new'));
      await fs.writeFile(file, body('old'));
      const removed = await compress(dir, { replace: async (_name, commit) => { await fs.rm(file); return commit(); } });
      t.ok('圧縮している間に消された会話を、作り直さない', removed.converted === 0 && removed.failed === 0 && (await list(dir)).length === 0, JSON.stringify(removed));

      const stop = new AbortController();
      for (let i = 0; i < 4; i++) await fs.writeFile(path.join(dir, `${i}.json`), body(String(i)));
      const stopped = await compress(dir, { signal: stop.signal, restRatio: 1e9, replace: async (_name, commit) => { const done = await commit(); stop.abort(); return done; } });
      t.ok('止めると、休んでいる途中でもすぐ終わり、残りは平文のまま（印も置かない）', stopped.converted === 1 && !(await marked(dir)) && (await compress(dir)).converted === 3);

      const broken = await area('failing');
      for (let i = 0; i < 9; i++) await fs.writeFile(path.join(broken, `${i}.json`), body(String(i)));
      let calls = 0;
      const failed = await compress(broken, { replace: async () => { calls++; throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } });
      const names = await list(broken);
      t.ok('失敗が続けばあきらめ、印を置かない。元のファイルは全部そのまま', !(await marked(broken)) && failed.failed === 5 && calls === 5 && names.length === 9
        && (await Promise.all(names.map(async (n, i) => (await fs.readFile(path.join(broken, n), 'utf8')) === body(String(i))))).every(Boolean), JSON.stringify(failed));
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }

  const worker = fileURLToPath(new URL('../lib/conversation-file-worker.mjs', import.meta.url));
  const run = await promisify(execFile)(process.execPath, [worker], { timeout: 60_000 })
    .catch(error => ({ stdout: error.stdout ?? '', stderr: `${error.stderr ?? ''}\n${error.message}` }));
  for (const [key, label] of [
    ['save', '会話の保存は圧縮した形で書き、開き直すと発言・提示・末尾の控えが戻る'],
    ['damaged', '壊れた会話は空として開かず、ほかの会話の保存でも上書きしない'],
    ['background', '裏の圧縮は、読み込んでいる会話を飛ばし、ほかを圧縮する。開き直すと全部読める'],
    ['delete', '裏の圧縮の間に消した会話のファイルは戻らない'],
    ['branch', '圧縮した会話から分岐・引き継ぎができ、発言が欠けない'],
  ]) t.ok(label, run.stdout.includes(`${key} contracts passed`), `${run.stdout}\n${run.stderr ?? ''}`.slice(-3000));
}
