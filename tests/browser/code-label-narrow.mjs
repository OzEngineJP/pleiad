// コードの塊の右上の札（言語名・写す）が、コードの字に重ならないことの実ブラウザーの確かめ。
//   - 狭い幅（700px 以下）とタッチでは、札はコードの上の段に出る。コードは横へ流しても札の下を通らない
//   - 広い幅のマウスでは今までどおり右上に重ねる（上に 1 段空けない）
//   - 書き終わりに「写す」が付いても、塊の高さが変わらない（上の段の高さは、ボタンが無くても取ってある）
// チャット（#thread）とチャンネルのスレッド（#chThread）の両方で見る。
// 実行: node tests/browser/code-label-narrow.mjs（PW_CORE・PW_CHROMIUM は child-modal-rig.mjs と同じ）
// 撮影: CODE_LABEL_SHOTS=<フォルダー> を付けると、場面ごとの画面を <場面>-<幅>-<色>.png で保存する（判定が落ちても撮り切る）
import fs from 'node:fs';
import path from 'node:path';
import { startRig, openPage, openMain, writeScript, runScript } from '../lib/child-modal-rig.mjs';

const SHOTS = process.env.CODE_LABEL_SHOTS || '';
const fence = (lang, body) => `\`\`\`${lang}\n${body}\n\`\`\``;
// 1 行目が狭い欄より長いもの・言語名が無いもの・短いもの
const BODY = [
  '設定はこうです。',
  fence('css', '.code-block pre{margin:0;padding:12px 52px 12px 16px;overflow-x:auto}\n.code-actions{position:absolute}'),
  fence('javascript', 'const rows = await store.list({ channelId, limit: 50, before: cursor });\nreturn rows;'),
  fence('', 'npm run build:web && node tests/run.mjs markdown\nnode tests/run.mjs stream-paint'),
  fence('sh', 'ls'),
].join('\n\n');
// チャットは後ろに行を足して、最初の塊を上端の近くまで送れるようにする（撮る場面を毎回そろえる）
const CHAT_BODY = `${BODY}\n\n${Array.from({ length: 24 }, (_, i) => `- 確かめる項目 ${i + 1}`).join('\n')}`;

const results = [];
const failures = [];
const check = (ok, label, detail) => {
  if (ok) { results.push(label); return; }
  failures.push(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

/** 塊ごとに、札（言語名・写す）の箱と、コードが見える窓（pre の中身の箱）と字の箱を測る */
const measure = (page, root) => page.evaluate((root) => [...document.querySelectorAll(`${root} .code-block`)].map((block) => {
  const pre = block.querySelector('pre');
  const code = pre.querySelector('code');
  const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  // 💬（.code-comment）はメインの会話（#thread）の返事だけで見える。見えない（display:none）ものは数えない
  const parts = [...block.querySelectorAll('.code-lang, .code-copy, .code-comment')].filter((n) => n.getClientRects().length > 0).map((n) => n.getBoundingClientRect());
  const range = document.createRange();
  const overlaps = () => {
    const window_ = pre.getBoundingClientRect();
    range.selectNodeContents(code);
    // 字の箱は、横に流して見えなくなった分を pre の窓で切る
    const glyphs = [...range.getClientRects()].map((r) => ({
      left: Math.max(r.left, window_.left), right: Math.min(r.right, window_.right),
      top: Math.max(r.top, window_.top), bottom: Math.min(r.bottom, window_.bottom),
    })).filter((r) => r.right > r.left && r.bottom > r.top);
    return parts.filter((p) => glyphs.some((g) => hit(p, g))).length;
  };
  const atStart = overlaps();
  pre.scrollLeft = pre.scrollWidth;
  const atEnd = overlaps();
  pre.scrollLeft = 0;
  const box = block.getBoundingClientRect();
  const actions = block.querySelector('.code-actions').getBoundingClientRect();
  return {
    lang: block.querySelector('.code-lang')?.textContent ?? '', parts: parts.length, atStart, atEnd,
    scrolls: pre.scrollWidth > pre.clientWidth,
    inside: parts.every((p) => p.left >= box.left - 0.5 && p.right <= box.right + 0.5),
    gap: Math.round((pre.getBoundingClientRect().top - actions.top) * 10) / 10,
    height: Math.round(box.height * 10) / 10,
    position: getComputedStyle(block.querySelector('.code-actions')).position,
  };
}), root);

const settle = (page) => page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
});

