// Issue #468: スレッドを開く・上へさかのぼるときの、余計な読みと描き直しを抑える。
//   - 分岐が無いスレッドを開いても、チャンネルの流れを読まない（分岐の材料はスレッドの読みが返す）
//   - 分岐があるスレッドでも、兄弟のスレッドを 100 件ずつ読まない
//   - 上へさかのぼったときは、足した行だけを描く（既にある行の .post-body を置き換えない）
//
// 実行: node tests/browser/channels-thread-reads.mjs
import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// この試験の画面（1280 × 800）での返信の上限。分岐点は初回の範囲より前に置く。
const FIRST_PAGE = 10;
const OLDER_PAGE = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hashOf = (channelId, threadId) => `#pleiad/channels/channel/${encodeURIComponent(channelId)}${threadId ? `/${encodeURIComponent(threadId)}` : ''}`;

/** 通信が静かになるまで待つ（開いた後に続く読みを数え終える） */
async function quiet(rig, ms = 1200, max = 8000) {
  const start = Date.now();
  let frames = rig.wire.snapshot().frames, at = Date.now();
  while (Date.now() - at < ms && Date.now() - start < max) {
    await sleep(200);
    const now = rig.wire.snapshot().frames;
    if (now !== frames) { frames = now; at = Date.now(); }
  }
}

// 数えた channels.read の中身（threadId・before・limit）。要らない読みをしたかを、数だけでなく中身で見る
const readsOf = (wire) => wire.ops['channels.read']?.calls ?? [];
const feedReads = (wire) => readsOf(wire).filter((a) => !a.threadId);                        // チャンネルの流れの読み
const pageReads = (wire) => readsOf(wire).filter((a) => a.threadId && a.limit === FIRST_PAGE && a.before === undefined);  // スレッドの最初のページ（最初の画面に要る分だけ）
const siblingReads = (wire) => readsOf(wire).filter((a) => a.threadId && a.limit >= 100);     // 兄弟のスレッドを 100 件ずつ

