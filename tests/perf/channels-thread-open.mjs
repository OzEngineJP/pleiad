// チャンネルの流れからスレッドを開いたときの重さを測る。手で実行する試験で、npm test には含めない。
//
// 流れ（1 回の計測 = サーバーを 1 つ立て直して、次を順に行う。回ごとに独立）:
//   1. bot・チャンネル・根の投稿・返信 replies 件（人が書いた投稿）を作る。--branch=1 なら、そのうち 1 件で分岐したスレッドも作る
//   2. 画面を流れ（#chFeed）で開き、CPU を絞った（既定 4 倍）まま、URL をスレッドへ変えて開く
//   3. 開いてから最新の返信が見えるまで・行が落ち着くまでの時間、主スレッドの longtask、要求（channels.read など）の回数とバイト、DOM の量
//
// 実行: node tests/perf/channels-thread-open.mjs [--runs=3] [--throttle=4] [--replies=50] [--branch=1] [--cv=0] [--lines=1] [--userscroll=1] [--out=<json のパス>]
//   末尾の判定（#530）: 落ち着いた後も最新の返信が欄の中にあること（落ちると終了コード 1）。--userscroll=1 は、最新が見えた直後に
//   ホイールで上へ動かし、末尾へ引き戻されないこと
//   --branch=0 は分岐の無いスレッド。--cv=0 は本番の content-visibility（web/channels-thread.css）を打ち消して、
//   効き目を比べる（既定は本番のまま）。
//   同じ引数で流せば、直す前と後で同じ形の数字を取り直せる。ほかの重い node / chrome が走っていない時に流す
import fs from 'node:fs';
import path from 'node:path';
import { startRig, setThrottle, metrics, median } from '../lib/child-modal-rig.mjs';

const arg = (name, fallback) => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : fallback; };
const RUNS = Number(arg('runs', 3));
const THROTTLE = Number(arg('throttle', 4));
const REPLIES = Number(arg('replies', 50));
// 返信 1 件の段落の数。既定 1 は短い返信（実寸が仮の高さ 96px 前後で、#530 は起きない）。実データのように伸びる返信は --lines=8 など
const LINES = Number(arg('lines', 1));
const BRANCH = arg('branch', '1') !== '0';
const CV = arg('cv', '1') === '1';
// スレッドを開くときに読む返信の数（web/channels/thread.mjs の PAGE）
const PAGE = 50;
// 開いてすぐ利用者が上へ動かす（ホイール）。落ち着いた後に末尾へ引き戻されないかを見る（#530）
const USER_SCROLL = arg('userscroll', '0') === '1';
const OUT = arg('out', null);

