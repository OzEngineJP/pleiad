// 長押しとスクロールの指を分ける（web/long-press.mjs）を、360px のタッチ端末（hasTouch・isMobile）と CDP の本物のタッチで確かめる。
//   チャットの会話（#log の発言）とチャンネルのスレッド（#chThread の投稿）の両方で:
//   - 縦にスクロールする指（すぐ動かす・少し置いてから動かす）では、押している間の見た目（.pressing）が一度も付かず、シートも開かない
//   - 同じ場所に置くと 150ms ほどで見た目が付き、500ms ほどでシートが開く
//   - 数 px の手ぶれでは取り消されない
//   - はじいたスクロールの直後に置いた指（惰性を止める指）は、そのまま置いても長押しにしない
//   長押しのメニューから文字を選ぶ・写す（「テキストを選択」のシート）を、同じ指で確かめる:
//   - 表の長押しでも発言（投稿）のメニューが開く。マウスの右クリックは、表では今までどおりブラウザーのメニュー
//   - 「テキストを選択」はシートのメニューだけにあり、コピーのすぐ下。押すと本文の写しのシートに替わり、OS の「コピー」で ✓ を見せて閉じる
//   - 写しを開いている間に返信が届いても選択は消えず、シートの中の長押し・スクロールでは何も起きない。外・取っ手・Esc・殻の戻るで閉じる
//   - コピーは、断られたら execCommand でやり直し、それも駄目なら行に「コピーできませんでした」と出して開いたまま
//   - 選んだ字と地の対比は、ライト・ダークとも 4.5:1 以上（段落・表・コード）
//   （headless の Chromium は長押しで OS の選択を始めないので、選択は DOM から作る。つまみと吹き出しは Android のエミュレーターで見る）
//   測った数（Chromium がスクロールに切り替えた指の距離・見た目とシートの時刻）は標準出力に出す。
// 実行: node tests/browser/long-press-scroll.mjs（PW_CORE・PW_CHROMIUM でブラウザーを指定できる。先に npm run build:web）
import { startRig, makeRoot, waitUntil, sleep, delegateChild, waitChildDone, openChildModal } from '../lib/child-modal-rig.mjs';

