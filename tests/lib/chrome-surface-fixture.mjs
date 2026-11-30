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
  const skeleton = part('div', 'skeleton', screen);
  const veil = part('div', 'veil', screen);
  const veilText = part('span', 'veil-text', veil, false);
  const here = part('button', 'veil-here', veil);
  here.onclick = onOperate;
  const lag = part('div', 'lag', screen), stale = part('div', 'stale', screen), empty = part('div', 'empty', root);
  return { update(model) {
    screen.hidden = model.noWindow && !model.localPage;
    screen.classList.toggle('ended', model.ended);
    screen.toggleAttribute('data-pinned', model.pinned);
    if (model.localPage) screen.removeAttribute('role');
    else screen.setAttribute('role', 'img');
    screen.tabIndex = model.localPage ? -1 : 0;
    empty.hidden = !model.noWindow || model.localPage;
    empty.textContent = translate('browser.chromeWindow.none');
    veil.hidden = !model.suspended;
    veilText.textContent = translate(model.canOperateHere ? 'browser.chromeWindow.operatingOnPc' : 'browser.chromeWindow.suspended');
    here.hidden = !model.canOperateHere;
    lag.hidden = !model.lag;
    stale.hidden = !model.stale;
    skeleton.hidden = !model.loading;
  } };
}
