// 発言へのリンクの、入力欄の札（web/composer/ref-preview.mjs）と送った後の引用カード（web/ui/history/MessageRefs.tsx）を実ブラウザーで確かめる。
//   - チャンネルの入力欄にリンクを貼ると、リンクの行の下に札が出て、2 行目は記号を抜いた 1 行の字になる
//   - 変換の終わり（compositionend）を取りこぼしても、貼れば札が出る（変換中の印が残ったままにならない）
//   - input を出さずに字を入れた（setRangeText）ときも札が出る
//   - 引けなかった（つなぎ直しの途中など）札は、送った後のカードと同じく開けば移れる札のまま残り、打ち直さなくても間を置いて引き直して中身が出る
//   - 送った後のカードの本文は Markdown として描く（太字・コード・箇条書きが要素になる）。共通の畳みで 4 行ぶんの高さに畳まれ、字の無い矢印で開く。
//     本文の中の発言へのリンクは行き先の名前だけで、カードの中にカードを入れ子にしない
// 実行: node tests/browser/message-ref-preview.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
//   SHOTS=<フォルダー> を付けると、1280・360・ダークの画面を撮る
import fs from 'node:fs';
import path from 'node:path';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';

const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail ?? '')}`); results.push(label); };
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const rig = await startRig({ tag: 'message-ref-preview' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'リンクの確認', members: [bot.id] });
  const feedHash = '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
  const origin = `http://127.0.0.1:${rig.server.port}`;
  const linkTo = (post) => `${origin}/${feedHash}/${encodeURIComponent(post.threadId ?? post.id)}?msg=${encodeURIComponent(post.id)}`;
  const first = await invoke('channels.post', { channelId: channel.id, text: 'はじめの投稿です。' });
  // 引用される投稿: 太字・コード・箇条書きと、別の発言へのリンク（カードの中では名前だけ）。4 行を超える
  const quoted = await invoke('channels.post', { channelId: channel.id,
    text: `**原因**は \`x\` です\n- 一つ目\n- 二つ目\n- 三つ目\n\n詳しくは ${linkTo(first)}\n\n最後の行です。` });
  const link = linkTo(quoted);
  const quoting = await invoke('channels.post', { channelId: channel.id, text: `見てください ${link}` });
  // 引き直しを確かめる投稿（ほかのカードから引かれない）
  const lone = await invoke('channels.post', { channelId: channel.id, text: '**あとで**出る投稿です。' });

  const page = rig.page;
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/\b401\b/.test(m.text())) consoleErrors.push(m.text()); });
  await page.goto(rig.url + feedHash, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator(`#chFeed [data-post-id="${quoting.id}"]`).waitFor({ timeout: 30_000 });

  // ---- 送った後のカード: 本文は Markdown
  const cardBody = page.locator(`#chFeed [data-post-id="${quoting.id}"] msg-ref-card .ref-body`);
  await cardBody.waitFor({ timeout: 15_000 });
  await waitUntil(() => cardBody.evaluate((n) => Boolean(n.querySelector('strong'))), 'カードの本文が描かれる', 10_000);
  const card = await cardBody.evaluate((n) => {
    const cs = getComputedStyle(n);
    return {
      strong: [...n.querySelectorAll('strong')].map((x) => x.textContent),
      code: [...n.querySelectorAll('code')].map((x) => x.textContent),
      items: n.querySelectorAll('li').length,
      names: n.querySelectorAll('msg-ref-name').length,
      nested: n.querySelectorAll('msg-ref-card, .msg-refs').length,
      text: n.textContent,
      clamp: cs.webkitLineClamp,
    };
  });
  const foldHost = page.locator(`#chFeed [data-post-id="${quoting.id}"] msg-ref-card .ref-text`);
  const foldState = () => foldHost.evaluate((n) => {
    const rest = n.querySelector('.fold-rest');
    const btn = n.querySelector('.fold-btn');
    return {
      folded: n.classList.contains('fold') && !n.classList.contains('expanded') && !n.classList.contains('fold-fit'),
      clipped: rest.scrollHeight > rest.clientHeight + 1,
      btn: Boolean(btn), expanded: btn?.getAttribute('aria-expanded'), btnText: btn?.textContent.trim(),
      rest: rest.clientHeight,
    };
  });
  await waitUntil(async () => (await foldState()).folded, 'カードの本文が畳まれる', 10_000);
  const folded = await foldState();
  check(card.strong.includes('原因'), 'カードの本文の太字は <strong> になる', card);
  check(card.code.includes('x'), 'カードの本文のコードは <code> になる', card);
  check(card.items === 3, 'カードの本文の箇条書きは <li> になる', card);
  check(!card.text.includes('**') && !card.text.includes('`'), 'カードの本文に Markdown の記号が残らない', card.text);
  check(card.names === 1, 'カードの本文の発言へのリンクは行き先の名前の札になる', card);
  check(card.nested === 0, 'カードの中にカードを入れ子にしない', card);
  check(card.clamp === 'none' || card.clamp === '', 'カードの本文は行数では切らない（字の途中で切らない）', card);
  check(folded.folded && folded.clipped && folded.btn && folded.expanded === 'false' && folded.btnText === '',
    'カードの本文は共通の畳みで高さだけ切り、字の無い矢印で開く（「続きを読む」の字は出さない）', folded);
  await foldHost.locator('.fold-btn').click();
  await waitUntil(async () => (await foldState()).expanded === 'true', '矢印を押すとその場で開く', 5_000);
  await waitUntil(async () => { const s = await foldState(); return s.rest > folded.rest && !s.clipped; }, '開くと畳んだ高さより高くなる（動きの後）', 5_000);
  const opened = await foldState();
  check(!opened.clipped, '開くと本文が全部見える', { folded, opened });
  await foldHost.locator('.fold-btn').click();
  await waitUntil(async () => (await foldState()).expanded === 'false', 'もう一度押すと畳む', 5_000);
  await waitUntil(async () => { const s = await foldState(); return s.folded && s.clipped && s.rest === folded.rest; }, '畳むと元の高さに戻る（動きの後）', 5_000)
    .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await foldState())}`); });

  // ---- 横幅: 札は本文（Markdown）が使える幅いっぱいまで広がる（固定の上限で止めない）
  const widths = await page.evaluate((id) => {
    const holder = document.querySelector(`#chFeed [data-post-id="${id}"]`);
    const refCard = holder.querySelector('.msg-ref').getBoundingClientRect().width;
    const refs = holder.querySelector('.msg-refs').getBoundingClientRect().width;
    return { refCard, refs };
  }, quoting.id);
  check(widths.refs > 520 && Math.abs(widths.refCard - widths.refs) < 1, '札の幅は本文の幅いっぱい（固定の上限で止めない）', widths);

  // ---- 開いたカードは、新しい発言が届いても・一覧が描き直されても開いたまま（閉じるのは人が閉じたときだけ）
  await foldHost.locator('.fold-btn').click();
  await waitUntil(async () => (await foldState()).expanded === 'true', '開き直す', 5_000);
  await page.evaluate(() => { document.querySelector('#chFeed msg-ref-card .ref-text').dataset.sameNode = '1'; });
  const arrived = await invoke('channels.post', { channelId: channel.id, text: '新しい投稿が届きました。' });
  await page.locator(`#chFeed [data-post-id="${arrived.id}"]`).waitFor({ timeout: 15_000 });
  await sleep(500);
  const afterArrival = await foldState();
  check(afterArrival.expanded === 'true' && !afterArrival.clipped, '開いたカードは、新しい発言が届いても開いたまま', afterArrival);
  // 一覧の描き直しでカードの部品が作り直されても（元の要素が外れても）開いたまま。閉じるのは押したときだけ
  await page.evaluate((id) => {
    const holder = document.querySelector(`#chFeed [data-post-id="${id}"]`);
    const card = holder.querySelector('msg-ref-card');
    const clone = card.cloneNode(false);
    card.replaceWith(clone);
  }, quoting.id);
  await waitUntil(async () => (await foldHost.count()) === 1 && (await foldState()).expanded === 'true',
    'カードの部品が作り直されても、開いたまま', 10_000)
    .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await foldState().catch(() => null))}`); });
  results.push('開いたカードは、描き直しで部品が作り直されても開いたまま');
  await foldHost.locator('.fold-btn').click();
  await waitUntil(async () => (await foldState()).expanded === 'false', '押せば閉じる（人が閉じたときだけ閉じる）', 5_000);

  // ---- 入力欄の札
  const promptId = 'chFeedPrompt';
  const prompt = page.locator('#' + promptId);
  const preview = page.locator(`#${promptId} msg-ref-preview`);
  async function clear() {
    // 押すと札の上に当たることがある（札は押しても入力欄に入らない作り）ので、入力欄に直に入る
    await prompt.focus();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await waitUntil(async () => (await preview.count()) === 0 && !(await prompt.evaluate((n) => n.value)), '入力欄が空になる', 5_000);
  }
  const paste = (text) => prompt.evaluate((n, text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  async function expectPreview(label) {
    await waitUntil(async () => (await page.locator(`#${promptId} msg-ref-preview[data-state="ok"]`).count()) === 1, label, 5_000);
    const text = await preview.evaluate((n) => n.textContent);
    check(text.includes('原因は x です') && !text.includes('**'), `${label}（2 行目は記号を抜いた 1 行の字）`, text);
  }

  await clear();
  await paste(link);
  await expectPreview('リンクを貼ると入力欄に札が出る');
  if (shots) await page.screenshot({ path: path.join(shots, 'preview-1280.png') });

  // 変換の終わりを取りこぼした（compositionstart だけが来た）まま貼る
  await clear();
  await prompt.evaluate((n) => n.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' })));
  await paste(link);
  await expectPreview('変換の終わりを取りこぼしても、貼れば札が出る');
  await prompt.evaluate((n) => n.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })));
  await sleep(100);

  // input を出さずに字を入れる（下書きの差し込みなどと同じ口）
  await clear();
  await prompt.evaluate((n, text) => n.setRangeText(text, 0, 0), link);
  await expectPreview('input を出さずに字を入れても札が出る');

  // 引けなかった（つなぎ直しの途中など）札は開けば移れる札のまま残り、打ち直さなくても間を置いて引き直して中身が出る。
  // 別のページで、時計を進められるようにし、そのリンクの最初の読みだけ失敗させる
  {
    // 前の段で入力欄に入れたリンクは、入力欄を離れる・ページが隠れると、下書きとして端末（localStorage）とサーバーに写る。
    // 同じ端末の入れ物を使う別のページで同じチャンネルを開くと、その下書きが入力欄に戻り、貼ったリンクと間を空けずに
    // つながって 1 つの URL（msg が壊れた、見つからない発言）になる。空にして、両方の写しが消えてから開く。
    // 写るかどうかは窓の扱いで OS ごとに揺れる（Linux の CI では写った）ので、先に入力欄を離れて、どこでも写った後からそろえる
    await prompt.evaluate((n) => n.blur());
    await clear();
    const draftKey = `ch:${channel.id}`;
    await waitUntil(async () => !(await page.evaluate((key) => (localStorage.getItem('pleiad-channel-drafts') ?? '').includes(JSON.stringify(key)), draftKey))
      && !(await invoke('drafts.load', { key: draftKey }))?.text, '前の段の下書きが消える', 5_000);
    const retryPage = await rig.ctx.newPage();
    try {
      retryPage.on('pageerror', (e) => rig.pageErrors.push(e.message));
      let failReads = 0;
      await retryPage.routeWebSocket(/\/ws/, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((data) => {
          let frame = null;
          try { frame = JSON.parse(String(data)); } catch { /* 文字でない */ }
          if (failReads > 0 && frame?.command === 'invoke' && frame.args?.op === 'channels.read' && frame.args.args?.threadId === lone.id) {
            failReads--;
            ws.send(JSON.stringify({ kind: 'response', id: frame.id, ok: false, error: 'busy', code: 'BUSY' }));
            return;
          }
          server.send(data);
        });
      });
      await retryPage.clock.install();
      await retryPage.goto(rig.url + feedHash, { waitUntil: 'load' });
      await retryPage.evaluate(() => document.getElementById('onboardingDialog')?.close());
      await retryPage.locator(`#chFeed [data-post-id="${lone.id}"]`).waitFor({ timeout: 30_000 });
      const retryPrompt = retryPage.locator('#' + promptId);
      failReads = 1;
      await retryPrompt.evaluate((n, text) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, linkTo(lone));
      const pasted = await retryPrompt.evaluate((n) => n.value);
      check(pasted === linkTo(lone), '引き直しを見るページの入力欄は、貼ったリンクだけになる', pasted);
      // 引くのに失敗した札は、送った後のカードと同じく、開けば移れる札（far）を出したまま
      const retryPreview = retryPage.locator(`#${promptId} msg-ref-preview`);
      const farLabel = '引けなかった札は下ろさず、開けば移れる札を出したまま';
      await waitUntil(async () => failReads === 0 && (await retryPage.locator(`#${promptId} msg-ref-preview .ref-mini.st`).count()) === 1, farLabel, 10_000);
      results.push(farLabel);
      await retryPreview.evaluate((n) => { window.__retryPreview = n; });
      await retryPage.clock.fastForward(31_000);
      const retryBody = retryPage.locator(`#${promptId} msg-ref-preview .ref-mini:not(.st) .ref-l2`);
      await waitUntil(async () => (await retryBody.count()) === 1, '間を置くと、打たなくても引き直して札に中身が出る', 10_000);
      results.push('間を置くと、打たなくても引き直して札に中身が出る');
      check(await retryPreview.evaluate((n) => n === window.__retryPreview), '引き直しても札を出し直さない（同じ札の中身が入れ替わる）');
      const text = await retryBody.textContent();
      check(text.includes('あとで出る投稿です'), '引き直した札に中身が出る', text);
    } finally { await retryPage.close(); }
  }

  // ---- 撮る: カード（1280）・360・ダーク
  if (shots) {
    const post = page.locator(`#chFeed [data-post-id="${quoting.id}"]`);
    await post.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'card-1280.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(300);
    await page.screenshot({ path: path.join(shots, 'preview-card-1280-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
    const narrow = await rig.browser.newContext({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true, locale: 'ja-JP' });
    try {
      const small = await narrow.newPage();
      await small.goto(rig.url + feedHash, { waitUntil: 'load' });
      await small.evaluate(() => document.getElementById('onboardingDialog')?.close());
      const smallPost = small.locator(`#chFeed [data-post-id="${quoting.id}"]`);
      await smallPost.waitFor({ timeout: 30_000 });
      await small.locator(`#chFeed [data-post-id="${quoting.id}"] msg-ref-card .ref-body strong`).waitFor({ timeout: 15_000 });
      await smallPost.scrollIntoViewIfNeeded();
      await small.screenshot({ path: path.join(shots, 'card-360.png') });
      await small.locator('#' + promptId).evaluate((n, text) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, link);
      await small.locator(`#${promptId} msg-ref-preview[data-state="ok"]`).waitFor({ timeout: 10_000 });
      await sleep(300);
      await small.screenshot({ path: path.join(shots, 'preview-360.png') });
      await small.emulateMedia({ colorScheme: 'dark' });
      await sleep(300);
      await small.screenshot({ path: path.join(shots, 'preview-360-dark.png') });
    } finally { await narrow.close(); }
  }

  check(rig.pageErrors.length === 0, 'ページの例外が無い', rig.pageErrors);
  for (const label of results) console.log(`OK ${label}`);
  if (consoleErrors.length) console.log('console errors:', consoleErrors.slice(0, 5));
  console.log(`message-ref-preview: ${results.length} checks passed`);
} catch (error) {
  for (const label of results) console.log(`OK ${label}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await rig.close();
}
