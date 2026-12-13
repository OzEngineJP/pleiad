import '../lib/source-read-guard.cjs';
// 入力欄の「@」の候補（.mention-list）が、入力欄の箱（.cbox）の左端のすぐ上に隠れずに出て、マウスとキーで選べることを本物の Chrome で確かめる。
// 直した不具合: 候補が箱から離れていた位置ずれ、箱の重なり・切り取りで隠れること、マウスで選べないこと（web/channels-feed.css・web/ui/channels/MentionList.tsx）。
// 流れの入力欄（#chFeed…）・スレッドの入力欄（#th…）を、1800・1280・360 幅で、添付（入力欄の中の札）がある時とない時に測る。
// 実行: node tests/browser/mention-list-position.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
//   SHOTS=<フォルダー> を付けると、場面ごとの画面を撮る
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const results = [];

for (const viewport of [{ width: 1800, height: 900 }, { width: 1280, height: 800 }, { width: 360, height: 740 }]) {
  const rig = await startRig({ tag: 'mention-list-position', viewport });
  try {
    const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '調べ物が得意' });
    const channel = await invoke('channels.create', { name: '開発', members: [bot.id] });
    const post = await invoke('channels.post', { channelId: channel.id, text: 'こんにちは' });
    const { page } = rig;
    page.setDefaultTimeout(15_000);
    const base = rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id);
    await page.goto(base, { waitUntil: 'load' });
    await page.evaluate(() => document.getElementById('onboardingDialog')?.close());

    /** 「@」を打ち、候補の箱と入力欄の箱（.cbox）の位置関係を確かめる */
    const verify = async (prefix, scene) => {
      const label = `${viewport.width}px ${scene}`;
      const prompt = page.locator(`#${prefix}Prompt`);
      await prompt.waitFor();
      // 候補の位置は入力時に決まるので、スレッドが滑り終わってから入力する。
      await page.locator('#chDeck:not(.moving)').waitFor();
      await prompt.focus();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Delete');
      await page.keyboard.insertText('@');
      const list = page.locator(`#${prefix}Mentions`);
      await list.waitFor({ state: 'visible' });
      const box = await page.evaluate((prefix) => {
        const rect = (node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        return { list: rect(document.getElementById(`${prefix}Mentions`)), cbox: rect(document.getElementById(`${prefix}Cbox`)), width: innerWidth };
      }, prefix);
      const { list: l, cbox: c } = box;
      assert.ok(Math.abs(l.left - c.left) <= 1, `${label}: 候補の左端は入力欄の箱の左端にそろう（候補 ${l.left} / 箱 ${c.left}）`);
      assert.ok(l.right <= c.right + 1, `${label}: 候補は入力欄の箱の右端を越えない（候補 ${l.right} / 箱 ${c.right}）`);
      assert.ok(l.bottom <= c.top && c.top - l.bottom <= 8, `${label}: 候補は入力欄の箱のすぐ上（箱の上端 ${c.top} / 候補の下端 ${l.bottom}）`);
      assert.ok(l.left >= 0 && l.top >= 0 && l.right <= box.width, `${label}: 候補は画面の中に収まる ${JSON.stringify(box)}`);
      const hits = await page.evaluate((prefix) => {
        const list = document.getElementById(`${prefix}Mentions`);
        const r = list.getBoundingClientRect();
        return [[r.left + 8, r.top + 2], [r.left + 30, (r.top + r.bottom) / 2], [r.right - 8, r.bottom - 2]]
          .map(([x, y]) => list.contains(document.elementFromPoint(x, y)));
      }, prefix);
      assert.ok(hits.every(Boolean), `${label}: 候補の上端・真ん中・下端がほかの部品に隠れない`);
      if (shots) await page.screenshot({ path: path.join(shots, `mention-${prefix}-${scene}-${viewport.width}.png`) });
      if (viewport.width !== 1280) {
        await page.keyboard.press('Escape');
        await list.waitFor({ state: 'hidden' });
        results.push(label);
        return;
      }

      const reopen = async () => {
        await prompt.focus();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Delete');
        await page.keyboard.insertText('@');
        await list.waitFor({ state: 'visible' });
      };
      const value = () => prompt.evaluate((node) => String(node.value ?? node.textContent ?? ''));
      const chosen = async (name) => {
        const text = await value();
        assert.ok(text.includes(`@${name}`), `${label}: @${name} が入る（${JSON.stringify(text)}）`);
        await list.waitFor({ state: 'hidden' });
      };

      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await chosen('Owl');
      await reopen();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Tab');
      await chosen('あなた');

      for (const name of ['here', 'everyone', 'Owl', 'あなた']) {
        await reopen();
        await list.locator('li.it', { hasText: name }).first().click();
        await chosen(name);
      }
      results.push(label);
    };

    await verify('chFeed', '流れ');
    await page.goto(`${base}/${encodeURIComponent(post.id)}`, { waitUntil: 'load' });
    await verify('th', 'スレッド');
    // 添付（入力欄の中の札）が付くと箱が上へ伸びる。候補は伸びた箱の上端のすぐ上に出る
    await page.setInputFiles('#thComposer input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello attach') });
    await page.locator('#thComposer .md-att').first().waitFor();
    await verify('th', 'スレッド添付あり');
    assert.deepEqual(rig.pageErrors, [], 'ページの例外は出ない');
  } finally {
    await rig.close();
  }
}
console.log(`ok ${results.length} 場面: ${results.join(' / ')}`);
