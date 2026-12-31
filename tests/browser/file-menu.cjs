// node tests/run-browser.mjs file-menu.mjs
async () => {
  const check = (value, message) => { if (!value) throw Error(message); };
  const state = window.__b3, preview = state.preview;
  const rows = () => [...document.querySelectorAll('.pop.menu > button .lbl')].map(el => el.textContent);
  const expected = ['エクスプローラーで表示', '既定のアプリで開く', 'パスをコピー', '相対パスをコピー', '保存', '会話で使う'];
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
  return { ok:true, checks:15 };
}
