// 長押しとスクロールの指を分ける（web/long-press.mjs）を、360px のタッチ端末（hasTouch・isMobile）と CDP の本物のタッチで確かめる。
//   チャットの会話（#log の発言）とチャンネルのスレッド（#chThread の投稿）の両方で:
//   - 縦にスクロールする指（すぐ動かす・少し置いてから動かす）では、押している間の見た目（.pressing）が一度も付かず、シートも開かない
//   - 同じ場所に置くと 150ms ほどで見た目が付き、500ms ほどでシートが開く
//   - 数 px の手ぶれでは取り消されない
//   - はじいたスクロールの直後に置いた指（惰性を止める指）は、そのまま置いても長押しにしない
//   測った数（Chromium がスクロールに切り替えた指の距離・見た目とシートの時刻）は標準出力に出す。
// 実行: node tests/browser/long-press-scroll.mjs（PW_CORE・PW_CHROMIUM でブラウザーを指定できる。先に npm run build:web）
import { startRig, makeRoot, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

const results = [];
const notes = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail ?? '')}`); results.push(label); };

const rig = await startRig({ tag: 'long-press-scroll' });
let page;
try {
  // 会話: 長い返答を何往復か（縦にスクロールできる長さ）
  const sessionId = await makeRoot(rig, `echo:${'長押しとスクロールを確かめる本文です。'.repeat(12)}`);
  for (let i = 0; i < 8; i++) await rig.client.runTurn({ sessionId, prompt: `echo:${i} 回目の返答。${'スクロールの指では縮まない。'.repeat(14)}` });
  // チャンネルのスレッド: 根と返信 30 件
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });   // チャンネルは bot の設定が入っているときだけ使える
  const channel = await invoke('channels.create', { name: '長押しの確認' });
  const root = await invoke('channels.post', { channelId: channel.id, text: 'スレッドの根の投稿です。' });
  for (let i = 0; i < 30; i++) await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `${i} 件目の返信です。${'長押しとスクロールを分けます。'.repeat(4)}` });

  page = await rig.browser.newPage({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true, locale: 'ja-JP' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y, id: 1 }] });

  // 画面の中で、指の出来事・長押しの合図・.pressing の付与・contextmenu を時刻つきで記録する
  const install = () => page.evaluate(() => {
    if (window.__lp) return;
    const lp = window.__lp = { log: [], scroller: null };
    const push = (kind, extra) => lp.log.push({ kind, t: Math.round(performance.now()), ...extra });
    document.addEventListener('pointerdown', (e) => push('down', { x: e.clientX, y: e.clientY }), true);
    document.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') push('move', { x: e.clientX, y: e.clientY }); }, true);
    document.addEventListener('pointercancel', () => push('cancel'), true);
    document.addEventListener('pointerup', () => push('up'), true);
    document.addEventListener('contextmenu', (e) => push('contextmenu', { trusted: e.isTrusted }), true);
    document.addEventListener('longpress-hint', () => push('hint'), true);
    document.addEventListener('longpress-hint-end', () => push('hint-end'), true);
    new MutationObserver((records) => {
      for (const r of records) if (r.target.classList?.contains('pressing') && !String(r.oldValue ?? '').split(/\s+/).includes('pressing')) push('pressing');
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  });
  const entries = () => page.evaluate(() => window.__lp.log.slice());
  const clear = () => page.evaluate(() => { window.__lp.log.length = 0; });
  const sheetOpen = () => page.evaluate(() => [...document.querySelectorAll('.pop.menu.menu-sheet')].some((n) => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden'));
  const scrollPos = () => page.evaluate(() => window.__lp.scroller?.scrollTop ?? -1);
  async function closeSheet() {
    if (!await sheetOpen()) return;
    await page.keyboard.press('Escape');
    await waitUntil(async () => !await sheetOpen(), 'シートを閉じる', 5_000);
    await sleep(300);
  }

  // 発言（投稿）の本文の上で、リンク・ボタン・コードに当たらない点。押した要素の祖先のスクロールの箱も覚える
  const pick = (sel) => page.evaluate((sel) => {
    const skip = 'a, button, pre, code, img, input, textarea, .reactions, .msg-ref, .who, .post-head, .post-tools, .post-av';
    for (let y = Math.round(innerHeight * 0.3); y < innerHeight * 0.55; y += 8) {
      for (const x of [120, 180, 240]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit?.closest(sel) || hit.closest(skip)) continue;
        for (let n = hit; n; n = n.parentElement) {
          const s = getComputedStyle(n).overflowY;
          if ((s === 'auto' || s === 'scroll') && n.scrollHeight > n.clientHeight + 100) { window.__lp.scroller = n; break; }
        }
        return { x, y, scroller: Boolean(window.__lp.scroller) };
      }
    }
    return null;
  }, sel);

  // 指を置いて dy だけ縦に動かして離す（steps 回・every ms ごと）。rest は動かし始める前に置いておく時間
  async function drag(x, y, dy, { steps = 12, every = 16, rest = 0 } = {}) {
    await touch('touchStart', x, y);
    if (rest) await sleep(rest);
    for (let i = 1; i <= steps; i++) { await touch('touchMove', x, Math.round(y + dy * i / steps)); await sleep(every); }
    await touch('touchEnd');
  }
  // 指を置いて ms の間そのまま（path の [dx, dy, 時刻] で手ぶれ）。離すのは呼び手
  async function hold(x, y, ms, path = []) {
    const t0 = Date.now();
    await touch('touchStart', x, y);
    for (const [dx, dy, at] of path) { await sleep(Math.max(0, at - (Date.now() - t0))); await touch('touchMove', x + dx, y + dy); }
    await sleep(Math.max(0, ms - (Date.now() - t0)));
  }
  const since = (log, kind) => { const down = log.find((e) => e.kind === 'down'); const hit = log.find((e) => e.kind === kind); return down && hit ? hit.t - down.t : null; };

  async function surface(name, sel) {
    await install();
    let p = await pick(sel);
    check(p?.scroller, `${name}: 本文の上に押せる点とスクロールの箱がある`, p);
    // 末尾・先頭に寄っていると片方へしかスクロールできないので、真ん中に置いてから測る
    await page.evaluate(() => { const s = window.__lp.scroller; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) / 2); });
    await sleep(400);
    p = await pick(sel);

    // 1) スクロールの指（置いてすぐ縦に動かす）
    await clear();
    let before = await scrollPos();
    await drag(p.x, p.y, 200);
    await sleep(500);
    let log = await entries();
    let moved = Math.abs(await scrollPos() - before);
    check(moved > 50, `${name}: 縦に引くと中身がスクロールする`, { moved });
    check(!log.some((e) => e.kind === 'pressing' || e.kind === 'hint'), `${name}: スクロールの指では押している間の見た目（.pressing）が一度も付かない`, log.filter((e) => e.kind !== 'move'));
    check(!log.some((e) => e.kind === 'contextmenu') && !await sheetOpen(), `${name}: スクロールの指ではシートが開かない`);
    const down = log.find((e) => e.kind === 'down'), cancelAt = log.findIndex((e) => e.kind === 'cancel');
    const lastMove = cancelAt > 0 ? log.slice(0, cancelAt).filter((e) => e.kind === 'move').pop() : null;
    notes.push(`${name}: Chromium がスクロールに切り替えた（pointercancel）のは、指が ${lastMove ? Math.round(Math.hypot(lastMove.x - down.x, lastMove.y - down.y)) : '?'}px 動いた後（置いてから ${cancelAt > 0 ? log[cancelAt].t - down.t : '?'}ms）`);

    // 1b) ゆっくり動かすスクロールの指（2px ずつ）。Chromium がスクロールに切り替える距離を細かく測る
    await sleep(400);
    p = await pick(sel);
    await clear();
    await drag(p.x, p.y, 80, { steps: 40, every: 16 });
    await sleep(500);
    log = await entries();
    check(!log.some((e) => e.kind === 'pressing') && !await sheetOpen(), `${name}: ゆっくり動かすスクロールの指でも見た目は付かず、シートも開かない`, log.filter((e) => e.kind !== 'move'));
    {
      const down = log.find((e) => e.kind === 'down'), at = log.findIndex((e) => e.kind === 'cancel');
      const last = at > 0 ? log.slice(0, at).filter((e) => e.kind === 'move').pop() : null;
      notes.push(`${name}: 2px ずつ動かすと、Chromium は指が ${last ? Math.round(Math.hypot(last.x - down.x, last.y - down.y)) : '?'}px 動いた所でスクロールに切り替えた（置いてから ${at > 0 ? log[at].t - down.t : '?'}ms）`);
    }

    // 2) 少し置いてから動かすスクロールの指（100ms 置いて動かす。hintDelay 150ms より前に動き出す）
    await sleep(400);
    p = await pick(sel);
    await clear();
    before = await scrollPos();
    await drag(p.x, p.y, 200, { rest: 100 });
    await sleep(500);
    log = await entries();
    moved = Math.abs(await scrollPos() - before);
    check(moved > 50 && !log.some((e) => e.kind === 'pressing') && !await sheetOpen(), `${name}: 100ms 置いてから動かしたスクロールの指でも見た目は付かず、シートも開かない`, { moved, log: log.filter((e) => e.kind !== 'move') });

    // 3) 同じ場所に置いたまま → 150ms ほどで見た目、500ms ほどでシート
    await sleep(400);
    p = await pick(sel);
    await clear();
    await hold(p.x, p.y, 750);
    log = await entries();
    const pressAt = since(log, 'pressing'), menuAt = since(log, 'contextmenu');
    check(await sheetOpen(), `${name}: 同じ場所に置いたままならシートが開く`, log.filter((e) => e.kind !== 'move'));
    check(pressAt !== null && pressAt >= 120 && pressAt < 450, `${name}: 押している間の見た目は置いてから 150ms ほどで付く`, { pressAt });
    check(menuAt !== null && menuAt >= 450 && menuAt < 750, `${name}: シートは置いてから 500ms ほどで開く`, { menuAt });
    notes.push(`${name}: 置いたまま — 見た目 ${pressAt}ms・シート ${menuAt}ms（contextmenu の isTrusted=${log.find((e) => e.kind === 'contextmenu')?.trusted}）`);
    await touch('touchEnd');
    await sleep(400);
    check(await sheetOpen() && await page.evaluate(() => !String(getSelection()).trim()), `${name}: 指を離してもシートは開いたままで、文字の選択も出ない`);
    await closeSheet();

    // 4) 数 px の手ぶれ（最大 6px）では取り消されない
    await sleep(400);
    p = await pick(sel);
    await clear();
    await hold(p.x, p.y, 750, [[3, 2, 120], [5, 4, 260], [-2, 5, 400], [1, -3, 560]]);
    log = await entries();
    check(await sheetOpen() && log.some((e) => e.kind === 'pressing'), `${name}: 数 px の手ぶれでは取り消さず、シートが開く`, log.filter((e) => e.kind !== 'move'));
    await touch('touchEnd');
    await sleep(300);
    await closeSheet();

    // 5) はじいたスクロールの直後に置いた指（惰性を止める）は、置いたままでも長押しにしない。止まった後に置き直せば開く
    await sleep(400);
    p = await pick(sel);
    await clear();
    await drag(p.x, p.y, 240, { steps: 6, every: 10 });
    await hold(p.x, p.y, 750);
    log = await entries();
    check(!await sheetOpen() && !log.slice(log.findLastIndex((e) => e.kind === 'down')).some((e) => e.kind === 'pressing'), `${name}: はじいた直後に置いた指は、置いたままでも長押しにしない`, log.filter((e) => e.kind !== 'move'));
    await touch('touchEnd');
    await sleep(600);
    p = await pick(sel);
    await clear();
    await hold(p.x, p.y, 750);
    check(await sheetOpen(), `${name}: スクロールが止まってから置き直すと長押しになる`, (await entries()).filter((e) => e.kind !== 'move'));
    await touch('touchEnd');
    await sleep(300);
    await closeSheet();
  }

  // ---- チャットの会話
  await page.goto(rig.url, { waitUntil: 'load' });
  await page.waitForSelector('html[data-agent-gate=off]');
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#openSidebar').click();
  await sleep(300);
  await page.locator(`#groups .row[data-session="${sessionId}"]`).click();
  await page.waitForFunction(() => {
    const log = document.getElementById('log');
    return log?.clientHeight > 0 && log.scrollTop > 100
      && log.querySelector('.m[data-role]') && document.getElementById('thread').offsetHeight >= log.clientHeight;
  });
  await sleep(500);
  await surface('チャット', '#log .m[data-role]');

  // ---- チャンネルのスレッド
  await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  // 初回の返信数は画面の高さで変わる。最新の返信があり、指で動かせる距離があることを待つ。
  await page.waitForFunction(() => {
    const log = document.querySelector('#chThread .th-log');
    return log?.clientHeight > 0 && log.scrollTop > 100
      && [...log.querySelectorAll('.th-replies [data-post-id]')].at(-1)?.textContent.includes('29 件目の返信です。');
  });
  await sleep(500);
  await surface('スレッド', '#chThread .post');

  check(errors.length === 0, '画面の例外なし', errors);
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  console.log(notes.map((n) => `  測定  ${n}`).join('\n'));
  console.log(`long-press-scroll: ${results.length} 件 通過`);
} catch (e) {
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  console.log(notes.map((n) => `  測定  ${n}`).join('\n'));
  console.error(e.stack);
  process.exitCode = 1;
} finally {
  await page?.close().catch(() => {});
  await rig.close();
}
