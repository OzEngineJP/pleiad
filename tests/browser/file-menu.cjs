// node tests/run-browser.mjs file-menu.mjs
async () => {
  const check = (value, message) => { if (!value) throw Error(message); };
  const state = window.__b3, preview = state.preview;
  const rows = () => [...document.querySelectorAll('.pop.menu > button .lbl')].map(el => el.textContent);
  const expected = ['エクスプローラーで表示', '既定のアプリで開く', 'パスをコピー', '相対パスをコピー', '保存', '会話で使う'];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const menuBox = () => document.querySelector('.pop.menu');
  const menuTitle = () => document.querySelector('.pop .head')?.textContent ?? '';
  const menuPosition = () => {
    const box = menuBox();
    if (!box) return '';
    const r = box.getBoundingClientRect();
    return `${Math.round(r.left)},${Math.round(r.top)}`;
  };
  const target = { path:'D:/work/docs/file-preview.md', kind:'file', defaultAppAllowed:true };
  await preview.menu(320, 100, target);
  check(JSON.stringify(rows()) === JSON.stringify(expected), 'conversation file menu');
  check(document.querySelector('.pop .head').textContent === target.path, 'menu title is path');
  for (const entry of ['tab-more', 'tab-contextmenu', 'directory-row']) {
    state.menu.close();
    if (entry === 'directory-row') await preview.menu(320, 100, target);
    else state.menu.open(320, 100, preview.tabMenu({ page:target }), target.path);
    check(JSON.stringify(rows()) === JSON.stringify(expected), entry + ' same order');
  }
  const calls = state.calls.length;
  state.host = false;
  // Even a previously displayed host menu must recheck the screen before executing.
  document.querySelector('.pop.menu > button').click();
  check(state.calls.length === calls, 'stale host menu cannot open external app remotely');
  await preview.menu(320, 100, target);
  check(!rows().some(label => /エクスプローラー|既定の/.test(label)), 'remote menu hides host actions');
  state.host = true;
  await preview.menu(320, 100, { path:'D:/work/docs', kind:'directory' });
  check(rows()[0] === 'エクスプローラーで開く' && !rows().includes('保存'), 'folder label and no save');
  await preview.menu(320, 100, { path:'D:/work/run.ps1' });
  check(!rows().includes('既定のアプリで開く'), 'script extension not allowed');
  await preview.menu(320, 100, target);
  state.menu.close();

  // resolvePath の返事を待たずに開く。返事が来ても、開いたときの項目・題・位置のまま
  state.pendingResolve = true;
  const delayed = preview.menu(320, 100, { path:'D:/work/docs/file-preview.md' });
  await sleep(30);
  check(JSON.stringify(rows()) === JSON.stringify(expected), 'menu opens before resolvePath answers');
  const stableRows = JSON.stringify(rows()), stableTitle = menuTitle(), stablePosition = menuPosition();
  check(stableTitle === 'D:/work/docs/file-preview.md', 'immediate menu title is the written path');
  state.pendingResolve = false;
  state.finishResolve?.();
  await delayed;
  await sleep(30);
  check(JSON.stringify(rows()) === stableRows, 'resolvePath answer does not change menu rows');
  check(menuTitle() === stableTitle, 'resolvePath answer does not change menu title');
  check(menuPosition() === stablePosition, 'resolvePath answer does not move the menu');
  state.menu.close();

  // 相対パスも、題は開いた瞬間に書かれていた字のまま（サーバーのフルパスへ替えない）
  await preview.menu(320, 100, { path:'sub/file-preview.md' });
  check(menuTitle() === 'sub/file-preview.md', 'relative menu title stays as written');
  state.menu.close();

  // 消えたファイルでもメニューは出す。OS の操作は押したときにサーバーが断り、その理由を知らせる
  state.missingPath = 'D:/work/docs/missing.md';
  await preview.menu(320, 100, { path:state.missingPath });
  check(JSON.stringify(rows()) === JSON.stringify(expected), 'missing file menu opens');
  state.pages = false;   // 試験の DOM クリックは userActivation が無い。ここではページ経路を外して実行へ進める
  document.querySelector('.pop.menu > button').click();
  await sleep(30);
  const toast = document.querySelector('.file-toast');
  check(toast && !toast.hidden && toast.textContent.includes('見つかりません'), 'server refusal is notified');
  state.pages = true;
  state.missingPath = null;
  state.menu.close();

  // 画面の字だけの手がかり: 末尾の区切りはフォルダー。拡張子の無いパスはフォルダーとみなす
  await preview.menu(320, 100, { path:'D:/work/docs/' });
  check(rows()[0] === 'エクスプローラーで開く' && rows().includes('既定のブラウザーで開く') && !rows().includes('保存'), 'trailing separator uses the folder menu');
  state.menu.close();
  await preview.menu(320, 100, { path:'D:/work/LICENSE' });
  check(rows()[0] === 'エクスプローラーで開く' && !rows().includes('保存'), 'extensionless path uses the folder menu');
  state.menu.close();

  // 以前にページで開いて覚えた実体の種類は、拡張子の無いパスの字より先に使う
  state.connected = true;
  await preview.open({ path:'D:/work/LICENSE' }, null, { sessionId:'b3' });
  await sleep(30);
  await preview.menu(320, 100, { path:'D:/work/LICENSE' });
  check(rows()[0] === 'エクスプローラーで表示' && rows().includes('保存'), 'remembered file kind wins over the extensionless guess');
  state.menu.close();

  // 「あなた待ち」の詳細と同じく、会話の本文を body の下の浮く小窓へ描く。スレッドの中と同じメニュー・開き方・会話を使う
  const { paintQuoteBody } = await import('/quote-body.mjs');
  const detail = document.createElement('div');
  detail.className = 'wd pop';
  const detailBody = document.createElement('div');
  detail.append(detailBody);
  document.body.append(detail);
  paintQuoteBody(detailBody, { text:'[popup](D:/work/docs/popup.md)', at:Date.UTC(2026, 0, 2, 3, 4, 5) }, { sessionId:'b3', hostId:'host-a' });
  const popupLink = detailBody.querySelector('[data-file-path]');
  check(popupLink, 'wait detail renders a file link');
  const beforeResolve = state.calls.length;
  popupLink.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:330, clientY:120 }));
  await new Promise(resolve => setTimeout(resolve, 30));
  check(JSON.stringify(rows()) === JSON.stringify(expected), 'wait detail file context menu');
  const popupResolve = state.calls.slice(beforeResolve).find(([name]) => name === 'resolvePath')?.[1];
  check(popupResolve?.sessionId === 'b3' && popupResolve?.hostId === 'host-a' && popupResolve?.at === '2026-01-02T03:04:05.000Z',
    'wait detail menu keeps the original conversation, host, and message time');
  state.menu.close();
  state.connected = true;
  const beforeOpen = state.calls.filter(([name]) => name === 'openTab').length;
  popupLink.click();
  await new Promise(resolve => setTimeout(resolve, 30));
  const opened = state.calls.filter(([name]) => name === 'openTab').slice(beforeOpen);
  check(opened.some(([, args]) => args.sessionId === 'b3' && args.path === 'D:/work/docs/popup.md'), 'wait detail file left click opens the original conversation file');
  detail.remove();

  // 引用元にホスト・時刻が無いときは、今の画面のホスト・時刻で埋めない。resolvePath は hostId なしで sessionId から持ち主のホストを決める
  const noHostDetail = document.createElement('div');
  const noHostBody = document.createElement('div');
  noHostDetail.append(noHostBody);
  document.body.append(noHostDetail);
  paintQuoteBody(noHostBody, { text:'[popup2](D:/work/docs/popup2.md)' }, { sessionId:'b3' });
  const noHostLink = noHostBody.querySelector('[data-file-path]');
  check(noHostLink, 'wait detail without host and time renders a file link');
  const beforeNoHost = state.calls.length;
  noHostLink.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:330, clientY:120 }));
  await new Promise(resolve => setTimeout(resolve, 30));
  const noHostResolve = state.calls.slice(beforeNoHost).find(([name]) => name === 'resolvePath')?.[1];
  check(noHostResolve?.sessionId === 'b3' && !('hostId' in noHostResolve) && !('at' in noHostResolve),
    'missing quote host and time are not filled from the visible host');
  state.menu.close();
  noHostDetail.remove();
  return { ok:true, checks:26 };
}
