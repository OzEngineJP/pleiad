# Pleiad のページ

`/_pleiad/s/<sessionId>/<page>` は会話に属する読み取りページを表示する。
`page` は `file`、`dir`、`git`、`plugins`、`new`、`attachment`。
本体とページ専用リスナーは同じ内容を配り、認証・Host の検査と旗の判定は呼び出す側が行う。
ページ本文にブラウザーの見出しや操作列は含めない。

`app.mjs` はページ専用の `generated/assets/file-page.mjs` から `mountReadOnlyPage` を呼ぶ。
`scripts/build-file-page.mjs` が主画面とは別に束ねる。HTML から直接読む翻訳とその依存先は束の外で共有し、重複するとビルドが失敗する。
画面は `web/ui/read-only-pages/` にあり、ページの通信は `bridge.mjs` が受け持つ。
ページの JavaScript と CSS は、Vite 出力を `/_pleiad/assets/generated/` から読む。
`index.html` の `<!-- pleiad-react-styles -->` は、サーバーが `web/generated/styles.links` の link（メインの画面と同じ束ねた React の CSS。`preview.css` を含む）へ差し替える。

## サーバーから渡す情報

`createPagesRoutes(deps)` は S0 の `ops`、`store`、`fileRoots`、`fileAccessFor`、
`resolveSessionFile`、`htmlKeys`、`ports` を利用する。
次の任意の関数で会話の情報を補える。

| 関数 | 戻り値 |
| --- | --- |
| `recentFiles(sessionId)` | `[{path, source, at?, actor?}]`。source は `read` / `edited` / `attached` / `opened` |
| `env(sessionId)` | `{lang:'ja'|'en', theme:'light'|'dark'|'auto'}` |
| `visualizations(sessionId)` | `[{title,url}]`。隔離 origin と一致する URL のみ表示 |
| `gitTimeline(sessionId)` | 既存 git パネルが使う会話の作業時点の情報 |

最近のファイルを渡さなければ、そのサーバーで開いたファイルを会話ごとに保持する。
作業フォルダーは会話の現在の `cwd` と `history` の `field:'cwd'` の変更履歴から取得する。
どちらも表示前にサーバーでファイルのアクセス制限を検査する。

## 読み取り API

API は同じ会話の `api/<name>` に GET / HEAD でアクセスする。
`preview`、`raw`、`file`、`tree`、`html-key`、`git`、`plugins`、`recent`、`env` を提供する。
通常は `preview?path=...&content=raw` がメタデータと本文の種類だけを返す。
本文は `raw?path=...` で別取得し、JSON のエスケープや base64 による応答の増加を避ける。
8 MiB を超えるテキストはファイルサイズに上限を設けず、先頭または末尾（part=tail）の 128 KiB までを JSON に直接含める。末尾では直前の 1 バイトも調べる。
範囲の端の不完全な文字と行を除き、改行のない長い行は読めた部分を表示する。CSV・TSV の先頭は引用内の改行を考慮して表にし、末尾と Markdown・JSON・差分などは原文で表示する。
更新時は選択を保つ。部分表示では本文のコピーと共有を出さず、末尾では行番号と行コメントを使わない。指定行を特定できなければ範囲外と知らせる。
原本を別取得する `raw` は 32 MiB、表 500 行・100 列、原文 5000 行の既存上限を維持する。
SVG は従来どおり 32 MiB まで、HTML・その他の画像・PDF は 500,000,000 バイトまで表示する。画像と PDF は 32 MiB 以下なら `content=raw` で `raw` からバイト列を取得し、それを超えると `file` から読む。保存には動画と 32 MiB を超えるファイルだけ `file` を使い、それ以外は `raw` を使う。8 MiB を超える HTML の原文は案内だけを返す。
動画は `preview` が `streamable: true` を返し、`file?path=...` から範囲（Range）で読む（大きさの上限は無い）。
HTML は鍵を発行し、隔離 origin の `/f/<key>/<basename>` を iframe で表示する。8 MiB を超える HTML は全体をメモリに読まず、橋を頭に足して原本を stream で配る。

`git?kind=...` は `status`、`changes`、`diff`、`history`、`commit`、`worktrees`、
`worktree`、`prs` の既存の読み取り操作だけを呼び出す。
ページの操作には書き込み API はない。差分はリポジトリを基準に、削除済みのファイルは現存する親から検査する。
Git のパス指定式への展開を防ぐため、差分のパスの `:`、`*`、`?`、`[`、`]`、バックスラッシュは現在受け付けない。
共有の Git 読み取り処理がすべてのパスを literal として扱うようになれば、この制限を解除できる。

## ホストへの操作要求

Chrome のページでは `window.plyPage(JSON.stringify(request))`、
本体の iframe では同じ origin の親へ `{type:'pleiad:page-request',request}` を送る。
要求は `{type,sessionId,...detail}`。

