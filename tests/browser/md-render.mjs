// node tests/browser/md-render.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRoot, openMain, openPage, runScript, startRig, writeScript } from '../lib/child-modal-rig.mjs';

const graph = 'flowchart TD\n  A[原稿を確認] --> B[画像を更新]\n  B --> C[公開]';
const fence = source => '\x60\x60\x60mermaid\n' + source + '\n\x60\x60\x60';
const sample = [
  '公開前の確認項目をまとめました。', '', '## 公開前にやること', '',
  '- ヘルプの画像を更新', '- スマートフォンで初回ログインを確認', '',
  '> 公開当日の連絡はリリースチャンネルにまとめる。', '',
  '| 項目 | 担当 | 期限 |', '| --- | --- | --- |',
  '| 掲載文 | 佐倉 美咲 | 12/1 |', '| 画面の確認 | 田中 翔 | 12/2 |', '',
  '```sh', 'pnpm run preview', '```', '', fence(graph),
].join('\n');
const rig = await startRig({ tag: 'md-render', viewport: { width: 1280, height: 900 } });
const { page } = rig;
const assets = [];
const messages = [];
const rendererResponses = [];
const diagramLinks = [];
page.on('request', request => {
  const url = new URL(request.url());
  if (url.protocol === 'http:' || url.protocol === 'https:') assets.push(url.pathname);
  if (url.hostname === 'example.invalid') diagramLinks.push(url.pathname);
});
page.on('console', message => {
  if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text());
});
page.on('response', response => {
  const pathname = new URL(response.url()).pathname;
  if (pathname.includes('mermaid')) rendererResponses.push([pathname, response.status(), response.headers()['content-type']]);
});

