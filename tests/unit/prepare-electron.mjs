import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { electronDownloader, officialReleaseDownloader, windowsInstallerTools } from '../../scripts/prepare-electron.mjs';
import { verifyWindowsArchitectures } from '../../scripts/verify-windows-architectures.mjs';
import { allowedChanges, artifactName, autoBeta, checkFiles, download, eligible, fallbackReason, locate } from '../../scripts/windows-beta.mjs';

export const name = 'prepare-electron';
export const title = 'Electronの代替取得でも固定したチェックサムを検証する';

export default async function (t) {
  const require = createRequire(createRequire(import.meta.url).resolve('electron/package.json'));
  const { downloadArtifact } = await import(pathToFileURL(require.resolve('@electron/get')).href);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'electron-download-test-'));
  try {
    const filename = 'electron-v44.9.3-win32-x64.zip';
    const payload = 'verified test archive';
    const calls = [];
    const downloader = electronDownloader('44.9.3', { warn: () => {}, fetchImpl: async (url, options) => {
      calls.push([url, options?.headers?.Accept]);
      if (url.includes('/releases/download/')) return new Response('', { status: 504 });
      if (url.includes('/releases/tags/')) return Response.json({ assets: [{ name: filename, id: 123 }] });
      if (url === 'https://api.github.com/repos/electron/electron/releases/assets/123') return new Response(payload);
      throw new Error('unexpected request');
    } });
    const options = { version: '44.9.3', artifactName: 'electron', platform: 'win32', arch: 'x64', cacheRoot: root, downloader,
      checksums: { [filename]: createHash('sha256').update(payload).digest('hex') } };
    const downloaded = await downloadArtifact(options);
    assert.equal(await fs.readFile(downloaded, 'utf8'), payload);
    assert.equal(calls.length, 3);
    assert.equal(calls[2][1], 'application/octet-stream');
    t.ok('通常URLの504だけを公式APIへ切り替え固定チェックサムで検証する', true);
    await assert.rejects(downloadArtifact({ ...options, force: true, checksums: { [filename]: '0'.repeat(64) } }), /checksum|Checksum/i);
    t.ok('API経由のファイルもチェックサムが違えば拒否する', true);

    const failure = electronDownloader('44.9.3', { fetchImpl: async () => new Response('', { status: 404 }) });
    await assert.rejects(failure.download(`https://github.com/electron/electron/releases/download/v44.9.3/${filename}`, path.join(root, 'missing')), /HTTP 404/);
    const foreign = electronDownloader('44.9.3', { fetchImpl: async () => new Response('', { status: 504 }) });
    await assert.rejects(foreign.download(`https://example.invalid/${filename}`, path.join(root, 'foreign')), /Unsupported/);
    t.ok('404や公式以外の取得先をAPIへ置き換えない', true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }

  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const workflow = parse(await fs.readFile(path.join(repo, '.github/workflows/evaluation-release.yml'), 'utf8'));
  const pin = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262';
  for (const jobName of ['mac', 'windows']) {
    const steps = workflow.jobs[jobName].steps;
    const product = steps.filter((step) => String(step.uses ?? '').startsWith('actions/checkout@') && step.with?.path !== 'release-prep');
    const npm = steps.findIndex((step) => step.run === 'npm ci');
    const helper = steps.findIndex((step) => step.with?.path === 'release-prep');
    const warm = steps.findIndex((step) => step.name === 'Prepare verified Electron');
    assert.equal(product.length, 1);
    assert.equal(product[0].uses, pin);
    assert.equal(product[0].with.ref, '${{ needs.source.outputs.sha }}');
    assert.equal(product[0].with['persist-credentials'], false);
    assert.equal(steps[helper].uses, pin);
    assert.equal(steps[helper].with.ref, '${{ github.workflow_sha }}');
    assert.equal(steps[helper].with['sparse-checkout'], 'scripts');
    assert.equal(steps[helper].with['persist-credentials'], false);
    assert.equal(steps[warm].run, 'node release-prep/scripts/prepare-electron.mjs --release');
    assert.ok(npm >= 0 && npm < helper && helper < warm);
    t.ok(`${jobName}: 準備は workflow の commit から取り、製品 checkout は source のジョブが解いたタグの commit、npm ci の後に温める`, true);
  }
  const helperFile = path.join(repo, 'release-prep', 'scripts', 'prepare-electron.mjs');
  const resolved = createRequire(helperFile).resolve('electron/package.json');
  assert.equal(await fs.realpath(resolved), await fs.realpath(path.join(repo, 'node_modules', 'electron', 'package.json')));
  assert.equal(resolved.includes(`${path.sep}release-prep${path.sep}`), false);
  t.ok('第二 checkout の位置から、製品の node_modules にある electron へ解決する', true);

  const toolSource = await fs.readFile(createRequire(import.meta.url).resolve('app-builder-lib/out/toolsets/windows.js'), 'utf8');
  const tools = windowsInstallerTools(toolSource);
  assert.deepEqual(tools.map(tool => tool.name), ['nsis', 'nsis-resources']);
  for (const tool of tools) assert.match(tool.checksum, /^[a-f0-9]{64}$/);
  assert.throws(() => windowsInstallerTools(''), /Missing pinned/);
  const requests = [];
  const binary = officialReleaseDownloader('electron-userland/electron-builder-binaries', 'nsis-resources-3.4.1', {
    warn: () => {}, fetchImpl: async url => {
      requests.push(url);
      if (url.includes('/releases/download/')) return new Response('', { status: 504 });
      if (url.includes('/releases/tags/')) return Response.json({ assets: [{ name: 'nsis-resources-3.4.1.7z', id: 321 }] });
      return new Response('builder tool');
    },
  });
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'builder-download-test-'));
  try {
    await binary.download('https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-resources-3.4.1/nsis-resources-3.4.1.7z', path.join(temp, 'tool.7z'));
    assert.equal(requests[2], 'https://api.github.com/repos/electron-userland/electron-builder-binaries/releases/assets/321');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
  assert.throws(() => officialReleaseDownloader('foreign/repo', 'v1'), /Unsupported/);
  t.ok('インストーラー部品も依存パッケージのハッシュを使い、公式の同じ配布元へ切り替える', true);

  const builds = await fs.mkdtemp(path.join(os.tmpdir(), 'windows-arch-test-'));
  const executable = machine => {
    const buffer = Buffer.alloc(134);
    buffer.writeUInt16LE(0x5a4d, 0); buffer.writeUInt32LE(128, 0x3c);
    buffer.writeUInt32LE(0x4550, 128); buffer.writeUInt16LE(machine, 132);
    return buffer;
  };
  const x64 = path.join(builds, 'win-unpacked', 'Pleiad.exe');
  const arm64 = path.join(builds, 'win-arm64-unpacked', 'Pleiad.exe');
  try {
    for (const file of [x64, arm64]) await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(x64, executable(0x8664)); await fs.writeFile(arm64, executable(0xaa64));
    await verifyWindowsArchitectures(builds);
    await fs.writeFile(arm64, executable(0x8664));
    await assert.rejects(verifyWindowsArchitectures(builds), /Wrong executable architecture: win-arm64/);
    await fs.writeFile(arm64, Buffer.alloc(12));
    await assert.rejects(verifyWindowsArchitectures(builds), /Invalid executable/);
    const invalid = executable(0xaa64); invalid.writeUInt32LE(0xffffff, 0x3c);
    await fs.writeFile(arm64, invalid);
    await assert.rejects(verifyWindowsArchitectures(builds), /Invalid PE header/);
    t.ok('Arm64配布物へのx64実行ファイル混入と破損した実行ファイルを公開前に拒否する', true);
  } finally { await fs.rm(builds, { recursive: true, force: true }); }
  const winSteps = workflow.jobs.windows.steps;
  const writes = winSteps.flatMap(step => (step.run ?? '').split('\n')).filter(line => line.includes('$env:GITHUB_ENV'));
  assert.equal(writes.length, 2);
  for (const line of writes) assert.match(line, /Out-File -FilePath \$env:GITHUB_ENV -Encoding utf8 -Append/);
  const producer = parse(await fs.readFile(path.join(repo, '.github/workflows/windows-beta.yml'), 'utf8'));
  const suite = parse(await fs.readFile(path.join(repo, '.github/workflows/test.yml'), 'utf8')).jobs.test;
  assert.deepEqual(producer.on, { merge_group: { types: ['checks_requested'], branches: ['main'] } });
  assert.deepEqual(producer.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(producer.jobs), ['package']);
  const job = producer.jobs.package;
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|environment|permissions|publish-evaluation/);
  assert.match(job.if, /github.run_attempt == 1/);
  assert.equal(job.steps[0].with['persist-credentials'], false);
  assert.equal(job.env.PLY_WINDOWS_SIGNING, 'none');
  assert.equal(job.concurrency.group, 'windows-beta-${{ github.sha }}');
  assert.match(suite.concurrency.group, /matrix.shard == 3 && format\('windows-beta-\{0\}', github.sha\)/);
  assert.equal(suite.concurrency.queue, 'max');
  assert.equal(job.concurrency.queue, 'max');
  assert.deepEqual(winSteps.filter(s => s.env?.CHECK_WINDOWS_BETA).map(s => s.name), ['Verify and build unsigned']);
  t.ok('事前生成は読み取り専用の独立した初回実行で Windows 試験と枠を共用し、署名には渡さない', true);
  await testWindowsBeta(t);
  const archCheck = winSteps.findIndex(step => step.name === 'Verify Windows executable architectures');
  assert.equal(winSteps[archCheck].run, 'node release-prep/scripts/verify-windows-architectures.mjs dist-desktop');
  assert.ok(archCheck > winSteps.findIndex(step => step.name === 'Verify and build unsigned'));
  const nsisCheck = winSteps.findIndex(step => step.name === 'Verify NSIS installer payloads extract completely');
  assert.equal(winSteps[nsisCheck].run, 'node release-prep/scripts/verify-nsis-extraction.mjs dist-desktop --require-arch=x64,arm64');
  assert.ok(nsisCheck > archCheck && nsisCheck < winSteps.findIndex(step => step.name === 'Packaged UI startup smoke'));
  t.ok('Windows実行ファイルのCPU検証とNSISの展開検査をビルドの後、配布物の起動と公開の前に行う', true);
}