| type | detail | ホストの処理 |
| --- | --- | --- |
| `file-menu` | `path,kind,x,y` | 共通のファイル操作メニュー。`prepare`（先読みの印）と `prepareOnly:true` を付けたものはメニューを開かず実体の解決だけ始め、同じ `prepare` を付けた次のメニューがその解決を使う |
| `use-file` | `path` | 添付をこの会話で使う |
| `use-text` | `text` | 作成欄へ文を渡す |
| `jump` | `event` | 会話の該当する発言を表示 |
| `worktree` | `action,requestId,...` | 作業場所への書き込みの確認と実行 |
| `mermaid` | `source,requestId` | Mermaid の原文を図にして `{svg,width,height}` か `{reason}` を返す（本体の iframe だけ。Chrome のタブは受けない） |

作業場所の action は `keep`、`ask`、`unask`、`archive`、`restore`。
詳細は順に `{id,kept}`、`{row}`、`{ask}`、`{row}`、`{row,ref}`。
書き込みの要求は、届けただけでは完了にしない。
ホストは確認と処理を終えたとき、同じ `requestId` へ `{requestId,ok:true,result}`
または `{requestId,ok:false,error}` を返す。
Chrome では `CustomEvent('pleiad:page-result',{detail:reply})` をページへ送り、
iframe では `{type:'pleiad:page-result',...reply}` をそのフレームへ送る。
Promise を返すホスト関数も利用できる。要求は最大 50 件、応答待ちは 5 分で打ち切る。
`keep` の成功結果は `true` または処理結果のオブジェクトとする。キャンセルは失敗の応答を返す。
`ask` は `{title,messageId,sessionId}`、`unask` / `restore` は真偽値、
`archive` は既存部品と同じ `{action,ref?,why?}` を返す。

## ホストからの表示更新

Chrome は次の CustomEvent をページへ送る。
iframe は同じ origin の親から対応する message を送る。

| イベント | CustomEvent の detail | iframe の message |
| --- | --- | --- |
| `pleiad:env` | `{theme?,lang?}` | `{type:'pleiad:env',env}`（iframe だけ `env.comments`・`env.commentScope` も。コメントの道具を出すかと、コメントの束の scope。親の無いプレビューの窓の view は、印 `pleiadPreviewView` があるとき `pleiad.preview` の BroadcastChannel で開いた画面の今の会話を聞き、同じ決まり（`web/preview-comment-scope.mjs`）で決める） |
| `pleiad:preview-window` | `{max:boolean\|null}` | `{type:'pleiad:preview-window',window}`（プレビューの OS の窓の中であることと最大化状態。別ホストの view は `pleiadPreviewView` と `pleiadPreviewWindow` の口で main と同じ状態をやり取りし、道具の行や窓の操作を iframe と揃える） |
| `pleiad:page-command` | `{type:'view',view:'source'|'preview'}` | `{type:'pleiad:page-command',command}` |
| `pleiad:page-command` | `{type:'changed'}` | 同上 |
| `pleiad:page-command` | `{type:'reread'}` | 同上（Pleiad のページだけ。触ったかどうかは親が決め、そのまま読み直す） |

テーマと言語はページを再取得せずに更新する。ファイル本文のスナップショットも再利用する。

## ページから親への状態の知らせ

ページは描き始め・描き終え・失敗を親へ `{type:'pleiad:page-state',state:'loading'|'ready'|'failed'}` で知らせる（同じ origin の親だけが受ける）。
親はこれで、アドレスバーの下の読み込み線とタブの印を出し入れする。
親は 150ms を超えて待ったときだけ線と印を出し、60 秒待っても `ready` が来なければ失敗として扱う。
`reread` は前の中身を残したまま読み直し、描き終えたところで差し替える。

## 隔離のページ（HTML・可視化）の読み直しと位置

隔離の origin のページは Pleiad のページアプリを持たず、サーバーが差す橋（`core/isolated-routes.mjs` の `withHead` → `web/visualize-document.mjs` の LINK_BRIDGE）と親が message でやり取りする。
読み直しでスクロール位置を保つため、次の 2 つが加わる（ の橋の規則のまま。宛先は origin を指定し、受け手は送り元の窓と出どころを確かめる）。

| 向き | message | 意味 |
| --- | --- | --- |
| 親 → ページ | `{type:'pleiad:page-command',command:{type:'scroll-restore',x,y}}` | 読み込み直した文書で位置へ戻す。親は読み直しの間に預かった位置だけを送る。橋は見えるまで待ち、見えてから 3 秒ほど `scrollTo({left,top,behavior:'instant'})` で高さを追い（`scroll-behavior: smooth` のページでもアニメーションにしない）、利用者の本物の入力（ホイール・タッチ・キー・ポインター。スクロールバーのつまみも）が来たらやめる |
| ページ → 親 | `{type:'pleiad:page-scroll',x,y}` | `reload` の命令を受けたとき、読み直す直前の位置を命令の送り元の出どころへ返す。追っている間は届く前の位置ではなく追っている目的地を返す。枠が見えない間は、見えていたときの最後の位置を返す。親は読み直しの間だけ、有限の数だけを受ける（読み直しは 1 本ずつで、重なった頼みは読み込み直したあとに続けて送る） |

橋が戻すための scroll は、ページ内の活動の検出（`pleiad:page-activity`）の「触った」に数えない（同じ文書で利用者の本物の入力があってからの scroll だけが活動）。

位置はページの window 変数や localStorage には置かない（ユーザーの HTML のスクリプトから見えないよう、親の枠の持ち物として預かる）。
