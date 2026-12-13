// 保存容量（ストレージ）の帯と添付の失敗の表示を、実ホスト＋ビルドした画面＋偽の Plus で確かめる。
// ページの画面とチャットの画面の上に、80・95・100% の帯が出る。80・95 は × で閉じて覚える（段階が上がるまで出し直さない）、100 は閉じられない。
// 添付が保存容量で断られたら、その添付の場所に名前と「ストレージを管理」が出る。使用量が読めない・80% 未満のときは何も出さない。
// 前提: ビルド済みの web/generated（vite build）。実行: node tests/browser/storage-banner.mjs
// 設定の「ストレージ」の行も確かめる（デスクトップ相当のページ）。契約が無い起動の固定の「Pleiad Plus」のページは、Plus の account の storageEnabled が真のときだけ行を出す。
// 契約がある起動の行は Plus が返す項目 plus-storage（Pleiad は決め打ちの行を足さない）。本物の本文は Plus が描くので、ここでは契約を差し込み、本文は撮影用の代わりの文字にしている。
// PLEIAD_TEST_STORAGE_SHOTS=<dir> を付けると、1280・360 × ライト・ダークの画像を書き出す（storage-settings-* が設定の行）。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const shots = process.env.PLEIAD_TEST_STORAGE_SHOTS;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-storage-banner-'));
const text = value => ({ type: 'paragraph', attrs: { blockId: id() }, content: value ? [{ type: 'text', text: value }] : [] });
const LIMIT = 1_000_000_000;
const usage = used => ({ usedBytes: used, limitBytes: LIMIT, filesBytes: used, hostsBytes: null, hostsKnown: false, canAddCapacity: true });

function seed(store) {
  const memo = store.createPage({ title: '公開準備' });
  store.editBlocks({ id: memo.id, ifRevision: memo.revision, edits: [
    { type: 'insert', block: text('12月3日の公開に向けて、案内と確認項目をまとめます。') },
    ...Array.from({ length: 6 }, () => ({ type: 'insert', block: text('') }))] });
  return { memo: memo.id };
}

async function start(name) {
  const dataDir = path.join(work, name, 'data');
  const cwd = path.join(work, name, 'work');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));
  const server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, name, 'plus') });
  const fixture = plus.withStore(seed);
  try {
    const client = await open(server);
    try {
      await client.cmd('authLogin', { backend: 'fake' });
      await client.cmd('completeSetup', { backend: 'fake', cwd });
    } finally { client.close(); }
  } catch (error) { await server.stop(); throw error; }
  return { fixture, server, plus };
}

