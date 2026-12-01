# 0384 記録の無い隠した Chrome の窓の救済・片付けと、開いた見える窓の置き場所

- 状態: 承認（2026-12-01）。0246 の決定 1（人がプロフィールを開こうとしたとき）を一部置換する（記録の無い隠した窓も対象にする・人の入力とタスクバーを判定に加える・開いた窓の置き場所を直す）
- 関連: [0246](0246-chrome-profile-window-and-idle-window-cleanup.md)（プロフィールの見える窓・24 時間の掃除）、[0154](0154-agent-window-hidden-off-screen.md)（窓を隠す形と前面の見張り）、[0167](0167-chrome-connection-held-across-updates.md)（更新を越える窓の持ち越し）

## 状況

2026-12-01、ユーザーが自分で Chrome を開いても窓が出ない不具合が再発した（0.33.4 の修正（0246）の後）。調べると、そのプロフィールの窓は Pleiad の隠した窓が 31 枚あるだけで、見える窓は 0 枚だった。原因は 4 つ。

1. 見張り（`desktop/chrome-os/win32.cjs` の `guardBody`）は、窓の記録（`refs`）にある窓しか扱わない。2026-11-30 23:51 の更新の再起動（0.46.0-beta.1）をまたいで記録が落ちた隠した窓は、見張りから見えなくなっていた。Chrome がプロフィールの最後の窓としてその窓を前に出しても、見張りは何もせず、人には何も起きないように見えた。
2. 24 時間の掃除（0246 の `sweepIdle`）は、サーバーが記録している窓だけを閉じる。記録の無い窓は、永久に溜まる。
3. `desktop/chrome-os/index.cjs` が `conceal` / `adoptAgent` で `profile`・`userDataDir` を層へ渡していなかった。main の入れ替わりの後に取り込んだ窓は、プロフィールが分からず、見える窓を開けなかった。
4. 実機（同日 10:39）: 隠した窓が最後にアクティブな窓のとき、`chrome.exe --profile-directory=… --new-window` で開いた見える窓が、画面（上のモニター）の右端から数十画素しか見えない所（x=2084, y=-1420）に出た。Chrome は新しい窓を最後にアクティブだった窓（隠した窓、x=2780, y=-1440）の位置から少しずらして置き、その位置をモニターの端に収めるので、画面の外にほぼ出る。人には窓が出ないように見える。

## 決定

### 1. 記録の無い隠した窓も、前面を取ったら救済の対象にする

- 前面の見張りは、前面が変わったとき、その窓が記録に無ければ「隠した形か」を調べる（`hiddenShaped`）。隠した形なら記録に取り込み（`adoptUntracked`）、以降は記録のある窓と同じ（前面を返す・見える窓を開く・隠し直す・24 時間の掃除）に扱う。理由コード `untracked` を記録する。見張りは main が層を付けたとき（`attachChromeOs`）から回る（隠している窓が無くても回る。調べるのは前面が変わったときだけ）。
- **隠した形の判定（`hiddenShaped`）**: 次のすべてを満たす窓だけ。
  - クラスが `Chrome_WidgetWin_1`、プロセスが chrome.exe か msedge.exe の最上位の窓。
  - 見えている（隠した窓は `IsWindowVisible` のまま）・最小化でない。
  - 拡張スタイルに `WS_EX_TOOLWINDOW`・`WS_EX_LAYERED`・`WS_EX_TRANSPARENT` があり、`WS_EX_APPWINDOW` が無い（`concealStyled`）。
  - どのモニターにもかからない位置にある。
  - 持ち主（owner）が無い。
  - 透明度（`GetLayeredWindowAttributes`）が読めるなら 0。
- **取り違えない理由**: 利用者の窓は画面の中にあり、タスクバーに出る（`APPWINDOW`）・透明でない・クリックを受ける（`TRANSPARENT` でない）。Chrome の吹き出し（翻訳の確認など）は `TOOLWINDOW` だけで持ち主を持つ。Chrome を別のモニターへ動かしただけの窓は画面の中にある。上の条件の 1 つでも欠けると取り込まない。
- 取り込むとき、元のスタイルは分からないので 0 とみなす（戻すときは `TOOLWINDOW`・`LAYERED`・`TRANSPARENT` を外し、通常の窓になる）。`agentAt` は 0（隠した直後の猶予は、前の起動から残った窓に当てはまらない）。取り込んだ窓は `orphan` として覚える。サーバーが印から取り込み直した（`adoptAgent`）窓は `orphan` でなくなる。

