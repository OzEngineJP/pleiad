// 設定の全ページ・全タブで、見出しに出している PC と、変更が届く PC が同じか。
// ページとタブは画面が持つ一覧（web/frame-settings.mjs）から取り、本文で押せるものを順に動かす。
// 変更の命令は代理が断るので、どのホストの設定も実際には変わらない。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { settingsPages } from '../../web/frame-settings.mjs';
import { shows } from '../../web/setting-shows.mjs';
import { classifyCommand, staleReads } from '../lib/command-writes.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';

const shots = process.env.PLEIAD_ONE_TARGET_SHOTS;
const only = process.env.PLEIAD_ONE_TARGET_PAGE;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const SAME_KIND = 3;   // 同じ種類の部品（同じ見た目の並び。委譲の表など）は、代表のこの数だけ動かす
const prefs = { rowsNoticeShown: ['relay'] };

assert.deepEqual(staleReads(), []);
let fixture, browser;
const wrong = [];
const unknown = new Set();
const reached = new Map();   // ページ → 変更の命令の名前
try {
  fixture = await startMultiHostScreenFixture({ localOptions: { prefs }, remoteCount: 2, remoteOptions: [
    { prefs, name: 'PC-B' }, { prefs, name: 'クラウド', cloud: { tenantId: 'test', startAs: 'ready' } },
  ] });
  const { local, remote, proxy, remotes: [, cloud] } = fixture;
  const nameOf = new Map([['local', 'この PC'], [remote.hostId, remote.name], [cloud.hostId, cloud.name]]);
  let writes = [];
  let held;   // 返事をしないホスト（読み込み中のまま）
  proxy.answerWith((id, { command, args }) => {
    let kind;
    try { kind = classifyCommand(command, args); } catch (error) { unknown.add(error.message); return 'reject'; }
    if (kind.write) {
      writes.push({ id, name: kind.name });
      return 'reject';
    }
    if (id === held && command !== 'hostCapabilities') return 'drop-reply';
    if (command === 'remoteStatus') return { enabled: true, selfDeviceId: 'self', devices: [{ id: 'phone', name: 'Phone', platform: 'ios', via: 'own' }],
      revoked: [{ key: 'old', name: 'Old phone', platform: 'ios', via: 'own' }] };
    if (command === 'notifyStatus') return { pc: { done: true, reply: true, failed: true }, relayConnected: true,
      devices: [{ id: 'phone', name: 'Phone', notify: { registered: true, enabled: true, muted: false } }] };
  });
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  async function openPage(width, theme) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'ja-JP' });
    page.setDefaultTimeout(10000); // wait: ホストの設定の描画
    await page.addInitScript(multiHostInitScript(fixture) + `
      window.open = () => null;
      window.plyDesktop.hosts = { init: async () => ({ hosts: [] }), list: async () => ({ hosts: [] }), onChange() {}, onCode() {} };
      localStorage.setItem('theme', ${JSON.stringify(theme)});
      localStorage.setItem('pleiad-theme', ${JSON.stringify(theme)});
    `);
    await page.goto(fixture.url);
    await page.locator('html[data-agent-gate="off"]').waitFor();
    const later = page.getByRole('button', { name: 'あとで', exact: true });
    if (await later.isVisible()) await later.click();
    return page;
  }
  const hashOf = (place, host) => '#pleiad/settings/' + (host === local ? '' : 'host/' + host.hostId + '/') + place;
  const quiet = page => page.locator('.settings-lane').evaluate(node => new Promise(resolve => {
    // wait: 本文が落ち着く（変わらない時間が続く）まで。止まらない表示があっても上限で進む
    let timer = setTimeout(done, 250);
    const watch = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 250); });
    const limit = setTimeout(done, 2500);
    function done() { clearTimeout(timer); clearTimeout(limit); watch.disconnect(); resolve(undefined); }
    watch.observe(node, { subtree: true, childList: true, attributes: true });
  }));
  async function go(page, place, host) {
    await page.evaluate(hash => { location.hash = hash; }, hashOf(place, host));
    const body = page.locator('.settings-lane [data-page="' + place.split('/')[0] + '"]');
    await body.waitFor({ state: 'attached' });
    await quiet(page);
    return body;
  }

  /** 本文で押せるもの。shown は、それを見て人が思う宛先（その節・そのページの見出しに出ている PC の名前。無ければ手元） */
  const controls = page => page.evaluate(() => {
    const lane = document.querySelector('.settings-lane');
    const seen = new Map();
    const out = [];
    for (const node of lane.querySelectorAll('.settings-page-body :is(button, [role=switch], select, input[type=checkbox], input[type=radio]), .settings-page-actions button, .settings-page-lead button')) {
      if (node.closest('.settings-host, .settings-host-state, [inert], dialog') || node.disabled || !node.checkVisibility()) continue;
      const section = node.closest('.setting-section:has(.settings-host)');
      const head = lane.querySelector('.settings-page-head .settings-host');
      const name = [node.tagName, node.closest('[data-setting-label]')?.dataset.settingLabel ?? '', node.getAttribute('aria-label') ?? node.textContent.trim().slice(0, 40)].join('|');
      const nth = seen.get(name) ?? 0;
      seen.set(name, nth + 1);
      const key = name + '#' + nth;
      node.dataset.oneTarget = key;
      const kind = [node.tagName, node.getAttribute('role') ?? '', [...node.classList].filter(name => name !== 'on').join('.'),
        node.closest('.setting-section')?.textContent.slice(0, 20) ?? ''].join('|');
      out.push({ key, kind, tag: node.tagName, value: node.matches('[role=switch], select, input'), shown: (section?.querySelector('.settings-host') ?? head)?.textContent.trim() ?? 'この PC' });
    }
    return out;
  });
  /** 開いた窓・メニューを進めて閉じる。確認の窓は主のボタンまで押す */
  async function finish(page) {
    for (let i = 0; i < 3; i++) {
      const dialog = page.locator('dialog[open]:visible, .settings-revoke').last();
      const menu = page.locator('[role=menu]:visible :is([role=menuitem], [role=menuitemradio]):not([aria-disabled=true]):not(:disabled)');
      if (await dialog.count()) {
        for (const input of await dialog.locator('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea').all()) {
          if (await input.isEditable().catch(() => false) && !await input.inputValue()) await input.fill('EXAMPLE_VALUE', { timeout: 400 }).catch(() => {});
        }
        const main = dialog.locator('.btn-primary:not(:disabled), button[type=submit]:not(:disabled)').last();
        if (!await main.count()) break;
        await main.click({ timeout: 400 }).catch(() => {}); // wait: 押せない窓は閉じて次へ
      } else if (await menu.count()) await menu.last().click({ timeout: 400 }).catch(() => {}); // wait: 同上
      else break;
      await delay(60);
    }
    for (let i = 0; i < 4 && await page.locator('dialog[open]:visible, [role=menu]:visible').count(); i++) {
      await page.keyboard.press('Escape');
      await delay(60);
    }
  }
  const settle = async page => { await page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 40)))); };

  async function exercise(page, place, host) {
    await go(page, place, host);
    const done = new Set();
    const kinds = new Map();
    for (;;) {
      const next = (await controls(page)).find(item => !done.has(item.key) && (kinds.get(item.kind) ?? 0) < SAME_KIND);
      if (!next) break;
      done.add(next.key);
      kinds.set(next.kind, (kinds.get(next.kind) ?? 0) + 1);
      const hash = await page.evaluate(() => location.hash);
      const node = page.locator('[data-one-target=' + JSON.stringify(next.key) + ']').first();
      writes = [];
      if (next.tag === 'SELECT') {
        await node.evaluate(select => {
          const other = [...select.options].find(option => !option.selected && !option.disabled);
          if (!other) return;
          select.value = other.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }).catch(() => {});
      } else await node.evaluate(button => button.click()).catch(() => {});
      await settle(page);
      await finish(page);
      await settle(page);
      for (const write of writes) {
        const to = nameOf.get(write.id);
        if (!reached.has(place)) reached.set(place, new Set());
        reached.get(place).add(to + ': ' + write.name);
        if (to !== next.shown) wrong.push(place + '（' + nameOf.get(host === local ? 'local' : host.hostId) + ' を選択）見出し=' + next.shown + ' 届いた先=' + to + ' ' + write.name + ' ← ' + next.key);
      }
      if (await page.evaluate(() => location.hash) !== hash || !await page.locator('.settings-lane [data-page="' + place.split('/')[0] + '"]').count()) await go(page, place, host);
    }
    return done.size;
  }

  const at = { screen: 'desktop', host: 'pc' };
  const places = settingsPages.filter(([id]) => shows('page.' + id, at))
    .flatMap(([id, , , , , tabs]) => tabs ? tabs.filter(([tab]) => shows('page.' + id + '/' + tab, at)).map(([tab]) => id + '/' + tab) : [id])
    .filter(place => !only || place.startsWith(only));

  if (shots) {
    for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
      const page = await openPage(width, theme);
      for (const [label, host] of [['この PC', local], ['別の PC', remote]]) for (const tab of ['allow', 'hosts', 'share']) {
        await go(page, 'remote/' + tab, host);
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.fonts.ready);
        await delay(350); // wait: 切り替え後の描画
        await page.screenshot({ path: path.join(shots, ['remote', tab, label, width, theme].join('-') + '.png'), animations: 'disabled' });
      }
      await page.close();
    }
  } else {
    const page = await openPage(1280, 'light');
    const opened = new Set();
    for (const host of [remote, cloud, local]) for (const place of places) {
      // Plus にログインしていないと無いページ（プロフィールなど）は、画面が別のページを開く
      await page.evaluate(hash => { location.hash = hash; }, hashOf(place, host));
      await quiet(page);
      if (!await page.locator('.settings-lane [data-page="' + place.split('/')[0] + '"]').count()) continue;
      opened.add(place);
      const started = Date.now();
      const count = await exercise(page, place, host);
      if (process.env.PLEIAD_ONE_TARGET_LOG) console.log(host.name, place, count, Date.now() - started + ' ms', [...reached.get(place) ?? []].join(', '));
    }
    if (!only) {
      assert.deepEqual(places.filter(place => !opened.has(place)).map(place => place.split('/')[0]), ['links', 'workspace']);
      // 操作を動かせていること（空振りで通らない）
      assert.ok(reached.get('remote/share')?.has('この PC: sharedHostPolicySet'), '手元を選んだときは、同意の変更が手元へ届く');
      for (const place of ['general', 'notify', 'voice', 'chat', 'delegation/detail', 'access/browser', 'plugins/instructions', 'secrets', 'remote/allow']) {
        for (const to of ['この PC', remote.name]) assert.ok([...reached.get(place) ?? []].some(item => item.startsWith(to + ': ')), place + ' の変更が ' + to + ' へ 1 つも届いていない');
      }
    }

    // 読み込み中: 選んだ PC から返事が無い間、その PC の名前の下に、値を持つ部品（手元の値になる）を出さない。すぐ手元へ戻しても前の PC へは送らない
    held = remote.hostId;
    await page.reload();
    await page.locator('html[data-agent-gate="off"]').waitFor();
    for (const place of places.filter(place => opened.has(place))) {
      await go(page, place, remote);
      const early = (await controls(page)).filter(item => item.value && item.shown === remote.name);
      if (early.length) wrong.push(place + ' 読み込み中の ' + remote.name + ' の下に値が出ている: ' + early.map(item => item.key).join(', '));
      await go(page, place, local);
      const late = (await controls(page)).filter(item => item.shown !== 'この PC');
      if (late.length) wrong.push(place + ' 手元へ戻した直後に別の PC の操作が残っている: ' + late.map(item => item.key).join(', '));
    }
    await page.close();
  }
  if (process.env.PLEIAD_ONE_TARGET_LOG) console.log(wrong.join('\n'));
  assert.deepEqual([...unknown], []);
  assert.deepEqual(wrong, []);
  console.log('DONE');
} finally {
  await browser?.close();
  await fixture?.close();
}
