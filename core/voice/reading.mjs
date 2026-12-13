// 辞書を優先し、未知語の綴り読みは短い大文字の略語に限る。
const entries = `
GitHub ギットハブ GitLab ギットラブ git ギット worktree ワークツリー branch ブランチ
main メイン master マスター develop デベロップ dev デブ merge マージ
commit コミット push プッシュ pull プル request リクエスト review レビュー
rebase リベース fetch フェッチ origin オリジン diff ディフ patch パッチ
issue イシュー release リリース tag タグ clone クローン repository リポジトリ
repo レポ remote リモート local ローカル build ビルド test テスト
unit ユニット integration インテグレーション e2e イーツーイー lint リント deploy デプロイ
staging ステージング production プロダクション prod プロド preview プレビュー update アップデート
install インストール run ラン start スタート stop ストップ check チェック
status ステータス error エラー warning ワーニング debug デバッグ log ログ
logs ログ cache キャッシュ server サーバー client クライアント port ポート
localhost ローカルホスト docker ドッカー container コンテナ image イメージ cloud クラウド
web ウェブ browser ブラウザー chrome クローム firefox ファイアフォックス safari サファリ
windows ウィンドウズ mac マック macos マックオーエス linux リナックス ubuntu ウブントゥ
android アンドロイド ios アイオーエス iPhone アイフォーン iPad アイパッド desktop デスクトップ
mobile モバイル app アプリ application アプリケーション file ファイル folder フォルダー
path パス link リンク page ページ code コード script スクリプト
Node ノード Node.js ノードジェイエス npm エヌピーエム pnpm ピーエヌピーエム yarn ヤーン
JavaScript ジャバスクリプト TypeScript タイプスクリプト Python パイソン Java ジャバ Rust ラスト
Go ゴー Ruby ルビー Swift スイフト Kotlin コトリン React リアクト
Vue ビュー Next.js ネクストジェイエス Electron エレクトロン Vite ヴィート Flutter フラッター
JSON ジェイソン YAML ヤムル Markdown マークダウン SQLite エスキューライト MySQL マイエスキューエル
PostgreSQL ポストグレスキューエル Redis レディス Firebase ファイアベース backend バックエンド frontend フロントエンド
database データベース data データ model モデル token トークン session セッション
login ログイン password パスワード key キー config コンフィグ default デフォルト
settings セッティング package パッケージ version バージョン alpha アルファ beta ベータ
stable ステーブル fix フィックス feature フィーチャー hotfix ホットフィックス action アクション
actions アクションズ workflow ワークフロー bot ボット agent エージェント chat チャット
Slack スラック Notion ノーション Claude クロード Codex コーデックス
ChatGPT チャットジーピーティー Pleiad プレイアド VSCode ブイエスコード PowerShell パワーシェル
terminal ターミナル shell シェル bash バッシュ curl カール webhook ウェブフック
CI シーアイ PR ピーアール API エーピーアイ UI ユーアイ URL ユーアールエル
OK オーケー ID アイディー CSS シーエスエス HTML エイチティーエムエル SQL エスキューエル
Plus プラス ToDo トゥードゥー Bluetooth ブルートゥース
voice ボイス task タスク
workspace ワークスペース channel チャンネル team チーム plan プラン
prompt プロンプト plugin プラグイン skill スキル tool ツール thread スレッド
builds ビルド tests テスト runner ランナー
store ストア console コンソール dashboard ダッシュボード
command コマンド worker ワーカー
module モジュール
MB メガバイト GB ギガバイト KB キロバイト ms ミリ秒 Hz ヘルツ
`
  .trim()
  .split(/\s+/);
const dict = new Map();
for (let i = 0; i < entries.length; i += 2) dict.set(entries[i].toLowerCase(), entries[i + 1]);

const letters =
  'エー ビー シー ディー イー エフ ジー エイチ アイ ジェー ケー エル エム エヌ オー ピー キュー アール エス ティー ユー ブイ ダブリュー エックス ワイ ゼット'.split(
    ' ',
  );
const digits = 'ゼロ イチ ニ サン ヨン ゴ ロク ナナ ハチ キュウ'.split(' ');
const spell = (n) => [...n].map((x) => digits[x]).join('');
function integer(n) {
  if (n.length > 12 || /^0\d/.test(n)) return spell(n);
  if (n === '0') return 'ゼロ';
  let s = '';
  for (let j = 0; n; j++, n = n.slice(0, -4)) {
    const g = n.slice(-4).padStart(4, '0');
    if (+g === 0) continue;
    let part = '';
    for (let i = 0; i < 4; i++) {
      const d = +g[i];
      if (!d) continue;
      part +=
        [{ 3: 'サンゼン', 8: 'ハッセン' }, { 3: 'サンビャク', 6: 'ロッピャク', 8: 'ハッピャク' }, {}, {}][i][d] ??
        (d === 1 && i < 3 ? '' : digits[d]) + ['セン', 'ヒャク', 'ジュウ', ''][i];
    }
    s = part + ['', 'マン', 'オク'][j] + s;
  }
  return s;
}
const num = (n) => integer(String(+n));
const day = (n) =>
  ' ニチ ツイタチ フツカ ミッカ ヨッカ イツカ ムイカ ナノカ ヨウカ ココノカ トオカ'.trim().split(' ')[+n] ??
  { 14: 'ジュウヨッカ', 20: 'ハツカ', 24: 'ニジュウヨッカ' }[+n] ??
  num(n).replace(/ナナ$/, 'シチ') + 'ニチ';
