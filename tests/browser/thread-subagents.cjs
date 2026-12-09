// playwright-cli run-code --filename=tests/browser/thread-subagents.cjs
// スレッドのサブエージェント（bot が委譲した子。docs/design-system.md「バックグラウンド」「委譲カード」）:
// 入力欄の上のチップ（子がいなければ出さない）・押すと bot ごとに子を並べる一覧・子の会話を開ける・作業ログの委譲カードが Chats と同じ形。
// Open an isolated PLEIAD_BACKENDS=fake server first (port 7438, token thread-subagents-test):
//   PLEIAD_BACKENDS=fake PLEIAD_FAKE_USAGE=1 PLEIAD_WORKTREES=off PLEIAD_LOCALE=ja PLEIAD_TOKEN=thread-subagents-test PLEIAD_PORT=7438 AGENT_HOST_DATA=<一時の置き場> node core/server.mjs
// 起動後に authLogin { backend: 'fake' } と completeSetup { backend: 'fake' } を送る（child-open-routes.mjs と同じ準備）。
// Never run against live data. bot・チャンネル・スレッドは本物の操作（bots.create・channels.post ほか）で作り、fake の bot が pleiad_delegate を呼び、fake の子が走る。
async (page, { url = 'http://127.0.0.1:7438/?token=thread-subagents-test', capture = async () => {} } = {}) => {
  const results = [];
  const watchedThreads = new Set();
  page.on('websocket', ws => ws.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('"watchSession"')) return;
    const { command, args } = JSON.parse(payload);
    if (command === 'watchSession' && args.slot === 'thread' && args.threadId) watchedThreads.add(args.threadId);
  }));
  const check = (ok, label, detail) => { if (!ok) throw Error(label + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); results.push(label); };
  const sleep = (ms) => page.waitForTimeout(ms);
  const until = async (fn, label, ms = 40000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(120); }
    throw Error('timeout: ' + label + ' ' + JSON.stringify(last ?? null).slice(0, 300));
  };

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    if (window.__saWrapped) return;
    window.__saWrapped = true;
    window.__sockets = [];
    window.__calls = new Map();
    const Orig = WebSocket;
    window.WebSocket = class extends Orig {
      constructor(...a) { super(...a); window.__sockets.push(this); }
      set onmessage(fn) {
        super.onmessage = fn && ((e) => {
          try {
            const m = JSON.parse(e.data);
            const call = m.kind === 'response' ? window.__calls.get(m.id) : null;
            if (call) { window.__calls.delete(m.id); if (m.ok) call.res(m.result); else call.rej(new Error(String(m.error))); return; }
          } catch {}
          return fn(e);
        });
      }
      get onmessage() { return super.onmessage; }
    };
    window.__rpc = (op, args = {}) => new Promise((res, rej) => {
      const id = 't' + Math.random().toString(36).slice(2);
      window.__calls.set(id, { res, rej });
      window.__sockets.at(-1).send(JSON.stringify({ kind: 'command', command: 'invoke', id, args: { op, args } }));
    });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1 && document.getElementById('channelsView'));
  await page.locator('html[data-agent-gate="off"]').waitFor();
  const rpc = (op, args) => page.evaluate(([o, a]) => window.__rpc(o, a), [op, args]);

  // ---- 準備: bot 2 体・チャンネル・スレッド（bot が fake の子を 3 つ委譲する。2 つは動いたまま、1 つは終わる）
  await rpc('settings.set', { key: 'botEnabled', value: true });
  const bots = (await rpc('bots.list')).bots ?? [];
  const owl = bots.find((b) => b.name === 'Owl') ?? await rpc('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
  const lynx = bots.find((b) => b.name === 'Lynx') ?? await rpc('bots.create', { name: 'Lynx', icon: '🐺', backend: 'fake', persona: '負荷試験が得意' });
  const ch = (await rpc('channels.list')).channels?.find((c) => c.name === 'release-ci') ?? await rpc('channels.create', { name: 'release-ci', purpose: 'リリースの CI を見張る', members: [owl.id, lynx.id] });
  const turns = async (threadId) => (await rpc('channels.read', { channelId: ch.id, threadId })).posts.filter((p) => p.turn && p.state === 'done');
  const B = await rpc('channels.post', { channelId: ch.id, text: '@Lynx 画面の見た目を確認' });
  await until(async () => (await turns(B.id)).length >= 1, 'plain thread turn');
  const delegate = (title, task, kind = 'mechanical') => `ply:${JSON.stringify({ name: 'pleiad_delegate', arguments: { kind, backend: 'fake', task, title } })}`;
  const A = await rpc('channels.post', { channelId: ch.id, text: `@Owl ${delegate('CI の結果を待つ', 'active-shell')}` });
  await until(async () => (await turns(A.id)).length >= 1, 'owl first turn');
  await rpc('channels.post', { channelId: ch.id, threadId: A.id, text: `@Owl ${delegate('リリースノートを下書きする', 'ok')}` });
  await until(async () => (await turns(A.id)).length >= 2, 'owl second turn');
  await rpc('channels.post', { channelId: ch.id, threadId: A.id, text: `@Lynx ${delegate('負荷試験を回す', 'active-shell', 'investigate')}` });
  await until(async () => (await turns(A.id)).length >= 3, 'lynx turn');
  await rpc('channels.setThreadTitle', { channelId: ch.id, threadId: A.id, title: 'スレッドの画面を確認' });
  // 委譲の子のいない、bot の会話が裏の端末（pleiad_shell のジョブと同じ「裏のコマンド」の行）だけを持つスレッド
  const C = await rpc('channels.post', { channelId: ch.id, text: '@Owl term 端末を残した' });
  await until(async () => (await turns(C.id)).length >= 1, 'owl terminal turn');
  // 画面は URL の hash（#pleiad/channels/channel/<id>[/<threadId>]）で開く（旧 channels:show の DOM イベントは受けない）
  const show = (threadId) => page.evaluate(([id, thread]) => { location.hash = '#pleiad/channels/channel/' + [id, ...(thread ? [thread] : [])].map(encodeURIComponent).join('/'); }, [ch.id, threadId]);
  await show();
  await page.locator('#chFeed .post .thread-summary').first().waitFor();
  const open = async (id) => {
    await page.locator(`#chFeed .post[data-post-id="${id}"] .thread-summary`).click();
    await page.locator('#chThread .post').first().waitFor();
    await until(() => watchedThreads.has(id), 'watch the opened thread');
    await sleep(2500);
    await page.locator('#chThread .th-log').evaluate(log => { log.scrollTop = log.scrollHeight; });
  };

  // ================================================================ 子のいるスレッド
  await open(A.id);
  const chip = page.locator('#thComposer #thContextStrip button.bg-chip');
  await chip.waitFor();
  const position = () => page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    return { chip: r('#thWorkEntryButton'), box: r('#thCbox'), width: innerWidth };
  });
  // 帯の右端には ToDo の札なども並ぶので、右端そのものではなく「入力欄の幅の中で、入力欄の上」を見る
  const aligned = ({ chip, box, width }) => chip.bottom <= box.top && chip.right <= box.right + 1 && chip.left >= box.left && box.right <= width;
  check(aligned(await position()), 'the subagent chip sits above the text box inside its width');
  // 面を持つのはボタンの形だけ。帯と .work-entry は透明で、ボタンは帯より狭い（段いっぱいに塗らない）
  const paint = () => page.evaluate(() => {
    const bg = (s) => getComputedStyle(document.querySelector(s)).backgroundColor;
    const w = (s) => document.querySelector(s).getBoundingClientRect().width;
    return { strip: bg('#thContextStrip'), entry: bg('#thWorkEntry'), chip: bg('#thWorkEntryButton'), chipW: w('#thWorkEntryButton'), stripW: w('#thContextStrip') };
  });
  const painted = (p) => p.strip === 'rgba(0, 0, 0, 0)' && p.entry === 'rgba(0, 0, 0, 0)' && p.chip !== 'rgba(0, 0, 0, 0)' && p.chipW < p.stripW / 2;
  check(painted(await paint()), 'only the chip shape is painted in the strip above the thread text box', await paint());
  const threadUnread = async (id) => (await rpc('channels.threads', { channelId: ch.id })).threads.find((row) => row.threadId === id)?.unread;
  await until(async () => (await threadUnread(A.id)) === false, 'opened thread is read');
  check(await threadUnread(B.id) === true, 'the feed and newer thread leave the older thread unread');
  await page.locator('#faceChannels[aria-pressed="true"] .unread-mark').waitFor();
  check(/完了・未確認/.test(await page.locator('#faceChannels').getAttribute('aria-label')), 'the selected bot tab still announces unread');
  await capture(page, '1280-light');
  await page.setViewportSize({ width: 360, height: 820 });
  await until(async () => aligned(await position()), 'mobile chip aligned');
  check(aligned(await position()), 'the chip stays inside the text box width at 360px');
  check(painted(await paint()), 'only the chip shape is painted in the strip at 360px', await paint());
  await capture(page, '360-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture(page, '360-dark');
  await page.setViewportSize({ width: 1280, height: 820 });
  await capture(page, '1280-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  check(/一覧を開く/.test(await chip.getAttribute('aria-label')) && await chip.getAttribute('aria-controls') === 'workDialog', 'the chip has the same spoken name as the Chats chip and controls the work dialog');

  // ---- 作業ログの委譲カードは Chats と同じ形（「委譲」・題・状態の印と経過・子の会話への矢印）
  for (const d of await page.locator('#chThread details.th-worklog').all()) await d.evaluate((n) => { n.open = true; });
  await sleep(600);
  const card = await page.evaluate(() => {
    const c = document.querySelector('#chThread .tc[data-tool$="pleiad_delegate"]');
    return c && { delegate: c.classList.contains('tc-delegate'), label: c.querySelector('.tc-label')?.textContent, main: c.querySelector('.tc-main')?.textContent,
      go: Boolean(c.querySelector(':scope > .tc-delegate-action > button[aria-label]')), logo: Boolean(c.querySelector('.rt-target-logo')), state: Boolean(c.querySelector('.tc-res .run, .tc-res svg, .tc-res .tc-el, .tc-res .tc-when')),
      server: Boolean(c.querySelector('.tc-server')) };
  });
  check(card && card.delegate && card.label === '委譲' && card.main && card.go && card.logo && !card.server, 'a delegate tool card in the thread is drawn like the Chats delegate card', card);
  await until(async () => page.locator('#chThread .tc-delegate .tc-res .tc-el, #chThread .tc-delegate .tc-res .run').count(), 'running mark on the card');

  // ---- 一覧: bot ごと・題・状態・経過
  await chip.focus();
  await page.keyboard.press('Enter');
  await until(async () => page.evaluate(() => document.getElementById('workDialog').open), 'dialog open');
  await sleep(600);
  const modal = await page.evaluate(() => ({
    title: document.getElementById('workTitle').textContent,
    groups: [...document.querySelectorAll('#workList .bg-bot')].map((n) => n.textContent.replace(/^\S*(?=Lynx|Owl)/, '')),
    rows: [...document.querySelectorAll('#workList .bg-row')].map((r) => ({ name: r.querySelector('.bg-row-name')?.textContent, time: r.querySelector('.bg-row-time')?.textContent, mark: Boolean(r.querySelector('.run, svg')), command: Boolean(r.querySelector('.bg-row-title.mono')), bot: r.closest('.work-list-group')?.querySelector('.bg-bot')?.textContent })),
    count: document.getElementById('workCount').textContent,
  }));
  check(modal.title === 'バックグラウンド' && modal.groups.includes('Owl') && modal.groups.includes('Lynx') && modal.groups.length === 2, 'the list is grouped by bot', modal);
  const kids = modal.rows.filter((r) => !r.command), cmds = modal.rows.filter((r) => r.command);
  check(kids.length === 3 && kids.every((r) => r.name && r.time && r.mark), 'each child shows a mark, its title and the elapsed time / done time', modal);
  // 委譲の子（active-shell）が抱える裏のコマンドも、Chats と同じ集合として、親をたどった根の bot の見出しの下に出る
  check(cmds.length === 2 && cmds.every((r) => r.mark) && cmds.map((r) => r.bot).sort().join() === 'Lynx,Owl', 'the background commands of the delegated children sit under their root bot', modal);
  check(/実行中 4 · 完了 1/.test(modal.count), 'the header counts running children and commands, and done children', modal.count);
  await page.locator('#workList .bg-row').first().click();
  await until(async () => page.locator('#workBody .m, #workBody .mw').count(), 'child conversation in the detail');
  check(await page.locator('#workHead .bg-open').count() === 0, 'the detail has no way to open the child as a main conversation');
  await page.keyboard.press('Escape');
  await until(async () => page.evaluate(() => !document.getElementById('workDialog').open), 'dialog closed');

  // ---- カードの矢印から: スレッドの一覧で、その子を選んだ状態で開く
  await show(A.id);
  await page.locator('#chThread .post').first().waitFor();
  await sleep(1500);
  for (const d of await page.locator('#chThread details.th-worklog').all()) await d.evaluate((n) => { n.open = true; });
  const go = page.locator('#chThread .tc-delegate > .tc-delegate-action > button[aria-label]').first();
  await go.scrollIntoViewIfNeeded();
  await go.click({ force: true });
  await until(async () => page.evaluate(() => document.getElementById('workDialog').open), 'dialog from the card arrow');
  const selected = await page.evaluate(() => ({ title: document.getElementById('workTitle').textContent, current: Boolean(document.querySelector('#workList .bg-row[aria-current]')) }));
  check(selected.title === 'バックグラウンド' && selected.current, 'the card arrow opens the thread list with that child selected', selected);
  await page.keyboard.press('Escape');

  // ================================================================ 裏のコマンドだけのスレッド（Chats と同じ集合: 入口の数・bot の見出しの下の行）
  await open(C.id);
  const termChip = page.locator('#thComposer #thContextStrip button.bg-chip');
  await until(async () => termChip.count(), 'the chip appears for a thread with only a background command');
  check(await page.evaluate(() => !document.querySelector('#thContextStrip')?.hidden && document.querySelectorAll('#thContextStrip .bgc-slot').length >= 1),
    'the thread chip counts a background command of the bot conversation');
  await termChip.focus();
  await page.keyboard.press('Enter');
  await until(async () => page.evaluate(() => document.getElementById('workDialog').open), 'dialog open for the command thread');
  await sleep(600);
  const term = await page.evaluate(() => ({
    title: document.getElementById('workTitle').textContent,
    groups: [...document.querySelectorAll('#workList .bg-bot')].map((n) => n.textContent.replace(/^\S*(?=Lynx|Owl)/, '')),
    rows: [...document.querySelectorAll('#workList .bg-row')].map((r) => r.querySelector('.bg-row-name')?.textContent),
    count: document.getElementById('workCount').textContent,
  }));
  check(term.title === 'バックグラウンド' && term.groups.join() === 'Owl' && term.rows.join() === 'npm run dev', 'the command row sits under its bot heading', term);
  check(/実行中 1 · 完了 0/.test(term.count), 'the header counts the running command', term.count);
  await page.keyboard.press('Escape');
  await until(async () => page.evaluate(() => !document.getElementById('workDialog').open), 'command dialog closed');

  // ================================================================ 子のいないスレッド
  await open(B.id);
  const none = await page.evaluate(() => ({ hidden: document.querySelector('#thContextStrip')?.hidden, shown: document.querySelectorAll('#thContextStrip .bgc-slot, #thContextStrip .bgc-done').length }));
  check(none.shown === 0, 'a thread whose bots delegated nothing shows no subagent chip', none);
  await page.locator('#faceChannels .unread-mark').waitFor({ state: 'hidden' });
  check(await threadUnread(B.id) === false, 'opening the older thread clears its unread state');

  // ================================================================ Chats のダイアログは従来どおり（題は「バックグラウンド」）
  // 一時チャットの会話の行を押して会話の面へ戻る
  await page.locator('#faceChats').click();
  const chat = page.locator('#groups .row[data-session]:not([data-thread])').first();
  if (!await chat.count()) return results;
  await chat.click();
  const entry = page.locator('#workEntryButton');
  if (await entry.isVisible().catch(() => false)) {
    await entry.click();
    await until(async () => page.evaluate(() => document.getElementById('workDialog').open), 'Chats dialog');
    const chats = await page.evaluate(() => ({ title: document.getElementById('workTitle').textContent, groups: document.querySelectorAll('#workList .bg-bot').length }));
    check(chats.title === 'バックグラウンド' && chats.groups === 0, 'the Chats chip still opens the plain Background list (no bot groups)', chats);
    await page.keyboard.press('Escape');
  }
  return results;
}
