#!/usr/bin/env node
// 止まったクラウドホストの読み取り専用 CLI 入口。
// 標準入力から 1 行 1 JSON（NDJSON）の要求を受け、1 行 1 JSON で標準出力へ返す。EOF まで繰り返す。
//
// 使い方（隔離コンテナ内での例）:
//   node /app/core/stopped-read/cli.mjs --data-dir /data --agent-dir /agent --scratch-dir /tmp
//
// 環境変数（引数を省いたとき）:
//   STOPPED_READ_DATA_DIR / ホストのデータ置き場の環境変数（必須。既定の置き場は開かない）
//   STOPPED_READ_AGENT_DIR                    pleiad-agent の HOME（既定: /agent）
//   STOPPED_READ_SCRATCH_DIR / TMPDIR         SQLite コピー先の一時領域（既定: os.tmpdir()）
//   PLEIAD_AGENT_BIN                          クラウドでは /opt/pleiad-agent/src/cli.mjs
import os from 'node:os';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { dataDirFromEnv } from '../paths.cjs';

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  let dataDir = env.STOPPED_READ_DATA_DIR || dataDirFromEnv(env);
  let agentDir = env.STOPPED_READ_AGENT_DIR || '/agent';
  let scratchDir = env.STOPPED_READ_SCRATCH_DIR || env.TMPDIR || os.tmpdir();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === '--data-dir') dataDir = next();
    else if (arg === '--agent-dir') agentDir = next();
    else if (arg === '--scratch-dir') scratchDir = next();
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!dataDir) {
    throw new Error('dataDir is required (--data-dir, STOPPED_READ_DATA_DIR, or host data environment variable)');
  }
  return { dataDir, agentDir, scratchDir };
}

function writeLine(stream, payload) {
  // Plus の中継が受け取れる大きさまで。
  const maxBytes = 3_000_000;
  let line = JSON.stringify(payload) + '\n';
  if (Buffer.byteLength(line) > maxBytes) line = JSON.stringify({ state: 'ready', reason: 'too_large' }) + '\n';
  if (stream.write(line)) return Promise.resolve();
  return new Promise((resolve) => stream.once('drain', resolve));
}

export async function runCli({ argv = process.argv.slice(2), env = process.env, input = process.stdin, output = process.stdout } = {}) {
  const options = parseCliArgs(argv, env);
  // 読み手は、起きているクラウドのホストの方針（PLEIAD_KIND）が決まった後に読み込む
  const { createStoppedReader } = await import('./reader.mjs');
  const reader = createStoppedReader(options);
  const onSignal = () => {
    reader.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        await writeLine(output, { state: 'error', ok: false, code: 'INVALID_JSON' });
        continue;
      }
      let response;
      try {
        response = await reader.handle(request);
      } catch {
        response = { state: 'error', ok: false, code: 'INTERNAL_ERROR' };
      }
      await writeLine(output, response);
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await reader.close();
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  // 止まっているのはクラウドのホストだけ。設定の読み出しが起きている時と同じ場所と方針になるように、
  // ホストの種類と HOME（起きている時のサーバーの HOME はデータ置き場）をそろえる
  process.env.PLEIAD_KIND = 'cloud';
  try { process.env.HOME = process.env.USERPROFILE = parseCliArgs().dataDir; } catch { /* 引数の誤りは runCli が知らせる */ }
  runCli().catch((err) => {
    console.error(`stopped-read: ${String(err?.message ?? err)}`);
    process.exit(1);
  });
}