const results = [];
const notes = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail ?? '')}`); results.push(label); };

// 選ぶシートで見る本文（リンク・コード・表・段落）
const RICH = ['手順は [送り直しの仕様](https://example.com/spec) の `retry` に書いてあります。', '',
  '| 項目 | 今の値 |', '|---|---|', '| 送り直し | 3 回 |', '', '```js', 'const retries = 3;', '```', '', '表の後ろの段落です。'].join('\n');

const rig = await startRig({ tag: 'long-press-scroll' });
let page;
try {
  // 会話: 長い返答を何往復か（縦にスクロールできる長さ）
  const sessionId = await makeRoot(rig, `echo:${'長押しとスクロールを確かめる本文です。'.repeat(12)}`);
  for (let i = 0; i < 8; i++) await rig.client.runTurn({ sessionId, prompt: `echo:${i} 回目の返答。${'スクロールの指では縮まない。'.repeat(14)}` });
  await rig.client.runTurn({ sessionId, prompt: `echo:${RICH}` });
  // チャンネルのスレッド: 根と返信 30 件
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });   // チャンネルは bot の設定が入っているときだけ使える
  const channel = await invoke('channels.create', { name: '長押しの確認' });
  const root = await invoke('channels.post', { channelId: channel.id, text: 'スレッドの根の投稿です。' });
  for (let i = 0; i < 30; i++) await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `${i} 件目の返信です。${'長押しとスクロールを分けます。'.repeat(4)}` });

  const phone = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true, locale: 'ja-JP',
    permissions: ['clipboard-read', 'clipboard-write'] });
  page = await phone.newPage();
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

  // ---- 文字を選ぶ・写す
  const TABLE = '.table-wrap td';
  const sheet = () => page.locator('.pop.menu.menu-sheet:not(.text-sheet)');
  const textSheet = () => page.getByRole('dialog', { name: 'テキストを選択', exact: true });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText()).then((s) => s.replace(/\r\n/g, '\n'));
  // 押した所の真ん中に指を置いて離す。長押しの前に、スクロールの惰性が無いことを待つ
  async function press(locator, ms = 750) {
    await locator.scrollIntoViewIfNeeded();
    await sleep(400);
    const box = await locator.boundingBox();
    await hold(Math.round(box.x + Math.min(box.width / 2, 60)), Math.round(box.y + box.height / 2), ms);
    await touch('touchEnd');
    await sleep(150);
  }
  async function openText(target) {
    await press(target.locator(TABLE).first());
    await sheet().getByRole('menuitem', { name: 'テキストを選択', exact: true }).tap();
    await textSheet().waitFor();
    await sleep(300);   // 出てくる動きが終わるまで
  }
  // シートの表の後ろの段落を選ぶ（人がつまみで選んだ状態）
  const selectInSheet = () => page.evaluate(() => {
    const p = [...document.querySelectorAll('.text-sheet-body p')].find((n) => n.textContent.includes('表の後ろの段落'));
    getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 5);
    return String(getSelection());
  });
  const selected = () => page.evaluate(() => String(getSelection()));
  // 選んだ所に塗られた色の対比。既定の色は計算値に出ないので、空白（地）と塗りつぶしの字の真ん中の画素で測る（シートは写しなので、字を替えてよい）
  async function selectionContrast(selector) {
    const paint = async (char) => {
      const clip = await page.evaluate(({ selector, char }) => {
        const node = document.querySelector(`.text-sheet-body ${selector}`);
        node.textContent = char.repeat(3);
        node.scrollIntoView({ block: 'center' });
        getSelection().selectAllChildren(node);
        const box = getSelection().getRangeAt(0).getBoundingClientRect();
        return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: 1, height: 1 };
      }, { selector, char });
      const png = (await page.screenshot({ clip })).toString('base64');
      return page.evaluate(async (png) => {
        const ctx = new OffscreenCanvas(1, 1).getContext('2d');
        ctx.drawImage(await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob()), 0, 0);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, png);
    };
    const luminance = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ground = await paint('\u3000'), ink = await paint('█');
    const [dim, bright] = [luminance(ground), luminance(ink)].sort((a, b) => a - b);
    return { ground, ink, ratio: Number(((bright + 0.05) / (dim + 0.05)).toFixed(2)) };
  }
  /** @param {import('playwright-core').Locator} target 発言（投稿） @param {{ copy: string, raw: string, arrive: () => Promise<unknown> }} o arrive は返信が届く・描き直すこと */
  async function textChecks(name, target, { copy, raw, arrive }) {
    await press(target.locator(TABLE).first());
    check(await sheet().count() === 1, `${name}: 表の長押しでもメニューが開く`);
    const labels = (await sheet().locator('.li .lbl').allInnerTexts()).map((s) => s.trim());
    check(labels[labels.indexOf(copy) + 1] === 'テキストを選択', `${name}: 「テキストを選択」は「${copy}」のすぐ下`, labels);
    await sheet().getByRole('menuitem', { name: copy, exact: true }).tap();
    await waitUntil(async () => !await sheet().count(), 'コピーでメニューが閉じる', 3_000);
    check(await clipboard() === raw, `${name}: コピーで原文が写り、✓ の後に閉じる`, await clipboard());

    await openText(target);
    const seen = await page.evaluate(() => {
      const panel = document.querySelector('.text-sheet'), body = panel.querySelector('.text-sheet-body');
      const all = [...body.querySelectorAll('*')], html = all.filter((n) => n.namespaceURI.endsWith('xhtml'));
      const cell = body.querySelector('td').getBoundingClientRect(), box = panel.getBoundingClientRect();
      return {
        attributes: [...new Set(html.flatMap((n) => [...n.attributes].map((a) => a.name)))].filter((a) => a !== 'class' && a !== 'style'),
        active: all.filter((n) => n.localName.includes('-') || n.matches('a, button')).map((n) => n.localName),
        unselectable: html.filter((n) => getComputedStyle(n).userSelect !== 'text').map((n) => n.localName),
        cellInView: cell.top >= box.top && cell.bottom <= box.bottom,
        text: body.innerText,
      };
    });
    check(!seen.attributes.length && !seen.active.length, `${name}: 写しに id・data 属性・リンク・ボタンが無い`, seen);
    check(!seen.unselectable.length, `${name}: 写しの字はどこも選べる`, seen.unselectable);
    check(['送り直しの仕様', 'retry', '3 回', 'const retries = 3;', '表の後ろの段落です。'].every((s) => seen.text.includes(s)), `${name}: リンク・コード・表・段落の字が写しにある`, seen.text);
    check(seen.cellInView, `${name}: 長押しした表がシートの中に見えている`);
    check(await target.evaluate((n) => n.classList.contains('menu-open')), `${name}: シートを開いている間、元の発言に色が残る`);

    // 開いている間に描き直しが起きても、選択はそのまま。中の長押し・スクロールで、メニューは出ず、シートも閉じない
    check(await selectInSheet() === '表の後ろの', `${name}: シートの中の字を選べる`);
    await arrive();
    check(await selected() === '表の後ろの' && await textSheet().count() === 1, `${name}: 返信が届いて描き直しても選択は消えない`, await selected());
    const area = await page.locator('.text-sheet-body').boundingBox();
    const top = Math.round(Math.max(area.y, 300)) + 20;
    await drag(120, top + 160, -120);
    await sleep(300);
    await drag(120, top, 160);
    await sleep(300);
    check(await textSheet().count() === 1 && await selected() === '表の後ろの', `${name}: 選択中に上下へ引いても、シートは閉じず選択も残る`, await selected());
    await sleep(300);
    await clear();
    await hold(120, top + 40, 750);
    await touch('touchEnd');
    log = await entries();
    check(await sheet().count() === 0 && !log.some((e) => e.kind === 'hint' || (e.kind === 'contextmenu' && !e.trusted)), `${name}: シートの中の長押しでは、発言のメニューも長押しの処理も走らない`, log.filter((e) => e.kind !== 'move'));

    // OS の「コピー」は copy の出来事を起こす（headless では Ctrl+C が同じ出来事になる）
    await selectInSheet();
    await page.keyboard.press('Control+C');
    await textSheet().getByRole('status').filter({ hasText: 'コピーしました' }).waitFor();
    check(await clipboard() === '表の後ろの', `${name}: 選んだ字だけが写り、「コピーしました」と出る`, await clipboard());
    await waitUntil(async () => !await textSheet().count(), 'コピーの後にシートが閉じる', 3_000);
    check(await selected() === '' && !await target.evaluate((n) => n.classList.contains('menu-open')), `${name}: 閉じたら選択も元の発言の色も残らない`);
  }
  // 部品の動き（コピーが断られたとき・閉じ方）は、チャットの発言だけで見る。スレッドも同じ部品
  async function partChecks(name, target, { copy, raw }) {
    // 断られたら execCommand でやり直す。それも駄目なら行に出して開いたまま
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')); });
    await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['前の中身'], { type: 'text/plain' }) })]));
    await press(target.locator(TABLE).first());
    await sheet().getByRole('menuitem', { name: copy, exact: true }).tap();
    await waitUntil(async () => !await sheet().count(), 'やり直したコピーでメニューが閉じる', 3_000);
    check(await clipboard() === raw, `${name}: writeText が断られても、やり直して原文が写る`, await clipboard());
    await page.evaluate(() => { window.__exec = document.execCommand; document.execCommand = () => false; });
    await press(target.locator(TABLE).first());
    await sheet().getByRole('menuitem', { name: copy, exact: true }).tap();
    const failed = sheet().getByRole('menuitem', { name: 'コピーできませんでした', exact: true });
    await failed.waitFor();
    await sleep(900);
    check(await failed.count() === 1 && await sheet().locator('.li.done').count() === 0, `${name}: 写せなければ行に「コピーできませんでした」と出し、✓ は出さず開いたまま`);
    await page.evaluate(() => { document.execCommand = window.__exec; delete navigator.clipboard.writeText; });
    await failed.tap();
    await waitUntil(async () => !await sheet().count(), 'もう一度押すと写せて閉じる', 3_000);

    // OS の「すべて選択」はページ全体を選ぶ（headless では Ctrl+A が同じ命令になる）。写るのはシートの本文だけ
    await openText(target);
    const body = await page.locator('.text-sheet-body').innerText();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+C');
    await waitUntil(async () => !await textSheet().count(), 'すべて選んで写した後にシートが閉じる', 3_000);
    const words = (s) => s.split(/\s+/).filter(Boolean).join(' ');
    check(words(await clipboard()) === words(body), `${name}: 「すべて選択」で写るのは、シートの本文だけ`, await clipboard());
    await sleep(700);

    await openText(target);
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      for (const selector of ['p', 'th', 'td', 'pre code']) {
        const painted = await selectionContrast(selector);
        notes.push(`選んだ字の対比 ${colorScheme} ${selector} ${JSON.stringify(painted)}`);
        check(painted.ratio >= 4.5, `${name}: 選んだ字が読める（${colorScheme} ${selector}）`, painted);
      }
    }
    await page.emulateMedia({ colorScheme: null });
    await page.keyboard.press('Escape');
    await waitUntil(async () => !await textSheet().count(), '色を見た後にシートが閉じる', 3_000);
    await sleep(700);

    for (const [way, close] of [
      ['シートの外', () => page.touchscreen.tap(180, 20)],
      ['取っ手を下へ', async () => { const box = await page.locator('.text-sheet .sheet-grab').boundingBox(); await drag(Math.round(box.x + box.width / 2), Math.round(box.y + 2), 160); }],
      ['Esc', () => page.keyboard.press('Escape')],
      ['殻の戻る', () => page.evaluate(() => window.dispatchEvent(new Event('plyremote:back', { cancelable: true })))],
    ]) {
      await openText(target);
      await close();
      await waitUntil(async () => !await textSheet().count(), `${way}でシートが閉じる`, 3_000);
      check(await target.count() === 1, `${name}: ${way}でシートだけが閉じる`);
      await sleep(700);   // 閉じた指の後の click を捨てる間
    }
  }
  let log;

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
  const chatAnswer = page.locator('#log .m.ai').filter({ has: page.locator('.table-wrap') }).last();
  await partChecks('チャット', chatAnswer, { copy: '返答をコピー', raw: RICH });
  await textChecks('チャット', chatAnswer, {
    copy: '返答をコピー', raw: RICH, arrive: async () => {
      await rig.client.runTurn({ sessionId, prompt: 'echo:開いている間に届いた返答。' });
      await page.locator('#log .m.ai', { hasText: '開いている間に届いた返答。' }).first().waitFor({ state: 'attached' });
    },
  });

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
  const rich = await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: RICH });
  await textChecks('スレッド', page.locator(`#chThread .post[data-post-id="${rich.id}"]`), {
    copy: 'コピー', raw: RICH, arrive: async () => {
      await invoke('channels.edit', { channelId: channel.id, postId: rich.id, text: `${RICH}\n\n書き足し` });
      const next = await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: '開いている間に届いた返信。' });
      await page.locator(`#chThread .post[data-post-id="${next.id}"]`).waitFor({ state: 'attached' });
      await page.locator(`#chThread .post[data-post-id="${rich.id}"]`, { hasText: '書き足し' }).waitFor({ state: 'attached' });
      await invoke('channels.edit', { channelId: channel.id, postId: rich.id, text: RICH });
      await page.locator(`#chThread .post[data-post-id="${rich.id}"]`).filter({ hasNotText: '書き足し' }).waitFor({ state: 'attached' });
    },
  });

  // ---- マウス: 表の右クリックはブラウザーのメニューのまま。発言のメニューに「テキストを選択」は無い
  const pc = rig.page;
  await pc.goto(rig.url, { waitUntil: 'load' });
  await pc.waitForSelector('html[data-agent-gate=off]');
  await pc.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await pc.locator(`#groups .row[data-session="${sessionId}"]`).click();
  const answer = pc.locator('#log .m.ai').filter({ has: pc.locator('.table-wrap') }).last();
  await answer.locator('td').first().click({ button: 'right' });
  check(await pc.locator('.pop.msg-menu').count() === 0, 'マウス: 表の右クリックでは発言のメニューを出さない');
  await answer.locator('p').last().click({ button: 'right' });
  await pc.locator('.pop.msg-menu').waitFor();
  check(await pc.getByRole('menuitem', { name: '返答をコピー' }).count() === 1 && await pc.getByRole('menuitem', { name: 'テキストを選択' }).count() === 0, 'マウス: 発言のメニューに「テキストを選択」は無い');
  await pc.keyboard.press('Escape');

  // ---- 作業のダイアログの子の会話: シートはダイアログの上に出て、殻の戻るはシートから閉じる
  const child = await delegateChild(rig, sessionId, { title: '子の会話', task: `echo:${RICH}` });
  await waitChildDone(rig, child.taskId);
  await openChildModal(rig, sessionId, child.taskId);
  await pc.setViewportSize({ width: 390, height: 760 });
  await pc.locator('#workBody .m.ai').filter({ has: pc.locator('.table-wrap') }).last().locator('p').last().click({ button: 'right' });
  await pc.getByRole('menuitem', { name: 'テキストを選択' }).click();
  await pc.locator('#workDialog .text-sheet').waitFor();
  check((await pc.locator('.text-sheet-body').innerText()).includes('const retries = 3;'), '子の会話: ダイアログの上に「テキストを選択」のシートが出る');
  const back = () => pc.evaluate(() => { window.dispatchEvent(new Event('plyremote:back', { cancelable: true })); return document.getElementById('workDialog').open; });
  check(await back() && await pc.locator('.text-sheet').count() === 0, '子の会話: 殻の戻るは、ダイアログを残してシートを閉じる');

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
