// node tests/browser/channels-last-reply.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// 流れのスレッドの要約に出る「最後の返事の 1 行目」を実ブラウザーで確かめる（bot との DM とチャンネルで同じ）:
// 題の右の空きに 1 行で入る／長い返事は 1 行で切る／題が長くて空きが無いときだけ 1 行増える／題が無ければその場所に入る／
// 文の無い返事は種類の名前／書きかけの間は「作業中」のまま高さも行も変わらない／幅 390 と 1280、ライトとダークで右へはみ出さない。
// SHOT_DIR を渡すと、それぞれの幅と明暗で流れを撮る。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOT_DIR;
const SETTLE_MS = 400;
if (shots) mkdirSync(shots, { recursive: true });
const rig = await startRig({ tag: 'channels-last-reply', gates: true });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: '請求チェック', backend: 'fake' });
  const dm = bot.dmChannelId;
  const channel = await invoke('channels.create', { name: '経理', members: [bot.id] });
  const LONG = '3 件です。いちばん早いのは 12 月 25 日で、残りの 2 件は年明けの 1 月 10 日と 1 月 31 日に支払う予定になっています。請求書はどれも届いていて、金額も合っています。';
  const cases = {
    short: { ask: '今月の締めはいつですか？', title: '締めの日の確認', reply: 'echo:12 月 25 日です。' },
    long: { ask: '今月の支払いを日付の順に並べてください。', title: '今月の支払い予定', reply: `echo:${LONG}` },
    titleLong: { ask: '先月との差額を出してください。', title: '先月と今月の交通費・通信費・消耗品費の差額と、増えた理由の確認（部門ごとの内訳つき、来月の見込みまで）と、承認が要る支払いの一覧', reply: `echo:${LONG}` },
    noTitle: { ask: '領収書はそろっていますか？', reply: 'echo:## 結果\n\n**全部**そろっています。' },
    human: { ask: '見積もりを確認してください。', title: '見積もりの確認', say: 'ありがとう。これで進めてください。' },
    code: { ask: '集計の式を見せてください。', title: '集計の式', say: '```js\nsum(rows)\n```' },
    diagram: { ask: '流れを図にしてください。', title: '承認の流れ', say: '```mermaid\ngraph TD\nA-->B\n```' },
    none: { ask: 'あとで見る' },
  };
  const page = rig.page;
  const where = {};
  for (const [name, id] of [['dm', dm], ['channel', channel.id]]) {
    const at = where[name] = {};
    for (const [key, c] of Object.entries(cases)) {
      if (name === 'dm' && key === 'none') continue;   // DM の投稿には必ず bot が答える
      const root = await invoke('channels.post', { channelId: id, text: c.reply && name === 'dm' ? c.reply : c.reply ? `@請求チェック ${c.reply}` : c.ask });
      at[key] = root.id;
      const lastOf = async () => (await invoke('channels.read', { channelId: id })).summaries[root.id]?.last;
      if (c.reply || name === 'dm') {
        await waitUntil(async () => (await lastOf())?.author.kind === 'bot', `${name}/${key} の返事`);
        // 試験用のバックエンドも AI の題を付ける。後から届いて下の題を上書きしないよう、先に待つ
        await waitUntil(async () => (await invoke('channels.threads', { channelId: id })).threads.some((t) => t.threadId === root.id && t.title !== t.autoTitle), `${name}/${key} の AI の題`);
      }
      if (c.say) {
        await invoke('channels.post', { channelId: id, threadId: root.id, text: c.say });
        await waitUntil(async () => {
          const { posts } = await invoke('channels.read', { channelId: id, threadId: root.id });
          return posts.every((p) => p.state !== 'working');
        }, `${name}/${key} の続き`);
        // 人の返事を最後にする（DM では bot が必ず答えるので、答え終わるのを待ってその返事を消す）
        if (name === 'dm') await waitUntil(async () => (await lastOf())?.author.kind === 'bot' && (await invoke('channels.read', { channelId: id, threadId: root.id })).posts.at(-1).author.kind === 'bot', `${name}/${key} の続きへの返事`);
        const { posts } = await invoke('channels.read', { channelId: id, threadId: root.id });
        const said = posts.findIndex((p) => p.text === c.say);
        for (const p of posts.slice(said + 1)) await invoke('channels.delete', { channelId: id, postId: p.id });
        await waitUntil(async () => (await lastOf())?.author.kind === 'human', `${name}/${key} の最後の返事`);
      }
      await invoke('channels.edit', { channelId: id, postId: root.id, text: c.ask }).catch(() => {});
      // 題の無い場合は、試験用のバックエンドが付けた AI の題を外す
      await invoke('channels.setThreadTitle', { channelId: id, threadId: root.id, title: c.title ?? '' });
    }
  }
  const foot = (id) => page.locator(`#chFeed .post[data-post-id="${id}"] .thread-summary`);
  const measure = (id) => foot(id).evaluate((node) => {
    const box = (sel) => { const r = node.querySelector(sel)?.getBoundingClientRect(); return r ? { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) } : null; };
    const said = node.querySelector('.ts-said');
    const r = node.getBoundingClientRect();
    return { text: said?.textContent ?? null, cut: said ? said.scrollWidth > said.clientWidth : false, title: box('.ts-title'), last: box('.ts-last'), height: Math.round(r.height), right: Math.round(r.right), line: box('.ts-line') };
  });
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(dm));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await foot(where.dm.diagram).waitFor();
  for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    for (const [name, id] of [['dm', dm], ['channel', channel.id]]) {
      const at = where[name], label = `${width} ${scheme} ${name}`;
      await page.evaluate((hash) => { location.hash = hash; }, `#pleiad/channels/channel/${encodeURIComponent(id)}`);
      await foot(at.diagram).waitFor().catch(async (e) => { if (shots) await page.screenshot({ path: join(shots, 'fail.png') }); throw e; });
      await page.waitForTimeout(SETTLE_MS);
      const got = {};
      for (const key of Object.keys(at)) if (key !== 'none') got[key] = await measure(at[key]);
      const same = (a, b) => Math.abs(a.top - b.top) <= 3;
      assert.equal(got.short.text, '12 月 25 日です。', label);
      assert.ok(same(got.short.title, got.short.last) && !got.short.cut, `${label}: 短い返事は題の右に切れずに入る ${JSON.stringify(got.short)}`);
      assert.ok(same(got.long.title, got.long.last) && got.long.cut, `${label}: 長い返事は題の右で 1 行に切る ${JSON.stringify(got.long)}`);
      assert.equal(got.long.height, got.short.height, `${label}: 返事の長さで高さは変わらない`);
      assert.ok(got.human.height === got.short.height && got.code.height === got.short.height && got.diagram.height === got.short.height, `${label}: 人の返事・種類の名前でも高さは同じ`);
      if (width === 390) assert.ok(got.titleLong.last.top > got.titleLong.title.top + 10 && got.titleLong.height - got.short.height <= 18, `${label}: 題が長くて空きが無ければ、次の行に入る ${JSON.stringify(got.titleLong)}`);
      assert.ok(got.noTitle.title === null && got.noTitle.text === '結果' && got.noTitle.height === got.short.height, `${label}: 題が無ければ、その場所に返事が入る ${JSON.stringify(got.noTitle)}`);
      assert.deepEqual([got.code.text, got.diagram.text], ['コード', '図'], label);
      if (at.none) assert.equal(await foot(at.none).count(), 0, `${label}: 返事が無ければ何も足さない`);
      for (const [key, m] of Object.entries(got)) assert.ok(m.right <= width && m.last.right <= m.right, `${label}/${key}: 右へはみ出さない ${JSON.stringify(m)}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: 画面は横に動かない`);
      if (shots) await page.screenshot({ path: join(shots, `${width}-${scheme}-${name}.png`) });
    }
  }

  // ---- 書きかけの間は、最後の返事も行の高さも変わらない。書き終えたら替わる
  {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate((hash) => { location.hash = hash; }, `#pleiad/channels/channel/${encodeURIComponent(dm)}`);
    await foot(where.dm.short).waitFor();
    await page.waitForTimeout(SETTLE_MS);
    const before = await measure(where.dm.short);
    // bot は 1 行目を書いた所で止まり、作業中の要約を確かめてから先へ進める
    const steps = { steps: [{ text: '書きかけの 1 行目。' }, { gate: 'last-reply' }, { text: '書き終えた返事です。' }] };
    await invoke('channels.post', { channelId: dm, threadId: where.dm.short, text: `steps:${JSON.stringify(steps)}` });
    const status = foot(where.dm.short).locator('.ts-status.working');
    await status.waitFor();
    await waitUntil(async () => (await measure(where.dm.short)).text !== before.text, '人の続きが最後の返事になる');
    await waitUntil(async () => {
      const p = (await invoke('channels.read', { channelId: dm, threadId: where.dm.short })).posts.at(-1);
      if (p.state !== 'working' || !p.turn?.sessionId) return false;
      const { messages } = await rig.client.cmd('loadSession', { sessionId: p.turn.sessionId });
      return messages.some((m) => m.role === 'assistant' && m.text === '書きかけの 1 行目。');
    }, 'bot が 1 行目を書きかける');
    await page.waitForTimeout(SETTLE_MS);
    const during = await measure(where.dm.short);
    assert.ok(during.text.startsWith('steps:'), `書きかけは最後の返事に出さず、人の投稿のまま ${during.text}`);
    assert.equal(during.height, before.height, '作業中でも行の高さは変わらない');
    if (shots) {
      await page.locator('#chFeed .ch-log').evaluate((n) => { n.scrollTop = 0; });
      await page.waitForTimeout(SETTLE_MS);
      await page.screenshot({ path: join(shots, '1280-light-dm-working.png') });
    }
    assert.equal(await status.count(), 1, '計っている間は作業中のまま');
    rig.gates.open('last-reply');
    await status.waitFor({ state: 'detached' });
    // 人の投稿にも同じ字が入るので、読み上げの名前で、書いたのが bot で 1 行目がそのまま出ていることまで見る
    const label = () => foot(where.dm.short).getAttribute('aria-label');
    await waitUntil(async () => (await label()).includes('最後の返事 請求チェック: '), '書き終えたら最後の返事が bot に替わる');
    assert.equal(await label(), 'スレッドを開く（締めの日の確認・3 件の返信。最後の返事 請求チェック: 書きかけの 1 行目。）');
    assert.equal((await measure(where.dm.short)).height, before.height);
  }
  assert.deepEqual(rig.pageErrors, []);
  console.log('  OK  スレッドの要約の最後の返事: DM とチャンネル・390 と 1280・ライトとダーク・作業中');
} finally { await rig.close(); }
