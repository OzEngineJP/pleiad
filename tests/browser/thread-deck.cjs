// playwright-cli run-code --filename=tests/browser/thread-deck.cjs
// スレッドと空間モデル: 3 つの幅・右パネルの開閉・✕・動き（と動きを減らす設定）・
// スクロール位置と下書きの保持・ほかのスレッドへの切り替え・承認のカード・［止める］と書き足し・道具の行・可視化のインライン・見出しの出し分け・
// ［流れ｜スレッド］の境目（ドラッグ・範囲の端・復元・キーボード・ダブルクリック・split 以外で隠す）。
// Open an isolated PLEIAD_BACKENDS=fake server first (port 7436, token thread-deck-test):
//   PLEIAD_BACKENDS=fake PLEIAD_FAKE_USAGE=1 PLEIAD_FAKE_SLOW_STEER=1 PLEIAD_WORKTREES=off PLEIAD_LOCALE=ja PLEIAD_TOKEN=thread-deck-test PLEIAD_PORT=7436 PLEIAD_DATA=<一時の置き場> node core/server.mjs
// Never run against live data. bot・チャンネル・スレッドは本物の操作（bots.create・channels.post ほか）で作り、fake の bot が本当に走る。
// bot の途中の様子（本文の差し替え・提示）だけは、サーバーから届く形の出来事（channelPost）をページの WebSocket へ流して確かめる。
async (page, { url = 'http://127.0.0.1:7436/?token=thread-deck-test' } = {}) => {
  const results = [];
  const run = async () => {
  const check = (ok, label, detail) => { if (!ok) throw Error(label + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); results.push(label); };
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  const sleep = (ms) => page.waitForTimeout(ms);
  const until = async (fn, label, ms = 20000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(80); }
    throw Error('timeout: ' + label + ' ' + JSON.stringify(last ?? null).slice(0, 300));
  };

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(url);
  // ---- 準備: WebSocket を包む（出来事を流せる・invoke と WS コマンドを呼べる・送ったコマンドを控える）
  await page.addInitScript(() => {
    if (window.__tdWrapped) return;
    window.__tdWrapped = true;
    window.__sockets = [];
    window.__sent = [];
    window.__withdrawn = new Set();
    window.__calls = new Map();
    const Orig = WebSocket;
    window.WebSocket = class extends Orig {
      constructor(...a) { super(...a); window.__sockets.push(this); }
      set onmessage(fn) {
        super.onmessage = fn && ((e) => {
          try {
            const m = JSON.parse(e.data);
            if (m.kind === 'event' && m.event?.type === 'channelPost' && m.event.op === 'withdraw') window.__withdrawn.add(m.event.post.id);
            const call = m.kind === 'response' ? window.__calls.get(m.id) : null;
            if (call) { window.__calls.delete(m.id); if (m.ok) call.res(m.result); else call.rej(new Error(String(m.error))); return; }
          } catch {}
          return fn(e);
        });
      }
      get onmessage() { return super.onmessage; }
      send(d) {
        try { const m = JSON.parse(d); if (m.kind === 'command') window.__sent.push({ command: m.command, args: m.args }); } catch {}
        return super.send(d);
      }
    };
    window.__deliver = (event) => window.__sockets.at(-1).dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ kind: 'event', event }) }));
    const call = (command, args) => new Promise((res, rej) => {
      const id = 't' + Math.random().toString(36).slice(2);
      window.__calls.set(id, { res, rej });
      window.__sockets.at(-1).send(JSON.stringify({ kind: 'command', command, id, args }));
    });
    window.__rpc = (op, args = {}) => call('invoke', { op, args });
    window.__cmd = call;
    // deck の状態が替わるたびの記録（動いたか・切り替えで動かなかったかを見る）
    window.__moving = 0;
    new MutationObserver((records) => {
      for (const r of records) if (r.target.classList?.contains('moving') && !(r.oldValue ?? '').includes('moving')) window.__moving++;
    }).observe(document, { attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true });
  });
  await page.reload();
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1);
  const deliver = (event) => page.evaluate((e) => window.__deliver(e), event);
  const rpc = (op, args) => page.evaluate(([o, a]) => window.__rpc(o, a), [op, args]);
  const cmd = (command, args) => page.evaluate(([c, a]) => window.__cmd(c, a), [command, args]);
  // 新しいデータの置き場では、bot が切れていて初回設定の画面が出る。偽の裏側で設定を済ませ、bot をオンにして開き直す（済んでいれば何も変わらない）
  await cmd('authLogin', { backend: 'fake' }).catch(() => {});
  await cmd('completeSetup', { backend: 'fake' }).catch(() => {});
  await rpc('settings.set', { key: 'botEnabled', value: true });
  await page.reload();
  await later.click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1 && document.getElementById('channelsView'));
  // 場所の移動はアドレスのハッシュ（#pleiad/channels/channel/<チャンネル>[/<スレッド>]）。channels:show の出来事は、もう受け付けない
  const hashOf = (channelId, threadId) => `#pleiad/channels/channel/${encodeURIComponent(channelId)}${threadId ? '/' + encodeURIComponent(threadId) : ''}`;
  const goChannel = (channelId) => page.evaluate((h) => { location.hash = h; }, hashOf(channelId));

  // ---- 準備: bot とチャンネルとスレッド（本物の操作で）
  const bots = (await rpc('bots.list')).bots ?? [];
  const owl = bots.find((b) => b.name === 'Owl') ?? await rpc('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const lynx = bots.find((b) => b.name === 'Lynx') ?? await rpc('bots.create', { name: 'Lynx', icon: '🐺', backend: 'fake', persona: '負荷試験が得意' });
  const chName = 'checkout-perf';
  const ch = (await rpc('channels.list')).channels?.find((c) => c.name === chName) ?? await rpc('channels.create', { name: chName, purpose: 'p95 を 300ms 以下に戻す', members: [owl.id, lynx.id] });
  const readThread = (threadId) => rpc('channels.read', { channelId: ch.id, threadId });
  const turnPosts = async (threadId, state) => (await readThread(threadId)).posts.filter((p) => p.turn && (!state || p.state === state));
  const ROOT = 'v2.14.0 から /api/checkout の p95 が 480ms に上がってる。原因を調べて直して';
  // ファイルのリンクは、サーバーの OS のパスで書き、実在するファイルを指す（Windows は POSIX のパスを「ドライブ名がありません」と断り、無いファイルは開けない）。
  // 試験のサーバーはこのブラウザーと同じ PC なので、OS にもともとある小さな文書を使う（リンクの表示名は promotions.ts のまま）
  const FILE = (await page.evaluate(() => /Windows/i.test(navigator.userAgent))) ? 'C:/Windows/win.ini' : '/etc/hosts';
  const DONE = { steps: [
    { text: '調べて直します。' },
    { tool: 'Bash', input: { command: 'npm run metrics -- --route /api/checkout' }, result: 'p95 480ms', ms: 40 },
    { tool: 'Read', input: { file_path: FILE }, result: 'export async function applyPromotions() {}', ms: 40 },
    { tool: 'Grep', input: { pattern: 'pricing.quote(' }, result: '3 matches', ms: 40 },
    { tool: 'Edit', input: { file_path: FILE, old_string: 'quote(', new_string: 'quoteMany(' }, result: 'ok', ms: 40 },
    { text: `直しました。変えたのは [promotions.ts](${FILE}) です。p95 は 480ms → **296ms**。` },
  ] };
  const ASK = (cmdline) => ({ steps: [
    { text: '本番相当の設定で負荷試験を準備しました。実行には承認が必要です。' },
    { tool: 'Bash', input: { command: cmdline }, ask: true, result: 'done', ms: 40 },
    { text: '回しました。' },
  ] });
  // A は、bot がまだ話していないうちに人の返信を足してログを長くし（@ の無い人の投稿は、そのスレッドで最後に話した bot を起こすので）、最後の返信の @Owl で起こす
  const A = await rpc('channels.post', { channelId: ch.id, text: ROOT });
  for (let i = 0; i < 28; i++) await rpc('channels.post', { channelId: ch.id, threadId: A.id, text: `追加の確認 ${i + 1}: 負荷試験の結果を見て、キャッシュの効き方も確かめたい。` });
  const askA = await rpc('channels.post', { channelId: ch.id, threadId: A.id, text: `@Owl steps:${JSON.stringify(DONE)}` });
  await until(async () => (await turnPosts(A.id, 'done')).length, 'A done');
  await rpc('channels.edit', { channelId: ch.id, postId: askA.id, text: '@Owl 原因を調べて直して' });
  // スレッドの題は、最初の返答の後に AI が付ける（偽の裏側では「応答: …」）。見出しの検査は題が決まっている前提なので、人が付けた題（AI の題より優先される）で固定する
  const titleOf = (id, text) => rpc('channels.setThreadTitle', { channelId: ch.id, threadId: id, title: text.replace(/^@\w+ /, '') });
  await titleOf(A.id, ROOT);
  const B = await rpc('channels.post', { channelId: ch.id, text: `@Lynx steps:${JSON.stringify(ASK('npm run bench -- --target prod-like'))}` });
  await until(async () => (await turnPosts(B.id, 'waiting')).length, 'B waiting');
  await rpc('channels.edit', { channelId: ch.id, postId: B.id, text: '@Lynx 修正が入ったら checkout だけもう一度回して。本番相当の設定で' });
  await titleOf(B.id, '@Lynx 修正が入ったら checkout だけもう一度回して。本番相当の設定で');
  const C = await rpc('channels.post', { channelId: ch.id, text: '@Owl slow' });
  await until(async () => (await turnPosts(C.id, 'working')).length, 'C working');
  await rpc('channels.edit', { channelId: ch.id, postId: C.id, text: '@Owl カートの見積もりを一括にしたい。まず今の呼び出しを洗い出して' });
  await titleOf(C.id, '@Owl カートの見積もりを一括にしたい。まず今の呼び出しを洗い出して');
  const owlSessionA = (await readThread(A.id)).threads[0].sessions[owl.id];

  // ---- 計測の道具
  const dk = () => page.evaluate(() => {
    const rect = (el) => { const r = el?.getBoundingClientRect(); return r ? { l: r.left, w: r.width, r: r.right } : null; };
    const vis = (el) => (el ? getComputedStyle(el).visibility : null);
    const deck = document.getElementById('chDeck');
    return { deck: deck?.dataset.deck, moving: deck?.classList.contains('moving'), dl: rect(deck), feed: rect(document.getElementById('chFeed')), thread: rect(document.getElementById('chThread')),
      feedVis: vis(document.getElementById('chFeed')), threadVis: vis(document.getElementById('chThread')), panel: document.body.classList.contains('file-preview-open'),
      feedInert: document.getElementById('chFeed')?.inert, threadInert: document.getElementById('chThread')?.inert, vw: innerWidth };
  });
  const settled = () => until(async () => !(await dk()).moving, 'settled');
  // 板の動きは、クリックの約 38ms 後に始まり約 234ms で止まる（非同期）。クリックの直後に同期で測ると取れないので、
  // クリックの後の毎フレームの様子（動いている印・スレッドの左端・流れの幅）を記録して、あとで調べる
  const movingCount = () => page.evaluate(() => window.__moving);
  const sample = (selector, ms = 900) => page.evaluate(([sel, span]) => new Promise((resolve) => {
    const frames = [];
    const t0 = performance.now();
    const frame = () => {
      frames.push({ t: performance.now() - t0, moving: document.getElementById('chDeck').classList.contains('moving'),
        th: document.getElementById('chThread').getBoundingClientRect().left, feed: document.getElementById('chFeed').getBoundingClientRect().width });
      if (performance.now() - t0 < span) requestAnimationFrame(frame); else resolve(frames);
    };
    document.querySelector(sel).click();
    requestAnimationFrame(frame);
  }), [selector, ms]);
  // 動きが始まるのを待ってから、止まるのを待つ（始まる前に「止まっている」と見ないため）。before は動きの始まった数
  const slid = async (before, label) => {
    await until(async () => (await movingCount()) > before, `slide started: ${label}`);
    await settled();
  };
  // 右パネルを閉じる。統合ブラウザーの右パネルの閉じるボタンは非同期で出る（狭い幅では「会話へ戻る」ボタンに替わる）
  const closePanel = async () => {
    const before = await movingCount();
    await page.locator('#filePreview .bu-panel-close:not([hidden])').click();
    await slid(before, 'close panel');
  };
  const open = async (id) => {   // 流れの要約の行を押して、スレッドを開く（本物の入口）
    await page.locator(`#chFeed .post[data-post-id="${id}"] .thread-summary`).click();
    await page.locator('#chThread .post').first().waitFor();
  };
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

  // ================================================================ 1280 ［流れ｜スレッド］
  await goChannel(ch.id);
  await page.locator('#chFeed .post .thread-summary').first().waitFor();
  await settled();   // 前に開いていたスレッドを閉じる動き（新しい置き場で最初に開くときも）が止まってから測る
  let s = await dk();
  check(s.deck === 'feed' && near(s.feed.w, s.dl.w) && s.threadVis === 'hidden' && s.threadInert === true, 'with no thread open the feed has the whole window and the thread board is hidden', s);
  check(await page.locator('#chFeedComposer .crow').isVisible(), 'the feed composer is open (not folded) while the feed is alone');
  const feedHead = await page.evaluate(() => ({ inFeed: !!document.querySelector('#chFeed > .top'), title: document.getElementById('channelsPageTitle').textContent }));
  check(feedHead.inFeed && feedHead.title.includes('checkout-perf'), 'the channel heading sits at the head of the feed board');

  await open(A.id);
  await settled();
  s = await dk();
  check(s.deck === 'split' && near(s.feed.w / s.dl.w, 0.4, 0.02) && near(s.thread.w / s.dl.w, 0.6, 0.02) && near(s.thread.l, s.feed.r), 'opening a thread shows [feed 4 | thread 6] side by side');
  check(s.threadVis === 'visible' && s.feedVis === 'visible' && s.threadInert === false, 'both boards are visible and live in split');
  const head = await page.evaluate(() => ({ chan: getComputedStyle(document.querySelector('.th-chan')).display, title: document.getElementById('thTitleEdit').value, sep: !!document.querySelector('.th-sep') }));
  check(head.chan === 'none' && head.sep && head.title.startsWith('v2.14.0 から') && !head.title.startsWith('@'), 'while the feed is on the left the heading is just "› thread title" (no channel name, no leading @)');
  check(await page.evaluate(() => document.activeElement?.id === 'thPrompt'), 'focus goes to the thread composer when a thread opens');
  const lastReply = (await readThread(A.id)).posts.at(-1);
  const lastReplyAt = lastReply.at;
  check(await page.locator(`#chThread [data-post-id="${lastReply.id}"]`).evaluate(post => {
    const log = post.closest('.th-log').getBoundingClientRect();
    const box = post.getBoundingClientRect();
    return box.top < log.bottom && box.bottom > log.top;
  }), 'the latest reply is in view when the thread opens');
  await page.waitForFunction(([cid, tid, at]) => window.__sent.some((c) => c.command === 'invoke' && c.args.op === 'channels.markRead' && c.args.args.channelId === cid && c.args.args.threadId === tid && c.args.args.at >= at), [ch.id, A.id, lastReplyAt]);
  check(true, 'while you read at the bottom, the opened thread is marked read up to its last reply');
  const fold = await page.evaluate(() => {
    const row = document.querySelector('#chFeedComposer .crow');
    const composer = document.getElementById('chFeedComposer');
    return { row: getComputedStyle(row).display, h: composer.getBoundingClientRect().height, deck: document.getElementById('chDeck').dataset.deck,
      moving: document.getElementById('chDeck').classList.contains('moving'), focusWithin: composer.matches(':focus-within'), active: document.activeElement?.id ?? null };
  });
  // 落ちたときに、畳まれなかった理由（焦点が流れの入力欄へ移った・動きの途中・高さ）が分かるように、見た状態を添える
  check(fold.row === 'none' && fold.h < 70, 'the feed composer folds to one line while the thread is open (it opens only when you click it)', fold);
  await page.locator('#chFeedPrompt').click();
  check(await page.locator('#chFeedComposer .crow').isVisible(), 'clicking the folded feed composer opens it');
  await page.locator('#thPrompt').click();
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#chFeedComposer .crow')).display) === 'none', 'it folds again when focus returns to the thread');
  check(await page.locator(`#chFeed .post[data-post-id="${A.id}"][data-open]`).count() === 1, 'the open thread card in the feed is marked as selected');
  const selectedBg = await page.locator(`#chFeed .post[data-post-id="${A.id}"]`).evaluate((node) => getComputedStyle(node).backgroundColor);
  check(selectedBg !== 'rgba(0, 0, 0, 0)', 'the selected card has a background');

  // ---- スレッドの中身
  // 1 回のスクロールで 1 ページずつ増える。追加後は読んでいた位置に戻るので、再び上端へ動かす。
  const firstReply = page.locator('#chThread .post-body').filter({ hasText: '追加の確認 1:' }).first();
  const threadPosts = page.locator('#chThread .post');
  check(await firstReply.count() === 0, 'the oldest reply is not loaded on opening');
  while (!await firstReply.count() && await threadPosts.count() < 31) {
    const count = await threadPosts.count();
    await page.locator('#chThread .th-log').evaluate(log => { log.scrollTop = 0; });
    await threadPosts.nth(count).waitFor();
  }
  await firstReply.waitFor();
  // 返信の数・並びは、手前の頁を足して描き直した後の値。最初の返信の本文が見えた時点で一度だけ見ず、画面がその状態になるのを待つ（20 秒）。ならなければ、最後に見た状態を添えて落ちる
  const readBody = () => page.evaluate(() => ({
    posts: [...document.querySelectorAll('#chThread .post')].map((n) => n.dataset.postId),
    rdiv: document.querySelector('.th-rdiv')?.textContent ?? null,
    open: [...document.querySelectorAll('#chThread .th-open')].length,
  }));
  const bodyOk = (b) => b.posts[0] === A.id && b.rdiv === '30 件の返信' && b.open === 0;
  let body = await readBody();
  for (const end = Date.now() + 20000; !bodyOk(body) && Date.now() < end;) { await sleep(80); body = await readBody(); }
  check(body.posts[0] === A.id && body.rdiv === '30 件の返信' && body.open === 0, 'the thread shows the root post first, then the replies, with the reply count (no「会話を開く →」under the reply: the thread is the conversation)', { ...body, root: A.id, n: body.posts.length });
  // 道具の行は返事の下の畳んだ「作業ログ」の中。最初は閉じていて、見出しに道具の数が出る
  await page.waitForFunction(() => document.querySelector('#chThread .th-worklog .th-worklog-head'));
  const log = await page.evaluate(() => { const d = document.querySelector('#chThread .th-worklog'); const body = d.closest('.post-main').querySelector('.post-body'); return { open: d.open, head: d.querySelector('.th-worklog-head').textContent, below: !!(body.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING) }; });
  check(!log.open && log.head === '作業ログ · ツール 4 件' && log.below, 'the tool rows sit in a folded「作業ログ」under the reply (closed at first, with the tool count)');
  await page.locator('#chThread .th-worklog-head').first().click();
  check(await page.locator('#chThread .th-worklog').first().evaluate((d) => d.open), 'clicking「作業ログ」opens it');
  // 作業ログの中身は、開くまで描かれない（遅延）。開いてから待つ
  await page.waitForFunction(() => document.querySelector('#chThread .th-worklog .th-tools .bundle'));
  const tools = await page.evaluate(() => { const b = document.querySelector('#chThread .th-tools .bundle'); return { n: b.dataset.n, label: b.querySelector('.rhead .mix')?.textContent, same: !!b.bundle }; });
  check(tools.n === '4' && tools.label === 'ツール実行' && tools.same, "the bot's reply carries the same collapsed tools row as Chats (「ツール実行 4」)");
  check(await page.locator('#chThread .th-tools .bundle .hist .hi.hid').count() === 4, 'the tool rows start folded');
  await page.locator('#chThread .th-tools .bundle .rhead').click();
  await page.waitForFunction(() => document.querySelectorAll('#chThread .th-tools .bundle .hist .hi:not(.hid)').length === 4);
  check(true, 'clicking the tools row opens all the tool calls');
  await sleep(700);   // まとまりが開く間（約 540ms）は、見出しの位置を保つためにスクロールを直す。落ち着いてから測る
  check(await page.locator('.th-band, .th-band-tokens, .th-stop').count() === 0 && !(await page.locator('#chThread').textContent()).includes('トークン'), 'there is no band under the log any more (no tokens, no context %, no stop band)');
  const turnA = (await turnPosts(A.id))[0];
  check(await page.locator(`#chThread [data-post-id="${turnA.id}"] a.file-link, #chThread [data-post-id="${turnA.id}"] .post-body a`).count() >= 1, 'a file path in the reply is a link');
  check(await page.locator('#chThread .post-tool.reply').first().evaluate((n) => getComputedStyle(n).display) !== 'none', 'the reply tool is shown inside the thread with a fine pointer (it picks the post to answer; touch uses the menu)');

  // ---- 右パネルのリンクの基準は、そのスレッドの bot の会話
  const s0 = await dk();
  const logBox = await page.evaluate(() => { const l = document.querySelector('#chThread .th-log'); l.scrollTop = Math.min(300, l.scrollHeight); return { top: l.scrollTop, max: l.scrollHeight - l.clientHeight }; });
  check(logBox.max > 200 && logBox.top > 100, 'the thread log is long enough to scroll');
  await page.locator('#thPrompt').click();
  await page.keyboard.type('下書きです');
  await page.evaluate(() => { window.__nodes = { thread: document.getElementById('chThread'), log: document.querySelector('#chThread .th-log'), input: document.getElementById('thPrompt') }; window.__moving = 0; });
  const scrollBefore = await page.evaluate(() => document.querySelector('#chThread .th-log').scrollTop);

  // ================================================================ 右パネルを開く → ［スレッド｜道具］
  // 読んでいる位置を動かさないよう、リンクは画面へ送らずに押す（Playwright の click は見えるところまでスクロールする）
  const dl0 = (await dk()).dl.l;
  const open1 = await sample(`#chThread [data-post-id="${turnA.id}"] .post-body a`);
  check(open1.some((f) => f.moving && f.th > dl0 + 40) && !open1.at(-1).moving, 'opening the right panel slides the thread board left (it is seen mid-motion within the first frames)', open1.filter((f) => f.moving).slice(0, 3));
  await settled();
  s = await dk();
  check(s.panel && s.deck === 'solo' && near(s.thread.l, s.dl.l) && near(s.thread.w, s.dl.w), 'the right panel open → the thread alone fills the window and the tool panel sits to its right');
  check(s.feedVis === 'hidden' && s.feedInert === true && s.feed.r <= s.dl.l + 2, 'the feed slid out to the left and is hidden');
  const crumb = await page.evaluate(() => ({ chan: getComputedStyle(document.querySelector('.th-chan')).display, text: document.querySelector('.th-crumb').textContent.replace(/\s+/g, '') }));
  check(crumb.chan !== 'none' && crumb.text.startsWith('#checkout-perf›'), 'with the thread alone the heading is "# channel › thread title"');
  const kept = await page.evaluate((before) => ({ same: window.__nodes.thread === document.getElementById('chThread') && window.__nodes.log === document.querySelector('#chThread .th-log') && window.__nodes.input === document.getElementById('thPrompt'),
    top: window.__nodes.log.scrollTop, before, value: window.__nodes.input.value }), scrollBefore);
  check(kept.same && near(kept.top, kept.before, 80) && kept.value === '下書きです', 'sliding keeps the very same DOM: the scroll position stays (only text re-wrapping moves it a little) and the draft is unchanged', kept);
  check(await page.evaluate(() => window.__moving) >= 1, 'the slide is the deck mid-motion state (transform), not a rebuild');
  const fetched = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('/file-preview?')));
  check(fetched.some((n) => n.includes(`sessionId=${owlSessionA}`)), "the right panel works from the thread bot's conversation (cwd basis)", fetched);
  await closePanel();
  s = await dk();
  check(!s.panel && s.deck === 'split' && near(s.feed.w / s.dl.w, 0.4, 0.02) && s.feedVis === 'visible' && s.feedInert === false, 'closing the right panel slides the window back to [feed | thread]');
  const kept2 = await page.evaluate((before) => ({ same: window.__nodes.thread === document.getElementById('chThread') && window.__nodes.input === document.getElementById('thPrompt'), top: window.__nodes.log.scrollTop, before, value: window.__nodes.input.value }), scrollBefore);
  check(kept2.same && near(kept2.top, kept2.before, 80) && kept2.value === '下書きです', 'and the scroll position and draft are still the same after coming back', kept2);

  // ================================================================ ほかのスレッドへ（板は動かさず中身だけ入れ替える）
  await page.evaluate(() => { window.__moving = 0; });
  const leftBefore = (await dk()).thread.l;
  await open(B.id);
  await sleep(250);
  s = await dk();
  const swapped = await page.evaluate(() => ({ title: document.getElementById('thTitleEdit').value, same: window.__nodes.thread === document.getElementById('chThread'), moving: window.__moving,
    marks: [...document.querySelectorAll('#chFeed .post[data-open]')].map((n) => n.dataset.postId), draft: document.getElementById('thPrompt').value }));
  check(s.deck === 'split' && near(s.thread.l, leftBefore) && swapped.same && swapped.moving === 0, 'picking another thread in the feed keeps the board still (no motion) and only swaps the contents');
  check(swapped.title.startsWith('修正が入ったら') && swapped.marks.join() === B.id, 'the heading follows and the selected card moves to the other thread');
  check(swapped.draft === '', "each thread keeps its own draft (A's draft is not carried to B)");
  await open(A.id);
  await page.waitForFunction(() => document.getElementById('thPrompt').value === '下書きです');
  check(true, "going back to the first thread brings its draft back");

  // ================================================================ 承認のカード（B のスレッド）
  await open(B.id);
  const card = page.locator('#chThread .th-perms .mw .card');
  await card.first().waitFor({ timeout: 8000 });
  const cardInfo = await page.evaluate(() => ({ head: document.querySelector('#chThread .th-perms .card-head')?.textContent, buttons: [...document.querySelectorAll('#chThread .th-perms .card-actions button')].map((b) => b.textContent.trim()),
    stop: document.getElementById('thAbort') && !document.getElementById('thAbort').hidden }));
  check(cardInfo.head.includes('承認を待っている') && cardInfo.head.includes('Bash') && cardInfo.buttons.includes('許可') && cardInfo.buttons.includes('拒否'), 'a thread waiting for approval shows the same approval card as Chats, inside the thread');
  check(cardInfo.stop, 'while a bot waits for you the ■ beside send is shown (the same stop as Chats)');
  await page.locator('#chThread .th-perms .card-actions button', { hasText: '許可' }).last().click();
  await page.waitForFunction(() => document.querySelector('#chThread .th-perms .mw.done, #chThread .th-perms .card.done'));
  const resolved = await page.evaluate(() => window.__sent.filter((c) => c.command === 'resolvePermission').length);
  check(resolved === 1, 'pressing 許可 in the thread sends the same resolvePermission command');
  await until(async () => (await turnPosts(B.id, 'done')).length, 'B done after approval');
  await page.waitForFunction(() => /回しました。/.test(document.getElementById('chThread').textContent));
  check(true, 'the turn continues after approval and the reply lands in the thread');
  // 別の画面（ここでは WS コマンド）で答えた承認のカードは外れる
  const B2 = await rpc('channels.post', { channelId: ch.id, text: `@Lynx steps:${JSON.stringify(ASK('npm run bench -- --target staging'))}` });
  await until(async () => (await turnPosts(B2.id, 'waiting')).length, 'B2 waiting');
  await rpc('channels.edit', { channelId: ch.id, postId: B2.id, text: '@Lynx staging でも回して' });
  await open(B2.id);
  await card.first().waitFor({ timeout: 8000 });
  const pendingId = await page.evaluate(() => [...document.querySelectorAll('#chThread .th-perms .mw')].length);
  check(pendingId === 1, 'the second approval card shows up');
  const permId = await page.locator('#chThread .th-perms .mw').getAttribute('data-key');
  await cmd('resolvePermission', { id: permId.slice('perm:'.length), allow: true });
  await page.waitForFunction(() => document.querySelectorAll('#chThread .th-perms .mw').length === 0, null, { timeout: 8000 });
  check(true, 'an approval answered elsewhere (another screen) removes the card from the thread');

  // ================================================================ 作業中: 書き足し・［止める］
  await open(C.id);
  await page.waitForFunction(() => { const b = document.getElementById('thAbort'); return b && !b.hidden; });
  const thinking = await page.evaluate(() => { const r = document.querySelector('#chThread .post-state.working'); return { text: r?.textContent.replace(/\s+/g, ' ').trim(), clock: !!r?.querySelector('.post-state-clock'), band: !!document.querySelector('.th-band') }; });
  check(/^(考えている|書いている)\s*·\s*(\d+ 分 )?\d+ 秒$/.test(thinking.text ?? '') && thinking.clock && !thinking.band,'a working bot shows one line in the reply spot「考えている · 12 秒」(no band, no "...")', thinking);
  check(await page.locator('#thPrompt').getAttribute('placeholder').then((p) => p.includes('作業中でも Owl に届きます')), 'the thread composer says it reaches the working bot (steer)');
  // 書き足しを受けると、まだ何も書いていない作業中の投稿は取り下げられる（黙って終えたターンの投稿と同じ。post.mjs の vanishedTurnPost）。
  // 後で本文が届く形を作るため、取り下げられる前の投稿を控える
  const turnC = (await turnPosts(C.id, 'working'))[0];
  check(!!turnC?.id, 'the working turn post of the thread is in the saved thread');
  await page.locator('#thPrompt').click();
  await page.keyboard.type('途中の書き足し');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('#chThread .post-body')].some((n) => n.textContent.includes('途中の書き足し')));
  // 投稿の行が出た後の入力欄（空になる）と ■（出たまま）は、画面がその状態になるのを待って見る（出来事と応答の届く順で、行が先に出ることがある）
  const steerState = () => page.evaluate(() => ({ value: document.getElementById('thPrompt').value, abortHidden: document.getElementById('thAbort').hidden }));
  let steered0 = await steerState();
  for (const end = Date.now() + 20000; !(steered0.value === '' && !steered0.abortHidden) && Date.now() < end;) { await sleep(80); steered0 = await steerState(); }
  check(steered0.value === '' && !steered0.abortHidden, 'a reply typed while the bot works is posted (steer) and the bot keeps working', steered0);
  const steered = (await readThread(C.id)).posts.find((p) => p.text === '途中の書き足し');
  check(steered?.author.kind === 'human' && steered.threadId === C.id, 'the reply is saved in the thread through channels.post');
  // 保存の応答より取り下げが遅いと、同じ投稿に流す進捗まで消える。画面がこの投稿の通知を受け取ってから流す。
  await page.waitForFunction(id => window.__withdrawn.has(id), turnC.id, { timeout: 5000 });
  await deliver({ type: 'channelPost', channelId: ch.id, op: 'add', post: { ...turnC, deletedAt: undefined, withdrawnAt: undefined, state: 'working', text: '洗い出します。\n\n- [x] cart サービスの呼び出しを数える\n- [x] pricing.quote() を探す\n- [ ] 一括見積もりの形を決める\n- [ ] 移行する', editedAt: Date.now() } });
  await page.waitForFunction(() => document.querySelector('#chThread ul.ck li'), null, { timeout: 5000 }).catch(() => {});
  const ck = await page.evaluate(() => ({ items: [...document.querySelectorAll('#chThread ul.ck li')].map((li) => li.className), run: document.querySelectorAll('#chThread ul.ck li.cur .run').length, text: document.querySelector('#chThread ul.ck li')?.textContent ?? '' }));
  check(ck.items.join() === 'done,done,cur,todo' && ck.run === 1 && ck.text.trim() === 'cart サービスの呼び出しを数える', 'the progress checklist is drawn with ✓ for done, the arc for the current step and rings for the rest');
  await page.locator('#thAbort').click();
  await page.locator('dialog.abort-confirm button.danger').click();   // 中断は、中断していいか確かめてから止まる
  await page.waitForFunction(() => document.querySelector('#chThread .th-sys-sq'));
  const stopped = await readThread(C.id);
  check(stopped.threads[0].stopped?.by.kind === 'human' && stopped.posts.some((p) => p.author.kind === 'system' && p.state === 'stopped'), 'the ■ stops the thread through channels.stopThread and leaves a system line');
  const sysLine = await page.evaluate(() => { const n = document.querySelector('#chThread .th-sys'); return { text: n?.textContent.replace(/\s+/g, ' ').trim(), sq: !!n?.querySelector('.th-sys-sq') }; });
  check(/^中断しました\s*·\s*\d{1,2}:\d{2}$/.test(sysLine.text ?? '') && sysLine.sq, 'the stopped thread shows「■ 中断しました · 時刻」in the reply spot', sysLine);
  // 画面に流した作業中の投稿（サーバーの保存には無い）は、止めたときにサーバーが送る形で止まりに替える
  await deliver({ type: 'channelPost', channelId: ch.id, op: 'edit', post: { ...turnC, state: 'stopped', text: '洗い出します。', editedAt: Date.now() } });
  await page.waitForFunction(() => document.getElementById('thAbort').hidden, null, { timeout: 8000 });
  check(await page.evaluate(() => document.getElementById('thAbort').hidden), 'the ■ is gone once the thread is stopped');

  // ================================================================ リアクション・@ の補完・目次・可視化
  await open(A.id);
  const postA = page.locator(`#chThread [data-post-id="${turnA.id}"]`);
  await postA.hover();
  await postA.locator('.post-tool.quick').click();
  await postA.locator('.react-pill[data-emoji="👍"]').waitFor();
  check((await readThread(A.id)).posts.find((p) => p.id === turnA.id).reactions['👍']?.[0]?.kind === 'human', 'a reaction in the thread is saved through channels.react');
  await page.locator('#thPrompt').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('お願い@');
  const list = page.locator('#thMentions');
  await list.waitFor({ state: 'visible' });
  const mentions = await list.locator('li[role=option] .lbl').allTextContents();
  // here / everyone（呼び出しの宛先）が加わった。メンバー（bot とあなた）が全部並ぶことを見る
  check(['Owl', 'Lynx', 'あなた'].every((name) => mentions.includes(name)), 'typing @ in the thread lists the channel members', mentions);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  check(/会話内を検索（Ctrl\+F）/.test(await page.locator('#thTocEntry').getAttribute('aria-label')), 'the head entry is the magnifier named like Chats (search in this conversation, Ctrl+F)');
  await page.locator('#thTocEntry').click();
  await page.locator('#filePreview .toc-row').first().waitFor();
  const toc = await page.evaluate(() => ({ rows: document.querySelectorAll('#filePreview .toc-row').length, deck: document.getElementById('chDeck').dataset.deck, onSearch: document.activeElement?.classList.contains('toc-query') }));
  check(toc.rows >= 1 && toc.deck === 'solo', 'the search entry opens the right panel with the posts of the thread', toc);
  await page.waitForFunction(() => document.activeElement?.classList.contains('toc-query'));
  check(true, 'the cursor is in the search box when it opens');
  await page.locator('#filePreview .toc-query').fill('キャッシュの効き方');
  await page.waitForFunction((n) => document.querySelectorAll('#filePreview .toc-row').length < n, toc.rows);
  check(true, 'the panel narrows by search');
  await page.locator('#filePreview .file-preview-actions button').last().click();
  await settled();
  const viz = '<div style="padding:8px"><b>p95 の推移</b></div>';
  await deliver({ type: 'channelPost', channelId: ch.id, op: 'edit', post: { ...turnA, presents: [{ kind: 'visualization', caption: 'p95 の推移', content: viz }], editedAt: Date.now() } });
  await page.locator('#chThread .post-presents .present-visualization').waitFor();
  check(await page.locator('#chThread .post-presents .present-visualization iframe').count() === 1 && await page.locator('dialog[open]').count() === 0, 'a visualization is drawn inline in the thread (no modal)');
  // カードの道具は「ページで開く」「コピー」「このファイルの操作（⋮）」（「広げる」は無くした）
  const vizTools = await page.locator('#chThread .post-presents .present-visualization button').evaluateAll((nodes) => nodes.map((n) => n.className.split(' ').find((c) => c.startsWith('visualize-'))));
  check(vizTools.join() === 'visualize-open,visualize-copy,visualize-menu', 'the visualization card has the open-as-page, copy and file-menu tools', vizTools);

  // ================================================================ ✕ → 流れが全幅に戻る
  await page.locator('#chThread .th-close').click();
  await settled();
  s = await dk();
  check(s.deck === 'feed' && near(s.feed.w, s.dl.w) && s.threadVis === 'hidden' && s.threadInert === true, 'the ✕ closes the thread and the feed gets the whole window back');
  check(await page.locator('#chFeedComposer .crow').isVisible() && await page.locator('#chFeed .post[data-open]').count() === 0, 'the feed composer opens again and no card is selected');
  // 空にした印は待たずにサーバーへ保存される。すぐ開き直しても、消した下書きは戻らない
  await open(A.id);
  await page.waitForFunction(() => document.getElementById('thPrompt').value === '', null, { timeout: 5000 }).catch(async () => {
    throw Error('reopening after the ✕ leaves a stale draft ' + JSON.stringify(await page.evaluate(() => document.getElementById('thPrompt').value)));
  });
  check(true, 'reopening works after the ✕');
  await page.locator('#chThread .th-close').click();
  await settled();

  // ---- チャンネルの入力欄から @ で bot を呼ぶと、新しいスレッドが開く
  await page.locator('#chFeedPrompt').click();
  await page.keyboard.type('@Owl echo:こんにちは');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.getElementById('chDeck').dataset.deck === 'split');
  await settled();
  await page.waitForFunction(() => [...document.querySelectorAll('#chThread .post-body')].some((n) => n.textContent.trim() === 'こんにちは'));
  // 題は最初の返答の後に AI が付ける（「応答: こんにちは」）。付く前は本文の頭（echo:こんにちは）。どちらでも本文の言葉を含む
  check(await page.evaluate(() => document.getElementById('thTitleEdit').value.includes('こんにちは')), 'a post that @-calls a bot from the feed composer opens its new thread, and the bot answers there');
  await page.locator('#chThread .th-close').click();
  await settled();

  // ================================================================ 動き: 200ms で滑る。動きを減らす設定では切り替えだけ
  const probe = () => sample(`#chFeed .post[data-post-id="${A.id}"] .thread-summary`);
  const m1 = await probe();
  await settled();
  const fin = await dk();
  check(m1.some((f) => f.moving && f.th > fin.thread.l + 100 && f.feed > fin.feed.w + 100), 'opening a thread slides the thread in from the right and narrows the feed (mid-motion frames after the click)', m1.filter((f) => f.moving).length);
  check(m1.at(-1).moving === false && near(m1.at(-1).th, fin.thread.l, 1), 'and the motion ends on its own');
  await page.locator('#chThread .th-close').click();
  await settled();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { window.__moving = 0; });
  const m2 = await probe();
  const fin2 = await dk();
  check(m2.every((f) => !f.moving && near(f.th, fin2.thread.l, 1) && near(f.feed, fin2.feed.w, 1)) && await page.evaluate(() => window.__moving) === 0, 'with reduced motion the boards switch without moving', m2.filter((f) => f.moving).length);
  await page.locator(`#chThread [data-post-id="${turnA.id}"] .post-body a`).first().click();
  await page.waitForFunction(() => document.body.classList.contains('file-preview-open') && document.getElementById('chDeck').dataset.deck === 'solo');
  await sleep(400);
  s = await dk();
  check(s.deck === 'solo' && !s.moving && near(s.thread.l, s.dl.l) && await page.evaluate(() => window.__moving) === 0, 'also when the right panel opens (reduced motion)');
  await page.locator('#filePreview .bu-panel-close:not([hidden])').click();
  await page.waitForFunction(() => !document.body.classList.contains('file-preview-open') && document.getElementById('chDeck').dataset.deck === 'split');
  await sleep(400);
  check(!(await dk()).moving && await page.evaluate(() => window.__moving) === 0, 'and when it closes');
  await page.locator('#chThread .th-close').click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await settled();

  // ================================================================ 幅: 900px の境目・1100・1600・360
  const deckLeft = (await dk()).dl.l;
  await open(A.id);
  await settled();
  await page.setViewportSize({ width: Math.round(deckLeft) + 900, height: 820 });
  await sleep(150);
  await settled();
  s = await dk();
  check(near(s.dl.w, 900, 1) && s.deck === 'split', 'a window exactly 900px wide still shows both boards');
  await page.setViewportSize({ width: Math.round(deckLeft) + 899, height: 820 });
  await sleep(150);
  await settled();
  s = await dk();
  check(s.dl.w < 900 && s.deck === 'solo' && near(s.thread.w, s.dl.w), 'one pixel narrower shows the thread alone at full width');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('.th-chan')).display !== 'none'), 'and the heading shows the channel name again');
  await page.locator('.th-chan').click();
  await settled();
  s = await dk();
  check(s.deck === 'feed' && near(s.feed.w, s.dl.w), 'pressing the channel name returns to the feed');
  await page.setViewportSize({ width: 1100, height: 820 });
  await sleep(150);
  await open(A.id);
  await settled();
  s = await dk();
  check(s.deck === 'solo' && near(s.thread.w, s.dl.w), 'at 1100px the thread opens alone at full width');
  await page.setViewportSize({ width: 1600, height: 900 });
  await sleep(250);
  await settled();
  s = await dk();
  check(s.deck === 'split' && near(s.feed.w / s.dl.w, 0.4, 0.02), 'widening to 1600px brings the feed back beside the thread');
  await page.locator('#chThread .th-close').click();
  await settled();
  await page.setViewportSize({ width: 360, height: 760 });
  await sleep(250);
  await open(A.id);
  await settled();
  const narrow = await page.evaluate(() => {
    const t = document.getElementById('chThread').getBoundingClientRect(), c = document.getElementById('thComposer').getBoundingClientRect();
    return { w: t.width, l: t.left, deck: document.getElementById('chDeck').dataset.deck, side: getComputedStyle(document.getElementById('chThreadOpenSidebar')).display,
      overflow: document.documentElement.scrollWidth > innerWidth || document.querySelector('#chThread .th-log').scrollWidth > document.querySelector('#chThread .th-log').clientWidth,
      composerInView: c.bottom <= innerHeight + 1 && c.left >= 0 && c.right <= innerWidth };
  });
  check(narrow.deck === 'solo' && near(narrow.w, 360, 1) && narrow.l >= 0 && narrow.side !== 'none', 'at 360px the thread is the whole screen and offers the sidebar button');
  check(!narrow.overflow && narrow.composerInView, 'nothing overflows sideways and the composer stays on screen');
  await page.locator(`#chThread [data-post-id="${turnA.id}"] .post-body a`).first().click();
  await page.waitForFunction(() => document.body.classList.contains('file-preview-open'));
  await sleep(400);
  const sheet = await page.evaluate(() => { const p = document.getElementById('filePreview').getBoundingClientRect(); return { panel: document.body.classList.contains('file-preview-open'), full: p.width >= innerWidth - 1 && p.height >= innerHeight - 1 }; });
  check(sheet.panel && sheet.full, 'at 360px the right panel is the same full-screen surface as in Chats');
  // 狭い幅では「パネルを閉じる」の代わりに「会話へ戻る」（‹）が出る
  await page.locator('#filePreview .bu-conversation').click();
  await page.waitForFunction(() => !document.body.classList.contains('file-preview-open'));
  check(true, 'and the back button returns to the conversation');
  await page.setViewportSize({ width: 1280, height: 820 });
  await sleep(250);

  // ================================================================ 境目: ［流れ｜スレッド］の幅の配分（web/channels/deck-ratio.mjs）
  // ドラッグ・範囲の端・リロード後の復元・キーボード・ダブルクリックで既定・窓の幅の変化・split 以外では隠す
  const KEY = 'pleiad-channel-deck-ratio';
  const grip = () => page.evaluate(() => {
    const h = document.getElementById('chDeckResize');
    const r = h.getBoundingClientRect();
    return { shown: getComputedStyle(h).display !== 'none' && r.width > 0, x: r.left + r.width / 2, y: r.top + r.height / 2, now: Number(h.getAttribute('aria-valuenow')),
      min: Number(h.getAttribute('aria-valuemin')), max: Number(h.getAttribute('aria-valuemax')), role: h.getAttribute('role'), orient: h.getAttribute('aria-orientation'),
      tab: h.tabIndex, label: h.getAttribute('aria-label'), saved: localStorage.getItem('pleiad-channel-deck-ratio') };
  });
  const dragGrip = async (dx) => {
    const g = await grip();
    await page.mouse.move(g.x, g.y);
    await page.mouse.down();
    await page.mouse.move(g.x + dx / 2, g.y, { steps: 4 });
    await page.mouse.move(g.x + dx, g.y, { steps: 4 });
    await page.mouse.up();
  };
  const ratioOf = (d) => d.feed.w / d.dl.w;
  await page.evaluate((k) => localStorage.removeItem(k), KEY);
  if ((await dk()).deck !== 'split') { await open(A.id); await settled(); }
  s = await dk();
  let g = await grip();
  check(s.deck === 'split' && near(ratioOf(s), 0.4, 0.01) && g.shown && near(g.x, s.feed.r, 1) && g.now === 40 && g.saved === null, 'with nothing saved the boards keep 4:6 and the grip sits on the seam', { s, g });
  check(g.role === 'separator' && g.orient === 'vertical' && g.tab === 0 && g.label === '投稿一覧とスレッドの幅', 'the grip is a vertical separator you can tab to, with a name', g);
  await dragGrip(160);
  s = await dk();
  g = await grip();
  check(near(s.feed.w, s.dl.w * 0.4 + 160, 2) && near(s.thread.l, s.feed.r, 1) && near(s.thread.r, s.dl.r, 1) && near(Number(g.saved), ratioOf(s), 0.002),
    'dragging the seam right widens the feed by the same pixels, the thread fills the rest and the ratio is saved', { s, g });
  await dragGrip(2000);
  s = await dk();
  const maxRatio = Math.min(0.7, 1 - 360 / s.dl.w);
  check(near(ratioOf(s), maxRatio, 0.003) && s.thread.w >= 359, 'dragging far right stops where the thread keeps 360px (or 70%)', { r: ratioOf(s), maxRatio });
  await dragGrip(-3000);
  s = await dk();
  const minRatio = Math.max(0.2, 280 / s.dl.w);
  check(near(ratioOf(s), minRatio, 0.003) && s.feed.w >= 279, 'dragging far left stops where the feed keeps 280px (or 20%)', { r: ratioOf(s), minRatio });
  await dragGrip(120);
  const savedRatio = ratioOf(await dk());
  await page.reload();
  await page.locator('#chThread .post').first().waitFor();
  await settled();
  s = await dk();
  check(s.deck === 'split' && near(ratioOf(s), savedRatio, 0.003), 'after a reload the feed comes back at the saved ratio', { now: ratioOf(s), savedRatio });
  await page.locator('#chDeckResize').focus();
  const k0 = (await grip()).now;
  await page.keyboard.press('ArrowRight');
  g = await grip();
  check(g.now === k0 + 2 && near(ratioOf(await dk()), (k0 + 2) / 100, 0.006), 'ArrowRight widens the feed by 2%', { k0, g });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  check((await grip()).now === k0 - 2, 'ArrowLeft narrows it by 2%');
  await page.keyboard.press('End');
  g = await grip();
  check(g.now === g.max && near(ratioOf(await dk()), maxRatio, 0.003), 'End goes to the widest feed', g);
  await page.keyboard.press('Home');
  g = await grip();
  check(g.now === g.min && near(ratioOf(await dk()), minRatio, 0.003), 'Home goes to the narrowest feed', g);
  g = await grip();
  await page.mouse.dblclick(g.x, g.y);
  s = await dk();
  g = await grip();
  check(near(ratioOf(s), 0.4, 0.003) && g.now === 40 && g.saved === null, 'double-clicking the seam returns to 4:6 and forgets the saved ratio', { r: ratioOf(s), g });
  // 窓の幅: 覚えた割合は書き換えず、見せる割合だけを狭い窓の範囲に収める
  await page.keyboard.press('End');
  const wideSaved = (await grip()).saved;
  const wideRatio = ratioOf(await dk());
  const deckLeft2 = (await dk()).dl.l;
  await page.setViewportSize({ width: Math.round(deckLeft2) + 920, height: 820 });
  await sleep(150);
  await settled();
  s = await dk();
  g = await grip();
  check(s.deck === 'split' && near(ratioOf(s), Math.min(0.7, 1 - 360 / s.dl.w), 0.004) && s.thread.w >= 359 && g.saved === wideSaved, 'a narrower window clamps the shown ratio so the thread keeps 360px, without changing the saved one', { r: ratioOf(s), g });
  await page.setViewportSize({ width: 1280, height: 820 });
  await sleep(150);
  await settled();
  check(near(ratioOf(await dk()), wideRatio, 0.003), 'widening again brings back the saved ratio');
  // split 以外（solo: 右パネル・feed: スレッドを閉じた）では隠れて、触れない
  await page.locator(`#chThread [data-post-id="${turnA.id}"] .post-body a`).first().click();
  await page.waitForFunction(() => document.body.classList.contains('file-preview-open') && document.getElementById('chDeck').dataset.deck === 'solo');
  await settled();
  s = await dk();
  g = await grip();
  check(s.deck === 'solo' && !g.shown && near(s.thread.l, s.dl.l, 1) && s.feed.r <= s.dl.l + 1, 'in solo (right panel open) the grip is hidden and the feed sits fully off to the left at the saved width', { s, g });
  await closePanel();
  check((await grip()).shown && near(ratioOf(await dk()), wideRatio, 0.003), 'closing the panel brings the grip back at the same ratio');
  await page.locator('#chThread .th-close').click();
  await settled();
  s = await dk();
  g = await grip();
  check(s.deck === 'feed' && !g.shown && near(s.feed.w, s.dl.w), 'in feed (no thread) the grip is hidden', { s, g });
  await page.evaluate((k) => localStorage.removeItem(k), KEY);

  return results;
  };
  // 待ちの時間切れは、どの検査の後かが分からないと探せない。最後に通った検査の名前を付けて投げ直す
  return run().catch((e) => {
    e.message += ` [after ${results.length} checks; last passed: ${results.at(-1) ?? '(none)'}]`;
    throw e;
  });
}
