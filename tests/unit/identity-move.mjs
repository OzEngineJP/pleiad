// userData の移動の手順（desktop/identity-move.cjs。#134 の計画 §4.1・§9）。Electron は起動しない。
// app は身代わり（ロックは userData の場所ごとに 1 つ）。fs は一時のフォルダーの本物に、rename の失敗（EPERM）だけ差し込む。
// 本物の Electron での確かめ（鍵が一緒に移る・開いたファイル）は tests/desktop/identity-move.cjs。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { bootDesktop } from '../lib/desktop-boot.mjs';
import { defaultDataDirs, settleDataDir, dataDirFromEnv, MIN_MOVE_SCHEMA } from '../../core/paths.cjs';

const require = createRequire(import.meta.url);
const { applyWindowsIdentity, moveUserData, isComplete, IDENTITY_FILE, RETRY_FILE, OLD_NAME } = require('../../desktop/identity-move.cjs');
const { createMacBridge, removeBridgeStage, MARKER_FILE: FAILED_MARKER, ADMIN_GUIDANCE_FILE: GUIDANCE_MARKER } = require('../../desktop/mac-bridge.cjs');

export const name = 'identity-move';
export const title = 'userData の移動: 冷えた起動・旧い版が生きている・EPERM・出来上がっている・中途半端・両方ある・新しく入れた・印';

/** Electron の app の身代わり。ロックは userData の場所ごとに 1 つで、heldBy に入れた場所は「ほかの起動が持っている」 */
function fakeApp(held = []) {
  const state = { userData: null, locks: new Set(held), mine: null, calls: [] };
  return {
    state,
    setPath(kind, value) { state.calls.push(['setPath', kind, path.basename(value)]); state.userData = value; },
    requestSingleInstanceLock() {
      if (state.locks.has(state.userData)) return false;
      state.locks.add(state.userData); state.mine = state.userData; return true;
    },
    releaseSingleInstanceLock() { state.locks.delete(state.mine); state.mine = null; },
  };
}

/** rename だけ失敗させる fs（Windows で中のファイルが開いているときの EPERM） */
const failingRename = (code) => ({ ...fs, renameSync() { throw Object.assign(new Error(code), { code }); } });

