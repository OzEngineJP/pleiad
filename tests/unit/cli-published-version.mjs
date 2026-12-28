import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectCliSelection } from '../../core/cli-installation.mjs';
import {
  CLI_PUBLISHED_CACHE_FILE,
  CLI_PUBLISHED_REGISTRY_ENV,
  PUBLISHED_CLI_FAILURE_REFRESH_MS,
  PUBLISHED_CLI_REFRESH_MS,
  ensurePublishedCliVersion,
  fetchPublishedCliVersion,
  readPublishedCliVersion,
} from '../../core/cli-published-versions.mjs';

export const name = 'cli-published-version';
export const title = 'CLI の公開中の安定版: dist-tags を裏で覚え、古い候補だけでも新しい版を出す';

const win = process.platform === 'win32';
const exeName = win ? 'claude.exe' : 'claude';

function put(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  if (!win) fs.chmodSync(file, 0o755);
  return file;
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-cli-published-'));
  try {
    const home = path.join(root, 'home');
    const bin = path.join(root, 'bin');
    const localBinDir = path.join(home, '.local', 'bin');
    const data = path.join(root, 'data');
    const onPath = put(path.join(bin, exeName));
    const localBin = put(path.join(localBinDir, exeName));
    fs.rmSync(localBin);
    const env = { PATH: bin, HOME: home, USERPROFILE: home, PLEIAD_DATA: data };
    const versions = new Map([[onPath, '2.1.123 (Claude Code)\n']]);
    const probeVersion = (command) => {
      const text = [...versions].find(([file]) => path.resolve(file) === path.resolve(command))?.[1];
      return text === undefined ? { ok: false, output: '', error: 'exit 1' } : { ok: true, output: text };
    };
    let n = 0;
    const inspect = (extra = {}) => inspectCliSelection('claude', {
      env,
      home,
      cacheDir: path.join(root, `inspect-cache-${n++}`),
      probeVersion,
      log: () => {},
      ...extra,
    });

    const oldOnly = inspect({ publishedVersion: '2.1.352' });
    t.ok('候補が古い 1 つだけ: 公開中の版を newerVersion に出す', oldOnly.newerVersion === '2.1.352', JSON.stringify(oldOnly));

    versions.set(onPath, '2.1.352 (Claude Code)\n');
    const current = inspect({ publishedVersion: '2.1.352' });
    t.ok('公開中の版以上: newerVersion は出さない', current.newerVersion === null, JSON.stringify(current));

    versions.set(onPath, '2.1.123 (Claude Code)\n');
    const unpublished = inspect({ publishedVersion: null });
    t.ok('公開中の版が無い（取得失敗）: 今までどおり候補どうしだけで比べる', unpublished.newerVersion === null, JSON.stringify(unpublished));

    const prerelease = inspect({ publishedVersion: '2.1.352-beta.1' });
    t.ok('公開中の版が前リリース: newerVersion に使わない', prerelease.newerVersion === null, JSON.stringify(prerelease));

    put(localBin);
    versions.set(localBin, '2.1.400 (Claude Code)\n');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'prefs.json'), JSON.stringify({ claudeCliPath: onPath }));
    const localNewer = inspect({ publishedVersion: '2.1.352' });
    t.ok('手元の候補の方が公開中の版より新しい: 手元の一番新しい版を出す', localNewer.newerVersion === '2.1.400', JSON.stringify(localNewer));

    const envFixed = inspect({ env: { ...env, PLEIAD_CLAUDE_BIN: onPath }, publishedVersion: '2.1.352' });
    t.ok('環境変数で固定: 版を読まないので newerVersion は出さない', envFixed.mode === 'env' && envFixed.newerVersion === null, JSON.stringify(envFixed));
    fs.rmSync(path.join(data, 'prefs.json'));

    const downloadJson = (value) => async () => Buffer.from(JSON.stringify(value));
    const stable = await fetchPublishedCliVersion('@anthropic-ai/claude-code', {
      registry: 'https://registry.example',
      env: {},
      download: downloadJson({ stable: '2.1.352', latest: '2.1.358' }),
    });
    t.ok('dist-tags: stable があれば latest より stable を使う', stable === '2.1.352', stable);

    const latestOnly = await fetchPublishedCliVersion('@openai/codex', {
      registry: 'https://registry.example',
      env: {},
      download: downloadJson({ latest: '0.200.0' }),
    });
    t.ok('dist-tags: stable が無ければ latest を使う', latestOnly === '0.200.0', latestOnly);

    const prereleaseTag = await fetchPublishedCliVersion('@openai/codex', {
      registry: 'https://registry.example',
      env: {},
      download: downloadJson({ stable: '0.201.0-alpha.1', latest: '0.200.0' }),
    });
    t.ok('dist-tags: 選んだタグが前リリースなら公開中の安定版なし', prereleaseTag === null, String(prereleaseTag));

    let requested = null;
    await fetchPublishedCliVersion('@anthropic-ai/claude-code', {
      registry: 'https://registry.example',
      env: {},
      download: async (url, options) => { requested = { url, options }; return Buffer.from('{"stable":"2.1.352"}'); },
    });
    t.ok('取得: 送るのは包みの名前だけ（独自の UA を付けない）',
      requested?.url === 'https://registry.example/-/package/@anthropic-ai/claude-code/dist-tags' && requested?.options?.userAgent === null,
      JSON.stringify(requested));

    for (const key of [CLI_PUBLISHED_REGISTRY_ENV, 'PLEIAD_CLAUDE_SDK_REGISTRY']) {
      requested = null;
      await fetchPublishedCliVersion('@anthropic-ai/claude-code', {
        env: { [key]: 'https://registry.example' },
        download: async (url) => { requested = url; return Buffer.from('{"stable":"2.1.352"}'); },
      });
      t.ok(`取得先: ${key} で差し替えられる`, requested === 'https://registry.example/-/package/@anthropic-ai/claude-code/dist-tags', String(requested));
    }

    let clock = 1_000_000;
    const cacheDir = path.join(root, 'published-cache');
    let claudeDownloads = 0;
    const claudeDownload = async () => { claudeDownloads++; return Buffer.from(JSON.stringify({ stable: '2.1.352' })); };
    const claudeJob = ensurePublishedCliVersion('claude', { env, cacheDir, download: claudeDownload, now: () => clock });
    const claudeResult = await claudeJob;
    t.ok('覚える: 取得した公開中の版を読める',
      claudeResult?.version === '2.1.352' && readPublishedCliVersion('claude', { env, cacheDir }) === '2.1.352' && fs.existsSync(path.join(cacheDir, CLI_PUBLISHED_CACHE_FILE)),
      JSON.stringify({ claudeResult, read: readPublishedCliVersion('claude', { env, cacheDir }) }));
    t.ok('覚える: 1 日の間は取り直さない', ensurePublishedCliVersion('claude', { env, cacheDir, download: claudeDownload, now: () => clock }) === null && claudeDownloads === 1, String(claudeDownloads));

    const codexJob = ensurePublishedCliVersion('codex', { env, cacheDir, download: downloadJson({ latest: '0.200.0' }), now: () => clock });
    await codexJob;
    t.ok('覚える: Claude と Codex を同じファイルで両方残す',
      readPublishedCliVersion('claude', { env, cacheDir }) === '2.1.352' && readPublishedCliVersion('codex', { env, cacheDir }) === '0.200.0',
      JSON.stringify({ claude: readPublishedCliVersion('claude', { env, cacheDir }), codex: readPublishedCliVersion('codex', { env, cacheDir }) }));

    const restartDir = path.join(root, 'published-cache-restart');
    fs.mkdirSync(restartDir, { recursive: true });
    fs.copyFileSync(path.join(cacheDir, CLI_PUBLISHED_CACHE_FILE), path.join(restartDir, CLI_PUBLISHED_CACHE_FILE));
    t.ok('覚える: ファイルの写しだけでも両方の版を読める（再起動をまたぐ）',
      readPublishedCliVersion('claude', { env, cacheDir: restartDir }) === '2.1.352' && readPublishedCliVersion('codex', { env, cacheDir: restartDir }) === '0.200.0',
      JSON.stringify({ claude: readPublishedCliVersion('claude', { env, cacheDir: restartDir }), codex: readPublishedCliVersion('codex', { env, cacheDir: restartDir }) }));

    const blockedDir = path.join(root, 'published-cache-blocked');
    fs.writeFileSync(blockedDir, 'not a directory');
    let blockedDownloads = 0;
    const blockedDownload = async () => { blockedDownloads++; return Buffer.from(JSON.stringify({ stable: '2.1.352' })); };
    const blocked = await ensurePublishedCliVersion('claude', { env, cacheDir: blockedDir, download: blockedDownload, now: () => clock });
    t.ok('書けない: 取得した版はメモリーから読める',
      blocked?.version === '2.1.352' && readPublishedCliVersion('claude', { env, cacheDir: blockedDir }) === '2.1.352',
      JSON.stringify({ blocked, read: readPublishedCliVersion('claude', { env, cacheDir: blockedDir }) }));
    t.ok('書けない: 続けて呼んでもダウンロードは 1 回だけ',
      ensurePublishedCliVersion('claude', { env, cacheDir: blockedDir, download: blockedDownload, now: () => clock }) === null && blockedDownloads === 1,
      String(blockedDownloads));

    const failDir = path.join(root, 'published-failure');
    let failures = 0;
    const failingDownload = async () => { failures++; throw new Error('offline'); };
    const failed = await ensurePublishedCliVersion('claude', { env, cacheDir: failDir, download: failingDownload, now: () => clock });
    t.ok('取得失敗: 例外を出さず、公開中の版なし（今までどおり）',
      failed?.fetched === false && readPublishedCliVersion('claude', { env, cacheDir: failDir }) === null,
      JSON.stringify({ failed, read: readPublishedCliVersion('claude', { env, cacheDir: failDir }) }));
    t.ok('取得失敗: 1 時間の間は繰り返さない', ensurePublishedCliVersion('claude', { env, cacheDir: failDir, download: failingDownload, now: () => clock }) === null && failures === 1, String(failures));
    clock += PUBLISHED_CLI_FAILURE_REFRESH_MS - 1;
    t.ok('取得失敗: 1 時間の前にはもう一度試さない', ensurePublishedCliVersion('claude', { env, cacheDir: failDir, download: failingDownload, now: () => clock }) === null && failures === 1, String(failures));
    clock += 1;
    await ensurePublishedCliVersion('claude', { env, cacheDir: failDir, download: failingDownload, now: () => clock });
    t.ok('取得失敗: 1 時間後にはもう一度試す', failures === 2, String(failures));

    const preserveDir = path.join(root, 'published-preserve');
    let preserveClock = clock;
    let preserveFails = false;
    const preserveDownload = async () => {
      if (preserveFails) throw new Error('offline');
      return Buffer.from(JSON.stringify({ stable: '2.1.352' }));
    };
    await ensurePublishedCliVersion('claude', { env, cacheDir: preserveDir, download: preserveDownload, now: () => preserveClock });
    preserveClock += PUBLISHED_CLI_REFRESH_MS;
    preserveFails = true;
    const preserved = await ensurePublishedCliVersion('claude', { env, cacheDir: preserveDir, download: preserveDownload, now: () => preserveClock });
    t.ok('取得失敗: 前に取れた版は残す',
      preserved?.fetched === false && preserved?.version === '2.1.352' && readPublishedCliVersion('claude', { env, cacheDir: preserveDir }) === '2.1.352',
      JSON.stringify({ preserved, read: readPublishedCliVersion('claude', { env, cacheDir: preserveDir }) }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
