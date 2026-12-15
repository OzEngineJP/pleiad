// 起動時の改名と移動前の絶対パス。一時ホームの外に置き場を作らない。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireDataLock } from '../../core/data-lock.mjs';
import * as dataSchema from '../../core/data-schema.mjs';
import { holderPipeName } from '../../core/holder/protocol.mjs';
import { mainLinkPipeName } from '../../core/main-link.mjs';
import { findLegacyPleiadRefs } from '../../core/legacy-names.mjs';
import { inspectFile, listTreeFolder } from '../../core/file-preview.mjs';
import { applyWindowsIdentity, OLD_NAME } from '../../desktop/identity-move.cjs';
import { dataDir, defaultDataDirs, settleDataDir, runtimeCandidates, relocatedPath, OLD_DATA_DIR_NAME,
  MIN_MOVE_SCHEMA, RUNTIME_DIR_NAME, OLD_RUNTIME_DIR_NAME } from '../../core/paths.cjs';

export const name = 'data-dir-move';
export const title = '更新直後は旧版に引き継ぎ、次の起動でデータ置き場を移す';

export default async function (t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'move-'));
  const env = { LOCALAPPDATA: home };
  const [current, old, dev, oldDev] = defaultDataDirs(home);
  const runtime = path.join(home, OLD_RUNTIME_DIR_NAME);
  const settle = options => settleDataDir({ home, env, ...options });
  const candidates = () => runtimeCandidates({ home, env });
  const oldProfile = path.join(home, OLD_NAME);
  const app = {
    setName(value) { this.name = value; }, setPath(key, value) { this[key] = value; },
    getPath: () => home, getVersion: () => '1', requestSingleInstanceLock: () => true, releaseSingleInstanceLock() {},
  };
  try {
    t.ok('新規は新しい置き場を選ぶだけ', settle() === current && !fs.existsSync(current));
    for (const dir of [old, oldDev, runtime, oldProfile]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(oldProfile, 'Local State'), 'key');
    // #1134 の取り込み後は、起動時に受け付ける最低の形式と移動の境界を一致させる。
    t.ok('移動の境界がデータ形式の定義と一致する', MIN_MOVE_SCHEMA <= dataSchema.DATA_SCHEMA
      && (!dataSchema.MIN_SUPPORTED || MIN_MOVE_SCHEMA === dataSchema.MIN_SUPPORTED.dataSchema));
    const schemaFile = path.join(old, 'data-schema.json');
    for (const schema of [undefined, MIN_MOVE_SCHEMA - 1]) {
      if (schema !== undefined) fs.writeFileSync(schemaFile, JSON.stringify({ schema }));
      const dir = settle({ platform: 'win32', probes: [] });
      applyWindowsIdentity({ app, dataDir: dir, home });
      t.ok(`形式${schema ?? '未記録'} は旧版で更新できるように全て旧のまま`, dir === old && fs.existsSync(old)
        && !fs.existsSync(current) && app.userData === oldProfile && candidates()[0] === runtime && fs.existsSync(runtime));
    }
    fs.writeFileSync(schemaFile, JSON.stringify({ schema: MIN_MOVE_SCHEMA }));
    fs.writeFileSync(path.join(oldDev, 'data-schema.json'), JSON.stringify({ schema: dataSchema.DATA_SCHEMA }));
    t.ok('新旧どちらの変数を使っても移さない', settle({ env: { PLEIAD_DATA: current } }) === current
      && settle({ env: { AGENT_HOST_DATA: dev } }) === dev && fs.existsSync(old) && fs.existsSync(oldDev));
    t.ok('解決するだけでは移さない', dataDir({ home, env }) === old && candidates()[0] === runtime);
    const release = acquireDataLock(old);
    try { t.ok('使用中の置き場は動かさない', settle() === old); } finally { release(); }
    for (const pipe of [holderPipeName, mainLinkPipeName]) {
      const server = net.createServer(socket => socket.end());
      server.listen(pipe(old));
      await once(server, 'listening');
      try {
        t.ok(`${pipe.name} が生きている間は同じ鍵・実行場所`, pipe(settle()) === pipe(old) && candidates()[0] === runtime);
      } finally { await new Promise(resolve => server.close(resolve)); }
    }
    applyWindowsIdentity({ app, dataDir: old, home });
    t.ok('Windows で移動を見送ったら鍵の場所も旧のまま', app.userData === oldProfile);
    const rename = fs.renameSync;
    try {
      fs.renameSync = (from, to) => {
        if (from === old) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return rename(from, to);
      };
      t.ok('改名失敗時にコピーしない', settle() === old && !fs.existsSync(current) && fs.existsSync(oldDev));
    } finally { fs.renameSync = rename; }
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(current, 'keep'), 'stray');
    t.ok(`形式${MIN_MOVE_SCHEMA} は次回の起動で移し、開発版と実行場所も切り替わる`, settle() === current && !fs.existsSync(old)
      && fs.existsSync(dev) && !fs.existsSync(oldDev) && candidates()[0] === path.join(home, RUNTIME_DIR_NAME)
      && fs.existsSync(runtime) === (process.platform !== 'win32'));
    t.ok('未完成の移動先を保全', fs.readdirSync(home).some(entry => entry.startsWith(path.basename(current) + '.stray-')
      && fs.existsSync(path.join(home, entry, 'keep'))));
    applyWindowsIdentity({ app, dataDir: current, home });
    t.ok('Windows の鍵も移る', app.name === 'Pleiad' && app.userData === path.join(home, 'Pleiad')
      && fs.readFileSync(path.join(app.userData, 'Local State'), 'utf8') === 'key' && !fs.existsSync(oldProfile));
    fs.mkdirSync(old);
    t.ok('古い版が旧を作り直しても完成した新を優先', settle() === current && fs.existsSync(old));
    const win = { platform: 'win32', home: 'C:/Home' };
    const mac = { platform: 'darwin', home: '/home' };
    const before = 'c:/HOME/' + OLD_DATA_DIR_NAME.toUpperCase();
    t.ok('Windows の大小文字と区切り', relocatedPath(before + '\\uploads/a', 'C:/Home/.pleiad', win) === 'C:\\Home\\.pleiad\\uploads\\a');
    t.ok('mac の開発版も同じ組だけ', relocatedPath('/home/' + OLD_DATA_DIR_NAME + '-dev/a', '/home/.pleiad-dev', mac) === '/home/.pleiad-dev/a'
      && !relocatedPath('/home/' + OLD_DATA_DIR_NAME + '-dev/a', '/home/.pleiad', mac));
    t.ok('別の名前・親・明示した別の場所には読み替えない', !relocatedPath(old + '-other/a', current, { home })
      && !relocatedPath(old + '/../a', current, { home }) && !relocatedPath(old, home, { home }));
    t.ok('指示中の旧パスの名前だけを重複なく知らせる', findLegacyPleiadRefs(`~/${OLD_DATA_DIR_NAME}/a ${old} ${oldDev}`).join()
      === [OLD_DATA_DIR_NAME, OLD_DATA_DIR_NAME + '-dev'].join());
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), home], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PLEIAD_DATA: current, AGENT_HOST_DATA: current }, encoding: 'utf8',
    });
    t.ok('旧パスを開くときにも保護と会話ごとの検査が効く', child.status === 0 && child.stdout.trim() === 'ok', child.stderr);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === os.homedir()
    && path.dirname(os.homedir()) === path.resolve(os.tmpdir()) && path.basename(os.homedir()).startsWith('move-')) {
  const assert = (await import('node:assert/strict')).default;
  const [current, old] = defaultDataDirs();
  const uploadDir = path.join(current, 'uploads');
  const access = { dataDir: current, uploadDir };
  const before = path.join(old, 'uploads', 'a');
  const after = path.join(uploadDir, 'a');
  fs.mkdirSync(uploadDir);
  fs.writeFileSync(after, 'new');
  assert.equal((await inspectFile(before, access)).file, fs.realpathSync.native(after));
  assert.equal((await listTreeFolder(path.dirname(before), { access })).children[0].name, 'a');
  await assert.rejects(inspectFile(before, { ...access, guard() { throw Error('denied'); } }), /denied/);
  await assert.rejects(inspectFile(path.join(old, 'data-schema.json'), access), { code: 'protected-data' });
  fs.mkdirSync(path.dirname(before));
  fs.writeFileSync(before, 'old');
  assert.equal((await inspectFile(before, access)).file, fs.realpathSync.native(before));
  console.log('ok');
}
