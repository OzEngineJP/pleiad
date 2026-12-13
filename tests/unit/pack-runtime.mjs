// 配布物に入れる実行場所の材料（scripts/pack-runtime.cjs・after-pack.cjs・node-runtime.json。無停止の更新 1-3）。
// Node の取得は注入した偽の取得元で行い、ネットワークは使わない。
//   - 公式の Node の取得: キャッシュ・SHA-256 と大きさの照合（合わなければ置かない・壊れたキャッシュは取り直す）
//   - resources\runtime と resources\app\manifest.json の中身（x64・arm64・Windows 以外）
//   - 固定の値（版・SHA-256 の形）と、afterPack の順序
//   - 動かさない OS・CPU の node-pty の prebuild は manifest の前に外す（読まないうえに大きい）
//   - ほかの CPU の native パッケージ（sherpa-onnx-win-arm64 など）も外し、x64 の配布物に ARM64 の .exe・.dll が残れば止める（読まないうえに大きい）
import { requireWithStubs } from '../lib/require-with-stubs.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { packSpeech, targets } = require('../../scripts/pack-speech.cjs');
const packRuntime = require('../../scripts/pack-runtime.cjs');
const manifestLib = require('../../desktop/runtime-manifest.cjs');
const runtime = require('../../desktop/runtime.cjs');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const name = 'pack-runtime';
export const title = '配布物の実行場所の材料: 公式の Node の取得と照合・runtime.json・manifest.json・afterPack の順序';

const sha = data => crypto.createHash('sha256').update(data).digest('hex');
/** Machine だけを持つ PE の頭（assertNoForeignArm64 が読む所） */
const fakePe = machine => {
  const b = Buffer.alloc(256);
  b.writeUInt16LE(0x5a4d, 0); b.writeUInt32LE(0x80, 0x3c); b.writeUInt32LE(0x4550, 0x80); b.writeUInt16LE(machine, 0x84);
  return b;
};