/** URL をスレッドへ変えて開く。スレッドの欄に最新の返信の文が見えて、行の数が 1 秒変わらなくなるまで。時刻はページの中で採る */
function probeOpen({ lastText, expectBranch, userScroll }) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const logOf = () => document.querySelector('#chThread .th-log');
    const visible = () => {
      const log = logOf();
      if (!log || !log.textContent.includes(lastText)) return false;
      const rows = log.querySelectorAll('.th-replies [data-post-id]');
      const last = rows[rows.length - 1];
      if (!last) return false;
      const box = log.getBoundingClientRect(), row = last.getBoundingClientRect();
      return row.bottom > box.top && row.top < box.bottom;   // 最後の返信が欄の中に見えている
    };
    const tasks = [];
    let observer = null;
    try {
      observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) tasks.push({ start: e.startTime - t0, ms: e.duration }); });
      observer.observe({ type: 'longtask', buffered: false });
    } catch { /* 無い環境 */ }
    let seenAt = null, branchAt = null, rows = -1, rowsAt = t0;
    let held = null;   // userScroll: 最新が見えた直後に、利用者がホイールで上へ 600px 動かした位置（以後、末尾へ引き戻されないかを見る）
    const tick = () => {
      const now = performance.now();
      if (seenAt === null && visible()) {
        seenAt = now - t0;
        if (userScroll) {
          const log = logOf();
          log.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true, cancelable: true }));
          log.scrollTop = Math.max(0, log.scrollTop - 600);
          held = log.scrollTop;
        }
      }
      if (branchAt === null && document.querySelector('#chThread .th-branch')) branchAt = now - t0;
      const n = document.querySelectorAll('#chThread .th-log [data-post-id]').length;
      if (n !== rows) { rows = n; rowsAt = now; }
      const branchReady = !expectBranch || branchAt !== null;
      if (seenAt !== null && branchReady && now - rowsAt > 1000) {
        observer?.disconnect();
        const log = logOf();
        const fromEnd = log ? Math.round(log.scrollHeight - log.scrollTop - log.clientHeight) : null;
        return resolve({ lastVisibleMs: Math.round(seenAt), settledMs: Math.round(rowsAt - t0), branchMs: branchAt === null ? null : Math.round(branchAt), rows, tasks, held, fromEnd });
      }
      if (now - t0 > 90_000) { observer?.disconnect(); return resolve({ lastVisibleMs: seenAt === null ? null : Math.round(seenAt), settledMs: null, branchMs: branchAt === null ? null : Math.round(branchAt), rows, tasks, timedOut: true }); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** 上へさかのぼる（scrollTop = 0）。古い行が足されて、行の数が 0.8 秒変わらなくなるまで。足された DOM のノードも数える */
function probeOlder({ startRows }) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const logSel = '#chThread .th-log';
    const count = () => document.querySelectorAll(`${logSel} [data-post-id]`).length;
    const tasks = [];
    let observer = null;
    try {
      observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) tasks.push({ start: e.startTime - t0, ms: e.duration }); });
      observer.observe({ type: 'longtask', buffered: false });
    } catch { /* 無い環境 */ }
    let added = 0;
    const mo = new MutationObserver((list) => { for (const m of list) added += m.addedNodes.length; });
    const log = document.querySelector(logSel);
    if (log) mo.observe(log, { childList: true, subtree: true });
    let seenAt = null, rows = startRows, rowsAt = t0;
    const tick = () => {
      const now = performance.now();
      const n = count();
      if (seenAt === null && n > startRows) seenAt = now - t0;
      if (n !== rows) { rows = n; rowsAt = now; }
      if (seenAt !== null && now - rowsAt > 800) {
        observer?.disconnect(); mo.disconnect();
        return resolve({ olderMs: Math.round(seenAt), rows, rowsAdded: rows - startRows, addedNodes: added, tasks });
      }
      if (now - t0 > 8_000) {
        observer?.disconnect(); mo.disconnect();
        return resolve({ olderMs: seenAt === null ? null : Math.round(seenAt), rows, rowsAdded: rows - startRows, addedNodes: added, tasks, timedOut: true });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * 落ち着いた後の末尾の位置（#530）。最後の返信が欄の中に見えているか、欄の下端から何 px 離れているか。
 * 開いた直後に見えていても、行が実寸に伸びたあと取り残されると、ここで落ちる
 */
const tailOf = (rig) => rig.page.evaluate(() => {
  const log = document.querySelector('#chThread .th-log');
  if (!log) return { visible: false, gapPx: null, scrollTop: null, scrollHeight: null };
  const rows = log.querySelectorAll('.th-replies [data-post-id]');
  const last = rows[rows.length - 1];
  const box = log.getBoundingClientRect();
  const row = last?.getBoundingClientRect();
  return {
    visible: Boolean(row && row.bottom > box.top && row.top < box.bottom),
    gapPx: row ? Math.round(row.top - box.bottom) : null,   // 最後の返信の上端が欄の下端より下にある分（見えていれば 0 以下）
    scrollTop: Math.round(log.scrollTop), scrollHeight: log.scrollHeight, clientHeight: log.clientHeight,
  };
});

const domOf = (rig) => rig.page.evaluate(() => {
  const log = document.querySelector('#chThread .th-log');
  return {
    posts: log?.querySelectorAll('[data-post-id]').length ?? 0,
    replies: log?.querySelectorAll('.th-replies [data-post-id]').length ?? 0,
    nodes: log?.querySelectorAll('*').length ?? 0,
    textLength: log?.textContent.length ?? 0,
  };
});

async function oneRun(index) {
  const rig = await startRig({ tag: 'channels-thread-open', throttle: 1 });
  try {
    const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'Perf', members: [bot.id] });
    const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿です。' });
    const ids = [];
    for (let i = 1; i <= REPLIES; i++) {
      const p = await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `返信 ${i}: 本文です。${'続きの文。'.repeat(6)}${LINES > 1 ? Array.from({ length: LINES - 1 }, (_, n) => `\n\n段落 ${n + 2}: ${'実寸の高さを仮の高さ（96px）より大きくする文。'.repeat(3)}`).join('') : ''}` });
      ids.push(p.id ?? p.post?.id);
    }
    // 分岐: 10 件目あたりで分ける（枝の根が流れの根の一覧に載り、元のスレッドに「オリジナル / 枝 1」の行が出る）
    if (BRANCH) {
      const at = ids[Math.min(9, ids.length - 1)];
      if (!at) throw new Error('reply id not found');
      await invoke('channels.branchThread', { channelId: channel.id, threadId: root.id, atPostId: at });
    }
    const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
    const threadHash = feedHash + '/' + encodeURIComponent(root.id);
    await rig.page.goto(rig.url + feedHash);
    await rig.page.locator(`#chFeed [data-post-id="${root.id}"]`).waitFor({ timeout: 30_000 });
    if (!CV) {
      // 本番の規則（web/channels-thread.css）を打ち消す。これで入れる前の数字に戻せる
      await rig.page.addStyleTag({ content: '#chThread .th-log .post{content-visibility:visible}' });
    }
    await setThrottle(rig, THROTTLE);
    const before = await metrics(rig);
    rig.wire.reset();
    const t0 = Date.now();
    const probe = rig.page.evaluate(probeOpen, { lastText: `返信 ${REPLIES}:`, expectBranch: BRANCH, userScroll: USER_SCROLL });
    await rig.page.evaluate((hash) => { location.hash = hash; }, threadHash);
    const open = await probe;
    const after = await metrics(rig);
    // 開いた後に続く読み（枝の件数など）の返事まで、通信が静かになるのを待つ（上限 8 秒）
    const quietStart = Date.now();
    let quiet = rig.wire.snapshot().frames, quietAt = Date.now();
    while (Date.now() - quietAt < 1200 && Date.now() - quietStart < 8000) {
      await new Promise((r) => setTimeout(r, 200));
      const now = rig.wire.snapshot().frames;
      if (now !== quiet) { quiet = now; quietAt = Date.now(); }
    }
    const wire = rig.wire.snapshot();
    const openDom = await domOf(rig);
    const tail = await tailOf(rig);
    // 落ちる条件（#530）: 通常は、落ち着いた後も最新の返信が欄の中にあること。--userscroll=1 は、動かした利用者を末尾へ引き戻さないこと
    const tailOk = USER_SCROLL ? (open.fromEnd ?? 0) > 80 && tail.scrollTop >= (open.held ?? 0) - 40 : tail.visible;
    const d = (k) => Math.round(((after[k] ?? 0) - (before[k] ?? 0)) * 1000) / 1000;
    const until = (open.lastVisibleMs ?? 0) + 2000;
    const within = open.tasks.filter((t) => t.start >= 0 && t.start < until);

    // ---- 上へさかのぼる（前のページがあるときだけ。1 ページで収まる返信数なら、遡る先が無い）
    const beforeOlder = await metrics(rig);
    rig.wire.reset();
    let older = { olderMs: null, rowsAdded: 0, rows: open.rows, addedNodes: 0, tasks: [] };
    if (REPLIES > PAGE) {
      const olderProbe = rig.page.evaluate(probeOlder, { startRows: open.rows });
      await rig.page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
      older = await olderProbe;
      const quietStart = Date.now();
      let q = rig.wire.snapshot().frames, qAt = Date.now();
      while (Date.now() - qAt < 1200 && Date.now() - quietStart < 8000) {
        await new Promise((r) => setTimeout(r, 200));
        const now = rig.wire.snapshot().frames;
        if (now !== q) { q = now; qAt = Date.now(); }
      }
    }
    const afterOlder = await metrics(rig);
    const olderWire = rig.wire.snapshot();
    const od = (k) => Math.round(((afterOlder[k] ?? 0) - (beforeOlder[k] ?? 0)) * 1000) / 1000;
    const olderUntil = (older.olderMs ?? 0) + 1000;
    const olderWithin = older.tasks.filter((t) => t.start >= 0 && t.start < olderUntil);

    const result = {
      openTo: Date.now() - t0,
      lastVisibleMs: open.lastVisibleMs, settledMs: open.settledMs, branchMs: open.branchMs, timedOut: open.timedOut ?? false,
      rows: open.rows,
      tail, tailOk, held: open.held, fromEnd: open.fromEnd,
      longtasks: within.length,
      longtaskMs: Math.round(within.reduce((s, t) => s + t.ms, 0)),
      longtaskMaxMs: Math.round(within.reduce((m, t) => Math.max(m, t.ms), 0)),
      readCount: wire.ops['channels.read']?.count ?? 0,
      readBytes: wire.ops['channels.read']?.bytes ?? 0,
      ops: wire.ops,
      wireBytes: wire.bytes,
      taskSec: d('TaskDuration'), scriptSec: d('ScriptDuration'), layoutCount: d('LayoutCount'), recalcCount: d('RecalcStyleCount'),
      older: {
        olderMs: older.olderMs, rowsAdded: older.rowsAdded, rows: older.rows, addedNodes: older.addedNodes, timedOut: older.timedOut ?? false,
        longtasks: olderWithin.length,
        longtaskMs: Math.round(olderWithin.reduce((s, t) => s + t.ms, 0)),
        readCount: olderWire.ops['channels.read']?.count ?? 0,
        readBytes: olderWire.ops['channels.read']?.bytes ?? 0,
        wireBytes: olderWire.bytes,
        taskSec: od('TaskDuration'), scriptSec: od('ScriptDuration'), layoutCount: od('LayoutCount'),
        dom: await domOf(rig),
      },
      dom: openDom,
      pageErrors: rig.pageErrors.slice(),
    };
    console.log(`  run ${index + 1}: ${JSON.stringify({ lastVisibleMs: result.lastVisibleMs, settledMs: result.settledMs, readCount: result.readCount, readBytes: result.readBytes, tailOk: result.tailOk, tailGapPx: result.tail.gapPx, olderMs: result.older.olderMs, olderRows: result.older.rowsAdded, olderReads: result.older.readCount, olderNodes: result.older.addedNodes })}`);
    return result;
  } finally {
    await rig.close();
  }
}

