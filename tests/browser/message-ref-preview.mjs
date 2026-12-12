// 発言へのリンクの、入力欄の札（web/composer/ref-preview.mjs）と送った後の引用カード（web/ui/history/MessageRefs.tsx）を実ブラウザーで確かめる。
//   - チャンネルの入力欄にリンクを貼ると、リンクの行の下に札が出て、2 行目は記号を抜いた 1 行の字になる
//   - 変換の終わり（compositionend）を取りこぼしても、貼れば札が出る（変換中の印が残ったままにならない）
//   - input を出さずに字を入れた（setRangeText）ときも札が出る
//   - 引けなかった（つなぎ直しの途中など）札は、送った後のカードと同じく開けば移れる札のまま残り、打ち直さなくても間を置いて引き直して中身が出る
//   - 送った後のカードの本文は Markdown として描く（太字・コード・箇条書きが要素になる）。共通の畳みで 4 行ぶんの高さに畳まれ、字の無い矢印で開く。
//     本文の中の発言へのリンクは行き先の名前だけで、カードの中にカードを入れ子にしない
// 実行: node tests/browser/message-ref-preview.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
//   - ページへのリンクのカード（画像）: 長いページは畳んだ間は右の小さな画像だけ、開くと本文の中の画像が元の位置に出る。字が短くても画像が大きいページは畳み、字も画像も小さいページは最初から本文の中の画像。画像の無いページは 1 列
//   SHOTS=<フォルダー> を付けると、1280・360・ダークの画面を撮る
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { startRig, waitUntil, sleep } from '../lib/child-modal-rig.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';

/** 1 色の PNG（本物の大きさを持つ画像。ページに添える） */
function solidPng(width, height) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const at = y * stride + 1 + x * 3; raw[at] = 90; raw[at + 1] = 120; raw[at + 2] = 200; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** ページ 3 枚（長い画像つき・短い画像つき・画像なし）を、サーバーを起こす前にデータ置き場へ書く */
function seedPages(dataDir) {
  const store = openWorkspaceStore(dataDir);
  const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const seedPage = (title, images, blocks) => {
    const created = store.createPage({ title });
    const ids = images.map((image) => {
      const { name, width, height } = typeof image === 'string' ? { name: image, width: 400, height: 250 } : image;
      return store.addAttachment({ pageId: created.id, name, mediaType: 'image/png', bytes: solidPng(width, height).toString('base64'), requestId: crypto.randomUUID() }).id;
    });
    const fresh = store.getPage({ id: created.id });
    store.editBlocks({ id: created.id, ifRevision: fresh.revision, edits: blocks(ids).map((block) => ({ type: 'insert', block })) });
    return created.id;
  };
  const filler = (n) => `${n} 段目: カードの畳みを確かめるための、折り返して何行にもなる長めの文です。`.repeat(3);
  try {
    return {
      longId: seedPage('長い画像つきのページ', ['one.png', 'two.png'], ([a, b]) => [
        para('最初の段落です。'), { type: 'image', attrs: { attachmentId: a } },
        para(filler(2)), para(filler(3)), { type: 'image', attrs: { attachmentId: b } },
        para(filler(4)), para(filler(5)), para(filler(6)),
      ]),
      largeId: seedPage('字は短いが画像が大きいページ', ['large.png'], ([a]) => [para('一行だけの本文です。'), { type: 'image', attrs: { attachmentId: a } }]),
      tinyId: seedPage('字も画像も小さいページ', [{ name: 'tiny.png', width: 40, height: 24 }], ([a]) => [para('一行だけの本文です。'), { type: 'image', attrs: { attachmentId: a } }]),
      plainId: seedPage('画像の無いページ', [], () => [para(filler(1)), para(filler(2)), para(filler(3))]),
    };
  } finally { store.close(); }
}

