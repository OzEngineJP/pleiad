import { pickTitleLine, parseTitleReply, TITLE_SCHEMA } from '../../core/title-pick.mjs';

export const name = 'title-pick';
export const title = '題の返事に前置き・見出し・注釈の行が付いても、題の行だけが題になる';

export default async function testTitlePick(t) {
  // 実際のスレッドの題で壊れていた返事（依頼元が調べた例）。本当の題は 2 行目以降に来る
  const prefaces = [
    '作業内容を表すタイトル（20文字以内）として、次の1行を返します',
    'ログ冒頭の要約から、タイトルは次のとおりです',
    '作業ログ用タイトル:',
    '日本語のタイトル（20文字以内、記号・引用符なし）:',
    'ログ冒頭のタイトルを作るだけの依頼なので、その内容に合わせて短くまとめます',
    '作業ログのタイトル:',
    '作業ログのタイトル案です',
    '作業タイトル案です',
    '作業ログの冒頭につけるタイトルは次のとおりです',
    '作業ログの冒頭を見る限り、通話の不具合調査が中心のようです。短いタイトルは次の通りです',
    '作業ログのタイトルを生成する依頼ですが、続くアシスタントの応答は途中で切れていて、内容が読み取れません',
    '作業ログ冒頭の要約タイトルを作ればよいので、通話の調査を短い日本語にします',
    '作業の要点を、通話の調査で伝える短いタイトルです',
    'VTCの資料に基づく作業ログのタイトル:',
    'Here is the title:',
  ];
  for (const preface of prefaces) {
    t.ok(`前置きの行は題にしない: ${preface.slice(0, 24)}…`, pickTitleLine(`${preface}\n通話ラグの原因調査`) === '通話ラグの原因調査', pickTitleLine(`${preface}\n通話ラグの原因調査`));
    t.ok(`前置きの後に空行があっても題を選ぶ: ${preface.slice(0, 24)}…`, pickTitleLine(`${preface}\n\n「通話ラグの原因調査」\n`) === '通話ラグの原因調査');
  }

  // 見出しが前に付いた形は、見出しを外して続きを題にする
  t.ok('「作業タイトル: …」の見出しを外す', pickTitleLine('作業タイトル: 通話の精算額の過大計上を修正') === '通話の精算額の過大計上を修正');
  t.ok('「タイトル: …」の見出しを外す（英数字・記号の題も残る）', pickTitleLine("タイトル: Pandora's vox? piapro+入力シート作成") === "Pandora's vox? piapro+入力シート作成");
  t.ok('全角コロンの見出しも外す', pickTitleLine('タイトル：通話の精算額を修正') === '通話の精算額を修正');
  t.ok('見出しは英語でも外す', pickTitleLine('Title: Fix call billing') === 'Fix call billing');

  // 後ろに注釈が付いた形
  t.ok('末尾の「（※…）」注釈を外す', pickTitleLine('ビジュアル通話のラグ調査 (※作業の要点を短くまとめたタイトル)') === 'ビジュアル通話のラグ調査');
  t.ok('全角括弧の注釈も外す', pickTitleLine('通話のラグ調査（20文字以内）') === '通話のラグ調査');
  t.ok('題の一部の括弧は残す', pickTitleLine('通話ラグ調査（Android）') === '通話ラグ調査（Android）');

  // ふつうの題は変えない
  t.ok('1 行の題はそのまま', pickTitleLine('通話ラグの原因調査') === '通話ラグの原因調査');
  t.ok('鉤括弧・引用符・末尾の句点を落とす', pickTitleLine('「通話ラグの原因調査。」') === '通話ラグの原因調査' && pickTitleLine('"Fix call lag"') === 'Fix call lag');
  t.ok('「タイトル」を含む名詞句の題は前置きにしない', pickTitleLine('スレッドのタイトル生成を修正') === 'スレッドのタイトル生成を修正');
  t.ok('「ます」で終わっても、題に当たる語が無ければ題にする', pickTitleLine('通話を再接続します') === '通話を再接続します');
  t.ok('題の後ろの説明の行は使わない', pickTitleLine('通話ラグの原因調査\n以上がタイトルです') === '通話ラグの原因調査');
  t.ok('箇条書き・見出し・太字の記号を外す', pickTitleLine('- **通話ラグの原因調査**') === '通話ラグの原因調査' && pickTitleLine('## 通話ラグの原因調査') === '通話ラグの原因調査');
  t.ok('60 字で切る', [...pickTitleLine('あ'.repeat(100))].length === 60);
  t.ok('前置きしか無ければ空（題にしない）', pickTitleLine('作業ログのタイトル:') === '' && pickTitleLine('') === '' && pickTitleLine(null) === '');

  // 「題」「ログ」を含む語（問題・課題・ダイアログ…）の本物の題は、1 行だけなら捨てない
  for (const real of ['問題を直します', '課題を整理します', 'ダイアログが閉じない不具合を直します']) {
    t.ok(`1 行だけの題はそのまま題になる: ${real}`, pickTitleLine(real) === real, pickTitleLine(real));
    t.ok(`鉤括弧付きの 1 行も題になる: ${real}`, pickTitleLine(`「${real}」`) === real);
    t.ok(`JSON の title もそのまま題になる: ${real}`, parseTitleReply(JSON.stringify({ title: real })) === real);
  }
  t.ok('JSON {"title":"課題を整理します"} はそのまま題になる', parseTitleReply('{"title":"課題を整理します"}') === '課題を整理します');
  t.ok('文の形の前置きの後に末尾コロンの行しか無ければ、前置きが最後の候補として題になる', pickTitleLine('課題を整理します\n作業ログのタイトル:') === '課題を整理します');
  t.ok('文の形の前置きが並んでも、最後の候補だけが題になる', pickTitleLine('作業ログのタイトル案です\n課題を整理します') === '課題を整理します');
  t.ok('末尾が「:」の行は後ろに何も無くても題にしない', pickTitleLine('問題を整理します:') === '' && pickTitleLine('課題の一覧：') === '');

  // 内部呼出しの返り: 構造化出力の JSON と、文のまま
  t.ok('スキーマは title 1 欄', TITLE_SCHEMA.required.length === 1 && TITLE_SCHEMA.required[0] === 'title' && TITLE_SCHEMA.properties.title.type === 'string');
  t.ok('JSON で届けば title を読む', parseTitleReply('{"title":"通話ラグの原因調査"}') === '通話ラグの原因調査');
  t.ok('JSON の title に前置きが入っても外す', parseTitleReply(JSON.stringify({ title: '作業ログのタイトル:\n通話ラグの原因調査' })) === '通話ラグの原因調査');
  t.ok('JSON でない文は題の行を選ぶ', parseTitleReply('作業内容を表すタイトル（20文字以内）として、次の1行を返します\n通話ラグの原因調査') === '通話ラグの原因調査');
  t.ok('波括弧で始まる題でも、title を持つ JSON でなければ文として読む', parseTitleReply('{ID} の調査') === '{ID} の調査');
}
