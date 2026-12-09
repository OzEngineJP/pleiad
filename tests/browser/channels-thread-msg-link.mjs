import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// 返信の多いスレッドで、発言へのリンク（…?msg=<投稿の id>）を押すと、まだ読み込んでいない古い返信まで読み込んでから
// その返信へ送って光らせること。同じスレッドの中のリンク（住所が変わらない）でも、別のスレッドからでも同じ。
// リンクの下の引用カード（元の投稿の中身）も、古い返信を遡って出ること。
// 見つからない発言（id が無い）へのリンクは、黙って何もしないのではなく、見つからないことを知らせること。
// 不具合の報告: 返信が 1,400 件ほどのスレッドで、古い返信へのリンクを押しても動かず、カードも出なかった。
const FILLER = Number(process.env.FILLER ?? 200);   // 開いたときは最後の 50 件だけ読む。対象はそれより 180 件ほど前
const rig = await startRig({ tag: 'channels-thread-msg-link' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'Links', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '長いスレッドの根' });
  const ids = [];
  for (let i = 1; i <= FILLER; i++) ids.push((await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `返信 ${i} です。` })).id);
  const target = ids[19];   // 返信 20（末尾から 180 件ほど前）
  const origin = new URL(rig.url).origin;
  const threadHash = (threadId) => `#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(threadId)}`;
  const link = (threadId, postId) => `${origin}/${threadHash(threadId)}?msg=${encodeURIComponent(postId)}`;
  const missing = 'p_0mxmissing00000';

  // 不具合の報告と同じ形: bot の返信の本文に、同じスレッドの古い返信へのリンクを 1 行で書く
  const said = (posts) => posts.find((p) => p.author?.kind === 'bot' && String(p.text).includes('前の件'));
  const steps = JSON.stringify({ steps: [{ text: `**前の件**\n${link(root.id, target)}\n\nこの件の続きです。` }] });
  await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `@Owl steps:${steps}` });
  let botPost = null;
  await waitUntil(async () => {
    botPost = said((await invoke('channels.read', { channelId: channel.id, threadId: root.id, limit: 10 })).posts);
    return Boolean(botPost && botPost.state !== 'streaming' && String(botPost.text).includes('?msg='));
  }, 'bot のリンクの返信', 30_000, 100);
  // 見つからない発言へのリンク（同じスレッド）
  const gonePost = await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `無い発言\n${link(root.id, missing)}` });
  // 別のスレッドから、最初のスレッドの古い返信へ
  const other = await invoke('channels.post', { channelId: channel.id, text: '別のスレッドの根' });
  const fromOther = await invoke('channels.post', { channelId: channel.id, threadId: other.id, text: `あちらの件\n${link(root.id, target)}` });

  const page = rig.page;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });

  /** 対象の返信が光ったか（.flash が付いた）を、押す前から見張る */
  const watchFlash = (id) => page.evaluate((id) => {
    window.__flashed = false;
    window.__flashObserver?.disconnect();
    const observer = new MutationObserver(() => {
      const node = document.querySelector(`#chThread .th-replies [data-post-id="${CSS.escape(id)}"]`);
      if (node?.classList.contains('flash')) window.__flashed = true;
    });
    observer.observe(document.querySelector('#chThread'), { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    window.__flashObserver = observer;
  }, id);
  /** 対象の返信が並び、スレッドの見えている範囲に入ったか */
  const inView = (id) => page.evaluate((id) => {
    const log = document.querySelector('#chThread .th-log');
    const node = log?.querySelector(`.th-replies [data-post-id="${CSS.escape(id)}"]`);
    if (!node) return { found: false };
    const a = log.getBoundingClientRect(), b = node.getBoundingClientRect();
    return { found: true, visible: b.bottom > a.top && b.top < a.bottom, flashed: window.__flashed === true || node.classList.contains('flash') };
  }, id);
  const cardOf = (postId) => page.evaluate((postId) => {
    const post = document.querySelector(`#chThread [data-post-id="${CSS.escape(postId)}"]`);
    const card = post?.querySelector('msg-ref-card .msg-ref');
    return { post: Boolean(post), card: card ? { cls: card.className, text: card.textContent } : null, name: post?.querySelector('a.msg-link')?.textContent ?? null };
  }, postId);
  const openThread = async (threadId) => {
    await page.goto(rig.url + threadHash(threadId));
    await page.locator('#chThread .th-replies [data-post-id]').first().waitFor();
  };

  // 1) 同じスレッドの中のリンク
  await openThread(root.id);
  await page.locator(`#chThread [data-post-id="${botPost.id}"] a.msg-link`).waitFor();
  assert.equal((await inView(target)).found, false, '開いた直後は、対象の古い返信はまだ読み込んでいない');
  // リンクの下に、元の投稿の中身のカードが出る（場所の名前だけで終わらない）
  await waitUntil(async () => (await cardOf(botPost.id)).card?.cls.split(' ').includes('msg-ref') && !(await cardOf(botPost.id)).card.cls.includes('ld'),
    '引用カードが届く', 15_000, 100).catch(() => {});
  const card = await cardOf(botPost.id);
  console.log('card', card);
  assert.ok(card.card, `引用カードが出る（今は ${JSON.stringify(card)}）`);
  assert.ok(card.card.text.includes('返信 20 です。'), `カードに元の返信の中身が出る（今は ${card.card.text}）`);
  await watchFlash(target);
  await page.locator(`#chThread [data-post-id="${botPost.id}"] a.msg-link`).click();
  await waitUntil(async () => { const s = await inView(target); return s.found && s.visible && s.flashed; }, '同じスレッドの古い返信へ移って光る', 20_000, 100)
    .catch(async (e) => { console.log('same-thread state', await inView(target)); throw e; });
  assert.equal(page.url().includes('?msg='), false, '移った後は住所に ?msg= を残さない');

  // 2) 別のスレッドから
  await openThread(other.id);
  await page.locator(`#chThread [data-post-id="${fromOther.id}"] a.msg-link`).waitFor();
  await page.locator(`#chThread [data-post-id="${fromOther.id}"] a.msg-link`).click();
  await waitUntil(() => page.evaluate((id) => location.hash.includes(id), root.id), '元のスレッドへ移る', 10_000, 50);
  await page.waitForFunction(() => document.querySelector('#chThread .th-replies [data-post-id]'));
  await watchFlash(target);
  await waitUntil(async () => { const s = await inView(target); return s.found && s.visible && s.flashed; }, '別のスレッドから古い返信へ移って光る', 20_000, 100)
    .catch(async (e) => { console.log('other-thread state', await inView(target)); throw e; });

  // 3) 見つからない発言: 黙らずに知らせる（待ちの字は出さない）
  await openThread(root.id);
  await page.locator(`#chThread [data-post-id="${gonePost.id}"] a.msg-link`).waitFor();
  await page.locator(`#chThread [data-post-id="${gonePost.id}"] a.msg-link`).click();
  await waitUntil(() => page.evaluate(() => {
    const toast = document.querySelector('.file-toast');
    return Boolean(toast && !toast.hidden && /見つかりません|not found/i.test(toast.textContent));
  }), '見つからないことを知らせる', 20_000, 100);

  assert.deepEqual(errors, [], `ページでエラーが出た: ${errors.join(' / ')}`);
  console.log('ok');
} finally {
  await rig.close();
}
