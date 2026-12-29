import assert from 'node:assert/strict';
import { nearbyPage, settingsPageList, settingsPlace } from '../../web/settings-pages.mjs';
import { settingsHits } from '../../web/settings-search.mjs';
import { settingContext, setSettingContext } from '../../web/setting-shows.mjs';

export const name = 'settings-pages';
export const title = '設定のページの一覧: 左の列の並び、道筋が指すページとタブ、開けないページの代わり、検索で当たるもの';

const plus = { connected: true, available: true, operator: false, settings: undefined };
const t9n = key => key;
const list = (settings = [], state = plus) => settingsPageList({ settings, plus: state, t: t9n });
const shown = pages => pages.filter(page => !page.hidden).map(page => page.id);
const contract = (id, extra = {}) => ({ id, group: id.split('-')[0], label: id, contract: true, loadBody: async () => ({}), ...extra });

export default function (t) {
  const fixed = list([{ id: 'access', label: '操作の権限' }, { id: 'links', label: '連携' }]);
  assert.deepEqual([...new Set(fixed.map(page => page.group))], ['app', 'agents', 'account', 'workspace']);
  assert.deepEqual(fixed.filter(page => page.group === 'agents').map(page => page.id), ['connections', 'chat', 'delegation', 'access', 'plugins', 'secrets']);
  assert.equal(new Set(fixed.map(page => page.id)).size, fixed.length);
  t.ok('まとまりの順にページが並び、同じページは 1 つだけ', true);

  assert.ok(!shown(list()).includes('access') && !shown(list()).includes('links'));
  assert.ok(!shown(list([], { ...plus, connected: false })).some(id => id === 'profile' || id === 'workspace'));
  assert.ok(shown(list()).includes('profile'));
  t.ok('中身の無い操作の権限・連携と、ログインしていないときのプロフィール・ワークスペースは出さない', true);

  // 出せるタブが無いページは、ページごと出さない
  const without = list([{ id: 'access', label: '操作の権限', tabVisible: tab => tab === 'browser' }]);
  assert.deepEqual(without.find(page => page.id === 'access').tabs.map(tab => tab.id), ['browser']);
  assert.equal(list([{ id: 'access', label: '操作の権限', tabVisible: () => false }]).find(page => page.id === 'access').hidden, true);
  t.ok('中身の無いタブは出さず、出せるタブが 1 つも無いページは出さない', true);

  // 「組織と共有」のタブは、ワークスペースのページを開けるかで出し入れする。その聞き方が、また全部のページのタブを聞かない
  const linked = [{ id: 'workspace', label: 'ワークスペース' }, { id: 'remote', label: 'リモート接続',
    tabVisible: tab => tab !== 'share' || settingsPlace(['workspace'], settingsPageList({ settings: linked, plus, t: t9n }, 'workspace')).page.hidden === false }];
  assert.deepEqual(list(linked).find(page => page.id === 'remote').tabs.map(tab => tab.id), ['allow', 'hosts', 'share']);
  assert.deepEqual(settingsPageList({ settings: linked, plus, t: t9n }, 'workspace').map(page => page.id), ['workspace']);
  t.ok('1 ページだけを聞くときは、ほかのページのタブを調べない', true);

  // Plus の契約: layout 2 は 1 節 = 1 ページ、付いていない項目は節の行と、全部の節を重ねた 1 つの本文
  const sections = [{ id: 'overview', label: '概要' }, { id: 'billing', label: '料金', tabs: [{ id: 'usage', label: '使用量' }, { id: 'pay', label: '支払い' }] }];
  const paged = list([contract('plus-workspace', { group: 'plus', category: 'workspace', layout: 2, sections }), contract('operator-audit', { group: 'operator' })]);
  assert.deepEqual(paged.filter(page => !page.hidden && page.group === 'workspace').map(page => [page.id, page.title, page.stacked, page.tabs.map(tab => tab.id)]),
    [['plus-workspace/overview', '概要', false, []], ['plus-workspace/billing', '料金', false, ['usage', 'pay']]]);
  assert.ok(!shown(paged).includes('profile') && !shown(paged).includes('workspace'));
  assert.equal(paged.find(page => page.id === 'operator-audit').hidden, false);
  const stacked = list([contract('plus-workspace', { group: 'plus', category: 'workspace', sections })]);
  assert.deepEqual(stacked.filter(page => page.entryId === 'plus-workspace').map(page => [page.label, page.title, page.stacked, page.tabs]),
    [['概要', 'plus-workspace', true, []], ['料金', 'plus-workspace', true, []]]);
  t.ok('契約の節は 1 節 = 1 ページで並び、固定のプロフィール・ワークスペースと入れ替わる。layout の無い項目は今までの本文のまま', true);

  // アカウントの契約は、固定のプロフィール・連携の場所に入る（データの保存先より前）
  const entries = [contract('plus-account', { group: 'plus', category: 'account', layout: 2,
    sections: [{ id: 'profile', label: 'プロフィール' }, { id: 'identity', label: '連携' }] })];
  const accountIds = pages => shown(pages.filter(page => page.group === 'account'));
  const original = settingContext();
  let account;
  try {
    setSettingContext({ screen: 'desktop', host: 'pc' });
    assert.deepEqual(accountIds(list([{ id: 'links', label: '連携' }])), ['profile', 'links', 'remote', 'data']);
    assert.deepEqual(accountIds(list(entries)), ['plus-account/profile', 'plus-account/identity', 'remote', 'data']);
    setSettingContext({ screen: 'browser', host: 'cloud' });
    account = list(entries);
    assert.deepEqual(accountIds(account), ['plus-account/profile', 'plus-account/identity', 'data']);
    assert.deepEqual(accountIds(list([{ id: 'links', label: '連携' }])), ['profile', 'links', 'data']);
  } finally { setSettingContext(original); }
  assert.equal(nearbyPage('profile', account).id, 'plus-account/profile');
  assert.equal(settingsPlace(['plus-account'], account).page.id, 'plus-account/profile');
  assert.equal(shown(account)[0], shown(fixed)[0]);
  t.ok('契約のアカウントの節はプロフィール・連携の位置に入り、契約が無い並びは変わらない', true);

  // 道筋
  const at = (path, pages = fixed) => { const place = settingsPlace(path, pages); return place && [place.page.id, place.tab, place.rest, place.exact, place.path]; };
  assert.deepEqual(at(['connections']), ['connections', 'agents', [], true, ['connections']]);
  assert.deepEqual(at(['connections', 'usage']), ['connections', 'usage', [], true, ['connections', 'usage']]);
  assert.deepEqual(at(['connections', 'agents', 'claude']), ['connections', 'agents', ['claude'], true, ['connections', 'agents', 'claude']]);
  assert.deepEqual(at(['plugins', 'mcp', 'folder', 'D:/work']), ['plugins', 'mcp', ['folder', 'D:/work'], true, ['plugins', 'mcp', 'folder', 'D:/work']]);
  assert.deepEqual(at(['plugins', 'folder', 'D:/work']), ['plugins', 'instructions', ['folder', 'D:/work'], true, ['plugins', 'folder', 'D:/work']]);
  assert.deepEqual(at(['general', 'extra']), ['general', undefined, ['extra'], true, ['general', 'extra']]);
  assert.equal(at(['nothing']), undefined);
  assert.deepEqual(at(['access', 'computer'], without), ['access', 'browser', [], false, ['access', 'browser']]);
  t.ok('道筋からページ・タブ・残りを読む。タブを名指ししていなければ先頭、出せないタブなら先頭へ直す', true);
  assert.deepEqual(at(['plus-workspace'], paged), ['plus-workspace/overview', undefined, [], true, ['plus-workspace']]);
  assert.deepEqual(at(['plus-workspace', 'billing', 'pay'], paged), ['plus-workspace/billing', 'pay', [], true, ['plus-workspace', 'billing', 'pay']]);
  assert.deepEqual(at(['plus-workspace', 'usage'], paged), ['plus-workspace/billing', 'usage', [], true, ['plus-workspace', 'billing', 'usage']]);
  assert.deepEqual(at(['plus-workspace', 'admin'], paged), ['plus-workspace/overview', undefined, [], true, ['plus-workspace', 'overview']]);
  assert.deepEqual(at(['plus-workspace', 'none'], paged), ['plus-workspace/overview', undefined, [], false, ['plus-workspace', 'overview']]);
  t.ok('契約の節・タブの道筋も同じに読み、前の節（使用量・管理）は今の節・タブを開く', true);

  assert.equal(nearbyPage('access', list()).id, 'connections');
  assert.equal(nearbyPage('workspace', list([], { ...plus, connected: false })).id, 'general');
  assert.equal(nearbyPage('unknown', list()).id, 'general');
  t.ok('開けないページの代わりは、同じまとまりの先頭。無ければ最初のページ', true);

  // 検索
  const words = { 'settings.searchWords.usage': '残り 上限', 'settings.searchWords.connections': 'エージェント' };
  const index = [{ at: 'connections/usage', label: '残量の表示' }, { at: 'chat', label: '自動の圧縮', item: 'autoCompact' }, { at: 'plugins', label: '共通の欄' }];
  const hits = (term, pages = fixed, options = {}) => settingsHits({ term, pages, t: key => words[key] ?? (key.startsWith('settings.searchWords.') ? '' : key),
    shows: () => true, groupLabel: group => group, index, ...options }).map(hit => [hit.label, hit.where, hit.path.join('/'), hit.field]);
  assert.deepEqual(hits('残量'), [['残量の表示', 'settings.nav.connections › settings.tab.usage', 'connections/usage', '残量の表示']]);
  assert.deepEqual(hits('共通'), [['共通の欄', 'settings.nav.plugins', 'plugins', '共通の欄']]);
  assert.deepEqual(hits('上限'), [['settings.tab.usage', 'settings.nav.connections', 'connections/usage', undefined]]);
  assert.deepEqual(hits('エージェント'), [['settings.nav.connections', 'agents', 'connections', undefined]]);
  assert.deepEqual(hits('自動の圧縮', fixed, { shows: item => item !== 'autoCompact' }), []);
  t.ok('ページ・タブ・欄の名前と、前の名前で当たり、開く道筋と場所の名前を返す。出さない欄は当たらない', true);
  assert.deepEqual(hits('操作の権限', list()), []);
  assert.deepEqual(hits('連携', account), [['連携', 'account', 'plus-account/identity', undefined]]);
  const billing = list([contract('plus-workspace', { group: 'plus', category: 'workspace', layout: 2, sections,
    fields: [{ label: '請求先のメール', section: 'billing', tab: 'pay', words: '領収書' }, { label: '名前', section: 'overview' }] })]);
  assert.deepEqual(hits('領収書', billing), [['請求先のメール', '料金 › 支払い', 'plus-workspace/billing/pay', '請求先のメール']]);
  assert.deepEqual(hits('名前', billing), [['名前', '概要', 'plus-workspace/overview', '名前']]);
  t.ok('出していないページは当たらず、契約の欄は節・タブの場所で当たる', true);
}
