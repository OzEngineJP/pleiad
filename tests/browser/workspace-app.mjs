// Pleiad's built web app with the shared frame. The pages and databases live in (a fake) Pleiad Plus; the desktop screen
// reaches them through the host's relay (core/plus/workspace-pages.mjs), signed in with the host's own Plus login.
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { createPageDocument, makeRange } from '../../core/workspace-data/document.mjs';
import { fromBase64 } from '../../core/workspace-data-core/validation.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

const artifactDir = process.env.PLEIAD_TEST_WORKSPACE_COMPARISON;
const mockPath = process.env.PLEIAD_TEST_WORKSPACE_MOCK;
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-workspace-app-'));
const dataDir = path.join(work, 'data');
const cwd = path.join(work, 'work');
await fs.mkdir(dataDir);
await fs.mkdir(cwd);
await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ locale: 'ja', botEnablement: { enabled: true, since: 0 } }));

const text = (value, type = 'paragraph', attrs = {}) => ({
  type, attrs: { blockId: id(), ...attrs }, content: value ? [{ type: 'text', text: value }] : [],
});

// 偽の Plus のストア（ページ・データベースの置き場）へ、見本を置く
function seed(store) {
  {
    const page = store.createPage({ title: '公開準備' });
    const child = store.createPage({ title: '公開チェックリスト', parentId: page.id });
    const review = store.createPage({ title: '週次レビュー' });
    const intro = text('12月3日の公開に向けて、案内と確認項目をまとめます。');
    const diagram = text('flowchart TD\n  A[原稿を確認] --> B[画像を更新]\n  B --> C[公開]', 'codeBlock', { language: 'mermaid' });
    const blocks = [intro, text('公開前にやること', 'heading', { level: 2 }),
      { type: 'bulletList', attrs: { blockId: id() }, content: ['ヘルプの画像を更新', 'スマートフォンで初回ログインを確認']
        .map(value => ({ type: 'listItem', content: [text(value)] })) },
      { type: 'childPage', attrs: { blockId: id(), pageId: child.id } },
      { type: 'markdownTable', attrs: { blockId: id(), header: ['項目', '担当', '期限'], align: [null, null, null],
        rows: [['掲載文', '佐藤 美咲', '12/1'], ['画面の確認', '田中 翔', '12/2']] } },
      { type: 'blockquote', attrs: { blockId: id() }, content: [text('公開当日の連絡はリリースチャンネルにまとめる。')] },
      text('pnpm run preview', 'codeBlock', { language: 'sh' }),
      { type: 'horizontalRule', attrs: { blockId: id() } },
      diagram,
    ];
    store.editBlocks({ id: page.id, ifRevision: page.revision, edits: blocks.map(block => ({ type: 'insert', block })) });
    // ページのコメントは Plus のもの（投稿者は uid、範囲は文書の相対位置）。ローカルのストアには置けないので、偽の Plus のコメントの行として返す
    const blockId = intro.attrs.blockId;
    const current = store.getPage({ id: page.id });
    const doc = createPageDocument(fromBase64(store.exchange({ id: page.id, generation: current.generation }).update));
    let range;
    try { range = makeRange(doc, { start: { blockId, leaf: 0, offset: 0 }, end: { blockId, leaf: 0, offset: 8 } }); } finally { doc.destroy(); }
    const comment = { id: id(), pageId: page.id, threadId: null, parentId: null, blockId, author: 'user-2', authorName: '田中 翔',
      body: '公開日の表記を案内ページと揃えました。', range, createdAt: new Date().toISOString(), resolvedAt: null };
    const amount = id();
    const estimates = store.createDatabase({ title: '見積もり', properties: [{ id: amount, name: '金額', kind: 'number' }] }).database;
    const references = [['設計', 240000], ['実装', 420000], ['運用', 80000]].map(([title, value]) =>
      store.createRow({ databaseId: estimates.id, title, cells: { [amount]: value } }).id);
    const status = id(), person = id(), date = id(), relation = id(), rollup = id(), formula = id();
    const options = ['未着手', '進行中', '完了'].map(label => ({ id: id(), label }));
    const views = [
      { id: id(), kind: 'table', name: '表', settings: { titleName: '案件名', columnWidths: { title: 176, [status]: 108 } } },
      { id: id(), kind: 'board', name: 'ボード', settings: { propertyId: status } },
      { id: id(), kind: 'list', name: 'リスト' },
      { id: id(), kind: 'calendar', name: 'カレンダー', settings: { propertyId: date } },
    ];
    const { database, blockId: databaseBlock } = store.createDatabase({
      title: '案件', parentId: page.id, inline: true, views, properties: [
        { id: status, name: '状態', kind: 'select', options },
        { id: person, name: '担当', kind: 'person' },
        { id: date, name: '期限', kind: 'date' },
        { id: relation, name: '見積もり', kind: 'relation', databaseId: estimates.id, multiple: true },
        { id: rollup, name: '見積合計', kind: 'rollup', relationId: relation, propertyId: amount, operation: 'sum' },
      ],
    });
    const calculation = store.parseFormula({ databaseId: database.id, source: 'round(prop("見積合計") * 1.10, 0)' });
    store.saveDatabase({ id: database.id, ifRevision: database.revision,
      properties: [...database.properties, { id: formula, name: '税込見積', kind: 'formula', formula: calculation }],
      views: database.views });
    store.editBlocks({ id: review.id, ifRevision: review.revision, edits: [
      { type: 'insert', block: { type: 'databaseView', attrs: { databaseId: database.id, viewId: views[1].id, display: 'linked' } } },
    ] });
    const rows = [
      ['ヘルプの更新', 1, '佐藤 美咲', '2026-12-02', references.slice(0, 2), '公開前に新しい設定画面の画像へ差し替える。'],
      ['オンボーディング改善', 0, '田中 翔', '2026-12-04', [references[1]], '初回ログインから新規チャット開始までを確認する。'],
      ['公開チェック', 2, '鈴木 彩', '2026-11-30', [references[2]], 'ライトとダークの表示を確認した。'],
    ];
    for (const [title, stage, owner, day, related, body] of rows) {
      const row = store.createRow({ databaseId: database.id, title,
        cells: { [status]: options[stage].id, [person]: owner, [date]: { date: day }, [relation]: related } });
      store.editBlocks({ id: row.id, ifRevision: row.revision, edits: [
        { type: 'insert', block: text('内容', 'heading', { level: 2 }) },
        { type: 'insert', block: text(body) },
      ] });
    }
    return { doc: page.id, review: review.id, database: database.id, databaseBlock, views, comment };
  }
}

