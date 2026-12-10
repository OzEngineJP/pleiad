// 長い返事が流れている間の、スマホ幅の画面の重さを測る。手で実行でき、夜間の ui-perf（.github/workflows/test.yml）でも --check で回す。
// npm test には含めない（CPU を絞って 10〜30 秒ずつ流すため）。
//
// 背景: flushStream（web/live-turn.mjs）は 1 コマごとに返事の全文を Markdown から作り直して innerHTML へ入れていた。
//   返事が伸びるほど 1 コマの仕事が増え（1,000 字あたり約 7ms）、スマホ幅・CPU 4 倍では 30,000 字で主スレッドの 7 割以上が埋まり、
//   押してから次の絵までが 0.35 秒に達した。流れている間は、確定したブロックを作り直さない。
//
// 流れ（1 つの長さにつき、画面を開き直して独立に測る）:
//   1. 本物のサーバー（fake バックエンド）と会話を 1 つ立て、スマホ幅（既定 390x844・タッチ・倍率 3）・CPU を絞った（既定 4 倍）画面で開く
//   2. text.delta を 25 字ずつ 25ms 間隔で、長さ分（10,000 字なら 10 秒）合成して流す。見出し・段落・箇条書き・コードの塊の繰り返し
//   3. 流している間、1 秒ごとに何も無い所を押す。押してから絵が変わるまで（Event Timing の duration）と、longtask の合計・最長を採る
//
// 実行: node tests/perf/stream-long-reply.mjs [--chars=10000,30000] [--width=390] [--throttle=4] [--runs=1] [--check] [--profile] [--out=<json のパス>]
//   --check: 下の LIMITS（直した後の実測から決めた上限）を、--runs 回の中央値が超えたら終了コード 1。夜間はこちら（--runs=3）。
//   --profile: 関数ごとの自分の時間の上位を出す（内訳を見るとき）。
//   同じ引数で流せば、直す前と後で同じ形の数字を取り直せる。ほかの重い node / chrome が走っていない時に流す。
import fs from 'node:fs';
import path from 'node:path';
import { startRig, makeRoot, setThrottle, metrics, median } from '../lib/child-modal-rig.mjs';

process.env.PW_CORE ??= 'playwright-core';

const arg = (name, fallback) => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : fallback; };
const CHARS = arg('chars', '10000,30000').split(',').map(Number);
const WIDTH = Number(arg('width', 390));
const HEIGHT = 844;
const THROTTLE = Number(arg('throttle', 4));
const RUNS = Number(arg('runs', 1));
const CHECK = process.argv.includes('--check');
const OUT = arg('out', null);
// 内訳を見たいときの CPU プロファイル（関数ごとの自分の時間の上位を出す）。夜間では使わない
const PROFILE = process.argv.includes('--profile');

// text.delta の粒度: 25 字ずつ 25ms ごと（実際の返事の流れに近い。長さ分の ms で流れ終わる）
const DELTA_CHARS = 25;
const DELTA_MS = 25;
// 流している間に押す間隔（ms）。何も起きない所を押し、主スレッドが空くまでの待ちだけを測る
const TAP_EVERY_MS = 1000;
const SETTLE_MS = 1500;
const BOOT_MS = 6000;

// 直した後の実測（CPU 4 倍・手元の PC。390px 各 3 回: 10,000 字は longMs 57〜77・最長 57〜77・tapMax 104〜136、30,000 字は longMs 51〜54・最長 51〜54・tapMax 80〜104。
// 360px の別の回では 30,000 字で longMs 532・最長 196・tapMax 216 まで揺れた）。夜間の実行機は遅く揺れるので、上限は実測の 2〜10 倍と広く取り、戻ったことだけを確実に見つける。
// 直す前は 360px で 10,000 字: longMs 4382、30,000 字: longMs 22349・最長 423・tapMax 528（longMs が上限の 2〜10 倍を超える）。
// longMs: longtask の合計、maxTaskMs: 最長の 1 つ、tapMaxMs: 押してから絵までの最長
export const LIMITS = {
  10000: { longMs: 1000, maxTaskMs: 300, tapMaxMs: 400 },
  30000: { longMs: 2000, maxTaskMs: 350, tapMaxMs: 400 },
};

const rig = await startRig({ tag: 'stream-reply', viewport: { width: WIDTH, height: HEIGHT }, executablePath: process.env.PW_CHROMIUM ?? null });
const results = [];
try {
  const sid = await makeRoot(rig, 'echo:stream fixture');
  for (const chars of CHARS) for (let run = 0; run < RUNS; run++) results.push(await measure(chars, sid));
} finally {
  await rig.close();
}

