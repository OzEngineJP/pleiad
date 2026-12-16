import assert from 'node:assert/strict';
import { windowTab, popupUrl, PREVIEW_CHANNEL } from '../../web/panel-windows.mjs';

export const name = 'panel-windows';
export const title = '右パネルと窓: 窓へ渡せるタブの選別・popup の URL';
export default async function(t) {
  const label = tab => tab.title;
  // 端末内のページだけ窓へ渡せる。映像（chromeId）・リモートでない・URL なしは渡せない
  assert.deepEqual(windowTab({ local: true, url: '/files/a.html', title: 'A', sessionId: 's1' }, label), { url: '/files/a.html', title: 'A', sessionId: 's1' });
  assert.equal(windowTab({ local: true, url: '/x', title: '' }, label).sessionId, null);
  assert.equal(windowTab({ local: true, url: '/x', chromeId: 'c', title: 'x' }, label), null, '映像のタブは持ち出せない');
  assert.equal(windowTab({ local: false, url: '/x', title: 'x' }, label), null);
  assert.equal(windowTab({ local: true, url: '', title: 'x' }, label), null);
  assert.equal(windowTab(null, label), null);
  t.ok('窓へ渡せるタブを選ぶ', true);

  // popup の URL: タブは query の JSON で、窓は 1 枚
  const tabs = [{ url: '/files/a.html', title: '日本語 & "引用"', sessionId: null }];
  const href = popupUrl(tabs, 'http://127.0.0.1:9999');
  const url = new URL(href);
  assert.equal(url.pathname, '/preview-window.html');
  assert.deepEqual(JSON.parse(url.searchParams.get('tabs')), tabs, 'JSON のまま往復する');
  assert.equal(PREVIEW_CHANNEL, 'pleiad.preview');
  t.ok('popup の URL にタブを載せて読み戻せる', true);
}
