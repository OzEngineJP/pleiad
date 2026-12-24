// WSL ホスト（desktop/wsl.cjs。docs/specs/desktop.md）。
// wsl.exe も WSL も要らない。runner（run・spawnDetached）は身代わりで、tar だけは本物（macOS・Linux・Windows どれにもある）で展開して確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const wsl = require('../../desktop/wsl.cjs');
const { buildManifest } = require('../../desktop/runtime-manifest.cjs');

export const name = 'wsl-host';
export const title = 'WSL ホスト: ディストロの一覧・Node の版・写すファイル・tar の形・起こし直し・トークンの保存';

const utf16 = text => Buffer.from(`\ufeff${text}`, 'utf16le');

/** 試験用の resources\app の木。desktop/ と native の依存と、100 バイトを超える長い名前を混ぜる */
function makeAppRoot(dir) {
  const files = {
    'core/server.mjs': 'print("hi")\n'.repeat(30),
    'web/index.html': '<html></html>\n',
    'web/assets/app-abc123.js': 'console.log(1)\n',
    'bin/pleiad.mjs': '#!/usr/bin/env node\n',
    'node_modules/ws/index.js': 'module.exports = 1;\n',
    'node_modules/zod/index.js': 'module.exports = 2;\n',
    'node_modules/@modelcontextprotocol/sdk/dist/esm/index.js': 'export const x = 1;\n',
    'node_modules/pdfjs-dist/build/pdf.mjs': 'export const pdf = 1;\n',
    'desktop/main.cjs': 'require("electron")\n',
    'desktop/computer/overlay.cjs': 'x\n',
    'node_modules/koffi/index.js': 'native\n',
    'node_modules/@koromix/kyougou/index.js': 'native\n',
    'node_modules/sherpa-onnx-node/index.js': 'native\n',
    'node_modules/sherpa-onnx-win-x64/package.json': '{}\n',
    'node_modules/electron-updater/index.js': 'updater\n',
    'node_modules/agent-browser/bin/agent-browser-win-x64.exe': 'MZfake\n',
    // 100 バイトを超える相対パス（tar の prefix へ割る確認用）
    'node_modules/@modelcontextprotocol/sdk/node_modules/some-long-package-name-for-tar-prefix-split-test/deeply/nested/folder/with/very/long/path/leaf.js': 'long\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    const target = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  return dir;
}

export default async function (t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-wsl-host-'));
  try {
    const appRoot = makeAppRoot(path.join(tmp, 'app'));
    const manifest = await buildManifest(appRoot, { appVersion: '1.2.3-test' });

    // ---- ディストロの一覧（wsl -l -v は UTF-16LE）
    {
      const rows = wsl.parseDistroList(utf16('  NAME            STATE     VERSION\r\n* Ubuntu-22.04    Running   2\r\n  Debian GNU      Stopped   1\r\n'));
      t.ok('既定のディストロ・状態・版を読む（見出しの行は要らない）', rows.length === 2 && rows[0].isDefault === true && rows[0].name === 'Ubuntu-22.04'
        && rows[0].state === 'Running' && rows[0].version === 2 && rows[1].name === 'Debian GNU' && rows[1].isDefault === false);
      t.ok('文字列を渡しても読める（BOM を外す）', wsl.parseDistroList('\ufeff* Ubuntu-22.04    Running   2\r\n').length === 1);
      t.ok('読めない行は捨てる', wsl.parseDistroList('garbage\r\n\r\n').length === 0);
    }

    // ---- Node の版
    {
      t.ok('v22.16.0 は下限以上', wsl.nodeVersionOk(wsl.parseNodeVersion('v22.16.0\n')));
      t.ok('v23.1.0 も下限以上', wsl.nodeVersionOk(wsl.parseNodeVersion('v23.1.0')));
      t.ok('v22.15.9 は下限未満', !wsl.nodeVersionOk(wsl.parseNodeVersion('v22.15.9')));
      t.ok('v22.16.0-beta.1 は下限以上（先行版も番号だけで比べる）', wsl.nodeVersionOk(wsl.parseNodeVersion('v22.16.0-beta.1')));
      t.ok('無い・読めない Node は下限未満', !wsl.nodeVersionOk(null) && !wsl.nodeVersionOk(wsl.parseNodeVersion('command not found')));
    }

    // ---- 写すファイルの選び
    {
      const files = wsl.wslServerFiles(manifest);
      const has = rel => files.includes(rel);
      t.ok('core・web・bin と pure JS の依存は写す', has('core/server.mjs') && has('web/index.html') && has('bin/pleiad.mjs')
        && has('node_modules/ws/index.js') && has('node_modules/pdfjs-dist/build/pdf.mjs'));
      t.ok('desktop/ は写さない', !files.some(f => f.startsWith('desktop/')));
      t.ok('Windows 専用・native の依存は写さない', !files.some(f => /^node_modules\/(koffi|@koromix|sherpa-onnx-node|sherpa-onnx-[^/]+|electron-updater|agent-browser)\//.test(f)));
      t.ok('長い名前も写す対象に入る', has('node_modules/@modelcontextprotocol/sdk/node_modules/some-long-package-name-for-tar-prefix-split-test/deeply/nested/folder/with/very/long/path/leaf.js'));
      t.ok('並べ替え済みで出す', files.every((f, i) => i === 0 || files[i - 1] < f));
      t.ok('manifest が無ければ投げる', (() => { try { wsl.wslServerFiles({}); return false; } catch { return true; } })());
    }

    // ---- 版の名前
    {
      const key = wsl.versionKeyOf(manifest);
      t.ok('版の名前は <版>-<ビルドの短いハッシュ>', /^1\.2\.3-test-[0-9a-f]{12}$/.test(key));
      t.ok('版の名前に使えない字は置き換える', wsl.versionKeyOf({ appVersion: 'a b/c', buildHash: '' }).startsWith('a_b_c-'));
    }

    // ---- tar（本物の tar で展開して確かめる）
    {
      const files = wsl.wslServerFiles(manifest);
      const key = wsl.versionKeyOf(manifest);
      const entries = [
        ...files.map(rel => ({ data: path.join(appRoot, ...rel.split('/')), path: `${key}/${rel}` })),
        { data: Buffer.from('marker\n', 'utf8'), path: `${key}/${wsl.MARKER_FILE}` },
      ];
      const chunks = [];
      for await (const chunk of wsl.tarChunks(entries)) chunks.push(chunk);
      const tarFile = path.join(tmp, 'server.tar');
      fs.writeFileSync(tarFile, Buffer.concat(chunks));
      const out = path.join(tmp, 'extract');
      fs.mkdirSync(out, { recursive: true });
      const r = spawnSync('tar', ['-xf', tarFile, '-C', out], { encoding: 'utf8' });
      t.ok('本物の tar で展開できる', r.status === 0, r.stderr);
      let all = true;
      for (const rel of files) {
        const got = fs.readFileSync(path.join(out, key, ...rel.split('/')));
        const want = fs.readFileSync(path.join(appRoot, ...rel.split('/')));
        if (!got.equals(want)) all = false;
      }
      t.ok('中身が元の木と一致する（長い名前の prefix 割りも通る）', all
        && fs.readFileSync(path.join(out, key, wsl.MARKER_FILE), 'utf8') === 'marker\n');
      const size = fs.statSync(tarFile).size;
      t.ok('tar は 512 の倍数で、終わりの印の 2 ブロックで終わる', size % 512 === 0 && fs.readFileSync(tarFile).subarray(size - 1024).every(b => b === 0));
      t.ok('1 バイトのファイルも詰め物を付ける', await (async () => {
        const out2 = [];
        for await (const c of wsl.tarChunks([{ path: 'k/a', data: Buffer.from('x') }])) out2.push(c);
        return Buffer.concat(out2).length === 512 + 512 + 1024;
      })());
    }

    // ---- ディストロの中の状態の読み方
    {
      const control = { version: 1, pid: 4242, origin: 'http://127.0.0.1:7531', cliToken: 'abc', startedAt: '2026-12-21T00:00:00.000Z', appVersion: '1.2.3-test', kind: 'server' };
      const text = [
        '@@node', 'v22.16.0', '@@marker', JSON.stringify({ schema: 1, appVersion: '1.2.3-test', buildHash: manifest.buildHash }), '',
        '@@control', JSON.stringify(control, null, 2), '@@alive', '4242', '',
      ].join('\n');
      const info = wsl.parseInspect(text);
      t.ok('Node・印・control.json・生きている pid を読む', info.node?.major === 22 && info.installed?.buildHash === manifest.buildHash
        && info.control?.origin === 'http://127.0.0.1:7531' && info.alivePid === 4242);
      const dead = wsl.parseInspect(['@@node', '', '@@marker', '', '@@control', '', '@@alive', 'none'].join('\n'));
      t.ok('何も無ければ null・null', dead.node === null && dead.installed === null && dead.control === null && dead.alivePid === null);
    }

    // ---- Node の探し方: wsl.exe の `bash -lc` は対話でないので、~/.bashrc の後半（nvm など）で足す PATH を、対話のログインシェルから写す
    //      本物の bash で走らせる（Windows の Git Bash は WSL と別物なので省く）
    if (process.platform !== 'win32') {
      const home = path.join(tmp, 'home');
      const custom = path.join(home, 'custom', 'bin');
      fs.mkdirSync(custom, { recursive: true });
      fs.writeFileSync(path.join(custom, 'node'), '#!/bin/sh\necho v24.22.0\n', { mode: 0o755 });
      // Ubuntu の既定の ~/.bashrc と同じく、対話でなければ冒頭で抜ける。挨拶の出力も混ぜる
      fs.writeFileSync(path.join(home, '.bashrc'), `case $- in *i*) ;; *) return;; esac\necho "welcome"\nexport PATH="${custom}:$PATH"\n`);
      fs.writeFileSync(path.join(home, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
      const r = spawnSync('bash', ['-lc', wsl.inspectScript('k')], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' }, timeout: 30_000 });
      const info = wsl.parseInspect(r.stdout);
      t.ok('~/.bashrc の後半で PATH に足す Node（nvm など）を、対話でない bash -lc からも見つける', info.node?.major === 24 && info.node?.minor === 22, r.stdout + r.stderr);
      const plain = spawnSync('bash', ['-lc', wsl.inspectScript('k', { withNode: false })], { encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' }, timeout: 30_000 });
      t.ok('起動・停止の待ちの読み取りは Node を探さない（対話のシェルを毎回起こさない）', wsl.parseInspect(plain.stdout).node === null && !wsl.inspectScript('k', { withNode: false }).includes('-lic'));
    }
    {
      // Windows のドライブ（/mnt/c/…）の node は使わず、/mnt/wsl など Linux の置き場の node は使う
      const caseLine = wsl.nodeResolveScript().split('\n').find(line => line.startsWith('case "$PLEIAD_NODE"'));
      const kept = node => spawnSync('bash', ['-c', `PLEIAD_NODE='${node}'\n${caseLine}\nprintf %s "$PLEIAD_NODE"`],
        { encoding: 'utf8', env: { HOME: '/nonexistent', PATH: '/usr/bin:/bin' }, timeout: 10_000 }).stdout;
      t.ok('Windows のドライブ（/mnt/c/…）の node は使わない', kept('/mnt/c/Program Files/nodejs/node') === '');
      t.ok('/mnt/wsl の Linux の node は使う', kept('/mnt/wsl/tools/node/bin/node') === '/mnt/wsl/tools/node/bin/node');
      t.ok('ふつうの Linux の node は使う', kept('/usr/local/bin/node') === '/usr/local/bin/node');
    }
    if (process.platform !== 'win32') {
      // 起こすスクリプトの頭（トークンを標準入力から 1 行で読む行）を本物の bash で確かめる
      const token = 'f'.repeat(32);
      const lines = ['IFS= read -r pleiad_token || exit 1', '[ ${#pleiad_token} -eq 32 ] || exit 1', 'printf %s "$pleiad_token"'].join('\n');
      const ok = spawnSync('bash', ['-c', lines], { input: `${token}\n`, encoding: 'utf8', timeout: 10_000 });
      const short = spawnSync('bash', ['-c', lines], { input: 'short\n', encoding: 'utf8', timeout: 10_000 });
      const empty = spawnSync('bash', ['-c', lines], { input: '', encoding: 'utf8', timeout: 10_000 });
      t.ok('トークンは標準入力から 1 行で読み、形が違う・無いときは起こさない', ok.status === 0 && ok.stdout === token && short.status === 1 && empty.status === 1,
        JSON.stringify({ ok: [ok.status, ok.stdout], short: short.status, empty: empty.status }));
    }

    // ---- ホストの操作（runner は身代わり）
    {
      const cipher = { encrypt: async v => `enc:${Buffer.from(String(v)).toString('base64')}`, decrypt: async v => Buffer.from(String(v).slice(4), 'base64').toString() };
      const makeHost = (state, calls = []) => {
        const run = async (args, opts = {}) => {
          calls.push({ args, opts });
          if (args[0] === '-l' && args[1] === '--running') {
            if (state.runningTimeout) throw Object.assign(new Error('wsl.exe timed out'), { code: 'wsl-timeout' });
            const names = state.awake ?? ['Ubuntu-22.04'];
            return names.length ? { code: 0, stdout: utf16(names.join('\r\n') + '\r\n'), stderr: Buffer.alloc(0) } : { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          }
          if (args[0] === '-l') return { code: 0, stdout: utf16(state.listText ?? '  NAME      STATE     VERSION\n* Ubuntu-22.04    Running   2\n'), stderr: Buffer.alloc(0) };
          if (args[0] === '-d' && args[3] === 'bash') {
            const script = args[5];
            if (script.includes('@@node')) {
              if (state.inspectFail) return { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('wsl.exe failed') };
              return { code: 0, stdout: Buffer.from([
                '@@node', state.node ?? '', '@@marker', state.marker ?? '', '',
                '@@control', state.control ?? '', '@@alive', state.alive ? String(state.pid) : 'none', '',
              ].join('\n'), 'utf8'), stderr: Buffer.alloc(0) };
            }
            if (script.includes('tar -xf')) {
              const chunks = [];
              for await (const c of opts.input) chunks.push(c);
              state.tar = Buffer.concat(chunks);
              state.marker = JSON.stringify({ schema: 1, appVersion: manifest.appVersion, buildHash: manifest.buildHash });
              return { code: state.tarExit ?? 0, stdout: Buffer.alloc(0), stderr: Buffer.from(state.tarStderr ?? '') };
            }
            if (script.includes('kill ')) { state.alive = false; state.control = ''; return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
            if (script.includes('for d in')) return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
            if (script.includes('rm -rf')) { state.marker = ''; return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
            return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          }
          return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        };
        const spawnDetached = args => { calls.push({ args, detached: true }); state.spawns = (state.spawns ?? 0) + 1; return { pid: 5000 + state.spawns }; };
        return wsl.createWslHosts({
          run, spawnDetached, appRoot, manifest, stateDir: state.stateDir,
          cipher, log: () => {}, now: () => state.now ?? 0, wait: async () => {},
        });
      };

      // 一覧
      {
        const state = { stateDir: path.join(tmp, 's1'), node: 'v22.16.0', marker: JSON.stringify({ schema: 1, buildHash: manifest.buildHash }), alive: true, pid: 11, control: JSON.stringify({ origin: 'http://127.0.0.1:7000' }) };
        const rows = await makeHost(state).listDistros();
        t.ok('一覧に Node の判定・インストール済み・稼働を付ける', rows.length === 1 && rows[0].name === 'Ubuntu-22.04'
          && rows[0].awake === true && rows[0].nodeOk === true && rows[0].installed === true && rows[0].running === true);
      }
      {
        // 止まっているディストロに wsl.exe -d を打つとそれだけで起動するので、一覧では中を読まない
        const calls = [];
        const state = { stateDir: path.join(tmp, 's1b'), node: 'v22.16.0', awake: ['Ubuntu-22.04'],
          listText: '  NAME      STATE     VERSION\n* Ubuntu-22.04    Running   2\n  Debian    Stopped   2\n' };
        const rows = await makeHost(state, calls).listDistros();
        const debian = rows.find(r => r.name === 'Debian');
        const touched = calls.filter(c => c.args?.[0] === '-d').map(c => c.args[1]);
        t.ok('止まっているディストロは一覧で起こさない（中を読まず、分からない値は null）', debian?.awake === false && debian.nodeOk === null
          && debian.installed === null && debian.running === false && !touched.includes('Debian') && touched.includes('Ubuntu-22.04'));
        state.awake = [];
        const none = await makeHost(state, []).listDistros();
        t.ok('動いているディストロが無い（wsl.exe が 0 以外で終わる）ときは全部止まっている扱い', none.length === 2 && none.every(r => r.awake === false));
        state.runningTimeout = true;
        const unknownCalls = [];
        const unknown = await makeHost(state, unknownCalls).listDistros();
        t.ok('動いているかを読めなかった（時間切れ）ときは止まっていると言わず awake: null にし、どれも起こさない', unknown.length === 2
          && unknown.every(r => r.awake === null && r.nodeOk === null) && !unknownCalls.some(c => c.args?.[0] === '-d'));
        t.ok('名前だけの一覧は UTF-16LE と NUL・BOM を除いて読む', JSON.stringify(wsl.parseNameList(Buffer.concat([Buffer.from([0xff, 0xfe]), utf16('Ubuntu\r\nDebian\0\r\n')]))) === '["Ubuntu","Debian"]');
      }
      {
        // 動いているディストロの中が読めなかった（wsl.exe の時間切れ・異常終了）: 止まっている扱いにしない
        const state = { stateDir: path.join(tmp, 's1c'), awake: ['Ubuntu-22.04'], inspectFail: true };
        const rows = await makeHost(state).listDistros();
        t.ok('中を読めなかったときは running: null（止まっている扱いにしない）', rows.length === 1 && rows[0].awake === true
          && rows[0].running === null && rows[0].nodeOk === null && rows[0].installed === null, JSON.stringify(rows));
      }

      // 写す
      {
        const state = { stateDir: path.join(tmp, 's2'), node: 'v22.16.0' };
        const calls = [];
        const host = makeHost(state, calls);
        const first = await host.install('Ubuntu-22.04');
        t.ok('初回は木を写す', first.installed === true && first.alreadyInstalled === false && state.tar?.length > 0);
        const tarCalls = () => calls.filter(c => c.args?.[5]?.includes('tar -xf')).length;
        const before = tarCalls();
        const second = await host.install('Ubuntu-22.04');
        t.ok('同じ版の印があれば写し直さない', second.alreadyInstalled === true && tarCalls() === before);
        t.ok('写した tar の中に印が末尾にある', (() => {
          const tar = state.tar;
          const last = findEntry(tar, `${wsl.versionKeyOf(manifest)}/${wsl.MARKER_FILE}`);
          return last != null;
        })());
        const out = path.join(tmp, 's2-out');
        fs.mkdirSync(out, { recursive: true });
        fs.writeFileSync(path.join(tmp, 's2.tar'), state.tar);
        const r = spawnSync('tar', ['-xf', path.join(tmp, 's2.tar'), '-C', out], { encoding: 'utf8' });
        t.ok('写した tar は本物の tar で展開できて中身が合う', r.status === 0
          && fs.readFileSync(path.join(out, wsl.versionKeyOf(manifest), 'core', 'server.mjs')).equals(fs.readFileSync(path.join(appRoot, 'core', 'server.mjs'))));
        state.tarExit = 1; state.marker = '';
        try { await host.install('Ubuntu-22.04'); t.ok('写しが失敗したら投げる', false); }
        catch (e) { t.ok('写しが失敗したら投げる', e.code === 'install-failed'); }
      }

      // 起こす（新規）
      {
        const state = { stateDir: path.join(tmp, 's3'), node: 'v22.16.0' };
        const calls = [];
        const patchedRun = async (args, opts = {}) => {
            if (args[0] === '-d' && args[3] === 'bash' && args[5].includes('@@node')) {
              return { code: 0, stdout: Buffer.from(['@@node', 'v22.16.0', '@@marker', state.marker ?? '', '', '@@control', state.control ?? '', '@@alive', state.alive ? String(state.pid) : 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) };
            }
            if (args[5]?.includes('tar -xf')) {
              calls.push('install');
              for await (const _ of opts.input) { /* 写しを最後まで読む */ }
              state.marker = JSON.stringify({ schema: 1, buildHash: manifest.buildHash });
            }
            return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          };
        const patched = wsl.createWslHosts({
          run: patchedRun,
          spawnDetached: (args, opts = {}) => { calls.push('spawn'); state.spawnScript = args.at(-1); state.spawnInput = opts.input; state.alive = true; state.pid = 777; state.control = JSON.stringify({ origin: 'http://127.0.0.1:7531', pid: 777 }); return { pid: 900 }; },
          appRoot, manifest, stateDir: state.stateDir, cipher, log: () => {}, now: () => 0, wait: async () => {},
        });
        const started = await patched.start('Ubuntu-22.04');
        t.ok('サーバーは利用者のターミナルと同じ PATH で探した Node で起こす（見つからなければ起こさない）', state.spawnScript.includes(wsl.nodeResolveScript())
          && state.spawnScript.includes('[ -n "$PLEIAD_NODE" ] || exit 127') && /exec env PLEIAD_PORT=\d+ PLEIAD_TOKEN="\$pleiad_token" PLEIAD_SERVER_LOG="\$HOME\/[^"]+\/logs\/server\.log" "\$PLEIAD_NODE" /.test(state.spawnScript));
        t.ok('画面のトークンは wsl.exe のコマンドラインに載せず標準入力で渡す（プロセス一覧で読まれない）',
          state.spawnInput === `${started.token}\n` && !state.spawnScript.includes(started.token)
          && state.spawnScript.includes('IFS= read -r pleiad_token || exit 1') && state.spawnScript.includes('[ ${#pleiad_token} -eq 32 ] || exit 1'));
        t.ok('未準備のディストロは、先に今の版の木を写してから起こす', started.installed === true && calls.join(',') === 'install,spawn');
        t.ok('起こしたら control.json の origin と渡したトークンで URL を返す', started.reused === false
          && started.url === 'http://127.0.0.1:7531/?token=' + encodeURIComponent(started.token));
        const saved = JSON.parse(fs.readFileSync(path.join(state.stateDir, 'wsl-hosts.json'), 'utf8'));
        t.ok('トークンは暗号化して保存する（平文で置かない）', saved.distros['Ubuntu-22.04'].token.startsWith('enc:')
          && !JSON.stringify(saved).includes(started.token));
        const again = await patched.start('Ubuntu-22.04');
        t.ok('動いているトークンの分かるサーバーは付け直す（写さず起こさない）', again.reused === true && again.url === started.url && calls.join(',') === 'install,spawn');
        // アプリの更新で版が変わった: トークンは分かっても、古い版で動くサーバーは止めて、写してから起こし直す
        state.marker = JSON.stringify({ schema: 1, buildHash: 'old-build' });
        state.kill = () => { calls.push('kill'); state.alive = false; state.control = ''; };
        const upgraded = await wsl.createWslHosts({
          run: async (args, opts = {}) => {
            if (!args[5]?.includes('@@node') && args[5]?.includes('kill ')) { state.kill(); return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; }
            if (args[5]?.includes('tar -xf') && state.alive) calls.push('install-while-running');
            if (args[5]?.includes('for d in') && state.alive) calls.push('prune-while-running');
            return patchedRun(args, opts);
          },
          spawnDetached: () => { calls.push('spawn'); state.alive = true; state.pid = 778; state.control = JSON.stringify({ origin: 'http://127.0.0.1:7531', pid: 778 }); return { pid: 902 }; },
          appRoot, manifest, stateDir: state.stateDir, cipher, log: () => {}, now: () => 0, wait: async () => {},
        }).start('Ubuntu-22.04');
        t.ok('古い版で動くサーバーは止めてから写し、起こし直す（動いている木を片付けで消さない）', upgraded.reused === false && upgraded.installed === true
          && calls.slice(2).join(',') === 'kill,install,spawn' && upgraded.token === started.token);
      }

      // 起こす（古いトークンの分からないサーバーが残っている）
      {
        const calls = [];
        const state = { alive: true, pid: 123, control: JSON.stringify({ origin: 'http://127.0.0.1:7000', pid: 123 }) };
        const host = wsl.createWslHosts({
          run: async (args) => {
            if (args[0] === '-d' && args[3] === 'bash' && args[5].includes('@@node')) {
              return { code: 0, stdout: Buffer.from(['@@node', 'v22.16.0', '@@marker', '', '@@control', state.control, '@@alive', state.alive ? String(state.pid) : 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) };
            }
            if (args[5].includes('kill ')) { calls.push('kill'); state.alive = false; state.control = ''; }
            return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          },
          spawnDetached: () => { calls.push('spawn'); state.alive = true; state.pid = 999; state.control = JSON.stringify({ origin: 'http://127.0.0.1:7532', pid: 999 }); return { pid: 901 }; },
          appRoot, manifest, stateDir: path.join(tmp, 's4'), cipher, log: () => {}, now: () => 0, wait: async () => {},
        });
        const started = await host.start('Ubuntu-22.04');
        t.ok('トークンの分からない古いサーバーは止めてから起こし直す', started.reused === false && started.pid === 999
          && calls.includes('kill') && calls.includes('spawn'));
      }

      // トークンの保存に失敗しても窓は開き、後の保存は止まらない
      {
        const blocked = path.join(tmp, 's8');
        fs.writeFileSync(blocked, 'not a folder');
        const state = { marker: JSON.stringify({ schema: 1, buildHash: manifest.buildHash }) };
        const logs = [];
        const host = wsl.createWslHosts({
          run: async (args) => {
            if (args[5]?.includes('@@node')) {
              return { code: 0, stdout: Buffer.from(['@@node', 'v22.16.0', '@@marker', state.marker, '', '@@control', state.control ?? '', '@@alive', state.alive ? String(state.pid) : 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) };
            }
            if (args[5]?.includes('kill ')) { state.alive = false; state.control = ''; }
            return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          },
          spawnDetached: () => { state.alive = true; state.pid = (state.pid ?? 600) + 1; state.control = JSON.stringify({ origin: 'http://127.0.0.1:7540', pid: state.pid }); return { pid: 1 }; },
          appRoot, manifest, stateDir: blocked, cipher, log: line => logs.push(line), now: () => 0, wait: async () => {},
        });
        const first = await host.start('Ubuntu-22.04');
        t.ok('トークンを保存できなくても、起きたサーバーの URL を返す（理由はログへ）', first.reused === false && /saving the token failed/.test(logs.join('\n')));
        fs.rmSync(blocked);
        const second = await host.start('Ubuntu-22.04');
        const saved = JSON.parse(fs.readFileSync(path.join(blocked, 'wsl-hosts.json'), 'utf8'));
        t.ok('1 回の保存の失敗で、後の保存が止まらない', second.reused === false && typeof saved.distros?.['Ubuntu-22.04']?.token === 'string');
      }

      // 止める・消す
      {
        const calls = [];
        const state = { alive: true, pid: 321, control: JSON.stringify({ pid: 321 }) };
        const host = wsl.createWslHosts({
          run: async (args) => {
            if (args[0] === '-d' && args[3] === 'bash' && args[5].includes('@@node')) {
              return { code: 0, stdout: Buffer.from(['@@node', 'v22.16.0', '@@marker', '', '@@control', state.control, '@@alive', state.alive ? String(state.pid) : 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) };
            }
            if (args[5].includes('kill ')) { calls.push('kill'); state.alive = false; }
            if (args[5].includes('rm -rf')) calls.push('rm');
            return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          },
          spawnDetached: () => { throw new Error('should not spawn'); },
          appRoot, manifest, stateDir: path.join(tmp, 's5'), cipher, log: () => {}, now: () => 0, wait: async () => {},
        });
        const stopped = await host.stop('Ubuntu-22.04');
        t.ok('止めるのは control.json の pid だけ（データ置き場には触れない）', stopped.wasRunning === true && calls.includes('kill') && !calls.includes('rm'));
        await host.stop('Ubuntu-22.04');
        const removed = await host.remove('Ubuntu-22.04');
        t.ok('消すのは写した木だけ', removed.removed === true && calls.includes('rm'));
      }

      // Node が無いディストロでは起こさない
      {
        const host = wsl.createWslHosts({
          run: async () => ({ code: 0, stdout: Buffer.from(['@@node', '', '@@marker', '', '@@control', '', '@@alive', 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) }),
          spawnDetached: () => { throw new Error('should not spawn'); },
          appRoot, manifest, stateDir: path.join(tmp, 's7'), cipher, log: () => {}, now: () => 0, wait: async () => {},
        });
        try { await host.start('Ubuntu-22.04'); t.ok('Node が無ければ no-node で断る', false); }
        catch (e) { t.ok('Node が無ければ no-node で断る', e.code === 'no-node'); }
      }

      // 起こす前の読み取りが wsl.exe の時間切れなどで失敗した: Node が無い（no-node）と同じにしない
      {
        const host = wsl.createWslHosts({
          run: async () => { throw Object.assign(new Error('wsl.exe timed out'), { code: 'wsl-timeout' }); },
          spawnDetached: () => { throw new Error('should not spawn'); },
          appRoot, manifest, stateDir: path.join(tmp, 's9'), cipher, log: () => {}, now: () => 0, wait: async () => {},
        });
        try { await host.start('Ubuntu-22.04'); t.ok('読み取りの失敗は no-node に読み替えない', false); }
        catch (e) { t.ok('読み取りの失敗は no-node に読み替えない（時間切れのまま伝える）', e.code === 'wsl-timeout' && !/Node\.js/.test(e.message), `${e.code} ${e.message}`); }
      }

      // 起動の待ちの時間切れ
      {
        let clock = 0;
        const host = wsl.createWslHosts({
          run: async () => ({ code: 0, stdout: Buffer.from(['@@node', 'v22.16.0', '@@marker', '', '@@control', '', '@@alive', 'none', ''].join('\n'), 'utf8'), stderr: Buffer.alloc(0) }),
          spawnDetached: () => ({ pid: 1 }),
          appRoot, manifest, stateDir: path.join(tmp, 's6'), cipher, log: () => {},
          now: () => (clock += 60_000), wait: async () => {},
        });
        try { await host.start('Ubuntu-22.04'); t.ok('control.json が現れなければ時間切れで投げる', false); }
        catch (e) { t.ok('control.json が現れなければ時間切れで投げる', e.code === 'start-timeout'); }
      }

      // ホスト ID（本体の窓のホストの一覧で使う。中のサーバーの own-host-id と同じ値）・ポート
      {
        const state = { stateDir: path.join(tmp, 's7'), awake: ['Ubuntu-22.04'], hostIdFile: '' };
        const phases = [];
        const inspectOut = () => Buffer.from(['@@node', 'v22.16.0', '@@marker', state.marker ?? '', '', '@@control', state.control ?? '',
          '@@hostid', state.hostIdFile, '@@alive', state.alive ? String(state.pid) : 'none', ''].join('\n'), 'utf8');
        const run = async (args, opts = {}) => {
          if (args[0] === '-l' && args[1] === '--running') return { code: 0, stdout: utf16(state.awake.join('\r\n') + '\r\n'), stderr: Buffer.alloc(0) };
          if (args[0] === '-l') return { code: 0, stdout: utf16('  NAME      STATE     VERSION\n* Ubuntu-22.04    Running   2\n  Debian    Stopped   2\n'), stderr: Buffer.alloc(0) };
          if (args[5]?.includes('@@node')) {
            if (args[5].includes('-lic') && state.counting) state.nodeProbes = (state.nodeProbes ?? 0) + 1;
            return { code: 0, stdout: inspectOut(), stderr: Buffer.alloc(0) };
          }
          if (args[5]?.includes('tar -xf')) { for await (const _ of opts.input) { /* 読み切る */ } state.marker = JSON.stringify({ schema: 1, buildHash: manifest.buildHash }); }
          if (args[5]?.startsWith('kill ')) { state.alive = false; state.control = ''; }
          return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
        };
        const picked = [];
        const host = wsl.createWslHosts({
          run, appRoot, manifest, stateDir: state.stateDir, cipher, log: () => {}, now: () => 0, wait: async () => {},
          pickPort: async port => { picked.push(port); return 7531; },
          probeHostId: async (origin, token) => { state.probed = { origin, token }; return state.named ?? null; },
          spawnDetached: args => {
            state.spawnScript = args.at(-1);
            // 起こしたサーバーは own-host-id が無ければ書かれたものを読む（スクリプトの printf の値）
            const m = state.spawnScript.match(/printf '%s\\n' ([a-z2-7]{26})/);
            if (!state.hostIdFile && m) state.hostIdFile = m[1];
            state.alive = true; state.pid = 4242; state.control = JSON.stringify({ origin: 'http://127.0.0.1:7531', pid: 4242 });
            return { pid: 1 };
          },
        });
        const first = await host.listDistros();
        const second = await host.listDistros({ withNode: false });
        const idOf = (rows, name) => rows.find(r => r.name === name)?.hostId;
        t.ok('ディストロごとにホスト ID を決め、止まっているディストロにも付ける', first.length === 2 && first.every(r => wsl.HOST_ID_RE.test(r.hostId))
          && idOf(first, 'Ubuntu-22.04') !== idOf(first, 'Debian'));
        t.ok('ホスト ID は覚えて、次の一覧でも同じ', idOf(second, 'Ubuntu-22.04') === idOf(first, 'Ubuntu-22.04') && idOf(second, 'Debian') === idOf(first, 'Debian'));
        t.ok('Node を探さない一覧は、Node の判定を null で返す', second.find(r => r.name === 'Ubuntu-22.04')?.nodeOk === null);
        state.counting = true;
        const started = await host.start('Ubuntu-22.04', { onPhase: p => phases.push(p) });
        state.counting = false;
        t.ok('起こす前に、中のサーバーの own-host-id が無ければ覚えた ID を書く（あれば触らない）', state.spawnScript.includes(`printf '%s\\n' ${idOf(first, 'Ubuntu-22.04')}`)
          && state.spawnScript.includes('[ -s "$HOME/.pleiad/own-host-id" ] ||') && started.hostId === idOf(first, 'Ubuntu-22.04'));
        t.ok('ポートは Windows の 127.0.0.1 で空いているものを選び、Windows の Pleiad の既定（7420）を避ける', picked[0] === wsl.DEFAULT_PORT && wsl.DEFAULT_PORT !== 7420
          && state.spawnScript.includes('PLEIAD_PORT=7531 '));
        t.ok('写し始め・起こし始めを知らせる', phases.join(',') === 'copying,starting');
        t.ok('写す前の確かめでは Node を探さない（対話のシェルを起こすのは start の最初の 1 回だけ）', state.nodeProbes === 1, String(state.nodeProbes));

        // 前から WSL で Pleiad を使っていた: 中の own-host-id に合わせる
        const other = 'b'.repeat(26);
        state.hostIdFile = other;
        const adopted = await host.listDistros();
        t.ok('動いているディストロの中に別の own-host-id があれば、その ID に合わせて覚え直す', idOf(adopted, 'Ubuntu-22.04') === other
          && idOf(await host.listDistros({ withNode: false }), 'Ubuntu-22.04') === other);
        const reused = await host.start('Ubuntu-22.04');
        t.ok('付け直したサーバーのホスト ID も中の own-host-id', reused.reused === true && reused.hostId === other);
        // 中継を有効にしたサーバーは own-host-id でなく中継の ID を名乗る: 名乗り（ready の hostId）を正本にする
        const relay = 'c'.repeat(26);
        state.named = relay;
        const named = await host.listDistros();
        t.ok('動いているサーバーの名乗る ID が own-host-id と違えば、名乗りに合わせて覚え直す', idOf(named, 'Ubuntu-22.04') === relay
          && state.probed?.origin === 'http://127.0.0.1:7531' && /^[0-9a-f]{32}$/.test(state.probed?.token));
        const reusedNamed = await host.start('Ubuntu-22.04');
        t.ok('付け直したサーバーのホスト ID も名乗りの ID', reusedNamed.reused === true && reusedNamed.hostId === relay);
        state.named = null;
        await host.remove('Ubuntu-22.04');
        const afterRemove = JSON.parse(fs.readFileSync(path.join(state.stateDir, 'wsl-hosts.json'), 'utf8')).distros['Ubuntu-22.04'];
        t.ok('写した木を消しても、ホスト ID は覚えたまま（トークンは捨てる）', afterRemove.hostId === relay && !afterRemove.token);
      }
    }

    // ---- 動いているサーバーの名乗り（本物の WebSocket）
    {
      const { WebSocketServer } = await import('ws');
      const relay = 'd'.repeat(26);
      const seen = [];
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise(resolve => server.once('listening', resolve));
      server.on('connection', (socket, req) => {
        seen.push(req.url);
        const token = new URL(req.url, 'http://x').searchParams.get('token');
        if (token === 'silent') return;
        socket.send(JSON.stringify({ kind: 'hello-extra' }));
        socket.send(JSON.stringify({ kind: 'ready', hostId: token === 'bad' ? 'NOT-AN-ID' : relay }));
      });
      const origin = `http://127.0.0.1:${server.address().port}`;
      try {
        t.ok('ready の hostId を読む（/ws にトークンを付けてつなぐ）', await wsl.probeServerHostId(origin, 'a'.repeat(32)) === relay && seen[0] === `/ws?token=${'a'.repeat(32)}`);
        t.ok('形の違う hostId は使わない', await wsl.probeServerHostId(origin, 'bad') === null);
        t.ok('ready が来なければ時間切れで null', await wsl.probeServerHostId(origin, 'silent', { timeoutMs: 200 }) === null);
        t.ok('つながらなければ null', await wsl.probeServerHostId('http://127.0.0.1:1', 'x', { timeoutMs: 2000 }) === null);
      } finally { for (const c of server.clients) c.terminate(); server.close(); }
    }

    // ---- 空いているポートを選ぶ（本物の 127.0.0.1）
    {
      const net = await import('node:net');
      const busy = net.createServer();
      await new Promise(resolve => busy.listen({ host: '127.0.0.1', port: 0 }, resolve));
      const taken = busy.address().port;
      try {
        const moved = await wsl.pickLoopbackPort(taken);
        t.ok('使われているポートは避けて、空いているポートを返す', Number.isInteger(moved) && moved !== taken && moved > 0);
        const same = await wsl.pickLoopbackPort(moved);
        t.ok('空いていれば、望んだポートをそのまま返す', same === moved);
      } finally { busy.close(); }
    }
    // サーバーの起こし方: Windows では detached にしない（DETACHED_PROCESS だと wsl.exe がコンソールの窓を開いて出力を映す）
    {
      const seen = [];
      const fakeSpawn = (exe, args, options) => { seen.push(options); return { pid: 1, on() {} }; };
      wsl.createWslRunner({ platform: 'win32', spawnDetached: fakeSpawn }).spawnDetached(['-d', 'Ubuntu']);
      wsl.createWslRunner({ platform: 'linux', spawnDetached: fakeSpawn }).spawnDetached(['-d', 'Ubuntu']);
      t.ok('Windows では wsl.exe を窓なし（detached でない・windowsHide・stdio なし）で起こす', seen[0].detached === false && seen[0].windowsHide === true && seen[0].stdio === 'ignore');
      t.ok('Windows 以外は今までどおり detached', seen[1].detached === true);
      // 標準入力に渡すもの（トークン）があるときは stdin だけ開けて渡す
      const stdin = [];
      wsl.createWslRunner({ platform: 'win32', spawnDetached: (exe, args, options) => {
        seen.push(options);
        return { pid: 1, on() {}, stdin: { on() {}, end(v) { stdin.push(v); } } };
      } }).spawnDetached(['-d', 'Ubuntu'], { input: 'tok\n' });
      t.ok('stdin に渡すものがあるときは stdin だけ開けて渡す', seen[2].detached === false && seen[2].stdio[0] === 'pipe' && seen[2].stdio[1] === 'ignore' && stdin[0] === 'tok\n');
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** tar の中から 1 件の名前を探して、そのデータの末尾を返す（見つからなければ null） */
function findEntry(tar, name) {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const block = tar.subarray(offset, offset + 512);
    if (block.every(b => b === 0)) return null;
    const text = (from, len) => { const s = block.subarray(from, from + len); const z = s.indexOf(0); return (z < 0 ? s : s.subarray(0, z)).toString('utf8'); };
    const prefix = text(345, 155);
    const entryName = (text(257, 6).startsWith('ustar') && prefix ? `${prefix}/${text(0, 100)}` : text(0, 100));
    const size = parseInt(text(124, 12).trim() || '0', 8);
    const start = offset + 512;
    if (entryName === name) return tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
  }
  return null;
}
