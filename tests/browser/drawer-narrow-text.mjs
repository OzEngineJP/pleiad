// スマホ幅の引き出し（脇）が、狭い画面と大きな文字（Android の文字の拡大）で崩れないことの実ブラウザーの確かめ:
//   - 引き出しは画面の横幅いっぱい（≤700px）。デスクトップ幅（1280）の脇は今までどおりの幅で、全幅にならない
//   - 行（チャンネルの見出し・bot の見出し・スレッドの行）が縦に重ならない
//   - チャンネル名・bot 名は 1 行で、はみ出すときは「…」。1 文字ずつ折り返さない（ホスト名の添え字は名前とは別の行）
//   - 右の印・件数・「…」が名前から奪う幅は一定の上限まで
//   - ✕・Esc で閉じる
// Android の WebView は文字の拡大率（textZoom / 端末の文字サイズ）を CSS の font-size（px）にかけ、レイアウトの px（行の高さなど）はそのまま。
// 実ブラウザーにはその設定が無いので、読み込んだ CSS の font-size と文字の大きさの変数（px）を拡大率倍に書き換えて近づける。
// 実行: node tests/browser/drawer-narrow-text.mjs（PW_CORE・PW_CHROMIUM で替えられる）
// 撮影: DRAWER_SHOTS=<フォルダー> DRAWER_PREFIX=before|after を付けると、同じ条件の画面を <prefix>-<場面>.png で保存する
// 本物のサーバー（fake のバックエンド・一時のデータ置き場・別ポート）だけと話す
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const results = [];
const failures = [];
const check = (ok, label, detail) => {
  if (ok) { results.push(label); return; }
  failures.push(`${label}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};

// PW_CHROMIUM があればそれ。無ければ Windows の ms-playwright の最新。どちらも無ければ undefined（playwright が自分で入れた chromium を使う。CI の Linux）
function chromiumPath() {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs.readdirSync(base).filter(n => n.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  if (!dirs.length) return undefined;
  return path.join(base, dirs[0], 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
}

const SHOTS = process.env.DRAWER_SHOTS || '';
const PREFIX = process.env.DRAWER_PREFIX || 'shot';
// 名前に括弧は付けられない（作る側が弾く）ので、作るときは「開発_seamth」とし、画面の上で（ ）に直す（実機の見た目に合わせる）
const NAMES = ['フリーランス', 'マネジメント', '開発_seamth', 'general', 'デザインレビュー', '営業と採用'];
const BOT_NAMES = ['マネージャー', '開発_seamth_レビュー担当'];
const OTHER_HOST = 'OFFICE-PC';   // ほかのホストのチャンネルに付く札（この PC 以外）

/** 実機の文字の拡大: font-size と --fs 系の変数（px）を zoom 倍にする（レイアウトの px は変えない） */
async function applyTextZoom(page, zoom) {
  if (zoom === 1) return;
  await page.evaluate((z) => {
    const scale = (v) => v.replace(/(-?\d*\.?\d+)px/g, (_, n) => `${(parseFloat(n) * z).toFixed(2)}px`);
    const walk = (rules) => {
      for (const rule of rules) {
        if (rule.cssRules && !rule.style) { try { walk(rule.cssRules); } catch { /* 読めない規則は飛ばす */ } continue; }
        if (!rule.style) continue;
        const fs = rule.style.getPropertyValue('font-size');
        if (/px/.test(fs)) rule.style.setProperty('font-size', scale(fs), rule.style.getPropertyPriority('font-size'));
        for (let i = 0; i < rule.style.length; i++) {
          const prop = rule.style[i];
          if (/^--(fs|side-text|side-detail|text|font)/.test(prop)) {
            const v = rule.style.getPropertyValue(prop);
            if (/px/.test(v)) rule.style.setProperty(prop, scale(v), rule.style.getPropertyPriority(prop));
          }
        }
        if (rule.cssRules) walk(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* 他の出どころの CSS は飛ばす */ } }
    for (const n of document.querySelectorAll('[style*="font-size"]')) n.style.fontSize = scale(n.style.fontSize);
  }, zoom);
}

/** ほかのホストの札（data-host・host-suffix）を、描き直しのたびに付ける（本物の 2 ホストは中継が要るので、札だけを実物と同じ形で足す） */
async function addHostLabels(page) {
  await page.evaluate(([otherHost, otherName]) => {
    const label = (node, host) => {
      if (node.dataset.host) return;
      node.dataset.host = host;
    };
    const pretty = (s) => s.replace('開発_seamth_', '開発（seamth）の').replace('開発_seamth', '開発（seamth）');
    const paint = () => {
      for (const name of document.querySelectorAll('#groups .chsec-name')) {
        for (const t of name.childNodes) if (t.nodeType === 3 && pretty(t.textContent) !== t.textContent) t.textContent = pretty(t.textContent);
      }
      let n = 0;
      for (const name of document.querySelectorAll('#groups .channel-thread-face .chsec-name')) {
        label(name, n % 3 === 2 ? otherHost : 'この PC');
        n++;
      }
      for (const name of document.querySelectorAll('#groups .botsec-head .chsec-name')) {
        if (name.querySelector('.host-suffix') || name.dataset.host) continue;
        const s = document.createElement('span');
        s.className = 'host-suffix';
        s.textContent = n % 2 ? otherHost : 'この PC';
        name.append(s);
        n++;
      }
    };
    paint();
    new MutationObserver(paint).observe(document.querySelector('#groups'), { childList: true, subtree: true });
  }, [OTHER_HOST, OTHER_HOST]);
}

/** 画面の中の行の重なり・名前の折り返し・右の部品の幅を測る */
const measure = (page) => page.evaluate(() => {
  const visible = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden'; };
  const rows = [...document.querySelectorAll('#groups .grp-head, #groups .row')].filter(visible)
    .filter((n, _, all) => !all.some(o => o !== n && o.contains(n)));
  rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  const overlaps = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1].getBoundingClientRect(), b = rows[i].getBoundingClientRect();
    if (b.top < a.bottom - 1 && Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1) {
      overlaps.push([rows[i - 1].textContent.trim().slice(0, 24), rows[i].textContent.trim().slice(0, 24), Math.round(a.bottom - b.top)]);
    }
  }
  // 行の中身が行の外へはみ出して、次の行に食い込むか（行の高さが固定のとき）
  const spill = rows.filter((n) => {
    const r = n.getBoundingClientRect();
    return [...n.children].some(c => visible(c) && c.getBoundingClientRect().bottom > r.bottom + 1.5);
  }).map(n => n.textContent.trim().slice(0, 24));
  // 名前: 文字の行数（Range の行の箱の top の違い）と、見えている幅
  const names = [...document.querySelectorAll('#groups .chsec-name')].filter(visible).map((n) => {
    // 名前そのものの文字だけを数える（ホスト名の添え字が別の行に出るのは、折り返しではない）
    const tops = new Set();
    for (const t of n.childNodes) {
      if (t.nodeType !== 3) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top / 4));
    }
    const own = [...n.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join('');
    const nr = n.getBoundingClientRect();
    return { text: own.trim(), lines: tops.size, width: Math.round(nr.width), height: Math.round(nr.height), whiteSpace: getComputedStyle(n).whiteSpace };
  });
  // 右の列（印・時刻・メニュー）の実幅と、題・フォルダー名の位置。空の印の列が 0 幅かを直接測る
  const box = (n) => {
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const lineCount = (n) => {
    if (!n) return 0;
    const range = document.createRange();
    range.selectNodeContents(n);
    return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  };
  const columns = [...document.querySelectorAll('#groups .channel-thread-row')].filter(visible).map((n) => {
    const mark = n.querySelector('.one-mark');
    return {
      title: box(n.querySelector('.row-t')), titleLines: lineCount(n.querySelector('.row-t')),
      work: box(n.querySelector('.thread-work')), when: box(n.querySelector('.row-when')), mark: box(mark),
      whenText: (() => { const w = n.querySelector('.row-when'); return w ? { scroll: w.scrollWidth, client: w.clientWidth, font: getComputedStyle(w).fontSize } : null; })(),
      markEmpty: mark ? mark.childNodes.length === 0 : null,
      more: box(n.querySelector('.row-more')), row: box(n),
      whenOpacity: (() => { const w = n.querySelector('.row-when'); return w ? Number(getComputedStyle(w).opacity) : 0; })(),
      moreOpacity: (() => { const w = n.querySelector('.row-more'); return w && getComputedStyle(w).visibility !== 'hidden' ? Number(getComputedStyle(w).opacity) : 0; })(),
    };
  });
  const sidebar = document.getElementById('sidebar').getBoundingClientRect();
  return { overlaps, spill, names, columns, sidebar: { left: Math.round(sidebar.left), width: Math.round(sidebar.width) }, inner: innerWidth };
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-drawer-narrow-'));
let server, browser, ws;
try {
  const work = path.join(scratch, 'work');
  fs.mkdirSync(work);
  server = await startServer({ dataDir: path.join(scratch, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  ws = await open({ port: server.port, token: server.token });
  await ws.cmd('authLogin', { backend: 'fake' });
  await ws.cmd('completeSetup', { backend: 'fake', cwd: work });
  const invoke = (op, args) => ws.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channels = [];
  let c0FirstThread;
  for (const name of NAMES) {
    const c = await invoke('channels.create', { name, ...(channels.length ? {} : { cwd: work }) });
    channels.push(c);
    const root = await invoke('channels.post', { channelId: c.id, text: `${name} の話題`, new: true });
    if (channels.length === 1) c0FirstThread = root.id;
    await invoke('channels.post', { channelId: c.id, threadId: root.id, text: '返信' });
  }
  const bots = [];
  for (const name of BOT_NAMES) bots.push(await invoke('bots.create', { name, backend: 'fake' }));
  // 1 つ目のチャンネルを PC の脇と同じ中身にする（フォルダー・保留・アーカイブ）
  const c0 = channels[0];
  const extra = [];
  for (let i = 0; i < 3; i++) {
    const id = (await invoke('channels.post', { channelId: c0.id, text: `長い題の確認用スレッド ${i + 2} 番目の話題`, new: true })).id;
    await invoke('channels.post', { channelId: c0.id, threadId: id, text: '返信' });
    extra.push(id);
  }
  const organized = await invoke('channels.organizeThreads', { channelId: c0.id, action: 'createFolder', name: '案件A' });
  const folderId = organized.threadFolders.folders[0].id;
  await invoke('channels.organizeThreads', { channelId: c0.id, action: 'moveThread', threadId: extra[0], folderId });
  await invoke('channels.organizeThreads', { channelId: c0.id, action: 'moveThread', threadId: extra[1], folderId });
  await invoke('channels.organizeThreads', { channelId: c0.id, action: 'moveThread', threadId: extra[2], folderId: 'archive' });
  await invoke('channels.setThreadStatus', { channelId: c0.id, threadId: extra[0], status: '保留' });
  // 1 本は既読にして、印の無い行を作る。bot に 1 往復させて、作業場所（フォルダー名）のある行を作る
  await invoke('channels.markRead', { channelId: c0.id, threadId: c0FirstThread });
  const workedThread = await invoke('channels.post', { channelId: c0.id, text: `@${BOT_NAMES[0]} echo:作業場所の確認` });
  for (let i = 0; i < 100; i++) {
    const page = await invoke('channels.read', { channelId: c0.id, threadId: workedThread.id });
    if ((page.posts ?? []).length > 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await invoke('routines.create', { name: '毎朝の確認', prompt: '脇の見た目を確かめる', botId: bots[0].id, channelId: c0.id, trigger: { kind: 'daily', at: '09:00' }, paused: true });
  ws.close();

  browser = await chromium.launch({ executablePath: chromiumPath() });
  const url = `http://127.0.0.1:${server.port}/?token=${server.token}`;

  async function scene({ width, height = 915, zoom = 1, scheme = 'light', shot = '' }) {
    const label = `${width}px・文字 ${zoom}×・${scheme}`;
    const phone = width <= 700;
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, colorScheme: scheme, locale: 'ja-JP' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('html[data-agent-gate=off]');
    await applyTextZoom(page, zoom);
    const isOpen = () => page.evaluate(() => document.documentElement.classList.contains('side-open'));
    if (phone) {
      const opener = await (await page.waitForFunction(() => ['openSidebar', 'chOpenSidebar', 'chThreadOpenSidebar'].find((id) => {
        const b = document.getElementById(id);
        const r = b?.getBoundingClientRect();
        return r && r.width > 0 && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }), null, { timeout: 5000 })).jsonValue();
      await page.locator(`#${opener}`).click();
      await page.waitForFunction(() => document.documentElement.classList.contains('side-open'));
    }
    await page.locator('#faceChannels').click();
    await page.waitForSelector('#groups .channel-thread-face');
    await page.waitForSelector('#groups .botsec-head');
    await page.locator('#groups .thread-channel .chsec-chev').first().click();
    await page.waitForSelector('#groups .channel-thread-row');
    await addHostLabels(page);
    // 開く動き（transition）と札の付け直しが終わるまで、時間ではなく出来事で待つ
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const m = await measure(page);
    if (process.env.DRAWER_DEBUG) {   // 原因の調べ用: 重なる・はみ出す行の箱を全部出す
      console.log(`DEBUG ${label}`, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('#groups .channel-thread-face, #groups .botsec-head')].slice(0, 4).map((r) => {
        const b = (n) => { const q = n.getBoundingClientRect(); return `${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`; };
        return { row: `${r.className} ${b(r)} h=${getComputedStyle(r).height} cols=${getComputedStyle(r).gridTemplateColumns}`, kids: [...r.children].map(c => `${c.tagName}.${c.className} ${b(c)}`) };
      })), null, 1));
    }
    const at = `（${label}）`;

    if (phone) check(m.sidebar.left === 0 && m.sidebar.width === m.inner, `引き出しは画面の横幅いっぱい${at}`, m.sidebar);
    else check(m.sidebar.width < m.inner * 0.5, `デスクトップ幅の脇は全幅にならない${at}`, m.sidebar);
    check(m.names.length >= NAMES.length, `チャンネル名・bot 名が並ぶ${at}`, m.names.length);
    check(m.overlaps.length === 0, `行が縦に重ならない${at}`, m.overlaps);
    check(m.spill.length === 0, `行の中身が行の外へはみ出さない${at}`, m.spill);
    const wrapped = m.names.filter(n => n.lines > 1);
    check(wrapped.length === 0, `名前は 1 行（1 文字ずつ折り返さない）${at}`, wrapped);
    const slim = m.names.filter(n => n.text.length >= 3 && n.width < 72);
    check(slim.length === 0, `名前に最低限の幅が残る${at}`, slim);
    const emptyMarks = m.columns.filter((c) => c.markEmpty);
    check(emptyMarks.length > 0 && emptyMarks.every((c) => c.mark.width === 0), `空の印の列は 0 幅${at}`, emptyMarks.map((c) => c.mark?.width));
    const whenClipped = m.columns.filter((c) => c.whenText && c.whenText.scroll > c.whenText.client + 1);
    check(whenClipped.length === 0, `時刻は切れない${at}`, whenClipped.map((c) => ({ text: c.whenText, when: c.when, more: c.more })));
    const whenOnMenu = m.columns.filter((c) => c.when && c.more && c.when.right > c.more.left + 1 && c.whenOpacity > 0.5 && c.moreOpacity > 0.5);
    check(whenOnMenu.length === 0, `時刻はメニューと重ならない${at}`, whenOnMenu.map((c) => ({ when: c.when, more: c.more })));
    if (phone) {
      const row = m.columns[0];
      check(Boolean(row) && row.titleLines >= 1 && row.titleLines <= 2, `スレッドの題は最大 2 行${at}`, row?.titleLines);
      check(Boolean(row) && row.when && row.when.width > 0 && row.when.left >= row.title.right - 1
        && row.when.top >= row.row.top && row.when.bottom <= row.row.bottom,
        `スレッドの時刻は題と同じ行の右${at}`, row && { when: row.when, title: row.title, row: row.row });
      const worked = m.columns.filter((c) => c.work && c.work.width > 0);
      check(worked.length > 0 && worked.every((c) => c.work.top >= c.title.bottom - 1), `フォルダー名は題の下${at}`, worked.map((c) => ({ work: c.work, title: c.title })));
    }
    if (phone && width === 412) {
      const head = await page.evaluate(() => {
        const h = document.querySelector('#groups .thread-channel .chsec-head');
        const read = (n) => (n ? { opacity: Number(getComputedStyle(n).opacity), width: Math.round(n.getBoundingClientRect().width), text: n.textContent } : null);
        return { ic: read(h?.querySelector('.chsec-ic')), chev: read(h?.querySelector('.fam-chev')) };
      });
      check(head.ic?.text === '#' && head.ic.opacity > 0.5 && head.ic.width > 0, `チャンネルの見出しに「#」が見える${at}`, head.ic);
      check(!head.chev || head.chev.opacity < 0.5, `チャンネルの見出しに「>」が見えない${at}`, head.chev);
    }

    if (shot && SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `${PREFIX}-${shot}.png`) });
    }
    if (phone) {
      // 閉じる: ✕・Esc
      await page.locator('#closeSidebar').click();
      await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'), null, { timeout: 3000 }).catch(() => {});
      check(!await isOpen(), `✕で閉じる${at}`);
      await page.locator('#openSidebar, #chOpenSidebar, #chThreadOpenSidebar').first().click({ trial: true, timeout: 3000 }).catch(() => {});
      await page.evaluate(() => document.querySelector('#openSidebar, #chOpenSidebar, #chThreadOpenSidebar')?.click());
      await page.waitForFunction(() => document.documentElement.classList.contains('side-open'), null, { timeout: 3000 }).catch(() => {});
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'), null, { timeout: 3000 }).catch(() => {});
      check(!await isOpen(), `Esc で閉じる${at}`);
      // 戻る（Android の戻るボタン・端のスワイプ。殻は plyremote:back を投げ、取り消されたら自分で閉じる）
      await page.evaluate(() => document.querySelector('#openSidebar, #chOpenSidebar, #chThreadOpenSidebar')?.click());
      await page.waitForFunction(() => document.documentElement.classList.contains('side-open'), null, { timeout: 3000 }).catch(() => {});
      const consumed = await page.evaluate(() => !window.dispatchEvent(new CustomEvent('plyremote:back', { cancelable: true })));
      await page.waitForFunction(() => !document.documentElement.classList.contains('side-open'), null, { timeout: 3000 }).catch(() => {});
      check(consumed && !await isOpen(), `戻るで閉じる${at}`);
    }
    check(errors.length === 0, `画面の例外なし${at}`, errors);
    await ctx.close();
  }

  await scene({ width: 412, zoom: 1.3, shot: '412-x1.3-light' });
  await scene({ width: 412, zoom: 1, scheme: 'dark', shot: '412-x1.0-dark' });
  await scene({ width: 360, zoom: 1, shot: '360-x1.0-light' });
  await scene({ width: 360, zoom: 1.3 });
  await scene({ width: 412, zoom: 1, shot: '412-x1.0-light' });
  await scene({ width: 1280, height: 900, shot: '1280-light' });
  await scene({ width: 1280, height: 900, zoom: 1.3 });

  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  if (failures.length) {
    console.error(failures.map(f => `  NG  ${f}`).join('\n'));
    console.error(`drawer-narrow-text: ${failures.length} 件 失敗・${results.length} 件 通過`);
    process.exitCode = 1;
  } else console.log(`drawer-narrow-text: ${results.length} 件 通過`);
} catch (e) {
  console.log(results.map(r => `  OK  ${r}`).join('\n'));
  console.error(`NG  ${e.stack || e.message}`);
  if (server) console.error(server.tail(20));
  process.exitCode = 1;
} finally {
  ws?.close();
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
