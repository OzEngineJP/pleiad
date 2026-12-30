// tests/desktop/host-page-window.mjs が起こす Electron の本体。本物の desktop/main.cjs を、窓を人の画面に出さずに動かし、
// 主の窓の画面を押して、開いた別窓のページの中身を読む。
'use strict';
require('../lib/source-read-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, session, shell, webContents, BrowserWindow } = require('electron');

const input = JSON.parse(fs.readFileSync(process.env.PLEIAD_HOST_PAGE_INPUT, 'utf8'));
delete process.env.PLEIAD_HOST_PAGE_INPUT;
app.setPath('userData', process.argv.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length));
app.setPath('home', process.env.HOME);
dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
shell.openExternal = async () => {};

// 人の作業中の前面を奪わない。どの窓も出さず、画面の側では出ている扱いにする
app.on('browser-window-created', (_event, win) => {
  win.show = win.showInactive = () => {};
  win.focus = win.moveTop = win.restore = () => {};
  win.isVisible = () => true;
  win.isMinimized = () => false;
});
// 窓の中の view（別ホストのページ）も、隠れている扱いで描くのを止めない
app.on('web-contents-created', (_event, contents) => contents.setBackgroundThrottling(false));

const say = value => console.log(JSON.stringify(value));
function assert(ok, message) { if (!ok) throw new Error(message); say({ ok: message }); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(read, label, ms = 30_000) {
  let last = null;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    try { const value = await read(); if (value) return value; } catch (error) { last = error; }
  }
  throw new Error(`timeout: ${label}${last ? ` (${String(last.message).slice(0, 200)})` : ''}`);
}

require('../../desktop/main.cjs');

