// 聞き取りの 2B（Cohere Transcribe 2.0・GPU）: core/voice/stt-speech.mjs・stt-router.mjs・speech-gpu.mjs・host.mjs の stt 状態・settings.mjs。
// worker は tests/lib/fake-stt-speech.mjs（実際のパイプ越しの偽物）、取得は偽の fetch、Nano は偽物で見る。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createVoiceHost } from '../../core/voice/host.mjs';
import { DEFAULTS, LOCAL_STT_2B, LOCAL_STT_NANO, normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { createGpuProbe } from '../../core/voice/speech-gpu.mjs';
import { createSpeechStt } from '../../core/voice/stt-speech.mjs';
import { createSttRouter } from '../../core/voice/stt-router.mjs';
import { STT_2B_MODEL } from '../../core/voice/stt-model.mjs';

export const name = 'voice-stt-2b';
export const title = '聞き取り 2B（GPU）: 取得・読み込み・分割送信・中止・死んだら Nano へ・無使用で解放・設定と状態';

const fake = fileURLToPath(new URL('../lib/fake-stt-speech.mjs', import.meta.url));
const device = { kind: 'gpu', name: 'Vulkan0', description: 'NVIDIA GPU', memory_free: 1 };
const sha256 = createHash('sha256').update('test').digest('hex');
const spec = { id: 'cohere-transcribe-2.0', dirName: 'cohere-transcribe-2.0', files: [{ file: 'test.gguf', bytes: 4, sha256, url: 'https://example.invalid/model' }] };
const pcm = (bytes, tag = 0) => { const b = Buffer.alloc(bytes); b[0] = tag; return b; };

export default async function (t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-stt2b-'));
  const dir = path.join(dataDir, 'voice-models', spec.dirName, sha256);
  const children = [];
  let mode = 'normal', downloads = 0, probes = 0;
  const logs = [];
  const gpu = () => createGpuProbe({ executable: process.execPath, platform: 'win32', arch: 'x64', devices: async () => { probes++; return [device]; } });
  function create(overrides = {}) {
    return createSpeechStt({
      dataDir, executable: process.execPath, gpu: gpu(), model: spec, loadMs: 3000, requestMs: 3000, exitMs: 200,
      fetch: async () => { downloads++; return new Response('test'); },
      log: (event, data) => logs.push([event, data]),
      spawnWorker(executable, args, opts) {
        assert.equal(args[3], 'Vulkan0');
        assert.equal(opts.shell, false);
        const child = spawn(executable, [fake, mode, ...args], opts);
        children.push(child);
        return child;
      },
      ...overrides,
    });
  }
  try {
    // ---- GPU が無ければ取得も起動もしない。読みは起こさない
    {
      const none = createSpeechStt({ dataDir, executable: process.execPath, model: spec, gpu: createGpuProbe({
        executable: process.execPath, platform: 'win32', arch: 'x64', devices: async () => [{ ...device, kind: 'cpu' }] }),
        fetch: async () => { downloads++; return new Response('test'); } });
      await assert.rejects(none.start(), { code: 'no-gpu' });
      await assert.rejects(none.transcribe(pcm(64)), { code: 'not-ready' });
      assert.equal(none.failure, 'no-gpu');
      t.ok('GPU が無ければ取得も起動もせず、読みは not-ready（Nano に任せる）', downloads === 0 && children.length === 0 && !none.ready);
    }

    // ---- 取得 → 読み込み → 読み（分割送信・言語）
    const client = create();
    assert.equal(client.status().downloadBytes, 4);
    await Promise.all([client.start(), client.start()]);
    assert.deepEqual([downloads, children.length, probes], [1, 1, 2]);
    assert.equal(client.ready, true);
    assert.equal(client.status().downloadBytes, 0);
    assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /Apache License/);
    const small = await client.transcribe(pcm(3200), { language: 'ja' });
    const big = await client.transcribe(pcm(200_000), { language: 'sw' });
    assert.deepEqual([small.text, small.audioMs, small.model], ['ja:3200', 100, 'cohere-transcribe-2.0']);
    t.ok('取得を 1 回にまとめ、読み込み後は PCM を 64KB ごとに送って読む（対応しない言語は auto）', big.text === 'auto:200000');

    // 同時の読みは worker が 1 つずつ。返りは順に、取り違えない
    const both = await Promise.all([client.transcribe(pcm(640), { language: 'en' }), client.transcribe(pcm(1280), { language: 'ja' })]);
    t.ok('同時の読みはどちらも正しい結果を返す', both[0].text === 'en:640' && both[1].text === 'ja:1280');

    // ---- 中止: 取り消しを送り、終端を待って次の読みに進む
    const stop = new AbortController();
    const hanging = client.transcribe(pcm(64, 3), { signal: stop.signal });
    const after = client.transcribe(pcm(320), { language: 'ja' });
    await delay(30);
    stop.abort();
    await assert.rejects(hanging, { name: 'AbortError' });
    assert.equal((await after).text, 'ja:320');
    t.ok('止めた読みは AbortError で、worker は生きたまま次の読みが通る', client.ready);

    // ---- 読みの失敗は throw（呼び側が Nano に切り替える）。worker の死は ready を落とし、理由を持つ
    await assert.rejects(client.transcribe(pcm(64, 2)), { code: 'transcribe' });
    assert.equal(client.ready, true);
    const dead = client.transcribe(pcm(64, 1));
    await assert.rejects(dead, { code: 'exit' });
    await delay(20);
    assert.deepEqual([client.ready, client.failure], [false, 'exit']);
    await assert.rejects(client.transcribe(pcm(64)), { code: 'not-ready' });
    const spawned = children.length;
    client.begin();   // 新しい通話: 失敗を忘れて試し直す
    await client.start();
    assert.equal(children.length, spawned + 1);
    t.ok('worker が死んだら not-ready になり、次の begin で試し直す（重みは取り直さない）', client.ready && downloads === 1);

    // ---- 起動の失敗: CPU 応答・読み込み側の fatal・種類違い・時間切れ。通話は止めず、理由が出る
    const before = children.length;
    for (const [badMode, code] of [['cpu', 'protocol'], ['synthesis', 'protocol'], ['fatal', 'load'], ['silent', 'timeout']]) {
      mode = badMode;
      const bad = create({ loadMs: 300 });
      await assert.rejects(bad.start(), { code });
      assert.deepEqual([bad.ready, bad.failure], [false, code]);
      await bad.close();
    }
    t.ok('CPU・種類違い・fatal・読み込みの時間切れは失敗にして、試験の worker を残さない',
      children.length === before + 4 && children.slice(before).every(c => c.exitCode !== null || c.signalCode));
    assert.equal(fs.readFileSync(path.join(dir, 'test.gguf'), 'utf8'), 'test');

    // ---- 大きさが同じ破損は、読み込み失敗のときだけ消す
    mode = 'fatal';
    fs.writeFileSync(path.join(dir, 'test.gguf'), 'xxxx');
    const corrupt = create();
    await assert.rejects(corrupt.start(), { code: 'checksum' });
    assert.equal(fs.existsSync(path.join(dir, 'test.gguf')), false);
    t.ok('読み込みに失敗し、同じ大きさの破損なら消して checksum を返す（取り直しは次の begin）', corrupt.failure === 'checksum');
    await corrupt.close();

    // ---- 取得の失敗
    mode = 'normal';
    const offline = create({ fetch: async () => new Response('x'), downloadStallMs: 50 });
    await assert.rejects(offline.start(), { code: 'download' });
    assert.equal(offline.status().phase, 'failed');
    await offline.close();
    const fresh = create();
    await fresh.start();
    assert.equal(downloads, 2);
    await fresh.close();

    // ---- 1 回の読みの時間切れは max(下限, 音の長さ)。下限（requestMs）より長い音は、その長さまで待つ
    for (const [bytes, wait] of [[64, 200], [64_000, 2000]]) {   // 64000 バイト = 2 秒の音
      const slow = create({ requestMs: 200 });
      await slow.start();
      const startedAt = Date.now();
      await assert.rejects(slow.transcribe(pcm(bytes, 3)), { code: 'timeout' });
      const took = Date.now() - startedAt;
      assert.ok(took >= wait - 20 && took < wait + 800, `${bytes} バイトの時間切れが ${took} ms（期待 約 ${wait} ms）`);
      assert.deepEqual([slow.ready, slow.failure], [false, 'timeout']);
      await slow.close();
    }
    t.ok('返事が来ない読みは max(下限, 音の長さ) で失敗にする（長い音は音の長さまで待つ）', true);

    // ---- 無使用で止めて GPU を放す。読みの最中は止めない。止めたあとの読みは起こさない
    const idle = create({ idleMs: 120 });
    await idle.start();
    const worker = children.at(-1);
    const closed = once(worker, 'close');
    await delay(60);
    await idle.transcribe(pcm(64));
    await delay(80);
    assert.equal(idle.ready, true);
    await closed;
    assert.equal(worker.exitCode, 0);
    assert.equal(idle.ready, false);
    await assert.rejects(idle.transcribe(pcm(64)), { code: 'not-ready' });
    t.ok('使うたびに無使用の時計を戻し、使われなければ worker を終わらせる（読みでは起こさない）', idle.status().phase === 'idle');
    await idle.close();

    // ---- 終了: 入力を閉じても終わらない worker は期限で落とす。進行中の読みは止まる
    mode = 'ignore-eof';
    const stubborn = create({ exitMs: 50 });
    await stubborn.start();
    const running = stubborn.transcribe(pcm(64, 3));
    await delay(20);
    await Promise.all([stubborn.close(), assert.rejects(running)]);
    t.ok('入力を閉じても終わらない worker は期限で終了させ、進行中の読みは失敗にする', children.at(-1).exitCode !== null || children.at(-1).signalCode);
    mode = 'normal';

    // ---- GPU の確認は Qwen と分け合う（同時に 2 回走らせない）
    {
      let count = 0;
      const shared = createGpuProbe({ executable: process.execPath, platform: 'win32', arch: 'x64', devices: async () => { count++; await delay(10); return [device]; } });
      await Promise.all([shared.probe(), shared.probe(), shared.probe()]);
      await shared.probe();
      await shared.probe({ refresh: true });
      t.ok('GPU の確認は同時の呼び出しをまとめ、結果を覚え、refresh のときだけ取り直す', count === 2 && shared.value.supported);
    }

    // ---- 確かめられなかった回は覚えない。内訳を記録に残し、次の確認で取り直す
    {
      const answers = [
        { stopped: true, exitCode: null }, { startError: new Error('spawn'), exitCode: null }, { exitCode: 3 },
        { exitCode: 0, stdout: 'not json' }, { exitCode: 0, stdout: JSON.stringify({ devices: [device] }) }, { exitCode: 3 },
      ];
      let asked = 0;
      const causes = [];
      const flaky = createGpuProbe({ executable: process.execPath, platform: 'win32', arch: 'x64',
        runProbe: async () => answers[asked++], log: (event, data) => causes.push([event, data.cause, data.exitCode]) });
      for (let i = 0; i < 4; i++) {
        assert.deepEqual(await flaky.probe(), { supported: false, reason: 'probe' });
        assert.equal(flaky.value, undefined);
      }
      assert.equal((await flaky.probe()).supported, true);
      await flaky.probe();
      assert.equal(asked, 5);
      assert.deepEqual(causes, [['timeout', null], ['spawn', null], ['exit', 3], ['output', 0]].map(c => ['voice.gpu.probe_failed', ...c]));
      assert.equal((await flaky.probe({ refresh: true })).reason, 'probe');
      t.ok('確かめられなかった回は覚えずに取り直し（時間切れ・起こせない・終了コード・読めない出力を記録）、前に分かった結果は消さない',
        flaky.value.supported === true);
    }

    // ---- 振り分け
    {
      const calls = [];
      let inFlight = 0, maxInFlight = 0;
      const nano = {
        model: 'nano', state: 'ready', failure: null,
        begin(options) { calls.push(['nano.begin', !!options.onStatus]); },
        async transcribe(_pcm, kind, options) {
          inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
          await delay(10);
          inFlight--;
          return { text: 'nano:' + (options.language ?? ''), model: 'nano', words: [] };
        },
        async close() { calls.push(['nano.close']); },
      };
      let selected = false;
      const speech = create();
      const routerLogs = [];
      const router = createSttRouter({ nano, speech, selected: () => selected, log: (e, d) => routerLogs.push([e, d]) });
      await speech.start();
      assert.equal(router.model, 'nano');
      assert.equal((await router.transcribe(pcm(3200), 'stream', { language: 'ja' })).model, 'nano');
      selected = true;
      const high = await router.transcribe(pcm(3200), 'stream', { language: 'ja' });
      assert.deepEqual([high.text, high.model, high.audioMs, high.words, router.model, router.state], ['ja:3200', 'cohere-transcribe-2.0', 100, [], 'cohere-transcribe-2.0', 'ready']);
      t.ok('選ばれていなければ Nano、選ばれて worker が用意できていれば 2B で読む', true);

      // 2B の読みが失敗したら、その 1 回は Nano で読む（通話は止めない）
      const viaNano = await router.transcribe(pcm(64, 2), 'stream', { language: 'ja' });
      assert.equal(viaNano.model, 'nano');
      assert.ok(routerLogs.some(([e]) => e === 'voice.stt2b.fallback'));
      // 止められた読みは Nano に回さない
      const ac = new AbortController();
      const stopped = router.transcribe(pcm(64, 3), 'stream', { signal: ac.signal });
      await delay(20);
      ac.abort();
      await assert.rejects(stopped, { name: 'AbortError' });
      // 死んだら Nano
      await assert.rejects(speech.transcribe(pcm(64, 1)), { code: 'exit' });
      await delay(20);
      assert.equal(router.model, 'nano');
      assert.equal((await router.transcribe(pcm(3200), 'stream', {})).model, 'nano');
      t.ok('2B の失敗は Nano で読み直し、止めた読みは回さず、worker が死んだら以後 Nano', routerLogs.length === 1);

      // 推論は 1 列
      await Promise.all([1, 2, 3, 4].map(() => router.transcribe(pcm(64), 'stream', {})));
      assert.equal(maxInFlight, 1);
      t.ok('通話・ノートの推論は 1 列に並ぶ', true);

      // begin: 2B が読めるまでは Nano の用意を知らせ、読めるようになったら ready を知らせ、Nano は用意しない
      const statuses = [];
      calls.length = 0;
      router.begin({ onStatus: s => statuses.push(s.status) });
      assert.deepEqual(calls, [['nano.begin', true]]);
      await speech.start();
      selected = true;
      calls.length = 0;
      router.begin({ onStatus: s => statuses.push(s.status) });
      assert.deepEqual([calls, statuses], [[], ['ready']]);   // 2B が読めるあいだ Nano は用意しない
      selected = false;
      calls.length = 0;
      router.begin({ onStatus: () => {} });
      assert.deepEqual(calls, [['nano.begin', true]]);
      t.ok('begin: 2B が読めない間は Nano の進み具合を知らせ、読めるときは ready を知らせる', true);

      await router.close();
      await assert.rejects(router.transcribe(pcm(64)), { code: 'closed' });
      assert.equal(speech.ready, false);
    }

    // ---- 設定: 既定（おまかせ）・標準（Nano）・2B の 3 つ。前の版の標準の値は既定として読む
    {
      assert.equal(normalizeVoiceSettings({}).sttModel, DEFAULTS.sttModel);
      assert.equal(normalizeVoiceSettings({ sttModel: LOCAL_STT_NANO }).sttModel, LOCAL_STT_NANO);
      assert.equal(normalizeVoiceSettings({ sttModel: LOCAL_STT_2B }).sttModel, LOCAL_STT_2B);
      assert.equal(normalizeVoiceSettings({ sttModel: 'cohere/transcribe-2-nano' }).sttModel, DEFAULTS.sttModel);
      assert.equal(normalizeVoiceSettings({ sttModel: 'local/whisper' }).sttModel, DEFAULTS.sttModel);
      t.ok('設定: sttModel は既定（おまかせ）・標準（Nano）・2B。前の版の値や知らない値は既定に戻す',
        DEFAULTS.sttModel === 'cohere/transcribe-2-nano' && LOCAL_STT_NANO === 'local/cohere-transcribe-2-nano');
    }

    // ---- 重みの固定（ピン）
    {
      const [file] = STT_2B_MODEL.files;
      t.ok('2B の重みは固定した版・バイト数・SHA-256 で取る', /\/resolve\/[0-9a-f]{40}\//.test(file.url) && /^[0-9a-f]{64}$/.test(file.sha256) && file.bytes > 1e9);
    }

    // ---- host の状態: 対応する GPU があれば既定（おまかせ）で 2B を使い、標準を選んだら止める。activeModel は実際に読んでいる方
    {
      const events = [];
      let ready = false, supported = true;
      const speech = {
        id: 'cohere-transcribe-2.0',
        get ready() { return ready; },
        probe: async () => ({ supported, device: supported ? 'Vulkan0' : undefined }),
        status: () => ({ phase: ready ? 'ready' : 'idle', preparing: false, downloadBytes: ready ? 0 : 1_223_161_888 }),
        start: async options => { events.push(['start', options.refresh]); },
        stop: async () => { events.push(['stop']); },
        begin() {}, close: async () => {}, transcribe: async () => ({ text: '', model: 'x', tookMs: 0, audioMs: 0 }),
      };
      let voice = {};
      const nano = { model: 'nano', state: 'ready', failure: null, begin() {}, transcribe: async () => ({ text: '' }), close: async () => {} };
      const host = createVoiceHost({ dataDir, env: { PLEIAD_VOICE_MODEL: 'off', PLEIAD_TTS_RUNNER: path.join(dataDir, 'none.mjs') },
        getPrefs: async () => ({ voice }), clients: { stt: nano, speechStt: speech } });
      try {
        // 既定のまま: 起動時は GPU の確認だけ（取得は通話・録音の始まりから）。読めるまでは Nano で聞く
        let status = await host.status();
        assert.deepEqual([status.stt.supported, status.stt.activeModel, status.stt.downloadBytes], [true, DEFAULTS.sttModel, 1_223_161_888]);
        assert.deepEqual(events, []);
        // 2B が読めるようになれば、既定のままでも 2B で聞き、そう表示する
        ready = true;
        assert.equal((await host.status()).stt.activeModel, LOCAL_STT_2B);
        // 標準を選ぶと止め、2B が読めても標準で聞く表示になる
        voice = { sttModel: LOCAL_STT_NANO };
        host.onEvent({ type: 'settingsChanged', keys: ['voice'] });
        status = await host.status();
        await delay(0);
        assert.deepEqual(events.at(-1), ['stop']);
        assert.equal(status.stt.activeModel, DEFAULTS.sttModel);
        // 2B を選ぶと取得を始め、読めるまでは標準、読めてから 2B と表示する
        ready = false;
        voice = { sttModel: LOCAL_STT_2B };
        host.onEvent({ type: 'settingsChanged', keys: ['voice'] });
        status = await host.status();
        await delay(0);
        assert.deepEqual(events.at(-1), ['start', true]);
        assert.equal(status.stt.activeModel, DEFAULTS.sttModel);
        ready = true;
        assert.equal((await host.status()).stt.activeModel, LOCAL_STT_2B);
        await host.retry();
        await delay(0);
        assert.deepEqual(events.at(-1), ['start', true]);
        // 前の版の標準の値（既定として読む）に戻しても、対応する GPU のある PC では 2B を使う
        voice = { sttModel: 'cohere/transcribe-2-nano' };
        host.onEvent({ type: 'settingsChanged', keys: ['voice'] });
        status = await host.status();
        await delay(0);
        assert.equal(status.stt.activeModel, LOCAL_STT_2B);
        t.ok('host（GPU あり）: 既定は 2B・標準を選ぶと止めて Nano の表示・読めているときだけ activeModel が 2B', true);
      } finally { await host.close(); }
      // GPU の無い PC: 既定のままなら 2B は使わず（選択もされず）、標準で聞く。2B を明示的に選んだときだけ選択は残る
      const gpuLessEvents = [];
      let gpuLessReady = false;
      const gpuLessSpeech = {
        id: 'cohere-transcribe-2.0',
        get ready() { return gpuLessReady; },
        probe: async () => ({ supported: false, reason: 'no-gpu' }),
        status: () => ({ phase: gpuLessReady ? 'ready' : 'idle', preparing: false, downloadBytes: 0 }),
        start: async options => { gpuLessEvents.push(['start', options.refresh]); },
        stop: async () => { gpuLessEvents.push(['stop']); },
        begin() {}, close: async () => {}, transcribe: async () => ({ text: '', model: 'x', tookMs: 0, audioMs: 0 }),
      };
      let gpuLessVoice = {};
      const gpuLessHost = createVoiceHost({ dataDir, env: { PLEIAD_VOICE_MODEL: 'off', PLEIAD_TTS_RUNNER: path.join(dataDir, 'none.mjs') },
        getPrefs: async () => ({ voice: gpuLessVoice }), clients: { stt: nano, speechStt: gpuLessSpeech } });
      try {
        let status = await gpuLessHost.status();
        await delay(0);
        assert.deepEqual([status.stt.supported, status.stt.activeModel, status.stt.downloadBytes], [false, DEFAULTS.sttModel, 0]);
        assert.deepEqual(gpuLessEvents, []);
        // 既定のままほかの設定を保存しても 2B は始めない
        gpuLessVoice = { sttModel: DEFAULTS.sttModel, language: 'en' };
        gpuLessHost.onEvent({ type: 'settingsChanged', keys: ['voice'] });
        status = await gpuLessHost.status();
        await delay(0);
        assert.equal(status.stt.activeModel, DEFAULTS.sttModel);
        assert.deepEqual(gpuLessEvents, []);
        // 明示的に 2B を選んだときは従来どおり選択を残し、起動を試す（失敗して Nano で聞く）
        gpuLessVoice = { sttModel: LOCAL_STT_2B };
        gpuLessHost.onEvent({ type: 'settingsChanged', keys: ['voice'] });
        status = await gpuLessHost.status();
        await delay(0);
        assert.deepEqual(gpuLessEvents, [['start', true]]);
        assert.equal(status.stt.activeModel, DEFAULTS.sttModel);
        t.ok('host（GPU 無し）: 既定は 2B を始めず標準で聞く・2B を明示したときだけ選択を残す・activeModel は標準', true);
      } finally { await gpuLessHost.close(); }
    }

    // ---- 起動時の GPU の確認が 1 回失敗しても、次の録音で確かめ直して 2B になる
    {
      let asked = 0;
      const hostLogs = [];
      const speech = create({ gpu: createGpuProbe({ executable: process.execPath, platform: 'win32', arch: 'x64',
        devices: async () => { if (!asked++) throw Object.assign(new Error('probe'), { code: 'probe' }); return [device]; } }) });
      const nano = { model: 'nano', state: 'ready', failure: null, begin() {}, transcribe: async () => ({ text: '' }), close: async () => {} };
      const host = createVoiceHost({ dataDir, env: { PLEIAD_VOICE_MODEL: 'off', PLEIAD_TTS_RUNNER: path.join(dataDir, 'none.mjs') },
        getPrefs: async () => ({ voice: {} }), uiLang: () => 'ja', log: (event, data) => hostLogs.push([event, data]), clients: { stt: nano, speechStt: speech } });
      const server = http.createServer();
      server.on('upgrade', (req, socket, head) => host.upgrade(req, socket, head, { dictate: true }));
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      // 録音の始まり（hello → ready）。そのとき使う聞き取りの名前を返す
      const record = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/`);
        const messages = [];
        ws.on('message', data => messages.push(JSON.parse(data.toString())));
        await once(ws, 'open');
        ws.send(JSON.stringify({ t: 'hello' }));
        assert.ok(await until(() => messages.some(m => m.t === 'ready')), '録音が始まらない');
        ws.close();
        await once(ws, 'close');
        return hostLogs.filter(([event]) => event === 'dictate.start').at(-1)[1].sttModel;
      };
      const until = async fn => { for (let i = 0; i < 300 && !fn(); i++) await delay(10); return fn(); };
      try {
        assert.ok(await until(() => asked === 1));
        await delay(20);
        assert.equal(await record(), 'nano');   // 録音の始まりは確認を待たない
        assert.ok(await until(() => speech.ready), '次の録音の始まりで確かめ直していない');
        t.ok('起動時の GPU の確認が失敗しても、次の録音の始まりで確かめ直し、その次から 2B で聞く', await record() === STT_2B_MODEL.id && asked === 2);
      } finally {
        await host.close();
        server.close();
      }
    }
  } finally {
    for (const child of children) child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
