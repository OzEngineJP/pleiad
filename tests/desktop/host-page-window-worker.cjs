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
  win.webContents.setBackgroundThrottling(false);
});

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
      assert(!BrowserWindow.getAllWindows().some(win => win !== main && !isPreview(win) && win.webContents.getURL().startsWith(new URL(top).origin)), 'far: リモートの窓は開いていない');
    }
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
