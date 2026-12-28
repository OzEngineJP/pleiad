// speech.cpp の worker（Qwen3-TTS の読み上げと Cohere Transcribe 2.0 の聞き取り）が共有する、GPU の見つけ方と子プロセスの渡し方。
// Windows x64 は NVIDIA の Vulkan、Mac arm64 は Metal だけ。見つけた結果は部品ごとではなくここで 1 つ持つ。
import { run } from '../process.mjs';

export const PROBE_MS = 5000;                // 一覧取得はモデルを読まない。ドライバーの応答待ちで設定を止めない。
export const LOW_MEMORY = 3 * 1024 ** 3;     // Windows の実測増分 2419 MiB に余裕を見た目安。選択は妨げない。

export function childOptions() {
  const env = {};
  // ドライバーがシェーダーのキャッシュを再利用できるようにする。認証情報は引き継がない。
  for (const key of ['SystemRoot', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { env, shell: false, windowsHide: true };
}

export async function enumerate(executable, runProbe = run) {
  // run の timeoutMs は起動後から数える。Windows の起動待ちも期限に含める。
  const { stdout, exitCode, truncated, stopped, startError } = await runProbe(executable, ['devices', '--json'], {
    ...childOptions(), signal: AbortSignal.timeout(PROBE_MS), maxOutputChars: 1024 * 1024, detached: false,
  });
  // why は記録で見分けるための内訳（時間切れ・起こせない・終了コード・読めない出力）
  const failed = why => Object.assign(new Error('speech: probe'), { code: 'probe', why, exitCode });
  if (stopped) throw failed('timeout');
  if (startError) throw failed('spawn');
  if (exitCode !== 0) throw failed('exit');
  let devices;
  try { if (!truncated) devices = JSON.parse(stdout).devices; } catch { /* 下で output にする */ }
  if (!Array.isArray(devices)) throw failed('output');
  return devices;
}

export async function detect(executable, platform, arch, devices) {
  const windows = platform === 'win32' && arch === 'x64';
  const mac = platform === 'darwin' && arch === 'arm64';
  if (!windows && !mac) return { supported: false, reason: 'platform' };
  try {
    const candidates = (await devices(executable)).filter(d => windows
      ? d.kind === 'gpu' && /^Vulkan\d+$/.test(d.name) && /\bNVIDIA\b/i.test(d.description)
      : ['gpu', 'igpu'].includes(d.kind) && /^MTL\d+$/.test(d.name));
    const best = candidates.sort((a, b) => (b.memory_free ?? 0) - (a.memory_free ?? 0))[0];
    if (!best) return { supported: false, reason: 'no-gpu' };
    return { supported: true, device: best.name, lowMemory: windows && best.memory_free < LOW_MEMORY };
  } catch {
    return { supported: false, reason: 'probe' };
  }
}

/**
 * GPU の確認を 1 つにまとめる（同時に頼まれても 1 回・結果は覚える）。
 * 読み上げと聞き取りで同じものを渡せば、デバイス一覧の取得は重ならない。
 * 確かめられなかった回（reason: 'probe'）は結果として覚えない。次に頼まれたら確かめ直す（起動中の重い時に 1 回失敗しても固まらない）。
 */
export function createGpuProbe({ executable, platform = process.platform, arch = process.arch, runProbe = run, devices = exe => enumerate(exe, runProbe), log = () => {} }) {
  let value, probing;
  async function listed(exe) {
    const started = Date.now();
    try { return await devices(exe); }
    catch (error) {
      log('voice.gpu.probe_failed', { cause: error.why ?? 'error', exitCode: error.exitCode ?? null, ms: Date.now() - started });
      throw error;
    }
  }
  return {
    get value() { return value; },
    get pending() { return probing; },
    probe({ refresh = false } = {}) {
      if (probing) return probing;
      if (value && !refresh) return Promise.resolve(value);
      probing = detect(executable, platform, arch, listed).then(found => {
        probing = null;
        if (found.reason !== 'probe') value = found;
        return found;
      });
      return probing;
    },
  };
}
