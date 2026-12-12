// mac の橋（desktop/mac-bridge.cjs・desktop/mac-bridge-swap.sh・desktop/legacy-secrets.cjs。#134 計画 §1.3・§1.4）。
// Electron も macOS も要らない。codesign・ditto・spctl・fetch は身代わり。入れ替えのスクリプトだけは、POSIX の sh があれば本物を走らせる
// （codesign・spctl・open は PATH の身代わり。root では身代わりを効かせないので、sh の試験は root 以外のときだけ走る）。
// 署名つきの実機での確かめ（計画 §6.1・§6.2）は PR の本文と docs/desktop-releases.md「mac の橋」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
  let body;
const require = createRequire(import.meta.url);
const bridge = require('../../desktop/mac-bridge.cjs');
const legacy = require('../../desktop/legacy-secrets.cjs');
const { fetchBridgeFeed, prepareUpdateCheck } = require('../../desktop/update-auth.cjs');
const { stringify } = require('yaml');

export const name = 'mac-bridge';
export const title = 'mac の橋: pleiad-mac.yml・id の比べ・確かめのコマンド・管理者の段の再確認・失敗の巻き戻し・入れ替え中の記録・--pleiad-legacy-secrets の関所';

const TEST_ID = 'dev.pleiad.migtest.new';
const OLD_ID = 'com.example.oldtest';
const TEAM = 'ABCDE12345';
const sha512 = (buffer) => crypto.createHash('sha512').update(buffer).digest('base64');
const plist = ({ id, version, exe = 'Pleiad' }) => `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>${exe}</string></dict></plist>`;

