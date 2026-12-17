// Claude の実行ファイルの切り替え: 動いているターンと自動で選んだ版の比べ、モデルを断られた後の 1 回だけのやり直し、
// 切り替えでモデル一覧の目印・キャッシュを捨てること。実際の CLI・LLM は呼ばない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';

export const name = 'claude-cli-switch';
export const title = 'Claude の切り替え: 更新の判定・モデルを断られたら切り替えて 1 回だけやり直す・切り替えでモデル一覧を引き直す';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SESSION = '11111111-2222-4333-8444-555555555555';

function fakeSdk() {
  let turns = 0;
  const makeQuery = ({ prompt }) => {
    const inbox = [];
    let wake = null, ended = false;
    const poke = () => { const w = wake; wake = null; w?.(); };
    const q = {
      inputClosed: false,
      push(...ms) { inbox.push(...ms); poke(); },
      interrupt() { return Promise.resolve({}); },
      close() {},
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (inbox.length) { yield inbox.shift(); continue; }
          if (ended) return;
          await new Promise((r) => { wake = r; });
        }
      },
    };
    (async () => { for await (const _ of prompt) { /* 最初のプロンプトと途中送信 */ } q.inputClosed = true; ended = true; poke(); })();
    turns++;
    // 1 本目はモデルを断る（404）。2 本目以降は通す
    if (turns === 1) q.push(init(), modelRejectedResult());
    else q.push(init(), okResult());
    return q;
  };
  const restore = setClaudeSdkForTest({ query: makeQuery, executable: () => 'claude-fake', resumeGraceMs: 30 });
  return { restore, turns: () => turns };
}