let main = null;
const js = code => main.webContents.executeJavaScript(code, true);
const click = selector => waitFor(() => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length); el?.click(); return Boolean(el); })()`), `click ${selector}`);
const isPreview = win => !win.isDestroyed() && win !== main && /\/preview-window\.html/.test(win.webContents.getURL());
/** 読み込みの終わった別窓のページ（窓の iframe と、別ホストの view のどちらも）で、text を含むもの */
async function pageWith(text) {
  for (const contents of webContents.getAllWebContents()) {
    if (contents.isDestroyed() || contents === main.webContents) continue;
    for (const frame of contents.mainFrame.framesInSubtree) {
      if (!/^http:/.test(frame.url)) continue;
      const body = await frame.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');
      if (body.includes(text)) return { contents, frame };
    }
  }
  return null;
}
const tabsOf = () => webContents.getAllWebContents().filter(contents => contents !== main.webContents && /^http:/.test(contents.getURL()))
  .flatMap(contents => contents.mainFrame.framesInSubtree.map(frame => frame.url)).filter(url => url.includes('/_pleiad/s/') || /\.localhost:/.test(url));
async function shot(name) {
  if (!input.shots) return;
  await sleep(600);
  const save = async (contents, file) => { const image = await contents.capturePage(undefined, { stayHidden: true }).catch(() => null); if (image && !image.isEmpty()) fs.writeFileSync(path.join(input.shots, file), image.toPNG()); };
  await save(main.webContents, `${name}-main.png`);
  let n = 0;
  for (const contents of webContents.getAllWebContents()) {
    if (contents === main.webContents || !/^http:/.test(contents.getURL())) continue;
    await save(contents, `${name}-window${n++ ? `-${n}` : ''}.png`);
  }
}

/** 別窓にあるファイルのページ（手元は窓の iframe、別ホストは view の本体） */
const filePage = file => webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents !== main.webContents)
  .flatMap(contents => contents.mainFrame.framesInSubtree).find(frame => frame.url.includes('/file?') && frame.url.includes(file));
const trayRows = () => js('[...document.querySelectorAll("#commentTray .pv-c-row")].map(row => (row.classList.contains("ink") ? "ink " : "") + (row.innerText + [...row.querySelectorAll("textarea, input")].map(el => el.value).join("")).trim())');
/** 別窓のページでコメントと書き込みをし、主の画面の束から送る */
async function commentInWindow(label) {
  const page = await waitFor(() => filePage(`${label}-report.html`), `${label}: file page`);
  const on = code => page.executeJavaScript(code, true);
  const tool = async (key, name) => {
    await waitFor(() => on(`document.querySelector('.pv-tools button[aria-label="${name}"]')?.disabled === false`), `${label}: ${name} enabled`);
    await waitFor(() => on(`(() => { const stage = document.querySelector('.pv-stage'), button = document.querySelector('.pv-tools button[aria-label="${name}"]'); if (button.getAttribute('aria-pressed') === 'true') return true; stage.focus(); stage.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true })); return false; })()`), `${label}: ${name} chosen`);
  };
  // 窓は人の画面に出していないので、OS の入力でなくページの中の事件で押す
  const drag = points => on(`(() => { const stage = document.querySelector('.pv-stage'), box = stage.getBoundingClientRect(), points = ${JSON.stringify(points)};
    const target = document.elementFromPoint(box.x + points[0][0], box.y + points[0][1]) ?? stage;
    const fire = (type, [x, y]) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: box.x + x, clientY: box.y + y }));
    fire('pointerdown', points[0]); for (const point of points.slice(1)) fire('pointermove', point); fire('pointerup', points.at(-1)); })()`);
  await waitFor(() => on(`Boolean(document.querySelector('.pv-world.ready'))`), `${label}: page laid out`);
  await tool('c', 'コメント');
  await drag([[120, 70]]);
  await waitFor(() => on(`(() => { const field = document.querySelector('.pv-cnote input'); if (!field) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, 'ここを直す'); field.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`), `${label}: comment field`);
  await waitFor(async () => (await trayRows()).some(row => row.includes('ここを直す')), `${label}: comment in the tray`);
  assert(true, `${label}: 別窓で付けたコメントが、主の画面の束に入る`);
  await tool('r', '四角');
  await drag([[60, 60], [140, 90], [220, 110]]);
  await waitFor(async () => (await trayRows()).length === 2, `${label}: ink in the tray`);
  assert((await trayRows()).filter(row => row.startsWith('ink')).length === 1, `${label}: 別窓の書き込みも、主の画面の束に入る`);
  await shot(`17-comment-${label}`);
  await js(`(() => { const box = document.querySelector('#prompt'); box.focus(); document.execCommand('insertText', false, '直してください'); })()`);
  await click('#send');
  await waitFor(async () => (await trayRows()).length === 0, `${label}: tray cleared`);
  const sent = await waitFor(() => js(`(() => { const text = document.querySelector('#log').innerText, at = text.lastIndexOf('直してください'); return at >= 0 && { comment: text.slice(at - 400).includes('ここを直す') }; })()`), `${label}: sent`);
  assert(sent.comment, `${label}: 送った文に、別窓のコメントが入る`);
  await waitFor(async () => (await on(`document.querySelector('.pv-clist-btn .n')?.innerText ?? ''`)) === '', `${label}: page cleared`);
  assert(true, `${label}: 送ると、別窓のページの束も空になる`);
  // 印を焼き込んだ画像は別窓のページが作る（主の画面が頼み、PNG の中身がページから戻る）
  await waitFor(() => js(`[...document.querySelectorAll('#log img')].some(image => image.alt.startsWith('${label}-report') && image.naturalWidth > 100)`), `${label}: marked picture in the sent message`);
  assert(true, `${label}: 書き込みを焼き込んだ画像が、送った発言に付く`);
}
/** 出していない窓の view は 1 枚も描かれず、ページの大きさ合わせが進まない。画面の写しを取り続けて描かせる */
async function paintHidden(contents) {
  contents.setBackgroundThrottling(true); contents.setBackgroundThrottling(false);   // 出ている扱いに入れ直す（読み込みで戻っている）
  contents.debugger.attach('1.3');
  contents.debugger.on('message', (_event, method, params) => { if (method === 'Page.screencastFrame') contents.debugger.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {}); });
  await contents.debugger.sendCommand('Page.enable');
  await contents.debugger.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 10 });
}
/** 窓でそのタブを選び、⋮ の「右パネルに入れる」を押す */
async function intoPanel(tab, find, text) {
  const win = await waitFor(async () => { for (const w of BrowserWindow.getAllWindows()) if (isPreview(w) && (await w.webContents.executeJavaScript('[...document.querySelectorAll("[role=tab]")].map(e => e.textContent)')).includes(tab)) return w; return null; }, `${tab} in a window`);
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('[role=tab]')].find(e => e.textContent === ${JSON.stringify(tab)}).click(); document.querySelector('.pw-tools button:last-child').click();`, true);
  await waitFor(() => win.webContents.executeJavaScript(`(() => { const item = [...document.querySelectorAll('button, [role=menuitem]')].find(e => e.textContent.includes('右パネルに入れる')); item?.click(); return Boolean(item); })()`, true), `${tab}: menu`);
  await waitFor(async () => {
    if (!await js(`[...document.querySelectorAll('.bu-tab')].some(e => e.textContent.includes(${JSON.stringify(tab)}))`)) return false;
    for (const frame of main.webContents.mainFrame.framesInSubtree) if (frame.url.includes(find) && (await frame.executeJavaScript('document.body?.innerText ?? ""').catch(() => '')).includes(text)) return true;
    return false;
  }, `${tab} in the panel`);
}

