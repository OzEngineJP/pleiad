import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import { MENU_PATH, menuIcon, searchIcon, wandIcon, moreIcon } from '../../web/icons.mjs';

export const name = 'main-head-icons';
export const title = '会話とチャンネルのメニューとアイコンの読み上げ';

export default async function (t) {
  const dom = await JSDOM.fromFile(fileURLToPath(new URL('../../web/index.html', import.meta.url)));
  const { document } = dom.window;
  try {
    for (const id of ['openSidebar', 'chOpenSidebar']) {
      const button = document.getElementById(id);
      t.ok(id + ' は共通のメニュー', button.matches('.side-opener') && button.querySelector('svg path').getAttribute('d') === MENU_PATH);
      t.ok(id + ' の件数を翻訳で上書きしない', !button.hasAttribute('data-i18n-aria-label'));
    }
    for (const icon of [menuIcon, searchIcon, wandIcon, moreIcon]) {
      const node = document.createElement('div');
      node.innerHTML = icon;
      t.ok('絵は読み上げない', node.querySelector('svg').getAttribute('aria-hidden') === 'true');
    }
  } finally { dom.window.close(); }
}
