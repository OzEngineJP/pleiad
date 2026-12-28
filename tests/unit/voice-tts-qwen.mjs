import { createVoiceHost } from '../../core/voice/host.mjs';
import { createTtsClient } from '../../core/voice/tts.mjs';
import { DEFAULTS, LOCAL_QWEN, normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQwenTts } from '../../core/voice/tts-qwen.mjs';

export const name = 'voice-tts-qwen';
export const title = 'Qwen3-TTS の機器判定・取得・準備・音声・中止と解放';

const fake = fileURLToPath(new URL('../lib/fake-speech.mjs', import.meta.url));
const gpu = { kind: 'gpu', name: 'Vulkan0', description: 'NVIDIA GPU', memory_free: 1 };
const sha256 = createHash('sha256').update('test').digest('hex');
const files = [{ file: 'test.gguf', bytes: 4, sha256, url: 'https://example.invalid/model' }];
const options = { onChunk() {} };

export default async function (t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-qwen-'));
  const dir = path.join(dataDir, 'voice-models', 'qwen3-tts-1.7b', sha256);
  const model = path.join(dir, files[0].file);
  const children = [];
  let mode = 'normal', downloads = 0, probes = 0;
  function create(overrides) {
    return createQwenTts({
      dataDir, executable: process.execPath, platform: 'win32', arch: 'x64', files,
      devices: async () => {
        probes++;
        return [gpu, { ...gpu, description: 'AMD', memory_free: 100 },
          { ...gpu, name: 'Vulkan1', memory_free: 2 }];
      },
      fetch: async () => {
        downloads++;
        assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /Apache License/);
        return new Response('test');
      },
      spawnWorker(executable, args, opts) {
        assert.equal(args[3], 'Vulkan1');
        assert.equal(opts.shell, false);
        assert.equal(opts.windowsHide, true);
        assert.ok(Object.keys(opts.env).every(key => ['SystemRoot', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'].includes(key)));
        const child = spawn(executable, [fake, mode, ...args], opts);
        children.push(child);
        return child;
      },
      ...overrides,
    });
  }
  const client = create({ downloadStallMs: 20 });
  try {
    const none = create({ devices: async () => [{ ...gpu, kind: 'cpu' }, { ...gpu, description: 'AMD' }] });
    await assert.rejects(none.start(), { code: 'no-gpu' });
    assert.equal(downloads + children.length, 0);
    const mac = { platform: 'darwin', devices: async () => [{ kind: 'igpu', name: 'MTL0', memory_free: 1 }] };
    assert.equal((await create(mac).probe()).supported, false);
    assert.deepEqual(await create({ ...mac, arch: 'arm64' }).probe(), { supported: true, device: 'MTL0', lowMemory: false });
    await Promise.all([client.probe(), client.probe()]);
    assert.equal(probes, 1);
    t.ok('対象外の機器では取得せず、Metal の共有メモリと NVIDIA の空き容量を区別する',
      client.status().gpu.lowMemory && client.status().gpu.device === 'Vulkan1');

    let cancelled = false;
    const queued = create({
      devices: undefined,
      runProbe: (_exe, _args, { signal }) => new Promise(resolve => {
        const guard = setTimeout(() => resolve({ exitCode: 1 }), 8000);
        signal?.addEventListener('abort', () => {
          clearTimeout(guard);
          cancelled = true;
          resolve({ stopped: true, exitCode: null, stdout: JSON.stringify({ devices: [gpu] }) });
        }, { once: true });
      }),
    });
    const before = performance.now();
    assert.deepEqual(await queued.probe(), { supported: false, reason: 'probe' });
    t.ok('機器確認は起動待ちのままでも呼び出しから 5 秒で中止する',
      cancelled && performance.now() - before >= 4900);

    for (const [code, fetch] of [
      ['checksum', async () => new Response('xxxx')],
      ['download', async () => new Response('x')],
      ['download', (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))],
    ]) {
      await assert.rejects(create({ fetch, downloadStallMs: 20 }).start(), { code });
      assert.deepEqual(fs.readdirSync(dir), ['LICENSE']);
    }
    const beforeStart = probes;
    await Promise.all([client.start(), client.start()]);
    assert.equal(client.status().phase, 'loaded');
    await assert.rejects(client.synthesize('never', options), { code: 'not-ready' });
    await Promise.all([client.warmup(), client.warmup()]);
    assert.deepEqual([downloads, probes - beforeStart, children.length], [1, 2, 1]);
    t.ok('破損・停滞時に一時ファイルを残さず、同時の取得・起動・準備を共有する', client.status().phase === 'ready');

    const chunks = [];
    const result = await client.synthesize('English\n', { voice: 'ryan', language: 'en', onChunk: c => chunks.push(...c) });
    assert.deepEqual(chunks, [0, 8, 0, 8]);
    assert.equal(result.bytes, 4);
    const received = Promise.withResolvers();
    const active = new AbortController(), waiting = new AbortController();
    const first = client.synthesize('wait', { signal: active.signal, onChunk(c) { chunks.push(...c); received.resolve(); } });
    await received.promise;
    const second = client.synthesize('never', { ...options, signal: waiting.signal });
    const third = client.synthesize('次', options);
    waiting.abort();
    active.abort();
    await Promise.all([first, second].map(p => assert.rejects(p, { name: 'AbortError' })));
    assert.equal((await third).bytes, 4);
    assert.equal(chunks.length, 6);
    await client.stop();
    t.ok('分割受信し、中止した待機分と後着音を捨て、停止時に解放する', children[0].exitCode === 0);

    mode = 'cpu';
    await assert.rejects(client.start(), { code: 'protocol' });
    await client.stop();
    mode = 'fatal';
    await assert.rejects(client.start(), { code: 'load' });
    assert.equal(fs.readFileSync(model, 'utf8'), 'test');
    fs.writeFileSync(model, 'xxxx');
    await assert.rejects(client.start(), { code: 'checksum' });
    assert.equal(fs.existsSync(model), false);
    assert.equal(client.status().downloadBytes, 4);
    assert.equal(downloads, 1);
    mode = 'normal';
    const restarted = create();
    await restarted.warmup();
    await restarted.stop();
    t.ok('CPU 応答を拒否し、同サイズの破損は読込失敗後の再試行でだけ取り直す', downloads === 2);

    const short = create({ stallMs: 100 });
    try {
      for (const text of ['bad', 'wrong', 'odd', 'empty', 'limit', 'size', 'exit', 'wait']) {
        await short.warmup();
        const code = text === 'wait' ? 'timeout' : text === 'exit' ? 'exit' :
          ['empty', 'limit', 'size'].includes(text) ? 'incomplete' : 'protocol';
        await Promise.all([short.synthesize(text, options), short.synthesize('never', options)]
          .map(p => assert.rejects(p, { code })));
        assert.equal(short.status().phase, 'failed');
      }
    } finally { await short.stop(); }
    mode = 'hang';
    const hung = create({ prepareMs: 200 });
    try { await assert.rejects(hung.warmup(), { code: 'timeout' }); }
    finally { await hung.stop(); }
    t.ok('不正応答・打ち切り・異常終了・停滞で後続も止め、正常な重みは再利用する',
      downloads === 2 && children.every(c => c.exitCode !== null || c.signalCode));

    mode = 'normal';
    fs.rmSync(model);
    const calls = create({ idleMs: 100 });
    try {
      const before = children.length;
      const installing = calls.install();
      assert.ok(calls.status().preparing);
      await Promise.all([installing, calls.install()]);
      assert.equal(calls.status().phase, 'idle');
      assert.equal(children.at(-1).exitCode, 0);
      await calls.install();
      assert.equal(children.length, before + 1);
      assert.equal(downloads, 3);
      t.ok('新規取得の後に一度だけ準備発話を済ませ、通話前に解放する', !calls.status().preparing);

      fs.rmSync(model);
      await Promise.all([calls.install(), calls.warmup()]);
      assert.equal(children.length, before + 2);
      assert.equal(calls.status().phase, 'ready');
      const close = once(children.at(-1), 'close', { signal: AbortSignal.timeout(5000) });
      const firstAudio = Promise.withResolvers();
      const cancel = new AbortController();
      const speaking = calls.synthesize('wait', { signal: cancel.signal, onChunk: firstAudio.resolve });
      await firstAudio.promise;
      await delay(150);
      assert.equal(calls.status().phase, 'ready');
      cancel.abort();
      await assert.rejects(speaking, { name: 'AbortError' });
      await close;
      await calls.stop();
      assert.equal(children.at(-1).exitCode, 0);
      t.ok('通話開始と初回準備が重なると子を共有し、発話中は止めず、無使用で自動停止する', calls.status().phase === 'idle');

      await calls.warmup();
      const activeJob = calls.synthesize('wait', options);
      const queuedJob = calls.synthesize('never', options);
      await Promise.all([calls.stop(), ...[activeJob, queuedJob].map(p => assert.rejects(p, { code: 'stopped' }))]);
      assert.equal(children.at(-1).exitCode, 0);
      const pending = calls.warmup();
      await Promise.all([calls.stop(), assert.rejects(pending, { code: 'stopped' })]);
      t.ok('設定解除・終了時は進行中の合成と待機分、起動も中止する', calls.status().phase === 'idle');
    } finally { await calls.stop(); }

    const old = normalizeVoiceSettings({ ttsModel: 'qwen/qwen3-tts-1.7b', ttsVoice: 'vivian' });
    assert.deepEqual(old, DEFAULTS);
    const settings = normalizeVoiceSettings({ ttsModel: LOCAL_QWEN, supertonicVoice: 'F3' });
    assert.equal(settings.ttsVoice, 'ono_anna');
    const routes = [], standard = [];
    const reader = createTtsClient({ model: LOCAL_QWEN, voice: 'ryan', language: 'en',
      config: { qwen: calls, supertonicVoice: settings.supertonicVoice, generate: async request => {
        standard.push(request);
        return { samples: new Float32Array(100).fill(0.2), sampleRate: 44100 };
      } },
      log: (_, data) => routes.push(data.model),
    });
    try {
      await reader.warmup();
      await reader.synthesize('first', options);
      await calls.warmup();
      const exited = once(children.at(-1), 'exit');
      await reader.synthesize('English\n', options);
      await exited;
      await calls.stop();
      await reader.synthesize('again', options);
      await calls.warmup();
      await reader.synthesize('English\n', options);
      assert.deepEqual(routes, [DEFAULTS.ttsModel, LOCAL_QWEN, DEFAULTS.ttsModel, LOCAL_QWEN]);
      t.ok('準備中と無使用停止後は代読し、次の区切りから選んだ声と言語に戻る', standard.every(r => r.generationConfig.sid === 2));
      const controller = new AbortController();
      await assert.rejects(reader.synthesize('wait', { signal: controller.signal, onChunk: () => controller.abort() }));
      await assert.rejects(reader.synthesize('limit', options), { partial: true });
      assert.equal(standard.length, 2);
      await calls.stop();
      await calls.warmup();
      await reader.synthesize('exit', options);
      t.ok('割り込み・部分送信は繰り返さず、音声前の終了だけ一度代読する', standard.length === 3 && standard.at(-1).text === 'exit');
    } finally { await calls.stop(); }

    let voice = {}, attempts = 0;
    const local = create({ devices: async () => [gpu, { ...gpu, name: 'Vulkan1', memory_free: 2 }] });
    const generate = async () => {};
    generate.prepare = async notify => {
      attempts++;
      notify({ status: 'downloading', percent: 42 });
      if (attempts === 1) throw Error('offline');
    };
    const host = createVoiceHost({ dataDir, env: { PLEIAD_VOICE_MODEL: 'off' }, getPrefs: async () => ({ voice }),
      clients: { qwen: local, generate, stt: {} } });
    try {
      assert.equal((await host.status()).tts.supported, true);
      assert.equal(attempts, 0);
      voice = settings;
      host.onEvent({ type: 'settingsChanged', keys: ['voice'] });
      await host.status();
      await delay(0);
      assert.equal((await host.status()).tts.reason, 'fallback');
      assert.equal(attempts, 1);
      await host.retry();
      await delay(0);
      assert.equal(attempts, 2);
      assert.equal((await host.status()).tts.phase, 'idle');
      await local.warmup();
      assert.equal((await host.status()).tts.activeModel, LOCAL_QWEN);
      const released = once(children.at(-1), 'exit');
      voice = DEFAULTS;
      host.onEvent({ type: 'settingsChanged', keys: ['voice'] });
      assert.equal((await host.status()).tts.activeModel, DEFAULTS.ttsModel);
      await released;
      t.ok('設定保存で代読から準備し、状態の取得では再試行せず、選択解除で終了する', children.at(-1).exitCode === 0);
    } finally { await host.close(); }
    let asked = 0;
    const flaky = create({ devices: async () => {
      if (!asked++) throw Object.assign(new Error('probe'), { code: 'probe' });
      return [{ ...gpu, name: 'Vulkan1', memory_free: 2 }];
    } });
    const nextCall = createTtsClient({ model: LOCAL_QWEN, config: { qwen: flaky, generate: { prepare: async () => {} } } });
    try {
      await assert.rejects(flaky.warmup(), { code: 'probe' });
      assert.deepEqual([flaky.status().phase, flaky.status().gpu], ['failed', undefined]);
      const began = nextCall.warmup();
      const woke = flaky.status().preparing;
      await began;
      await flaky.warmup();
      t.ok('GPU を確かめられずに失敗した読み上げは、次の通話の始まりで起こし直す', woke && flaky.status().phase === 'ready');
    } finally { await flaky.stop(); }
    mode = 'ignore-eof';
    const stubborn = create({ exitMs: 50 });
    try { await stubborn.warmup(); }
    finally { await stubborn.stop(); }
    t.ok('入力を閉じても終了しない子は期限後に終了する', children.at(-1).killed);
  } finally {
    await client.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