### 2. 起動・更新の後の掃除と、プロフィール情報の持ち越し

- サーバーが印から窓を取り込み直した（`readopt`）後、層に `sweepUntracked` を 1 回頼む（`core/chrome/relay.mjs` の `readoptNow` → `core/chrome/windows.mjs` → `core/chrome/os.mjs` → `desktop/chrome-os`）。層は隠した形の記録の無い窓を数えて取り込み、`found`・`adopted`・`action` を 1 行で記録する（層の desktop.log とサーバーのログ）。取り込み直しの結果も毎回記録する（`readopt records=… adopted=… lost=…`。以前は落ちたときだけ残していたので、0 件の起動と記録が無い起動を見分けられなかった）。
- **片付けは閉じる**（見える形に戻さない）。`cleanOrphans`（配布版の main が有効にする。`desktop/main.cjs`）のときだけ、見張りが 1 回に 4 枚まで WM_CLOSE を出す。31 枚を一度に閉じない・利用者の前に突然出さない。閉じる依頼が通らない窓（離れる確認など）は、見える形へ戻さず隠したまま記録だけ捨てる。開発版・`PLEIAD_CHROME_ORPHANS=keep` は数えて見張るだけで閉じない（ほかの Pleiad が同じ Chrome に作った窓を閉じない）。
- 取り込んだ窓は、使われないまま 24 時間（`orphanIdleMs`）経つと同じく閉じる（`cleanOrphans` のときだけ）。層側の期限で、取り込んだ時刻から数える。
- `index.cjs` が `conceal` / `adoptAgent` で `profile`・`userDataDir` を層へ渡す（以前は落としていた）。サーバー側の `windows.mjs` は元から渡していた。
- サーバーの stdout / stderr は元から `%LOCALAPPDATA%\agent-host-runtime\logs\server.log`（と `.old`。1 MB で回す）に残る（`core/server-log-boot.mjs`）。新しい記録（`readopt`・`sweep untracked`）は、ここと層の desktop.log に出る。

### 3. 人が開こうとしたかの判定に、タスクバーと人の入力を加える

- 直前の前面の出どころ（`originOf`）は `'chrome'`（隠していない Chrome の窓）に加えて `'taskbar'`（explorer.exe の `Shell_TrayWnd`・`Shell_SecondaryTrayWnd`・`TaskListThumbnailWnd`）を持つ。タスクバーの Chrome のアイコンから開いたときの救済に使う（0246 は Chrome の見える窓から移ったときだけだった）。
- 最後の人の入力（`GetLastInputInfo`。`desktop/computer/win32.cjs` の `lastInputAgeMs`。読むだけ）が 3 秒（`HUMAN_INPUT_MS`）以内のときだけ人が開こうとしたとみなす。エージェントの操作（CDP・`window.open`・Chrome 自身の前面化）は入力を伴わない。出どころが `taskbar` のときは入力が分かる（`true`）ときだけ、`chrome` のときは入力が分かって古い（`false`）ときだけ開かない（入力の時刻が取れない層は今までどおり直前の前面だけで見る）。理由コード `no-human-input`。
- 判定の順は 0246 のまま、`not-from-visible-chrome` の後ろに入力の判定を置く。

### 4. 開いた見える窓が画面の外に出たら、画面の中へ動かす

- 救済で見える窓を開いた後（`openVisibleWindow`）、12 秒（`PLACEMENT_WATCH_MS`）だけ新しい窓を見張る（`watchPlacement` / `placementTick`）。見張る窓は、開く前に無かった同じ AUMID の chrome.exe の窓で、見える・最小化でない・cloaked でない・隠した形でない・`TOOLWINDOW` でない・エージェントの窓でも確認の窓でもない・持ち主が無い・300×200 以上のもの。
- 窓が出て 700 ms（Chrome が置き直す余地）経ってから、画面に収まっているか（`fitsScreen`: 面積の 50% 以上がモニターに入り、上端（タイトルバー）の中央もモニターの中）を調べる。収まっていなければ、マウスのあるモニター（無ければ主のモニター）の真ん中へ動かす（大きさはモニターの 90% まで。`SWP_NOZORDER | SWP_NOACTIVATE`。前には出さない・前面は取らない）。記録は `placement …` の行。
- **対象は Pleiad が開いた窓だけ**。一般の常時の見張りにはしない（エージェントの popup を画面へ引きずり出さない・利用者が自分で開いた窓を動かさない）。