const month = (n) => (({ 4: 'シ', 7: 'シチ', 9: 'ク' })[+n] ?? num(n)) + 'ガツ';
function shorten(s) {
  return s.replace(/(イチ|ロク|ハチ|ジュウ)$/, x => ({ イチ: 'イッ', ロク: 'ロッ', ハチ: 'ハッ', ジュウ: 'ジュッ' })[x]);
}
function minutes(m) {
  return shorten(num(m)) + ([0, 1, 3, 4, 6, 8].includes(+m % 10) ? 'プン' : 'フン');
}
function time(h, m) {
  const min = +m ? minutes(m) : '';
  return (
    num(h)
      .replace(/ヨン$/, 'ヨ')
      .replace(/ナナ$/, 'シチ')
      .replace(/キュウ$/, 'ク') +
    'ジ' +
    min
  );
}

function word(w) {
  const known = dict.get(w.toLowerCase());
  if (known) return known;
  if (!/^[A-Z]{1,4}$/.test(w)) return w;
  return [...w].map((c) => letters[c.charCodeAt(0) - 65]).join('');
}

const things = ' ヒトツ フタツ ミッツ ヨッツ イツツ ムッツ ナナツ ヤッツ ココノツ トオ'.split(' ');
function count(n, unit) {
  const s = integer(n);
  if (unit === 'つ') return things[n] || n + unit;
  if (unit === '分') return minutes(n);
  if (unit === '人') return { 1: 'ヒトリ', 2: 'フタリ' }[n] ?? s.replace(/ヨン$/, 'ヨ') + 'ニン';
  if (unit === '本' && /(サン|セン|マン)$/.test(s)) return s + 'ボン';
  const short = shorten(s);
  if (unit === '本' && s.endsWith('ャク')) return s.slice(0, -1) + 'ッポン';
  if (unit === '本') return short + (short === s ? 'ホン' : 'ポン');
  return short + { 回: 'カイ', 件: 'ケン', 個: 'コ' }[unit];
}

export function reading(text) {
  return text
    .normalize('NFKC')
    .replace(/\be2e\b/gi, 'イーツーイー')
    .replace(/\bPR\s*#\s*(\d+)|#(\d+)/gi, (_, p, n) => (p ? 'ピーアール' : '') + 'バンゴウ' + spell(p ?? n))
    .replace(
      /(\d{4})\s*(?:年|[/-])\s*(\d{1,2})\s*(?:月|[/-])\s*(\d{1,2})日?/g,
      (_, y, m, d) => num(y) + 'ネン' + month(m) + day(d),
    )
    .replace(/(\d{1,2})月\s*(\d{1,2})日/g, (_, m, d) => month(m) + day(d))
    .replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => time(h, m))
    .replace(/(\d{1,2})\s*時(?:\s*(\d{1,2})分)?/g, (_, h, m) => time(h, m ?? '0'))
    .replace(/(?:v(?=\d))?(\d+(?:\.\d+){2,})/gi, (_, v) => v.split('.').map(integer).join('テン'))
    .replace(/(?:\bport|ポート)\s*(\d+)/gi, (_, n) => 'ポート' + spell(n))
    .replace(/(¥?)(\d+(?:,\d{3})*)(?:\.(\d+))?(?:\s*([%円年つ回本件個人分]))?/g, (_, yen, whole, fraction, unit = '') => {
      const n = whole.replaceAll(',', '');
      if (!fraction && unit && 'つ回本件個人分'.includes(unit)) return count(n, unit);
      const suffix = yen ? 'エン' : ({ '%': 'パーセント', 円: 'エン', 年: 'ネン' }[unit] ?? unit);
      return integer(n) + (fraction ? 'テン' + spell(fraction) : '') + suffix;
    })
    .replace(/Node\.js|Next\.js|[A-Za-z]+/gi, word);
}

// 短すぎると再生中に次の合成が間に合わないため、前後とも 10 字以上残す。
export function speechParts(text) {
  if (text.length <= 40) return [text];
  const parts = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if ('、。'.includes(text[i]) && i + 1 - start >= 10 && text.length - i - 1 >= 10) {
      parts.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