const init = () => ({ type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-test' });
const okResult = () => ({ type: 'result', subtype: 'success', session_id: SESSION, num_turns: 1, total_cost_usd: 0 });
const modelRejectedResult = () => ({ type: 'result', subtype: 'success', is_error: true, api_error_status: 404,
  result: "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it.",
  session_id: SESSION, num_turns: 1, total_cost_usd: 0 });

export default async function (t) {
  const sel = claude.cliSelection;
  const info = (version) => ({ automatic: version ? { path: 'x', version } : { path: 'x', version: null }, effective: null });
  const state = (rows, version) => sel.executableState({ info: info(version), rows });

  // ---- 1. 更新の判定
  t.ok('prefKey は claudeCliPath', sel.prefKey === 'claudeCliPath', sel.prefKey);
  t.ok('更新あり: 自動で選んだ古い版で走っているターンより、自動で選んだ版が新しい',
    (await state([{ executable: { automatic: true, version: '2.1.300' } }], '2.1.328')).updateAvailable === true);
  t.ok('更新なし: 一番新しい版で走っている', (await state([{ executable: { automatic: true, version: '2.1.328' } }], '2.1.328')).updateAvailable === false);
  t.ok('更新なし: 手で選んだ実行ファイルで走っているターンは対象にしない',
    (await state([{ executable: { automatic: false, version: '2.1.300' } }], '2.1.328')).updateAvailable === false);
  t.ok('更新なし: 自動で選んだ版が読めないときは切り替えを繰り返さない', (await state([{ executable: null }], null)).updateAvailable === false);
  t.ok('更新なし: 走っているターンが無い', (await state([], '2.1.328')).updateAvailable === false);

  // ---- 2. モデルを断られた後のやり直し
  const originalUpdateCheck = sel.updateCheck;
  try {
    sel.updateCheck = async () => ({ updateAvailable: true });

    const run = async (extra) => {
      const events = [];
      await claude.runTurn({
        prompt: 'hello', sessionId: null, cwd: process.cwd(), mode: 'bypass',
        emit: (ev) => events.push(ev), askPermission: async () => ({ allow: true }),
        signal: new AbortController(), control: {}, hostSessionId: 'host-claude-switch',
        ...extra,
      });
      return events.filter((e) => e.type === 'turnResult');
    };

    {
      const { restore, turns } = fakeSdk();
      try {
        let asked = 0;
        const results = await run({ switchExecutable: async () => { asked++; return true; } });
        t.ok('切り替えが済んだら、同じ依頼を 1 回だけやり直す（2 本目のターンは通る）',
          asked === 1 && turns() === 2 && results.length === 1 && results[0].outcome === 'ok', JSON.stringify({ asked, turns: turns(), results }));
      } finally { restore(); }
    }
    {
      const { restore, turns } = fakeSdk();
      try {
        let asked = 0;
        const results = await run({ switchExecutable: async () => { asked++; return false; } });
        t.ok('ほかの会話が走っていて保留になったら（false）、やり直さずエラーだけを出す',
          asked === 1 && turns() === 1 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model',
          JSON.stringify({ asked, turns: turns(), results }));
      } finally { restore(); }
    }
    {
      // 2 本目も断る SDK
      let n = 0;
      const q = () => ({
        interrupt: () => Promise.resolve({}), close() {},
        async *[Symbol.asyncIterator]() { yield init(); yield modelRejectedResult(); },
      });
      const restore = setClaudeSdkForTest({
        query: ({ prompt }) => { n++; const out = q(); (async () => { for await (const _ of prompt) { /* 読み切る */ } })(); return out; },
        executable: () => 'claude-fake', resumeGraceMs: 30,
      });
      try {
        let asked = 0;
        const results = await run({ switchExecutable: async () => { asked++; return true; } });
        t.ok('やり直しでもう一度断られたら、もう切り替えを頼まず（1 回だけ）エラーを出す',
          asked === 1 && n === 2 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model',
          JSON.stringify({ asked, n, results }));
      } finally { restore(); }
    }
    {
      const { restore, turns } = fakeSdk();
      try {
        const results = await run({});
        t.ok('切り替えの口が無い呼び出し（server を通らない）は、切り替えずにエラーだけを出す',
          turns() === 1 && results.length === 1 && results[0].outcome === 'error' && results[0].kind === 'model', JSON.stringify({ turns: turns(), results }));
      } finally { restore(); }
    }
    sel.updateCheck = async () => ({ updateAvailable: false });
    {
      const { restore, turns } = fakeSdk();
      try {
        let asked = 0;
        const results = await run({ switchExecutable: async () => { asked++; return true; } });
        t.ok('より新しい版が無いときは、切り替えを頼まずエラーだけを出す',
          asked === 0 && turns() === 1 && results.length === 1 && results[0].outcome === 'error', JSON.stringify({ asked, turns: turns(), results }));
      } finally { restore(); }
    }
  } finally {
    sel.updateCheck = originalUpdateCheck;
  }

  // ---- 3. 切り替え（restartExecutable）でモデル一覧の目印を捨て、TTL の中でも引き直す
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-switch-'));
  try {
    const exe1 = path.join(dir, 'claude-1');
    const exe2 = path.join(dir, 'claude-2');
    fs.writeFileSync(exe1, 'one');
    fs.writeFileSync(exe2, 'two');
    let current = exe1;
    let probes = 0;
    const restore = setClaudeSdkForTest({
      executable: () => current,
      cliSigThrottleMs: 60_000,   // 通常は数秒間引く。切り替えの直後は間引かずに引き直す
      probe: async () => { probes++; return { rows: [{ value: probes === 1 ? 'claude-old' : 'claude-opus-5-5', resolvedModel: 'x', description: 'x' }], efforts: {}, applied: true }; },
    });
    try {
      let models = await claude.models(process.cwd());
      t.ok('初回は古い実行ファイルの一覧を引く', probes === 1 && Object.hasOwn(models, 'claude-old'), Object.keys(models).join(','));
      current = exe2;
      await claude.restartExecutable();
      models = await claude.models(process.cwd());
      t.ok('切り替えの直後は間引きの時間内でも新しい実行ファイルの一覧を引く', probes === 2 && Object.hasOwn(models, 'claude-opus-5-5'), Object.keys(models).join(','));
      t.ok('切り替えが済んだら busy ではない', await sel.busy() === false);
    } finally { restore(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
