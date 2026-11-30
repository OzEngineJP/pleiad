// Keeps the protocol/geometry tests independent of a browser renderer.
export function mountChromeSurfaceFixture(root, { onOperate, translate }) {
  function part(tag, name, host, hidden = true) {
    const node = document.createElement(tag);
    node.className = 'cp-' + name;
    node.hidden = hidden;
    host.append(node);
    return node;
  }
  const screen = part('div', 'screen', root, false);
  screen.setAttribute('role', 'img');
  screen.tabIndex = 0;
  screen.setAttribute('aria-label', translate('browser.chromeWindow.screenUnified'));
  part('img', 'frame', screen, false);
  part('img', 'ghost', screen, false);
  part('div', 'skeleton', screen);
  const veil = part('div', 'veil', screen);
  part('span', 'veil-text', veil, false);
  part('button', 'veil-here', veil).onclick = onOperate;
  part('div', 'lag', screen);
  part('div', 'stale', screen);
  part('div', 'empty', root);
}
