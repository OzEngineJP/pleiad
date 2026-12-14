// 設定 › コンピューターの操作（docs/specs/desktop.md「設定と会話のデータ」）。
// prefs の検査と既定・store の remember・hostCapabilities.computerUse の判定・setPref をサーバー越しに確かめる。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { computerAppRow, computerUsePrefs, validComputerUse, COMPUTER_APP_LIMIT } from '../../web/computer-prefs.mjs';
import { computerUseCapability } from '../../core/computer-use-capability.mjs';
import { appLocation } from '../../web/computer-settings.mjs';

export const name = 'computer-settings';
export const title = 'computer use の設定: 検査・既定・store・setPref';

const NOTEPAD = { id: 'exe:c:/windows/system32/notepad.exe', name: 'メモ帳', kind: 'exe', path: 'C:\\Windows\\System32\\notepad.exe', at: '2026-10-01T09:00:00.000Z' };
const CALC = { id: 'aumid:Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', name: '電卓', kind: 'aumid', at: '2026-10-01T09:05:00.000Z' };

const storeScript = `
const store = await import(process.env.STORE_URL);
const out = {};
await store.rememberComputerApp({ id: 'exe:c:/a.exe', name: 'A', kind: 'exe', path: 'C:\\\\a.exe' });
await store.rememberComputerApp({ id: 'aumid:B!App', name: 'B', kind: 'aumid' });
const again = await store.rememberComputerApp({ id: 'exe:c:/a.exe', name: 'A2', kind: 'exe', path: 'C:\\\\a.exe' });
out.rows = again.computerUse.alwaysAllowed.map(r => [r.id, r.name]);
out.bad = (await store.rememberComputerApp({ id: 'exe:c:/z.exe', name: '', kind: 'exe' })).computerUse.alwaysAllowed.length;
console.log(JSON.stringify(out));
`;