async function seed(rig, { replies }) {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
  const channel = await invoke('channels.create', { name: 'Reads', members: [bot.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿です。' });
  const ids = [];
  for (let i = 1; i <= replies; i++) {
    const p = await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `返信 ${i}: 本文です。` });
    ids.push(p.id ?? p.post?.id);
  }
  return { invoke, channel, root, ids };
}

async function openThread(rig, channel, root, { expectReplies }) {
  await rig.page.goto(rig.url + hashOf(channel.id));
  await rig.page.locator(`#chFeed [data-post-id="${root.id}"]`).waitFor({ timeout: 30_000 });
  await quiet(rig);   // 流れの読みが終わってから数え始める
  rig.wire.reset();
  await rig.page.evaluate((hash) => { location.hash = hash; }, hashOf(channel.id, root.id));
  await rig.page.locator('#chThread .th-replies [data-post-id]').first().waitFor({ timeout: 30_000 });
  await waitUntil(async () => (await rig.page.evaluate(() => document.querySelectorAll('#chThread .th-replies [data-post-id]').length)) === expectReplies,
    `thread rows ${expectReplies}`, 30_000, 50);
  await quiet(rig);
  return rig.wire.snapshot();
}

const rowsOf = (rig) => rig.page.evaluate(() => ({
  replies: document.querySelectorAll('#chThread .th-replies [data-post-id]').length,
  // 「分岐元」の 1 行も .th-branch を持つので、分岐の行（branch-row）だけを数える
  branches: document.querySelectorAll('#chThread .th-branch:not(.th-branch-from)').length,
  branchNames: [...document.querySelectorAll('#chThread .th-branch:not(.th-branch-from) .branch-name')].map((n) => n.textContent),
  branchLabels: [...document.querySelectorAll('#chThread .th-branch:not(.th-branch-from) .branch-tip')].map((n) => n.getAttribute('aria-label') ?? ''),
  fromText: document.querySelector('#chThread .th-branch-from')?.textContent ?? '',
}));

// ---- 分岐が無いスレッド: 開いて読むのはスレッドの最初のページだけ
{
  const rig = await startRig({ tag: 'thread-reads-plain' });
  try {
    const { channel, root, ids } = await seed(rig, { replies: 20 });
    const wire = await openThread(rig, channel, root, { expectReplies: FIRST_PAGE });
    assert.deepEqual(await rig.page.locator('#chThread .th-replies [data-post-id]').evaluateAll(nodes => nodes.map(n => n.dataset.postId)), ids.slice(-FIRST_PAGE));
    const rows = await rowsOf(rig);
    assert.deepEqual(feedReads(wire), [], '分岐が無いのにチャンネルの流れを読んでいる');
    assert.deepEqual(siblingReads(wire), [], '兄弟のスレッドを読んでいる');
    assert.equal(pageReads(wire).length, 1, `スレッドの最初のページの読みが 1 回でない（${pageReads(wire).length} 回）`);
    assert.equal(rows.replies, FIRST_PAGE, `返信 ${FIRST_PAGE} 件が並ぶ`);
    assert.equal(rows.branches, 0, '分岐が無ければ分岐の行は出ない');
    assert.deepEqual(rig.pageErrors, [], `ページのエラー: ${rig.pageErrors.join(' / ')}`);
    console.log('ok: 分岐なし', { reads: readsOf(wire) });
  } finally { await rig.close(); }
}

// ---- 分岐があるスレッド: 兄弟を読まず、分岐の行と「分岐元」の題を出す
{
  const rig = await startRig({ tag: 'thread-reads-branch' });
  try {
    const { invoke, channel, root, ids } = await seed(rig, { replies: 20 });
    const made = await invoke('channels.branchThread', { channelId: channel.id, threadId: root.id, atPostId: ids[9] });
    await openThread(rig, channel, root, { expectReplies: FIRST_PAGE });
    await rig.page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
    await rig.page.locator('#chThread .th-branch').first().waitFor();
    const wire = rig.wire.snapshot();
    const rows = await rowsOf(rig);
    assert.deepEqual(feedReads(wire), [], 'チャンネルの流れを読んでいる');
    assert.deepEqual(siblingReads(wire), [], '兄弟のスレッドを 100 件ずつ読んでいる');
    assert.equal(rows.branches, 1, '分岐の行が 1 本出る');
    assert.deepEqual(rows.branchNames, ['オリジナル', '枝 1'], `分岐の行の中身: ${rows.branchNames.join(' / ')}`);
    // 元のスレッド: 分岐点より後ろは 10 件。枝: 0 件（分けた投稿より後ろの投稿の数）
    assert.ok(rows.branchLabels.some((l) => l.includes('オリジナル') && l.includes('10 件')), `オリジナルの件数: ${rows.branchLabels.join(' / ')}`);
    assert.ok(rows.branchLabels.some((l) => l.includes('枝 1') && l.includes('0 件')), `枝 1 の件数: ${rows.branchLabels.join(' / ')}`);

    // 枝の画面: 頭に「分岐元: 「題」の発言から」。ここでもスレッドの最初のページだけを読む
    rig.wire.reset();
    await rig.page.evaluate((hash) => { location.hash = hash; }, hashOf(channel.id, made.threadId));
    await rig.page.locator('#chThread .th-branch-from').waitFor({ timeout: 30_000 });
    await quiet(rig);
    const branchWire = rig.wire.snapshot();
    const branchRows = await rowsOf(rig);
    assert.ok(branchRows.fromText.includes('分岐元') && branchRows.fromText.includes('根の投稿です。'), `分岐元の行: ${branchRows.fromText}`);
    assert.equal(branchRows.branches, 1, '枝の画面にも分岐の行（1 本）が出る');
    assert.deepEqual(feedReads(branchWire), [], '枝を開くときにチャンネルの流れを読んでいる');
    assert.equal(pageReads(branchWire).length, 1, `枝の最初のページの読みが 1 回でない（${pageReads(branchWire).length} 回）`);
    assert.deepEqual(rig.pageErrors, [], `ページのエラー: ${rig.pageErrors.join(' / ')}`);
    console.log('ok: 分岐あり', { reads: readsOf(wire), branchReads: readsOf(branchWire), fromText: branchRows.fromText });
  } finally { await rig.close(); }
}

// ---- 上へさかのぼる: 足した行だけを描き、既にある行の本文はそのまま。読むのは手前のページだけ
{
  const rig = await startRig({ tag: 'thread-reads-older' });
  try {
    const { channel, root } = await seed(rig, { replies: 110 });
    await openThread(rig, channel, root, { expectReplies: FIRST_PAGE });
    await rig.page.evaluate(() => {
      window.__bodies = new Map([...document.querySelectorAll('#chThread .th-replies [data-post-id]')]
        .map((n) => [n.dataset.postId, n.querySelector('.post-body')]));
    });
    rig.wire.reset();
    await rig.page.evaluate(() => { document.querySelector('#chThread .th-log').scrollTop = 0; });
    await waitUntil(async () => (await rig.page.evaluate(() => document.querySelectorAll('#chThread .th-replies [data-post-id]').length)) === FIRST_PAGE + OLDER_PAGE,
      'older rows added', 30_000, 100);
    await quiet(rig);
    const wire = rig.wire.snapshot();
    const kept = await rig.page.evaluate(() => {
      const rows = new Map([...document.querySelectorAll('#chThread .th-replies [data-post-id]')].map((n) => [n.dataset.postId, n]));
      return [...window.__bodies].every(([id, body]) => body.isConnected && rows.get(id)?.querySelector('.post-body') === body);
    });
    assert.ok(kept, '既にある行の .post-body を置き換えている（足した行だけを描いていない）');
    assert.deepEqual(feedReads(wire), [], '遡りのときにチャンネルの流れを読んでいる');
    const older = readsOf(wire).filter((a) => a.before !== undefined);
    assert.equal(older.length, 1, `手前のページの読みが 1 回でない（${older.length} 回）`);
    assert.equal(older[0].limit, OLDER_PAGE);
    assert.deepEqual(rig.pageErrors, [], `ページのエラー: ${rig.pageErrors.join(' / ')}`);
    console.log('ok: 遡り', { read: older });
  } finally { await rig.close(); }
}
