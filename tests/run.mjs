// LLM もサーバも要らないテスト。CI で常時回す。
//
//   npm test                          全部（worker は手元 4 本・CI は利用可能な CPU 数で最大 12 本。手元では重い処理の鍵を取って、空くまで待つ）
//   npm test -- markdown              名前で絞る（部分一致。小さな流し方は鍵を取らない）
//   npm test -- --no-lock             鍵を取らない（逃げ道。--list・--help・CI でも取らない。PLEIAD_HEAVY_LOCK_HELD があるときも取らない）
//   npm test -- --jobs 1              同じプロセスで登録順に 1 本ずつ
//   npm test -- --jobs 2              子プロセスの worker 2 本で並列に（重い suite から配る）
//   npm test -- --shard 2/3           3 分割の 2 番目だけ（時間の重み tests/suite-weights.<win32|linux>.json で決定的に分ける。CI のジョブ分けに）
//   npm test -- --timings out.json    suite ごとの時間・判定数・skip・worker を JSON で書く
//   npm test -- --list [--json]       走らせずに、選ばれた suite と重みを出す
//
// 落ちたテストは末尾にまとめて出る。終了コードで成否を返す（0 通過 / 1 失敗 / 2 引数か登録が不正）。
// 実行の仕組み（引数の解釈・登録の検査・分割・worker）は tests/lib/runner*.mjs。suite を足すときは下の一覧に 1 行足す（足し忘れ・重複は走る前に落ちる）。
//
// 画面とサーバーの言語は日本語に固定する（テストは日本語の文言に依存している。CI の OS の言語で変わらないように）。
// 英語のケースは i18n のテストが明示的に切り替えて見る。起動するサーバーにも環境変数で引き継がれる。
process.env.PLEIAD_LOCALE ||= "ja";
// データ置き場を一時ディレクトリへ向け、本物（~/.agent-host）を開こうとしたら例外にする。実行元の制御用の環境変数も外す。**どの import よりも前**（最初の import）。理由は tests/lib/test-env.mjs
import * as testEnv from "./lib/test-env.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./lib/runner.mjs";
import { installRestartFromEnv } from "./lib/restart.mjs";

const TESTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(TESTS, "..");