async function comparison(context, preview, page, name, viewport, theme) {
  if (!artifactDir || !mockPath) return;
  const [left, right] = await Promise.all([
    typeof preview === 'string' ? fs.readFile(preview) : preview.screenshot({ animations: 'disabled' }),
    page.screenshot({ animations: 'disabled' }),
  ]);
  const pair = await context.newPage();
  try {
    await pair.setViewportSize({ width: viewport.width * 2, height: viewport.height + 32 });
    const figure = (caption, image) => `<figure><figcaption>${caption}</figcaption>
      <img width="${viewport.width}" src="data:image/png;base64,${image.toString('base64')}"></figure>`;
    await pair.setContent('<style>body{margin:0;display:flex;font:14px sans-serif;background:#fff}figure{margin:0}figcaption{line-height:32px;padding-inline:12px}img{display:block}</style>' +
      figure('承認済みモック', left) + figure('統合した Pleiad', right));
    await pair.screenshot({ path: path.join(artifactDir, `${name}-${viewport.width}-${theme}.png`), fullPage: true });
  } finally { await pair.close(); }
}

let server, browser;
try {
  // ページとデータベースは Pleiad Plus のログインが要る
  server = await startPlusHost({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: '' } });
  const plus = installFakePlusWorkspace(server.plus, { dir: path.join(work, 'plus') });
  const fixture = plus.withStore(seed);
  plus.state.comments.push(fixture.comment);
  const client = await open(server);
  let bot;
  try {
    await client.cmd('authLogin', { backend: 'fake' });
    await client.cmd('completeSetup', { backend: 'fake', cwd });
    await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:今週の公開準備を確認する' });
    bot = await client.cmd('invoke', { op: 'bots.create', args: { name: 'Mochi', backend: 'fake',
      persona: '公開前の確認を手伝います。確認したことを短く共有します。' } });
  } finally { client.close(); }
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  if (artifactDir) await fs.mkdir(artifactDir, { recursive: true });
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const appRoute = `#pleiad/pages/${fixture.doc}`;
  for (const width of [1280, 360]) for (const theme of artifactDir ? ['light', 'dark'] : ['light']) {
    const viewport = { width, height: width === 360 ? 800 : 900 };
    const context = await browser.newContext({ viewport, colorScheme: theme, locale: 'ja-JP',
      hasTouch: width === 360, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const fromMock = name => path.join(path.dirname(mockPath), 'plus-app-redesign-shots', `${name}-${width}-${theme}.png`);
    const shot = async (name, source = name) => {
      if (mockPath) await comparison(context, fromMock(source), page, name, viewport, theme);
    };
    try {
      await page.goto(base);
      await page.waitForSelector('html[data-agent-gate=off]');
      await page.waitForURL(/#pleiad\/chats/);
      if (width === 360) await page.locator('#openSidebar').click();
      await shot('layout', width === 360 ? 'layout-a-drawer' : 'layout');
      if (width === 360) await page.keyboard.press('Escape');
      await shot('chat', 'layout-chat');
      if (width === 360) await page.locator('#openSidebar').click();
      await page.locator('#faceChannels').click();
      await page.waitForURL(/#pleiad\/channels/);
      if (width === 360 && await page.locator('html').evaluate(el => el.classList.contains('side-open'))) {
        await page.keyboard.press('Escape');
      }
      await page.evaluate(hash => { location.hash = hash; }, `#pleiad/channels/bot/${encodeURIComponent(bot.id)}`);
      await page.locator('#botView:not([hidden]) #botPersona').waitFor();
      await shot('bot', 'layout-bot');
      await page.evaluate(hash => { location.hash = hash; }, appRoute);
      const title = page.getByRole('textbox', { name: 'ページの題' });
      await title.waitFor();
      assert.equal(await page.locator('#channelsView').isVisible(), false);
      assert.equal(await title.inputValue(), '公開準備');
      assert.equal(await title.evaluate(el => getComputedStyle(el).fontSize), await titleFontSize(page));
      const quote = page.locator('.wp-block > blockquote');
      assert.equal(await quote.evaluate(el => getComputedStyle(el, '::before').width), '2px');
      const diagram = page.locator('md-mermaid img.md-mermaid-image');
      await page.locator('md-mermaid').scrollIntoViewIfNeeded();
      await diagram.waitFor();
      await diagram.evaluate(img => img.decode());
      // チャットと同じ元の表の見た目（罫線なし・見出しだけ濃い面・本文は 1 行おきの縞）。行の間の「＋」の行が縞を切らない
      const tableLook = await page.locator('.wp-markdown-table').evaluate(root => {
        const background = element => getComputedStyle(element).backgroundColor;
        const rows = [...root.querySelectorAll('tbody tr:not(.wp-table-gap)')];
        return {
          collapse: getComputedStyle(root.querySelector('table')).borderCollapse,
          plate: background(root), header: background(root.querySelector('th')),
          stripes: rows.map(row => background(row.cells[0])),
        };
      });
      assert.equal(tableLook.collapse, 'collapse');
      assert.notEqual(tableLook.header, tableLook.plate);
      assert(tableLook.stripes.length >= 2);
      // 奇数行のセルは透明（後ろの面が見える）、偶数行だけ別の面
      tableLook.stripes.forEach((color, index) => assert.equal(color === 'rgba(0, 0, 0, 0)', index % 2 === 0));
      await title.scrollIntoViewIfNeeded();
      await shot('editor', 'editor-markdown');
      await diagram.scrollIntoViewIfNeeded();
      await shot('editor-diagram');
      const commentsButton = page.locator('.wp-top').getByRole('button', { name: 'コメント', exact: true });
      await commentsButton.click();
      await page.getByText('公開日の表記を案内ページと揃えました。').first().waitFor();
      const commentsPanel = page.getByRole(width === 360 ? 'dialog' : 'complementary', { name: 'すべてのコメント' });
      await commentsPanel.getByText('12月3日の公開', { exact: true }).waitFor();
      const panelBounds = await commentsPanel.boundingBox();
      if (width === 360) {
        assert.deepEqual(panelBounds, { x: 0, y: 0, width: 360, height: 800 });
        assert.equal(await commentsButton.isVisible(), false);
      } else {
        const mainBounds = await page.locator('.wp-right-pane-main').boundingBox();
        assert.ok(panelBounds.width >= 320 && Math.abs(mainBounds.x + mainBounds.width - panelBounds.x) < 2, 'the panel pushes the body');
        assert.equal(await commentsButton.isVisible(), true);
      }
      await shot('editor-comments');
      await page.getByRole('button', { name: 'コメントを閉じる' }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'コメント');
      // the entrance for adding a block in the body is the "+" at the left of each row (next to the handle)
      const addBlock = page.getByRole('button', { name: 'ブロックを追加', exact: true }).nth(2);
      await addBlock.hover();
      await shot('editor-block-insert');
      await addBlock.click();
      await page.getByRole('listbox', { name: 'ブロックを追加' }).waitFor();
      await page.keyboard.press('Escape');
      const inline = page.locator('.wp-editor .workspace-db[data-display=inline]');
      const openFull = inline.getByRole('button', { name: '全面で開く' });
      await openFull.waitFor();
      await openFull.scrollIntoViewIfNeeded();
      await shot('database-inline', 'database');
      await openFull.click();
      await page.waitForFunction(db => location.hash.startsWith('#pleiad/pages/' + db), fixture.database);
      const database = page.locator('.workspace-db[data-display=full]');
      await database.getByRole('heading', { name: '案件', exact: true }).waitFor();
      assert.equal(await database.locator('h1').evaluate(el => getComputedStyle(el).fontSize),
        await titleFontSize(page));
      if (width === 360) {
        const addView = database.getByRole('button', { name: 'ビューを追加', exact: true });
        const filter = database.getByRole('button', { name: '絞り込み', exact: true });
        // A narrow screen folds the view tabs into one "name ▾" button, the first thing in the row
        const firstTab = database.locator('.workspace-db-view-picker');
        const addBox = await addView.boundingBox();
        assert.equal(addBox.y, (await firstTab.boundingBox()).y);
        assert.ok((await filter.boundingBox()).y >= addBox.y + addBox.height);
      }
      const mock = mockPath && artifactDir ? await context.newPage() : undefined;
      let preview;
      if (mock) {
        const mockUrl = pathToFileURL(mockPath);
        mockUrl.search = new URLSearchParams({ focus: 'database', theme }).toString();
        await mock.goto(mockUrl.href);
        preview = mock.locator('.capture-view > .app');
        await preview.locator('[data-act=db-full]').first().click();
      }
      // A narrow screen has no tabs: the "name ▾" button opens the list of views
      const showView = async name => {
        if (width !== 360) {
          const tab = database.getByRole('tab', { name, exact: true });
          if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
          return;
        }
        const picker = database.locator('.workspace-db-view-picker');
        if ((await picker.textContent()).trim() === name) return;
        await picker.click();
        await page.getByRole('menuitem', { name, exact: true }).click();
      };
      try {
        for (const view of fixture.views) {
          await showView(view.name);
          await database.locator(`.workspace-db-${view.kind}`).first().waitFor();
          if (preview) {
            await preview.locator(`[data-act=db-view][data-value$=":${view.kind}"]`).first().click();
            await comparison(context, preview, page, 'database-' + view.kind, viewport, theme);
          }
        }
        await showView('表');
        const status = database.locator('.workspace-db-pill', { hasText: '進行中' }).first();
        await status.waitFor();
        assert.equal(await status.textContent(), '進行中');
        assert.equal(await database.locator('.workspace-db-option-icon').count(), 0);
        await database.getByRole('button', { name: 'ヘルプの更新を開く', exact: true }).click();
        await page.getByText('公開前に新しい設定画面の画像へ差し替える。', { exact: true }).waitFor();
        const detail = page.locator('.wp-right-pane-row');
        assert.equal(await page.locator('.wp-right-pane-shell').getAttribute('data-window-full'), width === 360 ? 'true' : null);
        if (width !== 360) assert.equal(await detail.locator('h2').first().evaluate(el => getComputedStyle(el).fontSize), await titleFontSize(page));
        if (preview) {
          await preview.locator('[data-act=db-view][data-value$=":table"]').first().click();
          await preview.locator('[data-act=open-row]').first().evaluate(button => button.click());
          await preview.locator('.detail-title').waitFor();
          await comparison(context, preview, page, 'database-row', viewport, theme);
        }
        await page.getByRole('button', { name: '行を閉じる', exact: true }).click();
      } finally { await mock?.close(); }
      await page.goBack();
      await title.waitFor();
      await page.evaluate(hash => { location.hash = hash; }, `#pleiad/pages/${fixture.review}`);
      const linked = page.locator('.wp-editor .workspace-db[data-display=linked]');
      // On a narrow screen the selected view shows on the "name ▾" button instead of a tab
      if (width === 360) await linked.locator('.workspace-db-view-picker', { hasText: 'ボード' }).waitFor();
      else await linked.getByRole('tab', { name: 'ボード', exact: true, selected: true }).waitFor();
      await linked.getByRole('button', { name: 'ヘルプの更新を開く', exact: true }).waitFor();
      if (width === 360) await page.locator('#appAreaOpener').click();
      await page.locator('#settings').click();
      await page.locator('#setupPanel').waitFor();
      if (width === 360) await page.locator('#settingsOpener').click();
      await shot('settings', 'settings-agents');
      await page.locator('#settings-category-general').click();
      await page.locator('#inputTab').click();
      await page.locator('#inputPanel:not([hidden]) .nf-section').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(errors, []);
      console.log('OK workspace frame, editor, shared Markdown, database views, row, settings', width, theme);
    } finally { await context.close(); }
  }

  const preferences = await open({ port: server.port, token: server.token });
  try { await preferences.cmd('setPref', { key: 'locale', value: 'en' }); }
  finally { preferences.close(); }
  const english = await browser.newPage({ locale: 'en-US' });
  try {
    await english.goto(`http://127.0.0.1:${server.port}/?token=${server.token}#pleiad/pages/${fixture.doc}`);
    await english.locator('html[lang=en]').waitFor({ state: 'attached' });
    await english.getByRole('textbox', { name: 'Page title', exact: true }).waitFor();
    await english.getByRole('button', { name: 'Open ヘルプの更新', exact: true }).waitFor();
    console.log('OK English uses the shared dictionaries for page and database controls');
  } finally { await english.close(); }
} catch (error) {
  throw new Error(server ? String(error.stack ?? error).replaceAll(server.token, '[test token]') : String(error));
} finally {
  await browser?.close();
  await server?.stop();
  await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function titleFontSize(page) {
  return page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.fontSize = 'calc(var(--fs-xl) + var(--sp-3))';
    document.body.append(probe);
    const size = getComputedStyle(probe).fontSize;
    probe.remove();
    return size;
  });
}