## 理由

- **隠した形そのものを証拠にする**: 記録は更新・再起動で落ちるが、隠した窓の形（画面の外・透明・TOOLWINDOW）は残る。記録に頼ると、記録が落ちた窓は永久に救済も掃除もされない。形の判定は、利用者の窓と Chrome の吹き出しが満たさない条件の組み合わせにしたので、取り違えない（利用者の見える窓が判定に入らず救済・掃除されないことは、専用の作業用データの本物の Chrome で確かめた。吹き出し・持ち主のある窓・画面の中の窓・不透明な窓は単体試験で確かめた）。
- **閉じる**（戻さない）: 前の起動で残った隠した窓は、エージェントのタブとログインの持ち主（会話）がもう無い。見える形に戻すと、利用者の画面に突然 31 枚が出る。0246 でも「24 時間使われなかった窓は閉じる」と決めており、同じ扱いにそろえた。
- **配布版だけ閉じる**: 開発版や別の Pleiad が同じ Chrome に作った窓を閉じる事故を避ける。数えて記録するだけなら害は無い。
- **人の入力を条件に足す**: タスクバーからの前面化は、エージェントが別のアプリを触った後にも起きる。人の入力が直前にあるかで、エージェントの操作の誤検知（08:48 の `reason=opened` は、入力の無い前面化を拾った可能性がある。原因の推定）を減らす。
- **`--window-position` / `--window-size` を足さない**: 実機で、既存のウィンドウがあるプロフィールへ `--new-window` に渡すと Chrome は無視した（専用の作業用データの Chrome で確認。窓は隠した窓の近くの同じ位置に開いた）。`core/chrome/windows.mjs` の既存のコメントと同じ結論。開いた後に OS 側で動かすほかない。
- **Pleiad が開いた窓だけ動かす**: 「新しい窓が出たから動かす」を一般にすると、エージェントの `window.open` の popup（隠した窓の近くに出て、中継が数百 ms で隠す）を見せてしまう。

## 影響

- 変えるファイル: `desktop/chrome-os/win32.cjs`（隠した形の判定・取り込み・見張りの救済・掃除・入力とタスクバーの判定・配置の補正）、`desktop/chrome-os/index.cjs`（`profile`・`userDataDir` の受け渡し・`sweepUntracked`・見張りの開始）、`core/chrome/os.mjs`・`core/chrome/windows.mjs`・`core/chrome/relay.mjs`（`sweepUntracked`・`readopt` の記録）、`desktop/main.cjs`（`cleanOrphans`）、`desktop/computer/win32.cjs`（読み取りの `layeredAlpha`・`lastInputAgeMs`）。
- 変えないもの: 0154 の「隠した窓が前面を取ったら直前の前面へ返す」・0246 の見える窓を開く条件（ghost・closing・agent-grace・from-hidden・cooldown・has-visible・AUMID）・24 時間の掃除（サーバー側）は残る。
- 見送った案（報告に理由）: 隠した窓の置き場所や大きさを変えて、Chrome の「次の窓の位置」に影響しないようにする案（0154 の置き方を変えるので、実機の検証が要る。窓が最後にアクティブな窓として位置を覚える仕組みへの影響を測ってから決める）。
- 試験: `tests/unit/chrome-os.mjs`（未追跡の隠した窓が前面を取る・タスクバーからの前面化・エージェントの操作では開かない・見える窓は救済しない・起動の掃除・プロフィールの受け渡し・配置の補正）、`tests/unit/chrome-windows.mjs`・`tests/unit/chrome-relay.mjs`（`readopt` の記録・`sweepUntracked`）、`tests/manual/chrome-untracked-hidden-window.mjs`（専用の作業用データの本物の Chrome。CI では動かさない）。
- 残る隙: 合成入力（SendInput）も入力に数える・タスクバーの前面が見張りの周期（100 ms）より短い・Windows 11 のタスクバーの窓のクラスが上の 3 つだけとは限らない・画面の中へ動いたが隠した形のままの窓は未追跡だと判定できない・利用者が自分で（Pleiad を介さず）開いた窓は画面の外に出うる。詳細は `D:/dev/pleiad/temporary/chrome-window-fix-report.md`。