async function run() {
  await app.whenReady();
  await waitFor(() => { main = BrowserWindow.getAllWindows().find(win => /^http:\/\/127\.0\.0\.1:/.test(win.webContents.getURL()) && !/preview-window/.test(win.webContents.getURL())); return main; }, 'main window');
  main.setContentSize(1280, 800);
  await waitFor(() => js('Boolean(document.querySelector("#prompt")?.getClientRects().length)'), 'composer');
  const localOrigin = new URL(main.webContents.getURL()).origin;

  // 手元の会話は親（host-page-window.mjs）が作る。サーバーへの資格は、窓の Cookie から渡す
  const [cookie] = await main.webContents.session.cookies.get({ url: localOrigin, name: 'pleiad_token' });
  say({ server: { port: Number(new URL(localOrigin).port), token: cookie.value } });
  input.near = await waitFor(() => fs.existsSync(input.nearFile) && JSON.parse(fs.readFileSync(input.nearFile, 'utf8')), 'local conversations', 60_000);
  const paired = await js(`window.plyDesktop.hosts.pair(${JSON.stringify(input.payload)})`);
  assert(paired.ok === true, '別ホストを中継ごしに登録した');
  const hostId = paired.host.hostId;
  // 登録を済ませた端末で起動したときと同じ画面から始める（ログイン前に出た「使えるエージェントがありません」の案内も残さない）
  main.webContents.reload();
  await waitFor(() => !main.webContents.isLoading() && js(`Boolean(document.querySelector('.row[data-session="${input.near.sessionId}"]')) && !document.querySelector('dialog[open]')`), 'local conversation rows');
  const connected = await waitFor(async () => { const listed = await js('window.plyDesktop.hosts.list({})'); return (listed.hosts ?? listed).find(row => row.hostId === hostId && row.state === 'connected'); }, 'host connected').catch(() => null);
  if (!connected) say({ note: 'host is opened by its conversation row' });

  const row = id => `.row[data-session="${id}"], [data-remote-session="${id}"]`;
  for (const [name, host, otherLabel] of [['near', input.near, 'far'], ['far', input.far, 'near']]) {
    await click(row(host.sessionId));
    await waitFor(() => js(`Boolean(document.querySelector('#log a[data-file-path*="${host.label}-report.html"]'))`), `${name} history`);
    // HTML のパス
    await click(`#log a[data-file-path*="${host.label}-report.html"]`);
    const html = await waitFor(() => pageWith(`REPORT ${host.label}`), `${name}: HTML in a window`);
    assert(true, `${name}: HTML のパスを押すと、別窓にそのホストの HTML が読み込まれる`);
    await shot(`15-html-${name}`);
    const top = html.contents.mainFrame.url;
    if (name === 'far') {
      assert(new URL(top).origin !== localOrigin && new URL(top).pathname === `/_pleiad/s/${host.sessionId}/file`, 'far: 別窓のページは、そのホストの接続の口から読む');
      assert(html.contents.session === session.fromPartition(`persist:remote-${hostId}`), 'far: そのホスト専用の partition で読む');
      const exposed = await html.contents.executeJavaScript('[typeof window.plyDesktop, typeof window.pleiadDesktop, typeof window.pleiadPage].join()');
      assert(exposed === 'undefined,undefined,function', 'far: 主の窓の口は渡らず、ページの頼みの口だけがある');
      const reach = await html.contents.executeJavaScript(`fetch(${JSON.stringify(localOrigin)} + '/file-preview?path=x', { credentials: 'include' }).then(r => r.type + r.status, () => 'refused')`);
      assert(reach === 'refused', 'far: 手元のホストの中身は読めない');
      await html.contents.executeJavaScript(`location.href = ${JSON.stringify(localOrigin + '/')}`).catch(() => {});
      await sleep(500);
      assert(html.contents.getURL() === top, 'far: 手元の origin へは移れない');
      assert(!BrowserWindow.getAllWindows().some(win => win !== main && !isPreview(win) && win.webContents.getURL().startsWith(new URL(top).origin)), 'far: ホストのページをプレビュー以外の窓に出さない');
    }
    if (name === 'far') await paintHidden(html.contents);
    await commentInWindow(name);
    // 提示カード
    await js(`document.querySelector('#log .present .present-hover-tools:not(.visualize-tools) button')?.click()`);
    await waitFor(() => pageWith(`CARD ${host.label}`), `${name}: card in a window`);
    assert(true, `${name}: 提示カードを開くと、別窓に出る`);
    // 画像
    await waitFor(() => js(`(() => { const image = document.querySelector('#log img[data-file-path*="${host.label}-photo.png"]'); image?.click(); return Boolean(image); })()`), `${name}: image in the history`);
    await waitFor(() => tabsOf().some(url => url.includes('/file?') && url.includes(`${host.label}-photo.png`)), `${name}: image in a window`);
    assert(!(await js('Boolean(document.querySelector("dialog[open]"))')), `${name}: 画像を押すと、画面内の拡大ではなく別窓に出る`);
    // 可視化: 会話の中の枠（主の窓の iframe）と、別窓の元の HTML・保存した版
    const inline = await waitFor(async () => {
      for (const frame of main.webContents.mainFrame.framesInSubtree) if (frame !== main.webContents.mainFrame) {
        const read = await frame.executeJavaScript('[document.body?.innerText ?? "", document.querySelector("img[src$=\\".png\\"]")?.naturalWidth ?? 0, typeof window.plyDesktop]').catch(() => null);
        if (read?.[0].includes(`CHART ${host.label}`) && read[1] > 0) return read;
      }
      return null;
    }, `${name}: visualization in the conversation`);
    assert(inline[2] === 'undefined', `${name}: 会話の中の可視化に、そのホストの束が画像ごと出る（主の窓の口は渡らない）`);
    await click('#log .visualize-open');
    await waitFor(() => pageWith(`CHART ${host.label}`), `${name}: visualization in a window`);
    assert(true, `${name}: 可視化を別窓で開く`);
    await click('#log .visualize-menu');
    const saved = await waitFor(() => js(`(() => { const item = [...document.querySelectorAll('[role=menuitem], .menu button')].find(e => e.textContent.includes('会話に保存した版')); item?.click(); return Boolean(item); })()`), `${name}: saved item`);
    assert(saved, `${name}: 可視化のメニューに、保存した版がある`);
    const viz = await waitFor(async () => { for (const contents of webContents.getAllWebContents()) for (const frame of contents === main.webContents ? [] : contents.mainFrame.framesInSubtree) {
      if (/\/viz\/[0-9a-f]{64}\//.test(frame.url) && frame.url.includes(`${host.label}-chart.html`)) { const image = await frame.executeJavaScript('document.querySelector("img[src$=\\".png\\"]")?.naturalWidth ?? 0').catch(() => 0); if (image > 0) return frame; } } return null; }, `${name}: saved version`);
    assert((await viz.executeJavaScript('document.body.innerText')).includes(`CHART ${host.label}`), `${name}: 保存した版が別窓に出て、中の画像も読める`);
    if (name === 'far') {
      const win = BrowserWindow.getAllWindows().find(w => isPreview(w) && w.contentView.children.length);
      const shown = win.contentView.children.filter(view => view.getVisible()), { width, height } = win.getContentBounds(), bounds = shown[0]?.getBounds();
      const selected = await win.webContents.executeJavaScript('[...document.querySelectorAll("[role=tab][aria-selected=true]")].map(tab => tab.textContent)');
      assert(shown.length === 1 && shown[0].webContents.getURL() === viz.url && selected.length === 1 && selected[0] === 'far-chart.html', 'far: 選んだタブのページだけが窓に出ている');
      assert(bounds.y > 0 && bounds.width === width && bounds.y + bounds.height === height, 'far: ページはタブの列の下いっぱいに置かれる');
    }
    await shot(`19-saved-${name}`);
    await intoPanel(`${name}-photo.png`, `${name}-photo.png`, '');
    assert(true, `${name}: 窓の「右パネルに入れる」で、画像のタブが右パネルへ移る`);
    await intoPanel(`${name}-chart.html`, '/viz/', `CHART ${name}`);
    assert(true, `${name}: 窓の「右パネルに入れる」で、可視化のタブが右パネルへ移る`);
    await shot(`17-panel-${name}`);
  }

  // 登録を外すと、そのホストのタブだけ閉じる
  const farOpen = () => webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.session === session.fromPartition(`persist:remote-${hostId}`)).length;
  assert(farOpen() > 0, '別ホストのタブが開いている');
  assert((await js(`window.plyDesktop.hosts.remove(${JSON.stringify(hostId)}, 'own')`)).ok === true, '別ホストの登録を外した');
  await waitFor(() => farOpen() === 0, 'tabs of the removed host are closed');
  assert(Boolean(await pageWith('REPORT near')), '登録を外したホストのタブだけが閉じ、手元のタブは残る');
  const refused = await js(`window.plyDesktop.previewWindows.open({ tabs: [{ url: '/_pleiad/s/${input.far.sessionId}/file?path=x', title: 'x', sessionId: '${input.far.sessionId}', hostId: '${hostId}' }] })`);
  assert(refused === null, '登録を外した後は、古い情報で開けない');
}

const timer = setTimeout(() => { say({ error: 'timed out' }); app.exit(1); }, 170_000); // wait: 親より先に自分で終わる
run().then(() => { clearTimeout(timer); say({ done: true }); app.exit(0); }, async error => {
  say({ error: error.message });
  await shot('failed').catch(() => {});
  if (main) say({ urls: webContents.getAllWebContents().map(contents => contents.getURL().replace(/token=[\w-]+/, 'token=…')), log: await js('[...document.querySelectorAll("#log img, #log .file-link")].map(e => e.outerHTML.slice(0, 260))').catch(() => null) });
  app.exit(1);
});
