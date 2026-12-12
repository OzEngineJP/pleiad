// 本体の読み直しでは opener の WindowProxy は残り、文書だけが替わる。
let owner;
function connect() {
  if (!window.opener || window.opener.closed) return;
  try {
    if (owner === window.opener.document || !window.opener.attachSidePanel) return;
    window.opener.attachSidePanel(window);
    owner = window.opener.document;
  } catch { /* サーバーの切替中は一時的に origin が違う */ }
}
connect();
const timer = setInterval(connect, 500);
window.addEventListener('pagehide', () => clearInterval(timer));
