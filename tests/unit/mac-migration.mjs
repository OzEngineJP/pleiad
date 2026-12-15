// mac の bundle id 移行の N+1（#134 PR-6 の mac の部分。desktop/mac-migration.cjs）。Electron・実機の鍵束は使わない。
// safeStorage は身代わり（旧い鍵の暗号文は新しい鍵では開けない）、旧い版の子・security は run の身代わり、ファイルは一時のフォルダーの本物。
// 秘密の値（平文）は、ディスクの全ファイルとログのどこにも出ないことも確かめる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { OLD_NAME } = require('../../desktop/identity-move.cjs');
const mig = require('../../desktop/mac-migration.cjs');
const { FLAG } = require('../../desktop/legacy-secrets.cjs');

export const name = 'mac-migration';
export const title = 'mac の N+1: 名前と userData・秘密の書き直し（子・鍵束の直読み・入れ直し・再試行の上限・.bak）・legacy-app の削除・片付け（Caches・Preferences）';

const OLD = 'old:'; const NEW = 'new:';
/** 旧い鍵の暗号文（新しい鍵では開けない）と、新しい鍵の暗号文 */
const oldCipher = plain => Buffer.from(`${OLD}${plain}`).toString('base64');
const fakeSafeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => 'keychain',
  encryptString: text => Buffer.from(`${NEW}${text}`),
  decryptString: buffer => { const text = Buffer.from(buffer).toString(); if (!text.startsWith(NEW)) throw new Error('cannot decrypt'); return text.slice(NEW.length); },
});
const secretFile = (entries, extra = {}) => ({ version: 1, ...extra, entries: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value])) });
const encEntry = data => ({ enc: 'safeStorage', data, at: '2026-01-01T00:00:00.000Z' });
const SECRET_A = JSON.stringify({ token: 'dummy-secret-AAAA-never-on-disk' });
const SECRET_B = JSON.stringify({ token: 'dummy-secret-BBBB-never-on-disk' });
const SECRET_C = JSON.stringify({ token: 'dummy-secret-CCCC-never-on-disk' });
const PLAINS = [SECRET_A, SECRET_B, SECRET_C];

/** v10 の暗号文（Chromium の os_crypt の mac の形）を作る。実機の鍵束の合言葉の代わりに適当な合言葉を使う */
function v10Encrypt(phrase, text) {
  const key = crypto.pbkdf2Sync(phrase, 'saltysalt', 1003, 16, 'sha1');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from('v10', 'latin1'), cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
}