async function measure(chars, sid) {
  const ctx = await rig.browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'ja-JP' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    // スマホ幅では会話の一覧が引き出しの中で、行を押せない。開く会話は保存された「いまの会話」で決める
    await ctx.addInitScript((id) => {
      for (const key of ['pleiad-current', 'agent-host-current']) { try { localStorage.setItem(key, id); } catch { /* 無し */ } } // legacy-name-ok（基準の版の測定用）
      const m = window.__m = { longTasks: [], events: [] };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) m.longTasks.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) m.events.push({ t: e.startTime, dur: e.duration, id: e.interactionId }); })
        .observe({ type: 'event', durationThreshold: 16, buffered: true });
      const WS = window.WebSocket;
      window.WebSocket = class extends WS { constructor(...a) { super(...a); window.__ws = this; } };
    }, sid);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Performance.enable');
    const probe = { cdp };
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    await page.goto(rig.url, { waitUntil: 'load' });
    await page.waitForSelector('html[data-agent-gate=off]', { timeout: 60_000 });
    await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); });
    await page.waitForFunction(() => document.querySelector('#thread > .mw'), null, { timeout: 60_000 });
    await page.waitForTimeout(BOOT_MS);   // wait: 起動直後の読み込み・描き直しが落ち着くまで（計測に混ぜない）
    await page.waitForTimeout(SETTLE_MS); // wait: 計測の窓の前に主スレッドを空ける
    probe.m0 = await metrics({ cdp });
    if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
    const t0 = await page.evaluate(() => performance.now());

    const streaming = page.evaluate(async ({ id, chars, deltaChars, deltaMs }) => {
      const para = '長い会話の描画を測るための文。The quick brown fox jumps over the lazy dog. ';
      const block = ['## 見出し', para.repeat(3), '- 点 1: `code`\n- 点 2: **太字**', '```js\n' + Array.from({ length: 12 }, (_, i) => `const v${i} = f(${i});`).join('\n') + '\n```', para.repeat(2)].join('\n\n') + '\n\n';
      let text = '';
      while (text.length < chars) text += block;
      const start = performance.now();
      for (let i = 0; i < chars / deltaChars; i++) {
        const wait = start + i * deltaMs - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        window.__ws.onmessage({ data: JSON.stringify({ kind: 'event', event: { type: 'text.delta', sessionId: id, text: text.slice(i * deltaChars, (i + 1) * deltaChars), streamSeq: 1e9 + i } }) });
      }
      window.__ws.onmessage({ data: JSON.stringify({ kind: 'event', event: { type: 'text.end', sessionId: id, streamSeq: 1e9 + chars } }) });
      return Math.round(performance.now() - start);
    }, { id: sid, chars, deltaChars: DELTA_CHARS, deltaMs: DELTA_MS });

    const until = Date.now() + (chars / DELTA_CHARS) * DELTA_MS;
    while (Date.now() < until) {
      await page.touchscreen.tap(Math.round(WIDTH / 2), 330).catch(() => {});
      await page.waitForTimeout(TAP_EVERY_MS); // wait: 押す間隔（TAP_EVERY_MS）
    }
    const wallMs = await streaming;
    const t1 = await page.evaluate(() => performance.now());
    const m1 = await metrics({ cdp });
    if (PROFILE) {
      const { profile } = await cdp.send('Profiler.stop');
      const self = new Map();
      const dt = profile.timeDeltas;
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`; self.set(k, (self.get(k) ?? 0) + dt[i] / 1000); });
      console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `  ${Math.round(v)}ms ${k}`).join('\n'));
    }
    const r = await page.evaluate(([a, b]) => {
      const lt = window.__m.longTasks.filter(([s]) => s >= a && s <= b);
      const byId = new Map();
      for (const e of window.__m.events.filter((x) => x.t >= a && x.t <= b && x.id)) { const x = byId.get(e.id); if (!x || e.dur > x.dur) byId.set(e.id, e); }
      return { longMs: lt.reduce((s, x) => s + x[1], 0), maxTaskMs: Math.max(0, ...lt.map((x) => x[1])), longN: lt.length, taps: [...byId.values()].map((e) => e.dur) };
    }, [t0, t1]);
    const spanMs = t1 - t0;
    const taps = [...r.taps].sort((x, y) => x - y);
    const row = {
      chars, width: WIDTH, throttle: THROTTLE, spanMs: Math.round(spanMs), wallMs,
      longN: r.longN, longMs: Math.round(r.longMs), maxTaskMs: Math.round(r.maxTaskMs), busyShare: Math.round((r.longMs / spanMs) * 100),
      taskMs: Math.round((m1.TaskDuration - probe.m0.TaskDuration) * 1000), styleMs: Math.round((m1.RecalcStyleDuration - probe.m0.RecalcStyleDuration) * 1000),
      layoutMs: Math.round((m1.LayoutDuration - probe.m0.LayoutDuration) * 1000), scriptMs: Math.round((m1.ScriptDuration - probe.m0.ScriptDuration) * 1000),
      tapN: taps.length, tapMedianMs: Math.round(median(taps) ?? 0), tapMaxMs: Math.round(taps.at(-1) ?? 0),
      // 流れ終わった後の本文の状態（text.end で描き切れていること）
      endBlocks: await page.evaluate(() => [...document.querySelectorAll('#thread .body')].at(-1)?.children.length ?? 0).catch(() => null),
      pageErrors: errors.length,
    };
    console.log(JSON.stringify(row));
    return row;
  } finally {
    await ctx.close();
  }
}

if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify({ node: process.version, platform: process.platform, results }, null, 2)); }

if (CHECK) {
  const failures = [];
  // 同じ長さを何回か測ったときは中央値で見る（ほかの処理と重なった 1 回の揺れで落とさない）。例外は 1 回でもあれば落とす
  for (const chars of new Set(results.map((row) => row.chars))) {
    const rows = results.filter((row) => row.chars === chars);
    const limit = LIMITS[chars];
    if (!limit) { failures.push(`${chars} 字の上限が LIMITS に無い`); continue; }
    for (const [key, max] of Object.entries(limit)) {
      const value = median(rows.map((row) => row[key]));
      if (value > max) failures.push(`${chars} 字: ${key} ${value}ms（${rows.length} 回の中央値）> 上限 ${max}ms`);
    }
    if (rows.some((row) => row.pageErrors)) failures.push(`${chars} 字: ページの例外`);
  }
  if (failures.length) { console.error(`NG\n${failures.join('\n')}`); process.exitCode = 1; }
  else console.log('OK: 上限の内');
}