export default async function (t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-identity-move-'));
  let n = 0;
  /** 毎回新しい appData を作る。old があれば Local State と中身を置く */
  const setup = ({ old = true, neu = null } = {}) => {
    const appData = path.join(tmp, `case-${n++}`);
    fs.mkdirSync(appData, { recursive: true });
    if (old) { fs.mkdirSync(path.join(appData, OLD_NAME, 'logs'), { recursive: true }); fs.writeFileSync(path.join(appData, OLD_NAME, 'Local State'), 'OLD-KEY'); fs.writeFileSync(path.join(appData, OLD_NAME, 'logs', 'a.log'), 'log'); }
    if (neu === 'complete') { fs.mkdirSync(path.join(appData, 'Pleiad')); fs.writeFileSync(path.join(appData, 'Pleiad', 'Local State'), 'NEW-KEY'); }
    if (neu === 'empty') fs.mkdirSync(path.join(appData, 'Pleiad'));
    if (neu === 'half') { fs.mkdirSync(path.join(appData, 'Pleiad', 'Cache'), { recursive: true }); fs.writeFileSync(path.join(appData, 'Pleiad', 'Cache', 'x'), 'x'); }
    return { appData, oldDir: path.join(appData, OLD_NAME), newDir: path.join(appData, 'Pleiad') };
  };
  const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
  const now = () => 1700000000000;

  try {
    const windows = ({ appData }, env) => {
      const app = { ...fakeApp(), setName() {}, getPath: () => appData, getVersion: () => '1' };
      const dataDir = settleDataDir({ home: appData, env, platform: 'win32', probes: [] });
      const result = applyWindowsIdentity({ app, home: appData, dataDir, explicitData: dataDirFromEnv(env) });
      return { action: result.action, userData: app.state.userData, dataDir };
    };
    {
      const c = setup();
      const [current, old] = defaultDataDirs(c.appData);
      fs.mkdirSync(old);
      fs.writeFileSync(path.join(old, 'data-schema.json'), JSON.stringify({ schema: MIN_MOVE_SCHEMA }));
      const first = windows(c, { AGENT_HOST_DATA: old });
      t.ok('旧い保存先を引き継いだ起動は元の鍵を使い、新しい場所を作らない',
        first.action === 'retry-later' && first.userData === c.oldDir && read(first.userData, 'Local State') === 'OLD-KEY' && !fs.existsSync(c.newDir));
      const next = windows(c, {});
      t.ok('次の通常起動でデータと同じ鍵が移る', next.dataDir === current && next.action === 'moved'
        && next.userData === c.newDir && read(next.userData, 'Local State') === 'OLD-KEY');
    }
    for (const custom of [false, true]) {
      const c = setup();
      const explicit = custom ? path.join(c.appData, 'custom') : defaultDataDirs(c.appData)[0];
      const r = windows(c, { PLEIAD_DATA: explicit });
      t.ok(`${custom ? '独自' : '新しい既定'}の指定でも鍵を移す`, r.action === 'moved' && read(r.userData, 'Local State') === 'OLD-KEY');
    }
    for (const [old, neu, target, expected] of [
      [true, 'half', 'oldDir', 'oldDir'], [true, 'half', 'newDir', 'oldDir'],
      [true, 'complete', 'oldDir', 'newDir'], [false, 'half', 'newDir', 'newDir'],
    ]) {
      const c = setup({ old, neu });
      const before = fs.readdirSync(c.appData).join();
      const r = windows(c, { PLEIAD_DATA: path.join(c[target], 'data') });
      t.ok(`指定先を巻き込まない（${target}, ${neu}, 旧あり=${old}）`, r.action === 'skipped'
        && r.userData === c[expected] && before === fs.readdirSync(c.appData).join());
    }
    {
      const c = setup({ neu: 'complete' });
      const r = windows(c, { PLEIAD_DATA: defaultDataDirs(c.appData)[1] });
      t.ok('新しい場所が完成済みなら両方をそのまま残す', r.action === 'use-new' && r.userData === c.newDir
        && read(c.newDir, 'Local State') === 'NEW-KEY' && read(c.oldDir, 'Local State') === 'OLD-KEY');
    }
    {
      const c = setup();
      const link = path.join(c.appData, 'alias');
      const middle = path.join(c.oldDir, 'redirect');
      fs.symlinkSync(tmp, middle, 'junction');
      fs.symlinkSync(middle, link, 'junction');
      const r = windows(c, { PLEIAD_DATA: path.join(link, 'data') });
      t.ok('リンクの途中にある旧設定を動かさない', r.action === 'skipped' && fs.existsSync(link));
    }
    for (const broken of [false, true]) {
      const c = setup();
      const link = path.join(c.appData, 'alias');
      fs.symlinkSync(broken ? path.join(c.appData, 'missing') : c.oldDir, link, 'junction');
      const r = windows(c, { PLEIAD_DATA: path.join(link, 'data') });
      t.ok(`リンク先が${broken ? '解決できない' : '旧設定の中'}場合は移さない`,
        r.action === 'skipped' && r.userData === c.oldDir && !fs.existsSync(c.newDir));
    }
    {
      const options = { packaged: true, platform: 'win32', explicitData: tmp };
      const calls = await bootDesktop(options);
      t.ok('Windows 配布版は環境の指定を移行に渡す', calls.identity?.explicitData === tmp);
      t.ok('移行の記録はパスを含まない一行', calls.logs.filter(line => line.startsWith('[identity]')).join() ===
        '[identity] action=fresh code=- data=custom explicit=true');
      t.ok('試験用の配布版は移行を呼ばない', !(await bootDesktop({ ...options, migtest: true })).identity);
    }
    // ---- 冷えた起動: 旧いだけがある → 移して、鍵の入った Local State も新しい場所にある
    {
      const c = setup(); const app = fakeApp();
      const r = moveUserData({ app, appData: c.appData, now, version: '9.9.9' });
      t.ok('冷えた起動: 移した', r.action === 'moved' && r.userData === c.newDir && app.state.userData === c.newDir);
      t.ok('旧い場所は無くなり、中身（Local State・logs）は新しい場所へ', !fs.existsSync(c.oldDir) && read(c.newDir, 'Local State') === 'OLD-KEY' && read(c.newDir, 'logs', 'a.log') === 'log');
      const mark = JSON.parse(read(c.newDir, IDENTITY_FILE));
      t.ok('印（movedFrom・at・version）を新しい場所に書く', mark.movedFrom === OLD_NAME && mark.version === '9.9.9' && mark.at === '2023-11-14T22:13:20.000Z');
      t.ok('移した後にロックを持っていない（最後のロックは呼び出し側が取る）', app.state.mine === null && app.state.locks.size === 0);

      // 2 回目の起動: 新しい場所を使い、旧い場所に触れない（setPath も旧い場所へ向けない）
      const second = fakeApp();
      const r2 = moveUserData({ app: second, appData: c.appData, now });
      t.ok('2 回目: 新しい場所を使う', r2.action === 'use-new' && r2.userData === c.newDir);
      t.ok('2 回目: 旧い場所を作り直さず、旧い場所へ setPath もしない', !fs.existsSync(c.oldDir) && second.state.calls.every(([, , dir]) => dir === 'Pleiad') && second.state.locks.size === 0);
    }

    // ---- 旧い版が生きている: ロックが取れない → 何も移さない
    {
      const c = setup(); const app = fakeApp();
      app.state.locks.add(c.oldDir); // 旧い版が持っている
      const r = moveUserData({ app, appData: c.appData, now });
      t.ok('旧い版が動いている（ロック）: 移さず、old-alive で返る', r.action === 'old-alive' && r.reason === 'lock');
      t.ok('旧い場所はそのまま、新しい場所は作らない', read(c.oldDir, 'Local State') === 'OLD-KEY' && !fs.existsSync(c.newDir));
      t.ok('相手のロックを解かない', app.state.locks.has(c.oldDir));
    }
    // ロックのほかの確かめ（main-link・保持役・lock.db など。呼び出し側が渡す）
    {
      const c = setup(); const app = fakeApp();
      const r = moveUserData({ app, appData: c.appData, now, probes: [() => null, () => 'holder'] });
      t.ok('確かめ（holder）が生きていれば移さない', r.action === 'old-alive' && r.reason === 'holder' && fs.existsSync(c.oldDir) && !fs.existsSync(c.newDir));
      t.ok('確かめで止めたときも、取ったロックは外している', app.state.locks.size === 0);
      const ok = moveUserData({ app: fakeApp(), appData: setup().appData, now, probes: [() => null] });
      t.ok('確かめがどれも空なら移す', ok.action === 'moved');
    }

    // ---- EPERM: 旧い場所のまま動き、印を残し、次の起動でやり直して通る
    {
      const c = setup(); const app = fakeApp();
      const r = moveUserData({ app, appData: c.appData, now, version: '1', fs: failingRename('EPERM') });
      t.ok('EPERM: 旧い場所のまま動く', r.action === 'retry-later' && r.code === 'EPERM' && r.userData === c.oldDir && app.state.userData === c.oldDir);
      t.ok('データは失わない（旧い場所が丸ごと残り、新しい場所は無い）', read(c.oldDir, 'Local State') === 'OLD-KEY' && !fs.existsSync(c.newDir));
      t.ok('やり直しの印（code・版）を旧い場所に書く', JSON.parse(read(c.oldDir, RETRY_FILE)).code === 'EPERM');
      const again = moveUserData({ app: fakeApp(), appData: c.appData, now, version: '2' });
      t.ok('次の起動で移せる。やり直しの印は新しい場所に持ち越さない', again.action === 'moved' && !fs.existsSync(path.join(c.newDir, RETRY_FILE)) && fs.existsSync(path.join(c.newDir, IDENTITY_FILE)));
      for (const code of ['EBUSY', 'EACCES']) {
        const d = setup(); const r2 = moveUserData({ app: fakeApp(), appData: d.appData, now, fs: failingRename(code) });
        t.ok(`${code} でも同じ（旧い場所で動き、次に回す）`, r2.action === 'retry-later' && r2.code === code && fs.existsSync(d.oldDir));
      }
    }

    // ---- 新しい場所が出来上がっている / 両方ある → 新しい場所を使い、旧い場所は触らない
    {
      const c = setup({ neu: 'complete' }); const app = fakeApp(); app.state.locks.add(c.oldDir); // 旧い場所のロックを見に行けば失敗する形にして、見に行かないことを確かめる
      const r = moveUserData({ app, appData: c.appData, now });
      t.ok('両方ある（新しい場所が出来上がっている）: 新しい場所を使う', r.action === 'use-new' && read(c.newDir, 'Local State') === 'NEW-KEY');
      t.ok('旧い場所は残す（触らない・ロックも見ない）', read(c.oldDir, 'Local State') === 'OLD-KEY' && app.state.calls.every(([, , dir]) => dir === 'Pleiad'));
      const onlyMark = setup({ old: false }); fs.mkdirSync(onlyMark.newDir); fs.writeFileSync(path.join(onlyMark.newDir, IDENTITY_FILE), '{}');
      t.ok('印だけでも出来上がりとみなす', isComplete(fs, onlyMark.newDir) && moveUserData({ app: fakeApp(), appData: onlyMark.appData, now }).action === 'use-new');
    }

    // ---- 新しい場所が中途半端（空・ほかの物が作った）→ 脇へ置いて、旧い場所から移す
    for (const kind of ['empty', 'half']) {
      const c = setup({ neu: kind }); const app = fakeApp();
      const r = moveUserData({ app, appData: c.appData, now });
      const stray = `${c.newDir}.stray-${now()}`;
      t.ok(`新しい場所が中途半端（${kind}）: Pleiad.stray-<時刻> へ置き、旧い場所から移す`, r.action === 'moved' && r.stray === stray && fs.existsSync(stray) && read(c.newDir, 'Local State') === 'OLD-KEY');
    }
    {
      // 中途半端な新しい場所があり、旧い場所が無い → 脇へ置いて新しく始める
      const c = setup({ old: false, neu: 'half' });
      const r = moveUserData({ app: fakeApp(), appData: c.appData, now });
      t.ok('中途半端な新しい場所だけ: 脇へ置いて新しく始める', r.action === 'fresh' && fs.existsSync(`${c.newDir}.stray-${now()}`) && !fs.existsSync(c.newDir));
      // 脇へ置けなかったら、旧い場所があればそこで動く（壊さない）
      const d = setup({ neu: 'half' });
      const r2 = moveUserData({ app: fakeApp(), appData: d.appData, now, fs: failingRename('EPERM') });
      t.ok('脇へ置けなければ旧い場所で動く（何も壊さない）', r2.action === 'retry-later' && r2.userData === d.oldDir && fs.existsSync(path.join(d.newDir, 'Cache', 'x')));
    }

    // ---- mac の橋が新しい場所に置いた物（legacy-app・bridge）だけ → 中途半端として脇へ置かず、移した後も元の位置に残る
    {
      const keepOnly = (c) => { fs.mkdirSync(path.join(c.newDir, 'legacy-app', 'Pleiad.app'), { recursive: true }); fs.writeFileSync(path.join(c.newDir, 'legacy-app', 'Pleiad.app', 'marker'), 'LEGACY'); fs.mkdirSync(path.join(c.newDir, 'bridge'), { recursive: true }); };
      const c = setup(); keepOnly(c);
      const r = moveUserData({ app: fakeApp(), appData: c.appData, now });
      t.ok('橋の物だけ: 脇へ置かず（stray 無し）旧い場所から移す', r.action === 'moved' && !r.stray && read(c.newDir, 'Local State') === 'OLD-KEY' && !fs.existsSync(`${c.newDir}.stray-${now()}`));
      t.ok('橋の物（legacy-app・bridge）は移した後も新しい場所に残り、一時の置き場は残らない', read(c.newDir, 'legacy-app', 'Pleiad.app', 'marker') === 'LEGACY' && fs.existsSync(path.join(c.newDir, 'bridge')) && !fs.existsSync(`${c.newDir}.keep-${now()}`));
      const d = setup({ old: false }); keepOnly(d);
      const r2 = moveUserData({ app: fakeApp(), appData: d.appData, now });
      t.ok('橋の物だけ・旧い場所無し: 新しく始め、橋の物は残る', r2.action === 'fresh' && !r2.stray && read(d.newDir, 'legacy-app', 'Pleiad.app', 'marker') === 'LEGACY');
      const e = setup(); keepOnly(e); fs.writeFileSync(path.join(e.newDir, 'other'), 'x');
      const r3 = moveUserData({ app: fakeApp(), appData: e.appData, now });
      t.ok('橋の物のほかに何かがあれば、今までどおり中途半端として脇へ置く', r3.action === 'moved' && r3.stray === `${e.newDir}.stray-${now()}` && fs.existsSync(path.join(r3.stray, 'legacy-app')));
      const g = setup(); keepOnly(g); const heldApp = fakeApp(); heldApp.state.locks.add(g.oldDir);
      const r4 = moveUserData({ app: heldApp, appData: g.appData, now });
      t.ok('旧い版が動いていて移さないときも、橋の物は元の位置に戻る', r4.action === 'old-alive' && read(g.newDir, 'legacy-app', 'Pleiad.app', 'marker') === 'LEGACY');
      // 橋が案内の印だけを置いた状態（管理者が要る入れ先で、N+1 の初回起動より前）: 印は bridge/ の中なので脇へ置かれない。直下に置くと stray になる
      const guideOnly = (c) => { fs.mkdirSync(path.join(c.newDir, 'bridge'), { recursive: true }); fs.writeFileSync(path.join(c.newDir, 'bridge', 'bridge-admin-guidance.json'), '{"version":"2.0.0"}'); };
      const h = setup(); guideOnly(h);
      const rh = moveUserData({ app: fakeApp(), appData: h.appData, now });
      t.ok('案内の印（bridge/bridge-admin-guidance.json）だけ: 脇へ置かず（stray 無し）旧い場所から移し、印は残る', rh.action === 'moved' && !rh.stray && read(h.newDir, 'Local State') === 'OLD-KEY' && read(h.newDir, 'bridge', 'bridge-admin-guidance.json') === '{"version":"2.0.0"}' && !fs.existsSync(`${h.newDir}.stray-${now()}`));
      const hf = setup(); fs.mkdirSync(path.join(hf.newDir, 'bridge'), { recursive: true }); fs.writeFileSync(path.join(hf.newDir, 'bridge', 'bridge-failed.json'), '{}');
      const rf = moveUserData({ app: fakeApp(), appData: hf.appData, now });
      t.ok('失敗の印（bridge/bridge-failed.json）だけでも、脇へ置かず残る', rf.action === 'moved' && !rf.stray && fs.existsSync(path.join(hf.newDir, 'bridge', 'bridge-failed.json')));
      const hs = setup(); fs.mkdirSync(hs.newDir, { recursive: true }); fs.writeFileSync(path.join(hs.newDir, 'bridge-admin-guidance.json'), '{"version":"2.0.0"}');
      const rs = moveUserData({ app: fakeApp(), appData: hs.appData, now });
      t.ok('（旧い版が直下に置いた印は中途半端として脇へ置かれる。だから新しい版は bridge/ の中へ置く）', rs.action === 'moved' && rs.stray === `${hs.newDir}.stray-${now()}`);
      // N+1 の最初の起動に近い形: bridge/ に失敗の印・案内の印・作業場所（途中の zip）、legacy-app もあり、旧い場所に本物のデータがある
      const all = setup(); const bridgeDir = path.join(all.newDir, 'bridge');
      fs.mkdirSync(path.join(bridgeDir, 'stage', 'extracted'), { recursive: true }); fs.writeFileSync(path.join(bridgeDir, 'stage', 'update.zip'), 'partial');
      fs.writeFileSync(path.join(bridgeDir, FAILED_MARKER), JSON.stringify({ at: 'x', step: 'admin', version: '2.0.0' })); fs.writeFileSync(path.join(bridgeDir, GUIDANCE_MARKER), '{"version":"2.0.0"}');
      fs.mkdirSync(path.join(all.newDir, 'legacy-app', 'Pleiad.app'), { recursive: true }); fs.writeFileSync(path.join(all.newDir, 'legacy-app', 'Pleiad.app', 'marker'), 'LEGACY');
      const ra = moveUserData({ app: fakeApp(), appData: all.appData, now });
      t.ok('橋の物が全部ある（2 つの印・stage・legacy-app）: 脇へ置かず（stray 無し）旧い場所から移し、橋の物はどれも元の位置に残る',
        ra.action === 'moved' && !ra.stray && read(all.newDir, 'Local State') === 'OLD-KEY' && !fs.existsSync(`${all.newDir}.stray-${now()}`) && !fs.existsSync(`${all.newDir}.keep-${now()}`)
        && fs.existsSync(path.join(bridgeDir, FAILED_MARKER)) && fs.existsSync(path.join(bridgeDir, GUIDANCE_MARKER)) && read(all.newDir, 'legacy-app', 'Pleiad.app', 'marker') === 'LEGACY' && fs.existsSync(path.join(bridgeDir, 'stage', 'update.zip')));
      // そのまま N+1 の橋が印を読める（takeFailure）・案内の印は版ごとに 1 回のまま・stage だけが消える
      const heard = [];
      const afterMove = createMacBridge({ pkg: { macBridge: { bundleId: 'dev.pleiad.test', teamId: 'TEAM' } }, version: '1.0.0', appPath: null, supportDir: all.newDir, feedFile: '', platform: 'darwin', arch: 'arm64', onAdminGuidance: info => heard.push(info) });
      const failure = afterMove.takeFailure();
      t.ok('移した後も失敗の印を読める（step=admin・版つき）。読んだ印は消え、案内の印は残る', failure?.step === 'admin' && failure.version === '2.0.0' && !fs.existsSync(path.join(bridgeDir, FAILED_MARKER)) && fs.existsSync(path.join(bridgeDir, GUIDANCE_MARKER)));
      t.ok('案内済みの版は markGuided が false（N+1 の起動で DMG の案内を二度出さない）', afterMove.markGuided('2.0.0') === false && heard.length === 0);
      t.ok('stage/ だけを消す（作業場所の zip と空の extracted/）。印の置き場 bridge/ と legacy-app は残る', removeBridgeStage({ supportDir: all.newDir }) === true && !fs.existsSync(path.join(bridgeDir, 'stage'))
        && fs.existsSync(path.join(bridgeDir, GUIDANCE_MARKER)) && fs.existsSync(path.join(all.newDir, 'legacy-app', 'Pleiad.app', 'marker')));
    }

    // ---- 新しく入れた人: どちらも無い → 新しい場所で始める。旧い場所は作らない
    {
      const c = setup({ old: false }); const app = fakeApp();
      const r = moveUserData({ app, appData: c.appData, now });
      t.ok('どちらも無い: 新しい場所で始める（旧い場所は作らず、ロックにも触れない）', r.action === 'fresh' && r.userData === c.newDir && !fs.existsSync(c.oldDir) && app.state.locks.size === 0 && app.state.calls.every(([, , dir]) => dir === 'Pleiad'));
    }

    // ---- 印が書けなくても移しは成立する（Local State があれば出来上がり）
    {
      const c = setup(); let writes = 0;
      const noWrite = { ...fs, writeFileSync() { writes++; throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
      const r = moveUserData({ app: fakeApp(), appData: c.appData, now, fs: noWrite });
      t.ok('印が書けなくても移した扱い。次の起動は新しい場所を使う', r.action === 'moved' && writes >= 1 && moveUserData({ app: fakeApp(), appData: c.appData, now }).action === 'use-new');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