export default async function (t) {
  // ---- 固定の値
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'node-runtime.json'), 'utf8'));
  const archs = Object.entries(config.win32);
  t.ok('node-runtime.json: 版が 24 系（Electron の Node と同じメジャー版）で、x64 と arm64 がある', /^24\.\d+\.\d+$/.test(config.version) && archs.map(([arch]) => arch).sort().join() === 'arm64,x64');
  t.ok('node-runtime.json: どれも公式の URL（版と CPU を含む）・64 桁の SHA-256・大きさ', archs.every(([arch, entry]) => entry.url === `https://nodejs.org/dist/v${config.version}/win-${arch}/node.exe` && /^[0-9a-f]{64}$/.test(entry.sha256) && entry.size > 50_000_000));
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  t.ok('electron-builder.yml: afterPack は scripts/after-pack.cjs', /^afterPack:\s*\.\/scripts\/after-pack\.cjs\s*$/m.test(yml));
  const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'));
  const platformPackager = fs.readFileSync(builderRequire.resolve('./out/platformPackager.js'), 'utf8');
  const archive = fs.readFileSync(builderRequire.resolve('./out/targets/archive.js'), 'utf8');
  t.ok('electron-builder: afterPack は配布形式へ固める前に同じプロセスで走り、7z の引数はその env を読む',
    platformPackager.indexOf('await this.info.emitAfterPack(packContext)') > 0
    && platformPackager.indexOf('await this.doPack({') < platformPackager.indexOf('this.packageInDistributableFormat(appOutDir, arch, targets, taskManager)')
    && archive.indexOf('process.env.ELECTRON_BUILDER_7Z_FILTER') > 0 && archive.indexOf('process.env.ELECTRON_BUILDER_7Z_FILTER') < archive.indexOf('args.push(`-mf=${sevenZFilter}`)'));

  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'agent-host-pack-runtime-'));
  try {
    // ---- 取得と照合
    const good = Buffer.from('official-node-binary-'.repeat(100));
    const entry = { url: 'https://example.invalid/node.exe', size: good.length, sha256: sha(good) };
    const cacheDir = path.join(scratch, 'cache');
    let downloads = 0;
    const serve = body => async (url, file) => { downloads += 1; assertUrl(url); await fsp.writeFile(file, body); };
    const assertUrl = url => { if (url !== entry.url) throw new Error(`unexpected url ${url}`); };
    const first = await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir, download: serve(good) });
    t.ok('取得: 取って、SHA-256 を照合してキャッシュへ置く', downloads === 1 && fs.readFileSync(first).equals(good) && path.dirname(first) === cacheDir);
    const second = await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir, download: serve(Buffer.from('should not be called')) });
    t.ok('取得: キャッシュが合っていれば取り直さない', downloads === 1 && second === first);
    await fsp.writeFile(first, Buffer.concat([good.subarray(0, 50), Buffer.from('X'), good.subarray(51)]));   // 同じ大きさで 1 バイト違う
    const healed = await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir, download: serve(good) });
    t.ok('取得: キャッシュが壊れていれば（同じ大きさでも）取り直す', downloads === 2 && fs.readFileSync(healed).equals(good));
    const otherCache = path.join(scratch, 'cache2');
    let rejected;
    try { await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir: otherCache, download: serve(Buffer.concat([good.subarray(0, 50), Buffer.from('Y'), good.subarray(51)])) }); } catch (e) { rejected = e; }
    t.ok('取得: SHA-256 が固定の値と合わなければ失敗し、キャッシュに置かない・一時ファイルも残さない', /does not match scripts\/node-runtime\.json/.test(rejected?.message ?? '') && fs.readdirSync(otherCache).length === 0, String(rejected?.message));
    let truncated;
    try { await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir: otherCache, download: serve(good.subarray(0, 100)) }); } catch (e) { truncated = e; }
    t.ok('取得: 途中で切れた（大きさが違う）ものも置かない', truncated && fs.readdirSync(otherCache).length === 0);
    let failed;
    try { await packRuntime.ensureNodeExe(entry, { version: '24.21.0', arch: 'x64', cacheDir: otherCache, download: async () => { throw new Error('offline'); } }); } catch (e) { failed = e; }
    t.ok('取得: 取れなければそのまま失敗する（未確認の実行ファイルを入れない）', failed?.message === 'offline' && fs.readdirSync(otherCache).length === 0);

    // ---- afterPack の中身
    const makeOut = async (name, { agent = true } = {}) => {
      const out = path.join(scratch, name);
      const app = path.join(out, 'resources', 'app');
      for (const [rel, content] of Object.entries({ 'package.json': JSON.stringify({ name: 'agent-host', version: '7.1.0' }), 'core/server.mjs': 'export {};\n', 'web/a.js': 'a\n' })) {
        await fsp.mkdir(path.dirname(path.join(app, rel)), { recursive: true });
        await fsp.writeFile(path.join(app, rel), content);
      }
      for (const prebuild of ['win32-x64', 'win32-arm64', 'darwin-arm64']) {
        const dir = path.join(app, 'node_modules', 'node-pty', 'prebuilds', prebuild);
        await fsp.mkdir(path.join(dir, 'conpty'), { recursive: true });
        await fsp.writeFile(path.join(dir, 'pty.node'), prebuild);
        await fsp.writeFile(path.join(dir, 'conpty', 'conpty.dll'), prebuild);
      }
      // CPU ごとの native パッケージ（リリースは x64 の runner に arm64 の分を --force で足すので、両方が入る）
      for (const [pkg, files] of Object.entries({ 'sherpa-onnx-win-x64': ['sherpa-onnx.node', 'onnxruntime.dll'], 'sherpa-onnx-win-arm64': ['sherpa-onnx.node', 'onnxruntime.dll'],
        '@koromix/koffi-win32-x64': ['koffi.node'], '@koromix/koffi-win32-arm64': ['koffi.node'] })) {
        const dir = path.join(app, 'node_modules', ...pkg.split('/'));
        await fsp.mkdir(dir, { recursive: true });
        for (const file of files) await fsp.writeFile(path.join(dir, file), file.endsWith('.dll') ? fakePe(pkg.endsWith('arm64') ? 0xaa64 : 0x8664) : pkg);
      }
      if (agent) { await fsp.mkdir(path.join(out, 'resources', 'agent-browser'), { recursive: true }); await fsp.writeFile(path.join(out, 'resources', 'agent-browser', 'agent-browser.exe'), 'agent-bin'); }
      return out;
    };
    const armBytes = Buffer.concat([good, Buffer.from('!')]);
    const testConfig = { version: '24.21.0', win32: { x64: entry, arm64: { url: 'https://example.invalid/arm64/node.exe', size: armBytes.length, sha256: sha(armBytes) } } };
    const downloader = async (url, file) => { await fsp.writeFile(file, url.includes('arm64') ? armBytes : good); };
    const out = await makeOut('out-x64');
    const win = { electronPlatformName: 'win32', arch: 1, appOutDir: out,
      packager: { signIf: file => fsp.appendFile(file, '-signed') } };
    const zip = Buffer.from('archive');
    const fakeTargets = Object.fromEntries(Object.entries(targets).map(([key, value]) =>
      [key, { ...value, size: zip.length, sha256: sha(zip) }]));
    const urls = [];
    const options = { targets: fakeTargets, download: url => { urls.push(url); return zip; }, extract: (_, member) => Buffer.from(member) };
    await packSpeech({ ...win, arch: 3 }, options);
    await packSpeech({ ...win, electronPlatformName: 'darwin' }, options);
    t.ok('speech.cpp: Windows arm64 と Mac x64 は取得しない', urls.length === 0);
    for (const field of ['size', 'sha256']) {
      const wrong = { ...fakeTargets['win32-1'], [field]: field === 'size' ? zip.length + 1 : sha('changed') };
      let error;
      try { await packSpeech(win, { ...options, targets: { 'win32-1': wrong } }); } catch (e) { error = e; }
      t.ok(`speech.cpp: ${field} の違う ZIP は拒む`, error?.message.startsWith('Invalid speech.cpp archive'));
    }
    await packSpeech(win, options);
    const macDir = path.join(scratch, 'mac-arm64');
    await packSpeech({ electronPlatformName: 'darwin', arch: 3, appOutDir: macDir, packager: { appInfo: { productFilename: 'Test' } } }, options);
    const helper = path.join(macDir, 'Test.app', 'Contents', 'Helpers', 'speech');
    t.ok('speech.cpp: 対象別の公式 ZIP と Mac の実行場所', urls.at(-2).endsWith('/v0.17.0/speech-0.17.0-windows-x64-vulkan.zip')
      && urls.at(-1).endsWith('/v0.17.0/speech-0.17.0-macos-arm64-metal.zip') && fs.readFileSync(helper, 'utf8') === 'speech'
      && (process.platform === 'win32' || (fs.statSync(helper).mode & 0o111) === 0o111));
    t.ok('speech.cpp: 署名後にファイル一覧を作り、権利表示を同梱する', ['LICENSE', 'NOTICE', 'desktop/**'].every(file => yml.split(/\r?\n/).includes('  - ' + file))
      && ['LICENSE', 'NOTICE', 'desktop/LICENSE-speech.txt'].every(file => fs.statSync(path.join(ROOT, file)).size > 0));
    async function runAfterPack(appOutDir, arch, filter) {
      const calls = [];
      let packed, applied;
      const afterPack = requireWithStubs('scripts/after-pack.cjs', {
        'pack-agent-browser': async () => { calls.push('browser'); },
        'pack-speech': { async packSpeech() { calls.push('speech'); } },
        'pack-runtime': async ctx => {
          calls.push('runtime');
          applied = process.env.ELECTRON_BUILDER_7Z_FILTER;
          packed = await packRuntime.packRuntime(ctx, { config: testConfig, cacheDir, download: downloader });
        },
      });
      const original = process.env.ELECTRON_BUILDER_7Z_FILTER;
      try {
        if (filter === undefined) delete process.env.ELECTRON_BUILDER_7Z_FILTER;
        else process.env.ELECTRON_BUILDER_7Z_FILTER = filter;
        await afterPack({ electronPlatformName: 'win32', appOutDir, arch });
        t.ok('ブラウザーと音声を用意した後に実行環境を作る', calls.join() === 'browser,speech,runtime');
        t.ok('圧縮フィルターは既定が BCJ2 で指定値を優先する', applied === (filter ?? 'BCJ2'));
        return packed;
      } finally {
        if (original === undefined) delete process.env.ELECTRON_BUILDER_7Z_FILTER;
        else process.env.ELECTRON_BUILDER_7Z_FILTER = original;
      }
    }
    const packed = await runAfterPack(out, 1);
    const runtimeJson = JSON.parse(fs.readFileSync(path.join(out, 'resources', 'runtime', 'runtime.json'), 'utf8'));
    t.ok('afterPack（x64）: resources\\runtime\\node.exe は公式の Node と同じ中身', fs.readFileSync(path.join(out, 'resources', 'runtime', 'node.exe')).equals(good));
    t.ok('afterPack（x64）: runtime.json に Node の版・CPU・SHA-256・大きさと、agent-browser の SHA-256 を控える', runtimeJson.schema === 1 && runtimeJson.node.version === '24.21.0' && runtimeJson.node.arch === 'x64' && runtimeJson.node.sha256 === entry.sha256
      && runtimeJson.node.size === good.length && runtimeJson.agentBrowser.sha256 === sha('agent-bin') && runtimeJson.agentBrowser.size === 9 && runtimeJson.agentBrowser.dir === 'agent-browser');
    const manifest = await manifestLib.readManifest(path.join(out, 'resources', 'app'));
    t.ok('afterPack: resources\\app\\manifest.json は読めて、全ファイルが一致する（自身を含まない・版は package.json のもの）', manifest.appVersion === '7.1.0' && packed.manifest.buildHash === manifest.buildHash
      && Object.keys(manifest.files).join() === ['bin/speech.exe', 'core/server.mjs', 'node_modules/@koromix/koffi-win32-x64/koffi.node', 'node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll', 'node_modules/node-pty/prebuilds/win32-x64/pty.node',
        'node_modules/sherpa-onnx-win-x64/onnxruntime.dll', 'node_modules/sherpa-onnx-win-x64/sherpa-onnx.node', 'package.json', 'web/a.js'].join() && (await runtime.verifyTree(path.join(out, 'resources', 'app'), manifest, { deep: true })).ok);
    const prebuilds = dir => fs.readdirSync(path.join(dir, 'resources', 'app', 'node_modules', 'node-pty', 'prebuilds')).sort().join();
    t.ok('afterPack（x64）: 動かさない node-pty の prebuild（win32-arm64・darwin-arm64）は manifest の前に外し、win32-x64 は残す', packed.pruned.join() === 'darwin-arm64,win32-arm64' && prebuilds(out) === 'win32-x64');
    const cpuPackages = dir => ['sherpa-onnx-win-x64', 'sherpa-onnx-win-arm64', '@koromix/koffi-win32-x64', '@koromix/koffi-win32-arm64'].filter(pkg => fs.existsSync(path.join(dir, 'resources', 'app', 'node_modules', ...pkg.split('/')))).join();
    t.ok('afterPack（x64）: ほかの CPU の native パッケージ（sherpa-onnx-win-arm64・@koromix/koffi-win32-arm64）は manifest の前に外す（その CPU では読まないうえに大きい）',
      packed.prunedPackages.join() === '@koromix/koffi-win32-arm64,sherpa-onnx-win-arm64' && cpuPackages(out) === 'sherpa-onnx-win-x64,@koromix/koffi-win32-x64', JSON.stringify(packed.prunedPackages));
    const outArm = await makeOut('out-arm64');
    const packedArm = await runAfterPack(outArm, 3, 'off');
    t.ok('afterPack（arm64）: arm64 の Node を入れる', fs.readFileSync(path.join(outArm, 'resources', 'runtime', 'node.exe')).equals(armBytes) && JSON.parse(fs.readFileSync(path.join(outArm, 'resources', 'runtime', 'runtime.json'), 'utf8')).node.arch === 'arm64');
    t.ok('afterPack（arm64）: arm64 の prebuild と native パッケージだけを残す', prebuilds(outArm) === 'win32-arm64' && cpuPackages(outArm) === 'sherpa-onnx-win-arm64,@koromix/koffi-win32-arm64'
      && packedArm.prunedPackages.join() === '@koromix/koffi-win32-x64,sherpa-onnx-win-x64');
    // 外す仕組みが拾わない ARM64 の .exe・.dll が x64 の配布物に残れば、manifest を作らずに止める（arm64 の配布物では止めない）
    const outStray = await makeOut('out-stray');
    const strayDir = path.join(outStray, 'resources', 'app', 'node_modules', 'some-native', 'bin', 'arm64');
    await fsp.mkdir(strayDir, { recursive: true });
    await fsp.writeFile(path.join(strayDir, 'helper.dll'), fakePe(0xaa64));
    await fsp.writeFile(path.join(strayDir, 'helper.node'), fakePe(0xaa64));   // .node はフィルターが掛からず落ちないので見ない
    let stray;
    try { await packRuntime.packRuntime({ electronPlatformName: 'win32', arch: 1, appOutDir: outStray }, { config: testConfig, cacheDir, download: downloader }); } catch (e) { stray = e; }
    t.ok('afterPack（x64）: 外せない ARM64 の .dll が残れば、その場所を挙げて止め、manifest を書かない', /ARM64 executables .*node_modules\/some-native\/bin\/arm64\/helper\.dll$/.test(stray?.message?.split('. Remove')[0] ?? '')
      && !/helper\.node/.test(stray?.message ?? '') && !fs.existsSync(path.join(outStray, 'resources', 'app', 'manifest.json')), String(stray?.message));
    let strayArm = null;
    try { await packRuntime.assertNoForeignArm64(path.join(outStray, 'resources', 'app'), 'arm64'); } catch (e) { strayArm = e; }
    t.ok('afterPack（arm64）: arm64 の配布物の ARM64 のファイルでは止めない', strayArm === null);
    const outNoAgent = await makeOut('out-noagent', { agent: false });
    await packRuntime.packRuntime({ electronPlatformName: 'win32', arch: 1, appOutDir: outNoAgent }, { config: testConfig, cacheDir, download: downloader });
    t.ok('afterPack: agent-browser が無ければ runtime.json に載せない', !('agentBrowser' in JSON.parse(fs.readFileSync(path.join(outNoAgent, 'resources', 'runtime', 'runtime.json'), 'utf8'))));
    const outMac = await makeOut('out-mac');
    const mac = await packRuntime.packRuntime({ electronPlatformName: 'darwin', arch: 1, appOutDir: outMac }, { config: testConfig, cacheDir, download: async () => { throw new Error('mac は取らない'); } });
    t.ok('afterPack: Windows 以外は何もしない（macOS は対象の外）', mac === null && !fs.existsSync(path.join(outMac, 'resources', 'runtime')) && !fs.existsSync(path.join(outMac, 'resources', 'app', 'manifest.json')));
    // 配布物の形のまま、実行場所を組める（ビルドと main の部品の突き合わせ）
    const root = path.join(scratch, 'runtime-root');
    const installed = await runtime.install({ root, resourcesDir: path.join(out, 'resources') });
    const signed = fs.readFileSync(path.join(installed.appDir, 'bin', 'speech.exe'));
    t.ok('speech.cpp: 版ごとの実行場所と一覧が署名後の内容で一致する', signed.toString() === 'speech.exe-signed'
      && manifest.files['bin/speech.exe'].sha256 === sha(signed));
    t.ok('配布物の形から実行場所を組める: Node・木・agent-browser が揃う', fs.existsSync(installed.nodeExe) && (await runtime.verifyTree(installed.appDir, manifest, { deep: true })).ok && fs.existsSync(path.join(installed.agentBrowserDir, 'agent-browser.exe')));
  } finally {
    await fsp.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
