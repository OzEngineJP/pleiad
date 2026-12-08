// スレッドを開いた直後の位置を、本物のブラウザーと CSS で確かめる。
//   1. 高さのばらばらな投稿が多いスレッドを開くと、開いた直後・数フレーム後・画像の読み込み後の
//      どれでも一番下（最新の投稿）に居る（scrollTop + clientHeight が scrollHeight と数 px 以内）。
//   2. 人が上へスクロールしたら、勝手に一番下へ戻さない。
//   3. 画面外の投稿は content-visibility:auto のまま（長いスレッドの描画の速さは落とさない）。
// 実行: node tests/browser/thread-open-latest.mjs
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startRig, sleep, waitUntil } from '../lib/child-modal-rig.mjs';

// 縦 180px の PNG（添付の画像が後から読み込まれて、投稿の高さが変わることを作る）
function png(width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      raw[at] = 90; raw[at + 1] = 140; raw[at + 2] = 200;
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const rig = await startRig({ tag: 'thread-open-latest' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Latest' });
  const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿' });
  const scope = { channelId: channel.id, threadId: root.id };
  const count = Number(process.env.POSTS ?? 300);
  for (let i = 0; i < count; i++) {
    const paragraphs = 1 + (i * 7) % 5;
    const text = Array.from({ length: paragraphs }, (_, k) => `投稿 ${i} の段落 ${k}: ${'本文です。'.repeat(10 + ((i + k) % 12))}`).join('\n\n');
    await invoke('channels.post', { ...scope, text });
  }
  const imagePath = path.join(rig.work, 'wide.png');
  writeFileSync(imagePath, png(240, 180));
  const imagePost = await invoke('channels.post', { ...scope, text: '[添付] 画像',
    attachments: [{ path: imagePath, name: 'wide.png', mime: 'image/png' }] });
  const last = await invoke('channels.post', { ...scope, text: '最後の投稿です。' });

  const page = rig.page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hash = `#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`;
  await page.goto(rig.url + hash);
  await page.locator(`#chThread .post[data-post-id="${last.id}"]`).waitFor();

  const shape = () => page.evaluate(() => {
    const log = document.querySelector('#chThread .th-log');
    const posts = [...log.querySelectorAll('.post')];
    const lastPost = posts[posts.length - 1];
    const lastRect = lastPost.getBoundingClientRect();
    const logRect = log.getBoundingClientRect();
    return {
      away: Math.round(log.scrollHeight - log.clientHeight - log.scrollTop),
      lastInView: lastRect.top >= logRect.top - 1 && lastRect.bottom <= logRect.bottom + 1,
      top: Math.round(log.scrollTop), height: log.scrollHeight, clientHeight: log.clientHeight,
      posts: posts.length,
      firstVisibility: getComputedStyle(posts[0]).contentVisibility,
    };
  });
  // 画面に描かれる 1 コマの区切りで測る。高さが伸びた直後は、末尾への合わせ直し（ResizeObserver）が同じコマの描画の前に入るので、
  // 「伸びた」と「合わせ直した」の間の測りには当たらない（evaluate は途中のコマにも割り込めるため、1 回の測りだけで落とさない）
  const afterFrame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const atEnd = async (label) => {
    let s = null;
    // 一時の取りこぼし（1 コマだけ末尾から離れる）は待つ。ずっと離れたままなら落とす
    for (let i = 0; i < 30; i++) {
      await afterFrame();
      s = await shape();
      if (s.away <= 4 && s.lastInView) break;
      await sleep(50);
    }
    assert.ok(s.away <= 4, `${label}: 一番下に居る (away ${s.away}px, top ${s.top} / ${s.height - s.clientHeight})`);
    assert.ok(s.lastInView, `${label}: 最後の投稿が画面の中にある`);
    return s;
  };

  await waitUntil(async () => (await shape()).away <= 4, '開いた直後に一番下へ届く', 5_000);
  const opened = await atEnd('開いた直後');
  await sleep(300);
  const settled = await atEnd('数フレーム後');
  await waitUntil(() => page.evaluate((id) => {
    const img = document.querySelector(`#chThread .post[data-post-id="${id}"] img`);
    return Boolean(img && img.complete && img.naturalWidth);
  }, imagePost.id), '画像が読み込まれる', 15_000);
  await sleep(100);
  const withImage = await atEnd('画像の読み込み後');
  assert.ok(withImage.height >= opened.height, '画像の分だけ高さが増えている');
  assert.equal(opened.firstVisibility, 'auto', '画面外の投稿は content-visibility:auto のまま');

  // 追従が落ち着いたあとに、画像の読み込みのように最後の投稿が後から 200px 伸びても、一番下に居続ける
  await sleep(500);
  const grow = (px) => page.evaluate((h) => {
    const posts = document.querySelectorAll('#chThread .post');
    const body = posts[posts.length - 1].querySelector('.post-body') ?? posts[posts.length - 1];
    const pad = body.querySelector('.late-growth') ?? Object.assign(document.createElement('div'), { className: 'late-growth' });
    pad.style.height = `${h}px`; body.append(pad);
  }, px);
  await grow(200);
  const grown = await atEnd('あとから 200px 伸びたあと');
  assert.ok(grown.height >= withImage.height + 150, `高さが伸びた (${withImage.height} -> ${grown.height})`);

  const rect = await page.evaluate(() => { const r = document.querySelector('#chThread .th-log').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
  await page.mouse.move(rect.x, rect.y);
  await page.mouse.wheel(0, -400);
  await sleep(300);
  const up = await shape();
  assert.ok(up.away > 40, `上へスクロールした (away ${up.away}px)`);
  await sleep(700);
  const after = await shape();
  assert.ok(after.away > 40 && Math.abs(after.top - up.top) <= 2, `勝手に一番下へ戻さない (top ${up.top} -> ${after.top}, away ${after.away}px)`);

  // 読み返している間に末尾が伸びても、読んでいる所は動かさない
  await grow(400);
  await afterFrame(); await sleep(300);
  const reading = await shape();
  assert.ok(reading.away > 40 && Math.abs(reading.top - after.top) <= 2, `読み返している間は伸びても動かさない (top ${after.top} -> ${reading.top}, away ${reading.away}px)`);

  assert.deepEqual(errors, [], '画面のエラーが無い');
  console.log(`ok: posts ${opened.posts}, height ${opened.height} -> ${withImage.height}, away ${opened.away}/${settled.away}/${withImage.away}px, scrolled up to ${after.away}px`);
} finally {
  await rig.close();
}