function makeApp(dir, { id, version, exe = 'Pleiad', mark = '' }) {
  fs.mkdirSync(path.join(dir, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Contents', 'Info.plist'), plist({ id, version, exe }));
  fs.writeFileSync(path.join(dir, 'Contents', 'MacOS', exe), `#!/bin/sh\n# ${mark}\n`);
  return dir;
}

const feedText = (extra = {}) => stringify({
  version: '2.0.0', bundleId: TEST_ID, releaseDate: '2026-01-01T00:00:00.000Z',
  files: [{ url: 'Pleiad-2.0.0-arm64-mac.zip', sha512: 'ARM==', size: 11 }, { url: 'Pleiad-2.0.0-mac.zip', sha512: 'X64==', size: 22 }, { url: 'Pleiad-2.0.0.dmg', sha512: 'DMG==' }],
  ...extra,
});
const BASE = 'https://github.com/example/releases/download/v2.0.0/pleiad-mac.yml';

/** fetch の身代わり。url → Buffer か { status } の表で答える */
function fakeFetch(table, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    const hit = table[url];
    if (hit === undefined) return new Response('not found', { status: 404 });
    if (hit?.status) return new Response('x', { status: hit.status });
    return new Response(typeof hit === 'string' ? hit : new Uint8Array(hit), { status: 200 });
  };
}

export default async function (t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-mac-bridge-'));
  let n = 0;
  const fresh = (label) => { const d = path.join(tmp, `${label}-${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };
  const config = { bundleId: TEST_ID, teamId: TEAM };

  try {
    // ---- 設定（id・Team は package.json の macBridge で替えられる。形が合わなければ既定）
    {
      const d = bridge.bridgeConfig({});
      t.ok('既定の id・Team（昇格の設定は持たない）', d.bundleId === 'dev.pleiad.desktop' && d.teamId === '84HT58865U' && !('elevate' in d));
      const c = bridge.bridgeConfig({ macBridge: { bundleId: TEST_ID, teamId: TEAM } });
      t.ok('macBridge で id・Team を替えられる', c.bundleId === TEST_ID && c.teamId === TEAM);
      const bad = bridge.bridgeConfig({ macBridge: { bundleId: 'a" or true', teamId: 'abc', elevate: 'rm' } });
      t.ok('引用符・小文字の Team は捨てて既定へ（署名の要件に紛れ込ませない）', bad.bundleId === d.bundleId && bad.teamId === d.teamId && !('elevate' in bad));
      // 配る package.json は macBridge を持たない（持つと、配った版が試験用の id・権限の求め方で動く）。試験用の版だけが焼き込む
      const shipped = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
      t.ok('配布する package.json に macBridge が無い（試験用の署名つきの版だけが焼き込む）', shipped.macBridge === undefined && shipped.build?.extraMetadata?.macBridge === undefined);
    }

    // ---- pleiad-mac.yml の読み
    {
      const arm = bridge.parseBridgeFeed(feedText(), { arch: 'arm64', baseUrl: BASE });
      t.ok('arm64: arm64 の zip を選び、配布先の相対 URL を解く', arm?.version === '2.0.0' && arm.bundleId === TEST_ID && arm.url === 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip' && arm.sha512 === 'ARM==' && arm.size === 11);
      const x64 = bridge.parseBridgeFeed(feedText(), { arch: 'x64', baseUrl: BASE });
      t.ok('x64: arm64 でない zip を選ぶ（dmg は選ばない）', x64?.url.endsWith('/Pleiad-2.0.0-mac.zip') && x64.sha512 === 'X64==');
      t.ok('bundleId が無ければ null（今までどおり）', bridge.parseBridgeFeed(stringify({ version: '2.0.0', files: [] }), { baseUrl: BASE }) === null);
      t.ok('版が semver でなければ null', bridge.parseBridgeFeed(feedText({ version: 'latest' }), { baseUrl: BASE }) === null);
      t.ok('壊れた YAML・空は null', bridge.parseBridgeFeed(': : [', { baseUrl: BASE }) === null && bridge.parseBridgeFeed('', { baseUrl: BASE }) === null);
      t.ok('http の配布先は受けない', bridge.parseBridgeFeed(feedText(), { arch: 'arm64', baseUrl: BASE.replace('https:', 'http:') }) === null);
      t.ok('別のオリジンへの zip は受けない', bridge.parseBridgeFeed(feedText({ files: [{ url: 'https://evil.example/x-arm64.zip', sha512: 'A==' }] }), { arch: 'arm64', baseUrl: BASE }) === null);
      t.ok('sha512 の無い zip・zip の無い一覧は null', bridge.parseBridgeFeed(feedText({ files: [{ url: 'a-arm64.zip' }] }), { arch: 'arm64', baseUrl: BASE }) === null && bridge.parseBridgeFeed(feedText({ files: [] }), { baseUrl: BASE }) === null);
      t.ok('id に引用符・空白があれば null', bridge.parseBridgeFeed(feedText({ bundleId: 'a b"' }), { baseUrl: BASE }) === null);
    }

    // ---- id の比べ（橋に入る条件）
    {
      const feed = bridge.parseBridgeFeed(feedText(), { arch: 'arm64', baseUrl: BASE });
      const offer = (over = {}) => bridge.offerFor({ feed, selfBundleId: OLD_ID, config, currentVersion: '1.9.0', ...over });
      t.ok('id が違い、版が新しい: 橋に入る', offer()?.version === '2.0.0');
      t.ok('自分と同じ id: 入らない（electron-updater の道）', offer({ selfBundleId: TEST_ID }) === null);
      t.ok('期待した新しい id でない: 入らない（別の製品の feed を受けない）', offer({ config: { ...config, bundleId: 'dev.pleiad.other' } }) === null);
      t.ok('版が同じ・古い: 入らない', offer({ currentVersion: '2.0.0' }) === null && offer({ currentVersion: '3.0.0' }) === null);
      t.ok('自分の id が読めない・feed が無い: 入らない', offer({ selfBundleId: null }) === null && offer({ feed: null }) === null);
      t.ok('beta から正式版へも入る', offer({ currentVersion: '2.0.0-beta.1' })?.version === '2.0.0');
    }

    // ---- 確かめのコマンド
    {
      const req = bridge.requirementString({ bundleId: 'dev.pleiad.desktop', teamId: '84HT58865U' });
      t.ok('署名の要件の文字列（Developer ID の印・identifier・Team）', req === 'identifier "dev.pleiad.desktop" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[subject.OU] = "84HT58865U"');
      const cmds = bridge.verifyCommands({ appPath: '/tmp/x/Pleiad.app', config });
      t.ok('3 本: codesign --verify --deep --strict / codesign -R=要件 / spctl -a -t exec', cmds.length === 3
        && cmds[0].command === '/usr/bin/codesign' && cmds[0].args.join(' ') === '--verify --deep --strict /tmp/x/Pleiad.app'
        && cmds[1].command === '/usr/bin/codesign' && cmds[1].args[0] === '--verify' && cmds[1].args[1] === `-R=${bridge.requirementString(config)}` && cmds[1].args[2] === '/tmp/x/Pleiad.app'
        && cmds[2].command === '/usr/sbin/spctl' && cmds[2].args.slice(0, 3).join(' ') === '-a -t exec' && cmds[2].args.at(-1) === '/tmp/x/Pleiad.app');
      t.ok('試験の id・Team が要件に入る', cmds[1].args[1].includes(`"${TEST_ID}"`) && cmds[1].args[1].includes(`"${TEAM}"`));
    }

    // ---- 小さい部品
    {
      t.ok('appPathOf: 実行ファイルから .app', bridge.appPathOf('/Applications/Pleiad.app/Contents/MacOS/Pleiad') === '/Applications/Pleiad.app');
      t.ok('appPathOf: .app の外なら null', bridge.appPathOf('/usr/local/bin/node') === null && bridge.appPathOf('/Applications/Pleiad.app/Contents/Helpers/x') === null);
      const dir = fresh('info'); makeApp(path.join(dir, 'A.app'), { id: OLD_ID, version: '1.2.3', exe: 'Runner' });
      const info = bridge.readAppInfo({ appPath: path.join(dir, 'A.app') });
      t.ok('readAppInfo: id・版・実行ファイル', info.bundleId === OLD_ID && info.version === '1.2.3' && info.executable === 'Runner');
      t.ok('readAppInfo: 読めなければ null の欄', bridge.readAppInfo({ appPath: path.join(dir, 'none.app') }).bundleId === null);
      t.ok('legacyExecutable: 旧い版の実行ファイル', bridge.legacyExecutable({ legacyAppPath: path.join(dir, 'A.app') }) === path.join(dir, 'A.app', 'Contents', 'MacOS', 'Runner'));
      const feedFile = path.join(dir, 'app-update.yml');
      fs.writeFileSync(feedFile, stringify({ provider: 'github', owner: 'example', repo: 'releases' }));
      t.ok('releasesPage: 配布先の Releases の URL', bridge.releasesPage({ feedFile }) === 'https://github.com/example/releases/releases/latest');
      fs.writeFileSync(feedFile, stringify({ provider: 'github', owner: 'a/b', repo: 'x' }));
      t.ok('releasesPage: 形の合わない owner は null（案内の URL に紛れ込ませない）', bridge.releasesPage({ feedFile }) === null && bridge.releasesPage({ feedFile: path.join(dir, 'none.yml') }) === null);
      t.ok('~/Applications の入れ先は home の Applications/Pleiad.app', bridge.homeInstallPath('/home/u') === path.join('/home/u', 'Applications', 'Pleiad.app') && bridge.LEGACY_APP_NAME === 'Pleiad.app');
    }

    // ---- 取得と確かめ（stageUpdate）
    const zipBytes = Buffer.from('PK-fake-zip-bytes');
    const mkOffer = (over = {}) => ({ version: '2.0.0', bundleId: TEST_ID, url: 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip', sha512: sha512(zipBytes), size: zipBytes.length, name: 'Pleiad-2.0.0-arm64-mac.zip', ...over });
    /** run の身代わり。ditto は展開した形を作り、codesign・spctl は failOn に入れた label で失敗する */
    const fakeRun = ({ failOn = [], app = { id: TEST_ID, version: '2.0.0' }, apps = 1 } = {}) => {
      const calls = [];
      const state = { failOn: [...failOn] };
      const run = async (command, args) => {
        calls.push([command, ...args]);
        if (command.endsWith('ditto')) {
          if (state.failOn.includes('ditto')) return { exitCode: 1, stdout: '', stderr: 'ditto: bad zip', timedOut: false };
          for (let i = 0; i < apps; i++) makeApp(path.join(args.at(-1), i ? `Other${i}.app` : 'Pleiad.app'), app);
          return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
        }
        const label = command.endsWith('spctl') ? 'spctl' : args.some(a => a.startsWith('-R=')) ? 'requirement' : 'codesign';
        return state.failOn.includes(label) ? { exitCode: 3, stdout: '', stderr: `${label} rejected`, timedOut: false } : { exitCode: 0, stdout: '', stderr: '', timedOut: false };
      };
      return { run, calls, state };
    };
    const stage = async (over = {}) => {
      const workDir = path.join(fresh('stage'), 'bridge');
      const r = fakeRun(over.run);
      const progress = [];
      try {
        const out = await bridge.stageUpdate({ offer: mkOffer(over.offer), workDir, config, run: r.run, fetchFn: fakeFetch({ [mkOffer().url]: zipBytes, ...(over.table ?? {}) }), onProgress: p => progress.push(p) });
        return { out, calls: r.calls, workDir, progress };
      } catch (error) { return { error, calls: r.calls, workDir, progress }; }
    };
    {
      const ok = await stage();
      t.ok('取得→展開→確かめ 3 本が全部通ると appPath を返す', ok.out?.version === '2.0.0' && ok.out.appPath.endsWith(path.join('extracted', 'Pleiad.app')) && fs.existsSync(ok.out.appPath));
      t.ok('展開は ditto -x -k、確かめは codesign・codesign -R・spctl の順', ok.calls[0].slice(0, 3).join(' ') === '/usr/bin/ditto -x -k' && ok.calls.slice(1).map(c => c[0].split('/').pop() + (c.some(a => String(a).startsWith('-R=')) ? ':R' : '')).join(',') === 'codesign,codesign:R,spctl');
      t.ok('進みは 0〜100 で通知する', ok.progress.length > 0 && ok.progress.at(-1) === 100);
      t.ok('展開した後 zip は消す', !fs.existsSync(path.join(ok.workDir, 'update.zip')));

      const bad = await stage({ offer: { sha512: sha512(Buffer.from('other')) } });
      t.ok('sha512 が違えば checksum で止め、展開も確かめもしない', bad.error?.step === 'checksum' && bad.calls.length === 0);
      const badSize = await stage({ offer: { size: zipBytes.length + 1 } });
      t.ok('大きさが違えば checksum で止める', badSize.error?.step === 'checksum' && badSize.calls.length === 0);
      const http = await stage({ table: { [mkOffer().url]: { status: 503 } } });
      t.ok('HTTP の失敗は download', http.error?.step === 'download' && /503/.test(http.error.message));
      const dit = await stage({ run: { failOn: ['ditto'] } });
      t.ok('ditto の失敗は extract で止め、署名の確かめには進まない', dit.error?.step === 'extract' && dit.calls.length === 1);
      for (const label of ['codesign', 'requirement', 'spctl']) {
        const r = await stage({ run: { failOn: [label] } });
        const idx = ['codesign', 'requirement', 'spctl'].indexOf(label);
        t.ok(`${label} が通らなければ verify で止め、後ろの確かめは走らない`, r.error?.step === 'verify' && r.calls.length === 2 + idx && new RegExp(label).test(r.error.message));
      }
      const wrongId = await stage({ run: { app: { id: 'dev.pleiad.desktop.evil', version: '2.0.0' } } });
      t.ok('署名が通っても Info.plist の id が期待と違えば verify で止める', wrongId.error?.step === 'verify' && /bundle id/.test(wrongId.error.message));
      const wrongVersion = await stage({ run: { app: { id: TEST_ID, version: '1.0.0' } } });
      t.ok('版が feed と違えば verify で止める（古い zip の差し替え）', wrongVersion.error?.step === 'verify' && /version/.test(wrongVersion.error.message));
      const two = await stage({ run: { apps: 2 } });
      t.ok('zip に .app が複数あれば extract で止める', two.error?.step === 'extract');
      const timedOut = await bridge.stageUpdate({ offer: mkOffer(), workDir: path.join(fresh('stage'), 'bridge'), config, fetchFn: fakeFetch({ [mkOffer().url]: zipBytes }),
        run: async (command, args) => command.endsWith('ditto') ? (makeApp(path.join(args.at(-1), 'Pleiad.app'), { id: TEST_ID, version: '2.0.0' }), { exitCode: 0, stdout: '', stderr: '' }) : { exitCode: null, stdout: '', stderr: '', timedOut: true } }).then(() => null, e => e);
      t.ok('確かめの時間切れも verify の失敗', timedOut?.step === 'verify');
    }

    // ---- 旧い版の復元（起動時）。入れ替え中の記録があるときだけ、記録の入れ先へ戻す
    {
      const dir = fresh('recover'); const target = path.join(dir, 'Applications', 'Pleiad.app'); const legacyDir = path.join(dir, 'support', 'legacy-app');
      const record = path.join(legacyDir, bridge.SWAP_RECORD_FILE);
      const allowedTargets = [target, path.join(dir, 'Applications', 'Other', 'Pleiad.app')];
      const writeRecord = (to = target, work) => { fs.mkdirSync(legacyDir, { recursive: true }); fs.writeFileSync(record, JSON.stringify({ target: to, work, at: 'x' })); };
      fs.mkdirSync(path.dirname(target), { recursive: true });
      t.ok('記録も旧い版も無ければ何もしない', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none');
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0', mark: 'LEGACY' });
      t.ok('記録が無ければ、旧い版があり入れ先が無くても動かさない（旧い置き場があるだけでは戻さない）', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && !fs.existsSync(target) && fs.existsSync(path.join(legacyDir, 'Pleiad.app')));
      writeRecord(path.join(dir, 'elsewhere', 'Pleiad.app'));
      t.ok('記録の入れ先が決まった場所でなければ動かさず、記録を捨てる', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && !fs.existsSync(path.join(dir, 'elsewhere')) && !fs.existsSync(record));
      fs.mkdirSync(legacyDir, { recursive: true }); fs.writeFileSync(record, '{broken');
      t.ok('壊れた記録は動かさず捨てる', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && !fs.existsSync(target) && !fs.existsSync(record));
      writeRecord(); makeApp(target, { id: TEST_ID, version: '2.0.0' });
      t.ok('入れ先がある（新しい版が入っている）なら旧い版を動かさず、記録を片付ける', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && fs.existsSync(path.join(legacyDir, 'Pleiad.app')) && !fs.existsSync(record));
      fs.rmSync(target, { recursive: true });
      writeRecord();
      t.ok('記録があり、旧い版だけが残り、入れ先が無ければ戻す（記録は消える）', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'recovered'
        && bridge.readAppInfo({ appPath: target }).bundleId === OLD_ID && !fs.existsSync(path.join(legacyDir, 'Pleiad.app')) && !fs.existsSync(record));
      // 記録の入れ先（~/Applications のほう）へ戻す
      const other = allowedTargets[1]; fs.mkdirSync(path.dirname(other), { recursive: true });
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' }); fs.rmSync(target, { recursive: true }); writeRecord(other);
      t.ok('入れ先は記録の path（決まった 2 か所のうち、入れ替えた側）へ戻す', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'recovered' && bridge.readAppInfo({ appPath: other }).bundleId === OLD_ID && !fs.existsSync(target));
      fs.rmSync(other, { recursive: true, force: true });
      // 別のボリューム（EXDEV）なら ditto で写す
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' }); writeRecord();
      const exdev = { ...fs, existsSync: fs.existsSync, renameSync() { throw Object.assign(new Error('x'), { code: 'EXDEV' }); }, rmSync: fs.rmSync };
      const dittoCalls = [];
      const copy = await bridge.recoverLegacyApp({ fs: exdev, legacyDir, allowedTargets, run: async (command, args) => { dittoCalls.push([command, ...args]); fs.cpSync(args[0], args[1], { recursive: true }); return { exitCode: 0, stdout: '', stderr: '' }; } });
      t.ok('EXDEV は ditto で写して旧い置き場を消す', copy === 'recovered' && dittoCalls[0][0] === '/usr/bin/ditto' && fs.existsSync(target) && !fs.existsSync(path.join(legacyDir, 'Pleiad.app')) && !fs.existsSync(record));
      // 戻せない（権限）
      fs.rmSync(target, { recursive: true }); makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' }); writeRecord();
      const denied = { ...fs, existsSync: fs.existsSync, renameSync() { throw Object.assign(new Error('x'), { code: 'EACCES' }); } };
      t.ok('戻せなければ failed（旧い置き場と記録は残す。次の起動でもう一度）', await bridge.recoverLegacyApp({ fs: denied, legacyDir, allowedTargets }) === 'failed' && fs.existsSync(path.join(legacyDir, 'Pleiad.app')) && fs.existsSync(record));

      // 入れ替えの途中で SIGKILL・停電: 旧い版が作業場所（<入れ先のフォルダー>/.Pleiad.app.bridge.*）の old.app に残る。記録の作業場所から戻す
      fs.rmSync(path.join(legacyDir, 'Pleiad.app'), { recursive: true, force: true }); fs.rmSync(target, { recursive: true, force: true });
      const work = path.join(path.dirname(target), `${bridge.SWAP_WORK_PREFIX}abc123def456`);
      const exeOf = (app) => fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'Pleiad'), 'utf8');
      makeApp(path.join(work, 'old.app'), { id: OLD_ID, version: '1.0.0', mark: 'IN-WORK' }); writeRecord(target, work);
      t.ok('作業場所に旧い版が残っていれば、記録の作業場所の old.app から入れ先へ戻し、作業場所と記録を片付ける', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'recovered'
        && exeOf(target).includes('IN-WORK') && !fs.existsSync(work) && !fs.existsSync(record));
      // 記録の作業場所が、入れ先と同じフォルダーの決まった名前でなければ見ない（記録を書き換えられても別の場所を指さない）
      fs.rmSync(target, { recursive: true });
      const foreign = path.join(dir, 'elsewhere', `${bridge.SWAP_WORK_PREFIX}abc123def456`);
      makeApp(path.join(foreign, 'old.app'), { id: OLD_ID, version: '1.0.0', mark: 'FOREIGN' }); writeRecord(target, foreign);
      t.ok('作業場所が入れ先のフォルダーの外なら使わない（旧い版が無ければ何もせず記録を捨てる）', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && !fs.existsSync(target) && fs.existsSync(path.join(foreign, 'old.app')) && !fs.existsSync(record));
      const badName = path.join(path.dirname(target), '.Pleiad.app.bridge.');
      makeApp(path.join(badName, 'old.app'), { id: OLD_ID, version: '1.0.0', mark: 'BADNAME' }); writeRecord(target, badName);
      t.ok('作業場所の名前が決まった形でなければ使わない', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'none' && !fs.existsSync(target));
      fs.rmSync(badName, { recursive: true, force: true });
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0', mark: 'LEGACY2' }); writeRecord(target, foreign);
      t.ok('不正な作業場所でも、legacy-app の旧い版があればそこから戻す', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'recovered' && exeOf(target).includes('LEGACY2') && fs.existsSync(path.join(foreign, 'old.app')));
      // 作業場所はあるのに中が見えない（root だけが読める 700）: ここでは戻せない。記録を残して failed
      fs.rmSync(target, { recursive: true }); fs.mkdirSync(work, { recursive: true }); writeRecord(target, work);
      t.ok('作業場所があって old.app が見えなければ failed（記録は残す。管理者の入れ替えが片付ける）', await bridge.recoverLegacyApp({ legacyDir, allowedTargets }) === 'failed' && fs.existsSync(record) && !fs.existsSync(target));
      fs.rmSync(work, { recursive: true, force: true });
      t.ok('作業場所の名前だけが記録にあり、場所も旧い版も無ければ、何もせず記録を捨てる', (writeRecord(target, work), await bridge.recoverLegacyApp({ legacyDir, allowedTargets })) === 'none' && !fs.existsSync(record));
    }

    // ---- 失敗の印
    {
      const dir = fresh('marker'); const file = path.join(dir, 'bridge-failed.json');
      t.ok('印が無ければ null', bridge.takeFailureMarker({ file }) === null);
      fs.writeFileSync(file, JSON.stringify({ at: '2026-01-01T00:00:00Z', step: 'swap', version: '2.0.0' }));
      const m = bridge.takeFailureMarker({ file });
      t.ok('印を読んで消す（案内は 1 回だけ）', m?.step === 'swap' && m.version === '2.0.0' && !fs.existsSync(file) && bridge.takeFailureMarker({ file }) === null);
      fs.writeFileSync(file, '{broken');
      t.ok('壊れた印でも案内は出す（unknown）', bridge.takeFailureMarker({ file })?.step === 'unknown' && !fs.existsSync(file));
      // 印を <supportDir> の直下に置いていた旧い版の場所（legacyFile）: 読んで消す。新しい場所の印があればそちらを使い、両方消す
      const oldFile = path.join(dir, 'old-place', 'bridge-failed.json'); fs.mkdirSync(path.dirname(oldFile), { recursive: true });
      fs.writeFileSync(oldFile, JSON.stringify({ at: 'a', step: 'verify', version: '1.0.0' }));
      const fromOld = bridge.takeFailureMarker({ file, legacyFile: oldFile });
      t.ok('新しい場所に無ければ旧い場所の印を読み、消す', fromOld?.step === 'verify' && fromOld.version === '1.0.0' && !fs.existsSync(oldFile));
      fs.writeFileSync(oldFile, JSON.stringify({ at: 'a', step: 'verify', version: '1.0.0' })); fs.writeFileSync(file, JSON.stringify({ at: 'b', step: 'swap', version: '2.0.0' }));
      const both = bridge.takeFailureMarker({ file, legacyFile: oldFile });
      t.ok('両方にあれば新しい場所の印を使い、両方消す（案内は 1 回）', both?.step === 'swap' && !fs.existsSync(oldFile) && !fs.existsSync(file) && bridge.takeFailureMarker({ file, legacyFile: oldFile }) === null);
    }

    // ---- 案内の印（DMG の案内を出した版）
    {
      const dir = fresh('guidance'); const file = path.join(dir, 'bridge', bridge.ADMIN_GUIDANCE_FILE); const legacyFile = path.join(dir, bridge.ADMIN_GUIDANCE_FILE);
      t.ok('印が無ければ null', bridge.readAdminGuidance({ file, legacyFile, version: '2.0.0' }) === null);
      bridge.writeAdminGuidance({ file, version: '2.0.0', at: 'now' });
      t.ok('書いた版は読め、別の版は null（版ごとに 1 回）', bridge.readAdminGuidance({ file, legacyFile, version: '2.0.0' })?.version === '2.0.0' && bridge.readAdminGuidance({ file, legacyFile, version: '2.0.1' }) === null);
      fs.rmSync(file); fs.writeFileSync(legacyFile, JSON.stringify({ version: '2.0.0', at: 'old' }));
      t.ok('旧い場所（直下）の印は読んで消し、新しい場所へ写す', bridge.readAdminGuidance({ file, legacyFile, version: '2.0.0' })?.at === 'old' && !fs.existsSync(legacyFile) && bridge.readAdminGuidance({ file, version: '2.0.0' })?.at === 'old');
      fs.rmSync(file); fs.writeFileSync(legacyFile, JSON.stringify({ version: '1.0.0', at: 'old' }));
      t.ok('旧い場所の印が別の版でも消す（残さない）', bridge.readAdminGuidance({ file, legacyFile, version: '2.0.0' }) === null && !fs.existsSync(legacyFile));
      fs.writeFileSync(file, '{broken');
      t.ok('壊れた印は null（案内を出し直す）', bridge.readAdminGuidance({ file, legacyFile, version: '2.0.0' }) === null);
    }

    // ---- createMacBridge（main が持つ形）
    {
      const root = fresh('bridge'); const home = root; const appPath = path.join(home, 'Applications', 'Pleiad.app'); const supportDir = path.join(root, 'support');
      makeApp(appPath, { id: OLD_ID, version: '1.9.0' });
      fs.mkdirSync(supportDir, { recursive: true });
      const feedFile = path.join(root, 'app-update.yml'); fs.writeFileSync(feedFile, stringify({ provider: 'github', owner: 'example', repo: 'releases' }));
      const pkg = { macBridge: { bundleId: TEST_ID, teamId: TEAM } };
      const make = (over = {}) => bridge.createMacBridge({ pkg, version: '1.9.0', appPath, supportDir, feedFile, platform: 'darwin', arch: 'arm64', pid: 4242, user: 'tester', group: 'staff', home, ...over });
      t.ok('mac で ~/Applications/Pleiad.app の中・id が読めれば有効', make().enabled === true && make().selfBundleId === OLD_ID);
      // /Applications/Pleiad.app は、読み出しだけ身代わりにして確かめる（本物の / には触れない）
      const sysFs = { ...fs, readFileSync: (p, ...rest) => (/Applications[\\/]Pleiad\.app[\\/]Contents[\\/]Info\.plist$/.test(String(p)) && /^([\\/]|[A-Za-z]:[\\/])Applications/.test(String(p)) ? plist({ id: OLD_ID, version: '1.9.0' }) : fs.readFileSync(p, ...rest)) };
      t.ok('/Applications/Pleiad.app でも有効', make({ appPath: '/Applications/Pleiad.app', fs: sysFs }).enabled === true);
      const renamed = makeApp(path.join(home, 'Applications', 'Pleiad 2.app'), { id: OLD_ID, version: '1.9.0' });
      const elsewhere = makeApp(path.join(root, 'Downloads', 'Pleiad.app'), { id: OLD_ID, version: '1.9.0' });
      t.ok('mac 以外・.app の外・id が読めない: 無効', make({ platform: 'win32' }).enabled === false && make({ appPath: null }).enabled === false && make({ appPath: path.join(root, 'none.app') }).enabled === false);
      t.ok('決まった 2 か所以外（名前を変えた app・別のフォルダー・App Translocation）は無効', make({ appPath: renamed }).enabled === false && make({ appPath: elsewhere }).enabled === false
        && make({ appPath: '/private/var/folders/x/AppTranslocation/ABC/d/Pleiad.app' }).enabled === false);
      const already = bridge.createMacBridge({ pkg, version: '1.9.0', appPath: makeApp(path.join(root, 'New', 'Applications', 'Pleiad.app'), { id: TEST_ID, version: '1.9.0' }), supportDir, feedFile, platform: 'darwin', arch: 'arm64', home: path.join(root, 'New') });
      t.ok('すでに新しい id の版は無効（橋は要らない。配布先の API も呼ばない）', already.enabled === false && await already.check({ bridgeFeed: async () => { throw new Error('must not call'); } }) === null);
      const b = make();
      t.ok('作業場所・旧い版の置き場・印は <supportDir> の中（identity-move が中途半端と見なさない名前）', b.workDir === path.join(supportDir, 'bridge', 'stage') && b.markerFile === path.join(supportDir, 'bridge', bridge.MARKER_FILE) && b.guidanceFile === path.join(supportDir, 'bridge', bridge.ADMIN_GUIDANCE_FILE) && b.legacyDir === path.join(supportDir, 'legacy-app') && bridge.BRIDGE_ENTRIES.includes('bridge') && bridge.BRIDGE_ENTRIES.includes('legacy-app'));
      t.ok('案内の URL は配布先の Releases', b.guidanceUrl() === 'https://github.com/example/releases/releases/latest');

      // check: feed が無い・別の id・取れない → null（今までどおり）
      const feedOf = (text) => ({ bridgeFeed: async () => (text === null ? null : { text, baseUrl: BASE }) });
      t.ok('feed が無ければ null（今までどおり）', await b.check(feedOf(null)) === null && await b.check({}) === null && await b.check(undefined) === null);
      t.ok('feed があり id が違えば offer', (await b.check(feedOf(feedText())))?.version === '2.0.0');
      const ownUid = fs.lstatSync(appPath).uid;
      const adminCalls = []; const guided = [];
      const admin = make({ uid: ownUid + 1, fetchFn: fakeFetch({}, adminCalls), onAdminGuidance: info => guided.push(info) });
      t.ok('入れ先の判定: 利用者の持ち物なら管理者は要らず、持ち主が違えば要る', bridge.targetNeedsAdmin({ target: appPath, uid: ownUid }) === false && bridge.targetNeedsAdmin({ target: appPath, uid: ownUid + 1 }) === true);
      const stopped = await admin.check(feedOf(feedText()));
      t.ok('管理者が要る入れ先: check は null ではなく { blocked: true } を返す（electron-updater に確認させない）', stopped?.blocked === true && stopped.reason === 'admin' && stopped.version === '2.0.0' && stopped.guidanceUrl === admin.guidanceUrl() && admin.blocked?.reason === 'admin');
      t.ok('同じ版の DMG 案内は 1 回だけ。印は <supportDir>/bridge の中（直下に置かない）', guided.length === 1 && guided[0].version === '2.0.0' && (await admin.check(feedOf(feedText())))?.blocked === true && guided.length === 1
        && fs.existsSync(path.join(supportDir, 'bridge', bridge.ADMIN_GUIDANCE_FILE)) && !fs.existsSync(path.join(supportDir, bridge.ADMIN_GUIDANCE_FILE)));
      t.ok('案内済みでも、入れ先が利用者の持ち物に戻れば offer に進める', (await make().check(feedOf(feedText())))?.version === '2.0.0' && (await make().check(feedOf(feedText())))?.blocked === undefined);
      {
        // 旧い版が <supportDir> の直下に書いた案内の印は、読んで消す（案内は繰り返さない）
        const legacyDirGuide = path.join(supportDir, bridge.ADMIN_GUIDANCE_FILE);
        fs.rmSync(path.join(supportDir, 'bridge', bridge.ADMIN_GUIDANCE_FILE), { force: true });
        fs.writeFileSync(legacyDirGuide, JSON.stringify({ version: '2.0.0', at: '2026-01-01T00:00:00Z' }));
        const heard = [];
        const migrated = make({ uid: ownUid + 1, onAdminGuidance: info => heard.push(info) });
        t.ok('直下の古い案内の印を読む: 案内は出し直さず、印は新しい場所へ移る', (await migrated.check(feedOf(feedText())))?.blocked === true && heard.length === 0
          && !fs.existsSync(legacyDirGuide) && fs.existsSync(path.join(supportDir, 'bridge', bridge.ADMIN_GUIDANCE_FILE)));
      }
      {
        // 軽い確かめと全件の走査: check（30 分ごと）は入れ先の書ける・持ち主だけ。全件は download の前に版ごとに 1 回
        const heavyHome = path.join(root, 'Heavy'); const heavyApp = makeApp(path.join(heavyHome, 'Applications', 'Pleiad.app'), { id: OLD_ID, version: '1.9.0' });
        fs.writeFileSync(path.join(heavyApp, 'Contents', 'foreign'), 'x');
        const lstats = [];
        let foreignOn = true; let clock = 1_000_000;
        const spyFs = { ...fs, lstatSync: (p, ...rest) => { lstats.push(String(p)); const s = fs.lstatSync(p, ...rest); return foreignOn && String(p).endsWith('foreign') ? { uid: s.uid + 1, isDirectory: () => false, isSymbolicLink: () => false } : s; } };
        const heavyCalls = []; const heavyGuided = [];
        const heavy = make({ appPath: heavyApp, home: heavyHome, supportDir: path.join(root, 'support-heavy'), uid: ownUid, fs: spyFs, now: () => clock, fetchFn: fakeFetch({}, heavyCalls), onAdminGuidance: info => heavyGuided.push(info) });
        const o1 = await heavy.check(feedOf(feedText())); await heavy.check(feedOf(feedText())); await heavy.check(feedOf(feedText()));
        t.ok('check は軽い確かめだけ（1 回につき app 本体の lstat 1 回・全件は見ない）。持ち主が自分なら offer を返す', o1?.version === '2.0.0' && o1.blocked === undefined && lstats.length === 3 && lstats.every(p => p === heavyApp) && heavyGuided.length === 0);
        const heavyBlocked = await heavy.download(o1).then(() => null, e => e);
        const afterScan = lstats.length;
        t.ok('download の前に全件を 1 回見て、中に他人の持ち物があれば zip を取らず bridgeStep=admin で止まる・案内を 1 回出す', heavyBlocked?.bridgeStep === 'admin' && heavyBlocked.version === '2.0.0' && heavyCalls.length === 0 && afterScan > 3 && heavyGuided.length === 1);
        const again2 = await heavy.check(feedOf(feedText()));
        t.ok('「要る」の結果は RESCAN_MS の間は持つ: 次の check は全件を見直さず { blocked: true }、案内も繰り返さない', again2?.blocked === true && lstats.length === afterScan + 1 && heavyGuided.length === 1);
        // 利用者が持ち主を直したら、再起動なしで橋に戻れる（落とす前の走査は「要る」も取り直す）
        const beforeRetry = lstats.length;
        const stillBlocked = await heavy.download(o1).then(() => null, e => e);
        t.ok('直す前の download は全件を取り直して、まだ止まる（zip は取らない・案内は繰り返さない）', stillBlocked?.bridgeStep === 'admin' && lstats.length > beforeRetry + 3 && heavyCalls.length === 0 && heavyGuided.length === 1);
        foreignOn = false;
        t.ok('直した後でも、RESCAN_MS 前の check は持っている結果のまま止まる（毎回の全件走査をしない）', (await heavy.check(feedOf(feedText())))?.blocked === true);
        const recovered = await heavy.download(o1).then(() => null, e => e);
        t.ok('直した後の download は全件を取り直して止まらず、zip の取得へ進む（再起動は要らない）', recovered?.bridgeStep !== 'admin' && heavyCalls.length === 1);
        const back = await heavy.check(feedOf(feedText()));
        t.ok('その後の check は offer を返し、blocked は解ける（案内は 1 回のまま）', back?.version === '2.0.0' && back.blocked === undefined && heavy.blocked === null && heavyGuided.length === 1);
        {
          // 時間で解く: ダウンロードを待たず、RESCAN_MS が過ぎた後の check が全件を取り直す
          foreignOn = true; clock = 5_000_000;
          const timedGuided = [];
          const timed = make({ appPath: heavyApp, home: heavyHome, supportDir: path.join(root, 'support-timed'), uid: ownUid, fs: spyFs, now: () => clock, fetchFn: fakeFetch({}, []), onAdminGuidance: info => timedGuided.push(info) });
          const t1 = await timed.check(feedOf(feedText()));
          await timed.download(t1).catch(() => {});
          t.ok('時間で解く準備: 全件で止まり、案内は 1 回', (await timed.check(feedOf(feedText())))?.blocked === true && timedGuided.length === 1);
          foreignOn = false;
          clock += bridge.RESCAN_MS - 1;
          t.ok('RESCAN_MS の 1 ms 前は、直していても止まったまま', (await timed.check(feedOf(feedText())))?.blocked === true);
          clock += 1;
          const freed = await timed.check(feedOf(feedText()));
          t.ok('RESCAN_MS が過ぎた check が全件を取り直し、止まらなくなる（案内は繰り返さない）', freed?.version === '2.0.0' && freed.blocked === undefined && timed.blocked === null && timedGuided.length === 1);
        }
        // 全件を見て問題なければ、次の download は軽い確かめ（1 回の lstat）だけ
        const cleanLstats = [];
        const cleanFs = { ...fs, lstatSync: (p, ...rest) => { cleanLstats.push(String(p)); return fs.lstatSync(p, ...rest); } };
        const cleanZip = Buffer.from('clean-zip'); const cleanUrl = 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip';
        const cleanOffer = { version: '2.0.0', bundleId: TEST_ID, url: cleanUrl, sha512: sha512(cleanZip), size: cleanZip.length, name: 'x.zip' };
        const clean = make({ uid: ownUid, fs: cleanFs, run: fakeRun().run, fetchFn: fakeFetch({ [cleanUrl]: cleanZip }) });
        await clean.download(cleanOffer);
        const afterFirst = cleanLstats.filter(p => p.startsWith(appPath)).length;
        await clean.download(cleanOffer);
        t.ok('問題なしの結果も版ごとに持つ: 2 回目の download で app 本体の外側を見直さない（増えるのは軽い確かめの 1 回）', afterFirst > 1 && cleanLstats.filter(p => p.startsWith(appPath)).length === afterFirst + 1);
      }
      t.ok('feed の取得が投げても null（確認を止めない）', await b.check({ bridgeFeed: async () => { throw new Error('boom'); } }) === null);
      t.ok('無効な橋は feed を見ない', await make({ platform: 'win32' }).check({ bridgeFeed: async () => { throw new Error('must not call'); } }) === null);

      // download: 成功→再利用→失敗の後始末
      const zip = Buffer.from('zip-body'); const url = 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip';
      const offer = { version: '2.0.0', bundleId: TEST_ID, url, sha512: sha512(zip), size: zip.length, name: 'x.zip' };
      const calls = []; const runner = fakeRun();
      const live = make({ run: runner.run, fetchFn: fakeFetch({ [url]: zip }, calls) });
      const staged = await live.download(offer, () => {});
      t.ok('download: 取って確かめた .app を staged に持つ', staged.version === '2.0.0' && fs.existsSync(staged.appPath) && live.staged === staged);
      t.ok('download の後、作業場所に update.zip は残らない（展開できた時点で消す）', !fs.existsSync(path.join(live.workDir, 'update.zip')));
      const again = await live.download(offer);
      t.ok('同じ版を再度 download しても取り直さない（確認の繰り返しで捨てない）', again === staged && calls.length === 1);
      const blocked = await admin.download(offer).then(() => null, e => e);
      t.ok('管理者が要る入れ先: download は zip を取らず bridgeStep=admin で止まる', blocked?.bridgeStep === 'admin' && blocked.version === '2.0.0' && adminCalls.length === 0);
      const failing = make({ run: fakeRun({ failOn: ['spctl'] }).run, fetchFn: fakeFetch({ [url]: zip }) });
      const err = await failing.download(offer).then(() => null, e => e);
      t.ok('確かめの失敗: bridgeStep と案内の URL を付けて投げ、作業場所を消す（旧い版は何も変わらない）', err?.bridgeStep === 'verify' && err.guidanceUrl === failing.guidanceUrl() && !fs.existsSync(failing.workDir) && failing.staged === null && fs.existsSync(appPath));

      // launchSwap: 起こす直前に確かめ直し、入れ替え中の記録を書き、path ではなく本文を /bin/sh -c で渡す
      const spawned = []; const spawnEnv = [];
      const swapRun = fakeRun();
      const swapper = make({ run: swapRun.run, fetchFn: fakeFetch({ [url]: zip }), spawn: (command, args, options) => { spawned.push([command, ...args]); spawnEnv.push(options?.env); return { once() {} }; } });
      const none = await swapper.launchSwap().then(() => null, e => e);
      t.ok('取っていなければ launchSwap は投げる', Boolean(none) && spawned.length === 0);
      await swapper.download(offer);
      const verifyBefore = swapRun.calls.length;
      fs.mkdirSync(swapper.legacyDir, { recursive: true });
      fs.writeFileSync(swapper.markerFile, '{}');
      await swapper.launchSwap();
      const [command, flag, bodyArg, zero, mode, ...rest] = spawned[0];
      body = fs.readFileSync(new URL('../../desktop/mac-bridge-swap.sh', import.meta.url), 'utf8');
      const recordFile = path.join(swapper.legacyDir, bridge.SWAP_RECORD_FILE);
      t.ok('launchSwap: 起こす直前に署名の確かめ 3 本をもう一度通す', swapRun.calls.length === verifyBefore + 3 && swapRun.calls.slice(verifyBefore).map(c => c[0].split('/').pop()).join(',') === 'codesign,codesign,spctl' && swapRun.calls.at(-1).at(-1) === swapper.staged.appPath);
      t.ok('launchSwap: /bin/sh -c <実ファイルの本文> sh main（path のスクリプトを渡さない）', command === '/bin/sh' && flag === '-c' && bodyArg === body && zero === 'sh' && mode === 'main' && !fs.existsSync(path.join(swapper.workDir, 'swap.sh')) && spawnEnv[0].PLEIAD_BRIDGE_BODY === body);
      const workArg = rest.at(-1);
      t.ok('引数: pid・取った .app・入れ先・旧い版の置き場・印・記録・user・版・署名の要件・作業場所', rest.join('|') === ['4242', swapper.staged.appPath, appPath, swapper.legacyDir, swapper.markerFile, recordFile, 'tester', '2.0.0', bridge.requirementString(config), workArg].join('|'));
      t.ok('作業場所は入れ先と同じフォルダーの直下の .Pleiad.app.bridge.<乱数>', path.dirname(workArg) === path.dirname(appPath) && /^\.Pleiad\.app\.bridge\.[0-9a-f]{12}$/.test(path.basename(workArg)));
      t.ok('前回の印は起こす前に消す', !fs.existsSync(swapper.markerFile));
      const recorded = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
      t.ok('入れ替え中の記録（入れ先の path と作業場所）を、起こす前に書く', recorded.target === appPath && recorded.work === workArg && typeof recorded.at === 'string');
      t.ok('引数の本文は ASCII で受け渡せる', Buffer.byteLength(body) === body.length);
      const payload = "echo 'quoted text'\n\n";
      const passthrough = make({
        run: swapRun.run, readBody: () => payload,
        spawn: (_cmd, args, { env }) => ({ args, env }),
      });
      passthrough.staged = swapper.staged;
      const sent = await passthrough.launchSwap();
      t.ok('引用符と末尾の改行を含む本文を引数と環境変数にそのまま渡す',
        sent.args[1] === payload && sent.env.PLEIAD_BRIDGE_BODY === payload);

      // 取ってから .app が書き換えられた（確かめ直しで止まる）。起こさず、記録も書かない
      const racer = make({ run: swapRun.run, fetchFn: fakeFetch({ [url]: zip }), spawn: (command, args) => { spawned.push([command, ...args]); return { once() {} }; } });
      await racer.download(offer);
      const before = spawned.length;
      fs.rmSync(recordFile, { force: true });
      swapRun.state.failOn.push('requirement');
      const raced = await racer.launchSwap().then(() => null, e => e);
      swapRun.state.failOn.length = 0;
      t.ok('確かめ直しが通らなければ起こさない（bridgeStep=verify・案内の URL・取った物を捨てる・記録は書かない）', raced?.bridgeStep === 'verify' && raced.guidanceUrl === racer.guidanceUrl() && spawned.length === before && racer.staged === null && !fs.existsSync(recordFile));
      const swappedInfo = make({ run: swapRun.run, fetchFn: fakeFetch({ [url]: zip }), spawn: () => { throw new Error('must not spawn'); } });
      await swappedInfo.download(offer);
      makeApp(swappedInfo.staged.appPath, { id: 'dev.pleiad.other', version: '2.0.0' });
      t.ok('署名が通っても id・版が変わっていれば起こさない', (await swappedInfo.launchSwap().then(() => null, e => e))?.bridgeStep === 'verify');
      t.ok('入れ先が決まった 2 か所でない橋は launchSwap を拒む', await make({ appPath: elsewhere, spawn: () => { throw new Error('must not spawn'); } }).launchSwap().then(() => null, e => e) !== null);
      admin.staged = { appPath, version: '2.0.0' };
      const blockedLaunch = await admin.launchSwap().then(() => null, e => e);
      t.ok('管理者が要る入れ先: launchSwap も起こさず bridgeStep=admin で止まる', blockedLaunch?.bridgeStep === 'admin' && admin.staged === null);

      // recover / takeFailure は橋の場所に結び付いている
      const rb = make();
      makeApp(path.join(rb.legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' });
      t.ok('recover: 記録があっても入れ先が実在すれば何もしない', await rb.recover() === 'none' && !fs.existsSync(recordFile));
      fs.writeFileSync(rb.markerFile, JSON.stringify({ at: 'x', step: 'restore', version: '2.0.0' }));
      t.ok('takeFailure は印の場所を見る', rb.takeFailure()?.step === 'restore' && rb.takeFailure() === null);
      {
        // 入れ替えの最後の確かめで止まった（check の後で入れ先が管理者の持ち物になった）: 印は step=admin。次の起動で DMG の案内に回す
        const mgDir = path.join(root, 'support-mg'); const mgHeard = [];
        const mg = make({ supportDir: mgDir, onAdminGuidance: info => mgHeard.push(info) });
        fs.mkdirSync(mg.bridgeDir, { recursive: true });
        fs.writeFileSync(mg.markerFile, JSON.stringify({ at: 'x', step: 'admin', version: '2.0.0' }));
        const stop = mg.takeFailure();
        t.ok('step=admin の印は読んで消し、版を返す（main が DMG の案内に回す）', stop?.step === 'admin' && stop.version === '2.0.0' && !fs.existsSync(mg.markerFile));
        t.ok('markGuided: 初回は true で案内の印を書く。同じ版は、同じ起動でも別の起動でも false（案内を二度出さない）', mg.markGuided('2.0.0') === true && fs.existsSync(mg.guidanceFile)
          && mg.markGuided('2.0.0') === false && make({ supportDir: mgDir }).markGuided('2.0.0') === false);
        const sameAdmin = make({ supportDir: mgDir, uid: ownUid + 1, onAdminGuidance: info => mgHeard.push(info) });
        t.ok('markGuided で案内した版は、その後の check（管理者が要る）でも繰り返さない', (await sameAdmin.check(feedOf(feedText())))?.blocked === true && mgHeard.length === 0);
        t.ok('別の版は新しい案内として true（印は最後に案内した 1 版だけを持つ）', mg.markGuided('2.0.1') === true);
        // 逆順: check が先に案内した版は、admin の印を読んだ側が出し直さない
        const rev = make({ supportDir: path.join(root, 'support-rev'), uid: ownUid + 1, onAdminGuidance: info => mgHeard.push(info) });
        await rev.check(feedOf(feedText()));
        t.ok('check が先に案内した版は、admin の印を読んでも markGuided は false（案内は 1 回）', mgHeard.length === 1 && rev.markGuided('2.0.0') === false);
      }
      {
        // N+1 の最初の起動: 橋の作業場所（途中の zip・空の extracted/）だけを消し、印と legacy-app は残す
        const sd = path.join(root, 'support-stage'); const stage = path.join(sd, 'bridge', 'stage');
        fs.mkdirSync(path.join(stage, 'extracted'), { recursive: true }); fs.writeFileSync(path.join(stage, 'update.zip'), 'partial');
        fs.writeFileSync(path.join(sd, 'bridge', bridge.MARKER_FILE), '{}'); fs.writeFileSync(path.join(sd, 'bridge', bridge.ADMIN_GUIDANCE_FILE), '{}');
        makeApp(path.join(sd, 'legacy-app', 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' });
        const logged = [];
        t.ok('removeBridgeStage は stage/ だけを消す（印 2 つと legacy-app は残す）', bridge.removeBridgeStage({ supportDir: sd, log: m => logged.push(m) }) === true && !fs.existsSync(stage)
          && fs.existsSync(path.join(sd, 'bridge', bridge.MARKER_FILE)) && fs.existsSync(path.join(sd, 'bridge', bridge.ADMIN_GUIDANCE_FILE)) && fs.existsSync(path.join(sd, 'legacy-app', 'Pleiad.app')));
        t.ok('stage/ が無ければ何もしない（false・投げない）', bridge.removeBridgeStage({ supportDir: sd }) === false && bridge.removeBridgeStage({ supportDir: path.join(root, 'nowhere') }) === false);
        const noRm = { ...fs, existsSync: () => true, rmSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
        t.ok('消せなくても投げない（false・次の起動でもう一度）', bridge.removeBridgeStage({ fs: noRm, supportDir: sd, log: m => logged.push(m) }) === false && logged.some(m => m.includes('EBUSY')));
      }
    }

    // ---- 配布先からの pleiad-mac.yml の取得（desktop/update-auth.cjs）
    {
      const releaseJson = (assets) => JSON.stringify({ tag_name: 'v2.0.0', assets });
      const assetUrl = 'https://github.com/example/releases/download/v2.0.0/pleiad-mac.yml';
      const apiLatest = 'https://api.github.com/repos/example/releases/releases/latest';
      const cfg = { provider: 'github', owner: 'example', repo: 'releases' };
      const calls = [];
      const table = { [apiLatest]: releaseJson([{ name: 'latest-mac.yml', browser_download_url: 'x' }, { name: 'pleiad-mac.yml', browser_download_url: assetUrl }]), [assetUrl]: 'version: 2.0.0\n' };
      const got = await fetchBridgeFeed({ config: cfg, token: 'tkn', allowPrerelease: false, fetchFn: fakeFetch(table, calls), cache: new Map() });
      t.ok('最新の Release の pleiad-mac.yml を取る', got?.text === 'version: 2.0.0\n' && got.baseUrl === assetUrl);
      t.ok('トークンは API の一覧にだけ付け、資産の取得には付けない', calls[0].options.headers.authorization === 'token tkn' && !calls[1].options.headers);
      t.ok('資産が無ければ null', await fetchBridgeFeed({ config: cfg, token: null, cache: new Map(), fetchFn: fakeFetch({ ...table, [apiLatest]: releaseJson([{ name: 'latest-mac.yml', browser_download_url: 'x' }]) }) }) === null);
      t.ok('Release が取れなければ null', await fetchBridgeFeed({ config: cfg, token: null, cache: new Map(), fetchFn: fakeFetch({}) }) === null);
      const pre = { 'https://api.github.com/repos/example/releases/releases?per_page=100': JSON.stringify([{ tag_name: 'v2.1.0-beta.1', draft: false, assets: [{ name: 'pleiad-mac.yml', browser_download_url: assetUrl }] }, { tag_name: 'v2.0.0', assets: [] }]), [assetUrl]: 'version: 2.1.0-beta.1\n' };
      t.ok('beta の確認では最も新しい Release を見る', (await fetchBridgeFeed({ config: cfg, token: null, allowPrerelease: true, cache: new Map(), fetchFn: fakeFetch(pre) }))?.text.includes('2.1.0-beta.1'));
      // α の Release（alpha-v…）は、より新しく pleiad-mac.yml を持っていても橋の入口にしない（橋は β・安定版の Release だけを見る。docs/desktop-releases.md「α 版」）
      const alphaUrl = 'https://github.com/example/releases/download/alpha-v2.1.1-alpha.1/pleiad-mac.yml';
      const withAlpha = { ...pre, 'https://api.github.com/repos/example/releases/releases?per_page=100': JSON.stringify([{ tag_name: 'alpha-v2.1.1-alpha.1', draft: false, prerelease: true, assets: [{ name: 'pleiad-mac.yml', browser_download_url: alphaUrl }] }, ...JSON.parse(pre['https://api.github.com/repos/example/releases/releases?per_page=100'])]), [alphaUrl]: 'version: 2.1.1-alpha.1\n' };
      t.ok('橋の入口は α の Release を選ばない', (await fetchBridgeFeed({ config: cfg, token: null, allowPrerelease: true, cache: new Map(), fetchFn: fakeFetch(withAlpha) }))?.text === 'version: 2.1.0-beta.1\n');
      t.ok('owner・repo の形が合わなければ取りに行かない', await fetchBridgeFeed({ config: { owner: 'a/b', repo: 'c' }, fetchFn: async () => { throw new Error('must not call'); } }) === null);
      // ETag: 2 回目以降は If-None-Match を付け、304 なら前の本文を使う（API の回数の上限に数えられない）
      const etagCalls = []; const cache = new Map();
      const etagFetch = async (url, options) => {
        etagCalls.push({ url, headers: options?.headers ?? {} });
        if (url === apiLatest) {
          if (options.headers['if-none-match'] === '"v1"') return new Response(null, { status: 304 });
          return new Response(table[apiLatest], { status: 200, headers: { etag: '"v1"' } });
        }
        return new Response(table[assetUrl], { status: 200 });
      };
      const first = await fetchBridgeFeed({ config: cfg, token: null, fetchFn: etagFetch, cache });
      const second = await fetchBridgeFeed({ config: cfg, token: null, fetchFn: etagFetch, cache });
      const apiCalls = etagCalls.filter(c => c.url === apiLatest);
      t.ok('API の一覧は ETag を覚え、2 回目は If-None-Match を付けて 304 の本文を使う', first?.text === 'version: 2.0.0\n' && second?.text === 'version: 2.0.0\n' && apiCalls.length === 2 && !apiCalls[0].headers['if-none-match'] && apiCalls[1].headers['if-none-match'] === '"v1"');
      // prepareUpdateCheck は、公開の配布先でも橋の入口を返し、電文（JSON）にはトークンも関数も出ない
      const dir = fresh('prep'); const file = path.join(dir, 'app-update.yml');
      fs.writeFileSync(file, stringify(cfg));
      const prepared = await prepareUpdateCheck({ setFeedURL() { throw new Error('public feed keeps the default provider'); } }, file, { env: {}, platform: 'linux' });
      t.ok('公開の配布先: electron-updater の設定は触らず、橋の入口だけ返す', prepared.authenticated === false && typeof prepared.bridgeFeed === 'function' && JSON.stringify(prepared) === '{"authenticated":false}');
    }

    // ---- --pleiad-legacy-secrets（desktop/legacy-secrets.cjs）
    {
      const enc = (s) => Buffer.from(`enc:${s}`).toString('base64');
      const safeStorage = { isEncryptionAvailable: () => true, decryptString: (buffer) => { const s = buffer.toString(); if (!s.startsWith('enc:')) throw new Error('secret-in-message'); return s.slice(4); } };
      t.ok('起動引数の判定', legacy.FLAG === '--pleiad-legacy-secrets' && legacy.isLegacySecretsMode(['x', '--pleiad-legacy-secrets']) && !legacy.isLegacySecretsMode(['x', '--hidden']) && !legacy.isLegacySecretsMode(undefined));
      const input = JSON.stringify({ items: [{ id: 'a', ciphertext: enc('one') }, { id: 'b', ciphertext: 'AAAA' }, { id: 'c' }, { ciphertext: enc('two') }] });
      const out = legacy.decryptItems({ safeStorage, input });
      t.ok('項目ごとに復号し、失敗は固定の語だけ（例外の文面を出さない）', out.ok && out.items[0].value === 'one' && out.items[1].error === 'decrypt-failed' && out.items[2].error === 'invalid-item' && out.items[3].value === 'two' && !JSON.stringify(out).includes('secret-in-message'));
      t.ok('入力が JSON でない・items が配列でない・多すぎる: invalid-input', legacy.decryptItems({ safeStorage, input: '{' }).error === 'invalid-input' && legacy.decryptItems({ safeStorage, input: '{"items":1}' }).error === 'invalid-input'
        && legacy.decryptItems({ safeStorage, input: JSON.stringify({ items: new Array(1001).fill({}) }) }).error === 'invalid-input');
      t.ok('鍵束が使えなければ unavailable', legacy.decryptItems({ safeStorage: { isEncryptionAvailable: () => false }, input }).error === 'unavailable' && legacy.decryptItems({ safeStorage: undefined, input }).error === 'unavailable');

      const run = async ({ text, storage = safeStorage, options, guard = () => true, omitGuard = false }) => {
        const stdin = new PassThrough(); const stdout = new PassThrough(); const written = [];
        stdout.on('data', c => written.push(c));
        const events = []; let exitCode;
        // stdin に listener を付けると流れ始めて入力を取りこぼすので、読み始めたかは flowing の状態（null=まだ誰も読んでいない）で見る
        const app = { dock: { hide: () => events.push('hide') }, whenReady: async () => { events.push('ready'); }, exit: (code) => { exitCode = code; if (stdin.readableFlowing !== null) events.push('read'); events.push('exit'); } };
        const done = legacy.runLegacySecrets({ app, safeStorage: storage, stdin, stdout, options, ...(omitGuard ? {} : { guard }) });
        if (text !== undefined) { stdin.write(text); stdin.end(); }
        await done;
        return { json: JSON.parse(Buffer.concat(written).toString('utf8').trim()), exitCode, events, raw: Buffer.concat(written).toString('utf8') };
      };
      const ok = await run({ text: input });
      t.ok('入口: stdin の JSON を復号し、stdout に 1 行の JSON を出して終了コード 0', ok.json.ok === true && ok.json.items[0].value === 'one' && ok.exitCode === 0 && ok.raw.endsWith('\n') && ok.raw.trim().split('\n').length === 1);
      t.ok('Dock を隠し、ready の後に復号し、最後に exit', ok.events.join(',') === 'hide,ready,read,exit');
      const badInput = await run({ text: 'nope' });
      t.ok('入力が壊れていれば ok:false・終了コード 1', badInput.json.ok === false && badInput.json.error === 'invalid-input' && badInput.exitCode === 1);
      const noKey = await run({ text: input, storage: { isEncryptionAvailable: () => false } });
      t.ok('鍵束が使えなければ ok:false(unavailable)・終了コード 1', noKey.json.error === 'unavailable' && noKey.exitCode === 1);
      const slow = await run({ options: { timeoutMs: 20 } });
      t.ok('入力が来なければ input-timeout で終わる（子が居座らない）', slow.json.error === 'input-timeout' && slow.exitCode === 1);
      const big = await run({ text: input, options: { limit: 10 } });
      t.ok('入力が大きすぎれば invalid-input', big.json.error === 'invalid-input' && big.exitCode === 1);
      const cwd = fresh('legacy-output');
      const child = spawnSync(process.execPath, [require.resolve('../lib/release-fixtures/legacy-output.cjs')], {
        cwd, encoding: 'utf8', timeout: 15000, input,
      });
      t.ok('復号した値は標準出力の JSON だけに出す', child.status === 0 && !child.stderr
        && fs.readdirSync(cwd).length === 0 && JSON.parse(child.stdout).items[0].value === 'fixture-value', child.stderr);

      // 関所: 答える条件が 1 つでも欠ければ、stdin を読まず、復号もせず、forbidden
      for (const [label, options] of [['guard が偽', { guard: () => false }], ['guard が投げる', { guard: () => { throw new Error('boom'); } }], ['guard が真偽以外を返す', { guard: () => 'yes' }], ['guard が無い', { omitGuard: true }]]) {
        const r = await run({ text: input, ...options });
        t.ok(`関所: ${label} → forbidden・終了コード 1・平文を出さない・stdin も鍵束も触らない`, r.json.error === 'forbidden' && r.json.ok === false && r.exitCode === 1 && !r.raw.includes('one') && !r.events.includes('ready') && !r.events.includes('read'));
      }
      // checkLegacyCaller: darwin・legacy-app の中の自分・親が新しい id で署名された実物
      const supportDir = '/support/Pleiad';
      const legacyExec = '/support/Pleiad/legacy-app/Pleiad.app/Contents/MacOS/Pleiad';
      const realFs = (map = {}) => ({ realpathSync: (p) => { if (map[p] === null) throw new Error('ENOENT'); return map[p] ?? p; } });
      const spy = (result = { exitCode: 0, stdout: '', stderr: '' }) => { const calls = []; return { calls, run: async (command, args) => { calls.push([command, ...args]); return result; } }; };
      const caller = async (over = {}) => { const s = over.spy ?? spy(); const verdict = await legacy.checkLegacyCaller({ platform: 'darwin', execPath: legacyExec, supportDir, ppid: 777, currentPpid: () => over.ppid ?? 777, config, fs: realFs(), run: s.run, ...over }); return { verdict, calls: s.calls }; };
      const good = await caller();
      t.ok('関所: 全部そろえば通る（親の pid に codesign -R=<要件>）', good.verdict === true && good.calls.length === 1 && good.calls[0].join(' ') === `/usr/bin/codesign --verify -R=${bridge.requirementString(config)} 777`);
      const mac = await caller({ platform: 'linux' });
      t.ok('関所: darwin 以外は答えない（親も確かめに行かない）', mac.verdict === false && mac.calls.length === 0);
      const applications = await caller({ execPath: '/Applications/Pleiad.app/Contents/MacOS/Pleiad' });
      t.ok('関所: /Applications の版（legacy-app の外）は答えない', applications.verdict === false && applications.calls.length === 0);
      const nested = await caller({ execPath: '/support/Pleiad/legacy-app/Other.app/Contents/MacOS/Pleiad' });
      const deeper = await caller({ execPath: '/support/Pleiad/legacy-app/x/Pleiad.app/Contents/MacOS/Pleiad' });
      t.ok('関所: legacy-app の直下の Pleiad.app 以外は答えない', nested.verdict === false && deeper.verdict === false);
      const escaped = await caller({ fs: realFs({ [legacyExec]: '/tmp/evil/Pleiad.app/Contents/MacOS/Pleiad' }) });
      t.ok('関所: symlink で legacy-app の外を指す実行ファイルは答えない（実体で比べる）', escaped.verdict === false && escaped.calls.length === 0);
      const unreadable = await caller({ fs: realFs({ [legacyExec]: null }) });
      t.ok('関所: 実体が読めなければ答えない', unreadable.verdict === false);
      const rejected = await caller({ spy: spy({ exitCode: 3, stdout: '', stderr: 'rejected' }) });
      t.ok('関所: 親の署名が要件に合わなければ答えない', rejected.verdict === false && rejected.calls.length === 1);
      const missing = await caller({ spy: spy({ startError: 'ENOENT', exitCode: null }) });
      const slowRun = await caller({ spy: spy({ timedOut: true, exitCode: null }) });
      t.ok('関所: codesign が起こせない・時間切れなら答えない', missing.verdict === false && slowRun.verdict === false);
      // codesign が返るまでに親が入れ替わった（確かめた pid の親ではなくなった）なら答えない
      const reparented = await caller({ currentPpid: () => 1 });
      const swappedParent = await caller({ currentPpid: () => 778 });
      const ppidThrows = await caller({ currentPpid: () => { throw new Error('boom'); } });
      t.ok('関所: codesign の後に親の pid が変わっていたら答えない（確かめは 1 回走る）', reparented.verdict === false && swappedParent.verdict === false && ppidThrows.verdict === false && reparented.calls.length === 1);
      t.ok('関所: 親の pid が最初のままなら答える', (await caller({ currentPpid: () => 777 })).verdict === true);
      const orphan = await caller({ ppid: 1 });
      t.ok('関所: 親が launchd（pid 1。呼んだ側が先に終わった）なら答えない', orphan.verdict === false && orphan.calls.length === 0);
      t.ok('関所: 設定が無ければ答えない', (await caller({ config: undefined })).verdict === false && (await caller({ supportDir: '' })).verdict === false);
    }

    // ---- 入れ替えのスクリプト（本物の sh。POSIX で、root 以外のときだけ）
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (process.platform === 'win32') {
      t.ok('（Windows では sh の入れ替えの試験を省く。Linux・macOS・WSL で走る）', true);
    } else if (isRoot) {
      // root では身代わりの codesign などを効かせない（管理者の段の環境を信じない作り）ので、この試験は走らせられない
      t.note('root で走っているため、sh の入れ替えの試験を省く（root 以外のユーザーで走らせる）');
      t.ok('（root では sh の入れ替えの試験を省く。root 以外で走る CI・WSL で確かめる）', true);
    } else {
      const user = os.userInfo().username;
      const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim() || 'staff';
      const REQ = bridge.requirementString(config);
      const sh = (lines) => `#!/bin/sh\n${lines.join('\n')}\n`;
      const scenario = (label, { target = true, staged = true, makeLegacyHolder = false, spaced = false, stagedMark = 'NEW' } = {}) => {
        const root = fresh(spaced ? `${label} with space` : label);
        const apps = path.join(root, 'Applications'); const support = path.join(root, spaced ? 'App Support' : 'support');
        const legacyDir = path.join(support, 'legacy-app'); const record = path.join(legacyDir, bridge.SWAP_RECORD_FILE);
        const stagedApp = path.join(support, 'bridge', 'stage', 'extracted', 'Pleiad.app'); const targetApp = path.join(apps, 'Pleiad.app');
        fs.mkdirSync(apps, { recursive: true });
        if (target) makeApp(targetApp, { id: OLD_ID, version: '1.9.0', mark: 'OLD' });
        if (staged) makeApp(stagedApp, { id: TEST_ID, version: '2.0.0', mark: stagedMark });
        // main が起こす前に書く入れ替え中の記録（desktop/mac-bridge.cjs の launchSwap）と同じ形
        fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
        const work = path.join(apps, `${bridge.SWAP_WORK_PREFIX}0123456789ab`);
        fs.writeFileSync(record, JSON.stringify({ target: targetApp, work, at: 'x' }));
        if (makeLegacyHolder) makeApp(path.join(legacyDir, 'Pleiad.app'), { id: 'stale', version: '0.0.1' });
        const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
        const log = path.join(root, 'open.log'); const tools = path.join(root, 'tools.log');
        fs.writeFileSync(path.join(bin, 'open'), sh([`printf '%s\\n' "$*" >> "${log}"`]), { mode: 0o755 });
        // codesign・spctl の身代わり: 呼ばれた引数を記録し、確かめる .app の実行ファイルに TAMPERED があれば落とす（書き換えられた写しを弾く）
        const stub = (tool) => sh([`printf '%s\\n' "${tool} $*" >> "${tools}"`, 'for last; do :; done',
          'if [ -f "$last/Contents/MacOS/Pleiad" ] && grep -q TAMPERED "$last/Contents/MacOS/Pleiad"; then echo "rejected" >&2; exit 1; fi', 'exit 0']);
        fs.writeFileSync(path.join(bin, 'codesign'), stub('codesign'), { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'spctl'), stub('spctl'), { mode: 0o755 });
        // PlistBuddy の身代わり: Info.plist の CFBundleShortVersionString を返す（macOS 以外には PlistBuddy が無い）
        fs.writeFileSync(path.join(bin, 'PlistBuddy'), sh(['sed -nE \'s:.*<key>CFBundleShortVersionString</key><string>([^<]*)</string>.*:\\1:p\' "$3"']), { mode: 0o755 });
        const dead = spawnSync(process.execPath, ['-e', '0']).pid;
        return { root, apps, support, legacyDir, record, stagedApp, targetApp, work, bin, log, tools, dead, marker: path.join(support, 'bridge', 'bridge-failed.json') };
      };
      const mainArgs = (s, { pid = s.dead, req = REQ, version = '2.0.0' } = {}) => ['-c', body, 'sh', 'main', String(pid), s.stagedApp, s.targetApp, s.legacyDir, s.marker, s.record, user, version, req, s.work];
      const envOf = (s, env = {}) => ({ ...process.env, PATH: `${s.bin}:${process.env.PATH}`, PLEIAD_BRIDGE_BODY: body, PLEIAD_BRIDGE_PATH: s.bin, PLEIAD_BRIDGE_HOME: s.root,
        PLEIAD_BRIDGE_CODESIGN: path.join(s.bin, 'codesign'), PLEIAD_BRIDGE_SPCTL: path.join(s.bin, 'spctl'), PLEIAD_BRIDGE_PLISTBUDDY: path.join(s.bin, 'PlistBuddy'), BRIDGE_TEST_APPS: s.apps, BRIDGE_TEST_ROOT_DIR: s.apps, ...env });
      const runMain = (s, { env = {}, pid, version } = {}) => spawnSync('/bin/sh', mainArgs(s, { pid, version }), { encoding: 'utf8', env: envOf(s, env), timeout: 60_000 });
      const runMainAsync = (s, { env = {}, pid } = {}) => new Promise((resolve) => {
        const started = Date.now(); let stdout = '';
        const child = spawn('/bin/sh', mainArgs(s, { pid }), { env: envOf(s, env), stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', c => { stdout += c; }); child.stderr.on('data', () => {});
        child.on('close', (status) => resolve({ status, stdout, elapsed: Date.now() - started }));
      });
      const idOf = (app) => bridge.readAppInfo({ appPath: app }).bundleId;
      const markOf = (app) => fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'Pleiad'), 'utf8').trim();
      const stepOf = (s) => JSON.parse(fs.readFileSync(s.marker, 'utf8')).step;
      const opened = (s) => (fs.existsSync(s.log) ? fs.readFileSync(s.log, 'utf8').trim() : '');
      const leftovers = (s) => fs.readdirSync(s.apps).filter(entry => entry.startsWith('.Pleiad.app.bridge.'));
      const loggedTools = (s) => (fs.existsSync(s.tools) ? fs.readFileSync(s.tools, 'utf8').trim().split('\n') : []);
      /** mv の身代わり: 数える・指定の回で失敗する・指定の回の mv を済ませた直後に親の sh へシグナルを送る */
      const mvShim = (s, { fail = [], signal = null, signalAt = 1 } = {}) => {
        const count = path.join(s.root, 'mv-count');
        fs.writeFileSync(path.join(s.bin, 'mv'), sh([`n=$(cat "${count}" 2>/dev/null || echo 0)`, 'n=$((n + 1))', `echo $n > "${count}"`,
          ...fail.map(k => `if [ "$n" -eq ${k} ]; then exit 1; fi`),
          ...(signal ? [`if [ "$n" -eq ${signalAt} ]; then /bin/mv "$@"; kill -${signal} "$PPID"; exit 0; fi`] : []), 'exec /bin/mv "$@"']), { mode: 0o755 });
      };
      // 入れ先のフォルダーを root の持ち物に見せる stat（非 root の試験では root の持ち主を作れない。/Applications の形）。環境 BRIDGE_TEST_ROOT_DIR のパスの %U だけを root にする
      const rootOwnedFolder = (s) => fs.writeFileSync(path.join(s.bin, 'stat'), sh(['if [ "$1" = -c ] && [ "$2" = %U ] && [ "$3" = "$BRIDGE_TEST_ROOT_DIR" ]; then echo root; exit 0; fi', 'exec /usr/bin/stat "$@"']), { mode: 0o755 });

      {
        const s = scenario('swap-ok');
        const r = runMain(s);
        t.ok('入れ替え: 終了コード 0・新しい版が入れ先に入り、旧い版が legacy-app へ移る', r.status === 0 && idOf(s.targetApp) === TEST_ID && idOf(path.join(s.legacyDir, 'Pleiad.app')) === OLD_ID && markOf(path.join(s.legacyDir, 'Pleiad.app')).includes('OLD'));
        t.ok('新しい版を open -n で起こす・印は書かない', opened(s) === `-n ${s.targetApp}` && !fs.existsSync(s.marker));
        t.ok('取った場所（staged）・入れ替え中の記録・一時の場所は片付く', !fs.existsSync(s.stagedApp) && !fs.existsSync(s.record) && leftovers(s).length === 0);
        t.ok('入れ替えの後、橋の作業場所に zip は残らない（残るのは空の extracted/ だけ。N+1 の最初の起動で stage/ ごと消す）', !fs.existsSync(path.join(s.support, 'bridge', 'stage', 'update.zip')) && fs.readdirSync(path.dirname(s.stagedApp)).length === 0);
        const lines = loggedTools(s);
        t.ok('管理者の段の確かめ: 取った .app ではなく、入れ先と同じフォルダーに作った一時の場所の写しに、3 本を順に通す', lines.length === 3
          && lines[0].startsWith('codesign --verify --deep --strict ') && lines[1] === `codesign --verify -R=${REQ} ${lines[1].split(' ').at(-1)}` && lines[2].startsWith('spctl -a -t exec -vv ')
          && lines.every(line => line.split(' ').at(-1).startsWith(path.join(s.apps, '.Pleiad.app.bridge.')) && !line.includes(s.stagedApp)));
        t.ok('署名の要件は 1 つの引数のまま（空白・引用符で割れない）', lines[1].startsWith(`codesign --verify -R=${REQ} `));
      }
      {
        const s = scenario('swap-spaces', { spaced: true });
        const r = runMain(s);
        t.ok('空白を含む path（入れ先・取った場所・旧い置き場）でも入れ替えられる', r.status === 0 && idOf(s.targetApp) === TEST_ID && idOf(path.join(s.legacyDir, 'Pleiad.app')) === OLD_ID && opened(s) === `-n ${s.targetApp}` && leftovers(s).length === 0);
      }
      {
        const s = scenario('swap-stale', { makeLegacyHolder: true });
        const r = runMain(s);
        t.ok('前の旧い置き場が残っていても入れ替えられる（使う人の権限のここで片付けて置き換える）', r.status === 0 && idOf(path.join(s.legacyDir, 'Pleiad.app')) === OLD_ID && idOf(s.targetApp) === TEST_ID);
      }
      {
        const s = scenario('swap-fresh', { target: false });
        const r = runMain(s);
        t.ok('入れ先が無ければ入れ替えない（終了コード 11）・印は restore（記録は起動時の復元のために残す）', r.status === 11 && !fs.existsSync(s.targetApp) && stepOf(s) === 'restore' && fs.existsSync(s.record));
      }
      {
        const s = scenario('swap-no-staged', { staged: false });
        const r = runMain(s);
        t.ok('取った .app が無ければ失敗: 旧い版はそのまま・印（step=swap）を書き・旧い版を起こし、記録は消す', r.status === 11 && idOf(s.targetApp) === OLD_ID && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app'))
          && stepOf(s) === 'swap' && opened(s) === `-n ${s.targetApp}` && !fs.existsSync(s.record));
      }
      {
        // 管理者の段で、取った .app が（node の確かめの後に）書き換えられていた: 写しの確かめ直しで弾く
        const s = scenario('swap-tampered', { stagedMark: 'TAMPERED' });
        const r = runMain(s);
        t.ok('取った .app が書き換えられていたら入れない（終了コード 10・step=verify・旧い版のまま）', r.status === 10 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && stepOf(s) === 'verify'
          && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')) && leftovers(s).length === 0 && opened(s) === `-n ${s.targetApp}`);
        t.ok('確かめに通らなかった写しは、入れ先へ動かさない（確かめの前に mv が走らない）', loggedTools(s).length >= 1 && !fs.existsSync(s.stagedApp));
      }
      {
        const s = scenario('swap-empty-req');
        const empty = spawnSync('/bin/sh', mainArgs(s, { req: '' }), { encoding: 'utf8', env: envOf(s) });
        t.ok('署名の要件が空なら入れない（終了コード 11・旧い版のまま）', empty.status === 11 && idOf(s.targetApp) === OLD_ID && leftovers(s).length === 0);
      }
      {
        // 1 回目の mv（入れ先 → 一時の場所）が失敗: 旧い版は動いていないので何も戻さず、一時の場所だけ片付ける
        const s = scenario('swap-first-mv'); mvShim(s, { fail: [1] });
        const r = runMain(s);
        t.ok('1 回目の mv が失敗しても、旧い版はそのまま・一時の場所は片付く・印は swap', r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && leftovers(s).length === 0 && stepOf(s) === 'swap' && opened(s) === `-n ${s.targetApp}` && !fs.existsSync(s.record));
      }
      {
        // 2 回目の mv（写し → 入れ先）が失敗: 旧い版を入れ先へ戻す
        const s = scenario('swap-rollback'); mvShim(s, { fail: [2] });
        const r = runMain(s);
        t.ok('2 回目の mv が失敗したら、旧い版を入れ先へ戻す（巻き戻し）', r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')) && leftovers(s).length === 0);
        t.ok('巻き戻した後に印を書き、旧い版を起こす', stepOf(s) === 'swap' && opened(s) === `-n ${s.targetApp}` && !fs.existsSync(s.record));
      }
      {
        // 3 回目の mv（旧い版 → legacy-app）が失敗: 入れた新しい版を外して、旧い版を戻す
        const s = scenario('swap-third-mv'); mvShim(s, { fail: [3] });
        const r = runMain(s);
        t.ok('3 回目の mv が失敗したら、入れた新しい版を外して旧い版を戻す', r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && leftovers(s).length === 0 && stepOf(s) === 'swap');
      }
      {
        // 戻す mv も失敗: 入れ先は空のまま。旧い版を含む一時の場所は消さず、印は restore・記録も残す（起動時の復元の手がかり）
        const s = scenario('swap-restore-fails'); mvShim(s, { fail: [2, 3] });
        const r = runMain(s);
        const left = leftovers(s);
        t.ok('戻せなかったら、旧い版を含む一時の場所を消さない・印は restore・記録は残す', r.status !== 0 && !fs.existsSync(s.targetApp) && left.length === 1 && idOf(path.join(s.apps, left[0], 'old.app')) === OLD_ID && stepOf(s) === 'restore' && fs.existsSync(s.record));
      }
      for (const signal of ['TERM', 'HUP', 'INT']) {
        // 1 回目の mv の最中（済んだ直後）にシグナル: phase を mv の前に 1 にしてあるので、旧い版を戻せる（アプリが消えない）
        const s = scenario(`swap-signal-${signal}`); mvShim(s, { signal, signalAt: 1 });
        const r = runMain(s);
        t.ok(`1 回目の mv の最中の ${signal} でも、旧い版を入れ先へ戻して終わる（アプリが消えない）`, r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && leftovers(s).length === 0 && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')) && stepOf(s) === 'swap' && opened(s) === `-n ${s.targetApp}`);
      }
      for (const signal of ['TERM', 'HUP', 'INT']) {
        // 2 回目の mv（新しい版を入れた）の直後のシグナルでも、新しい版を外して旧い版を戻す
        const s = scenario(`swap-signal2-${signal}`); mvShim(s, { signal, signalAt: 2 });
        const r = runMain(s);
        t.ok(`2 回目の mv の直後の ${signal}: 新しい版を外して旧い版を戻す`, r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && leftovers(s).length === 0);
      }
      {
        // 利用者の持ち物の確かめ: 旧い置き場が symlink（別の場所へ書かせようとする）
        const s = scenario('swap-legacy-link');
        const elsewhere = path.join(s.root, 'elsewhere'); fs.mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
        fs.rmSync(s.legacyDir, { recursive: true, force: true }); fs.symlinkSync(elsewhere, s.legacyDir);
        const r = runMain(s);
        t.ok('旧い版の置き場が symlink なら入れ替えない（終了コード 11・外へ何も置かない・旧い版のまま）', r.status === 11 && idOf(s.targetApp) === OLD_ID && fs.readdirSync(elsewhere).every(entry => entry !== 'Pleiad.app') && leftovers(s).length === 0);
      }
      {
        // 親（Application Support 相当）が symlink
        const s = scenario('swap-parent-link');
        const real = path.join(s.root, 'real-support'); fs.renameSync(s.support, real); fs.symlinkSync(real, s.support);
        const r = runMain(s);
        t.ok('旧い版の置き場の親が symlink でも入れ替えない（終了コード 11・旧い版のまま）', r.status === 11 && idOf(s.targetApp) === OLD_ID && leftovers(s).length === 0 && !fs.existsSync(path.join(real, 'legacy-app', 'Pleiad.app')));
      }
      {
        // 入れ先の名前は Pleiad.app に固定。別の名前では入れない
        const s = scenario('swap-name');
        const renamed = path.join(s.apps, 'Other.app'); fs.renameSync(s.targetApp, renamed);
        const r = spawnSync('/bin/sh', ['-c', body, 'sh', 'main', String(s.dead), s.stagedApp, renamed, s.legacyDir, s.marker, s.record, user, '2.0.0', REQ, path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}0123456789ab`)],{ encoding: 'utf8', env: envOf(s) });
        t.ok('入れ先の名前が Pleiad.app でなければ入れ替えない（終了コード 11）', r.status === 11 && idOf(renamed) === OLD_ID && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')));
      }
      {
        // 管理者権限が要る（入れ先のフォルダーが書けない）: 昇格せず、何も動かさず・消さず、旧い版を起こして終わる（終了コード 11）
        const s = scenario('swap-need-admin', { makeLegacyHolder: true }); rootOwnedFolder(s);
        fs.chmodSync(s.apps, 0o555);
        const r = runMain(s);
        fs.chmodSync(s.apps, 0o755);
        t.ok('書けない場所なら昇格せず入れ替えない（終了コード 11・旧い版のまま・印 step=admin・旧い版を起こす）', r.status === 11 && idOf(s.targetApp) === OLD_ID && stepOf(s) === 'admin' && opened(s) === `-n ${s.targetApp}`);
        t.ok('admin で止まった回は何も試していない: 一時の場所・記録の残りも無い（失敗の印は admin の 1 つだけ）', leftovers(s).length === 0 && !fs.existsSync(s.record));
        t.ok('この判定は legacy-app の前の版を消す前に行う（入れ替えない回で、前の旧い版を失わない）', idOf(path.join(s.legacyDir, 'Pleiad.app')) === 'stale' && leftovers(s).length === 0);
      }
      {
        // 写しに setuid・setgid が付いていたら入れない（ditto は権限ビットを保つので、root の写しの chown の後も残る）。確かめの前に弾く
        for (const [label, bit] of [['setuid', 0o4755], ['setgid', 0o2755]]) {
          const s = scenario(`swap-${label}`);
          fs.chmodSync(path.join(s.stagedApp, 'Contents', 'MacOS', 'Pleiad'), bit);
          const r = runMain(s);
          t.ok(`写しに ${label} があれば入れない（終了コード 10・step=verify・旧い版のまま・署名の確かめにも進まない）`, r.status === 10 && stepOf(s) === 'verify' && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD')
            && leftovers(s).length === 0 && loggedTools(s).length === 0 && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')) && opened(s) === `-n ${s.targetApp}`);
        }
        // 写しの版が、渡された版と違えば入れない（古い版・別の版への入れ替えを止める）
        const mismatch = scenario('swap-version');
        const mr = runMain(mismatch, { version: '3.0.0' });
        t.ok('写しの CFBundleShortVersionString が渡された版と違えば入れない（終了コード 10・step=verify・旧い版のまま）', mr.status === 10 && stepOf(mismatch) === 'verify' && idOf(mismatch.targetApp) === OLD_ID && leftovers(mismatch).length === 0 && !fs.existsSync(path.join(mismatch.legacyDir, 'Pleiad.app')));
        const noVersion = scenario('swap-version-empty');
        t.ok('版の引数が空なら入れない（終了コード 11）', runMain(noVersion, { version: '' }).status === 11 && idOf(noVersion.targetApp) === OLD_ID);
      }
      {
        // 前の入れ替えが殺されて残った作業場所は、次の入れ替えで片付ける（symlink は辿らない・消さない）
        const s = scenario('swap-clean');
        const stale = path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}dead00000000`);
        makeApp(path.join(stale, 'old.app'), { id: OLD_ID, version: '1.0.0' }); fs.chmodSync(stale, 0o700);
        // 掃除するのは、モードが 700 で、中身が old.app・Pleiad.app だけのものに限る（モードが違う・知らない物が入っているものは残す）
        const wideMode = path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}wide00000000`); fs.mkdirSync(wideMode, { mode: 0o755 }); fs.chmodSync(wideMode, 0o755);
        const foreign = path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}other0000000`); fs.mkdirSync(foreign, { mode: 0o700 }); fs.writeFileSync(path.join(foreign, 'notes.txt'), 'x');
        const empty = path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}empty0000000`); fs.mkdirSync(empty, { mode: 0o700 });
        const victim = path.join(s.root, 'victim'); fs.mkdirSync(victim); fs.writeFileSync(path.join(victim, 'keep'), 'x');
        const linked = path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}link00000000`); fs.symlinkSync(victim, linked);
        const r = runMain(s);
        t.ok('古い .Pleiad.app.bridge.* は次の入れ替えで消す・symlink は消さず先も触れない', r.status === 0 && !fs.existsSync(stale) && !fs.existsSync(empty) && fs.lstatSync(linked).isSymbolicLink() && fs.existsSync(path.join(victim, 'keep')) && idOf(s.targetApp) === TEST_ID);
        t.ok('モードが 700 でないもの・old.app / Pleiad.app 以外が入っているものは掃除しない', fs.existsSync(wideMode) && fs.existsSync(path.join(foreign, 'notes.txt')));
      }
      {
        // 作業場所の名前が既にある（利用者が先に作った）: 何も消さず、入れ替えない
        const s = scenario('swap-work-exists');
        fs.mkdirSync(s.work); fs.writeFileSync(path.join(s.work, 'sentinel'), 'x');
        const r = runMain(s);
        t.ok('作業場所が既にあれば入れ替えない（消さない・旧い版のまま・step=swap）', r.status !== 0 && fs.existsSync(path.join(s.work, 'sentinel')) && idOf(s.targetApp) === OLD_ID && stepOf(s) === 'swap');
        // 作業場所の形が合わなければ入れない（入れ先のフォルダーの外・入れ先の直下でない・名前が違う）
        const cases = { elsewhere: path.join(s.root, 'elsewhere', `${bridge.SWAP_WORK_PREFIX}abcdef`), nested: path.join(s.apps, `${bridge.SWAP_WORK_PREFIX}abc`, 'x'), plain: path.join(s.apps, 'work'), bare: path.join(s.apps, bridge.SWAP_WORK_PREFIX) };
        const results = Object.entries(cases).map(([name, work]) => {
          const t2 = scenario(`swap-work-${name}`);
          const args = mainArgs(t2); args[args.length - 1] = work;
          const out = spawnSync('/bin/sh', args, { encoding: 'utf8', env: envOf(t2) });
          return [name, out.status, idOf(t2.targetApp) === OLD_ID && !fs.existsSync(work)];
        });
        t.ok('作業場所が入れ先の直下の .Pleiad.app.bridge.<接尾辞> でなければ入れない（終了コード 11・何も作らない）', results.every(([, status, intact]) => status === 11 && intact));
      }
      {
        // 入れ先は /Applications/Pleiad.app か 利用者の home の Applications/Pleiad.app だけ（シェル側でも確かめる）
        const s = scenario('swap-place');
        const r = runMain(s, { env: { PLEIAD_BRIDGE_HOME: s.support } });
        t.ok('入れ先が /Applications でも利用者の home の Applications でもなければ入れない（終了コード 11・旧い版のまま・作業場所を作らない）', r.status === 11 && idOf(s.targetApp) === OLD_ID && !fs.existsSync(s.work) && leftovers(s).length === 0);
      }
      {
        // 作業場所の接尾辞は JS と同じ [A-Za-z0-9]{6,32}
        const swapWith = (label, suffix) => {
          const s2 = scenario(`swap-suffix-${label}`); const work = path.join(s2.apps, `${bridge.SWAP_WORK_PREFIX}${suffix}`);
          const args = mainArgs(s2); args[args.length - 1] = work;
          const out = spawnSync('/bin/sh', args, { encoding: 'utf8', env: envOf(s2) });
          return { status: out.status, intact: idOf(s2.targetApp) === OLD_ID && !fs.existsSync(work), swapped: idOf(s2.targetApp) === TEST_ID };
        };
        const bad = { short: 'abcde', long: 'a'.repeat(33), dash: 'abc-def1', dot: 'abc.def1', space: 'abc def1', multibyte: 'abcdefé' };
        t.ok('接尾辞が 6〜32 字の英数字でなければ入れない（短い・長い・記号・空白・英数字以外。終了コード 11・何も作らない）', Object.entries(bad).every(([label, suffix]) => { const o = swapWith(label, suffix); return o.status === 11 && o.intact; }));
        t.ok('接尾辞が 6 字・32 字なら入れる', swapWith('min', 'abcdef').swapped && swapWith('max', 'a'.repeat(32)).swapped);
      }
      {
        // find が失敗したら、setuid が無いとは見なさない
        const s = scenario('swap-find-fails');
        const realFind = spawnSync('/bin/sh', ['-c', 'command -v find'], { encoding: 'utf8' }).stdout.trim();
        fs.writeFileSync(path.join(s.bin, 'find'), sh(['case "$*" in *-perm*) exit 2 ;; esac', `exec ${realFind} "$@"`]), { mode: 0o755 });
        const r = runMain(s);
        t.ok('setuid を調べる find が失敗したら入れない（終了コード 10・step=verify・旧い版のまま・署名の確かめに進まない）', r.status === 10 && stepOf(s) === 'verify' && idOf(s.targetApp) === OLD_ID && loggedTools(s).length === 0 && leftovers(s).length === 0);
      }
      {
        // 作業場所が、使う途中で差し替えられた（symlink・モードの崩れ・持ち主の違い）: 次の段の前に気づいて止まり、入れ先も旧い版も動かさない
        const hijack = (s, lines) => fs.writeFileSync(path.join(s.bin, 'codesign'), sh([`if [ ! -e "${s.root}/hijacked" ]; then : > "${s.root}/hijacked"; ${lines}; fi`, 'exit 0']), { mode: 0o755 });
        const sym = scenario('swap-work-symlink');
        hijack(sym, `mv "${sym.work}" "${sym.root}/moved" && ln -s "${sym.root}/moved" "${sym.work}"`);
        const rs = runMain(sym);
        t.ok('作業場所が symlink に差し替えられたら止まる（終了コード 11・旧い版のまま・symlink の先を消さない・legacy-app は空）', rs.status === 11 && idOf(sym.targetApp) === OLD_ID
          && fs.lstatSync(sym.work).isSymbolicLink() && fs.existsSync(path.join(sym.root, 'moved', 'Pleiad.app')) && !fs.existsSync(path.join(sym.legacyDir, 'Pleiad.app')));
        // 作業場所を作り直された形（写しの無い、モード 755 の別のフォルダー）。確かめの結果は作り直された木の物なので、確かめの失敗（10）より先に差し替え（11）として止まる。
        // 限界: 非 root の試験では、作り直したフォルダーも同じ利用者の持ち物になり、モードを 700 にされると check_work では見分けられない（そのときは写しが無いので確かめが 10 で止まる）。
        // 本番は root が走らせるので、利用者が作り直した場所は持ち主（root でない）で弾ける。持ち主の側は下の swap-work-owner（stat の差し替え）で試す
        const wide = scenario('swap-work-mode');
        hijack(wide, `mv "${wide.work}" "${wide.root}/moved" && mkdir -m 755 "${wide.work}"`);
        const rw = runMain(wide);
        t.ok('作業場所のモードが 700 でなくなったら止まる（終了コード 11・旧い版のまま）', rw.status === 11 && idOf(wide.targetApp) === OLD_ID && !fs.existsSync(path.join(wide.legacyDir, 'Pleiad.app')) && stepOf(wide) === 'swap');
        const foreignOwner = scenario('swap-work-owner');
        fs.writeFileSync(path.join(foreignOwner.bin, 'stat'), sh(['if [ "$1" = -c ] && [ "$2" = %U ] && [ "$3" = "$BRIDGE_TEST_WORK" ]; then echo nobody; exit 0; fi', 'exec /usr/bin/stat "$@"']), { mode: 0o755 });
        const ro = runMain(foreignOwner, { env: { BRIDGE_TEST_WORK: foreignOwner.work } });
        t.ok('作業場所の持ち主が実行している人でなければ使わない（終了コード 11・旧い版のまま・写しを作らない）', ro.status === 11 && idOf(foreignOwner.targetApp) === OLD_ID && !fs.existsSync(path.join(foreignOwner.work, 'Pleiad.app')));
      }
      {
        // legacy-app は最初の mv の前にも確かめる（利用者が落とせる点を前へ）: 確かめの途中で legacy に Pleiad.app が現れたら、何も動かさない
        const s = scenario('swap-legacy-early');
        const events = path.join(s.root, 'events.log');
        fs.writeFileSync(path.join(s.bin, 'mv'), sh([`printf 'mv %s\\n' "$*" >> "${events}"`, 'exec /bin/mv "$@"']), { mode: 0o755 });
        fs.writeFileSync(path.join(s.bin, 'codesign'), sh([`mkdir -p "${s.legacyDir}/Pleiad.app"`, 'exit 0']), { mode: 0o755 });
        const r = runMain(s);
        t.ok('legacy-app に Pleiad.app が現れたら、最初の mv の前に止まる（終了コード 11・mv は 1 回も走らない・旧い版のまま）', r.status === 11 && idOf(s.targetApp) === OLD_ID && !fs.existsSync(events) && fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')) && leftovers(s).length === 0);
      }
      {
        // 戻しは、入れ先にある物を作業場所（root だけの場所）へ動かしてから消す。入れ先のフォルダーの中では消さない
        const s = scenario('swap-rollback-moves');
        const events = path.join(s.root, 'events.log'); const count = path.join(s.root, 'n');
        fs.writeFileSync(path.join(s.bin, 'mv'), sh([`n=$(cat "${count}" 2>/dev/null || echo 0)`, 'n=$((n + 1))', `echo $n > "${count}"`, `printf 'mv %s\\n' "$*" >> "${events}"`, 'if [ "$n" -eq 3 ]; then exit 1; fi', 'exec /bin/mv "$@"']), { mode: 0o755 });
        fs.writeFileSync(path.join(s.bin, 'rm'), sh([`printf 'rm %s\\n' "$*" >> "${events}"`, 'exec /bin/rm "$@"']), { mode: 0o755 });
        const r = runMain(s);
        const lines = fs.readFileSync(events, 'utf8').trim().split('\n');
        const mvs = lines.filter(line => line.startsWith('mv '));
        t.ok('最後の mv が失敗したら、入れ先 → 作業場所の new.app、old.app → 入れ先の順で戻す（旧い版が戻り、新しい版は作業場所の中で消える）', r.status !== 0 && idOf(s.targetApp) === OLD_ID && mvs.length === 5
          && mvs[3] === `mv ${s.targetApp} ${path.join(s.work, 'new.app')}` && mvs[4] === `mv ${path.join(s.work, 'old.app')} ${s.targetApp}` && leftovers(s).length === 0);
        t.ok('戻しは入れ先の path に rm を向けない', !lines.some(line => line.startsWith('rm ') && line.split(' ').includes(s.targetApp)));
      }
      {
        const s = scenario('initial-path');
        const marker = path.join(s.root, 'untrusted-id');
        fs.writeFileSync(path.join(s.bin, 'id'), sh([': > "$MARKER"', 'exit 1']), { mode: 0o755 });
        const result = spawnSync('/bin/sh', ['-c', body, 'sh', 'nope'], {
          env: { PATH: s.bin, MARKER: marker }, encoding: 'utf8',
        });
        t.ok('起動時の利用者判定で呼び出し元の id を使わない', result.status === 2 && !fs.existsSync(marker));
      }
      {
        // 待ち: 動いている版が終わるまで待ち、終わったら入れ替える。終わらなければ何もせず終える
        const s = scenario('swap-wait');
        const sleeper = spawn('sleep', ['2'], { stdio: 'ignore' });
        const waited = await runMainAsync(s, { pid: sleeper.pid, env: { PLEIAD_BRIDGE_WAIT: '10' } });
        t.ok('動いている版が終わるまで待ってから入れ替える', waited.status === 0 && waited.elapsed >= 1500 && idOf(s.targetApp) === TEST_ID);
        const stuck = scenario('swap-wait-stuck');
        const gaveUp = await runMainAsync(stuck, { pid: process.pid, env: { PLEIAD_BRIDGE_WAIT: '2' } });
        t.ok('終わらない（固まっている）なら、待ちを切り上げて何もせず終える（旧い版のまま・印なし・起こさない）', gaveUp.status === 0 && gaveUp.elapsed >= 1500 && idOf(stuck.targetApp) === OLD_ID && !fs.existsSync(stuck.marker) && opened(stuck) === '' && fs.existsSync(stuck.stagedApp));
      }
      {
        const s = scenario('swap-args');
        const r = spawnSync('/bin/sh', ['-c', body, 'sh', 'main', '1'], { encoding: 'utf8', env: envOf(s) });
        t.ok('引数が足りなければ何もせず終わる（終了コード 2）', r.status === 2 && fs.existsSync(s.targetApp));
        t.ok('知らないモード・モードなしは終了コード 2', spawnSync('/bin/sh', ['-c', body, 'sh', 'nope'], { encoding: 'utf8', env: envOf(s) }).status === 2 && spawnSync('/bin/sh', ['-c', body, 'sh'], { encoding: 'utf8', env: envOf(s) }).status === 2);
        const noBody = spawnSync('/bin/sh', mainArgs(s), { encoding: 'utf8', env: { ...envOf(s), PLEIAD_BRIDGE_BODY: '' } });
        t.ok('本文が環境変数に無ければ何もせず終わる（終了コード 2）', noBody.status === 2 && idOf(s.targetApp) === OLD_ID);
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
