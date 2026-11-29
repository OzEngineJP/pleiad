import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createCpuProfiler } from '../../core/cpu-profile.mjs';

export const name = 'app-cpu-profile';
export const title = 'ホストの CPU プロファイルの採取・イベントループ停止・保存上限';

async function waitForResult(profiler, id) {
  for (let i = 0; i < 200; i++) {
    const result = profiler.get(id);
    if (result.state !== 'running') return result;
    await delay(25);
  }
  throw new Error('CPU profile did not finish');
}

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-cpu-profile-'));
  const directory = path.join(dataDir, 'diagnostics', 'cpu-profiles');
  const db = new DatabaseSync(':memory:');
  try {
    const profiler = createCpuProfiler(dataDir);
    const first = profiler.start(1);
    t.ok('採取中は同時に 2 本目を始められない', first.state === 'running' && profiler.start(1) === null);
    await delay(100);
    const marker = 'PRIVATE_CONVERSATION_TEXT_AND_SETTINGS';
    // Dynamic script names and source URLs can contain payloads.
    const block = new Function('db', 'now', `
      return function ${marker}() {
        const until = now() + 600;
        db.exec("WITH RECURSIVE n(a) AS (VALUES(0) UNION ALL SELECT a+1 FROM n WHERE a<50000) SELECT '${marker}', sum(a) FROM n");
        while (now() < until) db.exec("SELECT '${marker}'");
      }
      //# sourceURL=data:text/javascript,${marker}
    `)(db, performance.now.bind(performance));
    block();
    const result = await waitForResult(profiler, first.profileId);
    t.ok('1 秒で .cpuprofile と要約が保存される', result.state === 'completed' && result.summary.durationMs >= 990, JSON.stringify(result));
    const content = await fs.readFile(result.path, 'utf8');
    const profile = JSON.parse(content);
    t.ok('V8 のスタックとサンプル時刻を保存する', profile.nodes.length > 0 && profile.samples.length > 0 && profile.samples.length === profile.timeDeltas.length);
    t.ok('停止の観測時刻と長さが入る', result.summary.stalls.some(({ at, ms }) => Number.isFinite(Date.parse(at)) && ms >= 500));
    t.ok('自己時間の上位 10 件を返す', result.summary.topSelf.length > 0 && result.summary.topSelf.length <= 10, JSON.stringify(result.summary));
    t.ok('本文や設定値の目印は要約と保存ファイルに入らない', !JSON.stringify(result).includes(marker) && !content.includes(marker));

    await fs.writeFile(path.join(directory, 'manual.cpuprofile'), 'keep');
    for (let i = 0; i < 3; i++) {
      const next = await waitForResult(profiler, profiler.start(1).profileId);
      t.ok(`順に採取した ${i + 2} 本目も保存できる`, next.state === 'completed');
    }
    const files = await fs.readdir(directory);
    t.ok('操作で保存した最新 3 本だけ残す', files.filter((filename) => filename.startsWith('cpu-')).length === 3
      && !files.includes(path.basename(result.path)) && files.includes('manual.cpuprofile'));
  } finally {
    db.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