let server, browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (shots) await fs.mkdir(shots, { recursive: true });

  for (const width of [1280, 360]) for (const theme of shots ? ['light', 'dark'] : ['light']) {
    const started = await start(`${width}-${theme}`);
    const { fixture, plus } = started;
    server = started.server;
    const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 760 }, colorScheme: theme,
      locale: 'ja-JP', hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    let desk; // 設定の行（7）を見る、デスクトップ版の窓の目印を持つ別の窓
    page.on('pageerror', error => errors.push(error.message));
    // ページの画面は、チャット（main）を消さずにその上へ重ねる面。帯はチャット側（#storageBannerHost）とページ側（#appAreaBodies）に 1 本ずつ持つので、
    // ページの画面ではページ側だけを見る。banner() は「どちらにも無い」ことの確認に使う
    const banner = () => page.locator('.sb-banner');
    const pageBanner = () => page.locator('#appAreaBodies .sb-banner');
    const usageReads = () => plus.state.operations.filter(item => item.operation === 'storage.usage').length;
    const shot = async name => {
      if (!shots) return;
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
    };
    const drawerOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
    const hideList = async () => {
      if (width === 360 && await drawerOpen()) {
        await page.locator('#closeSidebar').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'));
      }
    };
    const openPage = async () => {
      // 開き直した直後は、前の会話への復帰が少し遅れて入り、先に開いたページを上書きすることがある。残ったことを見てから進む
      for (let attempt = 0; ; attempt += 1) {
        await page.evaluate(next => { location.hash = next; }, `#pleiad/pages/${fixture.memo}`);
        const shown = await page.getByRole('textbox', { name: 'ページの題' }).waitFor({ timeout: 4000 }).then(() => true, () => false);
        if (shown) {
          await page.waitForTimeout(400);
          if (await page.evaluate(() => location.hash.startsWith('#pleiad/pages/'))) break;
        }
        assert.ok(attempt < 4, 'ページが開いたままにならない');
      }
      await hideList();
    };
    const reloadPage = async () => {
      await page.reload();
      await page.waitForSelector('html[data-agent-gate=off]');
      await openPage();
    };
    const noOverflow = async label => assert.ok(!(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)), label + ': 横にあふれる');
    try {
      plus.state.storage.usage = usage(400_000_000);
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);

      // 0. 80% 未満では何も出ない。使用量が読めないときも、帯も誤りも出さない（使用量だけ読む）
      await openPage();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      assert.equal(await banner().count(), 0);
      assert.ok(usageReads() >= 1, '使用量を読んでいない');
      assert.equal(plus.state.operations.filter(item => item.operation === 'storage.list').length, 0);
      plus.state.storage.usageFail = { status: 503, body: { error: { code: 'unavailable', message: 'later' } } };
      await reloadPage();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      assert.equal(await banner().count(), 0);
      assert.equal(await page.locator('.wp-error').count(), 0);

      // 1. 80%: 数字・上限・使った量・管理・×。閉じると覚え、開き直しても出さない
      plus.state.storage.usage = usage(850_000_000);
      await reloadPage();
      await pageBanner().waitFor();
      assert.equal((await pageBanner().innerText()).replace(/\s+/g, ' ').trim(), '保存容量の 85% を使っています（1 GB のうち 850 MB） ストレージを管理');
      assert.equal(await pageBanner().getByRole('button', { name: '閉じる' }).count(), 1);
      assert.equal(await pageBanner().getByRole('button', { name: '容量を追加' }).count(), 0, '容量を追加は既定で隠す');
      const order = await page.evaluate(() => {
        const body = document.querySelector('#appAreaBodies');
        const top = body?.querySelector('.wp-top'), bar = body?.querySelector('.sb-wrap'), scroll = body?.querySelector('.wp-scroll');
        return Boolean(top && bar && scroll && top.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING && bar.compareDocumentPosition(scroll) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      assert.ok(order, '帯が題の下・本文の上にない');
      await noOverflow('80%');
      await shot('storage-page-80');
      await pageBanner().getByRole('button', { name: '閉じる' }).click();
      await pageBanner().waitFor({ state: 'hidden' });
      await reloadPage();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      assert.equal(await banner().count(), 0, '閉じた段階が覚えられていない');
      await page.evaluate(() => { location.hash = '#pleiad/chats'; });
      await page.waitForFunction(() => location.hash.startsWith('#pleiad/chats'));
      await page.waitForTimeout(500);
      assert.equal(await banner().count(), 0, 'チャットでも閉じた段階を覚えている');

      // 2. 95%: 段階が上がったので出し直す。残りを書く
      plus.state.storage.usage = usage(960_000_000);
      await reloadPage();
      await pageBanner().waitFor();
      assert.equal((await pageBanner().innerText()).replace(/\s+/g, ' ').trim(), '保存容量がもうすぐいっぱいです（残り 40 MB） ストレージを管理');
      assert.equal(await pageBanner().getAttribute('data-hot'), 'true');
      await noOverflow('95%');
      await shot('storage-page-95');

      // 3. 100%: 閉じる × は無い。主ボタンの管理
      plus.state.storage.usage = usage(LIMIT);
      await reloadPage();
      await pageBanner().waitFor();
      assert.equal((await pageBanner().innerText()).replace(/\s+/g, ' ').trim(),
        '保存容量がいっぱいです。ファイルの追加とクラウドホストへの書き込みを止めています ストレージを管理');
      assert.equal(await pageBanner().getByRole('button', { name: '閉じる' }).count(), 0);
      assert.equal(await pageBanner().getAttribute('data-level'), '100');
      await noOverflow('100%');
      await shot('storage-page-100');

      // 4. 添付が保存容量で断られた: その添付の場所に名前と管理が出る（ページの失敗の表示ではない）
      const readsBefore = usageReads();
      plus.state.failOn = { operation: 'sharing.addAttachment', status: 413, body: { error: { code: 'workspace_storage_limit', message: 'storage is full' } } };
      const empties = () => page.getByRole('textbox', { name: 'テキスト', exact: true }).filter({ hasText: /^$/ })
        .and(page.locator(':not(.wp-code *)')).last();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      for (let attempt = 0; ; attempt += 1) {
        await empties().focus();
        await page.waitForTimeout(250);
        if (await empties().evaluate(element => element === document.activeElement)) break;
        assert.ok(attempt < 5, '空の段落にフォーカスが留まらない');
      }
      await page.keyboard.insertText('/');
      const choices = page.getByRole('listbox', { name: 'ブロックを追加' });
      const chooser = page.waitForEvent('filechooser');
      await choices.getByRole('option', { name: /ファイル/ }).first().click();
      await (await chooser).setFiles({ name: '大きな資料.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') });
      const failed = page.locator('.sb-att');
      await failed.waitFor();
      assert.equal((await failed.innerText()).replace(/\s+/g, ' ').trim(), '大きな資料.pdf 保存容量がいっぱいのため、追加できませんでした ストレージを管理');
      assert.equal(await page.locator('.wp-error').count(), 0, '一般の失敗の表示が出ている');
      for (const end = Date.now() + 8000; usageReads() <= readsBefore && Date.now() < end;) await page.waitForTimeout(50);
      assert.ok(usageReads() > readsBefore, '添付のあとに使用量を読み直していない');
      await noOverflow('添付の失敗');
      await failed.scrollIntoViewIfNeeded();
      await shot('storage-attach-failed');
      plus.state.failOn = null;

      // 5. チャットの画面にも同じ帯（100% は閉じられない）
      await page.evaluate(() => { location.hash = '#pleiad/chats'; });
      await page.waitForFunction(() => location.hash.startsWith('#pleiad/chats'));
      await page.locator('#storageBannerHost .sb-banner').waitFor();
      assert.equal(await page.locator('#storageBannerHost .sb-banner').getByRole('button', { name: '閉じる' }).count(), 0);
      await noOverflow('チャット 100%');
      await shot('storage-chat-100');
      // 閉じた段階（80）は、使用量が 95・100 を通って 85% に戻っても覚えたまま（段階が上がっていない）。チャットの画面も同じ
      plus.state.storage.usage = usage(850_000_000);
      const readsBeforeReload = usageReads();
      await page.reload();
      await page.waitForSelector('html[data-agent-gate=off]');
      for (const end = Date.now() + 8000; usageReads() <= readsBeforeReload && Date.now() < end;) await page.waitForTimeout(50);
      assert.ok(usageReads() > readsBeforeReload, '開き直しても使用量を読んでいない');
      await page.waitForTimeout(500);
      assert.equal(await banner().count(), 0, '閉じた段階を、段階が上がらないのに出し直している');

      // 6. 使用量が 80% を下回ったら、閉じた覚えを消す（次に 80% へ上がったら、また出る。チャットにも出る）
      plus.state.storage.usage = usage(400_000_000);
      await reloadPage();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
      assert.equal(await banner().count(), 0);
      plus.state.storage.usage = usage(850_000_000);
      await reloadPage();
      await pageBanner().waitFor();
      await page.evaluate(() => { location.hash = '#pleiad/chats'; });
      await page.locator('#storageBannerHost .sb-banner').waitFor();
      assert.equal(await page.locator('#storageBannerHost .sb-banner').getByRole('button', { name: '閉じる' }).count(), 1);
      await noOverflow('チャット 80%');
      await shot('storage-chat-80');

      // 7. 設定の［ストレージ］の行
      //    (a) 契約が無い起動（デスクトップ）: 固定の「Pleiad Plus」のページの行。Plus の account.storageEnabled が真のときだけ（無いうちは出さない）
      //        デスクトップ版の窓だけが、Plus の設定の入口（組織・請求・ストレージの有無）をホストから読む。窓の目印（window.plyDesktop）を持つ別の窓で見る
      desk = await context.newPage();
      desk.setDefaultTimeout(12000);
      desk.on('pageerror', error => errors.push(error.message));
      await desk.addInitScript(() => { window.plyDesktop = { openExternal: () => true }; });
      const openSettings = async hash => {
        await desk.evaluate(next => { location.hash = next; }, hash);
        await desk.waitForFunction(next => location.hash === next, hash);
      };
      const deskOverflow = async label => assert.ok(!(await desk.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)), label + ': 横にあふれる');
      const deskShot = async name => {
        if (!shots) return;
        await desk.mouse.move(0, 0);
        await desk.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`), animations: 'disabled' });
      };
      const fixedRows = () => desk.locator('[data-plus-entry]').evaluateAll(items => items.map(item => item.getAttribute('data-plus-entry')));
      await desk.goto(base + '#pleiad/settings/workspace');
      await desk.waitForSelector('html[data-agent-gate=off]');
      await desk.locator('#workspacePanel').waitFor();
      // 設定の入口を読み終えた印。読むまでは組織の行も出ていて、読み終えると（偽の Plus に組織は無いので）消える
      await desk.locator('[data-plus-entry="billing"]').waitFor();
      await desk.locator('[data-plus-entry="organization"]').waitFor({ state: 'detached' });
      assert.equal(await desk.locator('[data-plus-entry="storage"]').count(), 0, 'storageEnabled が無いのに行が出ている');
      // 偽の Plus 本体（plus はその上に足したページ・ストレージの口）の GET /v1/account が返す欄
      const account = server.plus.state.accounts['user-1'];
      server.plus.state.accounts['user-1'] = { ...account, storageEnabled: true };
      await desk.reload();
      await desk.waitForSelector('html[data-agent-gate=off]');
      await desk.locator('[data-plus-entry="storage"]').waitFor();
      const rows = await fixedRows();
      assert.ok(rows.indexOf('storage') >= 0 && (rows.indexOf('billing') < 0 || rows.indexOf('billing') < rows.indexOf('storage')),
        `固定のページの行の並び: ${rows}`);
      assert.equal(await desk.locator('[data-plus-entry="storage"]').innerText().then(label => label.trim()), 'ストレージ');
      await deskOverflow('設定 › ワークスペース');
      await deskShot('storage-settings-fixed');

      //    (b) 契約がある起動（Plus が配る画面）: 左の列の「ストレージ」は Plus の項目 plus-storage。Pleiad は決め打ちの行を足さない。
      //        ここは実ホスト（デスクトップ）で、Plus の本文を持たないので、契約をその場で登録して左の列と枠の動きだけを見る（本文は撮影用の代わりの文字）
      const tenantId = id();
      await desk.evaluate(async tenant => {
        // 起動時に読み込まれた画面と同じモジュールに登録する。別の入口ではストアが共有されない。
        const entry = performance.getEntriesByType('resource').find(r => /\/generated\/assets\/entry-[\w-]+\.mjs$/.test(r.name));
        const react = await import(entry?.name ?? '/generated/react.mjs');
        window.__storageContract = react.registerPlusSettingsContract({
          entries: [
            { id: 'plus-account', group: 'plus', label: 'アカウント' },
            { id: 'plus-billing', group: 'plus', label: '使用量', tenantId: tenant },
            { id: 'plus-storage', group: 'plus', label: 'ストレージ', tenantId: tenant },
            { id: 'plus-organization', group: 'plus', label: '組織', tenantId: tenant },
          ],
          mount: (item, root, context) => {
            const title = document.createElement('h2');
            title.textContent = item === 'plus-storage' ? 'ストレージ' : item;
            const note = document.createElement('p');
            note.textContent = `この本文は Plus が描きます（撮影用の代わりの文字・tenant ${context.tenantId?.slice(0, 8)}）`;
            root.append(title, note);
          },
        }, { session: {}, tenantId: tenant, close: () => {}, openExternal: () => {}, signOut: () => {}, changed: () => {}, theme: () => 'light' });
      }, tenantId);
      await openSettings('#pleiad/settings/plus-storage');
      if (width === 360) await desk.locator('#settingsOpener').click();
      const nav = desk.locator('#appFrameSettingsNavMount');
      await nav.locator('#frame-setting-plus-storage').waitFor();
      assert.deepEqual(await nav.locator('[id^="frame-setting-plus-"]').evaluateAll(items => items.map(item => item.id)),
        ['frame-setting-plus-account', 'frame-setting-plus-billing', 'frame-setting-plus-storage', 'frame-setting-plus-organization'],
        '契約の項目の並び（使用量の後・組織の前）');
      assert.equal(await nav.getByRole('button', { name: /ストレージ/ }).count(), 1, 'ストレージの行が 2 本ある（Pleiad が足している）');
      assert.equal(await nav.locator('[data-plus-entry]').count(), 0, '契約があるのに固定の Pleiad Plus の行が残っている');
      await deskOverflow('設定 › ストレージ（契約）');
      await deskShot('storage-settings-contract-nav');
      if (width === 360) await nav.locator('#frame-setting-plus-storage').click();
      await desk.locator('#appFrameSettingsBodyMount').getByText('この本文は Plus が描きます').waitFor();
      assert.ok(await desk.locator('#appFrameSettingsBodyMount .plus-settings-entry').count() >= 1, 'Plus の本文を描く場所が無い');
      await deskOverflow('設定 › ストレージ（本文）');
      await deskShot('storage-settings-contract-body');
      await desk.evaluate(() => window.__storageContract());
      assert.deepEqual(errors, []);
      console.log(`  OK  ${width}px ${theme}`);
    } catch (error) {
      // 落ちた所の画面と、帯の置き場・本文の状態を残す（PLEIAD_TEST_STORAGE_SHOTS があるとき）
      if (shots) {
        await (desk ?? page).screenshot({ path: path.join(shots, `fail-${width}-${theme}.png`) }).catch(() => {});
        console.log(await (desk ?? page).evaluate(() => JSON.stringify({ hash: location.hash, body: document.body.className,
          host: document.querySelector('#storageBannerHost')?.outerHTML.slice(0, 600),
          hostBox: document.querySelector('#storageBannerHost')?.getBoundingClientRect().toJSON(),
          main: getComputedStyle(document.querySelector('main')).display })).catch(() => '(state unavailable)'));
      }
      throw error;
    } finally {
      await context.close();
      await server.stop();
    }
  }
  console.log('storage-banner: ok');
} finally {
  await browser?.close();
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
}
