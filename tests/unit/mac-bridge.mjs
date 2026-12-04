// mac の橋（desktop/mac-bridge.cjs・desktop/mac-bridge-swap.sh・desktop/legacy-secrets.cjs。#134 計画 §1.3・§1.4）。
// Electron も macOS も要らない。codesign・ditto・spctl・fetch は身代わり。入れ替えのスクリプトだけは、POSIX の sh があれば本物を走らせる。
// 署名つきの実機での確かめ（計画 §6.1・§6.2）は PR の本文と docs/desktop-releases.md「mac の橋」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../../desktop/mac-bridge.cjs');
const legacy = require('../../desktop/legacy-secrets.cjs');
const { fetchBridgeFeed, prepareUpdateCheck } = require('../../desktop/update-auth.cjs');
const { stringify } = require('yaml');

export const name = 'mac-bridge';
export const title = 'mac の橋: pleiad-mac.yml・id の比べ・確かめのコマンド・失敗の巻き戻し・legacy-app・--pleiad-legacy-secrets';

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
  const config = { bundleId: TEST_ID, teamId: TEAM, elevate: 'none' };

  try {
    // ---- 設定（id・Team は package.json の macBridge で替えられる。形が合わなければ既定）
    {
      const d = bridge.bridgeConfig({});
      t.ok('既定の id・Team・権限の求め方', d.bundleId === 'dev.pleiad.desktop' && d.teamId === '84HT58865U' && d.elevate === 'osascript');
      const c = bridge.bridgeConfig({ macBridge: { bundleId: TEST_ID, teamId: TEAM, elevate: 'sudo' } });
      t.ok('macBridge で id・Team・権限の求め方を替えられる', c.bundleId === TEST_ID && c.teamId === TEAM && c.elevate === 'sudo');
      const bad = bridge.bridgeConfig({ macBridge: { bundleId: 'a" or true', teamId: 'abc', elevate: 'rm' } });
      t.ok('引用符・小文字の Team・知らない権限の求め方は捨てて既定へ（署名の要件に紛れ込ませない）', bad.bundleId === d.bundleId && bad.teamId === d.teamId && bad.elevate === 'osascript');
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
      t.ok('署名の要件の文字列', req === 'identifier "dev.pleiad.desktop" and anchor apple generic and certificate leaf[subject.OU] = "84HT58865U"');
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
    }

    // ---- 取得と確かめ（stageUpdate）
    const zipBytes = Buffer.from('PK-fake-zip-bytes');
    const mkOffer = (over = {}) => ({ version: '2.0.0', bundleId: TEST_ID, url: 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip', sha512: sha512(zipBytes), size: zipBytes.length, name: 'Pleiad-2.0.0-arm64-mac.zip', ...over });
    /** run の身代わり。ditto は展開した形を作り、codesign・spctl は failOn に入れた label で失敗する */
    const fakeRun = ({ failOn = [], app = { id: TEST_ID, version: '2.0.0' }, apps = 1 } = {}) => {
      const calls = [];
      const run = async (command, args) => {
        calls.push([command, ...args]);
        if (command.endsWith('ditto')) {
          if (failOn.includes('ditto')) return { exitCode: 1, stdout: '', stderr: 'ditto: bad zip', timedOut: false };
          for (let i = 0; i < apps; i++) makeApp(path.join(args.at(-1), i ? `Other${i}.app` : 'Pleiad.app'), app);
          return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
        }
        const label = command.endsWith('spctl') ? 'spctl' : args.some(a => a.startsWith('-R=')) ? 'requirement' : 'codesign';
        return failOn.includes(label) ? { exitCode: 3, stdout: '', stderr: `${label} rejected`, timedOut: false } : { exitCode: 0, stdout: '', stderr: '', timedOut: false };
      };
      return { run, calls };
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

    // ---- 旧い版の復元（起動時）
    {
      const dir = fresh('recover'); const target = path.join(dir, 'Applications', 'Pleiad.app'); const legacyDir = path.join(dir, 'support', 'legacy-app');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      t.ok('旧い版が無ければ何もしない', await bridge.recoverLegacyApp({ target, legacyDir }) === 'none');
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0', mark: 'LEGACY' });
      makeApp(target, { id: TEST_ID, version: '2.0.0' });
      t.ok('入れ先がある（新しい版が入っている）なら旧い版を動かさない', await bridge.recoverLegacyApp({ target, legacyDir }) === 'none' && fs.existsSync(path.join(legacyDir, 'Pleiad.app')));
      fs.rmSync(target, { recursive: true });
      t.ok('旧い版だけが残り、入れ先が無ければ戻す', await bridge.recoverLegacyApp({ target, legacyDir }) === 'recovered'
        && bridge.readAppInfo({ appPath: target }).bundleId === OLD_ID && !fs.existsSync(path.join(legacyDir, 'Pleiad.app')));
      // 別のボリューム（EXDEV）なら ditto で写す
      makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' }); fs.rmSync(target, { recursive: true });
      const exdev = { ...fs, existsSync: fs.existsSync, renameSync() { throw Object.assign(new Error('x'), { code: 'EXDEV' }); }, rmSync: fs.rmSync };
      const dittoCalls = [];
      const copy = await bridge.recoverLegacyApp({ fs: exdev, target, legacyDir, run: async (command, args) => { dittoCalls.push([command, ...args]); fs.cpSync(args[0], args[1], { recursive: true }); return { exitCode: 0, stdout: '', stderr: '' }; } });
      t.ok('EXDEV は ditto で写して旧い置き場を消す', copy === 'recovered' && dittoCalls[0][0] === '/usr/bin/ditto' && fs.existsSync(target) && !fs.existsSync(path.join(legacyDir, 'Pleiad.app')));
      // 戻せない（権限）
      fs.rmSync(target, { recursive: true }); makeApp(path.join(legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' });
      const denied = { ...fs, existsSync: fs.existsSync, renameSync() { throw Object.assign(new Error('x'), { code: 'EACCES' }); } };
      t.ok('戻せなければ failed（旧い置き場は残す）', await bridge.recoverLegacyApp({ fs: denied, target, legacyDir }) === 'failed' && fs.existsSync(path.join(legacyDir, 'Pleiad.app')));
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
    }

    // ---- createMacBridge（main が持つ形）
    {
      const root = fresh('bridge'); const appPath = path.join(root, 'Applications', 'Pleiad.app'); const supportDir = path.join(root, 'support');
      makeApp(appPath, { id: OLD_ID, version: '1.9.0' });
      fs.mkdirSync(supportDir, { recursive: true });
      const feedFile = path.join(root, 'app-update.yml'); fs.writeFileSync(feedFile, stringify({ provider: 'github', owner: 'example', repo: 'releases' }));
      const pkg = { macBridge: { bundleId: TEST_ID, teamId: TEAM, elevate: 'none' } };
      const make = (over = {}) => bridge.createMacBridge({ pkg, version: '1.9.0', appPath, supportDir, feedFile, platform: 'darwin', arch: 'arm64', pid: 4242, user: 'tester', group: 'staff', ...over });
      t.ok('mac で .app の中・id が読めれば有効', make().enabled === true && make().selfBundleId === OLD_ID);
      t.ok('mac 以外・.app の外・AppTranslocation・id が読めない: 無効', make({ platform: 'win32' }).enabled === false && make({ appPath: null }).enabled === false
        && make({ appPath: '/private/var/folders/x/AppTranslocation/ABC/d/Pleiad.app' }).enabled === false && make({ appPath: path.join(root, 'none.app') }).enabled === false);
      const b = make();
      t.ok('作業場所・旧い版の置き場・印は <supportDir> の中（identity-move が中途半端と見なさない名前）', b.workDir === path.join(supportDir, 'bridge') && b.legacyDir === path.join(supportDir, 'legacy-app') && bridge.BRIDGE_ENTRIES.includes('bridge') && bridge.BRIDGE_ENTRIES.includes('legacy-app'));
      t.ok('案内の URL は配布先の Releases', b.guidanceUrl() === 'https://github.com/example/releases/releases/latest');

      // check: feed が無い・別の id・取れない → null（今までどおり）
      const feedOf = (text) => ({ bridgeFeed: async () => (text === null ? null : { text, baseUrl: BASE }) });
      t.ok('feed が無ければ null（今までどおり）', await b.check(feedOf(null)) === null && await b.check({}) === null && await b.check(undefined) === null);
      t.ok('feed があり id が違えば offer', (await b.check(feedOf(feedText())))?.version === '2.0.0');
      t.ok('feed の id が自分と同じなら null', await make({ appPath: makeApp(path.join(root, 'New.app'), { id: TEST_ID, version: '1.9.0' }) }).check(feedOf(feedText())) === null);
      t.ok('feed の取得が投げても null（確認を止めない）', await b.check({ bridgeFeed: async () => { throw new Error('boom'); } }) === null);
      t.ok('無効な橋は feed を見ない', await make({ platform: 'win32' }).check({ bridgeFeed: async () => { throw new Error('must not call'); } }) === null);

      // download: 成功→再利用→失敗の後始末
      const zip = Buffer.from('zip-body'); const url = 'https://github.com/example/releases/download/v2.0.0/Pleiad-2.0.0-arm64-mac.zip';
      const offer = { version: '2.0.0', bundleId: TEST_ID, url, sha512: sha512(zip), size: zip.length, name: 'x.zip' };
      const calls = []; const runner = fakeRun();
      const live = make({ run: runner.run, fetchFn: fakeFetch({ [url]: zip }, calls) });
      const staged = await live.download(offer, () => {});
      t.ok('download: 取って確かめた .app を staged に持つ', staged.version === '2.0.0' && fs.existsSync(staged.appPath) && live.staged === staged);
      const again = await live.download(offer);
      t.ok('同じ版を再度 download しても取り直さない（確認の繰り返しで捨てない）', again === staged && calls.length === 1);
      const failing = make({ run: fakeRun({ failOn: ['spctl'] }).run, fetchFn: fakeFetch({ [url]: zip }) });
      const err = await failing.download(offer).then(() => null, e => e);
      t.ok('確かめの失敗: bridgeStep と案内の URL を付けて投げ、作業場所を消す（旧い版は何も変わらない）', err?.bridgeStep === 'verify' && err.guidanceUrl === failing.guidanceUrl() && !fs.existsSync(failing.workDir) && failing.staged === null && fs.existsSync(appPath));

      // launchSwap: スクリプトを写して detached で起こす
      const spawned = [];
      const swapper = make({ run: runner.run, fetchFn: fakeFetch({ [url]: zip }), spawn: (command, args) => { spawned.push([command, ...args]); return { once() {} }; } });
      let none; try { swapper.launchSwap(); } catch (e) { none = e; }
      t.ok('取っていなければ launchSwap は投げる', Boolean(none) && spawned.length === 0);
      await swapper.download(offer);
      fs.writeFileSync(swapper.markerFile, '{}');
      swapper.launchSwap();
      const [command, script, mode, ...rest] = spawned[0];
      t.ok('launchSwap: /bin/sh で workDir の swap.sh を main で起こす', command === '/bin/sh' && script === path.join(swapper.workDir, 'swap.sh') && mode === 'main' && fs.existsSync(script));
      t.ok('引数: pid・取った .app・入れ先・旧い版の置き場・印・user・group・権限の求め方・版', rest.join('|') === ['4242', swapper.staged.appPath, appPath, swapper.legacyDir, swapper.markerFile, 'tester', 'staff', 'none', '2.0.0'].join('|'));
      t.ok('前回の印は起こす前に消す', !fs.existsSync(swapper.markerFile));
      t.ok('スクリプトは実行ファイルの中身を変えずに写す', fs.readFileSync(script, 'utf8') === fs.readFileSync(new URL('../../desktop/mac-bridge-swap.sh', import.meta.url), 'utf8'));

      // recover / takeFailure は橋の場所に結び付いている
      const rb = make({ installPath: appPath });
      makeApp(path.join(rb.legacyDir, 'Pleiad.app'), { id: OLD_ID, version: '1.0.0' });
      t.ok('recover は旧い版の置き場を見る（入れ先が実在すれば何もしない）', await rb.recover() === 'none');
      fs.writeFileSync(rb.markerFile, JSON.stringify({ at: 'x', step: 'restore', version: '2.0.0' }));
      t.ok('takeFailure は印の場所を見る', rb.takeFailure()?.step === 'restore' && rb.takeFailure() === null);
    }

    // ---- 配布先からの pleiad-mac.yml の取得（desktop/update-auth.cjs）
    {
      const releaseJson = (assets) => JSON.stringify({ tag_name: 'v2.0.0', assets });
      const assetUrl = 'https://github.com/example/releases/download/v2.0.0/pleiad-mac.yml';
      const cfg = { provider: 'github', owner: 'example', repo: 'releases' };
      const calls = [];
      const table = { 'https://api.github.com/repos/example/releases/releases/latest': releaseJson([{ name: 'latest-mac.yml', browser_download_url: 'x' }, { name: 'pleiad-mac.yml', browser_download_url: assetUrl }]), [assetUrl]: 'version: 2.0.0\n' };
      const got = await fetchBridgeFeed({ config: cfg, token: 'tkn', allowPrerelease: false, fetchFn: fakeFetch(table, calls) });
      t.ok('最新の Release の pleiad-mac.yml を取る', got?.text === 'version: 2.0.0\n' && got.baseUrl === assetUrl);
      t.ok('トークンは API の一覧にだけ付け、資産の取得には付けない', calls[0].options.headers.authorization === 'token tkn' && !calls[1].options.headers);
      t.ok('資産が無ければ null', await fetchBridgeFeed({ config: cfg, token: null, fetchFn: fakeFetch({ ...table, 'https://api.github.com/repos/example/releases/releases/latest': releaseJson([{ name: 'latest-mac.yml', browser_download_url: 'x' }]) }) }) === null);
      t.ok('Release が取れなければ null', await fetchBridgeFeed({ config: cfg, token: null, fetchFn: fakeFetch({}) }) === null);
      const pre = { 'https://api.github.com/repos/example/releases/releases?per_page=100': JSON.stringify([{ tag_name: 'v2.1.0-beta.1', draft: false, assets: [{ name: 'pleiad-mac.yml', browser_download_url: assetUrl }] }, { tag_name: 'v2.0.0', assets: [] }]), [assetUrl]: 'version: 2.1.0-beta.1\n' };
      t.ok('beta の確認では最も新しい Release を見る', (await fetchBridgeFeed({ config: cfg, token: null, allowPrerelease: true, fetchFn: fakeFetch(pre) }))?.text.includes('2.1.0-beta.1'));
      t.ok('owner・repo の形が合わなければ取りに行かない', await fetchBridgeFeed({ config: { owner: 'a/b', repo: 'c' }, fetchFn: async () => { throw new Error('must not call'); } }) === null);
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

      const run = async ({ text, storage = safeStorage, options }) => {
        const stdin = new PassThrough(); const stdout = new PassThrough(); const written = [];
        stdout.on('data', c => written.push(c));
        const events = []; let exitCode;
        const app = { dock: { hide: () => events.push('hide') }, whenReady: async () => { events.push('ready'); }, exit: (code) => { exitCode = code; events.push('exit'); } };
        const done = legacy.runLegacySecrets({ app, safeStorage: storage, stdin, stdout, options });
        if (text !== undefined) { stdin.write(text); stdin.end(); }
        await done;
        return { json: JSON.parse(Buffer.concat(written).toString('utf8').trim()), exitCode, events, raw: Buffer.concat(written).toString('utf8') };
      };
      const ok = await run({ text: input });
      t.ok('入口: stdin の JSON を復号し、stdout に 1 行の JSON を出して終了コード 0', ok.json.ok === true && ok.json.items[0].value === 'one' && ok.exitCode === 0 && ok.raw.endsWith('\n') && ok.raw.trim().split('\n').length === 1);
      t.ok('Dock を隠し、ready の後に復号し、最後に exit', ok.events.join(',') === 'hide,ready,exit');
      const badInput = await run({ text: 'nope' });
      t.ok('入力が壊れていれば ok:false・終了コード 1', badInput.json.ok === false && badInput.json.error === 'invalid-input' && badInput.exitCode === 1);
      const noKey = await run({ text: input, storage: { isEncryptionAvailable: () => false } });
      t.ok('鍵束が使えなければ ok:false(unavailable)・終了コード 1', noKey.json.error === 'unavailable' && noKey.exitCode === 1);
      const slow = await run({ options: { timeoutMs: 20 } });
      t.ok('入力が来なければ input-timeout で終わる（子が居座らない）', slow.json.error === 'input-timeout' && slow.exitCode === 1);
      const big = await run({ text: input, options: { limit: 10 } });
      t.ok('入力が大きすぎれば invalid-input', big.json.error === 'invalid-input' && big.exitCode === 1);
      t.ok('平文を出すのは stdout だけ（この入口はファイルを書かない）', !/writeFile|appendFile|createWriteStream|console\./.test(fs.readFileSync(new URL('../../desktop/legacy-secrets.cjs', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')));
    }

    // ---- 入れ替えのスクリプト（本物の sh。POSIX だけ）
    if (process.platform !== 'win32') {
      const script = fileURLToPathCompat(new URL('../../desktop/mac-bridge-swap.sh', import.meta.url));
      const user = os.userInfo().username;
      const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim() || 'staff';
      const scenario = (label, { target = true, staged = true, openFails = false, makeLegacyHolder = false } = {}) => {
        const root = fresh(label); const apps = path.join(root, 'Applications'); const legacyDir = path.join(root, 'support', 'legacy-app');
        const stagedApp = path.join(root, 'support', 'bridge', 'extracted', 'Pleiad.app'); const targetApp = path.join(apps, 'Pleiad.app');
        fs.mkdirSync(apps, { recursive: true });
        if (target) makeApp(targetApp, { id: OLD_ID, version: '1.9.0', mark: 'OLD' });
        if (staged) makeApp(stagedApp, { id: TEST_ID, version: '2.0.0', mark: 'NEW' });
        if (makeLegacyHolder) makeApp(path.join(legacyDir, 'Pleiad.app'), { id: 'stale', version: '0.0.1' });
        const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
        const log = path.join(root, 'open.log');
        fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`, { mode: 0o755 });
        const dead = spawnSync(process.execPath, ['-e', '0']).pid;
        return { root, apps, legacyDir, stagedApp, targetApp, bin, log, dead, marker: path.join(root, 'support', 'bridge-failed.json'), openFails };
      };
      const runMain = (s, { elevate = 'none', env = {} } = {}) => spawnSync('/bin/sh', [script, 'main', String(s.dead), s.stagedApp, s.targetApp, s.legacyDir, s.marker, user, group, elevate, '2.0.0'],
        { encoding: 'utf8', env: { ...process.env, PATH: `${s.bin}:${process.env.PATH}`, ...env }, timeout: 60_000 });
      const idOf = (app) => bridge.readAppInfo({ appPath: app }).bundleId;
      const markOf = (app) => fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'Pleiad'), 'utf8').trim();

      {
        const s = scenario('swap-ok');
        const r = runMain(s);
        t.ok('入れ替え: 終了コード 0・新しい版が入れ先に入り、旧い版が legacy-app へ移る', r.status === 0 && idOf(s.targetApp) === TEST_ID && idOf(path.join(s.legacyDir, 'Pleiad.app')) === OLD_ID && markOf(path.join(s.legacyDir, 'Pleiad.app')).includes('OLD'));
        t.ok('新しい版を open -n で起こす・印は書かない', fs.readFileSync(s.log, 'utf8').trim() === `-n ${s.targetApp}` && !fs.existsSync(s.marker));
        t.ok('取った場所（staged）は片付く', !fs.existsSync(s.stagedApp));
      }
      {
        const s = scenario('swap-stale', { makeLegacyHolder: true });
        const r = runMain(s);
        t.ok('前の旧い置き場が残っていても入れ替えられる（置き換える）', r.status === 0 && idOf(path.join(s.legacyDir, 'Pleiad.app')) === OLD_ID && idOf(s.targetApp) === TEST_ID);
      }
      {
        const s = scenario('swap-fresh', { target: false });
        const r = runMain(s);
        t.ok('入れ先が無くても入る（旧い版の置き場は作るだけ）', r.status === 0 && idOf(s.targetApp) === TEST_ID && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')));
      }
      {
        const s = scenario('swap-no-staged', { staged: false });
        const r = runMain(s);
        t.ok('取った .app が無ければ失敗: 旧い版はそのまま・印（step=swap）を書き・旧い版を起こす', r.status !== 0 && idOf(s.targetApp) === OLD_ID && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app'))
          && JSON.parse(fs.readFileSync(s.marker, 'utf8')).step === 'swap' && fs.readFileSync(s.log, 'utf8').trim() === `-n ${s.targetApp}`);
      }
      {
        // 2 段目の mv が失敗する（取った .app が途中で消える・入れ先へ動かせない）→ 旧い版を入れ先へ戻す
        const s = scenario('swap-rollback');
        const shim = path.join(s.bin, 'mv'); // 2 回目の mv（取った .app → 入れ先）だけ失敗させる
        const count = path.join(s.root, 'mv-count');
        fs.writeFileSync(shim, `#!/bin/sh\nn=$(cat "${count}" 2>/dev/null || echo 0)\nn=$((n + 1))\necho $n > "${count}"\nif [ "$n" -eq 2 ]; then exit 1; fi\nexec /bin/mv "$@"\n`, { mode: 0o755 });
        const r = runMain(s);
        t.ok('2 段目の入れ替えが失敗したら、旧い版を入れ先へ戻す（巻き戻し）', r.status !== 0 && idOf(s.targetApp) === OLD_ID && markOf(s.targetApp).includes('OLD') && !fs.existsSync(path.join(s.legacyDir, 'Pleiad.app')));
        t.ok('巻き戻した後に印を書き、旧い版を起こす', JSON.parse(fs.readFileSync(s.marker, 'utf8')).step === 'swap' && fs.readFileSync(s.log, 'utf8').trim() === `-n ${s.targetApp}`);
      }
      {
        const s = scenario('swap-need-admin');
        fs.chmodSync(s.apps, 0o555);
        const writable = (() => { try { fs.accessSync(s.apps, fs.constants.W_OK); return true; } catch { return false; } })();
        if (!writable) {
          const r = runMain(s, { elevate: 'none' });
          t.ok('書けない場所で権限の求め方が none なら、失敗として巻き戻し・旧い版を起こす', r.status !== 0 && idOf(s.targetApp) === OLD_ID && JSON.parse(fs.readFileSync(s.marker, 'utf8')).step === 'swap');
        } else t.ok('（root で走っているため、書けない場所の試験は省く）', true);
        fs.chmodSync(s.apps, 0o755);
      }
      {
        const s = scenario('swap-wait');
        const r = spawnSync('/bin/sh', [script, 'main', '1'], { encoding: 'utf8' });
        t.ok('引数が足りなければ何もせず終わる（終了コード 2）', r.status === 2 && fs.existsSync(s.targetApp));
        t.ok('知らないモードは終了コード 2', spawnSync('/bin/sh', [script, 'nope'], { encoding: 'utf8' }).status === 2);
      }
    } else {
      t.ok('（Windows では sh の入れ替えの試験を省く。Linux・macOS・WSL で走る）', true);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function fileURLToPathCompat(url) { return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'); }
