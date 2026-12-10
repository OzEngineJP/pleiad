// playwright-cli run-code --filename=tests/browser/channels-composer.cjs
// チャンネル・スレッドの入力欄を Chats の入力欄に揃えた分: 貼り付け・ファイルの選択・ドロップで添付 → 札・「添付 N 件」・一覧 → 投稿に載る・
// 画像の拡大 → 書きかけ（別のチャンネルへ移って戻る・再読み込み）→ スレッドの入力欄 → Chats の入力欄へ漏れない →
// 投稿の応答が届く前に別のチャンネルへ移っても、移った先の字・添付・チャンネルはそのまま（送り先と片付ける下書きは押した時のもの）。
// Open an isolated PLEIAD_BACKENDS=fake server first (PLEIAD_PORT=7497 PLEIAD_TOKEN=a11a-test PLEIAD_LOCALE=ja、別のデータ置き場). Never run against live data.
// 書き込みは本物のサーバー（channels.create / post・attachStart …）を通す。bot は fake では作れないので、@ の宛先・bot の受け取りは tests/unit/bot-dispatch.mjs が確かめる。
async page => {
  const URL = 'http://127.0.0.1:7497/?token=a11a-test';
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(label); results.push(label); };
  const later = page.getByRole('button', { name: 'あとで', exact: true });

  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    if (window.__w) return;
    window.__w = true;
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
            // window.__holdPost の間に送った投稿（channels.post）の応答は握っておく。__releasePost() で画面へ渡す
            if (m.kind === 'response' && window.__postIds.has(m.id)) { window.__postIds.delete(m.id); window.__heldPosts.push(() => fn(e)); return; }
          } catch {}
          return fn(e);
        });
      }
      get onmessage() { return super.onmessage; }
      send(d) {
        // window.__stall の間は、添付の断片を握っておく（送っている途中の状態を作る）。__release() で送り出す
        try { if (window.__stall && JSON.parse(d).command === 'attachChunk') { window.__held.push([this, d]); return; } } catch {}
        try { const m = JSON.parse(d); if (window.__holdPost && m.command === 'invoke' && m.args?.op === 'channels.post') window.__postIds.add(m.id); } catch {}
        return super.send(d);
      }
    };
    window.__held = [];
    window.__postIds = new Set();
    window.__heldPosts = [];
    window.__releasePost = () => { window.__holdPost = false; for (const f of window.__heldPosts.splice(0)) f(); };
    window.__release = () => { window.__stall = false; for (const [s, d] of window.__held.splice(0)) WebSocket.prototype.send.call(s, d); };
    window.__rpc = (op, args = {}) => new Promise((res, rej) => {
      const id = 't' + Math.random().toString(36).slice(2);
      window.__calls.set(id, { res, rej });
      window.__sockets.at(-1).send(JSON.stringify({ kind: 'command', command: 'invoke', id, args: { op, args } }));
    });
  });
  await page.goto(URL);
  await later.click({ timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1 && document.getElementById('channelsView'));
  const rpc = (op, args) => page.evaluate(([o, a]) => window.__rpc(o, a), [op, args]);
  const route = (id, threadId) => '#pleiad/channels/channel/' + [id, threadId].filter(Boolean).map(encodeURIComponent).join('/');
  const show = (id, threadId) => page.evaluate(hash => { location.hash = hash; }, route(id, threadId));
  const makeImage = (name, color) => page.evaluate(async ([n, c]) => {
    const cv = document.createElement('canvas'); cv.width = 160; cv.height = 100;
    const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 160, 100); g.fillStyle = '#fff'; g.font = '20px sans-serif'; g.fillText(n, 10, 55);
    const b = await new Promise((r) => cv.toBlob(r, 'image/png'));
    window.__dt = new DataTransfer(); window.__dt.items.add(new File([b], n, { type: 'image/png' }));
  }, [name, color]);
  const paste = async (sel, name, color) => {
    await makeImage(name, color);
    await page.evaluate((s) => document.querySelector(s).dispatchEvent(new ClipboardEvent('paste', { clipboardData: window.__dt, bubbles: true, cancelable: true })), sel);
  };

  await rpc('settings.set', { key: 'botEnabled', value: true });
  const suffix = String(Date.now()).slice(-5);
  const ch = await rpc('channels.create', { name: 'attach' + suffix, purpose: '添付の確認' });
  const ch2 = await rpc('channels.create', { name: 'other' + suffix });
  await page.goto(URL + route(ch.id));
  await page.locator('#chFeed').waitFor();
  await page.waitForFunction(() => !document.querySelector('#chFeed .ch-loading'));
  const input = page.locator('#chFeedComposerInput');

  // ---- 入力欄の作り: クリップ・案内（Ctrl+Enter）・チップは無い
  check(/Ctrl\+Enter/.test(await input.getAttribute('placeholder')), 'the placeholder tells the send shortcut like Chats');
  check(await page.locator('#chFeedComposer .ch-attach').count() === 1 && await page.locator('#chFeedComposer .chip').count() === 0, 'the clip button exists and there are no model chips');
  check(await page.locator('#chFeedComposer input[type=file]').count() === 1, 'a hidden file input backs the clip');

  // ---- 貼り付け（画像）
  await input.click();
  await page.keyboard.type('スクショです');
  await page.keyboard.press('Enter');
  await paste('#chFeedComposerInput', 'shot1.png', '#3a7');
  await page.waitForFunction(() => document.querySelectorAll('#chFeedComposer .md-b.md-att img').length === 1, null, { timeout: 8000 });
  check(await page.locator('#chFeedComposer .md-b.md-att').count() === 1 && await page.locator('#chFeedComposer .att-entry, #chFeedComposer .att-strip').count() === 0, 'pasting an image puts one card in the editor (no 添付 N 件 strip)');
  const value = await page.evaluate(() => document.getElementById('chFeedComposerInput').value);
  check(/^スクショです\n\[添付\] .*shot1\.png$/.test(value), 'the editor value carries the 添付 mark line (what a bot reads): ' + JSON.stringify(value));

  // ---- ファイルの選択（＋）
  await page.setInputFiles('#chFeedComposer input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello attach') });
  await page.waitForFunction(() => document.querySelectorAll('#chFeedComposer .md-b.md-att').length === 2 && !document.querySelector('#chFeedComposer .md-att-up'), null, { timeout: 8000 });
  check(await page.locator('#chFeedComposer .md-b.md-att').count() === 2, 'the file picker adds a second attachment card');

  // ---- 送信（Ctrl+Enter）
  await input.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('最後の行');
  await page.keyboard.press('Control+Enter');
  await page.locator('#chFeed .post').first().waitFor();
  await page.waitForTimeout(300);
  const first = (await rpc('channels.read', { channelId: ch.id })).posts[0];
  check(first.attachments?.length === 2 && first.attachments[0].kind === 'image' && first.attachments[0].origin === 'device', 'the post stores both attachments (image + file) from this device');
  check((first.text.match(/\[添付\]/g) ?? []).length === 2, 'the post text keeps both marks');
  check(await page.locator('#chFeed .post-body .msg-att-img img').count() === 1 && await page.locator('#chFeed .post-body .msg-att-file').count() === 1, 'the post shows the image and the file chip');
  check(await page.evaluate(() => { const i = document.querySelector('#chFeed .post-body .msg-att-img img'); return i.complete && i.naturalWidth > 0; }), 'the attached image loads');
  check(await page.evaluate(() => document.getElementById('chFeedComposerInput').value) === '' && await page.locator('#chFeedComposer .md-b.md-att').count() === 0, 'the composer is empty after posting');

  // ---- 画像を押すと大きく見る
  await page.locator('#chFeed .msg-att-zoom').click();
  await page.getByRole('dialog').filter({ has: page.locator('img') }).waitFor();
  check(true, 'clicking the image opens the lightbox');
  await page.keyboard.press('Escape');

  // ---- 本文の Markdown の画像も大きく見る
  const mdImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await rpc('channels.post', { channelId: ch.id, text: `本文の画像
![図](${mdImage})` });
  await page.locator('#chFeed .post-body .md-img').last().waitFor();
  await page.locator('#chFeed .post-body .md-img').last().click();
  await page.getByRole('dialog').filter({ has: page.locator('img') }).waitFor();
  check(true, 'clicking a markdown image in the post body opens the lightbox');
  await page.keyboard.press('Escape');

  // ---- ドロップ（板に落とす。Chats の入力欄へは入らない）
  await makeImage('drop1.png', '#a53');
  await page.evaluate(() => {
    const z = document.querySelector('#chFeed .ch-log'); const r = z.getBoundingClientRect();
    const init = { dataTransfer: window.__dt, bubbles: true, cancelable: true, clientX: r.left + 50, clientY: r.top + 50 };
    z.dispatchEvent(new DragEvent('dragenter', init)); z.dispatchEvent(new DragEvent('dragover', init));
    window.__dropping = document.getElementById('chFeed').classList.contains('dropping') && !document.querySelector('main').classList.contains('dropping');
    z.dispatchEvent(new DragEvent('drop', init));
  });
  check(await page.evaluate(() => window.__dropping), 'dragging files over the feed highlights the feed (and not Chats)');
  await page.waitForFunction(() => document.querySelectorAll('#chFeedComposer .md-b.md-att img').length === 1, null, { timeout: 8000 });
  check(await page.evaluate(() => document.getElementById('prompt').value === '' && !document.querySelector('#prompt .md-att')), 'the drop lands in the channel composer, not the Chats composer');

  // ---- 書きかけ: 別のチャンネルへ移って戻る・再読み込み
  await input.click();
  await page.keyboard.type('下書きのテキスト');
  await show(ch2.id);
  await page.waitForFunction((n) => document.getElementById('channelsPageTitle').textContent === `#${n}`, 'other' + suffix);
  check(await page.evaluate(() => document.getElementById('chFeedComposerInput').value) === '' && await page.locator('#chFeedComposer .md-b.md-att').count() === 0, 'another channel starts with an empty composer');
  await show(ch.id);
  await page.waitForFunction((n) => document.getElementById('channelsPageTitle').textContent === `#${n}`, 'attach' + suffix);
  await page.waitForTimeout(300);
  check((await page.evaluate(() => document.getElementById('chFeedComposerInput').value)).includes('下書きのテキスト') && await page.locator('#chFeedComposer .md-b.md-att img').count() === 1, 'the draft (text + attachment) comes back with the channel');
  await page.reload();
  await later.click({ timeout: 4000 }).catch(() => {});
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1 && document.getElementById('channelsView'));
  await show(ch.id);
  await page.waitForFunction((n) => !document.querySelector('#chFeed .ch-loading') && document.getElementById('channelsPageTitle').textContent === `#${n}`, 'attach' + suffix);
  await page.waitForTimeout(400);
  check((await page.evaluate(() => document.getElementById('chFeedComposerInput').value)).includes('下書きのテキスト') && await page.locator('#chFeedComposer .md-b.md-att img').count() === 1, 'the draft survives a reload');

  // ---- スレッドの入力欄も同じ
  await show(ch.id, first.id);
  await page.locator('#thPrompt').waitFor();
  await page.waitForFunction(() => document.querySelector('#chThread .th-log .post'));
  await page.locator('#thPrompt').click();
  await page.keyboard.type('スレッドの返信');
  await paste('#thPrompt', 'reply.png', '#37a');
  await page.waitForFunction(() => document.querySelectorAll('#thComposer .md-b.md-att img').length === 1, null, { timeout: 8000 });
  check(await page.locator('#thComposer .md-b.md-att').count() === 1, 'the thread composer takes attachments too');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.querySelectorAll('#chThread .th-replies .post .msg-att-img').length === 1, null, { timeout: 8000 });
  const reply = (await rpc('channels.read', { channelId: ch.id, threadId: first.id })).posts.at(-1);
  check(reply.threadId === first.id && reply.attachments?.length === 1, 'the thread reply stores its attachment');
  check(await page.evaluate(() => document.getElementById('chFeedComposerInput').value).then((v) => v.includes('下書きのテキスト')), 'the feed draft is untouched by the thread');

  // ---- 入力欄は本文に重なる（承認済み 2026-12-10）: 帯は 0、末尾の余白は入力欄の高さ、空いた所は本文へ届く
  const overlayOf = async ({ composer, box, log, frame }) => await page.evaluate(({ composer, box, log, frame }) => {
    const q = (s) => document.querySelector(s);
    const c = q(composer), b = q(box), l = q(log), f = q(frame);
    const cs = getComputedStyle(c), ls = getComputedStyle(l);
    const r = c.getBoundingClientRect(), br = b.getBoundingClientRect();
    const x = Math.max(8, Math.floor(br.left - 10));
    const y = Math.floor(br.top) - 1;
    const hit = document.elementFromPoint(x, y);
    return {
      absolute: cs.position === 'absolute', through: cs.pointerEvents === 'none', gradient: cs.backgroundImage.includes('linear-gradient'),
      h: Math.ceil(c.offsetHeight), varH: parseFloat(getComputedStyle(f).getPropertyValue('--composer-h')),
      pad: parseFloat(ls.paddingBottom), hitInsideLog: Boolean(hit && l.contains(hit)), x, y, hit: hit && (hit.id || hit.className || hit.tagName),
      pillTop: parseFloat(getComputedStyle(c).getPropertyValue('--composer-pill-top')), pillOffset: Math.ceil(br.top - r.top),
    };
  }, { composer, box, log, frame });
  const threadOverlay = await overlayOf({ composer: '#thComposer', box: '#thCbox', log: '#chThread .th-log', frame: '#chThread .th-frame' });
  check(threadOverlay.absolute && threadOverlay.through && threadOverlay.gradient, 'the thread composer overlays the history with the shared scrim');
  check(Math.abs(threadOverlay.varH - threadOverlay.h) <= 1 && Math.abs(threadOverlay.pad - (threadOverlay.h + 12)) <= 2, 'the thread log bottom padding follows the composer height');
  check(Math.abs(threadOverlay.pillTop - threadOverlay.pillOffset) <= 1, 'the thread scrim starts at the pill input top');
  check(threadOverlay.hitInsideLog, 'the empty overlay area of the thread reaches the history');
  await show(ch.id);
  await page.waitForFunction((n) => !document.querySelector('#chFeed .ch-loading') && document.getElementById('channelsPageTitle').textContent === `#${n}`, 'attach' + suffix);
  const feedOverlay = await overlayOf({ composer: '#chFeedComposer', box: '#chFeedCbox', log: '#chFeed .ch-log', frame: '#chFeed' });
  check(feedOverlay.absolute && feedOverlay.through && feedOverlay.gradient, 'the feed composer overlays the history with the shared scrim');
  check(Math.abs(feedOverlay.varH - feedOverlay.h) <= 1 && Math.abs(feedOverlay.pad - (feedOverlay.h + 12)) <= 2, 'the feed log bottom padding follows the composer height');
  check(Math.abs(feedOverlay.pillTop - feedOverlay.pillOffset) <= 1, 'the feed scrim starts at the pill input top');
  check(feedOverlay.hitInsideLog, 'the empty overlay area of the feed reaches the history');
  await show(ch.id, first.id);
  await page.locator('#thPrompt').waitFor();

  // ---- 送っている途中の添付があるうちは送らない（欠けた添付を前提に bot が動き出さないように）。届いたら送れる
  await page.evaluate(() => { window.__stall = true; });
  await page.locator('#thPrompt').click();
  await page.keyboard.type('待ちの返信');
  await paste('#thPrompt', 'slow.png', '#555');
  await page.waitForFunction(() => document.querySelector('#thComposer .md-att-up'), null, { timeout: 8000 });
  check(await page.locator('#thComposer .md-att[data-state=sending] .md-att-act[data-act=cancel]').count() === 1, 'the card says the attachment is being sent and can be cancelled');
  const before = (await rpc('channels.read', { channelId: ch.id, threadId: first.id })).posts.length;
  const shown = await page.locator('#chThread .th-replies .post').count();
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(400);
  check((await rpc('channels.read', { channelId: ch.id, threadId: first.id })).posts.length === before && (await page.locator('#thComposer .settings-error').textContent()).length > 0, 'sending is refused with a reason while an attachment is still being sent');
  await page.evaluate(() => window.__release());
  await page.waitForFunction(() => !document.querySelector('#thComposer .md-att-up') && document.querySelectorAll('#thComposer .md-b.md-att img').length === 1, null, { timeout: 8000 });
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction((n) => document.querySelectorAll('#chThread .th-replies .post').length === n + 1, shown, { timeout: 8000 });
  check(true, 'once it has arrived the post goes out');

  // ---- 投稿の応答が届く前に別のチャンネルへ移る: 投稿は押した時のチャンネルへ 1 回だけ。移った先の字・添付・チャンネルには触れない
  await show(ch.id);
  await page.waitForFunction((n) => !document.querySelector('#chFeed .ch-loading') && document.getElementById('channelsPageTitle').textContent === `#${n}`, 'attach' + suffix);
  await page.waitForTimeout(300);
  const postsBefore = (await rpc('channels.read', { channelId: ch.id })).posts.length;
  await page.evaluate(() => { window.__holdPost = true; });
  await input.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' 移る前に送る');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__heldPosts.length === 1, null, { timeout: 8000 });
  await show(ch2.id);
  await page.waitForFunction((n) => document.getElementById('channelsPageTitle').textContent === `#${n}`, 'other' + suffix);
  await input.click();
  await page.keyboard.type('B の書きかけ');
  await paste('#chFeedComposerInput', 'b.png', '#835');
  await page.waitForFunction(() => document.querySelectorAll('#chFeedComposer .md-b.md-att img').length === 1 && !document.querySelector('#chFeedComposer .md-att-up'), null, { timeout: 8000 });
  await page.evaluate(() => window.__releasePost());
  await page.waitForTimeout(500);
  const afterPosts = (await rpc('channels.read', { channelId: ch.id })).posts;
  check(afterPosts.length === postsBefore + 1 && afterPosts.filter((p) => p.text.includes('移る前に送る')).length === 1, 'the post lands once in the channel it was sent from');
  check((await rpc('channels.read', { channelId: ch2.id })).posts.length === 0, 'nothing is posted to the channel we moved to');
  check(await page.evaluate((n) => document.getElementById('channelsPageTitle').textContent === `#${n}`, 'other' + suffix)
    && (await page.evaluate(() => document.getElementById('chFeedComposerInput').value)).startsWith('B の書きかけ')
    && await page.locator('#chFeedComposer .md-b.md-att img').count() === 1, 'the channel we moved to keeps its text, attachment and view');
  await show(ch.id);
  await page.waitForFunction((n) => !document.querySelector('#chFeed .ch-loading') && document.getElementById('channelsPageTitle').textContent === `#${n}`, 'attach' + suffix);
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.getElementById('chFeedComposerInput').value) === '' && await page.locator('#chFeedComposer .md-b.md-att').count() === 0, 'the sent draft is cleared in the channel it was sent from');
  await show(ch2.id);
  await page.waitForFunction((n) => document.getElementById('channelsPageTitle').textContent === `#${n}`, 'other' + suffix);
  await page.waitForTimeout(300);
  check((await page.evaluate(() => document.getElementById('chFeedComposerInput').value)).startsWith('B の書きかけ'), 'the other draft is still there after going back and forth');
  return results;
}