async function testWindowsBeta(t) {
  const change = file => ':100644 100644 aaaaaaa bbbbbbb M\0' + file + '\0';
  assert.ok(allowedChanges(change('web/ui/app.tsx') + change('releases/unreleased/page.json')));
  for (const file of ['.github/workflows/windows-beta.yml', 'scripts/windows-beta.mjs', 'scripts/after-pack.cjs',
    'core/published-web.mjs', 'web/versions.mjs', 'package-lock.json', 'web/ui/node_modules/a.ts', 'web/ui/postcss.config.mjs']) {
    assert.equal(allowedChanges(change(file)), false);
  }
  assert.equal(allowedChanges(change('web/ui/app.tsx').replace('100644', '120000')), false);
  const head = 'a'.repeat(40), version = '1.2.3-beta.4', repo = 'OzEngineJP/pleiad';
  const env = { GITHUB_SHA: head, BASE_SHA: 'b'.repeat(40), SOURCE_SHA: head, GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', RELEASE_MODE: 'auto', RELEASE_TAG: 'v' + version,
    RELEASE_SINCE: 'v1.2.2', RUNNER_TEMP: os.tmpdir(), BETA_STAGE: path.join(os.tmpdir(), 'stage') };
  assert.ok(autoBeta(env));
  const prebuild = (last, earlier = 'core/server.mjs') => eligible(env, (...args) => {
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'merge-base') return '';
    if (args.includes('--raw')) {
      assert.deepEqual(args.slice(-2), [env.BASE_SHA, head]);
      return [earlier, ...last].map(change).join('');
    }
    assert.deepEqual(args, ['diff', '--name-only', '--no-renames', '-z', head + '^1', head, '--']);
    return last.join('\0') + '\0';
  });
  const doc = 'docs/desktop-releases.md';
  for (const last of [[], ['tests/unit/app.mjs'], [doc], ['tests/unit/app.mjs', doc, 'releases/unreleased/app.json']]) {
    assert.equal(await prebuild(last), false);
  }
  assert.equal(await prebuild([doc, 'web/ui/app.tsx']), true);
  assert.equal(await prebuild(['web/ui/app.tsx'], 'scripts/release-notes-fragments.mjs'), false);
  t.ok('先の PR に配布対象があっても最後が試験・文書だけなら生成しない。生成手順の変更は全体で拒む', true);
  for (const override of [{ GITHUB_REF: 'refs/tags/v1' }, { SOURCE_SHA: env.BASE_SHA }, { RELEASE_MODE: 'manual' },
    { GITHUB_EVENT_NAME: 'merge_group' }, { GITHUB_REPOSITORY: 'other/repo' }]) assert.ok(!autoBeta({ ...env, ...override }));
  const read = () => JSON.stringify({ version });
  const name = artifactName(env, read);
  assert.notEqual(name, artifactName({ ...env, RELEASE_SINCE: 'v1.2.1' }, read));
  assert.notEqual(name, artifactName({ ...env, BASE_SHA: head }, read));
  assert.notEqual(name, artifactName(env, f => f.startsWith('releases/') ? read() + ' ' : read()));
  assert.throws(() => artifactName(env, () => '{}'));
  t.ok('生成手順・依存の変更、リンク、別の版・前回タグ・原稿・取り込み元を拒む', true);

  const branch = 'gh-readonly-queue/main/pr-1', repository = { id: 11, full_name: repo };
  const definition = { id: 12, path: '.github/workflows/windows-beta.yml', state: 'active' };
  const run = { id: 13, workflow_id: 12, path: definition.path, event: 'merge_group', status: 'completed',
    conclusion: 'success', run_attempt: 1, head_sha: head, head_branch: branch, repository, head_repository: repository };
  const job = { name: 'package', run_id: 13, run_attempt: 1, head_sha: head, conclusion: 'success' };
  const artifact = { id: 14, name, expired: false, size_in_bytes: 3, digest: 'sha256:' + createHash('sha256').update('abc').digest('hex'),
    workflow_run: { id: 13, head_sha: head, head_branch: branch, repository_id: 11, head_repository_id: 11 } };
  const find = (r = {}, a = {}, jobs = [job]) => locate(async route => ({
    'workflows/windows-beta.yml': definition,
    ['workflows/12/runs?event=merge_group&head_sha=' + head + '&per_page=2']: r === null
      ? { total_count: 0, workflow_runs: [] } : { total_count: 1, workflow_runs: [{ ...run, ...r }] },
    'runs/13/attempts/1/jobs': { total_count: jobs.length, jobs },
    'runs/13/artifacts': a === null ? { total_count: 0, artifacts: [] } : { total_count: 1, artifacts: [{ ...artifact, ...a }] },
  })[route], { repo, repoId: 11, head, name });
  assert.deepEqual(await find(), artifact);
  assert.equal(await find(null), 'no candidate');
  assert.equal(await find({}, null), 'no candidate');
  assert.equal(await find({ status: 'in_progress', conclusion: null }), 'not ready');
  for (const r of [{ run_attempt: 2 }, { event: 'push' }, { workflow_id: 9 }, { path: 'other' }, { head_sha: env.BASE_SHA },
    { head_repository: { ...repository, id: 10 } }, { conclusion: 'failure' }]) await assert.rejects(find(r));
  await assert.rejects(find({}, {}, [job, job]));
  for (const a of [{ expired: true }, { digest: null }, { name: 'other' }, { id: 0 },
    { workflow_run: { ...artifact.workflow_run, id: 1 } }]) await assert.rejects(find({}, a));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beta-'));
  try {
    await fs.writeFile(path.join(temp, 'unexpected'), 'unverified output');
    assert.equal(fallbackReason(temp), 'not ready');
    for (const reason of ['not eligible', 'no candidate', 'mismatch']) {
      const marker = path.join(temp, reason);
      await fs.writeFile(marker, 'unverified output');
      assert.equal(fallbackReason(temp), reason);
      await fs.unlink(marker);
    }
    await fs.writeFile(path.join(temp, 'verified'), '');
    assert.equal(fallbackReason(temp), null);
    t.ok('準備済み配布物を使わない理由は固定の4種類だけを返す', true);
    await download(new Response('abc'), artifact, path.join(temp, 'ok'));
    for (const bad of ['abd', 'a', 'abcd']) await assert.rejects(download(new Response(bad), artifact, path.join(temp, bad)));
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
  const files = ['latest.yml', ...['', '-x64', '-arm64'].flatMap(cpu => {
    const exe = 'Pleiad-' + version + '-win' + cpu + '.exe';
    return [exe, exe + '.blockmap'];
  })];
  checkFiles(files, version);
  for (const bad of [files.slice(1), [...files, '../evil'], [...files, files[0]]]) assert.throws(() => checkFiles(bad, version));
  t.ok('専用実行の同一性と生成物のハッシュ・長さ・構成を検証し、同名の別実行や改変を拒む', true);
}