export default async function (t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-migration-'));
  let n = 0;
  const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const exists = file => fs.existsSync(file);
  /** 毎回新しい userData・データ置き場・支え置き場（<appData>/Pleiad）を作る。legacy: 旧い版のコピーを置く */
  const setup = ({ legacy = true } = {}) => {
    const root = path.join(tmp, `case-${n++}`);
    const userData = path.join(root, 'Pleiad'); const dataDir = path.join(root, 'data'); const supportDir = userData;
    fs.mkdirSync(path.join(dataDir, 'remote'), { recursive: true }); fs.mkdirSync(path.join(userData, 'remote-hosts'), { recursive: true });
    const legacyApp = path.join(supportDir, 'legacy-app', 'Pleiad.app');
    if (legacy) {
      fs.mkdirSync(path.join(legacyApp, 'Contents', 'MacOS'), { recursive: true });
      fs.writeFileSync(path.join(legacyApp, 'Contents', 'Info.plist'), '<plist><dict><key>CFBundleExecutable</key><string>Pleiad</string><key>CFBundleIdentifier</key><string>old.example.app</string></dict></plist>');
      fs.writeFileSync(path.join(legacyApp, 'Contents', 'MacOS', 'Pleiad'), '#!/bin/sh\n');
    }
    const write = (rel, value, base = dataDir) => { const file = path.join(base, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file; };
    return { root, userData, dataDir, supportDir, legacyDir: path.join(supportDir, 'legacy-app'), legacyApp, write };
  };
  /** 旧い版の子の身代わり。ok: 平文で答える / refuse: ok:false / timeout / throw: 起こせない */
  const fakeChild = (mode = 'ok', seen = []) => async (command, args, options) => {
    seen.push({ command, args, input: options.input, env: options.env, timeoutMs: options.timeoutMs });
    if (mode === 'timeout') return { timedOut: true, exitCode: null, stdout: '', stderr: '' };
    if (mode === 'start-error') return { startError: 'ENOENT', exitCode: null, stdout: '', stderr: '' };
    if (mode === 'refuse') return { exitCode: 1, stdout: `${JSON.stringify({ ok: false, error: 'legacy secrets are only served to the signed new app' })}\n`, stderr: '' };
    const { items } = JSON.parse(options.input);
    const out = items.map(item => { const text = Buffer.from(item.ciphertext, 'base64').toString(); return text.startsWith(OLD) ? { id: item.id, value: text.slice(OLD.length) } : { id: item.id, error: 'decrypt-failed' }; });
    return { exitCode: 0, stdout: `noise line\n${JSON.stringify({ ok: true, items: out })}\n`, stderr: '' };
  };
  /** 全ファイルの中身に平文が無いか */
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const noPlaintextOnDisk = root => walk(root).every(file => { const text = fs.readFileSync(file, 'utf8'); return PLAINS.every(plain => !text.includes(JSON.parse(plain).token)); });
  const run = async (c, o = {}) => {
    const logs = []; const keychain = [];
    const result = await mig.migrateSecretKeys({
      userData: c.userData, dataDir: c.dataDir, supportDir: c.supportDir, safeStorage: o.safeStorage ?? fakeSafeStorage(), fs: o.fs, now: () => 1700000000000, log: line => logs.push(line),
      run: o.run ?? fakeChild('ok'),
      readKeychainPassword: async () => { keychain.push(1); return o.phrase ?? null; },
      ...(o.remoteHostsDir === undefined ? {} : { remoteHostsDir: o.remoteHostsDir }),
    });
    return { result, logs, keychain: keychain.length };
  };
  // 実際のリンクを作らず、存在する親の実体だけを差し替える。
  const aliasFs = (base, alias, target) => ({
    ...base, realpathSync(file) {
      if (file !== alias) return fs.realpathSync(file);
      if (!target) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.realpathSync(target);
    },
  });
  /** 標準の入れ物: 2 つのファイルに旧い鍵の暗号文 3 つ（1 つは同じ暗号文が両方のファイルに） */
  const standard = c => {
    const a = oldCipher(SECRET_A); const b = oldCipher(SECRET_B); const cc = oldCipher(SECRET_C);
    const mcp = c.write('mcp-secrets.json', secretFile({ 'mcp:a': encEntry(a), 'mcp:b': encEntry(b), 'mcp:plain': { enc: 'plain', data: 'visible', at: 'x' } }));
    const remote = c.write(path.join('remote-hosts', 'secrets.json'), secretFile({ 'host:1': encEntry(cc) }), c.userData);
    return { mcp, remote, a, b, cc };
  };

  try {
    // ---- 秘密の書き直し: 子から平文を受ける（主の道）----
    {
      const c = setup(); const f = standard(c); const seen = [];
      const { result, logs, keychain } = await run(c, { run: fakeChild('ok', seen) });
      t.ok('子の道: rewritten', result.status === 'rewritten' && result.files.sort().join() === 'mcp-secrets.json,remote-hosts/secrets.json' && keychain === 0);
      t.ok('子は legacy-app の旧い版の実行ファイルを --pleiad-legacy-secrets で起こす', seen.length === 1 && seen[0].command === path.join(c.legacyApp, 'Contents', 'MacOS', 'Pleiad') && seen[0].args.join() === FLAG);
      t.ok('子へ渡すのは暗号文だけ（stdin のパイプ）。ELECTRON_RUN_AS_NODE は付けない', JSON.parse(seen[0].input).items.length === 3 && !seen[0].input.includes('never-on-disk') && !('ELECTRON_RUN_AS_NODE' in seen[0].env) && seen[0].timeoutMs > 0);
      const mcp = readJson(f.mcp);
      t.ok('新しい鍵で書き直される（暗号文が替わり、新しい鍵で開ける）・sealedBy が付く', mcp.sealedBy === 'Pleiad' && fakeSafeStorage().decryptString(Buffer.from(mcp.entries['mcp:a'].data, 'base64')) === SECRET_A
        && fakeSafeStorage().decryptString(Buffer.from(mcp.entries['mcp:b'].data, 'base64')) === SECRET_B);
      t.ok('暗号化していない項目・項目の欄（at）は触らない', mcp.entries['mcp:plain'].data === 'visible' && mcp.entries['mcp:a'].at === '2026-01-01T00:00:00.000Z' && mcp.version === 1);
      t.ok('userData の remote-hosts も書き直される', fakeSafeStorage().decryptString(Buffer.from(readJson(f.remote).entries['host:1'].data, 'base64')) === SECRET_C);
      t.ok('元のファイルは .bak に 1 つだけ残る（旧い暗号文のまま）', readJson(`${f.mcp}${mig.BAK_SUFFIX}`).entries['mcp:a'].data === f.a && readJson(`${f.remote}${mig.BAK_SUFFIX}`).sealedBy === undefined);
      t.ok('印: done・rewritten・試行の数', readJson(path.join(c.userData, mig.MARKER_FILE)).done === true && readJson(path.join(c.userData, mig.MARKER_FILE)).outcome === 'rewritten');
      t.ok('legacy-app は書き直しの直後に消える（入口を閉じる）', !exists(c.legacyDir));
      t.ok('平文はディスクにもログにも出ない（.bak・印・一時ファイルを含む全ファイル）', noPlaintextOnDisk(c.root) && logs.every(line => PLAINS.every(plain => !line.includes(JSON.parse(plain).token))));
      t.ok('一時ファイル・ロックのごみが残らない', walk(c.root).every(file => !/\.tmp-/.test(file)));
      // 書いた後は、旧い暗号文は新しい鍵では開けず、新しいのは開ける（表は捨てられている）
      let threw = false; try { result.safeStorage.decryptString(Buffer.from(f.a, 'base64')); } catch { threw = true; }
      t.ok('済んだ後の safeStorage は表を持たない（旧い暗号文は開かない・新しい暗号文は開く）', threw && result.safeStorage.decryptString(Buffer.from(`${NEW}x`)) === 'x' && result.safeStorage.encryptString('y').toString() === `${NEW}y`);
      // 2 回目の起動
      const again = await run(c, { run: fakeChild('refuse') });
      t.ok('2 回目の起動は何もしない（already）', again.result.status === 'already' && again.keychain === 0);
    }

    // ---- 済んだ印の起動では、残っている legacy-app だけを消す ----
    {
      const c = setup();
      fs.writeFileSync(path.join(c.userData, mig.MARKER_FILE), JSON.stringify({ done: true, outcome: 'rewritten' }));
      const { result } = await run(c);
      t.ok('印が done なら legacy-app が残っていても消すだけ', result.status === 'already' && !exists(c.legacyDir));
    }

    // ---- 橋の作業場所（stage/）は、新しい id の最初の起動で消す。印は残す ----
    {
      const stageCase = (marker) => {
        const c = setup();
        const bridgeDir = path.join(c.supportDir, 'bridge'); const stage = path.join(bridgeDir, 'stage');
        fs.mkdirSync(path.join(stage, 'extracted'), { recursive: true }); fs.writeFileSync(path.join(stage, 'update.zip'), 'partial');
        fs.writeFileSync(path.join(bridgeDir, 'bridge-failed.json'), '{}'); fs.writeFileSync(path.join(bridgeDir, 'bridge-admin-guidance.json'), '{}');
        if (marker) fs.writeFileSync(path.join(c.userData, mig.MARKER_FILE), JSON.stringify(marker));
        return { c, bridgeDir, stage };
      };
      const first = stageCase(null);
      const r1 = await run(first.c);
      t.ok('最初の起動（書き直す物が無い）で stage/ を消し、2 つの印は残す', r1.result.status === 'nothing' && !exists(first.stage) && exists(path.join(first.bridgeDir, 'bridge-failed.json')) && exists(path.join(first.bridgeDir, 'bridge-admin-guidance.json')));
      const done = stageCase({ done: true, outcome: 'rewritten' });
      const r2 = await run(done.c);
      t.ok('済んだ印の起動でも、残っている stage/ を消す（印は残す）', r2.result.status === 'already' && !exists(done.stage) && exists(path.join(done.bridgeDir, 'bridge-failed.json')));
      const linked = stageCase({ done: true });
      const alias = linked.c.dataDir;
      linked.c.dataDir = path.join(alias, 'pending', 'data');
      await run(linked.c, { fs: aliasFs(fs, alias, linked.stage) });
      t.ok('移行済みでも未作成の保存先の親が指す stage は残し、無関係な旧版だけ消す',
        exists(path.join(linked.stage, 'update.zip')) && !exists(linked.c.legacyDir));
      const unavailable = stageCase(null); standard(unavailable.c);
      const r3 = await run(unavailable.c, { safeStorage: fakeSafeStorage(false) });
      t.ok('暗号化が使えない起動でも stage/ は消える（zip を残さない）', r3.result.status === 'unavailable' && !exists(unavailable.stage));
    }

    // ---- 暗号化が使えない（Linux の basic_text など）----
    {
      const c = setup(); standard(c);
      const { result } = await run(c, { safeStorage: fakeSafeStorage(false) });
      t.ok('暗号化が使えなければ何もしない・印も付けず legacy-app も消さない', result.status === 'unavailable' && !exists(path.join(c.userData, mig.MARKER_FILE)) && exists(c.legacyDir));
    }

    // ---- 書き直す物が無い ----
    {
      const c = setup();
      const { result } = await run(c);
      t.ok('秘密のファイルが無ければ nothing・印を付けて legacy-app を消す', result.status === 'nothing' && readJson(path.join(c.userData, mig.MARKER_FILE)).done === true && !exists(c.legacyDir));
    }
    {
      const c = setup(); const seen = [];
      c.write('mcp-secrets.json', secretFile({ 'mcp:new': encEntry(Buffer.from(`${NEW}${SECRET_A}`).toString('base64')), 'mcp:plain': { enc: 'plain', data: 'x', at: 'x' } }));
      c.write('voice-secrets.json', secretFile({ 'voice:a': encEntry(oldCipher(SECRET_B)) }, { sealedBy: 'Pleiad' }));
      const { result } = await run(c, { run: fakeChild('ok', seen) });
      t.ok('新しい鍵で開ける暗号文・sealedBy の付いたファイルは送らない（子を起こさない）', result.status === 'nothing' && seen.length === 0);
    }

    // ---- 子へは、まだ新しい鍵で開けない暗号文だけを重複なく送る ----
    {
      const c = setup(); const seen = [];
      const a = oldCipher(SECRET_A);
      c.write('mcp-secrets.json', secretFile({ 'mcp:a': encEntry(a), 'mcp:new': encEntry(Buffer.from(`${NEW}${SECRET_B}`).toString('base64')) }));
      c.write('voice-secrets.json', secretFile({ 'voice:a': encEntry(a) }));
      const { result } = await run(c, { run: fakeChild('ok', seen) });
      t.ok('同じ暗号文は 1 度だけ送り、書き直しは両方のファイルに行く', JSON.parse(seen[0].input).items.length === 1 && result.status === 'rewritten' && result.files.length === 2);
      t.ok('新しい鍵の項目は書き直さない', readJson(path.join(c.dataDir, 'mcp-secrets.json')).entries['mcp:new'].data === Buffer.from(`${NEW}${SECRET_B}`).toString('base64'));
    }

    // ---- 落ちどころ 1: 写しが無い / 子が断った / 起こせない → 旧い鍵束の項目を直接読む ----
    for (const mode of ['absent', 'refuse', 'start-error']) {
      const c = setup({ legacy: mode !== 'absent' }); const f = standard(c);
      const pw = 'dummy-keychain-phrase';
      // 鍵束の道は v10 で開く。暗号文を v10 に作り直す
      const keyed = { a: v10Encrypt(pw, SECRET_A), b: v10Encrypt(pw, SECRET_B), cc: v10Encrypt(pw, SECRET_C) };
      c.write('mcp-secrets.json', secretFile({ 'mcp:a': encEntry(keyed.a), 'mcp:b': encEntry(keyed.b) }));
      c.write(path.join('remote-hosts', 'secrets.json'), secretFile({ 'host:1': encEntry(keyed.cc) }), c.userData);
      const { result, logs, keychain } = await run(c, { run: fakeChild(mode === 'absent' ? 'ok' : mode), phrase: pw });
      t.ok(`鍵束の直読み（子が ${mode}）: rewritten・鍵束を 1 回だけ読む`, result.status === 'rewritten' && keychain === 1 && !exists(c.legacyDir));
      t.ok(`鍵束の直読み（子が ${mode}）: 新しい鍵で書き直され、平文はどこにも出ない`, fakeSafeStorage().decryptString(Buffer.from(readJson(f.mcp).entries['mcp:a'].data, 'base64')) === SECRET_A && noPlaintextOnDisk(c.root) && logs.every(line => !line.includes(pw)));
    }

    // ---- 落ちどころ 2: それも断られた → .bak を残して入れ直し（ファイルは触らない）----
    {
      const c = setup(); const f = standard(c);
      const before = fs.readFileSync(f.mcp, 'utf8');
      const { result, keychain } = await run(c, { run: fakeChild('refuse'), phrase: null });
      t.ok('入れ直し: status relogin・鍵束を試した', result.status === 'relogin' && keychain === 1);
      t.ok('入れ直し: ファイルは触らない（旧い暗号文のまま）・.bak を残す', fs.readFileSync(f.mcp, 'utf8') === before && fs.readFileSync(`${f.mcp}${mig.BAK_SUFFIX}`, 'utf8') === before && exists(`${f.remote}${mig.BAK_SUFFIX}`));
      const marker = readJson(path.join(c.userData, mig.MARKER_FILE));
      t.ok('入れ直し: 印は done・relogin・理由つき（次の起動では何度も試さない）・legacy-app は消す', marker.done === true && marker.outcome === 'relogin' && /child-/.test(marker.reason) && !exists(c.legacyDir));
      t.ok('入れ直し: 次の起動は already', (await run(c)).result.status === 'already');
    }
    {
      const c = setup(); standard(c);
      const { result } = await run(c, { run: fakeChild('ok'), phrase: 'dummy-wrong-phrase' });
      // 子は答えたが、鍵束の道へは行かない（子が ok で 1 件でも開けているため）。開けなかった暗号文が無いので全部 rewritten
      t.ok('子が答えれば鍵束は読まない', result.status === 'rewritten');
    }
    {
      const c = setup(); standard(c);
      // 旧い暗号文が v10 でも旧い鍵のものでもない（壊れている）→ 子が断る・鍵束でも開けない → 入れ直し
      const { result } = await run(c, { run: fakeChild('refuse'), phrase: 'dummy-wrong-phrase' });
      t.ok('鍵束の合言葉が違って開けなければ入れ直し', result.status === 'relogin');
    }

    // ---- 子が時間切れ → 印を付けず次の起動でやり直す（上限まで）----
    {
      const c = setup(); const f = standard(c); const before = fs.readFileSync(f.mcp, 'utf8');
      const first = await run(c, { run: fakeChild('timeout') });
      t.ok('時間切れ: retry・印は done でなく試行 1・legacy-app を残す・鍵束は読まない', first.result.status === 'retry' && first.keychain === 0 && readJson(path.join(c.userData, mig.MARKER_FILE)).done === false
        && readJson(path.join(c.userData, mig.MARKER_FILE)).attempts === 1 && exists(c.legacyDir) && fs.readFileSync(f.mcp, 'utf8') === before);
      const second = await run(c, { run: fakeChild('timeout') });
      t.ok('2 回目も retry（試行 2）', second.result.status === 'retry' && readJson(path.join(c.userData, mig.MARKER_FILE)).attempts === 2);
      const third = await run(c, { run: fakeChild('timeout') });
      t.ok(`${mig.MAX_ATTEMPTS} 回で打ち切り: 入れ直し・legacy-app を消す`, mig.MAX_ATTEMPTS === 3 && third.result.status === 'relogin' && !exists(c.legacyDir) && readJson(path.join(c.userData, mig.MARKER_FILE)).done === true);
      // 途中で子が答えれば済む（再試行の道）
      const d = setup(); standard(d); await run(d, { run: fakeChild('timeout') });
      t.ok('時間切れの次の起動で子が答えれば rewritten', (await run(d, { run: fakeChild('ok') })).result.status === 'rewritten');
    }

    // ---- 書き直しの失敗・壊れたファイル ----
    {
      const c = setup(); const f = standard(c); const before = fs.readFileSync(f.mcp, 'utf8');
      const failing = { ...fs, renameSync(from, to) { if (String(to).endsWith('mcp-secrets.json')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return fs.renameSync(from, to); } };
      const { result, logs } = await run(c, { fs: failing });
      t.ok('書き込み（rename）の失敗: retry・元のファイルは無傷・印は done でない・legacy-app を残す', result.status === 'retry' && fs.readFileSync(f.mcp, 'utf8') === before && readJson(path.join(c.userData, mig.MARKER_FILE)).done === false && exists(c.legacyDir));
      t.ok('失敗の記録は理由の語だけ（秘密を含まない）', logs.some(line => /rewrite failed/.test(line)) && noPlaintextOnDisk(c.root));
      t.ok('失敗したファイルの一時ファイルは残らない', walk(c.root).every(file => !/\.tmp-/.test(file)));
      // 同じ暗号文を持つ書けたほう（remote-hosts）は新しい鍵になる。次の起動では書けなかったほうだけ直る
      t.ok('書けたファイルは先に済み、次の起動で残りが直る', readJson(f.remote).sealedBy === 'Pleiad' && (await run(c)).result.status === 'rewritten' && readJson(f.mcp).sealedBy === 'Pleiad');
    }
    {
      const c = setup();
      c.write('mcp-secrets.json', '{ this is not json');
      const { result } = await run(c);
      t.ok('壊れたファイルだけがあるときは印を付けず retry（上限まで続ける）', result.status === 'retry' && readJson(path.join(c.userData, mig.MARKER_FILE)).done === false);
    }
    {
      const c = setup(); standard(c); c.write('voice-secrets.json', '{ broken');
      const { result } = await run(c);
      t.ok('壊れたファイルがあると、ほかが書けても印は付けない（retry）', result.status === 'retry' && readJson(path.join(c.dataDir, 'mcp-secrets.json')).sealedBy === 'Pleiad');
    }

    // ---- 範囲: remote-hosts を含めない / 空の暗号文・暗号化でない項目 ----
    {
      const c = setup(); const f = standard(c); const before = fs.readFileSync(f.remote, 'utf8');
      const { result, } = await run(c, { remoteHostsDir: false });
      t.ok('remoteHostsDir: false なら userData の remote-hosts は触らない', result.status === 'rewritten' && fs.readFileSync(f.remote, 'utf8') === before);
    }

    // ---- 子の答えの検査: JSON でない平文・足りない項目は表に入れない（開けなかった物が残るので「一部だけ」になる）----
    {
      const c = setup(); const a = oldCipher(SECRET_A); const junk = oldCipher('not json at all');
      c.write('mcp-secrets.json', secretFile({ 'mcp:a': encEntry(a), 'mcp:junk': encEntry(junk) }));
      const { result } = await run(c);
      const file = readJson(path.join(c.dataDir, 'mcp-secrets.json'));
      t.ok('JSON でない平文は書き直さない（旧い暗号文のまま）が、開けた項目は書き直す', result.status === 'partial' && file.entries['mcp:junk'].data === junk && fakeSafeStorage().decryptString(Buffer.from(file.entries['mcp:a'].data, 'base64')) === SECRET_A);
      t.ok('開けない暗号文が残るファイルには sealedBy を付けない', file.sealedBy === undefined);
    }

    // ---- 一部だけ開けたとき: 残りは移行待ちのまま（sealedBy・done・legacy-app の削除をしない）----
    {
      const PW = 'dummy-keychain-phrase';
      /** mcp: a は子が開ける旧い暗号文・b は鍵束の合言葉でだけ開ける v10。remote: 子が開ける暗号文だけ */
      const partialSetup = () => {
        const c = setup(); const bCipher = v10Encrypt(PW, SECRET_B);
        const mcp = c.write('mcp-secrets.json', secretFile({ 'mcp:a': encEntry(oldCipher(SECRET_A)), 'mcp:b': encEntry(bCipher) }));
        const remote = c.write(path.join('remote-hosts', 'secrets.json'), secretFile({ 'host:1': encEntry(oldCipher(SECRET_C)) }), c.userData);
        return { c, mcp, remote, bCipher };
      };
      // 子が一部だけ開け、残りは鍵束の直読みで開ける → 全部済む
      {
        const { c, mcp, remote } = partialSetup();
        const { result, keychain } = await run(c, { run: fakeChild('ok'), phrase: PW });
        const file = readJson(mcp);
        t.ok('子が一部だけ開け、残りを鍵束の直読みで開けられれば、全部移して rewritten（鍵束は 1 回）', result.status === 'rewritten' && keychain === 1 && file.sealedBy === 'Pleiad'
          && fakeSafeStorage().decryptString(Buffer.from(file.entries['mcp:b'].data, 'base64')) === SECRET_B && readJson(remote).sealedBy === 'Pleiad' && result.partial === undefined);
        t.ok('全部移せたので done・legacy-app を消す', readJson(path.join(c.userData, mig.MARKER_FILE)).done === true && !exists(c.legacyDir) && noPlaintextOnDisk(c.root));
      }
      // 子が全部開けたら、鍵束は読まない（子が開けられなかった分だけ直読みする）
      {
        const c = setup(); standard(c);
        t.ok('子が全部開けたら鍵束は読まない', (await run(c, { run: fakeChild('ok'), phrase: PW })).keychain === 0);
      }
      // 直読みでも残る → 開けた分だけ書き直し、残りは移行待ちのまま
      {
        const { c, mcp, remote, bCipher } = partialSetup();
        const first = await run(c, { run: fakeChild('ok'), phrase: 'dummy-wrong-phrase' });
        const file = readJson(mcp); const markerFile = path.join(c.userData, mig.MARKER_FILE);
        t.ok('一部だけ開けて残りが開けないとき: status partial・開けた項目は新しい鍵で書き直す・残りは旧い暗号文のまま', first.result.status === 'partial' && first.keychain === 1
          && fakeSafeStorage().decryptString(Buffer.from(file.entries['mcp:a'].data, 'base64')) === SECRET_A && file.entries['mcp:b'].data === bCipher);
        t.ok('残りがあるファイルには sealedBy を付けない・残りが無いファイルには付ける', file.sealedBy === undefined && readJson(remote).sealedBy === 'Pleiad');
        const marker = readJson(markerFile);
        t.ok('印は done でない・理由 partial・残りの数（2 件中 1 件ではなく暗号文 3 つ中 1 つ）を持つ', marker.done === false && marker.reason === 'partial' && marker.attempts === 1 && marker.partial?.remaining === 1 && marker.partial?.of === 3
          && first.result.partial?.remaining === 1);
        t.ok('legacy-app を消さない（残りを次の起動でやり直せる）・.bak を残す', exists(c.legacyDir) && exists(`${mcp}${mig.BAK_SUFFIX}`) && readJson(`${mcp}${mig.BAK_SUFFIX}`).entries['mcp:a'].data === oldCipher(SECRET_A));
        t.ok('平文はディスクにもログにも出ない', noPlaintextOnDisk(c.root) && first.logs.every(line => PLAINS.every(plain => !line.includes(JSON.parse(plain).token))));
        t.ok('この起動の間は、残りの旧い暗号文にも表で答える（開けた分）', first.result.safeStorage.decryptString(Buffer.from(oldCipher(SECRET_A), 'base64')) === SECRET_A);
        // 次の起動は、残りだけを送る・今度は合言葉が合って済む
        const seen = [];
        const second = await run(c, { run: fakeChild('ok', seen), phrase: PW });
        t.ok('次の起動: 移行待ちの残りだけを子へ送り、鍵束で開けて rewritten・sealedBy・done・legacy-app を消す',
          JSON.parse(seen[0].input).items.length === 1 && second.result.status === 'rewritten' && readJson(mcp).sealedBy === 'Pleiad'
          && fakeSafeStorage().decryptString(Buffer.from(readJson(mcp).entries['mcp:b'].data, 'base64')) === SECRET_B
          && readJson(markerFile).done === true && !exists(c.legacyDir));
      }
      // 開けない残りが続けば、上限で打ち切って入れ直しの案内（一部だけ移せたことは印に残る）
      {
        const { c, mcp } = partialSetup(); const markerFile = path.join(c.userData, mig.MARKER_FILE);
        const first = await run(c, { run: fakeChild('ok'), phrase: null });
        const second = await run(c, { run: fakeChild('ok'), phrase: null });
        t.ok('1・2 回目は partial（試行 1・2）・legacy-app を残す', first.result.status === 'partial' && second.result.status === 'partial' && readJson(markerFile).attempts === 2 && exists(c.legacyDir) && readJson(markerFile).done === false);
        const third = await run(c, { run: fakeChild('ok'), phrase: null });
        const marker = readJson(markerFile);
        t.ok(`${mig.MAX_ATTEMPTS} 回で打ち切り: 入れ直し・一部だけ移せたことと残りの数を印に残す・legacy-app を消す・開けない暗号文は .bak と元のファイルに残る`,
          third.result.status === 'relogin' && marker.done === true && marker.outcome === 'relogin' && marker.reason === 'partial' && marker.partial?.remaining === 1 && third.result.partial?.remaining === 1
          && !exists(c.legacyDir) && readJson(mcp).sealedBy === undefined && exists(`${mcp}${mig.BAK_SUFFIX}`));
      }
    }

    // ---- 包んだ safeStorage ----
    {
      const real = fakeSafeStorage(); const table = new Map([[oldCipher(SECRET_A), SECRET_A]]);
      const wrapped = mig.createMigratingSafeStorage(real, table);
      t.ok('包んだ safeStorage: 表にある旧い暗号文は表の平文・新しい暗号文は新しい鍵で開く・書くのは常に新しい鍵', wrapped.decryptString(Buffer.from(`${OLD}${SECRET_A}`)) === SECRET_A
        && wrapped.decryptString(Buffer.from(`${NEW}z`)) === 'z' && wrapped.encryptString('k').toString() === `${NEW}k` && wrapped.isEncryptionAvailable() === true);
      wrapped.clear();
      let threw = false; try { wrapped.decryptString(Buffer.from(`${OLD}${SECRET_A}`)); } catch { threw = true; }
      t.ok('clear した後は旧い暗号文を開かない', threw);
    }

    // ---- 旧い鍵束の直読み ----
    {
      const calls = [];
      const password = await mig.readOldKeychainPassword({ platform: 'darwin', run: async (command, args, options) => { calls.push({ command, args, options }); return { exitCode: 0, stdout: 'pw-1\n' }; } });
      t.ok('security find-generic-password -w -s "agent-host Safe Storage" を 1 回（読むだけ。削除はしない）', password === 'pw-1' && calls.length === 1 && calls[0].command === '/usr/bin/security'
        && calls[0].args.join(' ') === 'find-generic-password -w -s agent-host Safe Storage' && calls[0].args.every(a => !/delete/.test(a)) && mig.OLD_KEYCHAIN_SERVICE === 'agent-host Safe Storage'); // legacy-name-ok
      t.ok('鍵束の確認の窓を待てる時間がある', calls[0].options.timeoutMs >= 60 * 1000);
      t.ok('拒否（終了コード非 0）・時間切れ・起動失敗・空は null', await mig.readOldKeychainPassword({ platform: 'darwin', run: async () => ({ exitCode: 44, stdout: '' }) }) === null
        && await mig.readOldKeychainPassword({ platform: 'darwin', run: async () => ({ timedOut: true, exitCode: null, stdout: '' }) }) === null
        && await mig.readOldKeychainPassword({ platform: 'darwin', run: async () => ({ startError: 'ENOENT', stdout: '' }) }) === null
        && await mig.readOldKeychainPassword({ platform: 'darwin', run: async () => ({ exitCode: 0, stdout: '\n' }) }) === null);
      t.ok('mac 以外では読まない', await mig.readOldKeychainPassword({ platform: 'win32', run: async () => { throw new Error('must not run'); } }) === null);
      // 暗号文の形（v10・PBKDF2・AES-128-CBC）
      t.ok('v10 の暗号文を合言葉から開ける', mig.decryptWithKeychainPassword('pw', v10Encrypt('pw', SECRET_A)) === SECRET_A);
      let bad = 0;
      for (const cipher of [Buffer.from('plain-no-prefix-0123456789').toString('base64'), v10Encrypt('other', SECRET_A)]) { try { const v = mig.decryptWithKeychainPassword('pw', cipher); if (v === SECRET_A) bad += 1; } catch { /* 開けない */ }
      }
      t.ok('v10 でない暗号文・違う合言葉では平文が出ない', bad === 0);
    }

    for (const location of ['stage', 'legacy', 'parent', 'same']) {
      const c = setup();
      const stage = path.join(c.supportDir, 'bridge', 'stage');
      const staged = c.write('keep', 'stage', stage);
      const legacy = c.write('keep', 'legacy', c.legacyDir);
      c.dataDir = { parent: c.supportDir, same: stage, stage: path.join(stage, 'data'), legacy: path.join(c.legacyDir, 'data') }[location];
      const file = c.write('mcp-secrets.json', secretFile({ a: encEntry(oldCipher(SECRET_A)) }), c.dataDir);
      const first = await run(c);
      const second = await run(c);
      t.ok(`保存先と重なる物だけ残し、暗号文を移して次回も保つ（${location}）`,
        first.result.status === 'rewritten' && second.result.status === 'already' && exists(file)
        && readJson(file).sealedBy === mig.SEALED_BY && exists(staged) === (location !== 'legacy')
        && exists(legacy) === (location === 'parent' || location === 'legacy'));
    }
    for (const kind of ['child', 'parent', 'alias', 'unknown']) {
      const c = setup();
      const caches = path.join(c.root, 'Library', 'Caches');
      const old = path.join(caches, mig.OLD_BUNDLE_ID);
      const keep = c.write('keep', 'cache', old);
      const sibling = c.write('remove', 'cache', old + '.ShipIt');
      const dataDir = kind === 'parent' ? caches : path.join(kind === 'child' ? old : c.dataDir, 'pending', 'data');
      const io = kind === 'alias' || kind === 'unknown' ? aliasFs(fs, c.dataDir, kind === 'alias' ? old : null) : fs;
      await mig.cleanupOldIdentity({ userData: c.userData, dataDir, home: c.root, platform: 'darwin', fs: io });
      t.ok(`旧キャッシュの削除は指定先と重ならない物だけ（${kind}）`,
        exists(keep) && exists(sibling) === (kind === 'parent' || kind === 'unknown'));
    }
    // ---- 名前と userData（applyMacIdentity）----
    {
      const exec = '/Applications/Pleiad.app/Contents/MacOS/Pleiad';
      const plist = id => `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`;
      const idFs = id => ({ ...fs, readFileSync: (file, ...rest) => (String(file).endsWith('Info.plist') ? plist(id) : fs.readFileSync(file, ...rest)) });
      const fakeApp = (held = [], packaged = true) => {
        const state = { userData: null, locks: new Set(held), mine: null, names: [] };
        return { state, isPackaged: packaged, getVersion: () => '9.9.9', setName: value => state.names.push(value), getPath: () => state.appData,
          setPath(kind, value) { state.userData = value; },
          requestSingleInstanceLock() { if (state.locks.has(state.userData)) return false; state.locks.add(state.userData); state.mine = state.userData; return true; },
          releaseSingleInstanceLock() { state.locks.delete(state.mine); state.mine = null; } };
      };
      const caseDir = () => { const appData = path.join(tmp, `identity-${n++}`); fs.mkdirSync(path.join(appData, OLD_NAME), { recursive: true }); fs.writeFileSync(path.join(appData, OLD_NAME, 'Local State'), 'OLD'); return appData; };
      const base = { pkg: {}, argv: ['Pleiad'], execPath: exec, platform: 'darwin', now: () => 1700000000000, version: '9.9.9' };
      const NEW_ID = 'dev.pleiad.desktop';
      let app = fakeApp(); let appData = caseDir();
      t.ok('配布版の新しい id: 名前を Pleiad にし、userData を旧フォルダーから Pleiad へ移す', (() => {
        const result = mig.applyMacIdentity({ ...base, app, appData: () => appData, fs: idFs(NEW_ID) });
        return result?.quit === false && app.state.names.join() === 'Pleiad' && result.action === 'moved' && path.basename(result.userData) === 'Pleiad' && fs.readFileSync(path.join(appData, 'Pleiad', 'Local State'), 'utf8') === 'OLD' && !fs.existsSync(path.join(appData, OLD_NAME));
      })());
      t.ok('データ置き場（~/.pleiad）は動かさない（userData だけ）', !mig.DATA_SECRET_FILES.some(name => name.includes('Pleiad/')));
      for (const parent of ['custom', OLD_NAME, 'Pleiad']) {
        app = fakeApp(); appData = caseDir();
        const explicitData = path.join(appData, parent, 'data');
        fs.mkdirSync(explicitData, { recursive: true });
        const marker = path.join(explicitData, 'marker');
        fs.writeFileSync(marker, 'keep');
        const result = mig.applyMacIdentity({ ...base, app, appData, explicitData, fs: idFs(NEW_ID) });
        t.ok(`保存先を指定しても名前と旧設定を引き継ぎ、指定先を動かさない（${parent}）`,
          result?.quit === false && app.state.names.join() === 'Pleiad' && exists(marker)
          && fs.readFileSync(path.join(result.userData, 'Local State'), 'utf8') === 'OLD'
          && (parent !== 'custom' || result.action === 'moved'));
      }
      app = fakeApp(); appData = caseDir();
      {
        const root = caseDir();
        const alias = path.join(root, 'alias');
        fs.mkdirSync(alias);
        const old = path.join(root, OLD_NAME);
        const result = mig.applyMacIdentity({ ...base, app: fakeApp(), appData: root,
          explicitData: path.join(alias, 'pending', 'data'), fs: aliasFs(idFs(NEW_ID), alias, old) });
        t.ok('未作成の保存先の親が旧設定を指すときは旧設定を改名しない',
          result.userData === old && exists(path.join(old, 'Local State')));
      }
      const noop = overrides => mig.applyMacIdentity({ ...base, app, appData: () => appData, fs: idFs(NEW_ID), ...overrides });
      t.ok('mac 以外は何もしない', noop({ platform: 'win32' }) === null && app.state.names.length === 0);
      app = fakeApp([], false);
      t.ok('開発（配布でない）の起動は何もしない', mig.applyMacIdentity({ ...base, app, appData: () => appData, fs: idFs(NEW_ID) }) === null && app.state.names.length === 0);
      app = fakeApp();
      t.ok('旧い id の版は何もしない（N までは agent-host のまま）', noop({ fs: idFs('jp.ply.desktop') }) === null && app.state.names.length === 0); // legacy-name-ok
      t.ok('通し試験のビルド（pkg.migtest）は本物のデータへ触れない', noop({ pkg: { migtest: true } }) === null && app.state.names.length === 0 && fs.existsSync(path.join(appData, OLD_NAME)));
      t.ok('--pleiad-legacy-secrets の子は名前も userData も替えない（旧い鍵のまま復号する）', noop({ argv: ['Pleiad', FLAG] }) === null && app.state.names.length === 0 && fs.existsSync(path.join(appData, OLD_NAME)));
      app = fakeApp([path.join(appData, OLD_NAME)]);
      const alive = mig.applyMacIdentity({ ...base, app, appData: () => appData, fs: idFs(NEW_ID) });
      t.ok('旧い版が動いている間は移さず quit（旧い版に second-instance が届く）', alive.quit === true && alive.action === 'old-alive' && fs.existsSync(path.join(appData, OLD_NAME, 'Local State')));
    }

    // ---- 片付け（§1.5）----
    {
      const home = path.join(tmp, `home-${n++}`); const userData = path.join(tmp, `cleanup-userdata-${n++}`); fs.mkdirSync(userData, { recursive: true });
      const lib = (...p) => path.join(home, 'Library', ...p);
      const mk = (file, content = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
      mk(lib('Caches', 'jp.ply.desktop.ShipIt', 'a')); mk(lib('Caches', 'jp.ply.desktop', 'b')); mk(lib('Caches', 'agent-host-updater', 'c')); mk(lib('Preferences', 'jp.ply.desktop.plist')); // legacy-name-ok
      mk(lib('Caches', 'dev.pleiad.desktop', 'keep')); mk(lib('Preferences', 'dev.pleiad.desktop.plist')); mk(lib('Caches', 'Pleiad-updater', 'keep'));
      const runCalls = [];
      const runSpy = async (command, args) => { runCalls.push([command, ...args].join(' ')); return { exitCode: 0, stdout: '' }; };
      const base = { userData, home, run: runSpy, platform: 'darwin', currentUpdaterCache: 'Pleiad-updater', now: () => 1700000000000, log: () => {} };
      const cleanup = await mig.cleanupOldIdentity(base);
      t.ok('旧い id の Caches・ShipIt・Preferences・旧い更新の保存先を消す', cleanup.ran && cleanup.removed.sort().join() === 'agent-host-updater,jp.ply.desktop,jp.ply.desktop.ShipIt,jp.ply.desktop.plist' // legacy-name-ok
        && !fs.existsSync(lib('Caches', 'jp.ply.desktop')) && !fs.existsSync(lib('Caches', 'jp.ply.desktop.ShipIt')) && !fs.existsSync(lib('Preferences', 'jp.ply.desktop.plist')) && !fs.existsSync(lib('Caches', 'agent-host-updater'))); // legacy-name-ok
      t.ok('新しい id の Caches・Preferences・今の更新の保存先は消さない', fs.existsSync(lib('Caches', 'dev.pleiad.desktop', 'keep')) && fs.existsSync(lib('Preferences', 'dev.pleiad.desktop.plist')) && fs.existsSync(lib('Caches', 'Pleiad-updater', 'keep')));
      t.ok('tccutil を呼ばない（旧い app は片付けの時には無く、reset は必ず失敗する。run の身代わりは一度も呼ばれない）', runCalls.length === 0 && !('tcc' in cleanup) && !('tcc' in readJson(path.join(userData, mig.CLEANUP_MARKER_FILE))));
      t.ok('印: 2 回目は何もしない（ran: false・tccutil も呼ばない）', readJson(path.join(userData, mig.CLEANUP_MARKER_FILE)).done === true && (await mig.cleanupOldIdentity({ ...base, run: async () => { throw new Error('must not run'); } })).ran === false);
      t.ok('案内は片付けが走った起動だけ', mig.shouldGuideRegrant(cleanup) === true && mig.shouldGuideRegrant({ ran: false }) === false && mig.shouldGuideRegrant(null) === false);
      t.ok('案内で開く画面は画面収録・アクセシビリティ・マイクの設定', mig.PERMISSION_PANES.length === 3 && mig.PERMISSION_PANES[0].endsWith('Privacy_ScreenCapture') && mig.PERMISSION_PANES.every(url => url.startsWith('x-apple.systempreferences:')));
    }
    {
      // 今の更新の保存先が旧い名前のままなら消さない・消せない物があっても止まらない
      const home = path.join(tmp, `home-${n++}`); const userData = path.join(tmp, `cleanup-userdata-${n++}`); fs.mkdirSync(userData, { recursive: true });
      fs.mkdirSync(path.join(home, 'Library', 'Caches', 'agent-host-updater'), { recursive: true }); // legacy-name-ok
      fs.mkdirSync(path.join(home, 'Library', 'Caches', 'jp.ply.desktop'), { recursive: true }); // legacy-name-ok
      const logs = [];
      const failingFs = { ...fs, rmSync(target, options) { if (String(target).endsWith('jp.ply.desktop')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return fs.rmSync(target, options); } }; // legacy-name-ok
      const result = await mig.cleanupOldIdentity({ userData, home, fs: failingFs, platform: 'darwin', currentUpdaterCache: 'agent-host-updater', log: line => logs.push(line), // legacy-name-ok
        run: async () => { throw new Error('must not run'); } });
      t.ok('今の更新の保存先が旧い名前のままなら残す', fs.existsSync(path.join(home, 'Library', 'Caches', 'agent-host-updater')) && !result.removed.includes('agent-host-updater')); // legacy-name-ok
      t.ok('消せない物は無視して最後まで進み、印を付ける', result.ran && logs.some(line => /cleanup failed/.test(line)) && readJson(path.join(userData, mig.CLEANUP_MARKER_FILE)).done === true);
      const other = await mig.cleanupOldIdentity({ userData: path.join(tmp, 'nowhere'), home, platform: 'win32', run: async () => { throw new Error('must not run'); } });
      t.ok('mac 以外では何もしない', other.ran === false && other.removed.length === 0);
    }
    {
      const feed = path.join(tmp, `feed-${n++}.yml`);
      fs.writeFileSync(feed, 'provider: github\nupdaterCacheDirName: custom-updater\n');
      t.ok('更新の保存先の名前は app-update.yml の updaterCacheDirName', mig.updaterCacheDirName({ feedFile: feed, appName: 'Pleiad' }) === 'custom-updater');
      fs.writeFileSync(feed, 'provider: github\nupdaterCacheDirName: ../escape\n');
      t.ok('不正な名前・無いファイルは「<アプリ名>-updater」', mig.updaterCacheDirName({ feedFile: feed, appName: 'Pleiad' }) === 'Pleiad-updater' && mig.updaterCacheDirName({ feedFile: path.join(tmp, 'absent.yml'), appName: 'Pleiad' }) === 'Pleiad-updater');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