export default async function (t) {
  // ---- 既定と検査 ----
  t.ok('prefs が無いときの既定（オン・すべて許可はオフ・未説明・空）', JSON.stringify(computerUsePrefs({})) === JSON.stringify({ enabled: true, allowAllApps: false, introduced: false, alwaysAllowed: [] }));
  t.ok('壊れた行・重複・型違いの項目は読むときに捨てる',
    computerUsePrefs({ computerUse: { enabled: 'no', allowAllApps: true, alwaysAllowed: [NOTEPAD, { ...NOTEPAD, name: 'dup' }, { id: 'exe:x', name: '', kind: 'exe' }, { id: 'exe:y', name: 'y', kind: 'aumid' }, 5] } }).alwaysAllowed.length === 1
    && computerUsePrefs({ computerUse: { enabled: 'no' } }).enabled === true);
  t.ok('行は id の接頭辞と kind が一致し、at は日時でなければならない',
    computerAppRow(NOTEPAD)?.path === NOTEPAD.path && !computerAppRow({ ...NOTEPAD, kind: 'aumid' }) && !computerAppRow({ ...NOTEPAD, at: 'yesterday' }) && !computerAppRow({ ...NOTEPAD, id: 'exe:' }) && !computerAppRow({ ...NOTEPAD, path: 3 }));
  t.ok('行の所在はパス、無ければ接頭辞を除いた id（AUMID）', appLocation(NOTEPAD) === NOTEPAD.path && appLocation(CALC) === 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App');
  const current = { enabled: true, allowAllApps: false, introduced: true, alwaysAllowed: [] };
  t.ok('setPref の値は形を検査し、渡さなかった項目は保存済みの値を残す',
    validComputerUse({ enabled: false }, current).introduced === true
    && validComputerUse({ allowAllApps: true, alwaysAllowed: [NOTEPAD, CALC], extra: 1 }, current).alwaysAllowed.length === 2
    && !('extra' in validComputerUse({ allowAllApps: true, extra: 1 }, current)));
  t.ok('型違い・配列でない・上限超え・壊れた行は断る',
    validComputerUse({ enabled: 'true' }, current) === null && validComputerUse([], current) === null && validComputerUse(null, current) === null
    && validComputerUse({ alwaysAllowed: 'x' }, current) === null && validComputerUse({ alwaysAllowed: [{ id: 'x' }] }, current) === null
    && validComputerUse({ alwaysAllowed: Array.from({ length: COMPUTER_APP_LIMIT + 1 }, (_, i) => ({ ...NOTEPAD, id: `exe:c:/${i}.exe` })) }, current) === null);

  // ---- hostCapabilities.computerUse ----
  const cap = computerUseCapability;
  t.ok('使えない理由: Electron でない → desktop / Windows・macOS でない → platform / main が読めない → native',
    cap({ hasParentPort: false, platform: 'win32' }).reason === 'desktop' && cap({ hasParentPort: true, platform: 'linux' }).reason === 'platform'
    && cap({ hasParentPort: true, platform: 'win32', ready: { supported: false, reason: 'native' } }).reason === 'native'
    && cap({ hasParentPort: true, platform: 'win32', ready: { supported: false } }).reason === 'native');
  t.ok('Windows の Electron では使える（computer-ready の前も後も）',
    cap({ hasParentPort: true, platform: 'win32' }).supported === true && cap({ hasParentPort: true, platform: 'win32', ready: { supported: true } }).supported === true);

  // ---- store ----
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-computer-prefs-'));
  try {
    const stdout = await new Promise((res, rej) => execFile(process.execPath, ['--input-type=module', '-e', storeScript], {
      env: { ...process.env, AGENT_HOST_DATA: dir, STORE_URL: pathToFileURL(path.join(ROOT, 'core', 'store.mjs')).href },
    }, (err, out, errOut) => err ? rej(new Error(`${err.message}\n${errOut}`)) : res(out)));
    const r = JSON.parse(stdout.trim().split(/\r?\n/).pop());
    t.ok('rememberComputerApp: 追加・同じ id は新しくする・形が違えば足さない', JSON.stringify(r.rows) === JSON.stringify([['aumid:B!App', 'B'], ['exe:c:/a.exe', 'A2']]) && r.bad === 2, JSON.stringify(r));
    const saved = JSON.parse(await fs.readFile(path.join(dir, 'prefs.json'), 'utf8'));
    t.ok('prefs.json に computerUse が残る', saved.computerUse?.alwaysAllowed?.length === 2);
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }

  // ---- サーバー越し ----
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-computer-e-'));
  const server = await startServer({ dataDir: path.join(scratch, 'data'), env: { PLEIAD_BACKENDS: 'fake' }, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token });
  try {
    const caps = await c.cmd('hostCapabilities');
    t.ok('hostCapabilities.computerUse: Electron でない起動は desktop で使えない', caps.computerUse?.supported === false && caps.computerUse.reason === 'desktop', JSON.stringify(caps));
    const from = c.mark();
    const saved = await c.cmd('setPref', { key: 'computerUse', value: { enabled: true, allowAllApps: true, alwaysAllowed: [NOTEPAD], extra: 1 } });
    const event = await c.waitFor(e => e.type === 'prefs' && e.prefs?.computerUse?.allowAllApps === true, { from, ms: 5000 });
    t.ok('setPref computerUse は検査して保存し、prefs を全画面へ流す（知らない項目は保存しない）',
      saved.computerUse.allowAllApps === true && saved.computerUse.alwaysAllowed[0].id === NOTEPAD.id && !('extra' in saved.computerUse) && event.prefs.computerUse.introduced === false);
    const mark = c.mark();
    await c.cmd('setPref', { key: 'computerUse', value: { allowAllApps: true } });
    await new Promise(r => setTimeout(r, 200));
    t.ok('変わらない値は流し直さない', !c.events.slice(mark).some(e => e.type === 'prefs'));
    let refused = null;
    try { await c.cmd('setPref', { key: 'computerUse', value: { enabled: 'yes' } }); } catch (e) { refused = e; }
    t.ok('形が違う値は断り、保存済みを変えない', refused && (await c.cmd('prefs'))?.computerUse?.enabled === true, String(refused?.message));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
