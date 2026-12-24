// 手元 1 台の画面はホストの行を省くので、行を確かめる画面試験は 2 台目が要る。
// 試験のサーバーはほかの PC とつながれないので、画面に届く running にだけ、つないでいる PC を 1 台足す。
// 接続前に登録し、goto・reload の後に返された関数で最初の置き換えを待つ。
export async function routeSecondHost(page) {
  const added = Promise.withResolvers();
  await page.routeWebSocket(url => url.pathname === '/ws', browserSocket => {
    const serverSocket = browserSocket.connectToServer();
    serverSocket.onMessage(raw => {
      const next = typeof raw === 'string'
        ? raw.replace('"remoteHosts":{}', '"remoteHosts":{"hostsecondforscreentests":{"name":"2台目の PC","online":true}}')
        : raw;
      browserSocket.send(next);
      if (next !== raw) added.resolve();
    });
  });
  return async function waitForSecondHost() {
    const timer = setTimeout(() => added.reject(new Error('running の "remoteHosts":{} を一度も置き換えられず、試験用の 2 台目を追加できませんでした')), 8000);
    try { await added.promise; } finally { clearTimeout(timer); }
  };
}
