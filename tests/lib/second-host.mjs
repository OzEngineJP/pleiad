// 手元 1 台の画面はホストの行を省くので、行を確かめる画面試験は 2 台目が要る。
// 試験のサーバーはほかの PC とつながれないので、画面に届く running にだけ、つないでいる PC を 1 台足す。
// 接続を張る前（goto・reload の前）に呼ぶ。
export function routeSecondHost(page) {
  return page.routeWebSocket(url => url.pathname === '/ws', browserSocket => {
    const serverSocket = browserSocket.connectToServer();
    serverSocket.onMessage(raw => browserSocket.send(typeof raw === 'string'
      ? raw.replace('"remoteHosts":{}', '"remoteHosts":{"hostsecondforscreentests":{"name":"2台目の PC","online":true}}')
      : raw));
  });
}
