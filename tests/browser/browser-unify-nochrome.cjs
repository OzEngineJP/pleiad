// Use an isolated document on the worktree server's origin to load the real modules.
async page => {
  const fixture = new URL('/__browser-unify-nochrome', page.url()).href;
  const importMap = await page.locator('script[type="importmap"]').evaluate(node => node.outerHTML);
  const errors = [];
  const onError = error => errors.push(error.message);
  const serve = route => route.fulfill({ contentType: 'text/html', body:
    `<!doctype html><meta charset="utf-8">${importMap}<aside id="sidebar"></aside><main><div id="log"></div></main>` });
  page.on('pageerror', onError);
  await page.route(fixture, serve);
  try {
    await page.goto(fixture);
    const result = await page.evaluate(async () => {
      const check = (value, message) => { if (!value) throw Error(message); };
      const { setupFilePreview } = await import('/file-preview.mjs');
      const { createFileTreePresentation, createMenuPresentation, createSideToolOperations, createThreadPresentation, mountFilePreviewPane, mountFilePreviewState } = await import('/generated/react.mjs');
      const { renderMarkdown, renderToolCall } = await import('/render.mjs');
      const { userBodyHtml } = await import('/user-message.mjs');
      const { configureIsolatedOrigin, loadVisualizationFrame } = await import('/visualize-frame.mjs');
      // 会話のリンクの click を受ける口。画面では client.mjs が（link-menu.mjs を通して）読み込む
      await import('/link-open.mjs');
      document.documentElement.classList.add('side-closed');
      const log = document.querySelector('#log');
      log.innerHTML = renderMarkdown('[ファイル](D:/work/docs/file-preview.md) · [Web](https://example.test/)');
      log.insertAdjacentHTML('beforeend', userBodyHtml('[添付] D:/work/report.html', [{ kind:'file', path:'D:/work/report.html', caption:'report.html' }]).html);
      const projectTool = createThreadPresentation(log);
      log.append(renderToolCall('Read', { file_path:'D:/work/docs/file-preview.md' }, { projectTool }));
      const state = window.__b3 = { host:true, connected:false, calls:[], tabs:[], sessionId:'b3' };
      const menu = createMenuPresentation();
      const cmd = async (name, args) => {
        state.calls.push([name, args]);
        if (state.pendingResolve) await new Promise(resolve => { state.finishResolve = resolve; });
        if (state.missingPath && args?.path === state.missingPath && ['resolvePath', 'revealPath', 'openPath', 'openDefault'].includes(name)) {
          throw Object.assign(new Error('ファイルが見つかりません'), { code:'not-found' });
        }
        const path = /^[a-z]:[\\/]/i.test(args.path) ? args.path : `D:/work/${args.path.replace(/^\.\//, '')}`;
        return { path, cwd:'D:/work', kind:state.resolveKind ?? (args.path.endsWith('/docs') ? 'directory' : 'file'), defaultAppAllowed:state.resolveDefaultApp ?? args.path.endsWith('.md') };
      };
      const mountVisualization = (host, props) => {
        const frame = document.createElement('iframe');
        frame.className = 'visualize-frame visualize-fill';
        host.replaceChildren(frame);
        const update = ({ content, bundle }) => loadVisualizationFrame(frame, content, { bundle });
        update(props);
        return { update, dispose: () => frame.remove() };
      };
      const preview = setupFilePreview({ mountVisualization, createFileTreePresentation, mountPane:mountFilePreviewPane, mountPreviewState:mountFilePreviewState, getContext:() => ({ sessionId:state.sessionId, hostId:'host-current', at:'2025-12-31T00:00:00.000Z' }), fileOperations: createSideToolOperations({ request: cmd }).files, useFile:() => {}, osActions:() => state.host,
        showMenu:(...args) => menu.open(...args) });
      preview.configureBrowserUnify({ pageOpen:args => cmd('pageOpen', args), resolvePath:args => cmd('resolvePath', args),
        caps:() => ({ pages:state.pages === false ? 0 : 8124 }), connected:() => state.connected, tabs:() => state.tabs,
        openTab:args => { state.calls.push(['openTab', args]); if (args.path) state.tabs.push({ id:'tab'+state.tabs.length, local:true, page:{path:args.path} }); },
        focusTab:tab => state.calls.push(['focus', tab]), flashTab:tab => state.calls.push(['flash', tab]) });
      state.preview = preview; state.menu = menu;
      const tick = () => new Promise(resolve => setTimeout(resolve, 30));
      const link = log.querySelector('[data-file-path]');
      link.click(); await tick();
      check(state.tabs.length === 1 && state.tabs[0].page.path.endsWith('file-preview.md'), 'file opens a page tab without Chrome');
      const attachment = log.querySelector('.msg-att-file');
      check(attachment, 'attachment renderer emits a file badge'); attachment.click(); await tick();
      check(state.tabs.length === 2 && state.tabs[1].page.path.endsWith('report.html'), 'attachment opens a second page tab');
      log.querySelector('.tc-file').click(); await tick();
      check(!state.calls.some(([name]) => /connect|chromeNavigate/.test(name)), 'no Chrome connection or target request');
      const original = HTMLAnchorElement.prototype.click;
      let external = '';
      HTMLAnchorElement.prototype.click = function() { if (!this.className && this.target === '_blank') external = this.href; else original.call(this); };
      try { log.querySelector('a[target="_blank"]').click(); } finally { HTMLAnchorElement.prototype.click = original; }
      check(external === 'https://example.test/', 'Web link opens outside without chooser');
      state.connected = true;
      link.click(); await tick(); link.click(); await tick();
      check(state.calls.filter(([name]) => name === 'openTab').length === 2, 'canonical file reuses its page tab');
      check(state.calls.some(([name]) => name === 'focus') && state.calls.some(([name]) => name === 'flash'), 'existing tab focused and flashed');
      configureIsolatedOrigin({ port:8125 });
      const bundle = { hash:'a'.repeat(64), entry:'index.html', htmlOnly:true, reason:'legacy' };
      const card = projectTool.present({ kind:'visualization', caption:'グラフ', content:'<p>グラフ</p>', bundle, path:'D:/work/chart.html' }, false); log.append(card);
      check(!card.querySelector('.visualize-widen'), 'no widen action on the visualization card');
      // 「ページで開く」は共通のプレビュー（PC 版の窓。窓の橋が無いここでは同じプレビューのモーダル）。右の欄のページタブへは送らない
      const asked = [];
      document.addEventListener('pleiad-chat-preview', event => asked.push(event.detail));
      const tabsBefore = state.calls.filter(([name]) => name === 'openTab').length;
      card.querySelector('.visualize-open').click(); await tick();
      check(state.calls.filter(([name]) => name === 'openTab').length === tabsBefore, 'open does not send the visualization to a page tab');
      check(asked.length === 1 && asked[0].what === 'visual' && asked[0].bundle?.hash === bundle.hash && asked[0].caption === 'グラフ',
        'without a preview window, open asks the common preview (modal) with the saved bundle');
      check(card.textContent.includes('関連ファイル'), 'HTML-only bundle notice');
      check(!card.querySelector('.visualize-open-browser'), 'one expand action on unified card');
      state.connected = false;
      preview.close(); card.querySelector('.visualize-open').click(); await tick();
      check(asked.length === 2 && !preview.panelOpen('visualization'), 'without Chrome it is the same preview, not the visualization panel');
      const beforePending = state.calls.filter(([name]) => name === 'openTab').length;
      preview.close(); state.pendingResolve = true;
      link.click(); await tick(); state.sessionId = 'other'; preview.sessionChanged('other');
      state.pendingResolve = false; state.finishResolve(); await tick();
      check(state.calls.filter(([name]) => name === 'openTab').length === beforePending, 'late file does not open in another conversation');
      state.sessionId = 'b3'; preview.sessionChanged('b3');
      const pendingMenu = preview.menu(200, 100, { path:'D:/work/docs/file-preview.md' });
      await pendingMenu;
      menu.close(); state.pendingResolve = true;
      const staleMenu = preview.menu(200, 100, { path:'D:/work/docs/file-preview.md' });
      await tick(); state.sessionId = 'other'; preview.sessionChanged('other');
      state.pendingResolve = false; state.finishResolve(); await staleMenu;
      check(!!document.querySelector('.pop.menu'), 'menu opened before resolve stays when the conversation changes');
      menu.close();
      state.sessionId = 'b3'; preview.sessionChanged('b3'); link.click(); await tick();
      return { ok:true, checks:16 };
    });
    if (errors.length) throw Error(errors.join('\n'));
    return result;
  } finally {
    await page.unroute(fixture, serve);
    page.off('pageerror', onError);
  }
}
