// Plus のブラウザーの最初の画面（web/plus-first-screen.mjs）。既定はクラウドのホストの会話の画面。前回 Pages で閉じた人には Pages
import { createFirstScreen } from '../../web/plus-first-screen.mjs';
import { fakeStorage } from '../lib/window-env.mjs';

export const name = 'plus-first-screen';
export const title = 'Plus のブラウザーの最初の画面（既定は会話・前回 Pages で閉じた人は Pages・?page= が先・設定は覚えない）';

export default async function (t) {
  const storage = fakeStorage();
  const first = createFirstScreen({ storage });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  t.ok('何も覚えていない: クラウドのホストの会話の画面（Pages ではない）', same(first.route(), { area: 'chats', path: [] }));
  t.ok('?page= があれば、いつもその Pages が先', same(first.route({ page: 'notes' }), { area: 'pages', path: ['notes'] }));
  t.ok('?page= と ?view= は、そのまま Pages の住所になる', same(first.route({ page: 'notes', view: 'board' }), { area: 'pages', path: ['notes', 'board'] }));
  t.ok('?view= だけでは Pages にしない', same(first.route({ view: 'board' }), { area: 'chats', path: [] }));

  first.remember({ area: 'pages', path: ['notes'] });
  t.ok('Pages を開いて閉じた人には Pages（住所は覚えない。ページの一覧）', same(first.route(), { area: 'pages', path: [] }));
  t.ok('その人でも ?page= が先', same(first.route({ page: 'other' }), { area: 'pages', path: ['other'] }));
  t.ok('覚えた画面は、読み込み直しても（別の部品を作っても）残る', same(createFirstScreen({ storage }).route(), { area: 'pages', path: [] }));

  first.remember({ area: 'settings', path: ['remote'] });
  t.ok('設定は覚えない（Pages のまま）', same(first.route(), { area: 'pages', path: [] }));
  first.remember({ area: 'chats', path: [] });
  t.ok('会話に戻ったら、次は会話から', same(first.route(), { area: 'chats', path: [] }));
  first.remember({ area: 'pages', path: [] });
  first.remember({ area: 'channels', path: ['general'] });
  t.ok('Channels は会話の側として覚える（土台の画面）', same(first.route(), { area: 'chats', path: [] }));
  first.remember(null);
  first.remember({});
  t.ok('壊れた住所は無視する', same(first.route(), { area: 'chats', path: [] }));

  const broken = createFirstScreen({ storage: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } } });
  broken.remember({ area: 'pages' });
  t.ok('保存できない（プライベートの窓）ときも止まらず、会話から始める', same(broken.route(), { area: 'chats', path: [] }));
  t.ok('保存先が無くても動く', same(createFirstScreen({ storage: null }).route(), { area: 'chats', path: [] }));
}
