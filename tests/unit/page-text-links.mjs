// ページの本文のリンク（link マーク）を押したときの行き先: アプリの中のページ・外の https・mailto。開けない住所は何もしない
import { createRequire } from 'node:module';
import { textLinkAction } from '../../web/link-open.mjs';

const require = createRequire(import.meta.url);
const { externalUrl, mailUrl } = require('../../desktop/external-url.cjs');

export const name = 'page-text-links';
export const title = 'ページ本文のリンク: アプリの中の住所はアプリの中で移り、http・https と mailto は外へ渡す。PC 版は mailto だけ別の出口で通す';

export default async function (t) {
  const page = '3f0a8f5e-0000-4000-8000-000000000001';
  const row = '3f0a8f5e-0000-4000-8000-000000000002';
  const here = { href: 'http://127.0.0.1:7420/?token=x#pleiad/pages/' + row, origin: 'http://127.0.0.1:7420' };
  const act = href => textLinkAction(href, here);

  for (const href of [`#pleiad/pages/${page}`, `/#pleiad/pages/${page}`, `http://127.0.0.1:7420/#pleiad/pages/${page}`, `http://localhost:7420/#pleiad/pages/${page}`]) {
    const action = act(href);
    t.ok(`アプリの中のページ: ${href}`, action?.kind === 'app' && action.route.area === 'pages' && action.route.path.join() === page);
  }
  t.ok('ページの中の段落への住所は、ページ・段落の順の道で渡す', act(`#pleiad/pages/${page}/blk-1`)?.route.path.join() === `${page},blk-1`);
  t.ok('ページ以外のアプリの住所も、アプリの中', act('#pleiad/chats/abc')?.kind === 'app' && act('#pleiad/chats/abc').hash === '#pleiad/chats/abc');
  t.ok('Plus の組織つきの住所も、同じ origin ならアプリの中', textLinkAction('?workspace=w1#pleiad/pages/' + page,
    { href: 'https://app.pleiad.dev/?workspace=w1#pleiad/pages', origin: 'https://app.pleiad.dev' })?.kind === 'app');

  t.ok('別の origin の https は外へ', JSON.stringify(act('https://example.com/a?b=1')) === JSON.stringify({ kind: 'external', url: 'https://example.com/a?b=1' }));
  t.ok('別の origin の Pleiad の住所は、アプリの中でなく外へ', act(`https://example.com/#pleiad/pages/${page}`)?.kind === 'external');
  t.ok('http も外へ', act('http://example.com/')?.kind === 'external');
  t.ok('mailto は mail', JSON.stringify(act('mailto:a@example.com')) === JSON.stringify({ kind: 'mail', url: 'mailto:a@example.com' }));
  t.ok('ほかのスキーム・壊れた住所は何もしない', ['javascript:alert(1)', 'file:///C:/x', 'data:text/html,x', 'http://'].every(href => act(href) === null));

  t.ok('PC 版: mailto だけを別の出口で通す', mailUrl('mailto:a@example.com?subject=hi') === 'mailto:a@example.com?subject=hi'
    && mailUrl('mailto:a@example.com b') === null && mailUrl('https://example.com/') === null && mailUrl('javascript:alert(1)') === null && mailUrl('') === null);
  t.ok('既存の外部の出口（window.open・遷移）は mailto を通さない', externalUrl('mailto:a@example.com') === null);
}
