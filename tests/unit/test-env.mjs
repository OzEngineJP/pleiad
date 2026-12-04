// 再発防止: パッケージ版 Pleiad の会話のシェルから npm test を走らせたとき（AGENT_HOST_DATA / PLEIAD_DATA に本物の既定置き場が引き継がれている）、
// tests/lib/test-env.mjs が一時ディレクトリへ切り替え、PLEIAD_DATA も同期すること。
// 確かめるときも本物は開かない: 子プロセスは USERPROFILE / HOME を偽の家へ向け、その中の .agent-host を本物の代わりにする。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../lib/server.mjs';

export const name = 'test-env';
export const title = 'test-env: 本物の既定置き場が引き継がれても一時ディレクトリへ切り替え、AGENT_HOST_DATA と PLEIAD_DATA を同期する';

const testEnvUrl = pathToFileURL(path.join(ROOT, 'tests', 'lib', 'test-env.mjs')).href;
const storeUrl = pathToFileURL(path.join(ROOT, 'core', 'store.mjs')).href;

const samePath = (a, b) => !!a && !!b && (process.platform === 'win32'
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b));

/** 偽の家で tests/lib/test-env.mjs を読み込んだ結果を JSON で返す（最後に作った一時ディレクトリは自分で片付ける） */
function probeTestEnv(fakeHome, extraEnv = {}, { touchStore = false } = {}) {
  const env = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome, AGENT_HOST_LOCALE: 'ja' };
  delete env.AGENT_HOST_DATA;
  delete env.PLEIAD_DATA;
  delete env.PLEIAD_TEST_GUARD_HOME;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const script = [
    `const mod = await import(${JSON.stringify(testEnvUrl)});`,
    touchStore ? `const store = await import(${JSON.stringify(storeUrl)}); await store.setMeta('probe', { title: 'ok' });` : '',
    `const out = {`,
    `  testDataDir: mod.testDataDir,`,
    `  testDataOwned: mod.testDataOwned,`,
    `  agentHostData: process.env.AGENT_HOST_DATA,`,
    `  pleiadData: process.env.PLEIAD_DATA,`,
    `  guardHome: process.env.PLEIAD_TEST_GUARD_HOME,`,
    `};`,
    `await mod.cleanupTestData();`,
    `console.log(JSON.stringify(out));`,
  ].join('\n');
  return new Promise((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], { env, cwd: ROOT, timeout: 30_000 }, (error, stdout, stderr) => {
      let data = null;
      try { data = JSON.parse(stdout.trim()); } catch { /* パース不能 */ }
      resolve({ code: error ? error.code ?? 1 : 0, data, stdout, stderr });
    });
  });
}

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-test-env-'));
  try {
    const fakeHome = path.join(root, 'fake-home');
    const realDefault = path.join(fakeHome, '.agent-host');
    await fs.mkdir(realDefault, { recursive: true });

    // 1) パッケージ版から AGENT_HOST_DATA に本物の既定置き場が引き継がれた場合
    {
      const r = await probeTestEnv(fakeHome, { AGENT_HOST_DATA: realDefault }, { touchStore: true });
      const entries = await fs.readdir(realDefault);
      t.ok('AGENT_HOST_DATA に本物の既定置き場が引き継がれても一時ディレクトリへ切り替え、store も本物に触れず動く',
        r.code === 0 && r.data?.testDataOwned === true
        && !!r.data?.agentHostData && !samePath(r.data.agentHostData, realDefault)
        && r.data.pleiadData === r.data.agentHostData
        && entries.length === 0,
        JSON.stringify({ code: r.code, data: r.data, entries, stderr: r.stderr.slice(0, 300) }));
    }

    // 2) パッケージ版から AGENT_HOST_DATA と PLEIAD_DATA の両方に本物の既定置き場が引き継がれた場合
    {
      const r = await probeTestEnv(fakeHome, { AGENT_HOST_DATA: realDefault, PLEIAD_DATA: realDefault });
      t.ok('AGENT_HOST_DATA と PLEIAD_DATA の両方が本物の既定置き場でも、両方を一時ディレクトリへ切り替える',
        r.code === 0 && r.data?.testDataOwned === true
        && !!r.data?.agentHostData && !samePath(r.data.agentHostData, realDefault)
        && r.data.pleiadData === r.data.agentHostData,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }

    // 3) PLEIAD_DATA だけに本物の既定置き場が引き継がれた場合
    {
      const r = await probeTestEnv(fakeHome, { PLEIAD_DATA: realDefault });
      t.ok('PLEIAD_DATA だけが本物の既定置き場でも、一時ディレクトリへ切り替え両方を同期する',
        r.code === 0 && r.data?.testDataOwned === true
        && !!r.data?.agentHostData && !samePath(r.data.agentHostData, realDefault)
        && r.data.pleiadData === r.data.agentHostData,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }

    // 4) PLEIAD_TEST_GUARD_HOME で追加された守る置き場と一致する場合も差し替える
    {
      const extraGuarded = path.join(root, 'extra-guarded');
      const r = await probeTestEnv(fakeHome, { AGENT_HOST_DATA: extraGuarded, PLEIAD_TEST_GUARD_HOME: extraGuarded });
      t.ok('PLEIAD_TEST_GUARD_HOME に一致する置き場が引き継がれた場合も一時ディレクトリへ切り替える',
        r.code === 0 && r.data?.testDataOwned === true
        && !!r.data?.agentHostData && !samePath(r.data.agentHostData, extraGuarded)
        && r.data.pleiadData === r.data.agentHostData,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }

    // 5) 未設定の場合は一時ディレクトリを作り両方を同期する
    {
      const r = await probeTestEnv(fakeHome, {});
      t.ok('未設定のときは一時ディレクトリを作り AGENT_HOST_DATA と PLEIAD_DATA を同期する',
        r.code === 0 && r.data?.testDataOwned === true
        && !!r.data?.agentHostData && r.data.pleiadData === r.data.agentHostData,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }

    // 6) 利用者が意図的に別の一時ディレクトリを AGENT_HOST_DATA に渡した場合（PLEIAD_DATA が本物のまま残っていても旧名が優先され同期される）
    {
      const custom = path.join(root, 'custom-agent-host');
      const r = await probeTestEnv(fakeHome, { AGENT_HOST_DATA: custom, PLEIAD_DATA: realDefault });
      t.ok('AGENT_HOST_DATA に本物以外の置き場を渡せばそれを使い、PLEIAD_DATA も同期する',
        r.code === 0 && r.data?.testDataOwned === false
        && r.data?.agentHostData === custom && r.data?.pleiadData === custom,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }

    // 7) 利用者が PLEIAD_DATA だけに本物以外の置き場を渡した場合もそれを使い同期する
    {
      const custom = path.join(root, 'custom-pleiad');
      const r = await probeTestEnv(fakeHome, { PLEIAD_DATA: custom });
      t.ok('PLEIAD_DATA に本物以外の置き場を渡せばそれを使い、AGENT_HOST_DATA も同期する',
        r.code === 0 && r.data?.testDataOwned === false
        && r.data?.agentHostData === custom && r.data?.pleiadData === custom,
        JSON.stringify({ code: r.code, data: r.data, stderr: r.stderr.slice(0, 300) }));
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
