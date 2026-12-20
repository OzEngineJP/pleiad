// 設定の保存と使用量の再取得は独立。偽の agy の使用量（/usage）をゲートで止め、保存の返事が使用量より先に返ることを順番で確かめる。実サービスは呼ばない。
// 実時間（経過ミリ秒）では判定しない。ゲートが閉じている間は /usage が返らないので、「保存の返事の時点で使用量のイベントが無い」は必ず成り立つ。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-delegation-routing-settings';
export const title = '委譲の設定保存は使用量を待たず、必要なときだけ裏で取り直す';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-routing-settings-'));
  await fs.writeFile(path.join(scratch, 'prefs.json'), JSON.stringify({ delegationRouting: { enabled: false } }));
  const gate = path.join(scratch, 'usage.gate');
  const usageLog = path.join(scratch, 'usage.log');
  const server = await startServer({ dataDir: scratch, env: {
    PLEIAD_BACKENDS: 'fake,antigravity', PLEIAD_AGY_BIN: `node "${path.join(ROOT, 'tests/lib/fake-agy.mjs')}"`,
    FAKE_AGY_EXTRA_MODELS: 'gemini-4-neon-high,claude-opus-5-5-high,gemini-3.8-flash-high,gemini-3.8-pro-high',
    FAKE_AGY_USAGE_GATE: gate, FAKE_AGY_USAGE_LOG: usageLog, PLEIAD_ROUTING_USAGE: 'on',
  } });
  const c = await open({ port: server.port, token: server.token });
  const usageEvent = e => e.type === 'delegationRoutingChanged' && e.change === 'usage';
  // 偽の agy の /usage が呼ばれた回数（呼ばれるたびに印のファイルへ 1 行足す）
  const usageCalls = async () => (await fs.readFile(usageLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  const calledUsage = async () => { for (let i = 0; i < 1000 && !await usageCalls(); i++) await sleep(20); return usageCalls(); };
  try {
    // ゲートが閉じたまま ON にする。使用量の取得は偽の agy の /usage で止まっている（呼ばれたことを印で確かめてから判定する）
    const before = c.mark();
    const on = await c.cmd('setDelegationRouting', { settings: { enabled: true } });
    t.ok('ON の保存は使用量の取得完了を待たない', on.settings.enabled && await calledUsage() >= 1 && !c.since(before).some(usageEvent));

    // 取得が止まったまま候補を増やす。保存の返事は取得を待たず、取得が終わった後にもう 1 回取り直す
    const changed = await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-3.8-flash-high', 'antigravity:gemini-3.8-pro-high'] } } });
    t.ok('候補を増やした保存も使用量を待たない', changed.settings.tiers.t1.includes('antigravity:gemini-3.8-pro-high') && !c.since(before).some(usageEvent));

    // ゲートを開ける。止まっていた取得と、候補を増やした分の取り直しで、使用量のイベントが 2 回届く
    await fs.writeFile(gate, '');
    await c.waitFor(e => usageEvent(e) && c.since(before).filter(usageEvent).length >= 2, { from: before, ms: 10000 });

    // 取り直さない保存。取り直しは保存の返事より前に始まるので、返事の後に少し待って、イベントが無いことを確かめる
    const afterRefresh = c.mark();
    await c.cmd('setDelegationRouting', { settings: { judgeByKind: { trivial: 'none' } } });
    await sleep(250);
    t.ok('自動選択だけの変更は使用量を取り直さない', !c.since(afterRefresh).some(usageEvent));

    await c.cmd('setDelegationRouting', { settings: { avoidPercent: 79 } });
    await c.cmd('setDelegationRouting', { settings: { tiers: { t1: ['antigravity:gemini-3.8-flash-high'] } } });
    await sleep(250);
    t.ok('使用量の方針の変更と候補の削除は取り直さない', !c.since(afterRefresh).some(usageEvent));
  } finally {
    c.close(); await server.stop(); await fs.rm(scratch, { recursive: true, force: true });
  }
}