const results = [];
const check = (ok, label, detail) => { if (!ok) throw new Error(`${label} ${JSON.stringify(detail ?? '')}`); results.push(label); };
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const rig = await startRig({ tag: 'message-ref-preview', seed: seedPages });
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

  // ---- ページへのリンクのカード（画像）: 要素の大きさ・計算済みの style・画面の中の位置で確かめる（往復だけは class も読む）
  {
    const { longId, largeId, tinyId, plainId } = rig.seeded;
    const pageLink = (id) => `${origin}/#pleiad/pages/${id}`;
    const cardOf = async (id, label) => {
      const post = await invoke('channels.post', { channelId: channel.id, text: `${label}\n${pageLink(id)}` });
      const holder = page.locator(`#chFeed [data-post-id="${post.id}"]`);
      await holder.waitFor({ timeout: 15_000 });
      await holder.scrollIntoViewIfNeeded();
      const card = holder.locator('msg-ref-card .page-ref');
      await card.locator('.ref-body').waitFor({ timeout: 15_000 });
      return card;
    };
    // 画像・右の小さな画像・本文の位置を、要素の大きさと style で読む
    const measure = (card) => card.evaluate((root) => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      };
      const thumb = root.querySelector('.ref-thumb');
      const slots = [...root.querySelectorAll('.ref-inimg')].map((slot) => {
        const img = slot.querySelector('img');
        return { slot: box(slot), opacity: getComputedStyle(slot.querySelector('.ref-inimg-in')).opacity,
          img: box(img), loaded: Boolean(img?.complete && img.naturalWidth > 0), src: Boolean(img?.getAttribute('src')) };
      });
      const paragraphs = [...root.querySelectorAll('.ref-body p')].map(box);
      const foldBtn = box(root.querySelector('.fold-btn'));
      const cs = getComputedStyle(root);
      const rest = root.querySelector('.ref-rest');
      const restStyle = rest ? getComputedStyle(rest) : null;
      return {
        thumb: thumb ? { ...box(thumb), opacity: getComputedStyle(thumb).opacity } : null,
        slots, paragraphs, tracks: cs.gridTemplateColumns.split(' ').length, columns: cs.gridTemplateColumns,
        card: box(root), text: box(root.querySelector('.ref-text')), viewport: window.innerHeight,
        foldFit: root.querySelector('.ref-text')?.classList.contains('fold-fit') ?? false,
        expanded: root.querySelector('.ref-text')?.classList.contains('expanded') ?? false,
        foldButton: Boolean(foldBtn && foldBtn.w > 1 && foldBtn.h > 1),
        restMaxHeight: restStyle?.maxHeight,
        restMask: restStyle?.maskImage ?? null,
        restWebkitMask: restStyle?.getPropertyValue('-webkit-mask-image') ?? null,
      };
    });
    const showing = (b) => b && b.w > 1 && b.h > 1;
    // 右の画像は要素ができた後にフェードインする。畳みが決まり、完全に見えた時点の値で検査する。
    const waitFolded = (card, label) => waitUntil(async () => {
      const m = await measure(card);
      return m.foldButton && m.thumb?.opacity === '1' && m;
    }, `${label}が畳まれ、右の小さな画像が完全に表示される`, 10_000)
      .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await measure(card))}`); });

    // 1. 長いページ: 畳んだ間は右の小さな画像が見え、本文の中の画像は見えない。開いて動きが終わると、小さな画像が消え、本文の中の画像が元の位置に見える
    const long = await cardOf(longId, '長いページ');
    const folded = await waitFolded(long, '長いページ');
    check(showing(folded.thumb) && folded.tracks === 2
      && folded.thumb.top >= 0 && folded.thumb.bottom <= folded.viewport,
    '長いページ（畳んだ）: 右の小さな画像が大きさを持って画面に映っている', folded);
    check(folded.slots.length === 2 && folded.slots.every((x) => x.slot.h < 1 && Number(x.opacity) === 0),
      '長いページ（畳んだ）: 本文の中の画像は高さ 0 で見えない', folded.slots);
    check(folded.restMask && folded.restMask !== 'none' && folded.restWebkitMask !== 'none',
      '長いページ（畳んだ）: 字が上限を超えるので、切れた所は今までどおり薄くなる', { mask: folded.restMask, webkitMask: folded.restWebkitMask });
    check(!folded.slots[1].src, '長いページ（畳んだ）: 右の小さな画像でない本文の画像は、まだ読んでいない', folded.slots);
    await long.locator('.fold-btn').click();
    await waitUntil(async () => {
      const m = await measure(long);
      // 本文の高さ制限が外れてからスクロールする（画像のフェードと本文の開閉は別の動き）。
      return m.expanded && m.restMaxHeight === 'none' && Number(m.thumb.opacity) === 0 && m.thumb.w < 1
        && m.slots.every((x) => x.slot.h > 40 && Number(x.opacity) === 1 && x.loaded);
    }, '長いページを開くと、小さな画像が消え、本文の中の画像（2 枚）が読まれて出る', 8_000)
      .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await measure(long))}`); });
    await long.locator('.ref-inimg img').first().evaluate((n) => n.scrollIntoView({ block: 'center', inline: 'nearest' }));
    const opened = await measure(long);
    const inline = opened.slots[0].img;
    check(inline.w > 40 && inline.h > 40 && inline.top >= 0 && inline.bottom <= opened.viewport,
      '長いページ（開いた）: 本文の中の画像が大きさを持って画面に映っている', opened);
    check(inline.top >= opened.paragraphs[0].bottom - 1 && inline.bottom <= opened.paragraphs[1].top + 1,
      '長いページ（開いた）: 1 枚目の画像は本文の元の位置（1 段目と 2 段目の間）にある', opened);
    const second = opened.slots[1].img;
    check(second.w > 40 && second.h > 40 && second.top >= opened.paragraphs[2].bottom - 1 && second.bottom <= opened.paragraphs[3].top + 1,
      '長いページ（開いた）: 2 枚目の画像も元の位置（3 段目と 4 段目の間）にある', opened);
    check(!showing(opened.thumb) || Number(opened.thumb.opacity) === 0, '長いページ（開いた）: 右の小さな画像は消えている', opened.thumb);

    // 開いた後・最初から開くときに、畳みの状態が往復しないことを 1 秒見る
    const steady = async (target, label) => {
      // 目次が届いて本文が作り直されると、同じ状態に戻っても画像の開閉がやり直される。
      const body = await target.locator('.ref-body').elementHandle();
      const states = [];
      for (let i = 0; i < 5; i += 1) {
        const m = await measure(target);
        states.push({ foldFit: m.foldFit, expanded: m.expanded, foldButton: m.foldButton });
        if (i < 4) await sleep(250);
      }
      check(await body.evaluate((n) => n.isConnected), `${label}: 観測中に引用の本文が差し替わらない`);
      await body.dispose();
      check(states.every((x) => x.foldFit === states[0].foldFit && x.expanded === states[0].expanded && x.foldButton === states[0].foldButton),
        `${label}: fold-fit・expanded・ボタンが往復しない`, states);
    };

    // 2. 字は短いが画像が大きいページ: 画像を開いた高さも含めると畳みの上限を超えるので、畳まれ、⌄ と右の小さな画像が出る
    const large = await cardOf(largeId, '字は短いが画像が大きいページ');
    const largeFolded = await waitFolded(large, '字は短いが画像が大きいページ');
    check(showing(largeFolded.thumb) && !largeFolded.foldFit,
      '画像が大きい短いページ（畳んだ）: 右の小さな画像と ⌄ が出る', largeFolded);
    check(largeFolded.slots.length === 1 && largeFolded.slots[0].slot.h < 1 && Number(largeFolded.slots[0].opacity) === 0,
      '画像が大きい短いページ（畳んだ）: 本文の中の画像は高さ 0 で見えない', largeFolded.slots);
    check(largeFolded.restMask === 'none' && largeFolded.restWebkitMask === 'none',
      '画像が大きい短いページ（畳んだ）: 字は切れていないので薄くならない（mask が無い）', { mask: largeFolded.restMask, webkitMask: largeFolded.restWebkitMask });
    await large.locator('.fold-btn').click();
    await waitUntil(async () => {
      const m = await measure(large);
      return m.slots[0].loaded && m.slots[0].slot.h > 40 && Number(m.slots[0].opacity) === 1 && Number(m.thumb.opacity) === 0;
    }, '画像が大きい短いページを開くと、右の小さな画像が消えて本文の中の画像が出る', 8_000)
      .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await measure(large))}`); });
    await large.locator('.ref-inimg img').scrollIntoViewIfNeeded();
    const largeOpen = await measure(large);
    check(largeOpen.slots[0].img.w > 40 && largeOpen.slots[0].img.h > 40 && largeOpen.slots[0].img.top >= largeOpen.paragraphs[0].bottom - 1,
      '画像が大きい短いページ（開いた）: 画像は本文の下の元の位置にある', largeOpen);
    await steady(large, '画像が大きい短いページ（開いた後）');

    // 3. 字も画像も小さく、画像を開いた高さも含めて畳みの上限に収まるページ: 最初から ⌄ も右の小さな画像も無く、本文の中の画像が見えている
    const tiny = await cardOf(tinyId, '字も画像も小さいページ');
    await waitUntil(async () => {
      const m = await measure(tiny);
      return m.slots.length === 1 && m.slots[0].loaded && m.slots[0].slot.h > 10 && Number(m.slots[0].opacity) === 1
        && !m.foldButton && (!m.thumb || Number(m.thumb.opacity) === 0);
    }, '字も画像も小さいページは畳まずに、本文の中の画像が出て右の小さな画像は最初から無い', 8_000)
      .catch(async (error) => { throw new Error(`${error.message} ${JSON.stringify(await measure(tiny))}`); });
    await tiny.locator('.ref-inimg img').scrollIntoViewIfNeeded();
    const fit = await measure(tiny);
    check(Number(fit.slots[0].opacity) === 1 && fit.slots[0].img.w > 1 && fit.slots[0].img.w <= 60 && fit.slots[0].img.h > 1 && fit.slots[0].img.h <= 40
      && fit.slots[0].img.top >= 0 && fit.slots[0].img.bottom <= fit.viewport,
      '字も画像も小さいページ: 小さな画像が最初から画面に映っている', fit);
    check(!fit.foldButton && (!showing(fit.thumb) || Number(fit.thumb.opacity) === 0),
      '字も画像も小さいページ: ⌄ と右の小さな画像は最初から無い', { thumb: fit.thumb, foldButton: fit.foldButton });
    check(fit.slots[0].img.top >= fit.paragraphs[0].bottom - 1, '字も画像も小さいページ: 画像は本文の下（元の位置）にある', fit);
    await steady(tiny, '字も画像も小さいページ');

    // 4. 画像の無いページ: 右の空きを取らない（1 列）
    const plain = await cardOf(plainId, '画像の無いページ');
    await waitUntil(async () => (await measure(plain)).text, '画像の無いページの本文が出る', 10_000);
    const one = await measure(plain);
    check(one.thumb === null && one.slots.length === 0 && one.tracks === 1, '画像の無いページ: 右の小さな画像も置き場も無く、1 列', one);
    check(one.text.right >= one.card.right - 20, '画像の無いページ: 本文はカードの右端近くまで使う（右の空きを取らない）', one);
    await plain.locator('.fold-btn').click();
    await sleep(400);
    const oneOpen = await measure(plain);
    check(oneOpen.tracks === 1 && oneOpen.text.right >= oneOpen.card.right - 20, '画像の無いページ（開いた）: 1 列のまま', oneOpen);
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
