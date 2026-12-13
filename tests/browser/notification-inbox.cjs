// playwright-cli run-code --filename=tests/browser/notification-inbox.cjs
// 左の縦の列の「通知」の画面（docs/design-system.md「通知の画面」）: ベルと吹き出しが無いこと・空・列の印（◆ と未読）・
// 一覧（絞り込み・未読のみ・検索・すべて既読・↑↓ Enter）・行を押して会話の発言へ（輪）・チャンネルのスレッドの投稿へ（輪）・
// 動きを減らす設定・360 幅の引き出し・開いている間に届く通知。
// Open an isolated PLEIAD_BACKENDS=fake server first (port 7434, token inbox-test, fresh data dir). Never run against live data.
// 通知の元は本物の操作で作る（会話の完了・失敗・承認は fake の台本 echo / fail / ask を別の会話で走らせる。@あなた は bot の投稿）。
// 狭い幅（360px）の脇は引き出しなので、広い幅で作ってから setViewportSize で狭める。
async (page, url = 'http://127.0.0.1:7434/?token=inbox-test') => {
  const URL = typeof url === 'string' ? url : url.url;
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(label); results.push(label); };
  const later = page.locator('#onboardingDismiss');

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    if (window.__inboxWrapped) return;
    window.__inboxWrapped = true;
    window.__sockets = [];
    window.__calls = new Map();
    const Orig = WebSocket;
    window.WebSocket = class extends Orig {
      constructor(...a) { super(...a); window.__sockets.push(this); }
      set onmessage(fn) {
        super.onmessage = fn && ((e) => {
          try {
            const m = JSON.parse(e.data);
            if (m.kind === 'ready') window.__home = m.homeDir;
            const call = m.kind === 'response' ? window.__calls.get(m.id) : null;
            if (call) { window.__calls.delete(m.id); if (m.ok) call.res(m.result); else call.rej(new Error(String(m.error))); return; }
          } catch {}
          return fn(e);
        });
      }
      get onmessage() { return super.onmessage; }
    };
    window.__cmd = (command, args = {}, wait = true) => new Promise((res, rej) => {
      const id = 't' + Math.random().toString(36).slice(2);
      if (wait) window.__calls.set(id, { res, rej });
      window.__sockets.at(-1).send(JSON.stringify({ kind: 'command', command, id, args }));
      if (!wait) res(null);
    });
    window.__rpc = (op, args = {}) => window.__cmd('invoke', { op, args });
  });
  await page.goto(URL);
  await later.click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1 && window.__home);
  const rpc = (op, args) => page.evaluate(([o, a]) => window.__rpc(o, a), [op, args]);
  const cmd = (command, args, wait = true) => page.evaluate(([c, a, w]) => window.__cmd(c, a, w), [command, args, wait]);
  await cmd('authLogin', { backend: 'fake' });
  await cmd('onboardingSeen').catch(() => {});
  await later.click({ timeout: 2000 }).catch(() => {});
  await rpc('settings.set', { key: 'botEnabled', value: true });
  await page.locator('#backToChat').click({ timeout: 3000 }).catch(() => {});   // 設定が開いていれば会話へ戻る
  const tab = page.locator('#faceNotifications');
  const list = page.locator('.nlist');
  const rows = page.locator('.nlist .row[data-n]');
  const seg = (name) => page.locator('.nseg button', { hasText: name });
  const counts = () => rpc('notifications.count', {});
  const turn = async (prompt, wait = true) => cmd('runTurn', { prompt, sessionId: null, cwd: await page.evaluate(() => window.__home), backend: 'fake', mode: 'default' }, wait);
  const until = (fn, label, ms = 15000, arg = null) => page.waitForFunction(fn, arg, { timeout: ms }).catch(() => { throw Error(label); });
  // 狭い幅では脇が引き出し。通知の画面を開くには、まず脇を開く
  const openScreen = async () => {
    await later.click({ timeout: 1500 }).catch(() => {});
    if (await list.isVisible()) return;
    if (!(await tab.isVisible())) {
      const thread = page.locator('#chThreadOpenSidebar');
      await (await thread.isVisible() ? thread : page.locator('#openSidebar')).click();
    }
    await tab.click();
    await list.waitFor({ state: 'visible' });
  };

  // ---- ベルと吹き出しは無い（戻ると落ちる）
  check(await page.locator('#notifBell, #notifPanel, .bell-badge').count() === 0, 'there is no bell, popover or bell badge in the header');
  check(await tab.getAttribute('aria-label') === '通知' || (await tab.textContent()).includes('通知'), 'the rail has a 通知 tab');
  const order = await page.evaluate(() => [...document.querySelectorAll('#faceChannels, #faceNotifications, #facePages')].map((n) => n.id));
  check(order.indexOf('faceNotifications') > order.indexOf('faceChannels') && (order.indexOf('facePages') < 0 || order.indexOf('faceNotifications') < order.indexOf('facePages')),
    `the tab sits between channels and pages (${order.join(',')})`);

  // ---- 空
  check(await tab.locator('.unread-mark, .has-wait').count() === 0, 'with nothing unread the tab has no mark');
  await openScreen();
  check((await page.locator('.nlist .nempty').textContent()) === '新しい通知はありません', 'an empty list says 新しい通知はありません');
  check(await page.locator('.ntools .btn').isDisabled(), 'すべて既読 is disabled with nothing to read');
  check(await tab.getAttribute('aria-selected') === 'true', 'the tab reports it is selected');

  // ---- 通知を作る（別の会話）: 完了 → 失敗 → 承認待ち → bot の @あなた
  await turn('echo:ログイン画面のバグ調査');
  await turn('fail');
  await turn('ask', false);
  let waits = [];
  for (let i = 0; i < 100 && waits.length < 1; i++) { waits = (await rpc('notifications.list', { filter: 'wait' })).items; if (!waits.length) await page.waitForTimeout(100); }
  check(waits.length === 1 && waits[0].resolvedAt === undefined, 'an approval that is waiting shows up as needs-you');
  const owl = await rpc('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
  const dev = await rpc('channels.create', { name: 'release-ci', members: [owl.id] });
  await rpc('channels.post', { channelId: dev.id, text: '@Owl echo:@あなた 負荷試験を回してください' });
  for (let i = 0; i < 150 && (await counts()).unread < 4; i++) await page.waitForTimeout(100);
  const c = await counts();
  check(c.unread >= 4 && c.waiting === 1, `the counts: ${JSON.stringify(c)}`);

  // ---- 列の印: あなた待ちは ◆、そうでなければ未読の点。通知の画面にいても届いた分は出る
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length >= 4, 'rows arrive while the screen is open');
  check(await page.locator('.nlist .row.unread .udot').count() >= 4, 'unread rows have a blue dot');
  const kinds = await rows.evaluateAll((ns) => ns.map((n) => ({ t: n.querySelector('.tt').textContent, m: n.querySelector('.rm').textContent, unread: n.classList.contains('unread') })));
  check(kinds.some((r) => r.t.includes('@あなた') && r.m.includes('release-ci') && r.unread), 'the @you mention names #channel and is unread');
  check(kinds.some((r) => r.t === 'エージェントが承認を待っています') && kinds.some((r) => r.t.includes('失敗')), 'a needs-you row and a failed row are there');
  check(await tab.locator('.has-wait').count() === 1, 'the tab mark is ◆ while something waits for you');

  // ---- 絞り込み・未読のみ・検索
  await seg('あなた待ち').click();
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length === 1, 'filter: needs-you');
  check(await seg('あなた待ち').getAttribute('aria-pressed') === 'true', 'the needs-you filter shows only needs-you rows');
  await seg('@あなた').click();
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length === 1 && document.querySelector('.nlist .row .tt').textContent.includes('@あなた'), 'filter: mention');
  check(true, 'the @you filter shows only mentions');
  await seg('完了・失敗').click();
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length >= 2, 'filter: done');
  check(await rows.evaluateAll((ns) => ns.every((n) => /完了|失敗/.test(n.querySelector('.tt').textContent))), 'the done/failed filter shows only done and failed rows');
  await seg('すべて').first().click();
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length >= 4, 'filter: all');
  await page.locator('.nsearch input').fill('release-ci');
  const allCount = (await rpc('notifications.list', {})).items.length;
  await until((n) => { const r = [...document.querySelectorAll('.nlist .row[data-n]')]; return r.length >= 1 && r.length < n && r.every((x) => x.querySelector('.pl').textContent.includes('release-ci')); }, 'search by channel name', 15000, allCount);
  check(true, 'search narrows the list to the channel name that is shown');
  await page.locator('.nsearch input').fill('zzz存在しない');
  await until(() => document.querySelector('.nlist .nempty'), 'search with no hit');
  check(true, 'a search with no hit says so');
  await page.locator('.nsearch input').fill('');
  await until(() => document.querySelectorAll('.nlist .row[data-n]').length >= 4, 'search cleared');

  // ---- キー: ↑↓ で行を動かし、Enter で開く。会話の発言へ（輪）。左の一覧は残る
  await list.focus();
  const active0 = await list.getAttribute('aria-activedescendant');
  await page.keyboard.press('ArrowDown');
  check(await list.getAttribute('aria-activedescendant') !== active0, 'ArrowDown moves the active row');
  await page.keyboard.press('ArrowUp');
  const doneIndex = await rows.evaluateAll((ns) => ns.findIndex((n) => n.querySelector('.tt').textContent === '会話が完了しました'));
  check(doneIndex >= 0, 'a completed row exists');
  for (let i = 0; i < doneIndex; i++) await page.keyboard.press('ArrowDown');
  const beforeUnread = (await counts()).unread;
  await page.keyboard.press('Enter');
  await page.locator('.m.ai .body').first().waitFor({ timeout: 15000 });
  check(await list.isVisible() && await tab.getAttribute('aria-selected') === 'true', 'opening a notification keeps the list on the left');
  const flashed = await page.waitForFunction(() => document.querySelector('.m.ai .body.flash, .m.ai.flash'), null, { timeout: 5000 }).then(() => true, () => false);
  check(flashed, 'the message that the notification points at gets the flash ring');
  await page.waitForFunction(() => !document.querySelector('.m.ai .body.flash, .m.ai.flash'), null, { timeout: 3000 });
  check(true, 'the flash ends within about 1.2 seconds');
  for (let i = 0; i < 50 && (await counts()).unread !== beforeUnread - 1; i++) await page.waitForTimeout(100);
  check((await counts()).unread === beforeUnread - 1, 'the opened notification is read (the count goes down by one)');
  check(await page.locator('.nlist .row.sel').count() === 1, 'the row you opened is marked as selected');

  // ---- チャンネルのスレッドの投稿へ（輪）。動きを減らす設定では明滅しない
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openScreen();
  await page.locator('.nlist .row[data-n]', { hasText: '@あなた と書きました' }).click();
  await page.locator('#chThread .post[data-post-id]').first().waitFor({ timeout: 15000 });
  const postId = await page.evaluate(async () => (await window.__rpc('notifications.list', { filter: 'mention' })).items[0].target.postId);
  const ring = await page.waitForFunction((id) => { const n = document.querySelector(`#chThread .post[data-post-id="${id}"].flash`); return n ? getComputedStyle(n).animationName : null; }, postId, { timeout: 8000 }).then((h) => h.jsonValue(), () => null);
  check(ring === 'none', `with reduced motion the post is marked without blinking (animation: ${ring})`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  check(await list.isVisible(), 'the list is still there after jumping to a post');

  // ---- 未読のみ・すべて既読（あなた待ちの ◆ は残る）
  await page.locator('.ntools .switch, .ntools [role="switch"]').first().click();
  await until(() => !document.querySelector('.nlist .row:not(.unread)[data-n]'), 'unread only');
  check(true, 'the unread-only switch hides read rows');
  await page.locator('.ntools [role="switch"]').first().click();
  await page.locator('.ntools .btn').click();
  await until(() => !document.querySelector('.nlist .row.unread'), 'read all');
  check((await counts()).unread === 0, 'すべて既読 clears unread dots and the count');
  check(await tab.locator('.has-wait').count() === 1, 'the ◆ stays on the tab while an approval still waits');
  const before = await rows.count();
  await turn('fail');
  for (let i = 0; i < 80 && (await rows.count()) <= before; i++) await page.waitForTimeout(100);
  check((await rows.count()) === before + 1, 'a notification that arrives while the screen is open is added to the list');

  // ---- 360 幅: 引き出しの中の一覧。押すと引き出しを閉じて相手を見せる
  await page.setViewportSize({ width: 360, height: 780 });
  await page.waitForTimeout(400);
  await openScreen();
  const rowH = await rows.first().evaluate((n) => n.getBoundingClientRect().height);
  check(rowH >= 44, `rows are at least 44px tall for fingers (${rowH})`);
  await rows.first().click();
  await page.waitForTimeout(500);
  check(!(await list.isVisible()), 'on a narrow window a row opens its target and closes the drawer');
  check(await page.locator('#notifBell, #notifPanel').count() === 0, 'still no bell or popover on a narrow window');

  return results.map((r) => `ok - ${r}`).join('\n');
}