try {
  const session = await makeRoot(rig, 'echo:公開前の確認項目をまとめて。');
  await openPage(rig);
  await openMain(rig, session);
  await page.waitForSelector('#log .m.ai .body');
  assert(!assets.some(p => p.includes('/vendor/mermaid/')),
    'plain chat must not load the Mermaid renderer');

  const script = writeScript(rig.base, 'markdown', { steps: [{ text: sample }] });
  await runScript(rig, session, script);
  const chat = page.locator('#log .m.ai .body').filter({ has: page.locator('md-mermaid') });
  await chat.locator('md-mermaid').scrollIntoViewIfNeeded({ timeout: 10000 });
  const diagram = chat.locator('.md-mermaid-image');
  await diagram.waitFor({ timeout: 18000 });
  assert.equal(assets.filter(p => p.endsWith('/mermaid-12.4.0.min.js')).length, 1);
  const light = await diagram.getAttribute('src');
  assert(decodeURIComponent(light).includes('原稿を確認'));
  assert(await diagram.evaluate(img => img.decode().then(() => img.naturalWidth > 0)));
  assert.equal(await chat.locator('md-mermaid pre').isVisible(), false);

  await chat.locator('.md-mermaid-switch').click();
  assert.equal(await chat.locator('md-mermaid pre').innerText(), graph);
  assert(await chat.locator('md-mermaid .code-copy').isVisible());
  await chat.locator('.md-mermaid-switch').click();
  await chat.locator('.md-mermaid-expand').click();
  const zoom = page.locator('.md-mermaid-dialog[open]');
  assert(await zoom.isVisible());
  assert((await zoom.locator('img').boundingBox()).width > (await diagram.boundingBox()).width);
  await page.keyboard.press('Escape');
  await zoom.waitFor({ state: 'detached' });
  assert(await chat.locator('.md-mermaid-expand').evaluate(button => button === document.activeElement));
  const renderedBlocks = body => [...body.querySelectorAll(':scope > :is(h2, ul, blockquote, .table-wrap)')]
    .map(block => block.outerHTML);
  const chatBlocks = await chat.evaluate(renderedBlocks);

  const shots = process.env.MD_RENDER_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.waitForFunction(({ theme, light }) => {
      const img = document.querySelector('#log .m.ai md-mermaid img');
      return img?.naturalWidth && (img.src === light) === (theme === 'light');
    }, { theme, light });
    const colors = await diagram.evaluate(img => ({
      svg: decodeURIComponent(img.src),
      paper: getComputedStyle(document.documentElement).getPropertyValue('--surface-paper').trim(),
    }));
    assert(colors.svg.includes(colors.paper), `diagram uses the ${theme} paper token`);
    if (shots) {
      await page.evaluate(() => document.activeElement?.blur());
      for (const [width, height] of [[1280, 900], [360, 800]]) {
        await page.setViewportSize({ width, height });
        await chat.evaluate(body => { body.closest('#log').scrollTop += body.getBoundingClientRect().top - 130; });
        await page.screenshot({ path: path.join(shots, `chat-markdown-${width}-${theme}.png`), animations: 'disabled' });
        if (width === 360) {
          await chat.evaluate(body => {
            const log = body.closest('#log');
            log.scrollTop = log.scrollHeight;
          });
          await page.screenshot({ path: path.join(shots, `chat-markdown-360-${theme}-diagram.png`), animations: 'disabled' });
        }
      }
    }
  }

  await page.setViewportSize({ width: 360, height: 800 });
  await page.evaluate(async ({ sample, fixtures }) => {
    const { renderMarkdown } = await import('/md-render.mjs');
    const { t } = await import('/i18n.mjs');
    const readingPage = document.createElement('article');
    readingPage.id = 'md-render-test-page';
    readingPage.className = 'md-content';
    readingPage.innerHTML = renderMarkdown(sample, { t });
    readingPage.style.cssText = 'position:fixed; inset:0; overflow:auto; padding:12px';
    document.body.append(readingPage);
    for (const element of document.body.children) {
      if (element !== readingPage && !element.matches('.md-mermaid-sandbox')) element.hidden = true;
    }
    for (const [id, source] of Object.entries(fixtures)) {
      const body = document.createElement('article');
      body.id = id;
      body.className = 'md-content';
      body.innerHTML = renderMarkdown(source, {
        t, document, checklist: true, mentionNames: ['メンバー', 'Bot'],
        mentionBots: [{ id: 'bot', name: 'Bot', color: 3 }],
      });
      readingPage.append(body);
    }
    const dataTable = document.createElement('div');
    dataTable.className = 'cell-plates';
    dataTable.id = 'data-table';
    dataTable.innerHTML = '<table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>One</td></tr><tr><td>Two</td></tr></tbody></table>';
    readingPage.append(dataTable);
  }, { sample, fixtures: {
    invalid: fence('this is not Mermaid'),
    config: fence('---\nconfig:\n  htmlLabels: true\n---\n' + graph),
    strict: fence('flowchart TD\n  A["<b>HTML label</b>"] --> B[Finish]\n  click A href "https://example.invalid/" "External link"'),
    extras: '@メンバー と @Bot\n\n- [x] 完了\n- [ ] 未完了\n\n' +
      '| Column 1 very wide | Column 2 very wide | Column 3 very wide | Column 4 very wide |\n' +
      '| --- | --- | --- | --- |\n| one | two | three | four |\n| one | two | three | four |',
  } });
  const readingPage = page.locator('#md-render-test-page');
  await readingPage.locator(':scope > md-mermaid').scrollIntoViewIfNeeded();
  const pageDiagram = readingPage.locator(':scope > md-mermaid .md-mermaid-image');
  await pageDiagram.waitFor();
  assert.equal(await pageDiagram.getAttribute('src'), await diagram.getAttribute('src'));
  assert.deepEqual(await readingPage.evaluate(renderedBlocks), chatBlocks);
  assert.equal(await readingPage.locator(':scope > h2').innerText(), '公開前にやること');
  assert.equal(await page.locator('#extras .mention:not([data-bot])').innerText(), '@メンバー');
  assert(await page.locator('#extras .mention[data-bot="bot"] svg').isVisible());
  assert(await page.locator('#extras .ck li.done').isVisible());

  for (const [id, reason] of [['invalid', /Mermaid/], ['config', /設定|configuration/]]) {
    const code = page.locator(`#${id}`);
    await code.scrollIntoViewIfNeeded();
    await code.locator('.md-mermaid-error').waitFor();
    assert.match(await code.locator('.md-mermaid-error').innerText(), reason);
    assert(await code.locator('pre code').isVisible());
    assert.equal(await code.locator('img').count(), 0);
  }
  await page.locator('#strict').scrollIntoViewIfNeeded();
  const strictImage = page.locator('#strict img');
  const strict = await strictImage.getAttribute('src');
  const svg = decodeURIComponent(strict);
  assert(svg.includes('Finish'));
  assert(!/<(?:foreignObject|script|a|b)(?:\s|>)/i.test(svg));
  assert(await strictImage.evaluate(img => img.decode().then(() => img.naturalWidth > 0)));
  assert.equal(await page.locator('iframe[title="Mermaid"]').getAttribute('sandbox'), 'allow-scripts');
  assert.equal(diagramLinks.length, 0);

  const styles = await page.evaluate(() => {
    const read = root => {
      const table = root.querySelector('table');
      const backgrounds = [...table.querySelectorAll('th, td')].map(cell => getComputedStyle(cell).backgroundColor);
      return {
        collapse: getComputedStyle(table).borderCollapse,
        spacing: getComputedStyle(table).borderSpacing,
        radius: getComputedStyle(table.querySelector('td')).borderRadius,
        header: backgrounds[0], first: backgrounds.at(-1), second: backgrounds.at(-2),
      };
    };
    const markdown = document.querySelector('#extras .cell-plates');
    const hasOverflow = markdown.scrollWidth > markdown.clientWidth;
    markdown.scrollLeft = 60;
    return {
      markdown: read(markdown), database: read(document.querySelector('#data-table')),
      hasOverflow, moved: markdown.scrollLeft > 0,
      fits: document.documentElement.scrollWidth === innerWidth,
    };
  });
  assert.deepEqual(styles.markdown, styles.database);
  assert.equal(styles.markdown.collapse, 'separate');
  assert.notEqual(styles.markdown.radius, '0px');
  assert.notEqual(styles.markdown.header, styles.markdown.first);
  assert.equal(styles.markdown.first, styles.markdown.second);
  assert(styles.hasOverflow && styles.moved && styles.fits);
  assert.equal(assets.filter(p => p.endsWith('/mermaid-12.4.0.min.js')).length, 1);
  console.log('PASS: chat, page, table, lazy Mermaid, light/dark, source, zoom, fallback and sandbox');
} catch (error) {
  console.error('Browser diagnostics:', messages, rig.pageErrors);
  console.error('Mermaid responses:', rendererResponses);
  console.error('Mermaid fallback:', await page.locator('.md-mermaid-error').allTextContents());
  throw error;
} finally {
  await rig.close();
}