// 登録した suite（tests/ からの相対）。ファイルの `export const name` が名前。web/render.mjs はブラウザ前提なので、
// 読み込む**前**に DOM を差し替える（runner が読み込みの直前に installDomStub する）。
const SUITES = [
  './unit/legacy-names.mjs',
  './unit/usage-reset.mjs',
  // Pleiad Plus（core/plus/）: セッション（ログイン・保管・更新・状態。偽の Plus だけと話す）と ID トークンの検証
  './unit/plus-session.mjs',
  './unit/plus-settings-link.mjs',
  // ストレージ（保存容量）: 使用量・「元に戻す」・容量で断られた誤りの名前（デスクトップの中継とブラウザー版が同じ組み立て）
  './unit/plus-storage.mjs',
  './unit/plus-browser-signout.mjs',
  // 起動時の言語（web/index.html のインライン script）: 写し・Plus のブラウザー版の ?lang と navigator.language
  './unit/index-language.mjs',
  // Plus が配る画面の設定の契約（web/plus-settings-contract.mjs）: 項目の読み込み・検査・組織と請求の対応・起動の URL の解釈
  './unit/plus-settings-contract.mjs',
  // Plus が配る画面のログインの入口（web/plus-entrance.mjs）: code の引き換え・黙ってのログイン・ログインの画面・失敗ごとの表示・returnTo
  './unit/plus-entrance.mjs',
  // 表示名（ctx.profileChanged）: 値の検査・ワークスペースの一覧・コメントの自分の作者名（名前が無い古い Plus ではメール）
  './unit/plus-profile.mjs',
  // プロフィール画像: 切り抜きの計算・失敗の種類・デスクトップ版とブラウザー版の口・core の検査と HTTP の口
  './unit/plus-avatar.mjs',
  './unit/plus-verify.mjs',
  './unit/review-plus-login.mjs',
  // 券（core/plus/tickets.mjs）: 取り方・確かめ方・公開鍵の覚え・jti の一度きり
  './unit/plus-tickets.mjs',
  // Plus のモデル一覧（core/plus/model-connection.mjs）: /v1/models が無いときの組み込みの一覧
  './unit/plus-model-connection.mjs',
  // 通話の TURN の鍵（core/plus/turn.mjs）: 偽の Plus で取れる・期限で取り直す・失敗は直につなぐだけ・合図で画面に届く
  './unit/plus-turn.mjs',
  // ターンの料金の宛て先（core/plus/turn-billing.mjs・料金 v2）
  './unit/plus-turn-billing.mjs',
  './unit/actor-proof-turn.mjs',
  './unit/plus-billing-passthrough.mjs',
  // Plus のモデルの口の一時的な失敗（429・502・503）を中継がやり直す（core/backends/pleiad-agent-retry.mjs）
  './unit/pleiad-agent-retry.mjs',
  // Plus の操作（plus.status・voice.status・delegation.routing）: agent には uid・メールを出さない
  './unit/plus-ops-identity.mjs',
  // 設定 › Pleiad Plus（web/plus-settings-source.mjs と React の設定ページ）: 状態ごとの行とボタン・メニューの出し入れ（DOM の代役）
  './unit/plus-settings.mjs',
  // 設定 › Pleiad Plus の「同期」（web/plus-sync.mjs）: 状態ごとの行とボタン・時刻と MB の書式（DOM の代役）
  './unit/plus-sync-ui.mjs',
  './unit/remote-plus-ui.mjs',
  './unit/plus-hosts.mjs',
  // Plus の同期（core/plus/sync/）: 暗号・鍵の始め方と受け渡し・運ぶもの・2 台のホストの同期（偽の Plus と一時フォルダー）
  './unit/plus-sync-crypto.mjs',
  './unit/plus-sync-keys.mjs',
  './unit/plus-sync-targets.mjs',
  './unit/plus-sync-engine.mjs',
  // 秘密情報のアカウントの層の同期: 同じ id で届く・api には暗号文だけ・上書き／外すと戻る・読めない起動と壊れた台帳は消した印を上げない・平文で置かない・受け直す
  './unit/plus-sync-secrets.mjs',
  // 同期で届いたもの（Pleiad の skill は待たずに書く・前の版の受け入れ待ちと写しに触れない・運ばない論理名を受けない・中身の無い消した印を受けない）
  './unit/plus-sync-inbox.mjs',
  // 前の版の PC と並べた同期（前の版の ~/.claude/skills・~/.agents/skills・指示ファイルが、この版の片付けと作り直しで消えない）
  './unit/plus-sync-previous.mjs',
  // 同期の鍵の受け渡しの承認（同期の券・確認コード・外した PC の締め出しと作り直し・リセット・前の版の K からの移行）
  './unit/plus-sync-admission.mjs',
  './unit/acp-error.mjs',
  // 履歴読み込みの ACP CLI: 返事は終了を待たず、同じ会話の次の起動だけ前の終了を待つ（Devin/Grok）
  './unit/acp-history-close.mjs',
  './unit/slot-limits.mjs',
  // CLI/API にモデルを断られた枠の記録と、エージェントごとの断りの検出
  './unit/model-rejects.mjs',
  './unit/opencode-v2.mjs',
  './unit/compaction.mjs',
  './unit/context-rebuild.mjs',
  './unit/server-compaction.mjs',
  // 委譲の子だけ自動圧縮の窓（CLAUDE_CODE_AUTO_COMPACT_WINDOW = 閾値 + 33000）を渡す: 親・0（オフ）・利用者の環境変数が先、では渡さない
  './unit/server-compaction-delegated.mjs',
  './unit/claude-delegated-child.mjs',
  './unit/limit-resume.mjs',
  './unit/server-limit-resume.mjs',
  './unit/send-schedule.mjs',
  './unit/server-scheduled-send.mjs',
  // 次の発言の候補（要約・読み取り・作りかけ・Claude の予測・Antigravity の使い捨てのホーム）と、入力欄の ↑ の呼び出しの並び
  './unit/prompt-suggestions.mjs',
  './unit/server-prompt-suggestions.mjs',
  // 内部 AI 呼出し（Issue #180）: 会話も接続先の履歴も作らない共通経路・journal・使用量・中断・再起動
  './unit/internal-call.mjs',
  // バックエンドごとの内部呼出しの契約（偽の SDK / RPC で、ephemeral・道具/MCP/hooks の閉じ方・fail-closed）
  './unit/claude-internal-call.mjs',
  './unit/codex-internal-call.mjs',
  // 内部呼出しの上限の印（error.backendLimit）: Claude・Codex・OpenCode が共通の形で投げる・上限でない失敗には付けない・心拍が次の候補へ進む
  './unit/internal-limit-mark.mjs',
  // 履歴を残さない口の無い 4 backend の隔離: 使い捨てホーム/DB・道具と認証の閉じ方・ACP の結線と掃除
  './unit/backend-internal-isolation.mjs',
  // 旧内部会話の分類（durable 印だけ・チャンネル/スレッド無し）と、ネイティブ id から host の印を引く境界
  './unit/internal-conversation.mjs',
  // 実際のサーバーの公開経路（一覧・get・read・changes・ネイティブ id）から返らないこと（再起動を含む）
  './unit/server-internal-isolation.mjs',
  './unit/file-preview.mjs',
  // PDF.js（pdfjs-dist）: 画面と同じ入口・設定で PDF（日本語・複数ページ・画像だけ）を読み、資源の配信まで確かめる（メジャー更新の検知）
  './unit/pdf-render.mjs',
  // プレビューの横のツリー: 経路の段は必ず返す・遅延読み込み・件数の枠と枠の外の経路・除外名も全部出す・roots の外は読めない
  './unit/file-preview-tree.mjs',
  // 可視化のメニュー（web/file-preview.mjs の vizMenuItems）: カード・新しいタブの行・保存版のタブが例外なく項目を組み立てる
  './unit/file-preview-viz-menu.mjs',
  './unit/file-access.mjs',
  // 審査モード: 全命令の通す/断る表・操作の一覧の許可・起動の条件・作業フォルダーへの閉じ込め・fake の台本の絞り込み
  './unit/review-mode.mjs',
  './unit/preview-links.mjs',
  // 文中の URL のリンク: 範囲の判定（ASCII の字まで）・リンクにする場所としない場所・行き先の一行と右クリックのメニューの項目
  './unit/url-links.mjs',
  // パスの自動リンク・画像の所在・ファイルの操作メニュー・OS で開く口（OS の窓は開かない）
  './unit/file-actions.mjs',
  // 短い知らせ（notify）: ✕ で消せる・載せている間とフォーカスが中にある間は消えない・離れたら 4 秒を数え直す・閉じた合図（onClose）
  './unit/toast.mjs',
  // 右パネルの枠（web/side-panel.mjs）: モードごとの部品・渡さない部品は隠す・可視化の ⋯
  './unit/side-panel.mjs',
  './unit/refresh-batch.mjs',
  './unit/command-reply.mjs',
  './unit/plus-host-transport.mjs',
  // ホストごとの口（web/host-connection.mjs）: 8 分類・失敗の形・手元／土台のクラウド／PC／口なし
  './unit/host-connection.mjs',
  // 複数ホストの口切替・デスクトップ口・解決・承認分離・HTTP 中継（web/desktop-host-transport.mjs・web/host-router.mjs）
  './unit/multi-host-router.mjs',
  // ホスト 2 台と画面 1 つ（#427）: ほかのホストの会話・チャンネル・画像・ToDo・エージェントがそのホストへ届き、手元のサーバーに触れない。直っていない所は報告の番号付きの XFAIL。B1_BROWSER_TEST=1（tests/browser/multi-host-screen.mjs）
  './unit/multi-host-screen.mjs',
  // ほかのホストの会話の書く操作を、そのホストへ送る（手元のデータを書き換えない。web/host-router.mjs と各口）
  './unit/remote-write-targets.mjs',
  // 入力欄の作業場所ポップのホスト一覧・メイン変更の 3 点の連動（web/workspace-hosts.mjs）
  './unit/workspace-hosts.mjs',
  // 本物の hostCapabilities 経由の childHosts 往復・古いホスト表示・新規 0 台・会話ごとの状態分離（web/workspace-place.mjs）
  './unit/workspace-place-roundtrip.mjs',
  './unit/plus-first-screen.mjs',
  // Plus のブラウザー版をリモートと同じ動きに（起動で最後の会話を開く・確かめられない worktree の警告を出さない）
  './unit/plus-browser-parity.mjs',
  './unit/plus-browser-access.mjs',
  // U-5-1: 旧リモート窓撤去後のワークスペース・会話復元・古いリンク解決・自分の中継の守り
  './unit/u51-restore-and-links.mjs',
  // 遅い命令・イベントループ・送信待ちの診断記録
  './unit/slow-log.mjs',
  // 会話を開いてから最新が見えるまでの印（web/history-open.mjs）: 遅い・古い行が先に見えたときだけ残す
  './unit/history-open.mjs',
  './unit/app-cpu-profile.mjs',
  './unit/session-list-delta.mjs',
  './unit/session-list-window.mjs',
  './unit/workspace-switch.mjs',
  // ワークスペースの切り替え中の帯の安全弁（web/workspace-switch-gate.mjs）: hold が外れないまま止まっても上限の時間で出す
  './unit/workspace-switch-gate.mjs',
  './unit/server-session-list-delta.mjs',
  // 起動の順（core/server.mjs）: 会話の一覧の組み立てが起動の途中で後ろの宣言を読まない（0.49.1-alpha.8 のチャットの一覧が出ない不具合）
  './unit/server-boot-order.mjs',
  // 外で作った会話を見る: 作成元の判定・Pleiad で続けた印・Antigravity の要約 DB（見本はすべて作り物）
  './unit/external-origin.mjs',
  './unit/antigravity-external.mjs',
  './unit/external-session-list.mjs',
  './unit/external-session-search.mjs',
  './unit/server-external-antigravity.mjs',
  './unit/server-external-startup.mjs',
  './unit/external-session-list-sync.mjs',
  // 組織を選んだデスクトップ: 種類の覚え直しを一覧が待たない・作る会話に所が付き、一覧と検索が狭まる（偽の Plus）
  './unit/desktop-workspace-kind.mjs',

  // computer use のオーバーレイと Esc: 窓・フェード・Esc の登録と解除・止める流れ・倍率の違うモニターの座標（偽の electron。OS の入力は送らない）
  './unit/computer-overlay.mjs',
  // computer use の main 側（desktop/computer/*）: キーの解釈・SendInput の中身・releaseAll・撮影の縮小・アプリの特定・service の列と止め方（偽の Win32。本物の入力は送らない）
  './unit/computer-native.mjs',
  // macOS のヘルパー通信・座標・入力の中断・platform の分岐（本物の OS 入力は送らない）
  './unit/computer-mac.mjs',
  './unit/header-entries.mjs',
  './unit/shortcut-labels.mjs',
  './unit/arc.mjs',
  './unit/motion.mjs',
  './unit/motion-switch.mjs',
  './unit/shown-state.mjs',
  './unit/motion-switch-browser.mjs',
  './unit/activity-strip.mjs',
  // mark 型ロゴの文書内シンボル化（web/brand-marks.mjs）: <use> の参照・1 回だけの取得・シンボルの登録・失敗後の取り直し
  './unit/brand-marks.mjs',
  // エージェントのロゴ: 委譲の候補のチップは種類ごとのロゴ、ロゴの表（web/agent-brands.mjs）は vite が束ねず client.mjs と同じ実体
  './unit/agent-logo-shared.mjs',
  './unit/bot-icon.mjs',
  // 会話別の agent-browser の設定ファイル・環境変数・指示（Chrome の中継の形の偽物。各 backend へ届く）
  './unit/agent-browser-env.mjs',
  './unit/agent-browser-lifetime.mjs',
  // Windows でデーモンを先に起こす（指紋・起こし直し・ターンの終わりの片付け・実物の CLI のパイプ）
  './unit/agent-browser-prestart.mjs',
  // pleiad_browser の骨組み: 鍵付きの口・プロフィールの削除後の形・agy の束ね
  './unit/browser-bridge.mjs',
  // Chrome への接続: A〜D の状態機械・無期限の待ち・確認の出し直し・OS の層が無いとき（偽の Chrome・偽の OS の層・偽の時計）
  './unit/chrome-connection.mjs',
  './unit/chrome-auto-allow.mjs',
  // Chrome の絞り込みの中継: 会話の窓の範囲・断る／真似る一覧・sessionId の持ち主・サイトの利用の確認（Fetch・window.open）・止める・鍵・agent-browser の本物の通し（偽の Chrome）
  './unit/chrome-relay.mjs',
  // 外のアプリから渡った URL が隠した窓に入ったタブを見える窓へ移す（判定と偽の Chrome での通し）
  './unit/chrome-external-tab.mjs',
  './unit/chrome-close-window.mjs',
  './unit/chrome-close-events.mjs',
  './unit/chrome-window-shots.mjs',
  './unit/chrome-close-confirm.mjs',
  './unit/chrome-panel-lifecycle.mjs',
  // スマホで端末内のページを描いている間は Chrome の映像を止め、外したら映し直す
  './unit/browser-unify-local-pause.mjs',
  './unit/chrome-pill-resume.mjs',
  './unit/browser-handoff-card.mjs',
  './unit/chrome-wait-card.mjs',
  // Chrome の操作待ち: 1 会話 1 枚・状態の差し替え・つながったら決着・wait の区切りと中断・ターンの外で戻したら続ける（偽の askPermission / 接続 / control）
  './unit/chrome-handoff.mjs',
  './unit/chrome-delegation.mjs',
  './unit/server-chrome-delegation.mjs',
  // Chrome を戻した続き（Issue #235）: 終わった委譲の子の続きのターンもタスクを動かし、1 回知らせる。名札・数えない・二度押し
  './unit/server-chrome-handoff-wake.mjs',
  // Chrome の窓の映像: 今のタブへの付け外し・ack の間引き・focus emulation の理由の数え方（ターンと映像。閉じてすぐ開き直しても残る）・タブの付け替え・rebind／forget／Chrome 側の detach・撮影を断つ口（suspend。見る前・開始の途中・会話の寿命）・見るだけ（偽の Chrome）
  './unit/chrome-screencast.mjs',
  // Chrome の窓の映像（サーバー越し）: chromeWindow イベントがホストの画面にもリモートの端末にも届く・接続の直後に今の分・hostCapabilities.chromeWindow・source: chrome の映像と view-only（偽の Chrome・parentPort の身代わり）
  './unit/server-chrome-screencast.mjs',
  // hand_to_user → 人が触ったタブ → 「AI に戻す」（サーバー越し）: 依頼のカード・「あなたが操作中」・人のタブを全部戻す releaseAll・待ちの決着（偽の Chrome・fake バックエンド）
  './unit/server-browser-handback.mjs',
  // 「AI に戻す」の残りの入口（サーバー越し・実の browser-unify）: PC の右の欄の札・スマホのアドレスバーの下の 1 行 → chromeResume → 待ちの決着
  './unit/server-browser-handback-row.mjs',
  // 会話ごとの専用の Chrome の窓: chrome.exe の最初の窓・画面の外の隠した窓・前面を返す・窓だけ閉じられた／Chrome が閉じた・popup・bringToFront の握りつぶし・focus emulation（ターンの間だけ）（偽の OS の層・偽の Chrome）
  './unit/chrome-windows.mjs',
  // エージェントの Chrome の窓の止める・引き継ぐ・戻す: 状態機械・一時停止中の断り・映像を断る・止めて人の送信で解く・窓を見える形に戻して前に出す／画面の外へ戻す・窓が閉じられた／Chrome が閉じた・押した位置（偽の OS の層・偽の Chrome）
  './unit/chrome-control.mjs',
  // 端末から Chrome の窓を操作する（第 7 段 C。by: 'device'）: 入力の変換は内蔵ブラウザーと同じ CDP・by: device の間だけ入力が通る・ページの大きさを合わせて戻す・窓は見せず映像も止めない・Chrome で開く（偽の Chrome・偽の OS の層）
  './unit/chrome-device.mjs',
  // Chrome の操作待ちと引き継ぐ・戻すの通し（第 7 段 C）: カードの「Chrome で操作する」→ 引き継ぐ・札の「任せる」→ 決着・先に引き継いでいたら操作中から・ターンの外なら「続けてください」が 1 回（偽の Chrome・偽の OS の層）
  './unit/chrome-handoff-flow.mjs',
  // エージェントの Chrome の窓の状態（web/chrome-control.mjs）: 一時停止中の帯と戻すボタン・押した位置の輪・スマホの帯の読み上げ・状態の置き場・会話の引き継ぎの行・記録（DOM の代役）
  './unit/chrome-control-ui.mjs',
  // 作業中に設定を変えた跡の行の文・記録の形・止めたことを見せない・送ったら予約を効かせる列
  './unit/settings-trace.mjs',
  // Chrome への接続の OS の層（Windows）: 確認の窓の見つけ方・前面化・閉じる・使えない OS・parentPort の往復（偽の Win32 の表）
  './unit/chrome-os.mjs',
  './unit/desktop-chrome-pill.mjs',
  // Chrome への接続（サーバー越し）: browser.chrome* の操作・chromeBrowser イベントはホストの画面だけ・使えない OS / Electron の無いホスト（偽の Chrome・parentPort の身代わり）
  './unit/server-chrome.mjs',
  // Chrome の OS の層をパイプの経路（無停止の更新）で作る: parentPort が無くても層ができる・chrome-os の依頼が main に届く・付け直しで求め直す・main が居ない間は失敗で返す
  './unit/chrome-os-link.mjs',
  // Chrome への ws を保持役の子が持つ（接続の子。パイプ・引き継ぎ・つなぎ手が居ない間・許可待ちの続き・版）
  './unit/chrome-link.mjs',
  // 接続の子から引き継ぐ Chrome への接続（入れ替わりで確認が出ない・確認待ちの続き・異常終了・接続の子が居ないとき）
  './unit/chrome-link-adopt.mjs',
  // 更新を越えるエージェントのブラウザー（中継の端点・隠した窓の持ち越し・引き継げなかった窓・main が居ない間）
  './unit/chrome-persist.mjs',
  // 設定 › ブラウザー › エージェントのブラウザー: 状態ごとの字とボタン・使えない環境（DOM の代役）
  './unit/chrome-settings.mjs',
  './unit/chrome-profiles.mjs',
  './unit/chrome-profiles-ui.mjs',
  './unit/browser-confirm.mjs',
  // 操作の権限（ブラウザー・コンピューター・使ってよいプロフィール）: 移行・書く順・AI の操作で関所が緩まない
  './unit/operation-access.mjs',
  // 会話の MCP の口を同じトークンで開き直す open({ token })（無停止の更新 2b-3）
  './unit/mcp-bridge-token.mjs',
  // 更新の入れ替わりの間に届いた MCP の呼び出しを保留して、準備が終わってから答える（Issue #386）
  './unit/mcp-boot-hold.mjs',
  // ターンの札（無停止の更新 2b-2）: ctx → 札 → 復元の往復・秘密の隔離・上限・知らない版の拒否・途中送信の形
  './unit/turn-card.mjs',
  // 設定 › コンピューターの操作: prefs の検査と既定・store の remember/forget・hostCapabilities.computerUse の判定・節の動き・setPref（docs/specs/desktop.md）
  './unit/computer-settings.mjs',
  // コンピューターの操作（pleiad_computer。docs/specs/desktop.md）: アプリの判定の順・禁止の一覧・印の行・座標・スクショの保存
  './unit/computer-policy.mjs',
  // ロック: 1 つだけ・FIFO・待ちの上限・待ちを分ける・中断で抜ける・委譲の子へ貸す・止めた印
  './unit/computer-lock.mjs',
  // main への口（parentPort）: computer-* のメッセージの形・id での応答・エラーの code・ハートビート・偽の driver
  './unit/computer-driver.mjs',
  // main への口（core/main-port.mjs）: parentPort の素通し・main が居ない起動・つながっていない口・差し込める形
  './unit/main-port.mjs',
  './unit/process-exit.mjs',
  // 裏の作業の子プロセス: 止めても終わらない子でも期限で戻る・数える・taskkill は非同期・pleiad_shell と `!` は変えない
  './unit/process-background.mjs',
  // 子の起動を起動専用プロセスへ（core/spawn-pool.mjs・spawn-helper.mjs）: 遅い起動で主ループが止まらない・結果は今までと同じ・起動前の kill・期限・taskkill が遅い起動の後ろで待たない・鍵なしでパイプを受け継がない・死・killUnder が待つ
  './unit/process-offload.mjs',
  // 場所ごとの見張り: 止めても終わらない子を数える・生きている間は新しく始めない・続く時間切れで休む・同じ種類は 1 本に合流
  './unit/place-guard.mjs',
  // git の裏の作業の見張り（偽の git）: 止まらない git は BUSY・続く時間切れは REST・同じ種類は 1 本・隠し ref の片付けは 1 回・撮影の口が無い
  './unit/git-background-guard.mjs',
  './unit/opencode-server-exit.mjs',
  // main とサーバーを結ぶ名前付きパイプの口（段階 1 の 1-2）: 符号化・行の分け方・握手の拒否・往復と順序・大きなバイナリー・切断と再接続・別プロセスのサーバー
  './unit/main-link.mjs',
  // ターンの保持役の本体（段階 2 の 2a）: 切断と付け直し・控えの渡し直し・読まない親でも詰まらない・detach 後は転送しない・記録の上限・印と ack・終わり方・木ごとの強制終了・idle
  './unit/holder-core.mjs',
  // ターンの保持役の握手と名前（段階 2 の 2a）: secret・規約の版の不一致・握手前の操作・世代の並走・二重起動の防止・launchHolder の Job の分岐
  './unit/holder-handshake.mjs',
  // ターンの保持役の本物のプロセス（段階 2 の 2a）: 起こした側が終わっても残る・秘密のファイルとログ・同時に起こしても 1 つ・shutdown・idle・後に残らない
  './unit/holder-process.mjs',
  // main が居ない間の機能ごとの扱い（段階 1 の 1-5）: secret の待ち・computer use の停止・screencast・os-open・openExternal・猶予
  './unit/main-away.mjs',
  // 橋: MCP の面・座標の基準・ゲートの順・アプリの承認・止める・ロック画面・画像の渡し方（偽の driver）
  './unit/computer-bridge.mjs',
  // wait_until: 画面の差分で静止を待つ・決定モデル（偽の OpenRouter）に聞く・キーが無い／前面が禁止のアプリ／聞けなかったとき（偽の driver）
  './unit/computer-wait-until.mjs',
  './unit/computer-wait-until-plus.mjs',
  // サーバー越し: 承認カードの payload・スクショの保存と配信・computer.state・computerStop・委譲の子の承認（fake + 偽の driver）
  './unit/server-computer.mjs',
  './unit/modes.mjs',
  // git の動き: 状態・差分の解析、コマンド結果からのタイムライン（ブランチ・コミット・PR）、残った隠し ref の片付け（一時リポジトリ）
  './unit/git-info.mjs',
  './unit/git-info-index-mtime.mjs',
  './unit/git-pr.mjs',
  // 会話の PR の覚え書き・状態の読み取り（偽の gh）・サーバー越し（委譲した子の PR が親の一覧に合流する）
  './unit/git-prs.mjs',
  './unit/server-prs.mjs',
  './unit/git-history.mjs',
  './unit/git-panel-load.mjs',
  './unit/git-graph.mjs',
  './unit/git-diff.mjs',
  './unit/git-panel-html.mjs',
  './unit/server-git.mjs',
  './unit/server-git-panel-load.mjs',
  // git の動きの画面: 要約行・委譲カードの変更の行・したことの行・差分の面（色なし）・右パネルの表（gitSlots）
  './unit/git-view.mjs',
  // worktree の画面: 競合を知らせるチップと面・会話の中の静かな 1 行・残っている worktree の操作と結果の行・取り込みの依頼文
  './unit/worktree-view.mjs',
  // worktree: 作成と失敗の巻き戻し・片付けの判定・使用中は消さない・ジャンクションを外してから消す（リンク先が残る）・退避の隠し ref・台帳と git の突き合わせ（一時リポジトリ）
  './unit/worktrees.mjs',
  // worktree の片付け（後半。上の worktrees の続き・同じ準備 tests/lib/worktrees-env.mjs）: 掴まれて消せない・半分消えた・フォルダーだけ残った・登録だけ外れた形・消す直前に畳む・台帳の形が違えば触らない・退避の隠し ref・片付けの範囲・退避の掃除の起こし方・やり直しの間隔（一時リポジトリ。git を直列に起こす数が多いので前半と分けて別の worker に並べる）
  './unit/worktrees-remove.mjs',
  // scripts/worktree-remove.mjs: Pleiad の外で作った worktree を、中のリンクを外してから消す（リンク先が残る・外せなければ消さない・本体と通常のフォルダーには触れない。一時リポジトリ）
  './unit/worktree-remove-script.mjs',
  // worktree の片付けの改修: cherry-pick・rebase の取り込み判定・無視された生成物を残す・リンクを外せなければ消さない（一時リポジトリ）
  './unit/worktrees-cleanup.mjs',
  // worktree の残り（Issue #728）: origin/<base>・upstream・取り込み先のリモートでの取り込みの判定・squash の PR（gh の代わり）・広げた生成物・作業のメモの置き場・台帳の外（人が押したときだけ）・終わった子の会話を全部戻す・本体から・1 つの失敗で止めない・残した理由。未コミット・手元だけのコミット・使用中は残る（一時リポジトリと手元の bare）
  './unit/worktrees-leftovers.mjs',
  // worktree の自動の片付けが起こす git を減らした分: 束ねた判定が昔の判定（1 つずつ）と同じ・変わっていなければ 0 本（index の書き換えでも外れない）・取り込めば消える・カウンターと記録・only は指した場所だけ（一時リポジトリ）
  './unit/worktree-sweep-lean.mjs',
  // worktree（サーバー越し）: ぶつかりの判定・明示的な作成（予約・取り消し・戻す）・委譲の isolate・完了通知と pleiad_task_status の作業場所の行・取り込み後の片付け・退避と作り直し
  './unit/server-worktree.mjs',
  // worktree を会話・委譲・画面につなぐ層: ぶつかりの判定・委譲で isolate が指定されたか・子の完了と片付け・準備中は消さない・残りの絞り込み・cwd を戻す・退避と作り直し
  './unit/worktree-host.mjs',
  // worktree の自動の片付けの走らせ方: ターンの終わりは触った作業場所だけ・全部の間隔の下限と後追いの 1 回・パネルの間隔・重ならない・まとめて 1 回
  './unit/worktree-sweeper.mjs',
  // 起こした子の追跡（worktree を消す前に cwd が中のものを子孫ごと止める）: cwd の絞り込み・プロセス表の子孫・pid 使い回し・保持役の子
  './unit/proc-track.mjs',
  // テストが本体の git に worktree を残さない守り（run.mjs の各テストの後の検査・PLEIAD_WORKTREES=off）: 増えた作業場所を見つける・他の worktree は数えない・off では作らない
  './unit/worktree-leak-guard.mjs',
  // 委譲の子の worktree: 子への指示・完了通知と status の「作業場所」の行・isolate の検査・ツールの定義
  './unit/agent-tasks-workspace.mjs',
  // 操作の一覧（core/ops/）: 権限の表（主体 × 危険度 × 会話の承認モード）・関所の順序と定義の検査・載せ忘れの lint（WS のコマンドと prefs のキーのラチェット）・
  // 一覧の中身（snapshot・文の量・主体ごとの見え方・伏せ字・辞書・JSON Schema）・WS の invoke をサーバー越しに
  './unit/ops-policy.mjs',
  './unit/workspace-ops.mjs',
  './unit/ops-registry.mjs',
  './unit/workspace-belongings.mjs',
  './unit/host-scoped-merge.mjs',
  './unit/status-rename-repair.mjs',
  './unit/status-renames.mjs',
  './unit/statuses-workspaces.mjs',
  './unit/sidebar-status-workspaces.mjs',
  './unit/status-workspace-claim.mjs',
  './unit/ops-coverage.mjs',
  // バックエンドの契約: 能力の印の明示・記述・性質ごとの契約の試験・runArgs の絞り込み・配達物の証拠の照らし方・対応表（静的）
  // （全エージェントに共通の試験 backend-common は下: 基本の流れ・中断・エラー・再起動の後の続きと、配達物が届くこと）
  './unit/backend-contract.mjs',
  // 「CLI のログイン」のカードの［ログアウト］は能力の印 logout で決める（外せない OpenCode は端末のコマンドを案内する）
  './unit/agent-logout-mark.mjs',
  // 公開文書（site/docs）の生成に使う core/ の一覧（site/tools/docs-sources.mjs）: 依存を辿った閉包と一致・相対 import だけで閉じる
  './unit/docs-source.mjs',
  './unit/backend-registry.mjs',
  './unit/managed-host.mjs',
  './unit/backend-test-env.mjs',
  './unit/context-owner-capability.mjs',
  './unit/devin-models.mjs',
  './unit/devin-acp.mjs',
  './unit/process-tree.mjs',
  './unit/acp-client.mjs',
  './unit/acp-held-conversation.mjs',
  './unit/fake-agy-acp.mjs',
  './unit/devin-variants.mjs',
  './unit/devin-metadata-sessions.mjs',
  './unit/devin-config.mjs',
  './unit/mcp-off-home.mjs',
  './unit/devin-normalize.mjs',
  './unit/devin-meter.mjs',
  './unit/server-devin-meter.mjs',
  './unit/devin-compaction.mjs',
  './unit/devin-subagents.mjs',
  './unit/acp-record-merge.mjs',
  './unit/acp-bubble-split.mjs',
  './unit/devin-usage.mjs',
  './unit/devin-grok-auth.mjs',
  './unit/server-devin.mjs',
  './unit/server-devin-config.mjs',
  './unit/server-devin-backend.mjs',
  './unit/server-grok.mjs',
  './unit/grok-backend.mjs',
  './unit/grok-usage.mjs',
  './unit/grok-meter.mjs',
  // Devin・Grok のモデルの一覧の置き場（models() の TTL キャッシュ）: 取りかけの分け合い・失敗は覚えない・強制の取り直し
  './unit/backend-model-cache.mjs',
  './unit/backend-common.mjs',
  './unit/server-pleiad-agent.mjs',
  // エージェントの種類の漏れの lint（tests/lint-agents.mjs。core/backends/ の外）: id の直書きのラチェット・backend-allow の印の数と死んだ印・一覧への入れ忘れ・README・AGENTS.md の一致
  './unit/agents-lint.mjs',
  // 子を起こす API の lint: 口（core/process.mjs・desktop/process.cjs）の外で直に読むファイルを増やさない
  './unit/child-process-lint.mjs',
  // 置き場の直書きの lint（tests/lint-data-paths.mjs）: データ置き場・実行場所の既定は core/paths.cjs だけが決める（#134）
  './unit/data-paths-lint.mjs',
  // 直書きの待ち時間の lint（tests/lint-magic-numbers.mjs）: ファイルごとの件数が基準より増えない（減るのは許す。#307）
  './unit/magic-numbers-lint.mjs',
  // 切り替えの動きの lint（tests/lint-motion.mjs）: 口（web/motion.mjs）の外の hidden・display・ダイアログ・animate・reduced の判定・長さの直書きを増やさない（Issue #184）
  './unit/motion-lint.mjs',
  // Windows の標準の道具（whoami・icacls・taskkill・tasklist・powershell・cmd）は System32 の絶対パスで呼ぶ（core/win-system.mjs）: システムのフォルダーの決め方・PATH の先頭の同名の道具に当たらない・core/ に名前だけの呼び出しを残さない
  './unit/win-system-tools.mjs',
  // OpenCode（身代わりの opencode serve）: 語彙・ツール・承認・質問・Pleiad の MCP の中継・シェルの環境変数・途中送信・中断・失敗・サブエージェント・圧縮
  './unit/server-opencode.mjs',
  './unit/opencode-parts.mjs',
  // OpenCode の上限と再試行の待ち: retry の読み方・解除時刻・写し替え・振り分けで外して戻す
  './unit/opencode-retry.mjs',
  // 同じくターンと圧縮で通しで（身代わりの opencode serve）: limited で終える・待ちの表示・明けたら running・待ちの間の中断
  './unit/opencode-retry-turn.mjs',
  // OpenCode の会話で Pleiad がそろえる Hooks（Claude Code の形。ツールの前後・発言の前・終わりの前）
  './unit/server-opencode-hooks.mjs',
  // OpenCode に Pleiad が担当するコンテキストを渡す: そのターンだけの専用のサーバー・止め方の環境変数・写した設定の置き場・pleiad_context の中継・担当の組み合わせ
  './unit/server-opencode-context.mjs',
  './unit/ops-surface.mjs',
  // 操作の一覧の中身（会話・設定・委譲）・MCP の生成器と橋・pleiad_control の 3 つのエージェントへの渡し方・サーバー越しの HTTP と権限の配線・CLI と pleiad mcp
  './unit/ops-sessions.mjs',
  // delegation.tasks の tree: 記録を全部読まず索引で子孫だけを引く・返す行と順は全件をなめたときと同じ・親を複数まとめて指定
  './unit/ops-delegation-tree.mjs',
  // 会話・選べるもの・委譲の続き（sessions.new・abort・setTurnSettings・agents.*・delegation.retry ほか）: 危険度・人だけの項目・画面と AI の形・理由の記録・自分の子だけ
  './unit/ops-conversations.mjs',
  // 別の会話への送信（sessions.send）・送信待ちの取り消しと送り直し・既読: 強さの比べ方・歯止め・送り手の印
  './unit/ops-send.mjs',
  './unit/sessions-send-bot.mjs',
  './unit/server-ops-send.mjs',
  // pleiad CLI の起動口: 会話のシェルの PATH・外の AI の MCP の設定（app.cliSetup）・起動口の改行・デスクトップ版の同梱
  './unit/cli-launcher.mjs',
  // 設定を書く(settings.set): 全設定 × 全主体の判定・値の検査・承認カードと受領証・bypass で承認なし・束縛なしの NEEDS_UI（身代わりのサーバー）
  './unit/ops-settings.mjs',
  // Pleiad の Skills と指示のアカウントの層: 作る・直す・消す・入れる/切る・渡す場所・層の重ね・全エージェントへの渡し方・同期
  './unit/pleiad-skills.mjs',
  // Pleiad の Skills・指示の操作（context.*PleiadSkill・scope）: 承認カード（AI）と人の画面・riskOf・承認後に一度だけ書く
  './unit/ops-pleiad-skills.mjs',
  // Pleiad の Skills と指示の層（サーバー全体）: fake と Codex の会話へ届く・渡す場所・この PC が勝つ・前の版の保存を書き換えない
  './unit/server-pleiad-skills.mjs',
  './unit/setting-change-ui.mjs',
  // MCP・Hooks・コンテキスト・リモートの操作: agent への伏せ字・伏せ字の書き戻し・guarded と riskOf
  './unit/ops-mcp-hooks.mjs',
  './unit/ops-session-work.mjs',
  './unit/ops-mcp.mjs',
  './unit/control-delivery.mjs',
  './unit/ops-control.mjs',
  './unit/ops-cli.mjs',
  // 設定の変更の承認: 待たずに返る・期限なしのカード・結果を会話へ届ける（ターンの終わり・中断・途中送信・置き換え・聞き直し・再起動）
  './unit/server-setting-approval.mjs',
  // 委譲の子が出した承認の結果の届け先: 子のタスクが終わっていれば依頼元の会話へ、動いていれば子へ、再起動の取り下げも同じ
  './unit/server-setting-approval-delegated.mjs',
  // 途中切り替えに対応しないエージェントの承認モード: 走っている間の変更は次のターンへの予約（nextSettings）になる（#147）
  './unit/server-mode-next-turn.mjs',
  // 作業中の設定の変更: 予約・［今すぐ変える］（止めずに／止めて続ける）・送ったら適用・跡の行
  './unit/server-live-settings.mjs',
  // 止まっている会話から送った予約: 一致すれば消え、違えば残り、書き込みと重なっても同じ値は残らない
  './unit/server-send-reservation.mjs',
  // 予約したモデルは一覧が縮んでも backend へ届く。選ぶとき（setTurnSettings）の確かめは一度だけ取り直す
  './unit/server-reserved-model.mjs',
  './unit/server-send-model.mjs',
  './unit/server-ops.mjs',
  './unit/sessions-search-op.mjs',
  './unit/agent-tasks.mjs',
  './unit/agent-tasks-silence.mjs',
  // 子の再試行の待ち: waiting と回ごとの知らせ・pleiad_task_wait・上限で止まった子の limit と指示の保留
  './unit/agent-tasks-retry.mjs',
  './unit/agent-tasks-auth-switch.mjs',
  // 互換接続先の output anyOf エラー: 画像に触れた後でも自動の振り分けだけ新しい会話へ任せ直す
  './unit/agent-tasks-output-reroute.mjs',
  './unit/agent-tasks-limit-background.mjs',
  './unit/task-command-notice.mjs',
  './unit/agent-tasks-command-settle.mjs',
  // 記録の索引: kick・running()・busy・list(owner)・descendants が、完了済みの数千件をなめず動きのある行と親の会話ごとの表だけを引く（全件をなめた版と同じ答え・順番。載せ漏れは監査が直す）
  './unit/agent-tasks-index.mjs',
  // 委譲の保存障害: rename のやり直し・閉じない・障害中の読み取り・requeue を書かない・再起動後の pending の送り直し（失敗は注入）
  './unit/agent-tasks-storage.mjs',
  './unit/agent-tasks-command-storage.mjs',
  // 完了通知: 受け取り済み（read）は送らない・同じ親の分は 1 つにまとめる・走っているターンへ渡す（steerable）と送り直し・途中送信の条件
  './unit/agent-tasks-notice.mjs',
  // 完了・無音通知は親が受け取った時点で settling から外れ（sent を先に保存）、ターンの終わりまで無停止の更新の引き継ぎを待たせない
  './unit/agent-tasks-notice-accepted.mjs',
  // 追加指示（pleiad_task_send）を走っている子のターンへ途中送信で渡す: 受理・合図・捨てられた・合図なし・順序・止めた後
  './unit/agent-tasks-steer.mjs',
  // 付け直した委譲の子（無停止の更新 2b-7）: 起動の復元で interrupted にせず、結果の確定を引き継ぐ（手を離した側は書かない・途中送信の claim・あきらめ・取り消し）
  './unit/agent-tasks-adopt.mjs',
  // 中断で委譲タスクを止める: 届いていない結果を捨てずに返す・取り消したものを返す・cancel は終わったタスクの通知を止めない・再起動で止まったもの
  './unit/agent-tasks-interrupt.mjs',
  './unit/agent-tasks-end-notice.mjs',
  // 完了通知の出来事の行と「結果」「エラー」の段落: 結果を書かずに止まった回に前の結果を出さない・動いている子の返答は 1 度だけ
  './unit/task-notice-events.mjs',
  './unit/server-delegation-notice.mjs',
  // 人が子の会話へ直接送った発言: 履歴の「あなた」の印・出来事の印・完了通知の出来事に載る人の指示
  './unit/server-human-sent.mjs',
  // 止まった委譲の子が外から起きた: 人の送信・続けて 2 件・再開で、タスクが running → completed、止まったら 1 回知らせる
  './unit/server-task-wake.mjs',
  // 追加指示を走っている子のターンへ途中送信で渡す（fake の bg 台本。合図あり・なし、受理されない、結果不明、捨てられた、合図なし）
  './unit/server-delegation-steer.mjs',
  // ACP の子（Devin）への追加指示: 受理後の決着（渡った合図で delivered・既読不明は dropped で送り直さない）を指示の状態に反映する
  './unit/server-delegation-steer-acp.mjs',
  // acp-steer の単体: 受理後の決着の合図・早期拒否・drain・受理前の合図なし。normalize の分割 user チャンク連結と Grok の途中送信の user 行の置き場
  './unit/acp-steer.mjs',
  './unit/background-model.mjs',
  // 委譲の行: running は終わっていない・通知が届いていない短い行だけ。会話の分は agentTasks の tree・taskIds で読み、running を重ねる
  './unit/task-cards.mjs',
  // スレッドの会話の木は 1 回の要求にまとめる（会話の数だけ agentTasks を出さない。Issue #466）
  './unit/task-tree-batch.mjs',
  './unit/work-support-lifecycle.mjs',
  // 通知から別のワークスペースのチャンネル・スレッドを開くときは、先にその所へ切り替える（開いたまま書いても安全網に断られない）
  './unit/notice-workspace-switch.mjs',
  './unit/server-running-slim.mjs',
  './unit/task-instructions.mjs',
  // 委譲した子の詳細: ツールだけの発言を本文が来るまで 1 つにまとめる・変更の記録の行（新しい順・項目・誰がの訳）
  './unit/tool-turns.mjs',
  './unit/change-log.mjs',
  // 作業の詳細: 走っている子の出来事（loadSession の live）を仮の発言に畳む・詳細とメインパネルが発言の描き方を共有する
  './unit/stream-messages.mjs',
  './unit/child-first-message-sender.mjs',
  './unit/child-modal-watch-order.mjs',
  './unit/live-snapshot.mjs',
  // 委譲ツール（pleiad_agents）の AI 向け戻り形: routing 要点・send・list・status・wait・delegate と画面互換
  './unit/agent-task-replies.mjs',
  './unit/server-agent-tasks.mjs',
  // 承認が片付いた知らせ（permissionSettled）: 子と中継の複製の id ごと・中断でも・片付いた承認への答えは ALREADY_RESOLVED・画面の配線
  './unit/server-permission-settled.mjs',
  './unit/server-closed-questions.mjs',
  // ターンを越えて残る承認の待ち（outlivesTurn）と待ち一覧での中身の差し替え
  './unit/server-permission-update.mjs',
  // 委譲の子に裏の作業が残るとき: 終わらないコマンドも自動停止しない・サブエージェントは止めない・端末は待たない（子にも親にも）
  './unit/server-delegation-background.mjs',
  // pleiad_shell のジョブが会話の塞がっている間に終わっても、終わりの知らせを捨てず、空いた直後に 1 回だけ渡す
  './unit/server-shell-end-held.mjs',
  './unit/server-shell-end-wake.mjs',
  // 委譲の子の再試行の待ちと上限: 長い待ちは waiting と 1 回の知らせ・短い待ちは起こさない・上限で止まった子の解除の見込みと指示の保留
  './unit/server-delegation-retry.mjs',
  // 依頼元が子のエージェント・モデル・思考の強さを pleiad_task_send で替える（走っている子・走っていない子・断る場合・記録）
  './unit/server-delegation-settings.mjs',
  // 委譲の設定の保存: 古い版の画面からの保存を断る・保存と断りを履歴（routing-history.jsonl）に残す・履歴は上限で古い側を捨てる
  './unit/server-routing-history.mjs',
  './unit/server-delegation-model-name.mjs',
  // 依頼元が子の Claude のアカウントを pleiad_delegate・pleiad_task_send の account で選ぶ（pleiad_usage の名前・断る場合・次のターンから・記録）
  './unit/server-delegate-account.mjs',
  // 委譲の結果に選ぶ返答: Stop フックの続き（調べものだけ）は飛ばす・中身の仕事をした続きは選ぶ（Claude の transcript の印）
  './unit/delegation-result.mjs',
  // 委譲の子の履歴が一時的に読めない（Codex の 1546 disk I/O error）: 0.5・1・2 秒で読み直す・読めなければ流れた返答で注意書き付きの完了・ターン用の app-server の終わりを待つ
  './unit/history-retry.mjs',
  './unit/server-delegation-history-retry.mjs',
  // 委譲先の自動選択: 規則・段・使用量で飛ばす・Claude のアカウント・自動選択のモデル（偽の fetch）・使用量の取り置き
  './unit/delegation-routing.mjs',
  // 同じく仮想のキー Pleiad Plus: 中継の口へ ID トークンで送る・誤りの code・credit_exhausted の記憶・待ち時間（偽の Plus）
  './unit/delegation-judges-plus.mjs',
  // 同じくサーバー全体: kind の検査・自動で選んで子を作る・記録・設定とキーの口（偽の自動選択のモデルと偽の agy）
  './unit/server-delegation-routing.mjs',
  './unit/server-delegation-routing-settings.mjs',
  './unit/server-delegation-routing-folder.mjs',
  // 仕事を始める前に断られた子を次の候補へ任せ直す: 任せ直す・痕跡があれば替えない・回数の上限と記録
  './unit/server-delegation-reroute.mjs',
  // 会話の自動選択（autoPick）: 入れる・切って元に戻す・上限で次の候補へ・承認モードは選ばない・新しい会話
  './unit/server-auto-pick.mjs',
  // 夜の整理の設定は bot ごと（bot.memory）: 1 つでも ON なら ON・全部止めたら paused・時刻は最早・ON でない bot には書かない
  './unit/memory-learn-bots.mjs',
  './unit/memory-learn-slots.mjs',
  // 委譲の画面の 1 回の組み立てで、同じエージェントのモデル一覧は 1 回だけ引く（偽の Devin の起動回数で確かめる）
  './unit/server-delegation-models-share.mjs',
  './unit/server-delegation-effort.mjs',
  // 同じく画面: 委譲カードの理由・内訳の文、やり直しの候補の並び、設定の差分（web/delegation-routing-view.mjs）
  './unit/delegation-routing-view.mjs',
  './unit/delegation-effort-view.mjs',
  './unit/delegation-order.mjs',
  // 設定 › 委譲の読み込み: 未読込は偽の OFF でなく場所取り・初回の失敗は再試行・取り直しは前の値のまま
  // 設定 › 委譲「委譲先の自動選択に使うキー」: 登録欄を開いたまま別の行を選ぶと畳んで印が動く
  // Pleiad の指示: 担当によらず届く・依頼元と子で違う・足した指示・既定の編集・前の版のスイッチ・Codex のロード済みスレッド
  './unit/server-added-context.mjs',
  './unit/usage.mjs',
  // Claude の使用量: 開始時点の累計（cost-state）からの差分・resume 前の読み取り・既存の記録の移行（写し・冪等）
  './unit/claude-usage-delta.mjs',
  './unit/antigravity-usage.mjs',
  // Antigravity の受動の照会: auth.status/models は agy を起こさず、usage は --print の保証内のみ・未ログインで以後は起こさない
  './unit/antigravity-passive.mjs',
  // 会話のヘッダーの使用量のチップ（web/header-usage.mjs）: 枠の選び方・アカウント・上限・グループのまとめ
  './unit/header-usage.mjs',
  './unit/conversation-usage.mjs',
  './unit/header-usage-ui.mjs',
  // 取れなかった行は前回の枠を引き継ぐ（札・一覧・設定で同じ値）。設定の「使用量」は取り直しの間も前の表示を残す
  './unit/usage-carry.mjs',
  // 使用量が読めないとき: トークンが無ければ再ログインの案内・前回の値を残して「◯分前」・失敗のログは 1 行・読む間隔を延ばす
  './unit/usage-failures.mjs',
  './unit/effort.mjs',
  './unit/composer-agy.mjs',
  // モデルの一覧の「ほかのモデル」の分け方（Claude は系統ごとに新しい版だけを上に）
  './unit/composer-labels.mjs',
  // 設定の面の使用量の棒は、使用枠を決める行に 1 本だけ（アカウントの行があればそこだけ・互換の接続先では出さない・エージェントの一覧も同じ）
  './unit/composer-usage-placement.mjs',
  // 互換の接続先（保存・確認・キーを出さない・env と Codex の上書き）。偽の互換 API とだけ話す
  './unit/compat-endpoints.mjs',
  // API キーの置き場（設定 › API キー）: 移行（同じ値は 1 件・違う値は別の件・登録済みの所だけ引き継ぐ・冪等・保留）・値を出さない・古い置き場にも書く・確認・接続先の keyRef
  './unit/api-keys.mjs',
  // API キーのコマンドをサーバー越しに: 引数とエラー・使う側へのイベント・通話中の差し替え／使わない／削除で通話が切れる・値が出ない
  './unit/server-api-keys.mjs',
  // 仮想のキー「Pleiad Plus」: 選べる使い道・useEndpoint の表・秘密に書かない・ログインの自動選択・credit_exhausted
  './unit/api-keys-plus.mjs',
  // 組織の作業場所の仮想のキー「Pleiad Plus」: judge・computer・voice は券で /v2/proxy、個人は /v1 のまま、失敗は個人へ落とさない
  './unit/api-keys-plus-workspace.mjs',
  './unit/plus-billing-unavailable.mjs',
  // 設定 › 委譲「委譲先の自動選択に使うキー」が返す形（via・hasKey・keyRef・plus の状態。値・トークンは出さない）
  './unit/delegation-settings-plus.mjs',
  // 秘密情報と変数: 置き場（値を出さない・使えない名前・渡す場所の勝ち負け・worktree・.env・origin の照合・伏せる・Claude のシェルへ渡すファイル）
  './unit/secrets-store.mjs',
  // 秘密情報の層: API キーを一覧へまとめる（台帳は変えない）・アカウントの層・この PC が上書き／外すと戻る・層を移す・壊れた台帳・前の版・同期の口・AI の門・値を出さない
  './unit/secrets-layers.mjs',
  // 渡す場所の判定が引く git の本体のフォルダーの覚え: 覚えた間は git を起こさない・期限と消失で捨てる・答えは覚えない場合と同じ
  './unit/repo-root-memo.mjs',
  // 秘密情報と変数をサーバー越しに: 操作と権限・ターンのシェルへ渡す・画面へ出る前に伏せる・`!` の行・入力のカード・サイトでの入力
  './unit/server-secrets.mjs',
  // リモート接続の暗号・フレーム・チャネル（core/remote/）。Noise の公式ベクトルと、メモリの管でつないだ往復
  './unit/remote-noise.mjs',
  './unit/remote-browser-shell.mjs',
  './unit/remote-browser-static-bundle.mjs',
  // タスクから会話を始める口: PC とクラウドのホストの本人確認・券の頼み先
  './unit/remote-task-links.mjs',
  './unit/remote-pairing-vectors.mjs',
  // ペアリングの QR の読み書き（Kotlin・Swift と同じベクトル）と、アプリの入れ方の QR を読んだときの言い分け
  './unit/remote-pairing-payloads.mjs',
  './unit/remote-frames.mjs',
  './unit/remote-channel.mjs',
  // 互換の接続先のモデルの表示名（anthropic/ と [1m]）・検索（AND・件数の上限・自由入力）・display_name の保存と旧形式
  './unit/compat-models.mjs',
  // 入力欄の設定のチップ: フォルダーの一覧（listDirs）・「既定」の解決・エフォートの既定の段
  './unit/composer-settings.mjs',
  // アカウント別のモデル一覧の画面配線（委譲表示・bot ページ・スレッド入力欄）
  './unit/web-account-models.mjs',
  './unit/context-transports.mjs',
  // 外部 MCP の接続の鍵: 起動ごとに変わる値では変わらず、${env:…} の参照先を変えたら変わる
  './unit/context-key.mjs',
  './unit/context-warm.mjs',
  './unit/context-lazy.mjs',
  // 外部 MCP の中継の本文の上限: 読む間だけ効き、長い起動・ツールの答えを切らない
  './unit/context-bridge-timeouts.mjs',
  // 外部 MCP のツール宣言予算・優先度選択・汎用ツール（mcp_search・mcp_call）
  './unit/context-mcp-overflow.mjs',
  // 保持役の MCP の口（core/context-mcp-held.mjs）の閉じ方: 止める・記録を捨てる・手を離す
  './unit/context-mcp-held.mjs',
  // 起動で拾った MCP の子を、付けてから止める（本物の保持役と使い捨ての子。付けずに kill すると保持役が捨てて残り続けた）
  './unit/context-held-stop.mjs',
  // 保持役の口が切れてつなぎ直された後も、会話の終わりで MCP の子と孫が止まる（#238）
  './unit/context-held-relink.mjs',
  './unit/context-paging.mjs',
  './unit/mcp-orphans.mjs',
  './unit/worktree-mcp.mjs',
  './unit/context-runtime.mjs',
  // 外部 MCP の認証（担当が Pleiad のとき）。秘密の置き場、OAuth はローカルのモックの認可サーバー・MCP だけと話す
  './unit/mcp-secret-store.mjs',
  './unit/secret-pending-recover.mjs',
  './unit/secret-warmup.mjs',
  './unit/mcp-oauth.mjs',
  './unit/mcp-oauth-more.mjs',
  './unit/mcp-registry-more.mjs',
  // userData の移動の手順（desktop/identity-move.cjs。#134 の S0。mac の新しい id の版の起動へは desktop/mac-migration.cjs が配線する）
  './unit/identity-move.mjs',
  // mac の橋（#134 の PR-4m）: pleiad-mac.yml・確かめ・入れ替え・巻き戻し・--pleiad-legacy-secrets
  './unit/mac-bridge.mjs',
  // mac の橋の署名つき通し試験（.github/workflows/mac-migration-test.yml）の組み立て: 試験用の id・置き場の隔離と焼き込み・feed
  './unit/mac-migtest.mjs',
  // mac の N+1（#134 PR-7m）の配布: pleiad-mac.yml の組み立て・N の zip の付け直し（sha512）・latest-mac.yml を N に止める検査・feed の読み分け
  './unit/mac-bridge-release.mjs',
  './unit/mac-feed-channels.mjs',
  // mac の N+1（#134 PR-6 の mac）: 名前と userData・秘密の書き直しの各道（子・鍵束・入れ直し）・片付け
  './unit/mac-migration.mjs',
  // MCP のツール名の長さ（バックエンドが見る名前は 64 字まで。ply_ → pleiad_ の付け替え後も）
  './unit/mcp-tool-name-length.mjs',
  // データ置き場を共有する 2 つのプロセス。本物の子プロセスを 2 本起動する
  './unit/mcp-oauth-processes.mjs',
  './unit/desktop-updates.mjs',
  // 更新のチャンネル（α 版）: タグとフィードの名前・チャンネルごとの Release の選び方（β と安定版は α を選ばない）・α を外しても前の版に戻らない
  './unit/alpha-channel.mjs',
  './unit/desktop-lifecycle.mjs',
  // 更新のノート（前に入っていた版の記録・途中の版のノートの切り出しと取得・版の比較）
  './unit/update-release-notes.mjs',
  // 設定 › バージョンと更新 › リリースノート（web/release-notes.mjs）: 節・畳み・ページング・本文（DOM の代役）
  './unit/release-notes.mjs',
  // 設定 › バージョンと更新の画面（web/updates.mjs）: スイッチ・状態の 1 行の role と aria-live・進みの通知での一覧の引き継ぎ（DOM の代役）
  './unit/updates-view.mjs',
  './unit/release-startup-gate.mjs',
  './unit/retry-on-codesign-timestamp.mjs',
  // 自動更新の確かめ: latest.yml の sha512・方針（update-trust.json）で無署名・発行元・固定の指紋を受け入れる・改ざんは止める・CLOSE を必ず呼ぶ・
  // リリースのビルドの署名の方式（none を含む）と無署名の前の橋渡しの確かめ（偽の koffi。Windows では本物の koffi の呼び出しも）
  './unit/desktop-update-signature.mjs',
  './unit/desktop-store.mjs',
  './unit/desktop-exit-dialog.mjs',
  // pleiad://plus/enable|disable リンクの解析（desktop/plus-link.cjs。desktop-exit-dialog が argv と second-instance の通しを見る）
  './unit/desktop-plus-link.mjs',
  // 組織のリンクを PC 版へ渡す（web/pc-app-handoff.mjs）
  './unit/pc-app-handoff.mjs',
  // ノートテイカーの PC の音: 画面が開けた数秒の間の 1 回だけ主画面＋loopback で答える・ほかは断る・Linux は開けない・macOS の機能の切り替え（偽の electron）
  './unit/desktop-system-audio.mjs',
  // 通話の画面共有: 自前の選ぶ画面で選んだ 1 つだけ・開けた数秒の 1 回だけ・音は送らない・ノートテイカーと口を分け合う（偽の electron）
  './unit/desktop-call-share.mjs',
  // チャンネルの通話: 入った側が全員へ offer・カメラ 360p/0.5 Mbps・restartIce 1 回→relay・席の延長と入り直し・7 人目・共有は 1 人ずつ（偽の RTCPeerConnection）
  './unit/channel-call-engine.mjs',
  // チャンネルの通話の組み立て: オーロラは面に 1 つだけ足し、dispose で外す（web/call/index.mjs を束ねて部品を差し替え）
  './unit/channel-call-ui.mjs',
  // ノートテイカー: 記録の形・行の足し方・話し手の差し込み口・要約の取り込み・録る→止める→要約の流れ（偽の接続と録音）
  './unit/notetaker.mjs',
  './unit/notes-session.mjs',
  // OS にサインインしたら起動する設定: 登録するパス・引数（版に依らない exe と --hidden）・OS の実際の状態・古いパスの直し・使えない構成（偽の electron。本物の Run には書かない）
  './unit/desktop-login-item.mjs',
  // 内部名を変える前の版が残した更新の置き場（%LOCALAPPDATA%\agent-host-updater）の片付け: 今の置き場と同名なら消さない・データには触れない
  './unit/desktop-legacy-cleanup.mjs',
  // サーバーを起こす前のログインシェルの環境の読み込み: 重ね方・時間切れ・rc の出力に紛れない（偽のシェル。利用者の rc は走らせない）
  './unit/desktop-shell-env.mjs',
  './unit/login-item-server.mjs',
  './unit/login-item-ui.mjs',
  './unit/message-queue.mjs',
  './unit/server-shell-end-resting.mjs',
  './unit/bots-resting-expiry.mjs',
  // 送り終わった outbox は刈らない: 古い項目でも returned・undelivered・同じ ID の再試行が見つかる
  './unit/outbox-keep.mjs',
  './unit/message-steer.mjs',
  './unit/visualize.mjs',
  './unit/server-visualize.mjs',
  './unit/toml.mjs',
  './unit/mcp-config.mjs',
  // Hooks: 3 エージェントの元の設定の探索（壊れたファイル・伏せ字）と書き込み（JSON / TOML・競合・enabled・部分成功）
  './unit/hooks-config.mjs',
  './unit/hooks-copy.mjs',
  './unit/server-hooks.mjs',
  // Hooks を Pleiad がそろえる: 正本と担当の保存・渡し方の組み立て・コールバックとアダプター・切り替えの確認
  './unit/hooks-unify.mjs',
  './unit/server-hooks-unify.mjs',
  // 同じくレビューの指摘ごと（漏れ・ガードの消失・確認の迂回）
  './unit/hooks-unify-review.mjs',
  './unit/server-hooks-unify-review.mjs',
  // Hook × エージェントの一覧: 行 ID・移行の式・旧の保存と同じ動き・一覧と実行時の一致
  './unit/hooks-agents.mjs',
  './unit/hooks-agents-places.mjs',
  // 同じく、更新しただけの人のターンを main の値で固定して比べる（期待値をこのブランチの旧い道から作らない）
  './unit/hooks-main-pinned.mjs',
  // Claude の起動の記録を main の値で固定する（段 0）
  './unit/claude-launch-main-pinned.mjs',
  // 登録アカウントのコネクターの入口（段 1）: オフ・未設定・壊れた設定の起動が main の記録と同じ
  './unit/claude-connectors-off.mjs',
  // 登録アカウントのコネクターの認証（段 2）: アクセス用トークンだけ・止める条件・オンの差分は 3 つの環境変数だけ・オフは何も呼ばない
  './unit/claude-connectors-auth.mjs',
  './unit/claude-own-dir.mjs',
  './unit/context-scan.mjs',
  './unit/skills-progressive.mjs',
  // 「/」の候補の受け取り側（web/ui/data/skill-stream.mjs）: scan・after・gen の受け渡し・from・SCAN_BUSY の引き直し・古い core の配列・画面が替わったら止まる
  './unit/skill-stream.mjs',
  './unit/context-claude-json-size.mjs',
  // コンテキストの設定の形式 2 と、形式 1 からの移行（意味が変わらないこと）
  './unit/context-settings.mjs',
  // Stage 2: 指示・Skills を名前 × エージェントで管理・評価・実行時適用する
  './unit/context-agents.mjs',
  './unit/context-agents-pruned.mjs',
  './unit/context-doc-matrix.mjs',
  './unit/context-doc-runtime.mjs',
  './unit/context-doc-main-equivalence.mjs',
  './unit/context-doc-main-touch-default.mjs',
  './unit/context-doc-main-touch-instPly.mjs',
  './unit/context-doc-main-touch-skillPly.mjs',
  './unit/context-doc-main-touch-bothPly.mjs',
  './unit/context-doc-main-touch-placePly.mjs',
  './unit/context-doc-main-touch-instPlyExclude.mjs',
  './unit/context-doc-main-touch-skillPlyExclude.mjs',
  './unit/context-doc-main-touch-bothPlyRoots.mjs',
  // 外部 MCP を名前 × エージェントで中継する・止める
  './unit/context-agent-mcp.mjs',
  './unit/context-mcp-matrix.mjs',
  './unit/context-mcp-review.mjs',
  './unit/context-mcp-row.mjs',
  './unit/context-mcp-row-runtime.mjs',
  './unit/context-mcp-exhaustive.mjs',
  // 探す場所を足す（追加ルート）: 種類ごと・探す形式に従う・形式 2 からの移行
  './unit/context-roots.mjs',
  './unit/server-context.mjs',
  './unit/context-ui.mjs',
  './unit/session-context-place.mjs',
  './unit/context-scope-marks.mjs',
  // 右パネルの 4 タブ・フォルダーまとまり・絞り込み・鍵の吹き出し（web/context-tabs.mjs・lock-tip.mjs・session-context.mjs）
  './unit/context-tabs-and-lock-tip.mjs',
  // 指示の量: 自分で書いた分と Pleiad が足した分・目安・エージェント任せの見積もり
  './unit/instruction-amount.mjs',
  // 気になる所: 違うファイルのほぼ同じ段落・もう無いパス（言語に依存しない判定）・サーバー越しの対象
  './unit/context-findings.mjs',
  // 見直しを頼む: 依頼文の下書き・下書き入りの未送信の新しい会話（送らない）
  './unit/context-review.mjs',
  './unit/slash-skills.mjs',
  './unit/notifications.mjs',
  // スマホへの通知（core/notify）: 種類・抑制（見ている会話・古さ・短さ）・取り消し・暗号の往復と固定長・Android と共有する例・完了と失敗の保留
  './unit/push-notify.mjs',
  // ホスト（fake）→ 中継の通知の線 → 端末の代わりのクライアントで復号: 承認・質問・完了・失敗・取り消し・見ている会話・止めた端末・溜めて渡す
  './unit/server-push-notify.mjs',
  // 通知の画面側: この PC の設定・見ている間は出さない・失敗・presence の知らせ・設定 › 通知・スマホのアプリの帯と通知から開く会話
  './unit/notify-web.mjs',
  './unit/onboarding.mjs',
  './unit/agent-usable.mjs',
  './unit/install-command.mjs',
  './unit/tree.mjs',
  './unit/family.mjs',
  './unit/pending-sidebar.mjs',
  // 脇の移動の列（web/sidebar-moves.mjs）: 最新の移動先を即時に・保存は行ごとに直列・未送信は最新へまとめる・失敗しても後続は続く・応答は取り直しを待たない
  './unit/sidebar-moves.mjs',
  './unit/drawer-swipe.mjs',
  // 脇の移動の受け口（web/client.mjs の sidebarChange・restore・deleteSessionRow）: 削除は移動の保存の後・元に戻すは生きている行だけ・失敗の札は覆われない行を知らせる
  './unit/sidebar-client-moves.mjs',
  // 脇の「状態」の並べ方（web/side.mjs）: bot のスレッドの行をドラッグで別の状態へ移せる（channels.setThreadStatus への振り分けまで）
  './unit/side-thread-status.mjs',
  // 脇の「ホストで絞る」（web/side.mjs）: 既定（デスクトップはこの PC・ブラウザーはすべて）・端末ごとの保存・行の添え字・届かないホストの 1 行
  './unit/side-host-filter.mjs',
  // 脇の一覧にほかのホストの会話を足す取得（web/remote-session-lists.mjs・U-5-1）: 既定のこの PC では問い合わせ 0 回・止まったクラウドは起こさない・60 秒の下限・先頭 50 行・取り直しの契機
  './unit/remote-session-lists.mjs',
  // 止まったクラウドを起こさず、stopped-read から一覧と履歴を出す（web/stopped-cloud-read.mjs）: 写し・restoring の読み直し・reason は空の会話・口とルーターの切り替え
  './unit/stopped-cloud-read.mjs',
  // ほかのホストの会話の行（web/side.mjs・U-5-1）: 同じ id が複数のホストにあっても選ばれる行は 1 つ・クリックは行のホストで開く・印も書き込みも付けない
  './unit/side-remote-rows.mjs',
  // 脇の一覧: 面を戻したときのスクロール位置（web/side.mjs）: 下端を超える保存位置は詰めて渡す・reveal が動かした位置を古い保存位置で上書きしない
  './unit/side-scroll-restore.mjs',
  // 入力欄のモデル・エフォートの一覧（web/composer-vocab.mjs）: 切り替えた直後は前の一覧を出さない・同じ鍵の取得は 1 本・古い取得は混ざらない
  './unit/composer-vocab.mjs',
  // 別の PC から使うホストの入力欄（web/host-agents.mjs・main-controls）: エージェント・モデル・既定・フォルダーを、手元ではなく会話のホストから取る
  './unit/remote-composer-host.mjs',
  // 入力欄の下の帯（git のブランチ・書き込み中）の補足情報（web/composer-aux.mjs）: 確認中・失敗を安全と扱わない・作業場所が同じなら id の変更で消さない
  './unit/composer-aux.mjs',
  // 設定の楽観的表示と一覧の差分適用。古い一覧や保存の失敗で別の変更が消えないことを確かめる。
  './unit/composer-pending-choice.mjs',
  // 子の会話のモーダルの入力欄のチップ（web/composer/work-controls.mjs）: アカウント・互換の接続先を子の値で出し、次のターンの予約へ流す
  './unit/work-controls.mjs',
  // コンテキスト（自動圧縮の線）: 検証・丸め・Claude の窓・bot の線・候補ごとの値・メーターの分母
  './unit/context-limit.mjs',
  // 入力欄の待ち（web/composer-wait.mjs）: 会話を開く・初めての接続・読み込みの失敗・作成中の送信の予約
  './unit/composer-wait.mjs',
  // 自動選択のスイッチ（web/composer/main-controls.mjs の toggleAutoPick）: 保存に失敗したら元に戻す
  './unit/auto-pick-toggle.mjs',
  // 入力欄の ↑ の呼び出し（web/composer/recall.mjs）: 送ったときは並びを読み直さず（送信の準備と取り合う）、送った文を先頭に足す・同じ文は 1 つ
  './unit/composer-recall.mjs',
  // 承認カード: 受け取られるまで送信中・失敗はカードの中・決着後の一行に対象と開閉
  './unit/approval-card.mjs',
  // Chrome の接続のカード: ほかのホストのカードは持ち主へ送り、ホスト専用のボタンは出さない
  './unit/chrome-card-host.mjs',
  // 決着の便りが応答より先に届いたカード: 応答が戻った所で、通知のときと同じ一行に畳む（Chrome の操作待ち・端末の Chrome の待ち）
  './unit/waiting-card-responded-fold.mjs',
  // コンピューターの操作の表示: 行（題・動詞・サムネイル・止めた理由）・終わった塊の 3 行と「ほか N 件」・承認の中身・通知の見出し
  './unit/computer-use-ui.mjs',
  // 接続の状態（web/connection-status.mjs）: 切れた一行・読み上げ・古いトークンの案内と再確認、開くボタンの印、/auth-check
  './unit/connection-status.mjs',
  // Plus のブラウザーのホストの接続 → 入口の案内（web/plus-host-link.mjs）: 状態ごとの文言と操作・自動の起動は 1 回・確認は押されたときだけ・切れた一行は本当に切れたときだけ
  './unit/plus-host-link.mjs',
  // デスクトップのクラウドのホスト（設定 › ほかの PC のまとまりと、エージェント一覧の「クラウドで開く」）
  './unit/cloud-desktop.mjs',
  // 作業のダイアログの一覧の開け閉め（web/work-side.mjs）: 自動で畳む範囲・会話の最小幅・開き直す条件・◆・フォーカス
  './unit/work-side.mjs',
  './unit/modal-title-bar.mjs',
  // 子の会話のモーダルの中断ボタン（web/work-stop.mjs）: 出す条件・ホストの子は中断だけ・ネイティブ／ホストの孫には出さない
  './unit/work-stop.mjs',
  // 新しい会話を作っている間に書いた字が消えない・作成中の送信の予約・読み込み失敗で欄が戻る（client.mjs を vm で流す）
  './unit/composer-new-session.mjs',
  // 止まっている会話から送った瞬間に、予約の帯（#nextSettings）が一瞬も出ない（client.mjs の nextSettings と paintSettingsNotice）
  './unit/send-status-flash.mjs',
  // 圧縮の区切りは発言を送っても動かない・放置中の圧縮の区切りは次の発言の前に置く（client.mjs の userMessage・paintCompactions）
  './unit/compaction-boundary-position.mjs',
  './unit/server-groups.mjs',
  './unit/audit-self.mjs',
  './unit/markdown-xss.mjs',
  './unit/md-render.mjs',
  './unit/tools-render.mjs',
  './unit/delegate-card.mjs',
  './unit/tool-bundle.mjs',
  // ツールの行（v4）: 行頭アイコン・時刻ボタンとポップオーバー・主面⇄入力のタブ・端末面・履歴の at/endAt
  './unit/tool-run-ui.mjs',
  // 走っているツールの経過: サーバーが受けた時刻（tool.start の at）から数え、開き直し・再接続でも 0 に戻らない
  './unit/tool-elapsed.mjs',
  // 作業の詳細の読み直し: 開いたツールの詳細・まとまり・長文の畳みを、作り直しの後も同じ所で開いたままにする
  './unit/view-state.mjs',
  // 子の会話のモーダルの詳細: 出来事（承認・本文の流れ）で間引いて読み直す・古い子の出来事は捨てる・入力中は待つ
  './unit/detail-follow.mjs',
  // 入力欄の配送の核: 送る先の会話ごとの受け取り・文中の添付の印・予定の冪等
  './unit/composer-sender.mjs',
  './unit/conversation-operations.test.mjs',
  './unit/timeline-images.mjs',
  './unit/attachment-order.mjs',
  // 自分の発言: 添付の印を本文の位置に置く（コードブロック内・一致しないパスは残す・古い形式は末尾）・畳み込み・別カードを二重に出さない
  './unit/user-message.mjs',
  // ほかのホストの会話の画像・本文（/local-file・/present-body）を、その会話のホストの口から読む（手元は変えない）
  './unit/host-media.mjs',
  // ホバーの無い端末で発言を押すと時刻を 4 秒出す（リンク・ボタン・コード・字の選択の上では出さない）
  './unit/message-peek.mjs',
  // 発言のメニュー（⋯・右クリック・キーボード）・長い発言の畳みを開く・送った直後の画像の枠
  './unit/message-actions.mjs',
  // 発言へのリンク（今の住所 + ?msg=）の作り方・読み方・別の Pleiad と場所だけのリンクの見分け
  './unit/message-refs.mjs',
  // 会話内検索（目次）を面ごとに持てる: 本体とダイアログの目次で keydown・シート・inert が混ざらない
  './unit/conversation-toc-instances.mjs',
  // 送り直し: 消えるものの見立て・帯の文・編集中の引用と変更の判定・巻き戻しの印と提示の切り取り
  './unit/resend-band.mjs',
  // Claude の巻き戻し（resumeSessionAt・resumeDropsTurn を resume に添える。拒否は呼び出し側へ）: SDK の query を身代わりに
  './unit/claude-rewind.mjs',
  './unit/md-doc.mjs',
  './unit/md-rows-serialize.mjs',
  // 打鍵の並びの総当たりとでたらめ。MD_ROWS_SEARCH=full で手元の長い探索
  './unit/md-rows-search.mjs',
  './unit/md-exit-in-place.mjs',
  './unit/md-editing-state.mjs',
  // 貼り付けの HTML → 入力欄の形: 書式・リスト・引用・コード・リンク・表・画像の振り分け・構造の無い HTML は対象外・往復
  './unit/html-paste.mjs',
  './unit/prompt-title.mjs',
  // 添付の件数に上限が無い（下書き・送信）。出どころの印。1 件 8MB の上限は残る
  './unit/attach-no-limit.mjs',
  // 添付を断片で送る（1 件 100MB まで）: 境目・抜け・やめる・切れても続きから・大きな画像は会話にパスだけ
  './unit/attach-chunked.mjs',
  // 貼り付けた HTML の画像をホストが取りに行く口: https・公開アドレスのみ・リダイレクトの検査・大きさ・SVG と画像でない中身・やめる・置き場
  './unit/image-import.mjs',
  // 貼った画像の取り込みの画面側の段取り: 同時 3 枚・順番待ちのやめる・やめたあとの結果は捨てる・取れなければ静かに外す・読み上げ
  './unit/paste-images.mjs',
  // 入力欄と上端の見直し: 字の欄の上限・チップの字・添付の出どころ・パンくず・規則
  './unit/composer-layout.mjs',
  // 担当の一覧の Pleiad Agent の行の描画（web/composer-controls.mjs）: 試験提供オフは出さない・オンはロゴ付き（◇ にしない）・PC の窓の案内行
  './unit/composer-controls.mjs',
  './unit/unread.mjs',
  // 中断と再開の画面（web/interrupt.mjs）: 三角の未読・理由の文言・再開ボタン・更新で止めた会話・更新の確認の作業一覧と進み
  './unit/web-interrupt.mjs',
  // 更新の前の保存（web/client.mjs が setupUpdates へ渡す flush）: 前に失敗した設定・モードの保存で止まらない・下書きの失敗は止める
  './unit/update-flush.mjs',
  // 確認済み（既読）の置き場と、2 本の接続で共有されること（fake バックエンド）
  './unit/read-store.mjs',
  './unit/store-flush.mjs',
  // 再発防止: データ置き場への丸ごと書きは許可リスト（上限と理由）に載ったものだけ・件数が増えても 1 件の更新は全体を直列化しない
  // 形式 1（記録ごとの JSON）→ 2（SQLite）の移行: 成功・失敗しても元が残る・2 回目は移行しない・整形済み/compact
  './unit/schema-migration.mjs',
  './unit/prefs-migrations.mjs',
  './unit/retired-settings.mjs',
  // 自動圧縮の入切: 範囲の層は変えた項目だけを持ち、↺ は項目ごと
  './unit/compaction-scope-items.mjs',
  // 設定の範囲: 一度きりの移行で効いている値が変わらない（乱数の全数）・版を戻した差分はこの PC へ・優先順位と出どころ・ops の scope
  './unit/settings-scope.mjs',
  // データ置き場のプロセス単位の排他: 生きている別プロセスがあれば止める・古いロックは取り直す・消した会話を更新で戻さない
  './unit/data-lock.mjs',
  // どの公開関数も、DB に書けなければ例外を返し、メモリは書く前のまま
  './unit/store-failures.mjs',
  // 圧縮の記録（compactions）は起動の全件読みに載せず、使うときに DB から読む。読み書きは載せていた頃と同じ
  './unit/store-compactions.mjs',
  // 保存が全部失敗しても、サーバーは落ちず、拒否を受け損ねない（[unhandledRejection] が出ない）
  './unit/server-store-failures.mjs',
  './unit/db-tables.mjs',
  // 実データの写しを作る道具: remote/ と秘密を写さない・DB は VACUUM INTO・委譲のタスクは既定で空
  './unit/copy-data-dir.mjs',
  './unit/data-writes.mjs',
  // 再発防止: テストが本物の ~/.agent-host を開いて移行で書き換えない（置き場は一時ディレクトリ・本物を開こうとしたら例外）
  './unit/test-guard.mjs',
  './unit/test-env.mjs',
  './unit/store-write-scale.mjs',
  './unit/server-read.mjs',
  // 開いている会話の宣言（流れの出来事を絞る）と、会話の一覧の使い回し
  './unit/server-watch.mjs',
  // スレッドの書きかけの流し: 3 つ目の窓口 thread。開いているスレッドの接続だけに届く・流し直し・伏せ・外せる・ほかの接続は増えない
  './unit/server-thread-stream.mjs',
  // スレッドの書きかけの組み立て: 写しの切り出し（core）と、画面の純粋な部品（出来事の取り込み・確定前の分の切り出し・黙る印の写し）
  './unit/thread-stream-model.mjs',
  './unit/desktop-port.mjs',
  // 版ごとの実行場所（無停止の更新 1-3）: 置き場が $INSTDIR と前方一致しない・ハードリンクで組む・二重に組まない・壊れた写しの検出・掃除・使っている版を消さない・起動口
  './unit/desktop-runtime.mjs',
  // main がサーバーを見つける・起こす・付け直す（無停止の更新 1-4）: Job の分岐（desktop/job.cjs）・サーバーの env・ログ・孤児の見張り・別プロセスのサーバーを main を切っても残して付け直す
  './unit/desktop-job.mjs',
  './unit/desktop-server-boot.mjs',
  // 起動でサーバーの ready を待つ（desktop/boot-wait.cjs）: 固定の上限で落とさず「まだ起動中」を知らせる・やめる・上限・終了・つなぐ失敗
  './unit/desktop-boot-wait.mjs',
  // main.cjs の boot の選び方（vm）: PLEIAD_HANDOVER の既定（パッケージ版は on・開発は off）と off の utilityProcess・パイプの包み・起動の失敗・サーバーが居なくなったとき・更新の流れ
  './unit/desktop-panel-window.mjs',
  './unit/desktop-boot.mjs',
  // 前の版の内蔵ブラウザーの保存領域を 1 回だけ消す（desktop/browser-partition-cleanup.cjs）: 印・2 回目は何もしない・失敗しても投げない・消し直し
  './unit/desktop-browser-partition.mjs',
  // サーバーが落ちたときの起こし直し（無停止の更新 段階 2 の 2e）: 同じ版・トークン・ポートで起こす・起こせなければ失敗・続けて落ちたらやめる・本物のサーバーを強制終了して起こし直す
  './unit/desktop-server-restart.mjs',
  // main の橋の message の受け手を 1 つの listener で配る（MaxListenersExceededWarning を出さない）
  './unit/desktop-worker-messages.mjs',
  // 新しい版のサーバーへの切り替え（無停止の更新 1-6）: 作業が 0 件まで待つ・ロック・S1 の終わり・S2・前の版へ戻す・合わない版は聞く・今すぐ中断。事前の確かめの出力
  './unit/desktop-switch.mjs',
  './unit/compat-check.mjs',
  // 実行場所の材料（afterPack）: 公式の Node の取得と SHA-256 の照合・runtime.json・manifest.json
  './unit/pack-runtime.mjs',
  // リリースの起動の確かめで、インストールした版の実行場所が組めるかの検査（インストーラーの選び方・手元では飛ばす）
  './unit/release-ui-smoke-install.mjs',
  // NSIS のインストーラーが内側の app-*.7z を全部出せるかの検査（一覧の読み取り・突き合わせ）
  './unit/nsis-extraction-verify.mjs',
  './unit/node-pty-mode.mjs',
  // 実機の確認（scripts/zero-downtime/stage1-7/）の試験用のインストール版が、利用者のインストール版と重ならない
  './unit/zdtest-isolation.mjs',
  // Windows で内部名を変えた版から戻したとき、新 GUID の版を片付ける処理（build/installer.nsh）の静的な守り。動きは CI の revert/run.mjs
  './unit/windows-revert-installer.mjs',
  // Windows で旧い内部名の版から新しい内部名の版へ上がるときの引き継ぎ（build/installer.nsh）の静的な守り。動きは CI の forward/run.mjs
  './unit/windows-forward-installer.mjs',
  // デスクトップ版の端末（リモートの窓）: 窓ごとの信頼・preload の出し分け・バッジ。Electron は起こさない
  './unit/desktop-remote.mjs',
  // renderer 落ちからの復帰・連続クラッシュ打ち切り・desktop.log・ローカル crashDumps の上限（Electron は起こさない）
  './unit/desktop-renderer-recovery.mjs',
  // スマホの画面（docs/specs/remote-relay.md）: UUID の代わり・長押し・「…」・狭い画面の規則
  './unit/mobile-web.mjs',
  './unit/stream-routing.mjs',
  './unit/stream-prefix.mjs',
  './unit/session-stream.mjs',
  // 長い履歴の実寸の確定: 見えている所の近くだけ（数は会話の長さによらない・issue #37）。確定してもスクロールの位置は動かない（末尾なら末尾に、読み返し中ならその位置に。列より広い窓でも）
  './unit/history-heights.mjs',
  // 末尾への追従（web/scroll-follow.mjs）: followBottom の直後の stop で落ちず、止めた後は scrollTop を書かない
  './unit/scroll-follow.mjs',
  // 会話の移動（web/conversation-nav.mjs）: 発言の抜粋（畳み・コード・添付）と件数の札
  './unit/conversation-nav.mjs',
  // 履歴を描く間、1 行ごとに筋を探し回らない（稼働表示の行は activity.el。issue #37）
  './unit/place-scan.mjs',
  // つなぎ直したときの静かな読み直しは、同じ発言の行を残して変わった所から後ろだけ描く（読み返している位置も保つ。issue #37）
  './unit/history-retain.mjs',
  // 送った発言の表示（2026-11-24 承認）: 吹き出しの下の 1 行（送信中・送信待ち・保留・結果不明・送れなかった）と、送信待ちの吹き出しの並び
  './unit/send-display.mjs',
  // 会話の本文の面の子の会話の役（-5）: 発言者の語・出さないもの・追加の指示の行・稼働表示（作業のダイアログと同じ事実）
  './unit/conversation-view-child.mjs',
  // 作業のダイアログの子の実例への出来事の振り分け（-6）: 主が同じ会話なら主・別の会話と閉じたあとは描かない・読み込み中は取り置く
  './unit/modal-child-routing.mjs',
  // 子の実例の履歴の読み方を主にそろえる（-6 の追補）: 差分の読み直し・bulk と出来事の順序・画面外の行を省く・目次の onOpen・閉じた実例は読み足さない
  './unit/child-modal-history-read.mjs',
  // loadSession の差分: 合うときだけ続きを返す・つないだ結果は全量と同じ・合わなければ全量・画面の頼み方
  './unit/history-sync.mjs',
  './unit/server-history-diff.mjs',
  // 会話を開く速さ: 末尾の窓だけ運ぶ・大きい提示の本文は印（/present-body で取る）・遡りでつなぐと全量と同じ・手前を後から足す描き方（vm）
  './unit/history-window.mjs',
  './unit/server-history-window.mjs',
  // サブエージェントの会話（loadSubagent）の窓: 末尾だけを運ぶ・続きは増えた分だけ・途中の結果の変化は窓で（keep より手前から）・遡り
  './unit/server-subagent-window.mjs',
  // 子の会話の transcript が消えても、親の記録に残る結果の文でカードを開ける（record:<ツール id>・missingContent）
  './unit/server-missing-subagent.mjs',
  // ツール呼び出しの入力（input）の大きい文字列も、窓では頭だけの印にして運ぶ: 印の形・古い頼みは全文・差分と遡りの署名・開いたら /tool-input で全文
  './unit/tool-input-lazy.mjs',
  './unit/server-tool-input.mjs',
  // 圧縮の区切りの要約の本文も、開く返答では運ばない（lazySummary）: 区切りは hasSummary の印だけ・開いたら /compaction-summary で本文
  './unit/server-compaction-summary.mjs',
  // 返答の本文は 1 コマに 1 回だけ描く・流れの終わりでは描き切る・会話を切り替えたら別の会話へ描かない
  './unit/stream-frames.mjs',
  // 流れている返事は変わったブロックだけ描き直す（終わりの DOM は全文と同じ・確定したブロックは作り直さない・コピーの操作は確定してから）
  './unit/stream-paint.mjs',
  './unit/work-attribution.mjs',
  './unit/work-status.mjs',
  // 入力欄の上の「あなた待ち」: サーバーの開いた待ちの一覧が 1 つの元・文字の質問の決着（発言・リンク・外す・後の項目）・一覧の操作
  './unit/waiting-for-you.mjs',
  './unit/background-labels.mjs',
  './unit/ask-answers.mjs',
  './unit/title-clean.mjs',
  './unit/claude-normalize.mjs',
  './unit/claude-transcript.mjs',
  './unit/claude-compaction-stitch.mjs',
  // 履歴のシステム側のメッセージ: 形（transcript の印）と文面での見分け・区切りへの要約・中断・teammate・文脈のタグ・保存分
  './unit/system-messages.mjs',
  './unit/model-switch.mjs',
  // bot の会話の先頭の包み（記憶・チャンネルの出来事）の組み立てと剥がし・本文の閉じタグが外へ出ない・id と発言者
  './unit/system-messages-leading.mjs',
  // 入力欄の `!`: ホストで走らせる・止める・上限・同じ runId・Claude に渡す形・Codex の userShell の履歴
  './unit/shell-runs.mjs',
  './unit/host-shell-leftover.mjs',
  './unit/session-commands.mjs',
  './unit/server-session-commands.mjs',
  './unit/shell-bridge.mjs',
  './unit/shell-delivery.mjs',
  // 同じく入力欄の形: `!` を打つ・貼り付けでは入らない・Backspace で戻る・使えない会話・文として送る・入力欄に写す
  './unit/shell-composer.mjs',
  // 同じくサーバー越し（fake）: 走らせる・送信待ちに入らない・次の発言で渡す・開き直した履歴・使えない会話・Codex の thread/shellCommand
  './unit/server-shell.mjs',
  './unit/server-boot-env.mjs',
  './unit/claude-background.mjs',
  // Claude の途中送信の渡った合図（uuid・まとめ取り出し・次の内部ターン）と中断の interrupt。SDK の query を身代わりにする
  './unit/claude-steer-stop.mjs',
  // Claude のターンの終わり: Stop フックの続き・裏へ回ったまま終わらないコマンド（stopTask で終わる）
  './unit/claude-turn-end.mjs',
  // Claude の裏のコマンドの出力（Query.getTaskOutput）: コマンド・制御文字・末尾だけ・止めた後・ターンの後（身代わりの SDK）
  './unit/claude-background-output.mjs',
  // Claude のログインの期限切れ（401）: 見分け・pristine・失敗の行に添える auth・設定の行の期限切れの印と CLI の在り処
  './unit/claude-auth-expired.mjs',
  // 待っているログインをやめる: 見張り・Grok・Devin・Codex の cancel と、時間切れの code
  './unit/login-cancel.mjs',
  // Claude のモデル一覧: CLI の実体（版）が変わったら 30 分の TTL の中でも引き直す
  './unit/claude-catalog-cli-version.mjs',
  // Claude のモデル一覧: 手元に古い一覧・別の作業場所の一覧があれば、引き直しを待たずに返す
  './unit/claude-catalog-stale.mjs',
  // Claude のモデル一覧: { refresh } は TTL・再試行待ちを無視して取り直して待つ
  './unit/claude-model-refresh.mjs',
  './unit/claude-model-match.mjs',
  // Claude の会話一覧（10 秒ごとの引き直し）: 置き場（projects の uuid.jsonl）が変わっていなければ SDK を呼ばず、変わったら呼び直す
  './unit/claude-native-list.mjs',
  // Claude のモデル一覧: アカウントごとの分離・無効化・秘匿・心拍と bot のアカウント解決
  './unit/claude-catalog-accounts.mjs',
  './unit/codex-background.mjs',
  './unit/codex-terminals.mjs',
  './unit/codex-live-messages.mjs',
  './unit/session-replay.mjs',
  './unit/event-session-id.mjs',
  './unit/lineage.mjs',
  './unit/branches.mjs',
  './unit/outline-digest.mjs',
  // 見た目の規則。web/ の CSS と index.html を lint する（docs/design-system.md §5）
  './unit/design-lint.mjs',
  './unit/react-ui-lint.mjs',
  './unit/react-stage1-sync.mjs',
  './unit/react-perf-results.mjs',
  './unit/design-tokens.mjs',
  // 操作のメニューを開く「…」はどこでも縦の 3 点（docs/design-system.md「「…」の形」）
  './unit/more-icon.mjs',
  // メインの頭（Chats・チャンネル・DM・スレッド・bot のページ）の ≡・⋮・虫眼鏡・✦ は web/icons.mjs の 1 つの絵
  './unit/main-head-icons.mjs',
  // 多言語対応。翻訳漏れの lint（直書きの日本語のラチェット・辞書の揃い）と、言語の解決・書式・setPref locale
  './unit/i18n-lint.mjs',
  // 待ちの文言（「読み込み中…」「〜しています」）を新しく増やさない lint
  './unit/wait-text-lint.mjs',
  './unit/i18n.mjs',
  // core・desktop の文言の言語切り替えと、保存される文言（変更の理由・添付の見出し・既定のタイトル）
  './unit/i18n-server.mjs',
  // エージェントに渡す文（指示・ツールの説明・完了通知・タイトル生成・承認の拒否の理由）が会話の言語になる
  './unit/i18n-agent.mjs',
  './unit/codex-mode.mjs',
  // model/list のページ送り・覚える長さ・ログイン / ログアウトで捨てる・タイトル生成のモデル選び
  './unit/codex-models.mjs',
  './unit/codex-child-routing.mjs',
  // app-server の子の入力が閉じた後の書き込み（EPIPE）でサーバーが落ちず、待っている依頼が失敗で返り、次の依頼で起こし直す
  './unit/codex-epipe.mjs',
  // Codex の実行前の拒否: rollout の解析（code mode・直接・wait・プロセス作成の失敗・引用の除外）・読む範囲・伏せ方・Codex の子への指示
  './unit/codex-rejections.mjs',
  './unit/backend-shape-diagnostics.mjs',
  // 同じくサーバー全体: 会話にツールのエラーとして出す・委譲の rejections・完了通知・pleiad_task_send の次の回（Codex は身代わり）
  './unit/server-codex-rejections.mjs',
  // fake バックエンドでサーバを立てる。LLM は呼ばないので、ここに入れてよい
  './unit/server-fake.mjs',
  // 状態のグループの名前替え・削除が、500 件より古い会話の会話の側の tag にも届く（fake に記録の無いネイティブの会話を 600 件置く）
  './unit/server-status-rename-all.mjs',
  './unit/server-status-workspaces.mjs',
  // 本物のサーバー 2 台と sidebar.mjs で状態の自動修復（改名後・付け直し・削除後・オフライン復帰）を確かめる
  './unit/server-status-repair.mjs',
  // 中断の順序（実際の中断が先、Pleiad タスクの後始末は後）と「中断している」の知らせ。fake バックエンドだけ
  './unit/server-abort.mjs',
  // テストの補助 runTurn（tests/lib/ws-client.mjs）が、裏で別の会話のターンが終わっても自分の会話の終わりまで待つ。fake バックエンドだけ
  './unit/ws-client-run-turn.mjs',
  // 中断を会話の状態として残す・再開（保留の送り直しか理由の文）・委譲の子の中断・再起動で落ちたターン
  './unit/server-interrupt-resume.mjs',
  // 中断で止めたもの（委譲タスク・届いていない結果・裏のコマンド・承認待ち・再起動）を残し、中断の後の最初のターンで 1 回だけ伝える
  './unit/server-interrupt-stops.mjs',
  // ターンの分割（prepare/begin/launch/drive/releaseTurn）と endTurn の 1 回だけの印（無停止の更新 2b-1）
  './unit/turn-phases.mjs',
  // Codex の app-server を保持役に載せる部品（無停止の更新 段階 3）: 載せるかの切り替え・世代つきの id・付け直すスレッドの再生と預かり・手を離す
  './unit/codex-held.mjs',
  // Codex の `-c key=value` の値の形（issue #157）: TOML のインライン値・保持役の 2 経路・本物の codex で受け付ける（無ければとばす）
  './unit/codex-cli-args.mjs',
  // Codex の実行ファイルの選び方: PATH の先頭ではなく、見つかった中で一番新しい安定版（前リリースは安定版があれば外す・読めないものは外す・環境変数と設定が先）
  './unit/codex-pick-newest.mjs',
  // Codex の切り替え: 更新の判定は 1 回で済み堂々めぐりしない・探索は比べる相手が居るときだけ・モデルを断られたら保留の流れで切り替えて 1 回だけやり直す・履歴で発言が二重にならない
  './unit/codex-cli-switch.mjs',
  // Codex の履歴の読み出し: 画像の base64 を運ばないページ読み・上限超えと時間切れで待ち続けない・保持役の overflow で依頼を失敗にする
  './unit/codex-history.mjs',
  // Codex の会話一覧（10 秒ごとの引き直し）: rollout が前と同じなら thread/list を頼まず、動いた会話があれば先頭のページだけ読む
  './unit/codex-thread-list-memo.mjs',
  // 画像の多い Codex の会話（22 MB）を本物の保持役に載せて通す: 開ける・追加の指示と完了の返答が届く・読めない古い会話は待ち続けない
  './unit/server-codex-large-history.mjs',
  // 長い Codex の会話（1,800 件・6 MB）: 開くたび・ターンの終わりの読みは記録に写した返答から後ろだけで、履歴の長さによらず頭打ちになり、行が重複・欠落しない
  './unit/server-codex-tail-read.mjs',
  // Claude を保持役に載せる部品（無停止の更新 2c）: 版の一覧・npm の包みの解き方・偽の SpawnedProcess の転送と detach・付け直しで流さない行・札のフラグ設定のファイル
  './unit/claude-held.mjs',
  // agy を保持役に載せる部品（無停止の更新 段階 3）: 切り替え・agent の置き場（held-*）の掃除・付け直し（再生と続き・終わった子・札に無い発言）
  // agy の中継の再試行（無停止の更新 段階 3）: 口が数秒つながらなくても、つながる前の失敗だけやり直す。送った後の切れは二重に走らせない
  './unit/agy-relay-retry.mjs',
  // `!` の行を保持役に載せる（無停止の更新 段階 3）: 起動の復元で出力・完了・中断を引き継ぐ
  // 「途中でサーバーを止めて起こし直す」試験の仕掛け（issue #143 段 1）: 既存の土台に被せ、普通に止めて普通に起こす。
  // held: のターン（Claude の代用）は続き、pleiad_shell の start のジョブは今の作りでは消える（段 2・3 で反転する）
  './unit/restart-mode.mjs',
  // 段 2b: Devin・Grok の ACP の子を保持役に載せ、普通に止めて起こし直してもターン・承認・途中送信が続く
  './unit/restart-acp.mjs',
  './unit/acp-prompt-card.mjs',
  // 段 2b: Codex のターン専用の app-server（Pleiad がコンテキストを持つ会話）も、普通に止めて起こし直してもターンが続く
  './unit/restart-codex-turn.mjs',
  // 段 2c: 外部の stdio MCP を保持役に載せ、普通に止めて起こし直しても子と中の状態が残る（initialize は送り直さない）
  './unit/restart-mcp.mjs',
  // 段 3: 承認・質問のカードを DB に置き、普通に止めて起こし直しても失わない（保持役のターンは同じ id で出直す・ほかは取り下げを会話へ）
  './unit/restart-cards.mjs',
  // 段 3: 委譲の子（保持役のターン）の実行の控えが続き、結果の確定と完了通知は 1 回だけ
  './unit/restart-delegation.mjs',
  // 更新の門: 返答を終えて保持役のジョブだけを待つ委譲の子は止めず、起こし直した先で結果を確定する。保持役に載らないジョブの子は止め、止めている会話を返す
  './unit/restart-delegation-shell.mjs',
  // 段階 3: 保持役に載せた、次の発言を待つ agy は起こし直しの起動で止める（ターン中の agy は付け直す）
  './unit/restart-agy-idle.mjs',
  // 起こし直しで付け直した同じ agy から、古い URL・トークンのまま pleiad_control を呼べる
  './unit/restart-agy-control.mjs',
  './unit/adopt-agy.mjs',
  './unit/adopt-claude.mjs',
  './unit/adopt-codex.mjs',
  './unit/adopt-finished.mjs',
  './unit/adopt-held.mjs',
  './unit/adopt-opencode.mjs',
  './unit/adopt-shell.mjs',
  // 承認のカードの id（無停止の更新 2b-6）: ツールの id と会話の id から決まる値・同じプロセスの 2 回目と、ツールの id が無い承認は乱数
  './unit/approval-id.mjs',
  // Claude のアカウント切り替え（会話ごとのトークン）。env の組み立てと、server の配線を fake で通す
  './unit/agent-accounts.mjs',
  './unit/codex-accounts.mjs',
  './unit/opencode-accounts.mjs',
  './unit/opencode-usage.mjs',
  './unit/server-agent-accounts.mjs',
  // 設定 › 公式アカウントの面そのものは tests/browser/react-agent-accounts.test.tsx。ここは要求のキャッシュ・composer の account の優先・同期
  './unit/agent-accounts-ui.mjs',
  './unit/agent-auth-refresh-failure.mjs',
  // コネクターで止まった発言の失敗の行（web/connectors-fail.mjs）
  './unit/connectors-fail-ui.mjs',
  './unit/account-backend-i18n.mjs',
  './unit/opencode-adopt.mjs',
  './unit/server-agent-account-restart.mjs',
  './unit/antigravity-accounts.mjs',
  './unit/antigravity-refusal-hang.mjs',
  './unit/antigravity-instruction-resend.mjs',
  './unit/antigravity-account-login.mjs',
  './unit/antigravity-logout.mjs',
  './unit/claude-accounts.mjs',
  './unit/server-claude-accounts.mjs',
  // サーバー通し: Claude のアカウント別モデル一覧・Mythos・委譲・bot・アカウント切替/入替
  './unit/server-claude-account-models.mjs',
  // サーバー通し: 設定 › 外部 MCP のコネクターの一覧を既定の Claude アカウントで読む（オフは main と同じ・オンは会話と同じ組み立て・止める条件ではログイン中へ戻らない）
  './unit/server-claude-connectors-list.mjs',
  // Claude Agent SDK を配布物に入れず npm から取る: 固定の版と package-lock・配布の設定から外す行／integrity・外へ出るパス・途中で止まった展開・オフライン・版の切り替え・peer 依存の解決・同意
  './unit/claude-sdk-pin.mjs',
  // 画面として配る web/ の範囲（client.mjs が直接読む web/ui の .mjs を、ホスト・vite・配布物が揃って配る）
  './unit/published-web.mjs',
  './unit/claude-sdk.mjs',
  // 前の版から Claude を使っていた人は、取得への同意を済ませたものとみなして取る
  './unit/claude-sdk-legacy.mjs',
  // アカウントの認可を Pleiad から回す（疑似端末の偽物と、偽の CLI を本物の疑似端末で）
  './unit/claude-login.mjs',
  './unit/server-claude-login.mjs',
  './unit/server-background.mjs',
  './unit/server-handoff.mjs',
  './unit/server-repo-defaults.mjs',
  // 対応を終えた procway-code の会話・設定が残っていても安全に動く
  './unit/server-retired.mjs',
  './unit/server-fork.mjs',
  // 同じ会話で巻き戻して送り直す（sendMessage の rewind）: バックエンドの形ごと（Claude・拒否・Codex・巻き戻せない）× 実行中・送信待ち・検査。契約は身代わりのネイティブで
  './unit/server-rewind.mjs',
  './unit/server-ux.mjs',
  // 送った会話の削除（sessions.delete）: 片付けるデータ・ネイティブの会話は残す・断る条件・承認カード・委譲の親子
  './unit/server-session-delete.mjs',
  // 変更の記録: sessionChanges の返す時刻・変更者・内容・理由
  './unit/server-session-changes.mjs',
  // 最近の場所の候補: Pleiadで使った実在フォルダーのみ・委譲やネイティブ一覧や消えた場所を除外
  './unit/cwd-recent-places.mjs',
  './unit/conversations.mjs',
  // 末尾だけを読む会話（Codex）: 全体を読む作り物と同じ操作を重ね、ターン・途中の読み・圧縮・巻き戻し・分岐・読み込み直しの後も同じ行になる
  './unit/conversations-tail-read.mjs',
  // 開いたときの [loadSession] の行: 会話の id・バックエンド・読み方（tail / full / cache / cli）・件数が載り、中身は出ない
  './unit/load-read-signal.mjs',
  './unit/conversations-storage.mjs',
  // セッション検索（core/session-search.mjs）: 照合（AND・NFKC・"…"・場所はフォルダー名）・発言者・委譲・期間・関連度の順・抜粋の ranges・索引の更新と partial
  './unit/session-search.mjs',
  // 検索の索引（core/session-search-index.mjs）: 2 字ずつの語・候補・先頭を残す更新・持ち越しと作り直し・結果が総当たりの照合と同じ
  './unit/session-search-index.mjs',
  // 読み込み元（core/session-search-host.mjs）: 保存分は直接・それ以外は getMessages・完了通知とコマンドの行とツールの出力は写さない
  './unit/session-search-host.mjs',
  // ホストをまたぐ検索のまとめ（web/session-search-merge.mjs）: 並び・2 回出さない/飛ばさない・同じ sessionId が 2 台・届かなかったホスト・打ち切り
  './unit/session-search-merge.mjs',
  // 脇の検索がまたぐホストの一覧・全ホストへの問い合わせとまとめ・届かなかったホストの 1 行（web/sidebar-search.mjs）
  './unit/sidebar-search.mjs',
  // 脇の検索の手元の照合（web/session-find.mjs）: core と同じ規則・並び・期間・最近の検索・近道
  './unit/session-find.mjs',
  // codex バックエンド。app-server の身代わり（tests/lib/fake-codex.mjs）と話すだけで、
  // 本物の codex もネットワークも要らない
  './unit/server-codex.mjs',
  './unit/server-codex-compaction.mjs',
  // 互換の接続先の配線。codex の身代わりと偽の互換 API だけと話す
  './unit/server-compat-endpoints.mjs',
  './unit/server-codex-recorded-provider.mjs',
  // bot の互換の接続先。会話・ルーティン・委譲が接続先で走り、消したら止まる
  './unit/server-bot-compat.mjs',
  './unit/server-bot-notyped.mjs',
  './unit/server-context-limit-bot.mjs',
  './unit/server-delegation-compat.mjs',
  './unit/server-setup-endpoint-only.mjs',
  './unit/server-setup-check-failed.mjs',
  // 同じことを本物の Claude Code・Codex の CLI で（送り先は偽の互換 API。入っていなければとばす）
  './unit/server-compat-real-cli.mjs',
  // antigravity バックエンド。agy の身代わり（tests/lib/fake-agy.mjs）と話すだけで、
  // 本物の agy も Google のログインも要らない
  './unit/server-antigravity.mjs',
  './unit/server-antigravity-admin-policy.mjs',
  './unit/server-agy-default-model.mjs',
  // 思考の署名が通らなくなった会話: 記録を新しい会話へ引き継いで一度だけ送り直す・また断られたら「失敗」で止まる（docs/specs/host.md）
  './unit/server-agy-thought-signature.mjs',
  // 控えはターンの途中から書く: 途中の書き込み・失敗／中断で残る・uuid が変わらない・forget した控えを作り直さない・書き込みは 1 本ずつ
  './unit/antigravity-partial-transcript.mjs',
  // 裏へ回ったコマンド: 落とす先の選び方（agy の直下の子だけ）と、server 越しに一覧へ出して止める
  './unit/antigravity-background.mjs',
  './unit/server-antigravity-background.mjs',
  './unit/server-antigravity-background-held.mjs',
  // Pleiad の MCP 登録と認証の API、1 件つながらなくても会話が進むこと、antigravity では Pleiad 担当を開かないこと
  './unit/server-mcp-auth.mjs',
  './unit/server-agy-context.mjs',
  // コンピューターの操作（pleiad_computer）: 3 つのエージェントへの注入（MCP・上限時間・指示文・承認・同梱を切るキー）と、印の行からの正規化
  './unit/computer-delivery.mjs',
  // 同じことをサーバーの橋（偽の driver）から Codex・Antigravity の身代わりへ: 注入・正規化・履歴・委譲の子・設定でオフ
  './unit/server-computer-delivery.mjs',
  // インストールからログインまでの導線（未インストール -> 再起動なしで発見 -> 認可コード）
  './unit/antigravity-onboarding.mjs',
  './unit/antigravity-idle.mjs',
  // 同じ身代わりで、ターン途中の送信をその区切りへ差し込む（serve の steer）
  // リモートの中継（relay/server.mjs）。空きポートで立て、素の WebSocket で照合・行き先・上限を叩く
  './unit/relay.mjs',
  // 中継の認可の差し込み（docs/specs/remote-relay.md）: 判定・admit・タグ・出来事・RELAY_AUTHZ_MODULE
  './unit/relay-authz.mjs',
  // リモートのホスト側（core/remote/connector.mjs）。中継をこのプロセスで、fake のサーバーを別プロセスで立て、試験用の端末で往復する
  './unit/remote-host.mjs',
  // つながり（link）の作り替え: own と plus の 2 本の制御用の接続・via ごとの sync と受け入れの振り分け・provider の差し込み口
  './unit/remote-conn-links.mjs',
  // つながり（link）の張り直し: 中継の障害のあらゆる失敗の仕方（拒否・DNS・shutdown・101 でない応答・headers の失敗）で張り直しが続く
  './unit/remote-reconnect.mjs',
  './unit/remote-plus.mjs',
  // 端末の受け入れと取り消し: 同じアカウントの知らない鍵は承認の窓・取り消した鍵・一緒に外れる端末・ホストだけの操作・もう一度の許可
  './unit/remote-admission.mjs',
  // 券での中継と受け入れ: 制御の接続の券と accept・受け入れの券の確かめ（他のアカウント・鍵違い・使い回し）・更新の要求・前の版の api
  './unit/remote-tickets.mjs',
  // クラウドのホストへの Plus ブラウザーの受け入れ: 券を通った新しい鍵は確認なしで許可し、PC は承認の窓のまま
  './unit/remote-cloud-browser.mjs',
  // 共有ホスト: 同意の前後のメンバーの受け入れと capabilities・経路ごとの非オーナー拒否とオーナー許可・外されたときの停止
  './unit/shared-host.mjs',
  // 共有ホストの秘密情報の口: secrets.*・apiKeys.* の id を受ける口を ops の一覧から全部拾い、登録外の id は NOT_FOUND で断る（増えた口も自動で対象）
  './unit/shared-host-secret-ops.mjs',
  // 審査の招待: 同じコードで複数台・台数と 1 時間の上限・期限・取り消しと作り直しで端末が切れる・審査モードでしか作れない。中継とホストをこのプロセスで立てて往復する
  './unit/remote-review-invite.mjs',
  // 端末の AI からの委譲の口 /agent（ホスト側。core/remote/agent-port.mjs）: 許可・防火壁・委譲と状態・承認モードの継承と引き上げ・上限・承認の中継と人の答え・取り消し
  './unit/remote-agent.mjs',
  // 端末の AI からホストへ任せる往復（端末のローカルのサーバー → main の橋の身代わり → 中継 → ホスト）: 委譲・完了通知・承認の中継と答え・オフライン・追いつき・取り消し
  './unit/remote-agent-e2e.mjs',
  './unit/remote-agent-plus.mjs',
  // 別の PC への委譲の account（ホストの手元と同じ規則で確かめる）と pleiad_usage の host（ホストの使用枠）。古いホストは更新を求めて断る
  './unit/remote-host-accounts.mjs',
  // ホストに任せたタスクの写し（agent-tasks の host の行）の台帳の規則: adopt の検査・mirror・止める予定・並列の中断・追えなくなった行の復帰・子孫
  './unit/agent-tasks-remote.mjs',
  './unit/agent-tasks-remote-notices.mjs',
  './unit/remote-delegation-offline.mjs',
  './unit/remote-child-hosts.mjs',
  // 端末の AI の口へのレビュー後の守り: 同時数の予約・作りかけの依頼の打ち切り・口の数・質問と「ホストの画面で答える」承認の中継・子孫まで止める
  './unit/remote-agent-hardening.mjs',
  // 設定 › リモートの部品と常駐（トレイ・スリープ。Electron は差し替える）、setRemoteResident
  './unit/remote-settings.mjs',
  // リモートの端末側（core/remote/device*.mjs）。中継とホストを立て、端末内プロキシの URL を素の HTTP と ws で叩く
  './unit/remote-device.mjs',
  './unit/remote-close-classify.mjs',
  // AI の線（agentOpen）の張り直し: ホストが居ない間だけ待ちの上限を延ばす（ほかの切断・窓の線・既定値は今のまま）
  './unit/remote-agent-backoff.mjs',
  // 端末の線は 1 ホスト 1 本: 窓と AI の口が同じ線・流量（/agent が窓の転送で詰まらない）・窓を閉じても委譲できる・再試行・委譲の直前の短い待ち
  './unit/remote-one-link.mjs',
  './unit/remote-device-plus.mjs',
  // 画面の殻を端末に持つ: 束の形と検証・ホストの /static-bundle・端末の保存と配り・ポートが変わったとき・古いホストと古いアプリ
  './unit/remote-static-bundle.mjs',
  // 静的な束（Plus へ配る画面の殻）の大きさ: Vite が束ねた元ファイル・画面が読まない辞書を外す規則と、読まれないファイルが増えないこと
  './unit/static-bundle-omit.mjs',
  // 手元のフォルダーを送る口（core/folder-uploads.mjs）: パスの検査・送り先・続きから・中断・上書きの確認・掃除、WS での往復
  './unit/folder-uploads.mjs',
  // 同じ口を端末内プロキシ → 中継 → ホストで。50 MiB・2000 件が流量の制御の下で届くこと、中継が落ちても続きから送れること
  './unit/remote-upload.mjs',
  // モバイルの殻（mobile/）の取り決め: plyRemote の形・平文はループバックだけ・依存の版の固定・殻の辞書
  './unit/mobile-shell.mjs',
  // 殻のホスト一覧の読み直し（mobile/www/app.js を DOM とネイティブの代役で動かす）
  './unit/mobile-host-list.mjs',
  // 殻の切り替えの口（mobile/www/motion.js）: 隠す動きの間の isShown・変わるときだけ動かす・入れ替え・動きを減らす設定
  './unit/mobile-motion.mjs',
  // 殻のプロフィール画像（mobile/www/avatar.js・app.js）: デスクトップと同じ切り抜き・顔の重ね方・変える・Google の写真・削除
  './unit/mobile-avatar.mjs',
  './unit/ios-shell.mjs',
  // モバイルのアイコン・スプラッシュ: 置いてある PNG が SVG からの再生成と一致・テーマアイコンと暗いスプラッシュの宣言
  './unit/mobile-icons.mjs',
  // リモートでリンクを押したときの行き先（localhost の知らせ・写しはアプリの中・Web は端末のブラウザー）
  './unit/remote-links.mjs',
  './unit/desktop-external-link.mjs',

  // ==== ブラウザーの一本化（temporary/browser-unify-plan.md）。段ごとの区画。各段は自分の区画の下にだけ足す（並列の衝突を避ける）====
  // --- S0（差し込み口） ---
  // 映像の座標の変換の引っ越し（web/page-coords.mjs）・ページの port の認証（core/page-auth.mjs）・2 つのリスナー（Host・GET だけ・::1・旗・port の引き継ぎ）
  './unit/page-coords.mjs',
  // 中継の 4 つの口（既定は今のまま・差し替えた口が決めた場所で呼ばれる）
  './unit/chrome-relay-hooks.mjs',
  // 会話の Chrome のウィンドウのダウンロード（会話のタブで始まったものだけ記録・画面へ知らせる・止める・エージェントの命令は断る）
  './unit/chrome-downloads.mjs',
  './unit/server-chrome-downloads.mjs',
  // ページの入口の認証（ページの Cookie・本体の Cookie・?token= を受けない）
  './unit/page-auth.mjs',
  // 2 つのリスナー（Host が違えば 421・GET と HEAD だけ・::1・port の引き継ぎ）と、実際のサーバーで 2 つの port が立つ
  './unit/pages-listeners.mjs',

  // --- A1 映像 ---
  // 映像の返事ごとの 1 枚と 7 段: 見る人ごとの ack・印の時間 S・段の上下・still・stale・lag（偽の Chrome・偽の見る人 2 つ）
  './unit/screencast-pacing.mjs',

  // --- A2 ページの Cookie と中継の範囲 ---
  // 中継の移動の検査（本体の port はどの名前でも断る・ファイルのページはその会話だけ・隔離は localhost だけ）・止めた要求・pleiad_* の Cookie を隠す（表と偽の Chrome）
  './unit/chrome-page-policy.mjs',
  // ページの Cookie を入れる形（localhost・Path・HttpOnly・Strict・port）と、入れる時点（つながったとき・ファイルのページを開く前・タブのセッション）
  './unit/page-cookie.mjs',

  // --- A3 可視化と HTML のファイル ---
  // プレビューの CSP（core と web で同じ関数・文字列は今までと同じ）・隔離の応答の CSP・「一度だけ読み込む」の印
  './unit/preview-policy.mjs',
  // 可視化の束（同じフォルダーの下・除くもの・上限・同じ中身は 1 つ・片付け・前の版の記録・集め役）
  './unit/viz-bundle.mjs',
  // 隔離の origin の /viz/ と /f/（ヘッダーの CSP・フォルダーの外・鍵の期限・一度だけの印）と、実際のサーバー
  './unit/isolated-routes.mjs',
  // アプリの専用の出どころ（page-secrets・印・Host の検査・URL の付け替え）と開いているファイルの見張り
  './unit/isolated-origins.mjs',

  // --- A4 Pleiad のページ ---
  './unit/pages-routes.mjs',

  // --- A5 タブの情報とアドレスバー ---
  './unit/address-input.mjs',
  './unit/chrome-tab-info.mjs',
  // favicon の取得の行き先の検査（名前解決の後の IP・リダイレクトの先・手元の host・Pleiad の port）
  './unit/icon-fetch.mjs',
  './unit/session-files.mjs',
  './unit/search-provider.mjs',

  // --- A6 タブごとの持ち手と大きさ ---
  // タブごとの持ち手（人の操作・60 秒・戻した後の 1 回の断り・hand_to_user の間は戻さない）と、中継の門への効き方
  './unit/chrome-tab-holder.mjs',

  // --- A7 スマホの道 ---
  './unit/remote-forward-pages.mjs',
  // 端末の /workspace-data/* が失敗したときだけホストのログに残す 1 行（成功・本文・トークンは残さない）
  './unit/remote-forward-workspace-log.mjs',
  './unit/device-proxy-pages.mjs',

  // --- A8 既定のアプリで開く ---
  // 許す拡張子の一覧（サーバーと本体で同じ）・リンクとジャンクションは実体で判断・ホストの画面だけ・10 秒に 5 回
  './unit/os-open.mjs',

  // --- B（組 B） ---
  // --- B4 ページからの頼みと env ---
  // 形とパスの検査し直し・ファイルのページのタブの主フレームの既定の world だけ・人の操作のタブだけ（AI の evaluate の頼みを捨てる）・結果と env は隔離した world から
  './unit/page-requests.mjs',
  './unit/browser-unify-b3.mjs',
  './unit/browser-unify-ws.mjs',
  './unit/browser-unify-tabs.mjs',
  // Chrome のウィンドウのダウンロードの画面（置き場と字は素の Node。ボタン・一覧・スマホの入口は B1_BROWSER_TEST=1。tests/browser/chrome-downloads.cjs）
  './unit/chrome-downloads-ui.mjs',
  // 右の欄のタブの列と開け閉めを本物の画面で（B1_BROWSER_TEST=1。tests/browser/right-panel-tabs.mjs）
  './unit/right-panel-tabs.mjs',
  // 右の欄の動きの間は幅に反応する処理を止めて止まったら 1 度だけやり直す・受け渡しは動き始めに量って書くだけ（web/panel-moving.mjs・panel-handoff.mjs）
  './unit/panel-moving.mjs',
  './unit/right-panel-motion-cost.mjs',
  // 画面内ページのタブ（web/page-tabs.mjs）: サーバーが決める開く先・ページ内移動・更新の扱い・鍵と見張りの取り直し。Pleiad 印の分類（P9）
  './unit/browser-unify-pages.mjs',
  './unit/browser-files-reread.mjs',
  './unit/browser-files-load-state.mjs',
  './unit/visualize-card-mouse.mjs',
  './unit/browser-pages.mjs',
  // ファイルのツリーが読めなかったとき: 描き直しのたびに読み直さない・欄の中の「再試行」・パスと会話が替わったら読み直す
  './unit/browser-tree.mjs',

  // --- B2 映像からの操作・スマホの入力 ---
  './unit/phone-input.mjs',
  './unit/chrome-input.mjs',
  './unit/browser-unify-input.mjs',
  './unit/browser-unify-view-only.mjs',
  './unit/browser-unify-other-session.mjs',
  // --- W3 映像の触り心地: 選択・コピー・右クリックのメニュー・カーソル ---
  './unit/browser-video-input.mjs',
  './unit/browser-handoff-ai-tab.mjs',

  // ==== bot・Channels・ルーティン（docs/specs/host.md）。パッケージごとの区画。各パッケージは自分の区画の下にだけ足す（並列の衝突を避ける）====
  // つなぎ目（core/bots-host.mjs）と土台: 空のままでは何も変えない・例外を出さない・使用量の sessionId・fake の台本の包み外し
  './unit/bots-host.mjs',
  // --- channels (S1) ---
  // チャンネルの保存（index.json・.jsonl の追記と畳み込み・壊れた行・threads.json・投稿とリアクションと出来事）・@ の解析・操作（主体から発言者を決める・危険度・口）
  './unit/channels-store.mjs',
  './unit/channels-mentions.mjs',
  './unit/ops-channels.mjs',
  // 共有ホストの人の土台（第 2 段 A3）: people・投稿の uid・人ごとの既読の表・通知の宛先・承認の呼んだ人。古い形と前の版の書き直しで壊れない
  './unit/channel-people.mjs',
  './unit/channel-people-mentions.mjs',
  // 共有ホストのメンバーの範囲（第 2 段 B1-5）: people に居るチャンネルだけ（channels・call の op を一覧から全部）・その人宛ての知らせだけ
  './unit/member-channel-scope.mjs',
  './unit/member-channel-events.mjs',
  // 組織のチャンネルの人（第 2 段 A5）: 足す・外す・消すの権限、人と bot で 50 まで、同意の無い PC で出さない、投稿は本人だけ、@ の候補は人が先
  './unit/channel-members.mjs',
  // 承認のカードに答えられる人（第 2 段 A6）: 呼んだ人・admin・ほかの人・オーナーの 4 通り、組織の名簿、答えられない人のカード、ホストで断る
  './unit/approval-answerers.mjs',
  // チャンネルの通話の部屋と合図（第 2 段 C1）: 偽の接続 2〜7 本で、入る・出る・切れる・席の期限・7 人目・画面共有は 1 人・形の悪い SDP・people だけ
  './unit/call-room.mjs',
  // 通話の共通の約束: 要求・返り・配信・窓・画面の型と共通の例、旧形式の拒否、試験用の代役
  './unit/call-contract.mjs',
  // 終わった通話をページに残す: ホストの控えと終わりの行・この PC のページ（作る・組織が止めると作らない・投稿の直し/消しが行に写る）・操作・画面の同期
  './unit/call-pages.mjs',
  // --- bots (S2) ---
  // bot の定義の保存: 名前の一意・予約名・読めない bots.json は上書きしない・同時の作成の直列化
  './unit/bots-store.mjs',
  // 起動の読み込みと書き込みの競合（ルーティン・bot）と、agy の控えの rename の再試行
  './unit/store-load-races.mjs',
  // bots.* の操作: 作成と DM・AI が見える操作と見えない操作・フォルダーを広げる向きは承認・承認モードは人だけ・モードが 1 つだけのバックエンド・削除
  './unit/ops-bots.mjs',
  './unit/bot-delete.mjs',
  './unit/bot-delete-guards.mjs',
  './unit/bot-delete-migration.mjs',
  // bot の人格の文（毎ターン同じバイト列）・フォルダーの渡し方・3 つのバックエンドへの渡し方・agy の起こし直しの判定
  './unit/bot-instructions.mjs',
  // ほかのスレッド・DM で進めている自分の作業の一覧（行・作業中は全部・溢れは件数・差分）と todos.list { botId: 'self' }
  './unit/bot-other-threads.mjs',
  // このスレッド・DM に自分が書いた投稿のリンクの一覧（自分の投稿だけ・差分・組み立て直しの後は直近の数件・住所が無いときは id）
  './unit/bot-own-posts.mjs',
  // スレッドの bot の ToDo は「bot とスレッド」の持ち物（#462）: 候補の切り替えで会話が変わっても同じ一覧・委譲の反映・別の bot と混ざらない・チャンネル削除・形式 6 → 7 の移行
  './unit/bot-thread-todos.mjs',
  // ルーティンが立てたスレッドの会話も普通のスレッドと同じ: ToDo の持ち主・削除・配り・気がかり・末尾の bot の ToDo・形式 7 → 8 の移行
  './unit/routine-thread-parity.mjs',
  // --- memory (S3) ---
  // 正本（markdown・log.jsonl・手で壊した行・墓石・rev）と、索引（FTS5 と、node:sqlite を読み込めないときの走査・壊れた索引の作り直し）
  './unit/memory-store.mjs',
  './unit/memory-index.mjs',
  // 出どころの検査（人の発言・taint・AI だけの根拠・墓石・長さ・注入らしい文）と、memory.* の操作（主体・層・危険度）
  './unit/memory-sources.mjs',
  // 末尾の文: 差分・関係する記憶・渡し済みを繰り返さない・核の写しは始まりと圧縮の後だけ・時刻は末尾だけ
  './unit/memory-tail.mjs',
  // 記憶の強さ（重み × 新しさ・種類）・markdown の後方互換（知らないキーを捨てない）・核の写しは強さの順で薄れたものを外す
  './unit/memory-strength.mjs',
  // 記憶の段と作業場所（tier / workspace。markdown の tier / ws・git の本体の canonical・既定・updatedAt を進めない振り分け・AI が人の行の段を変えるときの承認）
  './unit/memory-tier.mjs',
  // 約束は記憶に書かない（AI・夜の整理は MEMORY_REJECTED。ToDo か気がかりへ）・既存の約束は起動で保存だけへ（AI なし・戻せる）・保存だけは配送・検索・夜の整理に出ない
  './unit/memory-promise.mjs',
  // 夜の整理の最後の振り分け（約束は先に保存だけ・50 件 / 8000 トークンの束・壊れた返りは段なしのまま・作業場所が決まらなければ保存だけ・止める/再開・取り消しは人の直しを残す）
  './unit/memory-sort.mjs',
  // 夜の整理は増やすから選び直すへ（選んだ記憶だけを渡す・保存だけ/約束/忘れた記憶は渡さない・重みを使わない・12,000 / 40,000 トークンの上限・段の付け直しはコードが決めて 20 件まで・人の記憶と約束と人が選んだ段は触らず記録に残る・全件で重複を調べる）
  './unit/memory-nightly.mjs',
  // --- dispatch (S4) ---
  // bot を起こす・配る: @ で起こす・返事の @ で連鎖・［止める］・途中送信とたまった出来事・DM・暗黙では起こさない・末尾（記憶の核の写し）・再起動の戻し・inbox.json
  './unit/bot-enablement.mjs',
  './unit/bot-dispatch.mjs',
  './unit/bot-thread-cwd.mjs',
  // 置き換えられた会話（#261）: 候補の切り替えで作り直された古い会話は、sessions.send・完了の知らせを今の会話へ転送し、スレッドへ投稿せず参照先も書き換えない
  './unit/bot-superseded.mjs',
  './unit/bot-next-actions.mjs',
  // bot の投稿へのリアクション（問いへの答えは人・bot・AI のどれでも起こす・bot と AI は DM では起こさない・ほかは次に渡す）と、黙って終えたターン（印・括弧だけの一言は投稿しない）
  './unit/bot-reactions-silence.mjs',
  // 人が直した・消した投稿の印（起こさない・次に届けるときに edited / deleted の包みで先に並べる・一度だけ・自分の投稿には付けない）
  './unit/bot-edited-marks.mjs',
  // 人の途中送信で bot のターンの投稿を分ける細かい場合（今の投稿を本文のまま確定・続きは新しい投稿。bot・AI・聞こえた投稿・リアクションは分けない・止める・失敗・返事の @・呼んだ bot への返事）と、実サーバーの並び・channelPost
  './unit/bot-steer-split.mjs',
  // @ の無い投稿の宛先と、聞こえた投稿の手がかり（引用した bot が宛先・無ければ最後に話した bot。宛先の名前を包みの to に付ける）
  './unit/bot-heard-addressee.mjs',
  // 流れの要約の「作業中の bot」の選び方
  './unit/post-live-bots.mjs',
  // bot の頭の中: 欲求・ふるい・返事の読み取り・思考の流れの束・独り言の写り・思考の流れと気がかりの保存
  './unit/brain-core.mjs',
  // 心拍（ふるい → 安いモデル → 引き継ぎ・失敗・止める・下限）
  './unit/brain-pulse.mjs',
  // サーバー越し: 心拍を入れた bot（呼ばれたターンの末尾・引き継ぎ・結果の行・漏れ・隠れた会話の書き込みの拒否）
  './unit/brain-server.mjs',
  // bot の予約: 時刻に 1 回起こす・止まっていた間に重なった予約は 1 回・再起動で残る・休憩中は待つ・止めたスレッドは起こさない・取り消し
  './unit/brain-wakes.mjs',
  './unit/brain-wake-conversations.mjs',
  './unit/brain-wakes-server.mjs',
  // bot の会話は Chats の一覧に出さず、あなた待ちのときだけ出す（一覧の行の bot・承認待ち・検索の除外・スマホ通知）
  './unit/bot-sessions-list.mjs',
  // 通知の一覧（ベルのボタン）: 重複しない・見ている会話は既読・既読の整合・あなた待ちの決着・再起動で残る・上限・削除で消える・出来事から作る規則
  // 会話の ToDo: 保存・操作・会話の削除で消える・形式 3 → 4 の移行
  './unit/session-todos.mjs',
  // ToDo と委譲の写しの問い合わせ: スレッドの会話は session_fields_bot の索引で引く（前の版の置き場にも足す）・syncTasks は写しが古い持ち主だけ読む
  './unit/todo-sync-queries.mjs',
  // ToDo の題と本文: 本文から作る題・題は external.title に足すだけ（形式 8 のまま）・前の版との行き来・字数の上限なし・origin・返事待ち
  './unit/todo-title.mjs',
  './unit/workspace-data.mjs',
  // この PC のページ: サインインなしの個人のワークスペース・AI の読み書き・組織の会話での拒否・Plus との移動（途中の失敗・やり直し・読むだけ）
  './unit/workspace-local-pages.mjs',
  // AI がページを作る: 読むときと書くときのブロックの番号・断る理由の場所・注意書きと折りたたみ・子ページ・リンク・ファイルの添付
  './unit/workspace-agent-pages.mjs',
  // 新しいページの置き場所の既定: ホストが覚える・画面と AI が同じ値を見る・別の端末からも同じ
  './unit/default-place.mjs',
  // デスクトップ版のページ・データベース: ホストの中継で Plus を読み書きする（作成・編集・削除と元に戻す・DB の行・誤りの形・ログアウト）
  './unit/plus-workspace-pages.mjs',
  // ブラウザー版のページ・データベース: Plus のセッション + CSRF で読み書きする（組み立てはデスクトップの中継と共有）
  './unit/plus-workspace-browser-writes.mjs',
  // Plus のページの共同編集: collab の知らせ → ホストの SSE → 画面の Yjs の複製（2 画面・同時入力・読むだけ・つなぎ直し）
  './unit/plus-workspace-live.mjs',
  // 会話の ToDo の面の計算（リスト ⇄ フロー・依存の正規化・配置）
  './unit/session-todo-model.mjs',
  './unit/notification-inbox.mjs',
  './unit/notification-inbox-server.mjs',
  './unit/notification-inbox-ui.mjs',
  // 通話の始まりの通知（C6）: 始めた人を除く 1 人 1 行・通知の 3 段・オーナーのベル・既読の元・前の版の読み方
  './unit/notification-call.mjs',
  // 既読の元を 1 つに: 通知の既読 → 指す先・すべて既読・読むときの揃え・未読の決め方の検査（core/read-marks.mjs）
  './unit/read-marks.mjs',
  './unit/read-marks-server.mjs',
  // --- channels-ui: 脇・流れ・スレッド・bot のページ (W1・W2・W3・W4) ---
  // 脇 (W1): Channels の並べ方・bot の状態・タブの点・検索の横断の行と開く先・Chats の木の bot の会話の行の配線（描画は目視と session-list-keys.cjs）
  './unit/channels-side-ui.mjs',
  './unit/view-address.mjs',
  './unit/frame-routes.mjs',
  // 会話を開く行き先（web/child-route.mjs）: 委譲の子・孫は根をメインに・子をモーダルに。保存した id の読み替え
  './unit/child-route.mjs',
  './unit/channels-threads-index.mjs',
  // スレッドの状態の組（ワークスペースごと）: 前の版のフォルダー・アーカイブ・状態の名前の読み替えと、組の操作
  './unit/channels-thread-statuses.mjs',
  // チャンネルのボード: 列の並び・振り分け・印・状態の並べ替え・表示の記憶
  './unit/channels-board-model.mjs',
  './unit/sidebar-width.mjs',
  './unit/home-channel.mjs',
  './unit/bot-plain.mjs',
  './unit/channels-deliveries.mjs',
  './unit/thread-branch.mjs',
  './unit/thread-resend.mjs',
  './unit/thread-pending.mjs',
  './unit/drafts-store.mjs',
  // 流れ (W2): @ の補完の判定・候補の絞り込み・リアクションの札と先取り・時刻の文言・スレッドを開く口の配線（描画とキーは tests/browser/channels.cjs）
  './unit/channels-feed-ui.mjs',
  // 入力欄を Chats に揃えた分: 送る本文と添付の印・書きかけの保存と上限・添付つきの投稿の描き方・配線。画面の打鍵は tests/browser/channels-composer.cjs
  './unit/channels-composer-ui.mjs',
  // チャンネル・スレッドの入力欄は押した瞬間に送った字を消し、送れなければ戻す（応答は bot を起こし終えてから返るので待たない）。B1_BROWSER_TEST=1（tests/browser/channels-send-clears.mjs）
  './unit/channels-send-clears.mjs',
  // 投稿の削除（承認済み 2026-12-11）: すぐ消して 6 秒の間は元に戻せる・知らせが閉じてからホストへ送る・送れなければ戻す・末尾の消えた投稿は畳む
  './unit/post-removal.mjs',
  // 投稿の編集・削除を本物の画面で（自分の投稿は直せて消せる・bot の投稿は消すだけ・編集済みの印・元に戻す・6 秒後に送る）。B1_BROWSER_TEST=1（tests/browser/channels-edit-delete.mjs）
  './unit/channels-edit-delete.mjs',
  // bot の画面の「どのエージェント・モデルで動いているか」（承認済み 2026-12-01）: 読み先（会話の行→返答の記録→定義）・返答の頭・上限の切り替えの文・入力欄の読むだけの札・配線。画面は tests/browser/channels-agent-run.cjs
  './unit/channels-agent-run.mjs',
  // チャンネルの投稿を起こしながら送る間の「送信中」の行: 待つ間だけ出し、届いた・失敗したら外す。
  './unit/channels-sending-row.mjs',
  // スレッドの入力欄の文脈メーター・自動圧縮の状態（承認済み 2026-12-05）: 複数 bot 時の選び方・状態統合・読み取り専用ビュー・配線
  './unit/channels-thread-context.mjs',
  // bot のページの決まりごと（フォルダーを限れないモードは範囲 full だけ・承認モードの選び直し・使用量・記憶の出どころの行き先）。画面の打鍵は tests/browser/bot-page.cjs
  './unit/bot-page-model.mjs',
  // 組織につないでいない PC を使わせない・サイドバーの絞り込みを作る物の初期値に引き継ぐ（承認済み 2026-12-11）
  './unit/org-host-filter.mjs',
  // 組織の会話の関所が新しい共有先の確かめを使い回す・中継越しの端末の新しい会話は選んでいる所に作る
  './unit/org-host-gate.mjs',
  // 作業場所の判定（web/work-place.mjs）: 中か外かのパス比較（Windows・UNC・`..`）・理由・core の pickCwd と web の「各 bot の動く場所」が同じ答え・既定のモードの選び方が core と同じ
  './unit/work-place.mjs',
  // 流れの入力欄の「/」候補（web/channels/feed-skills.mjs）: 宛先の bot（@ か呼べるメンバー）・動く場所ごとの取得と名前でのまとめ・見出しと行頭の顔・印の安定
  './unit/feed-skills.mjs',
  // 毎晩の整理の状態（web/memory-model.mjs）: 実効の入切（欠損は OFF）・確定の未ログインと受動の未確認・停止/失敗を未確認で隠さない優先順・導線の短い状態
  './unit/memory-model.mjs',
  // スレッドと空間モデル (W3): 窓の状態（feed・split・solo）の判定・題とトークンの文言・道具の呼び出しを引く範囲・配線。描画・動き・承認のカードは tests/browser/thread-deck.cjs
  './unit/thread-deck.mjs',
  // 同じ画面を本物のブラウザーで通す（tests/browser/thread-deck.cjs）。B1_BROWSER_TEST=1。PR の ui の仕事には入れず、夜間の ui-thread-deck で流す
  './unit/thread-deck-browser.mjs',
  // スレッドの投稿の帯（web/channels-thread.css）: 触れている・焦点がある投稿だけ content-visibility を外し、上端からはみ出す帯が上の投稿に隠れない。画面の当たり判定は tests/browser/post-hover-bar.mjs
  './unit/post-hover-bar.mjs',
  // スレッドを開いた直後の位置（web/scroll-follow.mjs・web/history-heights.mjs）: 本物の画面で一番下（最新の投稿）から始まることを確かめる。B1_BROWSER_TEST=1（tests/browser/thread-open-latest.mjs）
  './unit/thread-open-latest.mjs',
  // スレッドの作業ログの読み（web/channels/thread-tools.mjs）: 走っている bot の会話は続き・末尾の窓だけを読み、古いターン・窓より長いターンの道具の行は全部読んだときと同じ
  './unit/thread-tool-reads.mjs',
  // スレッドの入力欄の「子にも許可」（web/channels/child-hosts.mjs）: 描画から取得を始めない・強制の取り直しが失敗したら前の一覧でなく「読めませんでした」・古い返事は捨てる・配線（U-3-3b 後続 11）
  './unit/thread-child-hosts.mjs',
  // スレッドの「中断」の確かめが数える子の範囲（web/channels/stop-scope.mjs）: このスレッドと派生のスレッド（孫も）の bot の会話。止める側（dispatch の derivedThreads）と揃える
  './unit/thread-stop-scope.mjs',
  // 会話を止めたとき取り消しで止まる委譲の範囲（core/task-stop-scope.mjs）: ほかのホストに任せた子（会話の id の無い行）だけが残っても、スレッドの［止める］の確かめは止めるものがあると数える
  './unit/task-stop-scope.mjs',
  // --- routines (R1・R2・W5、P2) ---
  // ルーティンの式 (R1): 5 欄の cron の解析と次の時刻・毎日/毎週/間隔（時間帯つき）の次の発火・トリガの検査・頻度の目安・イベントの選び方
  './unit/routines-cron.mjs',
  // ルーティンのサービス (R1): 予約と発火・取りこぼしは最新の 1 回・一時停止と再開・実行の状態・走っている間はスキップ・承認の期限・イベントのトリガ・試しの実行・広げる向き・保存
  './unit/routines-schedule.mjs',
  // routines.* の操作: 口の出し分け・危険度・AI が作ると承認・広げる向きの update は承認・resume / run / delete は承認・試しの実行・失敗の code
  './unit/ops-routines.mjs',
  // ルーティンをサーバー越しに: 毎分の実行のスレッド（テストの時計）・取りこぼしは起動時に 1 回・一時停止と再開・イベントのトリガ・承認の期限・試しの実行
  './unit/routines-server.mjs',
  './unit/bot-update.mjs',
  // ルーティンの編集 (W5): 検査・保存する欄・cron の見積もり・脇の並べ方・一覧の写し・入口の配線。画面の打鍵は tests/browser/routine-sheet.cjs
  './unit/routine-sheet-model.mjs',
  // --- memory-learn・sessions-send・webhook (L1・X1・H1、P3) ---
  './unit/webhook.mjs',
  './unit/memory-learn.mjs',
  // 記憶の整理の払い先（料金 v2）: 整理する bot のワークスペース。混在は分け、個人は tenantId null のまま
  './unit/memory-learn-billing.mjs',
  './unit/memory-learn-gate.mjs',
  // 夜の整理の走り方: ほかのターンで止まらない・走っている会話は次へ・飛ばした回数と理由・失敗の間隔・対象を絞った実行
  './unit/memory-learn-schedule.mjs',
  // テストランナー自身（tests/lib/runner*.mjs）: 引数・登録の検査・--shard の分け方・--jobs の worker・異常系・環境の隔離。試験用の小さな suite を子プロセスで走らせる（実際の suite は走らせない）
  './unit/runner-contract.mjs',
  // 重い処理の鍵（scripts/heavy-lock.mjs と tests/lib/heavy-lock-gate.mjs）: 古い道具との共存・二重に取らない・小さな流し方・CI・worktree をまたぐ置き場
  './unit/heavy-lock.mjs',
  // リリースで使う同一 commit の main CI の照合と公開前の検証条件
  './unit/release-ci-gate.mjs',
  './unit/decision-ledger.mjs',
  './unit/prepare-electron.mjs',
  // 版上げのスクリプト（scripts/release-bump.mjs）: 前提の検査・版の書き換え（CRLF のまま）・commit とタグ・--push のときだけ atomic に送る・失敗したら元に戻す（一時の git リポジトリ）
  './unit/release-bump.mjs',
  // main に入る版が α のままなら止める（scripts/release-main-guard.mjs）: 3 ファイルの版・test.yml の条件（統合ブランチ宛ての PR では飛ばす）
  './unit/release-main-guard.mjs',
  // 手元の main を動かさせない Git フック（.githooks/reference-transaction）: origin に無いコミットへの commit・merge・reset は断り、追いつき・PLEIAD_MAIN_UPDATE=1・ほかのブランチ・origin の無いリポジトリは通す（一時の git リポジトリ）
  './unit/main-guard-hook.mjs',
  // push 前のフック（.githooks/pre-push）: global の core.hooksPath の pre-push があれば引数・標準入力ごと引き継いで終了コードを返し、往復せず、無ければ通す（一時の git リポジトリ・bare の push 先・偽の global pre-push）
  './unit/pre-push-hook.mjs',
  // PR の Android ワークフロー: remote-core の JVM 試験と debug ビルドを署名の秘密なしに回す
  './unit/android-pr-workflow.mjs',
  // Google Play へ上げるワークフロー: APK の流れと同じ版・同じ鍵、入力と Secrets の確かめ（docs/android-releases.md「Google Play」）
  './unit/android-play-workflow.mjs',
  // TestFlight へ上げるワークフロー: main の iOS の変更と手動で動き、試験の後に Android と同じ版の決め方で上げる（docs/ios.md「TestFlight への自動の配布」）
  './unit/ios-testflight-workflow.mjs',
  // App Store の審査に出す道具: 版・ビルド・whatsNew・審査用の連絡先を整え、古い提出を取り下げて出し直す（偽の App Store Connect API）
  './unit/ios-review-submit.mjs',
  // モバイルのリリースノート（scripts/mobile-release-notes.mjs）: 前の <os>-v* のタグからのその OS の変更の題を、3 つの出し先の形にする（偽の git リポジトリ）
  './unit/mobile-release-notes.mjs',
  // --- 通話モード (core/voice/、web/voice/。docs/specs/web.md) ---
  // 中核: PCM・WAV・先頭の無音・発話の区切り（無音・短い声・最長）・聞き取りの読み直し（確定した頭と仮の部分）・設定の検査・使用量の台帳
  './unit/voice-core.mjs',
  // 読み上げる文の切り出し: 文の切れ目・1 文目は読点で早く・コード/表/ログは読まず言い添える・1 ターンの上限・差分を 1 字ずつ入れても同じ
  './unit/voice-reply-reader.mjs',
  // OpenRouter の呼び出し（偽の HTTP。聞き取りは PC の中なので読み上げだけ）: やり直し・429・順番・キーを文・ログへ出さない・TTS の検査（mp3・違うレートは 1 バイトも流さない）と奇数バイト
  './unit/voice-openrouter.mjs',
  // 聞き取り（PC の中。core/voice/stt-local.mjs・model-download.mjs）: 取得は届かない時間で止める・大きさだけ見る・通話の始まりで試し直す・止めた読みは推論しない
  './unit/stt-local.mjs',
  // 通話 1 本: hello・ready・限度（1 日・1 回・声が無いまま）・音声フレームから確定まで・エージェントの出来事から読み上げ・ミュート・止める・遅延の内訳
  './unit/voice-session.mjs',
  // サーバー越し: キーは human-only・画面へ返さない・/voice-ws の認可・偽の OpenRouter とつないで一巡・ホストの設定（settings.set の voice）・使用量
  './unit/server-voice.mjs',
  // チャンネルの通話の声（C4）: 2 人の書き起こしを話した人の身分でスレッドへ・bot の声は 1 回だけ合成して全員へ・上限は bot の声だけ・出た・終わり・共有の印・部屋の知らせ
  './unit/call-voice.mjs',
  // チャンネルの通話の声の口（C4。web/call/voice-uplink.mjs）: hello の宛先・話している間だけ送る・mute・知らせ・bot の声・終わり
  './unit/call-voice-uplink.mjs',
  // サーバー越し: /voice-ws?mode=call の認可と席・2 つの窓の声 → 人の投稿で新しいスレッド・bot の返事・声は 1 回だけ合成して 2 つの窓へ
  './unit/server-call-voice.mjs',
  // 画面の部品: 送信ゲート・PCM の変換・再生キュー・状態機械・吹き出しの差し替え・読む場所の探し方・差し込み口の契約（偽の AudioContext・DOM）
  './unit/voice-ui.mjs',
  './unit/voice-turns.mjs',
  // 待っている間の声: 受け取りの一言（1.5 秒・返事が先なら言わない・渡っていなければ言わない）・待ちの実況（無音・間隔・回数・種類）・割り込み・音声のキャッシュ・設定
  './unit/voice-wait.mjs',
  // 仮想のキー Pleiad Plus の通話: 書き起こし・読み上げに ID トークン・トークンの更新で切らない・credit_exhausted・rate_limited（偽の Plus）
  './unit/voice-plus.mjs',
  // 公開リファレンス（site/docs）: 利用者に見える機能（コードから作る一覧）と載せるページの対応表・手書きの断片の有無
  './unit/docs-coverage.mjs',
];

// PLEIAD_TEST_RESTART があれば、「途中でサーバーを止めて起こし直す」モードを、suite を読み込む前にこのプロセスへ入れる
// （--jobs 1 のとき。--jobs N は run-worker.mjs が worker ごとに入れる）。無ければ何もしない
installRestartFromEnv();
const code = await main({
  suites: SUITES,
  baseDir: TESTS,
  unitDir: path.join(TESTS, "unit"),
  argv: process.argv.slice(2),
  root: ROOT,
  // 時間の重みは OS ごと（CI の実測の中央値）。Windows 以外（macOS の手元も）は linux の表を使う
  weightsFile: path.join(TESTS, `suite-weights.${process.platform === "win32" ? "win32" : "linux"}.json`),
  testEnv,
});
await testEnv.cleanupTestData();
process.exit(code);
