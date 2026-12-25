import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// 返信が多いスレッドで、上へさかのぼっても返信が消えず、全部読み込めて止まること。
// bot の返信は道具の呼び出しを 2 つ以上含む（作業ログに「束」ができる）。束は paint の中で別の React の根へ描くので、
// 古いページの行が新しく並ぶとき（会話の履歴は読み込み済み）に React のコミットの中で作ると、返信の一覧ごと消えて
// 「前の投稿を読み込んでいます…」だけが残っていた。
const TURNS = Number(process.env.TURNS ?? 55);   // 返信は TURNS × 2 件（人 + bot）
const rig = await startRig({ tag: 'channels-thread-older' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'Older', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿' });
  const countReplies = async () => {
    let n = 0, before;
    for (;;) {
      const page = await invoke('channels.read', { channelId: channel.id, threadId: root.id, limit: 100, ...(before ? { before } : {}) });
      n += page.posts.filter((p) => p.threadId === root.id).length;
      if (!page.nextBefore) return n;
      before = page.nextBefore;
    }
  };
  for (let i = 1; i <= TURNS; i++) {
    const steps = JSON.stringify({ steps: [
      { tool: 'Bash', input: { command: `echo ${i}` }, result: `o${i}`, ms: 20 },
      { tool: 'Read', input: { file_path: `/x/${i}.txt` }, result: `r${i}`, ms: 20 },
      { text: `返事 ${i} です。` },
    ] });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `@Owl steps:${steps}` });
    await waitUntil(async () => (await countReplies()) >= i * 2, `bot reply ${i}`, 30_000, 100);
  }
  const total = await countReplies();

  const hash = `#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`;
  const page = rig.page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  await page.goto(rig.url + hash);
  await page.locator('#chThread .th-replies [data-post-id]').first().waitFor();
  const state = () => page.evaluate(() => {
    const log = document.querySelector('#chThread .th-log');
    const older = log.querySelector('.ch-older');
    return {
      rows: log.querySelectorAll('.th-replies [data-post-id]').length,
      olderShown: Boolean(older && !older.hidden),
      rdiv: log.querySelector('.th-rdiv')?.textContent,
      bundles: log.querySelectorAll('.th-replies .bundle').length,
      worklogs: log.querySelectorAll('.th-replies details.th-worklog').length,
    };
  });
  const seen = [await state()];
  assert.ok(seen[0].olderShown, 'まだ前の投稿がある');
  // 追加は最大 4 件。毎回、前より返信が増えたことを確かめてから次のスクロールへ。
  for (let step = 0; seen.at(-1).rows < total; step++) {
    const before = seen.at(-1).rows;
    await page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
    await page.waitForFunction(n => document.querySelectorAll('#chThread .th-replies [data-post-id]').length > n, before);
    const s = await state();
    assert.ok(s.rows > before && s.rows <= before + 4, '上端で 1〜4 件ずつ足す');
    seen.push(s);
    console.log('step', step, s);
    if (!s.olderShown) break;
  }
  const last = seen.at(-1);
  assert.deepEqual(errors, [], `ページでエラーが出た: ${errors.join(' / ')}`);
  assert.ok(seen.every((s) => s.rows > 0), '途中で返信が空にならない');
  assert.equal(last.olderShown, false, '読み込み中の表示が残っている');
  assert.equal(last.rows, total, `返信が ${total} 件並ぶ（今は ${last.rows} 件）`);
  assert.equal(last.rdiv, `${total} 件の返信`);
  // 閉じた作業ログは見出しだけを描き、中身（束・カード）は開くまで作らない（#531）。開くと束が出る
  assert.ok(last.worklogs > 0, '作業ログの見出しが描かれている');
  assert.equal(last.bundles, 0, '閉じた作業ログの中身は作らない');
  await page.evaluate(() => document.querySelector('#chThread .th-replies details.th-worklog > summary').click());
  await waitUntil(() => page.evaluate(() => document.querySelectorAll('#chThread .th-replies details.th-worklog[open] .bundle').length > 0), '開いた作業ログに束が出る', 10_000, 100);
  console.log('ok', last);

  // 流れ: 返信の無い 1 行の投稿ばかりでも、縦に長い画面が埋まり、スクロールで前の投稿に届く
  const short = await invoke('channels.create', { name: 'Short', members: [] });
  for (let i = 1; i <= 40; i++) await invoke('channels.post', { channelId: short.id, text: `短い投稿 ${i}` });
  const tall = await rig.browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'ja-JP' });
  await tall.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(short.id));
  await tall.locator('#chFeed .post').first().waitFor();
  await tall.waitForFunction(() => { const log = document.querySelector('#chFeed .ch-log'); return log.scrollHeight > log.clientHeight; }, null, { timeout: 10_000 });
  assert.ok(await tall.locator('#chFeed .post').count() < 20, '画面が埋まったら続きを読まない');

  // ボードで開いてから［投稿］へ切り替えたときも、同じように画面が埋まる
  await tall.evaluate(() => document.getElementById('onboardingDialog')?.close());
  const seg = tall.locator('#channelsView .top .ch-view-seg');
  await seg.locator('[data-view=board]').click();
  await tall.reload();
  await tall.locator('.bd-host .bd-card').first().waitFor();
  assert.equal(await tall.locator('#chFeed .post').count(), 0, 'ボードで開いたときは投稿を読まない');
  await seg.locator('[data-view=posts]').click();
  await tall.locator('#chFeed .post').first().waitFor();
  await tall.waitForFunction(() => { const log = document.querySelector('#chFeed .ch-log'); return log.scrollHeight > log.clientHeight; }, null, { timeout: 10_000 });
} finally {
  await rig.close();
}
