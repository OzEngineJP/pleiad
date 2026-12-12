// PC の中の聞き取り（core/voice/stt-local.mjs・model-download.mjs）: モデルの取得は「全体の時間」ではなく「データが一定時間届かない」で止める・
// 置いてあるファイルは大きさだけ見る・新しい通話の始まりで使えなかった理由を忘れる・列で待つ間に止められた読みは推論へ進まない。
// モデルは偽の取得（偽の fetch）、推論の子は tests/lib/fake-stt-runner.mjs で見る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ensureModelFiles } from '../../core/voice/model-download.mjs';
import { createLocalStt } from '../../core/voice/stt-local.mjs';

export const name = 'stt-local';
export const title = '聞き取り（PC の中）: 取得は届かない時間で止める（遅くても進めば続ける）・置いたファイルは大きさだけ見る・通話の始まりで試し直す・止めた読みは推論しない';

const RUNNER = new URL('../lib/fake-stt-runner.mjs', import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const entry = (content) => ({ file: 'model.bin', url: 'https://models.invalid/model.bin', sha256: sha(content), bytes: content.length });

/** 偽の取得。pieces を gapMs おきに返し、stallAfter 個目のあとは止まる（signal が止めるまで待つ） */
function fakeFetch(content, { pieces = 1, gapMs = 0, stallAfter = Infinity, fail = false } = {}) {
  const calls = [];
  const impl = async (url, { signal } = {}) => {
    calls.push(url);
    if (fail) throw Object.assign(new Error('network down'), { code: 'download' });
    const size = Math.ceil(content.length / pieces);
    return { ok: true, status: 200, body: (async function* () {
      for (let i = 0; i < pieces; i++) {
        if (i >= stallAfter) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        if (gapMs) await sleep(gapMs);
        yield content.subarray(i * size, (i + 1) * size);
      }
    })() };
  };
  return { impl, calls };
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-stt-local-'));
  const content = Buffer.from('x'.repeat(600));
  try {
    // ---- 取得: 届かなければ止める・遅くても進めば続ける
    {
      const dir = path.join(root, 'stall');
      const stalled = fakeFetch(content, { pieces: 4, stallAfter: 2 });
      const error = await ensureModelFiles({ dir, files: [entry(content)], fetch: stalled.impl, stallMs: 60 }).then(() => null, (e) => e);
      t.ok('取得: データが届かないまま stallMs たったら止める（code は download）', error?.code === 'download');
      t.ok('取得: 止めたあとに .part もファイルも残さない', !fs.existsSync(dir) || fs.readdirSync(dir).length === 0);

      const slow = fakeFetch(content, { pieces: 6, gapMs: 40 });
      const started = Date.now();
      await ensureModelFiles({ dir: path.join(root, 'slow'), files: [entry(content)], fetch: slow.impl, stallMs: 120 });
      t.ok('取得: 全体では stallMs を超えても、データが届き続けるなら最後まで取る', Date.now() - started > 120 && fs.readFileSync(path.join(root, 'slow', 'model.bin')).equals(content));
    }

    // ---- 置いてあるファイルは大きさだけ見る（sha256 は取ったときに確かめた）
    {
      const dir = path.join(root, 'cached');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'model.bin'), Buffer.from('y'.repeat(600)));   // 中身は違うが大きさは同じ
      const first = fakeFetch(content);
      await ensureModelFiles({ dir, files: [entry(content)], fetch: first.impl });
      t.ok('置いてあるファイル: 大きさが合えば読み直さず取り直さない', first.calls.length === 0);
      fs.writeFileSync(path.join(dir, 'model.bin'), Buffer.from('z'.repeat(10)));
      await ensureModelFiles({ dir, files: [entry(content)], fetch: first.impl });
      t.ok('置いてあるファイル: 大きさが違えば取り直す（取ったあとは sha256 が合う中身）', first.calls.length === 1 && fs.readFileSync(path.join(dir, 'model.bin')).equals(content));
      const wrong = fakeFetch(Buffer.from('w'.repeat(600)));
      const mismatch = await ensureModelFiles({ dir: path.join(root, 'wrong'), files: [entry(content)], fetch: wrong.impl }).then(() => null, (e) => e);
      t.ok('取得: 大きさが合っても sha256 が違えば置かない', mismatch?.code === 'checksum' && !fs.existsSync(path.join(root, 'wrong', 'model.bin')));
    }

    // ---- 通話の始まりで試し直す・止めた読みは推論しない
    {
      const callLog = path.join(root, 'calls.log');
      process.env.PLEIAD_STT_CALL_LOG = callLog;
      const calls = () => (fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').split('\n').filter(Boolean) : []);
      const pcm = Buffer.alloc(3200);
      const net = fakeFetch(content, { fail: true });
      const stt = createLocalStt({ dir: path.join(root, 'local'), model: { id: 'fake', dirName: 'fake', files: [entry(content)] }, runner: RUNNER, fetch: net.impl });
      try {
        const first = await stt.transcribe(pcm, 'stream').then(() => null, (e) => e);
        t.ok('試し直し: 取得に失敗した読みは code 付きで失敗し、状態は unavailable', first?.code === 'download' && stt.state === 'unavailable' && net.calls.length === 1);
        const second = await stt.transcribe(pcm, 'stream').then(() => null, (e) => e);
        t.ok('試し直し: 同じ通話の中の次の読みは、取得をやり直さずに失敗する', second?.code === 'download' && net.calls.length === 1);

      } finally { await stt.close(); }

      let online = false;
      const flaky = { calls: 0, impl: async (url, init) => { flaky.calls++; return (online ? fakeFetch(content) : fakeFetch(content, { fail: true })).impl(url, init); } };
      const again = createLocalStt({ dir: path.join(root, 'again'), model: { id: 'fake2', dirName: 'fake2', files: [entry(content)] }, runner: RUNNER, fetch: flaky.impl });
      try {
        await again.transcribe(pcm, 'stream').then(() => null, () => null);
        online = true;
        const stillDown = await again.transcribe(pcm, 'stream').then(() => null, (e) => e);
        t.ok('試し直し: 回線が戻っても、同じ通話の中（begin の前）は試し直さない', stillDown?.code === 'download' && flaky.calls === 1);
        again.begin();
        const back = await again.transcribe(pcm, 'stream');
        t.ok('試し直し: 新しい通話・録音の始まり（begin）で試し直し、聞き取れる', typeof back.text === 'string' && back.text.length > 0 && flaky.calls === 2 && again.state === 'ready');
      } finally { await again.close(); }

      fs.rmSync(callLog, { force: true });
      const live = createLocalStt({ dir: path.join(root, 'live'), model: { id: 'fake3', dirName: 'fake3', files: [] }, runner: RUNNER });
      try {
        const controller = new AbortController();
        const kept = live.transcribe(pcm, 'stream');
        const dropped = live.transcribe(pcm, 'stream', { signal: controller.signal });
        controller.abort();
        const result = await dropped.then(() => null, (e) => e);
        await kept;
        t.ok('止めた読み: 列で待つ間に signal が止まった読みは AbortError で捨て、推論へ進まない', result?.name === 'AbortError' && calls().filter((c) => c === 'transcribe').length === 1);
        const pre = await live.transcribe(pcm, 'stream', { signal: controller.signal }).then(() => null, (e) => e);
        t.ok('止めた読み: 最初から止まっている読みも、子へ頼まない', pre?.name === 'AbortError' && calls().filter((c) => c === 'transcribe').length === 1);
      } finally { await live.close(); delete process.env.PLEIAD_STT_CALL_LOG; }
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
