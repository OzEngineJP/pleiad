// 入力欄と上端の見直し（docs/design-system.md「入力欄と上端」「入力欄の設定」）。
//   - 字の欄の上限（マウス 10 行・タッチ 6 行・画面の 40%）、モデルのチップの「名前 · 段」の分け方
//   - 添付の出どころを選ばせる接続の判定（plyRemote・osActions === false）と札の出どころ
//   - ホストのファイルの面のパンくず・パスのつなぎ方
import fs from 'node:fs';
import { promptMaxHeight, PROMPT_LINES, splitChipLabel, attachSources, attachOrigin, attachFolderHints, crumbs, joinPath } from '../../web/composer-layout.mjs';

export const name = 'composer-layout';
export const title = '入力欄の高さ・チップの字・添付の出どころ・パンくず';

export default async function (t) {
  // ---- 字の欄の上限
  t.ok('上限の行数はマウス 10・タッチ 6', PROMPT_LINES.mouse === 10 && PROMPT_LINES.touch === 6);
  t.ok('マウス: 22.4px × 10 行 + 余白 12px', promptMaxHeight({ line: 22.4, pad: 12, touch: false, viewport: 2000 }) === 236);
  t.ok('タッチ: 24px × 6 行 + 余白 12px', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 2000 }) === 156);
  t.ok('画面が低い（キーボード）ときは画面の 40% で止める', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 300 }) === 120);
  t.ok('それでも 1 行より低くはしない', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 50 }) === 36);

  // ---- モデルのチップ
  t.ok('「名前 · 段」は最後の区切りで分ける（段は削らない側）', JSON.stringify(splitChipLabel('Opus 5.5 · high')) === JSON.stringify({ head: 'Opus 5.5', tail: ' · high' }));
  t.ok('区切りが無ければ全部が名前', JSON.stringify(splitChipLabel('既定（agy の設定）')) === JSON.stringify({ head: '既定（agy の設定）', tail: '' }));
  t.ok('接続先 · モデル · 段は段だけを後ろに残す', splitChipLabel('OpenRouter · Kimi K2 · high').head === 'OpenRouter · Kimi K2');

  // ---- 添付の出どころ
  const HOST = 'trleh4p5diok2b3hxpcck5nsba';
  t.ok('デスクトップ版のリモートの窓: 選ばせる（フォルダーを送るも）', JSON.stringify(attachSources({ remote: { hostId: HOST, shell: 'desktop' } })) === '{"folder":true}');
  t.ok('モバイル版の殻: 選ばせる（フォルダーを送るは出さない）', JSON.stringify(attachSources({ remote: { hostId: HOST, shell: 'mobile' } })) === '{"folder":false}');
  t.ok('ホストの画面ではないブラウザー（osActions === false）: 選ばせる', JSON.stringify(attachSources({ osActions: false })) === '{"folder":false}');
  t.ok('ホストの画面（osActions === true）・まだ分からない: 選ばせない（クリップはすぐファイルを選ぶ）',
    attachSources({ osActions: true }) === null && attachSources({}) === null && attachSources({ remote: {}, osActions: undefined }) === null);
  const on = { folder: false };
  t.ok('札の出どころ: 印があればそれ', attachOrigin({ from: 'host' }, on) === 'host' && attachOrigin({ from: 'device' }, on) === 'device');
  t.ok('札の出どころ: 印の無い古い下書きは画像だけ端末', attachOrigin({ dataUri: 'data:image/png;base64,' }, on) === 'device' && attachOrigin({ path: 'x' }, on) === null);
  t.ok('札の出どころ: 選べない接続（ホストの画面）では付けない', attachOrigin({ from: 'host' }, null) === null);

  // ---- 同じ名前の札に添えるフォルダー
  const hints = (items, o) => JSON.stringify(attachFolderHints(items, o));
  t.ok('名前が重ならない札には添えない', hints([{ name: 'a.md', path: String.raw`D:\x\a.md` }, { name: 'b.md', path: String.raw`D:\y\b.md` }]) === '["",""]');
  t.ok('名前が重なった札には親のフォルダー', hints([{ name: 'r.md', path: String.raw`D:\dev\temporary\r.md` }, { name: 'r.md', path: 'D:/dev/temporary/reports/r.md' }, { name: 'd.md', path: String.raw`D:\d.md` }]) === '["temporary","reports",""]');
  t.ok('親まで同じなら違いが出るところまで遡る（a/x と b/x）', hints([{ name: 'f.md', path: '/p/a/x/f.md' }, { name: 'f.md', path: '/p/b/x/f.md' }]) === '["a/x","b/x"]');
  t.ok('名前の大文字・小文字は同じとみなす', hints([{ name: 'F.md', path: '/a/F.md' }, { name: 'f.md', path: '/b/f.md' }]) === '["a","b"]');
  t.ok('端末から送った札は「この端末」を場所にする', hints([{ name: 'f.png', path: '/data/uploads/_new/2026_f.png', from: 'device' }, { name: 'f.png', path: '/home/me/f.png', from: 'host' }], { deviceLabel: 'この端末' }) === '["この端末","me"]');
  t.ok('置き場まで同じなら添えない', hints([{ name: 'f.png', path: '/u/1_f.png', from: 'device' }, { name: 'f.png', path: '/u/2_f.png', from: 'device' }], { deviceLabel: 'この端末' }) === '["",""]');

  // ---- パンくず
  t.ok('Windows のパンくず: ドライブから', JSON.stringify(crumbs('D:\\dev\\pleiad')) === JSON.stringify([{ name: 'D:', path: 'D:\\' }, { name: 'dev', path: 'D:\\dev' }, { name: 'pleiad', path: 'D:\\dev\\pleiad' }]), JSON.stringify(crumbs('D:\\dev\\pleiad')));
  t.ok('Windows のドライブの根', JSON.stringify(crumbs('C:\\')) === JSON.stringify([{ name: 'C:', path: 'C:\\' }]));
  t.ok('POSIX のパンくず: / から', JSON.stringify(crumbs('/home/me')) === JSON.stringify([{ name: '/', path: '/' }, { name: 'home', path: '/home' }, { name: 'me', path: '/home/me' }]));
  t.ok('パスをつなぐ（区切りはパスに合わせる・根の区切りを重ねない）', joinPath('D:\\dev', 'a.txt') === 'D:\\dev\\a.txt' && joinPath('C:\\', 'x') === 'C:\\x' && joinPath('/', 'etc') === '/etc' && joinPath('/home/me', 'a') === '/home/me/a');

  const locales = ['ja', 'en'].map((l) => JSON.parse(fs.readFileSync(new URL(`../../web/locales/${l}/ui.json`, import.meta.url), 'utf8')).chat.draft);
  t.ok('文言（下書きを保存できなかった一行・再試行）は ja・en の辞書にある', locales.every((d) => d.saveFailedNote && d.retry));
}
