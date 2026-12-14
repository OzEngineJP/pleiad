import '../lib/source-read-guard.cjs';
// 入力欄の「/」のスキル候補（#skillList・#thSkillList・#wkSkillList・#chFeedSkillList）が、
// 祖先の overflow で切られず・ほかの要素に隠れず、見出しと候補の行が見えて選べることを本物の Chrome で確かめる。
// チャンネルのボード（.bd-compose-in の overflow:hidden）・チャンネルの流れ・スレッド・メインの会話・作業モーダルで測る。
// 実行: node tests/browser/slash-skill-list-position.mjs（先に npm run build:web。PW_CORE・PW_CHROMIUM は child-modal-rig.mjs に従う）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig } from '../lib/child-modal-rig.mjs';

const results = [];
/** ボード切替で #chFeedPrompt が blur した直後の閉じる遅れ（slash-skills.mjs の 120ms）をやり過ごす */
const BLUR_SETTLE_MS = 150;
const rig = await startRig({ tag: 'slash-skill-list-position', viewport: { width: 1280, height: 800 } });
try {
  for (const [name, desc] of [
    ['daily-report', 'その日の日報の下書きを作る'],
    ['alpha-skill', '候補確認スキル A'],
    ['beta-skill', '候補確認スキル B'],
    ['gamma-skill', '候補確認スキル C'],
  ]) {
    const dir = path.join(rig.work, '.agents', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`, 'utf8');
  }

  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
  await invoke('bots.update', { botId: bot.id, folders: [{ path: rig.work, access: 'rw' }] });
  const channel = await invoke('channels.create', { name: '開発', members: [bot.id] });
  const post = await invoke('channels.post', { channelId: channel.id, text: '@Owl 最初の投稿です' });
  const chat = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: 'echo:hello' });
  await rig.client.runTurn({
    backend: 'fake', cwd: rig.work, sessionId: chat.sessionId,
    prompt: 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', task: 'echo:child', title: '子作業' } }),
  });

  const { page } = rig;
  page.setDefaultTimeout(15_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });

  /** 「/dai」と「/」で候補の箱を開き、見出しと各行が切れずに見えていることを確かめる */
  const verify = async (scene, { promptId, listId, cboxId, clickPick = false }) => {
    const prompt = page.locator(`#${promptId}`);
    const list = page.locator(`#${listId}`);
    await prompt.waitFor({ state: 'visible' });

    for (const query of ['/dai', '/']) {
      const label = `${scene} (${query})`;
      await page.mouse.move(0, 0);
      await prompt.focus();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Delete');
      await page.keyboard.insertText(query);
      await list.waitFor({ state: 'visible' });
      await list.locator('li.it').first().waitFor({ state: 'visible' });

      const m = await page.evaluate(({ listId, cboxId }) => {
        const list = document.getElementById(listId);
        const cbox = document.getElementById(cboxId);
        const r = list.getBoundingClientRect();
        const c = cbox.getBoundingClientRect();
        const head = list.querySelector('.head');
        const hr = head?.getBoundingClientRect() ?? null;
        const first = list.querySelector('li.it');
        const fr = first?.getBoundingClientRect() ?? null;
        const probe = (name, x, y) => {
          const hit = document.elementFromPoint(x, y);
          return {
            name, x: Math.round(x), y: Math.round(y),
            ok: Boolean(hit && list.contains(hit)),
            hit: hit ? `${hit.tagName.toLowerCase()}${hit.id ? '#' + hit.id : ''}${typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/).join('.') : ''}` : null,
          };
        };
        const points = [
          probe('list-top-left', r.left + 12, r.top + 4),
          probe('list-top-mid', r.left + r.width / 2, r.top + 4),
          ...(hr ? [
            probe('head-left', hr.left + 12, (hr.top + hr.bottom) / 2),
            probe('head-mid', hr.left + hr.width / 2, (hr.top + hr.bottom) / 2),
          ] : []),
          ...(fr ? [probe('first-item', fr.left + fr.width / 2, (fr.top + fr.bottom) / 2)] : []),
          probe('list-bottom', r.left + r.width / 2, r.bottom - 4),
        ];
        return {
          list: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height },
          cbox: { left: c.left, right: c.right, top: c.top, bottom: c.bottom },
          head: hr ? { top: hr.top, bottom: hr.bottom, height: hr.height } : null,
          first: fr ? { top: fr.top, bottom: fr.bottom, height: fr.height } : null,
          hasHead: Boolean(hr && hr.height > 0),
          viewport: { width: innerWidth, height: innerHeight },
          points,
        };
      }, { listId, cboxId });

      assert.ok(m.hasHead, `${label}: 見出しの行（.head）がある`);
      assert.ok(Math.abs(m.list.left - m.cbox.left) <= 1, `${label}: 左端が箱にそろう (${m.list.left} vs ${m.cbox.left})`);
      assert.ok(Math.abs(m.list.right - m.cbox.right) <= 1, `${label}: 右端が箱にそろう (${m.list.right} vs ${m.cbox.right})`);
      assert.ok(m.list.bottom <= m.cbox.top && m.cbox.top - m.list.bottom <= 8, `${label}: 箱のすぐ上に出る (list.bottom=${m.list.bottom}, cbox.top=${m.cbox.top})`);
      assert.ok(m.list.left >= 0 && m.list.top >= 0 && m.list.right <= m.viewport.width, `${label}: 画面の中に収まる ${JSON.stringify(m.list)}`);
      const blocked = m.points.filter((p) => !p.ok);
      assert.deepEqual(blocked, [], `${label}: 候補の箱の上端・見出し・各行が切れず隠れずに当たること (${JSON.stringify({ list: m.list, cbox: m.cbox, head: m.head, first: m.first })})`);
      results.push(label);
    }

    if (clickPick) {
      await prompt.focus();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Delete');
      await page.keyboard.insertText('/dai');
      await list.waitFor({ state: 'visible' });
      await list.locator('li.it', { hasText: 'daily-report' }).first().click();
      await list.waitFor({ state: 'hidden' });
      const val = await prompt.evaluate((n) => String(n.value ?? n.textContent ?? ''));
      assert.ok(val.includes('/daily-report'), `${scene}: クリックで /daily-report が入る (${JSON.stringify(val)})`);
    } else {
      await page.keyboard.press('Escape');
      await list.waitFor({ state: 'hidden' });
    }
    await prompt.focus();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
  };

  // 1. チャンネルのボード（＋ から開く入力欄。閉じている間は overflow:hidden、開き終えたら切れない）
  const feedUrl = `${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}`;
  await page.goto(feedUrl, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#chDeck:not(.moving)').waitFor();
  await page.locator('#channelsView .top .ch-view-seg [data-view=board]').click();
  await page.locator('.bd-host .bd-new').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#chFeed .bd-compose-in').evaluate((n) => getComputedStyle(n).overflowY), 'hidden', 'ボード入力欄は閉じている間 overflow:hidden');
  await page.locator('.bd-host .bd-new').first().click();
  await page.locator('#chFeed .bd-compose.open').waitFor();
  await page.waitForTimeout(BLUR_SETTLE_MS);
  await verify('チャンネルのボード', { promptId: 'chFeedPrompt', listId: 'chFeedSkillList', cboxId: 'chFeedCbox', clickPick: true });

  // 2. スレッド
  await page.goto(`${feedUrl}/${encodeURIComponent(post.id)}`, { waitUntil: 'load' });
  await page.locator('#chDeck:not(.moving)').waitFor();
  await verify('スレッド', { promptId: 'thPrompt', listId: 'thSkillList', cboxId: 'thCbox', clickPick: true });

  // 3. チャンネルの流れ
  await page.goto(feedUrl, { waitUntil: 'load' });
  await page.locator('#chDeck:not(.moving)').waitFor();
  await page.locator('#channelsView .top .ch-view-seg button').first().click();
  await verify('チャンネルの流れ', { promptId: 'chFeedPrompt', listId: 'chFeedSkillList', cboxId: 'chFeedCbox', clickPick: true });

  // 4. メインの会話
  await page.goto(`${rig.url}#pleiad/chats/${encodeURIComponent(chat.sessionId)}`, { waitUntil: 'load' });
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.locator('#prompt').waitFor({ state: 'visible' });
  await verify('メインの会話', { promptId: 'prompt', listId: 'skillList', cboxId: 'cbox', clickPick: true });

  // 5. 作業モーダル（子の会話）
  await page.locator('#workEntryButton').click();
  await page.locator('#workDialog[open]').waitFor({ state: 'visible' });
  await page.locator('#workList .bg-row').first().click();
  await verify('作業モーダル', { promptId: 'wkPrompt', listId: 'wkSkillList', cboxId: 'wkCbox', clickPick: true });

  assert.deepEqual(rig.pageErrors, [], 'ページの例外は出ない');
} finally {
  await rig.close();
}
console.log(`ok ${results.length} 場面: ${results.join(' / ')}`);
