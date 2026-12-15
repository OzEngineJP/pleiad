// 設定 › プラグインのフォルダー別の設定で使うフォルダー名の取り方（web/context-scope-marks.mjs）を確かめる。
// 画面の通しは tests/browser/plugins-settings.test.tsx。

export const name = 'context-scope-marks';
export const title = 'フォルダー別の設定: フォルダー名の取り方';

export default async function (t) {
  const m = await import('../../web/context-scope-marks.mjs');
  t.ok('フォルダー名はパスの最後（区切り・末尾の区切りによらない）',
    m.placeName('D:\\dev\\website') === 'website' && m.placeName('/srv/work/site/') === 'site' && m.placeName('C:\\') === 'C:' && m.placeName(null) === '');
}