const rig = await startRig({ tag: 'code-label-narrow' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const { sessionId } = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: 'echo:コードの確認' });
  await runScript(rig, sessionId, writeScript(rig.work, 'code', { steps: [{ text: CHAT_BODY }] }));
  const channel = await invoke('channels.create', { name: 'code-label', cwd: rig.work });
  const post = await invoke('channels.post', { channelId: channel.id, text: 'コードの話', new: true });
  await invoke('channels.post', { channelId: channel.id, threadId: post.id, text: BODY });

  const scenes = [
    { width: 360, height: 780, touch: true, scheme: 'light', stacked: true },
    { width: 360, height: 780, touch: true, scheme: 'dark', stacked: true },
    { width: 360, height: 780, touch: false, scheme: 'light', stacked: true },
    { width: 1024, height: 780, touch: true, scheme: 'light', stacked: true },
    { width: 1280, height: 860, touch: false, scheme: 'light', stacked: false },
  ];
  for (const scene of scenes) {
    const { width, height, touch, scheme, stacked } = scene;
    for (const place of ['chat', 'thread']) {
      const at = `（${place}・${width}px・${touch ? 'タッチ' : 'マウス'}・${scheme}）`;
      const ctx = await rig.browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: scheme, locale: 'ja-JP' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const view = { ...rig, page };
      let root;
      if (place === 'chat') {
        root = '#thread';
        await page.goto(rig.url, { waitUntil: 'load' });
        await page.waitForSelector('html[data-agent-gate=off]');
        await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
        if (width <= 700) await page.locator('#openSidebar').click();
        await openMain(view, sessionId);
      } else {
        root = '#chThread';
        await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}`, { waitUntil: 'load' });
        await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
        await page.locator(`#chFeed .post[data-post-id="${post.id}"] .thread-summary`).click();
      }
      await page.waitForFunction((root) => document.querySelectorAll(`${root} .code-block .code-copy`).length >= 4, root);
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
      await page.locator(`${root} .code-block`).first().evaluate((n) => { n.style.scrollMarginTop = '96px'; n.scrollIntoView({ block: 'start' }); });
      await page.mouse.move(1, 1);
      await settle(page);
      if (SHOTS &&!(width === 360 && !touch) && width !== 1024) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `${place}-${width}-${scheme}.png`), animations: 'disabled' });
      }
      const blocks = await measure(page, root);
      check(blocks.length === 4 && blocks.every((b) => b.parts === (b.lang ? 2 : 1) + (place === 'chat' ? 1 : 0)), `塊ごとに言語名・写す（メインの会話ではコメントの 💬 も）が出る${at}`, blocks);
      check(blocks.every((b) => b.inside), `札は塊からはみ出さない${at}`, blocks);
      if (stacked) {
        if (width === 360) check(blocks.some((b) => b.scrolls), `欄より長い行がある（確かめる場面になっている）${at}`, blocks);
        check(blocks.every((b) => !b.atStart && !b.atEnd), `札がコードの字に重ならない（流す前も、右端まで流した後も）${at}`, blocks);
        // 書きかけ（写すがまだ無い）と書き終わりで、塊の高さが同じ
        await page.evaluate((root) => { for (const n of document.querySelectorAll(`${root} md-code-copy`)) n.remove(); }, root);
        await settle(page);
        const bare = await measure(page, root);
        check(bare.every((b, i) => Math.abs(b.height - blocks[i].height) <= 0.5), `写すが付いても塊の高さが変わらない${at}`,
          { bare: bare.map((b) => b.height), full: blocks.map((b) => b.height) });
      } else {
        check(blocks.every((b) => b.position === 'absolute' && b.gap <= 0), `広い幅のマウスでは右上に重ねたまま（上に段を足さない）${at}`, blocks);
      }
      check(errors.length === 0, `画面の例外なし${at}`, errors);
      await ctx.close();
    }
  }
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  if (failures.length) {
    console.error(failures.map((f) => `  NG  ${f}`).join('\n'));
    console.error(`code-label-narrow: ${failures.length} 件 失敗・${results.length} 件 通過`);
    process.exitCode = 1;
  } else console.log(`code-label-narrow: ${results.length} 件 通過`);
} catch (error) {
  console.log(results.map((r) => `  OK  ${r}`).join('\n'));
  console.error(`NG  ${error.stack || error.message}`);
  process.exitCode = 1;
} finally {
  await rig.close();
}