const results = [];
for (let i = 0; i < RUNS; i++) results.push(await oneRun(i));

const pick = (get) => results.map(get).filter((v) => typeof v === 'number');
const fmt = (values) => values.length ? `${median(values)}（${Math.min(...values)}〜${Math.max(...values)}）` : '—';
const rows = [
  ['開く: 落ち着いた後に最新の返信が欄の中にある（判定。1 = 通る）', (r) => (r.tailOk ? 1 : 0)],
  ['開く: 落ち着いた後、最新の返信の上端が欄の下端より下にある px', (r) => r.tail.gapPx],
  ['開く: 落ち着いた後の scrollTop', (r) => r.tail.scrollTop],
  ['開く: 落ち着いた後の scrollHeight', (r) => r.tail.scrollHeight],
  ['開く: 最新の返信が見えるまで ms', (r) => r.lastVisibleMs],
  ['開く: 行の数が落ち着くまで ms', (r) => r.settledMs],
  ['開く: 分岐の行が出るまで ms', (r) => r.branchMs],
  ['主スレッド: longtask の数', (r) => r.longtasks],
  ['主スレッド: longtask の合計 ms', (r) => r.longtaskMs],
  ['主スレッド: longtask の最大 ms', (r) => r.longtaskMaxMs],
  ['channels.read の回数', (r) => r.readCount],
  ['channels.read の返事のバイト数', (r) => r.readBytes],
  ['受け取った全バイト数', (r) => r.wireBytes],
  ['行（投稿）の数', (r) => r.dom.posts],
  ['返信の行の数', (r) => r.dom.replies],
  ['DOM 要素の数', (r) => r.dom.nodes],
  ['TaskDuration 秒', (r) => r.taskSec],
  ['ScriptDuration 秒', (r) => r.scriptSec],
  ['LayoutCount', (r) => r.layoutCount],
  ['RecalcStyleCount', (r) => r.recalcCount],
  ['遡り: 古い行が足されるまで ms', (r) => r.older.olderMs],
  ['遡り: 足された行の数', (r) => r.older.rowsAdded],
  ['遡り: 描き直した DOM ノード数', (r) => r.older.addedNodes],
  ['遡り: longtask の数', (r) => r.older.longtasks],
  ['遡り: longtask の合計 ms', (r) => r.older.longtaskMs],
  ['遡り: channels.read の回数', (r) => r.older.readCount],
  ['遡り: channels.read の返事のバイト数', (r) => r.older.readBytes],
  ['遡り: TaskDuration 秒', (r) => r.older.taskSec],
  ['遡り: ScriptDuration 秒', (r) => r.older.scriptSec],
  ['遡り: LayoutCount', (r) => r.older.layoutCount],
];
const table = [
  `計測の設定: runs=${RUNS} throttle=${THROTTLE}x replies=${REPLIES} branch=${BRANCH ? 1 : 0} cv=${CV ? 1 : 0} lines=${LINES} userscroll=${USER_SCROLL ? 1 : 0}`,
  '',
  '| 項目 | 中央値（範囲） |',
  '|---|---|',
  ...rows.map(([label, get]) => `| ${label} | ${fmt(pick(get))} |`),
].join('\n');
console.log('\n' + table);
const ops = results.map((r) => r.ops).filter(Boolean);
if (ops.length) console.log('\n要求ごと（最後の回）:', JSON.stringify(ops.at(-1)));
const errors = results.flatMap((r) => r.pageErrors ?? []);
if (errors.length) console.log('page errors:', JSON.stringify(errors));
const failed = results.filter((r) => !r.tailOk).length;
console.log(`\n末尾の判定（${USER_SCROLL ? '動かした位置に居続ける' : '落ち着いた後も最新の返信が欄の中'}）: ${results.length - failed}/${results.length} 回で通った`);
if (OUT) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ args: { RUNS, THROTTLE, REPLIES, BRANCH, CV }, results, table }, null, 2));
  console.log(`wrote ${OUT}`);
}
if (failed) process.exitCode = 1;
