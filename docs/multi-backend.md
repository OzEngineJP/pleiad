# マルチバックエンド設計（v3）

途中のバックエンド切り替えは [backend-handoff.md](backend-handoff.md) を参照。
切り替え済み会話では会話IDとネイティブIDを分離し、本文の正本をアプリに移す（本書 §2.1 の例外）。

作成 2026-09-11。`design.md` §3「やらない: マルチプロバイダ」を**改訂する**（[ADR 0004](adr/0004-multiple-agent-backends.md)）。
Claude Agent SDK に加えて **OpenAI Codex**（公式 `codex` CLI の app-server）をバックエンドとして駆動できるようにする。
2026-09 に **Antigravity CLI**（`agy`）を足した（§2.8）。2026-11 に口を stream-json から ACP（`agy acp`）へ替えた（[ADR 0365](adr/0365-antigravity-on-acp.md)）。
同時期に入れた Gemini CLI（ACP）は、個人向けログインの終了により廃止した。

## 管理下のクラウドホスト

[ADR 0370](adr/0370-managed-host-agent-restriction.md) の管理下ホストでは、起動を管理するランナーがサーバーの子プロセスに `AGENT_HOST_KIND=cloud` を渡す。サーバーは起動時にこの値を固定し、`pleiad-agent` だけを登録対象にする。画面のエージェント選択にはサーバーが登録した候補が並ぶ。通常のホストではこの変数を外し、従来どおり `AGENT_HOST_BACKENDS` または既定の登録一覧を使う。

管理下ホストは、会話の作成・再開・バックエンドの引き継ぎ、委譲の受け入れ、ルーティングや設定の更新で、他社バックエンドを理由つきで拒む。エラーコードは `MANAGED_BACKEND_DENIED`。画面・操作 API・MCP は同じ制限を受ける。他社バックエンドが必要な作業は、対応する利用者の PC に委譲できる。[リモート委譲の起動と接続](remote.md#45-端末の-ai-からの委譲の口agent)

## 外部エージェントと操作ツールの版

利用者が CLI を管理する。下表は確認した範囲であり、上限は設けない（[ADR 0037](adr/0037-manage-external-agent-versions.md)）。

会話の Chrome の操作用の agent-browser は **0.38.1** を同梱する。エージェントの CLI と異なり、Pleiad がこの版を固定して配る（[ADR 0043](adr/0043-agent-browser-via-per-session-cdp-relay.md)）。

| バックエンド | つなぎ方 | 検証した版 | 最低の版 | 頼っている非公開のもの |
|---|---|---|---|---|
| Codex | `codex app-server` | CLI 0.160.0 | なし | rollout の `session_meta.cli_version`、`response_item` の `turn_id` とツール出力。拒否の読み取り（[ADR 0035](adr/0035-read-codex-rollout-for-rejections.md)）、`thread/shellCommand` の `userShell` の item の `command` の包み方と止めたときの `exitCode: -1`・`command aborted by user`、`!` のターンの間の `turn/start` の扱い（[ADR 0054](adr/0054-shell-from-composer.md)） |
| Claude Code | Agent SDK の `query()` と利用者の `claude` CLI | SDK 0.3.288、CLI 2.1.303（2026-10-22、承認待ちの A → B 付け直し・履歴・使用量） | なし | `projects/*.jsonl` の attachment と `cost-state`（使用量の累計）、`subagents/*.jsonl` の親子鎖、`*.meta.json` の `toolUseId`、`system:compact_boundary` の `compactMetadata`・`isCompactSummary`・`parentUuid`、コマンド・`!` の行のタグと中断の文字列（[ADR 0053](adr/0053-system-messages-display.md)）、`shouldQuery: false` の行をつないだ 1 つの user 行（[ADR 0054](adr/0054-shell-from-composer.md)） |
| Antigravity | `agy acp`（ACP） | CLI 1.5.17（Windows x64。`initialize`・`session/new`・`session/prompt` の `stopReason`・stdin を閉じたときの終了。2026-11-26。[ADR 0365](adr/0365-antigravity-on-acp.md)）。旧い口（stream-json）では CLI 1.4.5・1.4.2・1.2.12（Hooks の実機検証。[ADR 0049](adr/0049-hooks-pleiad-managed.md)） | 1.5.15（未満は更新を促す） | ACP の `_meta.antigravity`（`systemPrompt`・`permissionMode`・`deniedActions`・`usage`）と、モデルの一覧を取る `agy models`・`agy --print /usage` の出力 |
| OpenCode | `opencode serve`（v2 HTTP/SSE・plugin） | CLI 2.0.32（v2 の接続・MCP・承認・Hooks・指示分離。[ADR 0232](adr/0232-opencode-v2-http-plugin-contract.md)） | 2.0.32（v2） | v2 のイベント形と plugin の hook、停止中の履歴・v1 移行の確認に読む `opencode.db` の `session_message`・旧 `message` / `part` 等 |
| Grok Build | `grok`（ACP） | CLI 1.0.62（ACP・途中送信・画像ファイルの読み取り。機能の範囲は [backends.md](backends.md#grok-build)） | なし | ACP のイベント・`_x.ai/session/usage` の応答の形。ネイティブの会話ファイルは直接読まない |
| Devin | `devin`（ACP） | CLI 3000.11.92（Pleiad 指示・委譲・ACP 接続の実機検証。[ADR 0223](adr/0223-devin-acp-backend.md)） | なし | ACP のイベント形と、圧縮区切りの取得における `devin/sessions/cli/sessions.db`（`sessions` 表の `main_chain_id`、`message_nodes` 表のノード鎖・継続ノードと `metadata.summarized_from` 等） |
| 会話の Chrome の操作 | `agent-browser` と会話別 CDP 中継 | 0.38.1（同梱） | 同梱版を使用 | なし |

2026-10-22 に Windows x64 の手元の版を見直した。Codex 0.160.0・OpenCode 2.0.32・Devin 3000.11.92・Grok 1.0.62 は記録の版と同じ。Claude 2.1.303 / SDK 0.3.288 は実サービスで承認待ちを A → B に付け直し、同じ承認 ID が 1 回だけ戻り、許可後の完了・使用量が 1 回だけ保存され、履歴が読めることを確認した。CLI のログインは変更していない。保持役に載せる下限は 2.1.284 のまま。

Antigravity 1.4.5（旧い stream-json の口）は、2026-10-23 に Windows x64 で Gemini 3.8 Flash Low（`gemini-3.8-flash-low`）の会話・履歴と、サーバー再起動後に同じ会話 ID で続けられることを確認した。モデル一覧の取得後に ID を指定し、再起動の前後とも同じモデルが CLI へ渡ることを確かめた。

Antigravity 1.5.17 は、2026-11-26 に Windows x64 で `agy acp` の `initialize`・`session/new`・`session/prompt` の応答の形と、stdin を閉じたときの終了（21 ms・終了コード 0）を測った（[ADR 0365](adr/0365-antigravity-on-acp.md)）。実物のモデルでの会話・途中送信・承認・使用量の再測定は、ログインの済んだ環境で別に流す（身代わり `tests/lib/fake-agy.mjs` の ACP モードでは段取りまで確かめた）。

非公開形式の不一致は `AGENT_HOST_DATA/backend-shape-errors.log` に、バックエンド・種類・検知した版・検証した版・時刻だけを記録する。同じ組合せはログに残る間は一度だけ記録する。Claude の transcript は行の `version`、Codex の rollout は先頭の `session_meta.cli_version` を使う。Antigravity は診断の対象にしていない（ACP の標準の呼び出しで、Pleiad が頼る非公開の行の形を持たない。`core/backend-shape-diagnostics.mjs`）。

---

## 1. 何が問題か

SDK は 2 つの役割を兼ねていた（棚卸しの結論）。

1. **実行エンジン** — `query()` を回してストリームを吐く。差し替えは `runTurn` 1 本で済む。
2. **セッション管理データベース** — 一覧・タイトル・状態タグ・履歴・fork・サブエージェントを
   `~/.claude` の JSONL に外注していた。codex には等価物が無い。

さらに `core/session.mjs` が **生の SDK メッセージを web へ素通し**しており、
`web/client.mjs` が Anthropic の API ストリーム型（`content_block_start` / `text_delta` …）を直接パースしていた。
これが唯一かつ致命的な境界の穴で、ここを塞げば web の 2800 行はほぼ無傷で残る。

## 2. 決めたこと

### 2.1 正本の所在（design.md §5 の再改訂）

理由は [ADR 0005](adr/0005-source-of-truth-for-sessions.md)。

| | 旧（v1） | 新（v3） |
|---|---|---|
| セッションの存在・一覧 | `~/.claude`（SDK `listSessions`） | **各バックエンドのネイティブ一覧 ∪ sidecar**。sidecar（形式 2 では `pleiad.db`。形式 1 の `sessions.json`。[ADR 0115](adr/0115-records-in-sqlite.md)）が全バックエンド横断のインデックス |
| タイトル / 状態 | `~/.claude`（customTitle / tag） | **バックエンドがネイティブに持てるならそれが正本**（Claude: customTitle/tag、Codex: thread name）。持てないものは sidecar が正本。書くときは両方に書く |
| cwd / createdAt | SDK | ネイティブ優先、無ければ sidecar |
| 変更履歴・parent・statusChangedAt・mode・model・present | sidecar | 変わらず sidecar |

「ネイティブに持てるなら持たせる」を残す理由: Claude で公式 CLI / VS Code とタイトル・状態が共有される利点（design.md §5）は捨てない。
Codex も `thread/name/set` で公式クライアントとタイトルを共有できる。

**セッション id はバックエンドのネイティブ id をそのまま使い、行に `backend` を付ける。**
複合キーにしない（web の `s.id` 依存を壊さない）。衝突は実質起きない
（Claude: UUID、Codex: UUIDv7、Antigravity: UUID）。
サーバは `sessionId → backend` を sidecar で引き、無ければ各バックエンドの `getSession` を順に当てる。

ネイティブ一覧は読むのに時間がかかる（Codex の `thread/list` は 1 秒前後、2026-09-26 実測）ので、サーバーはバックエンドと件数ごとに使い回す（`core/server.mjs` の `nativeSessions`）。
一覧の行に効く出来事（本文の流れ・`running`・承認など数の多いもの以外）が出たら捨て、Pleiad の外（公式 CLI）で動いた分のために 10 秒で読み直す。
一覧・系譜（`lineage`）・状態の候補（`listStatuses`）が同じものを使う。sidecar はメモリにあるので毎回読む。

### 2.2 core → web は正規化イベントだけを流す（プロトコル v2）

`sdk` イベントを廃止し、以下に置き換える（[ADR 0006](adr/0006-normalized-events-protocol.md)）。`PROTOCOL_VERSION` は **2**。

バックエンドが出してよいイベントの種類と、必ず付けるフィールドの正本は `core/backends/contract.mjs` の `BACKEND_EVENTS`
（ターンの外の `host.event` で出せるものは `OUTSIDE_TURN_EVENTS`）。試験のサーバー（`tests/lib/server.mjs`）は `PLEIAD_BACKEND_CONTRACT=strict` で
受け口（runTurn・compact・adoptTurn の `emit` と `host.event`）ごとに照らし、外れたイベントがあれば `stop()` で落とす。下の表は意味の説明
（[ADR 0220](adr/0220-backend-contract-and-agent-descriptors.md)）。

| type | ペイロード（`sessionId` は emitGlobal が必ず補う） | 置き換える旧経路 |
|---|---|---|
| `text.delta` | `{ text }` | `stream_event/text_delta` |
| `text.end` | `{ uuid? }` 確定した発言の id。走っている最中でも分岐の起点にできる（v3） | `assistant`（streamEl リセット） |
| `thinking.start` | `{ }` | `content_block_start(thinking)` |
| `thinking.delta` | `{ text?, estimatedTokens? }` | `thinking_delta` |
| `tool.start` | `{ id, name, input, at, startedAt?, shell? }` `shell: true` は、名前でシェルのツールと見分けられない呼び出し（ACP の自由な題。Devin の `kind: "execute"`）がシェルのコマンドであること。名前で見分けるものは、エージェントの記述（`core/backends/agents.mjs`）の `shellTools` に書く（`core/shell-tools.mjs`）。`at` はサーバーが受けた時刻（epoch ms）。バックエンドは出さず、server の `makeEmit` が 1 か所で付ける（すでに数の `at` があれば上書きしない）。実行中のスナップショット（`stream.events`）にも同じ値が残るので、開き直し・再接続の再生でも、画面は走っているツールの経過と見出しの経過を本当の開始から数える（端末の時計とのずれは `ready` の `now` で補う）。`startedAt` はバックエンドが申告した開始（Codex の `startedAtMs`。推定で埋めない） | `assistant` の `tool_use` |
| `tool.result` | `{ id, text, isError, truncated, rejection?, images?, computer? }` `rejection` は実行前に拒否されたコマンドの構造（Codex と Antigravity。§2.5「Codex の実行前の拒否」・§2.8「組織の管理ポリシー」）。server が委譲の結果に集める。`images` は結果の画像（Codex の画像生成と、`ply_computer` のスクリーンショット）。`computer` は `ply_computer` の印の行の中身（[computer-use.md](computer-use.md)「tool.start / tool.result」。3 つのバックエンドが印から作り、名前も `mcp__ply_computer__<ツール>` にそろえる） | `user` の `tool_result` |
| `activity` | `{ state: "thinking"\|"writing"\|"compacting"\|"waiting"\|"running"\|"preparing"\|"retrying"\|"idle", label?, retry? }`（preparing は送信の準備。CLI の起動・履歴の再生・設定の適用など、送る前に数秒かかるもの。retrying は上限・一時的な失敗のあと再試行を待っている。`retry: { attempt, next, message, reason, limit }`、next は次の再試行の epoch ms。人の応答待ちの waiting とは別。ADR 0229） | `system/status`, `session_state_changed` |
| `turnResult` | `{ outcome: "ok"\|"error"\|"aborted"\|"limited", turns?, costUsd?, error?, resetsAt?, window?, scope? }`（costUsd はこのターンの分。aborted には server が中断の理由 `reason` を足す。バックエンドは出さない。limited は使用量の上限で止まった。resetsAt は解ける時刻の epoch ms で、分からなければ出さない。window は止まった枠の名前（Claude の `five_hour` など）、scope: "account" はその枠がアカウント全体に効く（モデルを替えても通らない）。ADR 0229） | `result` |
| `permission` | `{ id, kind: "tool"\|"question", toolName, input, title?, canAlways, questions? }` | 既存 + AskUserQuestion の特別扱い |
| `auth` | `{ backend, phase: "url"\|"done"\|"error", url?, message? }` | 新規（ログイン誘導） |
| `session` | `{ sessionId, first?, model? }` | 既存 + モデル通知 |
| `background` | `{ tasks: [{ id, kind: "agent"\|"shell"\|"terminal"\|"other", label, waitable?, outputFile? }] }` 裏で生きているタスクの**全量**。受けたら丸ごと置き換える。`ambient` のタスクは含めない。`waitable: true` = 終わりの通知が必ず来るので待てる（下の kind の表）。`outputFile` = 裏のシェルの出力ファイル（Claude だけ。委譲の裏待ちの通知が大きさと mtime を読む） | Claude `system/background_tasks_changed`（保険に `task_started` / `task_updated` / `task_notification`）。Antigravity は完了しないまま残った `run_command` の `tool_call`（§2.8「裏へ回ったコマンド」） |
| `phase` | `{ state: "active"\|"waiting" }` `waiting` = main は返答を終えて止まっていて、かつ裏のタスクが 1 本以上生きている。それ以外は `active` | 新規（main の区切りと上の一覧から導く） |
| `userMessage.delivered` | `{ messageId }` 途中送信が**エージェントに渡った**（走っているターンの会話に入った）。`messageId` は outbox の item の id | 新規（2026-09。Claude の replay、Codex の `item/started`。ACP の 2 つ（Devin・Grok）は、受理した呼び出しが cancelled 以外で決着したときに出す） |
| `userMessage.dropped` | `{ messageId, unknown? }` 受理した途中送信を、エージェントが読まないままターンが死んだ。server は送信待ちの保留へ戻す。`unknown: true` は「読まれたか分からない」決着（読んで動いてから止められた可能性。ACP の 2 つは cancelled・接続断を区別できないのでこれを出す）で、既に実行された可能性があるため自動では送り直さない（委譲の指示は待機へ戻さず dropped にする。人の途中送信は保留に戻り、送り直すかは人が決める） | 新規（2026-09。ターンの終わりより後に届くことがある。受け口は server と web に残る。ACP の 2 つ（Devin・Grok）が、呼び出しが拒否・中断で決着した分に出す） |

`present` / `status` / `title` / `fork` / `mode` / `model` / `running` / `turnEnd` はそのまま。

バックエンドが出しても web へは流さないものに `hookRun`（Claude の hooks の開始・応答。server が会話の `hookRuns` に集める。docs/context-runtime.md「Hooks」）がある。

**`background` / `phase`（2026-09）**: どちらも変わったときだけ出る。ターンの中の裏（Claude: main がターンを保持したまま待つ）の印で、
`phase` を出さないバックエンド（Codex・Antigravity）はずっと `active` のまま扱う。server はターンごとに `phase` と `background` を持ち、`running` のターン行
（`{ kind: "turn", …, phase, background }`）に載せ、変わった時点で `running` を配り直す（4 秒ごとの定期便を待たない）。
web はこれを見て、一覧の行・畳んだ見出し・稼働表示の弧を衛星（design-system.md §6）に替える。
`waiting` の間もターンは終わっていない。同じ会話への送信は途中送信（`control.steer`）で届く。
次のターンの設定の予約（`nextSettings`。実行中に選んだモデル・エフォート・承認モード・エージェント・作業ディレクトリなどは全部これに入る）があっても、`waiting` の間は同じに途中送信する。
送信は今のターンの設定のまま処理され、予約は消さずに次のターンから効く（[ADR 0077](adr/0077-steer-before-reservation-while-waiting.md)）。
main が動いている間（`active`）に送ったら、`core/message-queue.mjs` の `kick` は予約を効かせてから渡す（`applyReserved` → server の `applyReservedNow`。[ADR 0341](adr/0341-settings-change-during-turn.md)）。
同じエージェント・作業場所・アカウント・接続先のまま、変える項目すべてにその場の口（`setModelLive`・`setEffortLive`・`setModeLive`）があれば止めずに切り替えて途中送信する（`live`）。
無ければターンを止め（`turn.abortReason = 'settings'`。中断の印・行は出さない）、送信を新しい設定の最初のターンにする（`stop`。送信待ちの理由は `{ reason: 'turn' }`）。
委譲の子は止めず、予約のまま次のターンを待つ（`wait`。`{ reason: 'turn', detail: 'reserved' }`）。
［今すぐ変える］（`sessions.applyTurnSettings`）は同じ判定で、止めたときは `settingsResumePrompt`（`<pleiad-interruption reason="settings">`。履歴では見えない行）の内部のターンで続けさせる。
効かせた変更は presents の `settingsChange`（`{ live, changes: [{ field, from, to }] }`）に残り、画面の跡の行になる。

途中送信の口は `control.steer`（`core/backends/acp-steer.mjs` は ACP の 3 バックエンド（Devin・Grok・Antigravity）の共通部品）。
ACP の `session/prompt` を走っているターンへ重ねると、**Devin は同じ回に折り込み**（実測 3000.11.92）、
**Grok は内蔵の待ち行列に積んで今の回の直後に続けて回す**（実測 1.0.62）。どちらも応答は回の決着まで返らないので、
「受理」は書き込みが直ぐに断られなかったこと。受理した分は `steerConfirms` の約束どおり呼び出しの決着で合図を出す
（cancelled 以外の stopReason で `userMessage.delivered`、拒否・中断は既読不明として `unknown: true` 付きの `userMessage.dropped`）。受理前の早期の拒否では合図を出さない。
Grok のように次の回として回る分は、runTurn が drain で決着まで待つ（待たずに畳むと接続の終了で全部 dropped になる）。Grok は途中送信を `user_message_chunk` でエコーしないので、mapper が自分で user 行に置く（`queueUser`）。
書いた直後に積み（受理の判定を待つ間に今の回が終わり、次の回の出力が始まることがある）、`turn_completed` の後に次の回の出力が始まる直前に送った順で置く。早期のプロトコル拒否（次のターンで送り直す）だけは取り消し、回られずに残った分は記録の末尾に置く。
Devin は折り込んだ途中送信をライブの `user_message_chunk` で流さない（2026-11-09 実機。折り込みの位置は transcript に交互で残るが、ライブでは応答の行が分かれず、途中送信は回の末尾にまとめて立つ）。
mapper は自分で行を置かず、再生（`session/load`）との併合で直す（`core/conversations.mjs` の `alignPositional` が、連結されたライブの行を再生の並びに分解して重ねる）。
Antigravity も走っているターンへ `session/prompt` を重ねて途中送信にする（2026-11。[ADR 0365](adr/0365-antigravity-on-acp.md)）。受理は書き込みが断られなかったことで、`steerConfirms` の約束どおり呼び出しの決着で合図を出す。折り込みか待ち行列かは、実物の agy では測っていない。
`phase` が `waiting` に変わった時点で `core/server.mjs` が `kick` し直し、待っていた送信をすぐ流す。
終わらない裏のコマンド（headed のブラウザー・`npm run dev`）が残るターンで、予約があると裏を止めるまで送られなかった（2026-10-02 に実例）のはこれで直した。
届かない送信を切り分けるときは、`~/.agent-host/pleiad.db` の会話の `outbox`（受理の `at`。`session_fields` の行。`tests/lib/data-store.mjs` の `readSessions` で組み直して読める）と、Claude の transcript の
`queue-operation` の `enqueue`（CLI が受け取った時刻）を突き合わせる。enqueue が無ければ Pleiad の送信待ちで止まっている。
**ターンが終わった後も裏が残る**バックエンド（Codex）は、これではなく §2.7 の会話単位の background を使う。

**`kind` の語彙（2026-09）**: web が衛星に数えるかどうかがここで決まる（`behindOfTasks`）。

| kind | 何 | 衛星に数えるか |
|---|---|---|
| `agent` | サブエージェント（Claude `local_agent`） | 数える |
| `terminal` | ターンをまたいで生きる端末（Codex `unified_exec`） | **数えない**（ターンの終わった後の設備。会話末尾の「バックグラウンド N」から開く） |
| `shell` | 裏のシェル（Claude `local_bash`・Antigravity の裏へ回った `run_command`） | `waitable: true` のときだけ数える（Antigravity は付けない） |
| `other` | 上のどれでもない（ワークフロー・MCP タスクなど） | 数える |

`shell` の扱いは**終わりの合図があるかどうか**で分かれる（2026-09 に直した）。

- **Claude の `local_bash` は数える**。終わると必ず `system/task_notification`（と `background_tasks_changed`）が来て、
  CLI がそれで main を自動で再開させる。以前は数えずに入力を閉じていたが、**入力を閉じると CLI は数秒でそのコマンドを
  kill する**（`tasks/<id>.output` に `[killed]` だけが残り、「完了の通知が来たら報告します」が果たされない）。
  いまは `canCloseInput` が shell も待つので入力は開いたまま、完了通知で main が再開して報告できる。
  タスクには `waitable: true` を付けて出す。終わらないコマンド（`npm run dev`）の逃げ道はタイムアウトではなく
  作業ダイアログの**停止ボタン**（`stopBackground` → SDK の `Query.stopTask`）。委譲の子でも server は止めず、
  `phase: waiting` の間、依頼元へ裏作業通知を送る（agent-delegation.md「子に残った裏の作業」、ADR 0170）
- 見出し（`behindOfTasks` の `label`）は、全部 `agent` なら「サブエージェントを待っている」、
  全部 `shell` なら「バックグラウンドのコマンドを待っている」、混在なら「裏の作業を待っている」

**`running` の形（2026-09）**: `{ turns, permissions, subagents, background, tasks, scheduled, count }`。
`tasks` は委譲のタスクのうち終わっていないものと完了通知が届いていないものの短い行だけ（agent-delegation.md「保存・画面・再起動」）。
ターンの始まり・終わりなど変わった時点では必ず配り、4 秒ごとの定期便は前に配ったものと中身が同じなら送らない（2026-10-03）。
`background` は `[{ kind: "background", sessionId, backend, tasks, since }]`
（ターンの外で裏に残っている作業、§2.7）。`count` に `background` は入れない（下の理由）。
`subagents` の行は `{ id, kind: "subagent", sessionId, messages, description, saying, lastAt, status, startedAt, endedAt }`（2026-09-22 に後ろの 3 つを足した）。
`status` は `"running" | "completed" | "failed" | "stopped" | null`。`getSubagentState` を持たないバックエンド・分からない子は `null`。
`startedAt` / `endedAt` は ISO 文字列か `null`。終わった子もターンが終わるまでは一覧に残る（履歴化はしていない）。
`count` のサブエージェント分は **`status` が `"running"` か `null` の行だけ**を数える。終わった子を数えると更新のゲート
（web の `count > 0`）が閉じたままになる。`null` を数えるのは、状態を出さないバックエンドでゲートを緩めないため。
`turnEnd` は `{ completedAt, outcome, interrupted, requeued?, delegated? }`。`requeued: true` は完了ではない（§2.7 の requeue。`completedAt` は `null`）。
`interrupted` は中断で終わったターンなら `{ at, reason }`（`at` は `completedAt` と同じ）、それ以外は `null`（design.md「中断と再開」）。
`running` の `count` が 0 になるのを、更新とデスクトップの終了の「中断して…」が待つ（ADR 0036）。無停止の更新（ADR 0151。パッケージ版の既定）の切り替えも、新しい版のサーバーへ替える前に `count` が 0 になるのを待つ（`desktop/switch.cjs`。`!` の行・Codex の裏の端末・外部の stdio MCP・送信予定は `count` に入らず、待たない。`!` の行と Codex の裏の端末は「切り替えで止まるもの」として別に持ち、残っていれば「あとで／止めて切り替え」を聞く）。更新で main が入れ替わる間もサーバーとターンは止まらない（段階 1。ターンは作業が終わるまで古い版のサーバーで走る）。

Claude の判定は `core/backends/claude-background.mjs`（SDK 非依存、`tests/unit/claude-background.mjs`）。
実測（`output/bg-tasks/claude-report.md` §3、2026-09、SDK 0.3.258 / Claude Code 2.1.268）に沿う:
main の開始は 2 回目以降の `system/init` とトップレベルの `message_start`、停止は `message_delta.stop_reason` が
`tool_use` / `pause_turn` / null 以外のときと `result`。`result` だけに頼らないのは、裏が残っている間の
`result` が保留されうるため。

**Claude CLI の事実（2026-09、SDK 0.3.258 / Claude Code 2.1.268 で実測）**:

- Pleiad は 1 ターン = 1 回の `query()`。文字列のプロンプトや 1 件で終わる generator では、SDK は最初の `result` の直後に CLI の stdin を閉じる
- 入力が閉じた CLI は裏の subagent を `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`（既定 600000）までしか待たない。超えると stderr に
  `Background tasks still running after 600s; terminating…` を出し、subagent を殺して終わる（実際の会話で 600 秒ちょうどで殺された）。
  `0` は上限なし。上限は**入力が閉じているときだけ**効く（入力を開けたままなら 15 秒の上限でも 43 秒の subagent は殺されなかった）
- 待っている間、CLI は完了した subagent 1 本ごとに main を自動で再開する（`system/init` → 返答 → `result`）。2 つ目以降の `result` は保留されうる
- 入力を閉じると、裏の Bash は main の最後のターンから約 5 秒後に止められる。
  出力ファイル（`%TEMP%/claude/<project>/<session>/tasks/<id>.output`）には `[killed]` だけが残る
- 裏の Bash（`local_bash`）も終われば `system/task_notification` を出し、CLI はそれで main を自動で再開させる。
  subagent と同じ扱いでよい（2026-09 に確認）
- SDK の `env` は環境を**置き換える**（足し算ではない）。`process.env` を必ず広げる
- そこで Pleiad は入力を async generator で開けたままにし、main が止まっている・裏のタスクが 1 本も無い・流し込んだメッセージが残っていない、
  の 3 つが揃ったとき（と中断のとき）だけ閉じる。上限も `0` にして外し、CLI の stderr はサーバのコンソールへ出す
  - 「main が止まっている」は `stop_reason` が `end_turn` などで終わったときだけ数える。`tool_use`・`pause_turn` に加え、**`refusal`（安全装置が応答を止めた）も数えない**。
    Fable の拒否はこの後に CLI が `model_refusal_fallback` で別のモデルに切り替えて続けるため、ここで閉じると途中送信（`control.steer`）が断られ、送った文が「送信待ち」のまま残る。
    切り替え先が無く本当に止まるときは、結果（`result`）が来た時点で通常どおり閉じる
  - 安全装置の切り替えは中立の出来事 `modelSwitch`（`phase: switched | stopped`・`from`・`to?`・`notice?`）に正規化する（受け口は Claude だけ。他のエージェントは出さない）。
    履歴の読み戻しは transcript の `model_refusal_fallback` の行から同じ行を作る（core/system-messages.mjs の `withModelSwitches`）
- **閉じた入力は開き直せない。まだ続くターンで閉じると host の口だけが黙って死ぬ**（2026-09 実測）。
  SDK MCP サーバ（`mcp__host__*`）の結果も `canUseTool` の返事も、ホストから CLI へは stdin で戻る。
  閉じた後の書き込みは SDK が黙って捨てる（`ProcessTransport: Dropping write to ended stdin stream`）ので、
  CLI 側は答えを待てず `The tool call was interrupted before a result was received` /
  `Tool permission request failed: AbortError: Stream closed` になる。CLI 内蔵のツールは stdin を使わないので動き続け、
  **fork / set_status / set_title と承認だけが落ちる**。SDK は最初の `result` まで閉じるのを遅らせる（`waitForFirstResult`）ため、
  事故は「`result` を 1 回見た後＝CLI が main を自動で再開しうる場面」に限られる
- そのため Pleiad は (1) host ツール・承認が走っている間は閉じない、(2) 裏の作業を一度でも見たターンでは、
  3 つが揃ってからさらに `RESUME_GRACE_MS`（5 秒）待ってから閉じる。main の自動再開は実測 0〜80ms だが、
  混んだセッション（agent teams・長い履歴）では 2.5 秒かかるのを観測した。ambient のタスクは一覧には出さないが
  「再開がありうる」印としては数える（ただし終わらないものがあるので、閉じる判定そのものは止めない）
- 開いた入力への途中送信（既定の priority = `next`）: main が作業中なら**次のツール結果の区切り**で同じターンに折り込まれ、
  そのターンの中で答える。承認を待っている間に流した分も、承認が返った区切りで同じターンに入る。
  main が止まっていれば（裏の subagent が走っていても）止まっていること自体が区切りになり、約 1.6 秒で折り込まれてすぐ答える
  （`priority: "later"` と同じ速さ。実測 2026-09、CLI 2.1.273）。どの場面でも遅れないので、Pleiad は場面で出し分けず常に `next` で流す
- 折り込まれた瞬間はストリームに合図が無い。`--replay-user-messages`（`extraArgs`）を付けると、折り込みと同時に
  `{ type:'user', isReplay:true, message:{ role:'user', content:'<文字列>' } }` が流れる。流れるのは最初のプロンプトと
  自分が流し込んだ分だけで、CLI 内部の通知（task-notification など）は replay されない。Pleiad は流し込むフレームに毎回新しい
  `uuid` を付け、replay の `uuid` で突き合わせて `userMessage.delivered` を出す（画面の「まだ渡っていない」はこれで消える）。
  区切りが来ないまま内部ターンが終わると、CLI は溜まった分を**まとめて**次の内部ターンとして取り出し、本文を `
` でつないだ
  replay を最後のメンバーの `uuid` で 1 本出す（メンバーごとの replay は `uuid` 付きのフレームにだけ出る。実測 2026-09-23、CLI 2.1.280）。
  答えは同じ Pleiad ターンの中で流れる。本文だけで照合していたころはこれを取りこぼし、答えが返っても「渡します」が残った。
  保険として本文の一致・つないだ本文の分解でも拾い、それでも残った分は `result` の後の `system/init`（次の内部ターン）で渡ったことにする
- 折り込まれた発言は transcript に `attachment`（`{ type:'queued_command', prompt, commandMode:'prompt' }`）として残り、
  古い CLI・SDK の `getSessionMessages` は返さない（`includeSystemMessages` でも返さない）。新しいもの（2026-10、SDK 0.3.288）は user エントリとして返し、
  その uuid が attachment の `uuid` か `source_uuid`（流し込んだ user メッセージの uuid）に当たる。`timestamp` は流し込んだ時刻で直前の行より古く、
  時刻では並べ直せない。Pleiad は `parentUuid` の鎖を遡って `getSessionMessages` に出ている最初の祖先を探し、その直後へ差し戻す
  （`claude-normalize.mjs` の `mergeQueuedCommands`。返っている分は足さない）。区切りが来ないままターンが終わった分は待ち行列から外れ、
  普通の user 行として残って次のターンで答えられる（両方に残る形は観測していない＝二重にならない）
- 入力を閉じた後も、CLI は stdin で受け取り済みのメッセージを処理してから終わる。閉じる判定で「取りかかった」と早めに数えても取りこぼさない
- 中断は `Query.interrupt({ cancelQueued: true })`（Esc と同じ。d.ts の型に引数は無いが SDK 0.3.258 の実装は受ける）。stdin を閉じるだけでは
  CLI は今の仕事と待ち行列を片付けてから終わり、Windows の SDK は abort から 2 秒 + 5 秒後に claude.exe を kill するまで動き続けていた
  （2026-09-23 調査）。そのため SDK には server の AbortController を渡さず、自前のものを渡す（渡すと中断の瞬間に stdin が閉じ、
  interrupt を書けない）。interrupt の応答か `result` が 2.5 秒のうちに来なければ、入力を閉じて SDK の abort に落とす。受領の後は入力を閉じ、
  3 秒のうちに終わらなければ同じく落とす。結果はどちらでも `turnResult aborted`。応答の `cancelled` にある `uuid`（折り込まれる前に取り消された
  途中送信）は `userMessage.dropped` にする。プロセスツリーごとの強制終了はしない（pid は `spawnClaudeCodeProcess` で自前に起動したときしか取れない）
- `result` は 1 回の query で何度も出る。`total_cost_usd` と `modelUsage` は累計で単調に増える（上書きで二重計上にならない）。
  CLI 2.1.280 以降は resume で transcript の最後の `cost-state` を読み戻すので、累計は query ではなく会話の始まりから数える。
  そのため query を作る前に最後の `cost-state` を開始時点として読み、`usage` はそこからの差分にする（`claude-cost-state.mjs`、[ADR 0052](adr/0052-claude-usage-delta.md)）
  turnResult は「ターンが終わった」の合図なので、Claude は成功の turnResult を query の終わりに 1 回だけ出す
  （途中で出すと server がターンを終わりかけと見なし、途中送信を止める）
- 裏の subagent の完了通知は、main を再開させるための user メッセージ（`<task-notification>…`、`origin.kind: task-notification`）として
  transcript に残る。`getSessionMessages` は `origin` を落とすので、履歴では中身で見分けて発言にしない

**`session` の `first`**: 「このターンで id が確定した」ときにだけ `true` を付ける。
新規セッションの 1 本目と、再開したつもりの id が変わったときだけ。
モデルが分かっただけの 2 本目や、再開ターンが形を揃えるために出す 1 本には**付けない**。
web の `isMine` は新規セッションの id を `first` の付いた session からしか採用しない
（付いていないものまで採ると、別タブが新規の id を待っている最中に
再開ターンの id を掴んで、自分が始めた会話が行き先を失う）。`model` の有無では判別できない
（新規でも init が最初に来れば id とモデルが同時に確定する）。

v3 で `statusIcon { status, icon }`（状態グループのアイコン。sidecar `statuses.json`）、`lineage`、`setStatusIcon`、runTurn の `status`、`text.end` の `uuid` を足した。`PROTOCOL_VERSION` は **3**。
その後、番号を据え置いたまま `loadSession` の `watch` と `watchSession` を足した。宣言した接続には、流れの出来事を開いている会話の分だけ送る（[ADR 0024](adr/0024-watch-open-session-stream.md)）。`watchSession` は `{ sessionId, slot? }` で、見る会話は主（`main`。省略時）と子の会話のモーダル（`modal`）の 2 つの口を持つ（[ADR 0315](adr/0315-two-watch-slots-modal-right-pane.md)）。スレッドの画面は 3 つ目の口 `{ slot: 'thread', channelId, threadId }` で、開いているスレッドの bot の書きかけ（`text.delta`・`text.end`・`tool.start`）だけを足して受け、返事に `threadStream`（その時点までの写し）を受ける（[ADR 0367](adr/0367-thread-live-stream.md)）。
さらに `loadSession` に `from`・`check`・`presentFrom`・`presentCheck` を足した。持っている履歴の先頭が合うときだけ続きを返し、合わなければ全量（[ADR 0062](adr/0062-incremental-session-load.md)）。

**`permission.kind === "question"` の `questions` の形**（web の questionCard が読む形。Claude の AskUserQuestion 入力をそのまま正規形にする）:

```jsonc
questions: [{ question, header?, multiSelect?, options: [{ label, description?, preview? }] }]
```

回答は `resolvePermission { id, allow: true, answers: { [question]: "a, b" }, annotations? }`。
バックエンドが自分の形（Codex なら `item/tool/requestUserInput` の response）へ戻す。

### 2.3 `AgentBackend` インターフェース

`core/backends/<id>.mjs` が 1 つずつ export する。`core/backends/index.mjs` がレジストリで、どの id があるかはエージェントの記述
（`core/backends/agents.mjs`。下の「エージェントを足す」）から作る。

能力の印（`capabilities`）の定義の正本は `core/backends/capability-marks.mjs` の `CAPABILITIES`、エージェントごとの状態は
`core/backends/agent-marks.mjs` の `CAPABILITY_STATES`（[ADR 0273](adr/0273-capability-states.md)・
[0274](adr/0274-capability-traits-and-public-marks.md)）。**バックエンドは全部のキーに状態を書く**
（書いていないことを「対応しない」の代わりにしない）。状態は 4 つ:

- **対応**: その機能の値（`true`・`'host'`・`'native'`・`'turn'`・`{ images: 'inline' }` など）
- **`covered`**: Pleiad の共通処理が補う（タイトル・状態タグ・分岐・巻き戻し・`hostTools` など）
- **`impossible('理由', 原因)`**: 技術的に無理・該当しない。理由と原因が必須。原因は `upstream`（エージェント側の制約）・`design`（Pleiad の設計で持たない）・
  `retired`（対応を終えた）。理由に「確かめていない」や Issue の番号は書けない（手段があるのに未確認・未実装は次の `todo`）
- **`todo('#Issue')`**: 手段はあるが未実装・未確認。Issue 番号が必須。数は検査で縛らない（実装したら `todo` を対応に書き換える）

`false` は書かない（対応しない理由を状態で書く）。値の形と、値ごとに要るメソッド（`compact: true` なら `compact()`、`forkMessage: true` なら `fork()` など）も
`CAPABILITIES` に書いてあり、`npm test` の backend-contract が確かめる。`required: true` の印（`plyInstructions`・`plyAgents`・`browser`・
`plyControl`・`secrets`）は、現役のエージェントなら対応の値だけ（`impossible`・`todo` にすると落ちる）。サブエージェントを持つ（`subagents`）なら、
委譲のツール名を `subagentTools` で申告するか、申告できない理由を `subagentToolsAbsent` に書く。現役のエージェントは `NO_CAPABILITIES`（対応を終えたバックエンド用の
全部 `impossible` の雛形）を使えない。エージェントごとの表（id → 値）は `definePerAgentMap`（`core/backends/agents.mjs`）で作り、
エージェントを足して表へ書き忘れたら読み込みで落とす（黙って `?? {}` に落とさない）。server・画面へは、レジストリ（`core/backends/index.mjs`）が状態を今までの値に引いて渡す
（`legacyCapabilities`。`covered`・`impossible`・`todo` は `false`）。エージェントごとの対応は公開文書のエージェントのページ（下の「公開文書の
エージェントのページ」）に宣言から作る（文書の写しも端末の一覧も持たない。[ADR 0364](adr/0364-consolidate-backend-leak-guards.md)）。id で分けたくなったら、id を比べずに印を足す（下の「id で分けない」）。

**性質（`traits`）は能力ではない**（[ADR 0274](adr/0274-capability-traits-and-public-marks.md)）。`effortInModelId`・
`instructionsAtStart`・`failureDiagnostics`・`promptDelivery` の 4 つで、`true` / `false` だけを書く。状態（`covered`・
`impossible`・`todo`）は持たない。`false` は未対応ではなく、そのエージェントの特徴。server・bot・委譲の振り分けが
`backend.traits` から読み、画面（`describeBackends`）・一覧・公開文書には出さない。

**配達物を持つ印は、エージェントごとに「届いたか」を確かめる試験が要る**（[ADR 0278](adr/0278-capability-delivery-tests.md)）。配達物の印は
`RUN_ARG_FEATURES` の値（`browser`・`computerUse`・`plyControl`・`secrets`・`plyShell`・`plyAgents`・`plyContext`・`plyInstructions`・`visualize`・`hooks`）で、
`capability-marks.mjs` の印に `probe: true` が付く。
対応（または `covered`）のエージェントには、そのエージェントの偽のプロセス・プロトコル（`tests/lib/fake-<id>.mjs`・Claude の SDK の `query` の身代わり・
Codex の app-server の身代わり）に 1 ターン流し、起動の引数・環境変数・MCP の登録・発言に足した指示のどこで受け取ったかを見る試験がある
（`tests/unit/backend-common.mjs`。届け方は `tests/lib/backend-common.mjs` の `DELIVERY_PROBES`。probe は `{ seen, evidence }` を返す）。
証拠の取りこぼし（要る証拠が無い・偽）・宣言が対応でない印の証拠が真（宣言が古い）・知らない証拠（`EXTRA_PROBES` に無い）は `probeVerdict` が落とす。
印が対応なのに probe が無いと backend-contract が落とし、書き先を案内する。`todo`・`impossible` のエージェントには要求しない（印と実際の届け方が食い違わないよう、
`gateRunArgs` が状態の配達物を消す。この絞り込みは `tests/unit/backend-contract.mjs` が負例で確かめる）。

```js
export const backend = {
  id: "claude",              // core/backends/agents.mjs のキーと同じ
  label: "Claude Code",
  capabilities: CAPABILITY_STATES.claude,  // core/backends/agent-marks.mjs の自分の分（CAPABILITIES の全部のキー）
  traits: AGENT_TRAITS.claude,             // 性質（true / false）

  // ---- 語彙（UI はこれを <select> に流し込むだけ。値の意味は知らない）
  modes(): { [id]: { label, note } },          // 承認モード。id はバックエンドごとに違ってよい
  models(cwd, { refresh = false } = {}): Promise<{ [id]: { label, note } }>,// "" は「既定に従う」。
                                // refresh: 選ぶときに「一覧に無い」を確かめ直す呼び出し（server の validModel）。
                                // TTL・受動の間隔を無視して取り直し、結果を待ってよい（直前の失敗・直近の取得から
                                // 短い間は手元の一覧で答えてよい——確かめが並ぶ経路で CLI を連発しない）。
                                // 読まない backend はそのまま再判定される。
                                // passive: 手元の一覧だけで答える（CLI を起こさない・待たない。使用量の判定用）。
                                // アカウントごとに一覧を持つ backend（capabilities.accounts が 'token'。§2.11）が読む

  // ---- 実行
  runTurn({ prompt, sessionId, cwd, mode, model, emit, askPermission, signal, control })
    : Promise<{ sessionId }>,   // 新規なら確定した id を返す。途中で `session` イベントも出す
                                // 新規に最初から付ける状態（web の runTurn args.status）は server が session イベントで書く。バックエンドは知らない
                                // notes?: string[] … 中断の後に Pleiad が添える文（design.md「中断と再開」）。発言の本文は変えず、前に置く:
                                //   Claude は同じ user メッセージの別の text ブロック、Codex は turn/start の別の入力、agy は本文の前につなぐ
  abort?(handle),                // signal で足りるなら省略
  setModelLive?(handle, model): Promise<boolean>,
  setModeLive?(handle, mode): Promise<boolean>,

  // ---- セッション管理
  listSessions({ limit }): Promise<Array<{ sessionId, title, cwd, createdAt, lastModified, tag?, parent? }>>,
  getSession(id): Promise<{ sessionId, title, cwd, createdAt, lastModified, tag? } | null>,
  getMessages(id): Promise<NormalizedMessage[]>,   // history.mjs の messages と同じ形
  setTitle?(id, title): Promise<void>,
  setTag?(id, tag | null): Promise<void>,
  fork?(id, { upToMessageId?, title? }): Promise<{ sessionId }>,
  listSubagents?(id): Promise<string[]>,
  getSubagentMessages?(id, agentId, { limit }): Promise<NormalizedMessage[]>,
  getSubagentOrigin?(id, agentId): Promise<string | null>,  // 生んだ委譲ツールの tool_use id。実行中一覧の見出しを引く
  getSubagentState?(id, agentId): Promise<{            // 2026-09-22。実行中一覧の状態の印（design-system.md §2.2）
    status: "running" | "completed" | "failed" | "stopped",
    startedAt: string | null, endedAt: string | null,   // ISO 文字列
  } | null>,                                            // null は「分からない」。describeBackends の capabilities.subagentState
  suggestTitle?({ transcript }): Promise<string>,  // 小さいモデルで 1 発。内部呼出しで回すので、分離できないバックエンドは付けず capabilities.internalCall も impossible にする
  internalTurn?({ kind, prompt, model, effort, mode, signal, locale, cwd, endpoint, oauthToken, account })
    : Promise<{ text, usage? }>,     // 内部呼出し（design.md「内部呼び出し」。会話も接続先の履歴も作らない 1 回きり。記憶の整理・心拍・候補・題名が使う。分離を確かめられなければ付けない）

  // ---- 認証
  auth?: {
    status(): Promise<{ loggedIn: bool, account?: string, detail?: string }>,
    login({ emit }): Promise<void>,   // emit({type:"auth", phase:"url", url}) で URL を出し、完了まで待つ
    logout(): Promise<void>,
    submitCode?(input): Promise<void>, // コールバックが取れないときの手貼り（今これを持つバックエンドは無い）
  },

  // ---- 表示ヒント（web/render.mjs の TOOL_LABEL を補う）
  toolHints?: { [toolName]: { label, shape: "shell"|"read"|"write"|"edit"|"search"|"delegate"|"web"|"generic" } },
  // サブエージェントを呼ぶツールの名前（tool.start / 履歴の toolCalls の name と厳密一致）。
  // 画面は固定の一覧を持たずこれで見分ける: 委譲カード（子へ飛ぶ矢印・状態）・作業ダイアログの過去の一覧・スレッドの作業ログ
  subagentTools?: string[],
};
```

`askPermission(req) → Promise<{ allow, always?, message?, answers?, annotations? }>` の形は現状のまま。
承認の保留・猶予・中断（design.md §8.5）は `server.mjs` に残し、**バックエンドは触らない**。

`getSubagentState` は 4 秒ごとの `runningWork()` から呼ばれる。**重い I/O をしない**こと。Claude は
そのターンで流れている SDK メッセージだけで答える（`claude-background.mjs` の `createTurnTracker` が
`task_started` / `task_updated` の `patch.status`・`patch.end_time` / `task_notification` の `status` を記録し、
task_id = agentId で引く。SDK の語彙は completed→completed、failed→failed、killed・stopped→stopped、
pending・running・paused→running）。前面で待った子で task 系の終わりが来ない場合に備え、委譲ツールの
`tool_use_result`（`sdk-tools.d.ts` の `AgentOutput`）の `status: "completed"` でも完了とみなす。
裏に回した子の結果は起動直後に `status: "async_launched"`（本文は "Async agent launched successfully."）が来るので完了にしない。
親 transcript は読まない（走っている間は mtime が毎回変わり、最悪 9MB を 4 秒ごとに読み直すことになる）。
`core/conversations.mjs` が Pleiad の会話 id をネイティブ id に訳して渡し、合成会話では `null` を返す。

`NormalizedMessage` は `history.mjs` が既に返している
`{ role, text, uuid, at, thinking?, toolCalls?: [{ id, name, input, result }] }`。
assistant の発言に `stopHookFollowUp: true` を付けてよい（2026-09-27）。Stop フックに止められて main が続けた分のうち、中身の仕事をしていない発言の印で、
委譲の結果を選ぶときに飛ばす（agent-delegation.md「子の結果」）。何を続きとみなし、何を中身の仕事とするかはバックエンドが決める。
今は Claude だけが付ける（`claude-normalize.mjs` の `stopHookFollowUps`。getSessionMessages に出ない `stop_hook_summary` の行を transcript から読む）。
付けないバックエンドでは、結果は今までどおり最後の返答になる。

人が書いていないのに user の行として残るもの（システム側のメッセージ）は、`kind` を付けた形に置き換えるか落とす（2026-09-28、[ADR 0053](adr/0053-system-messages-display.md)）。
置き換えるのは `core/system-messages.mjs` の `classifySystemMessages`（SDK を import しない純粋な関数。`kind` の付いた発言は触らないので、何度かけてもよい）:

| kind | 形 | 元の行 |
|---|---|---|
| `command` | `{ role:'user', text, command, output }` | スラッシュコマンドの行（`<command-name>`）と、続く出力（`<local-command-stdout>`／`-stderr`） |
| `shell` | `{ role:'user', text, command, stdout, stderr }` | `!` モードの入力（`<bash-input>`）と出力（`<bash-stdout>`／`<bash-stderr>`）。終了コードは無い |
| `compactSummary` | `{ role:'system', text:'', summary, boundary }` | 圧縮の要約。`history.mjs` が発言から外して `compactSummaries` で返し、server が区切りに入れる（`compaction-history.mjs` の `attachCompactSummaries`） |
| `interrupt` | `{ role:'system', text:'' }` | 中断（`[Request interrupted by user]`・`… for tool use]`） |
| `teammate` | `{ role:'system', text:'', from, body }` | agent teams の teammate の知らせ。待機（`idle_notification`）だけのものは落とす |
| `interruptionNote` | `{ role:'system', text:'', body }` | 中断で止めたものを Pleiad が伝えた文（行の先頭の `<pleiad-interruption>…</pleiad-interruption>`）。続く人の発言は別の行に分ける（分岐点の uuid は発言に残す）。どのバックエンドの行も `history.mjs` の `loadTranscript` で分ける（`splitInterruptionNotes`） |

コマンド・シェルの出力は入力の行へまとめ、`uuid` は出力の行のもの（分岐点）にする。Pleiad の `/compact` の行とその出力・裏の作業の完了通知・文脈だけの発言は落とし、発言の先頭の文脈（`<ide_opened_file>`・`<in-app-browser-context>`）は外す。
見分けは行の形を優先する。Claude は transcript の本文から印（`claude-normalize.mjs` の `transcriptSystemMarks`: 要約の uuid と区切りの uuid、コマンド・シェルの行の子の出力の uuid）を拾って渡す。getSessionMessages は `isCompactSummary`・`parentUuid` を落とすため。
印が無いとき（transcript を読めない・切り替え済みの会話の保存分。`conversations.mjs` が読むたびにかける）は文面（行の先頭のタグ・固定の中断の文字列・要約の定型の書き出し）で見分ける。Codex は `<in-app-browser-context>` を外すだけ。

Claude の `getCompactions` は、区切りを transcript の `system:compact_boundary` の行（`compactMetadata` の trigger・preTokens・postTokens）から読む。SDK 0.3.258 の `getSessionMessages({ includeSystemMessages: true })` は system 行を `message: null` で返すため。transcript を読めないときだけ SDK の行から読む。

#### シェルの行（入力欄の `!`、2026-09-28）

入力欄の `!` で人が走らせるコマンド（[ADR 0054](adr/0054-shell-from-composer.md)、形は design-system.md「入力欄のシェルの形」）。承認モードは掛けず、送信待ち（outbox）にも送り直しの控え（receipts）にも積まない。管理は `core/shell-runs.mjs`。

- 口: コマンド `runShell { sessionId, runId, command, cwd? }` → `{ runId, duplicate? }`（走り出したら返す。同じ `runId` は 2 度走らせない。`cwd` はまだ送っていない会話だけ使い、送信済みなら会話の作業ディレクトリ）、`stopShell { runId }` → `{ stopped }`、`skipShell { sessionId, runId, skip }` → `{ runId, skip }`（行ごとの「渡さない」。`'host'` の会話だけ。[ADR 0055](adr/0055-shell-skip-handoff.md)）
- 出来事（全部の接続へ。一覧は変わらない）: `shell.start { runId, command, cwd, at, backend, mode }`・`shell.output { runId, stream: 'stdout'|'stderr', text }`・`shell.done { runId, exitCode, durationMs, truncated, timedOut, stopped, timeoutMs?, error?, stdout? }`（`stdout` はエージェントが走らせた分の出力全体）・`shell.skip { runId, skip }`（「渡さない」を切り替えた）・`shell.handed { runIds, keptIds? }`（次の発言がエージェントに渡った。`keptIds` は渡さなかった行）
- `loadSession` は発言の末尾に、まだ渡していない行（`pending: true`。「渡さない」なら `skip: true`）と走っている行（`running: true`）を `{ role:'user', kind:'shell', command, stdout, stderr, exitCode, runId }` で足す。渡さなかった行（`kept: true`）は、走らせた時刻より後の最初の人の発言の前に差す（後に無ければ末尾）。履歴の `!` の行には、Pleiad が走らせたときの終了コードを付ける
- **渡さない**（`'host'` の会話だけ）: 走っている間は走っている分の印、終わった後は `shellPending` の行の `skip: true`。次の人の発言のターンでは `shellAppends` から外し、渡った合図で `shellPending` から sessions.json の `shellKept` へ移す（会話ごとに新しい 20 件まで、出力は stdout・stderr それぞれ先頭 32KB まで。越えたら `truncated`）。エージェントを切り替えて `shellPending` を捨てるときも、「渡さない」の行は `shellKept` へ移す。渡しかけている間（ターンの始めに `shellAppends` を決めてから渡った合図まで）と渡した後の切り替えは断る（`SHELL_HANDING`・`SHELL_HANDED`）。`'native'`（Codex）は結果がエージェントの会話に入っていて外せないので断る（`SHELL_UNAVAILABLE`）
- バックエンドの宣言は `capabilities.shell`:

| | 走らせる所 | 渡し方 | 履歴 |
|---|---|---|---|
| `'host'`（Claude・fake） | Pleiad がホストのシェル（`core/host-shell.mjs`。`AGENT_HOST_SHELL`、無ければ Windows は Git Bash → PowerShell、ほかは `$SHELL` → `/bin/sh`）。標準入力は閉じ、上限 10 分（`AGENT_HOST_SHELL_TIMEOUT_MS`）で木ごと止める。出力は stdout・stderr それぞれ 256KB まで | 結果を sessions.json の `shellPending` に貯め、次の人の発言のターンで `runTurn` の `shellAppends` に CLI の `!` と同じ 2 行（`<bash-input>`・`<bash-stdout>…<bash-stderr>`）を渡す。Claude は `shouldQuery: false` の user 行としてプロンプトの前に流す（返答を起こさずに transcript へ積み、プロンプトと合わせて渡る）。渡った合図（`onPromptDelivered`）で `shellPending` から外し、終了コードを `shellExits`（出力の鍵 → 終了コード、200 件まで）に控える | SDK は積んだ行を `\n` でつないだ 1 つの user 行として transcript に残す（CLI の `!` は 2 行。2026-09-28 に本物で確認）。`core/system-messages.mjs` がどちらも入力と出力の組ごとに `kind: 'shell'` の行にし（つないだ行の分岐点の uuid は最後の組だけ）、`shellExits` で終了コードを付ける |
| `'native'`（Codex） | `backend.shell({ sessionId, command, cwd, timeoutMs, signal, onOutput })`。app-server の `thread/shellCommand { threadId, command, timeoutMs }`（応答は `{}`、サンドボックスの外）。スレッドが読み込まれていなければ `thread/resume` し、終わったら `thread/unsubscribe`。Codex は 1 回ごとに turn/started・completed で包み、Windows では PowerShell で走らせる。止めるのは item の turnId への `turn/interrupt`（item は `exitCode: -1`・`"command aborted by user"` で閉じるので、終了コードにせず `stopped` にする）。**ターンの間は走らせない**: Codex は `!` のターンの間に来た `turn/start` の発言を同じターンに入れ、モデルを呼ばずに閉じる（2026-09-28 に本物で確認）。そのため、ターン（始める準備の間も）が走っていれば `runShell` を断り（`SHELL_BUSY`）、`!` が走っていれば次のターンは終わるまで待ってから始める（`shellRuns.settled`） | Codex の会話に残るので何もしない。次の人の発言のターンが渡ったら `shell.handed` だけ出す | `source: userShell` の `commandExecution` を `kind: 'shell'`（`stdout` は `aggregatedOutput`、`stderr` は null、`exitCode`）にし、エージェントのツールのカードにしない（ターンの通知でも拾わない）。`command` はシェルに包んで POSIX 式にクォートした形（`"…\powershell.exe" -Command '…'`）なので、人が打った形に戻す。最後の人の発言より後の行は `pending` |
| 無し（Antigravity） | 使えない（`runShell` は断る） | — | — |

- 完了通知で再開するターン・圧縮のターン・走っているターンへの途中送信では渡さない。エージェントを切り替えたら（予約した設定の適用も）走っている分を止め、替えた先も `'host'` なら `shellPending` を次のターンで渡し、そうでなければ捨てる（「渡さない」の行は `shellKept` に残す。`shellRuns.switched`）。予約で替わる先が `'host'` どうしでなければ `runShell` は断る。未送信の会話の削除・サーバーの終わりでも止める
- シェルが終わっても、裏で起こしたプロセスが出力のパイプを握ったまま残ることがある（PowerShell の `Start-Process -RedirectStandardOutput` で起こしたサーバーなど）。`close` を待ち続けないよう、シェルが終わったら 2 秒（`EXIT_CLOSE_GRACE_MS`）待って締め、終了コードと `leftover: true` を返す

#### Pleiad のシェルのツール（ply_shell、2026-10-18）

エージェントがホストでシェルのコマンドを走らせる Pleiad の MCP（`/mcp/shell`、`core/shell-bridge.mjs`。[ADR 0227](adr/0227-ply-shell-and-command-notices.md)）。会話ごとの Bearer で会話に束縛する（骨格は `core/mcp-bridge.mjs`、無停止の更新の付け直しは `restoreConnection` の `shell`）。

- ツール: `run`（少し待つ。待ちは既定 30 秒・`timeoutMs` で最大 4 分。終わらなければ止めずに裏のジョブへ移し、ジョブの id・ここまでの出力・「まだ走っています」を返す。`timeoutMs` は止める上限ではなく、移すまでの待ち。ADR 0227 の 2026-11-25 の追記）・`start`（裏で始めてすぐジョブの id を返す）・`output`（`since` から続きを読む。任意の `waitMs`（最大 4 分）を付けると、走っているジョブが終わるか `waitMs` が過ぎるまで待ってから返す。新しい出力だけでは戻らない。人が止めたらすぐ戻って「人が止めた」と返し、ターンが止まった・呼び出した側が切れたら待つのをやめるだけでジョブは止めない。省けばすぐ戻る）・`stop`（子のプロセスごと止める）・`list`。走らせる口は `core/host-shell.mjs`。`shell` 引数で `default`・`bash`・`powershell`・`cmd`（Windows だけ）を選ぶ。コマンドには会話のシェルの環境変数（エージェントの Chrome・`PLEIAD_CONTROL_*`・秘密情報と変数）を渡す
- 承認: 読み取りだけのモード（scope が `none`・`readonly`）は断る。確認なし（autonomy が `never`）のほかは、走らせる前に会話へ承認のカードを出す（`canAlways: true`）。「常に許可」を選んだ会話には `shellAlwaysAllow: true` を保存し（再起動・無停止の更新をまたいで残り、委譲の子・分岐には引き継がない）、以後はカードを出さずに通す（読み取りだけのモードへ変わったら印があっても断る）。エージェント側では聞かない（Claude は `decidePermission` で通し、OpenCode は `ply_shell_*` を allow、Codex は `default_tools_approval_mode: approve`）
- ジョブの出力はメモリだけ（256 KB。古い方から捨て、捨てた分を数える）。`start` のジョブ・裏へ移った `run`・3 秒以上待っている `run` は会話の裏の一覧（`running` の `background`、`kind: 'shell'`、`backend: 'ply_shell'`）に出て、`sessions.stopBackground` で止められる。人が止めた・自分で終わった `start` のジョブ（裏へ移った `run` を含む）は、その会話へ知らせる（`shell.jobDone`）。待っている `run` を人が止めたときは、知らせではなく `run` の戻り（`shell.stoppedByHuman`）でエージェントへ返す（ターンは続く）。サーバーの終わり・会話の削除・巻き戻しで止める（保持役には載せない）
- 受け取るかは能力の印 `plyShell`（Claude・Codex・OpenCode・fake）。Antigravity と Devin は ply_shell をまだ受けていないので、渡していない（ply_browser・ply_control・ply_context は ACP の `session/new` の `mcpServers` で渡す。Antigravity は `mcpServers` で MCP を渡せるようになったので、ply_shell を中継の束ねに足せるかは [ADR 0365](adr/0365-antigravity-on-acp.md) の残る課題）
- **エージェントのシェルを切る**: 設定 `shellTool`（`{ <エージェントの id>: 'native' | 'ply' }`。無ければエージェントの記述の `shellDefault`。OpenCode だけ `'ply'`）が `'ply'` で、能力の印 `nativeShellOff` を持つエージェントは、`runArgs.shellRuntime.nativeOff` でエージェントのシェルのツールを切る。Claude は `disallowedTools` に `Bash`・`PowerShell`、OpenCode は会話の権限で `bash` を全面拒否（一覧から外れる。規則の印 `+noshell`）。切った会話にだけ使い方の指示（`shell.instructions`。「指示の量」の内訳 `shell`）を足し、Claude は ply_shell の MCP の設定に `alwaysLoad: true` を付けて、ツール検索の後ろに回さず最初から読み込む（2026-11-25）
- シェルのツールの名前（長いコマンドの知らせ・声の待ちの案内が見分ける）は、エージェントの記述の `shellTools`（`core/shell-tools.mjs`。toolHints の `shape: 'shell'` と同じ名前）。名前で見分けられない呼び出し（ACP の自由な題）は `tool.start` の `shell: true`

### 2.4 sidecar の拡張

`~/.agent-host/pleiad.db` の会話の記録（Entry）に足す: `backend`, `title`, `status`, `cwd`, `createdAt`, `lastModified`。
`title` / `status` は capabilities に応じて「ミラー」か「正本」かが変わるが、**書き込みは常に両方**。
読み出し規則: どちらも「持てる方が正本、無ければもう片方へ落ちる」で揃える。
`capabilities.title ? (native.title ?? sidecar.title) : (sidecar.title ?? native.title)`、
`capabilities.tag ? native.tag : sidecar.status`。
`capabilities.title` / `capabilities.tag` は `describeBackends` が `setTitle` / `setTag` の実在と AND する
（書き口の無い宣言は「持てない」と同じ）。

sidecar 側の `setMode` / `setModel` は `exclusive()` を通す（既存の read-modify-write 交錯を直す）。

### 2.5 バックエンド別の対応表

| | Claude | Codex |
|---|---|---|
| プロセス | in-process SDK | `codex app-server`（stdio JSON-RPC 2.0、**1 プロセスを全セッションで共有**、threadId で多重化、落ちたら再起動） |
| 新規 | `query({prompt})` | `thread/start {cwd, model, approvalPolicy, sandbox}` → `turn/start` |
| 再開 | `resume` | `thread/resume {threadId}` → `turn/start` |
| 本文 | `text_delta` | `item/agentMessage/delta` |
| 思考 | `thinking_delta` | `item/reasoning/summaryTextDelta` |
| ツール | `tool_use` / `tool_result` | `item/started` / `item/completed`（`commandExecution`, `fileChange`, `mcpToolCall`, `webSearch` …）+ `item/commandExecution/outputDelta` |
| 承認 | `canUseTool` | server request `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval` → response で返す |
| 質問 | `AskUserQuestion` | `item/tool/requestUserInput` |
| 中断 | `Query.interrupt({ cancelQueued })`（応答が無ければ AbortController） | `turn/interrupt` |
| 完了 | `result` | `turn/completed` |
| 一覧 | `listSessions` | `thread/list`（name, cwd, createdAt, updatedAt, forkedFromId） |
| 履歴 | `getSessionMessages` | `thread/read {includeTurns:true}` |
| タイトル | `renameSession` | `thread/name/set` |
| 状態タグ | `tagSession` | 無し → sidecar |
| fork | `forkSession` | `thread/fork` |
| モード | `default/auto/acceptEdits/plan/bypass`（`bypass` は SDK の `bypassPermissions`。`allowDangerouslySkipPermissions: true` を同時に渡す） | `approvalPolicy` × `sandbox` の組を id 化: `ask`(untrusted/workspace-write) / `auto`(on-request/workspace-write) / `full`(never/workspace-write) / `yolo`(never/danger-full-access) / `readonly`(on-request/read-only)。各 turn/start にも承認と sandbox の設定を送る。`full`・`yolo` でも Codex 自身の安全判定で実行前に拒否されるコマンドがある（下の「Codex の実行前の拒否」） |
| モデル | fable/opus/sonnet/haiku（SDK のエイリアス。実 ID への解決は SDK） | `model/list` |
| host ツール | in-process MCP。可視化は共通参照 | 可視化は共通参照（§2.6） |
| 認証 | Claude Code のログイン | `account/read` / `account/login/start {type:"chatgpt"}` → `authUrl` → `account/login/completed` / `account/logout`。**`~/.codex/auth.json` は codex が書く** |

#### 承認モードの2軸

モード名はバックエンドごとに違って比べられないので、各 `modes()` は**軸の値**も一緒に返す。
強さの比較と委譲の規則は `core/modes.mjs` にまとめてあり、エージェントを足すときに触るのは
そのバックエンドの `MODES` だけで済む（`docs/agent-delegation.md` の「会話・権限・作業場所」）。

- **範囲 (`scope`)**: どこまで触れるか。`none` < `readonly` < `workspace` < `full`
- **自律 (`autonomy`)**: 人にどれだけ聞くか。`ask` < `judge` < `never`
- **強制 (`enforced`)**: その範囲を sandbox 等で機械的に強制できるか。できないなら「約束」にすぎない

| バックエンド | モード | 範囲 | 自律 | 強制 |
|---|---|---|---|---|
| Claude | `default` | workspace | ask | – |
| Claude | `auto` | workspace | judge | – |
| Claude | `acceptEdits` | workspace | judge | – |
| Claude | `plan` | none | ask | – |
| Claude | `bypass` | full | never | – |
| Codex | `ask` | workspace | ask | ✓ |
| Codex | `auto` | workspace | judge | ✓ |
| Codex | `full` | workspace | never | ✓ |
| Codex | `yolo` | full | never | – |
| Codex | `readonly` | readonly | judge | ✓ |
| Antigravity | `default` | full | ask | – |
| Antigravity | `accept-edits` | full | ask | – |
| Antigravity | `auto` | full | judge | – |
| Antigravity | `plan` | readonly | ask | – |
| Antigravity | `yolo` | full | never | – |
| Pleiad Agent | `default`（毎回確認。前の `auto`・`acceptEdits` もここへ寄せる） | workspace | ask | – |
| Pleiad Agent | `plan`（読むだけ。前の `readonly` もここへ寄せる） | readonly | ask | ✓ |
| Pleiad Agent | `bypass`（全部許可。クラウドのホストの既定） | full | never | – |

Pleiad Agent は選べるモードを 3 つに絞った（2026-12-01）。外したモードで保存された会話・bot・ルーティンは
`aliases` で近いものへ寄せる（`knownMode`）。始まりのモードは `isDefault` の印の付いたもの（`startingMode`）で、
クラウドのホスト（`AGENT_HOST_KIND=cloud`）では全部許可、PC のホストでは毎回確認のまま。
承認を待っている間に全部許可へ替えると、ホストが待っていた呼び出しを許可で答え、その呼び出しが終わってから CLI のモードを替える
（CLI はモードが替わると待ちを取り消して拒否にするため）。

強制できるのは sandbox を持つ Codex だけ。Claude・Antigravity の範囲は宣言であり、
超えたことを機械的に止める手段が無い。委譲の規則はこの違いを見て「聞くかどうか」を変える。

Codex の app-server プロトコルは `codex app-server generate-json-schema --out <dir>` で得られる
（`temporary/codex-schema/`、追跡外）。`ClientRequest` / `ServerRequest` / `ServerNotification` の `method` を正とする。

**Codex の実装で分かった、この表からの実際のずれ**（codex-cli 0.153.2 で確認）:

- `AskForApproval` に **`on-failure` は無い**（`untrusted` / `on-request` / `never` / `granular` の4つ）。
  上の表の auto を `on-failure` としていたのは古い。聞く回数の順が保たれるよう
  `ask`=untrusted / `auto`=on-request / `full`=never / `readonly`=on-request+read-only に割り当てた。
- **`Thread` / `Turn` の時刻は「秒」**。スキーマは `int64` としか言わないので ms と読めてしまうが、
  そのまま使うと一覧が全部 1970 年になる（実機で確認）。`startedAtMs` のように名前に `Ms` が付くものだけミリ秒。
- 承認の応答は**種類ごとに形が違う**。`item/commandExecution` と `item/fileChange` は `decision`
  （`accept` / `acceptForSession` / `decline` / `cancel`）だが、
  **`item/permissions/requestApproval` は `decision` を持たず** `{ permissions, scope: "turn"|"session" }` を返す。
- `item/fileChange/requestApproval` の params は `itemId` しか運ばない。何を許すのかを承認カードに出すには、
  先行する `item/started` で見た item を覚えておく必要がある。
- `account/login/completed` 通知は **`threadId` を持たない**。スレッドへの振り分けでは拾えない。
- **サブエージェント（multi_agent。版はモデルごとに決まり、gpt-6-astra は v2）は子スレッドで動き、承認と質問は子の `threadId` で来る**
  （`item/*/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`）。`codex-rpc` は
  `thread/started`（`parentThreadId`、`source.subAgent.thread_spawn.parent_thread_id`）、`collabAgentToolCall`（spawnAgent の
  `receiverThreadIds`）、`subAgentActivity`（`agentThreadId`）から子 → 親を覚え、孫もたどって、attach 済みの親の会話へ回す。
  承認カードの `title` に「サブエージェント <agent_path から `/root/` を外したもの>」を添える。親が外れていれば（ターン終了後）
  今までどおりエラーを返す。子の通知（本文・ツール・turn）は親の本文やツールとして出さない。承認カードに載せるアイテムだけ覚える。
  子の通知が親と同じ接続に流れることは、スキーマからの推定で、実機ではまだ確かめていない。
- **サブエージェント一覧（実行中一覧・子の会話ダイアログ）に載せる**（2026-09、`capabilities.subagents: true`）。
  - `listSubagents(threadId)` = `thread/list { parentThreadId, limit: 100 }` の子と、実行時に覚えた子（`rpc.parents`、
    親の `subAgentActivity` / `collabAgentToolCall`）の**和**。前者は app-server の永続化の間合いに、後者は子の通知が
    この接続に流れるかに依存するので、どちらにも寄りかからない。**返ってきた行は `parentThreadId` で絞り直す**
    （このパラメータを知らない版は黙って無視して普通の一覧を返しうる）。行が `parentThreadId` を持たない・パラメータを撥ねられた
    版では以後 `thread/list` を使わず、実行時に覚えた子だけに落ちる。`sourceKinds` は不要（`parentThreadId` だけで子が返る）。
    既定の `thread/list`（左の一覧）には子は出ない。
  - `getSubagentMessages` = `thread/read { threadId: 子, includeTurns: true }` → `threadToMessages`。子であること
    （`parentThreadId` / `thread_spawn.parent_thread_id`、無ければ実行時に覚えた親）を確かめてから返す。`agentId` は形も確かめる。
    `limit` を超えたら先頭と末尾を残す（Claude と同じ）。子には `userMessage` が無い（依頼文は親から注入されて item にならない）。
  - `getSubagentOrigin` = 親の `subAgentActivity(kind=started, agentThreadId)` の `id`（= spawn の function call id `call_…`）、
    無ければ spawnAgent の `collabAgentToolCall` の `id`。どちらも `tool.start` の `event.id` と同じ item id。
  - `getSubagentState` = `subAgentActivity.kind`（started → running、completed → completed、interrupted → stopped。interacted は届けただけなので状態を変えない）と
    `collabAgentToolCall.agentsStates`（pendingInit/running → running、completed、errored → failed、shutdown/interrupted → stopped、
    notFound は分からない）。後から来たものが勝つ。終わった子が再び走るのは、子のターンが始まったとき（`turn/started` を子の
    thread で見たとき。`send_message` の `trigger_turn: true` など）と、collab の sendInput・followupTask が running を返したとき。
    `trigger_turn: false` の送信（interacted・sendMessage が completed を返す）では終わった子は completed のまま。
    時刻は実行時なら通知の `startedAtMs` / `completedAtMs`、履歴なら子の Thread の
    `createdAt` / `updatedAt`（無ければ親のターンの時刻）。
  - server は 4 秒ごとに全部を呼ぶ。一覧は 2 秒、親の items（origin / 状態を通知で見ていない子のため）は 10 秒覚える。
    親が native の接続で走っている間の状態は通知だけで答える。終わった子の本文は `updatedAt` が変わらなければ読み直さない。
    `useStateDbOnly` は付けない（走っている子が state DB に入る間合いが未確認。実機 0.153.2・rollout 875 本の環境で、
    付けなくても `thread/list { parentThreadId }` は 1〜2ms で返った）。
  - 委譲カード: `subAgentActivity` / `collabAgentToolCall` を `{ label: "委譲", shape: "delegate" }` で描く（`subagentTools` も同じ 2 つ）。
    `description` は `agent_path` から `/root/` を外したもの（started 以外は「（完了）」などを添える）。
    `collabAgentToolCall` は `prompt` / `model` も渡す（spawn の開始時は `receiverThreadIds` が空なので、見出しは prompt の 1 行目）。
- **thread/start の応答待ちの間は、見知らぬ `threadId` の frame を預かる。** 応答の id と一致したものだけを、届いた順に新しいセッションへ渡す（`adopt`）。
  残りは捨て、request にはエラーを返す。`threadId` を持たない通知は受け皿に渡さない。

#### Codex の実行前の拒否（2026-09、issue #24）

**`yolo`（never / danger-full-access）でも、Codex は組み込みの危険コマンドの判定で一部のコマンドをプロセスを作る前に拒否する**
（codex-cli 0.156.1 で確認。理由は `blocked by policy` など。削除に限らず `Stop-Process`・`Start-Process`・`New-Item` なども）。
拒否は承認に回らず、`item/started`・`item/completed` のアイテムを作らない。`error` 通知にもならず、ターンは `completed` で終わる。
`thread/read` にも残らない。モデルへのツールの出力（`` exec_command failed: CreateProcess { message: "Rejected(\"`…` rejected: blocked by policy\")" } ``）として、
Codex の rollout（`~/.codex/sessions/…/rollout-*.jsonl` の `response_item`）にだけ残る。

Pleiad はターンの後で rollout を読んで拾う（`core/backends/codex-rejections.mjs`、[ADR 0035](adr/0035-read-codex-rollout-for-rejections.md)）。

- `thread/start`・`thread/resume` の応答の `thread.path`（[UNSTABLE]）を覚える。ephemeral（タイトル生成）では読まない。
- `turn/start` の直前にファイルの長さを取り、`turn/completed` の後にその位置から末尾までだけを読む（まだ無ければ 0 から。最初のターンでファイルができる）。
  最後の改行より後（書きかけ）は捨てる。`internal_chat_message_metadata_passthrough.turn_id` がこのターンのものだけを見る。
- 呼び出しの行はあるのに出力の行がまだ無ければ（rollout の書き込みの遅れ）、50ms から伸ばして合計 0.75 秒まで読み直す。ターンの終わりの行（`task_complete` / `turn_aborted`）があれば待たない。
- 拾うのは出力の先頭（`exec_command` を直接呼んだ `function_call_output`）か `Script error:\n` の直後（code mode の `exec` の `custom_tool_call_output`、続きを待つ `wait` の `function_call_output`）にある文だけ。
  途中に引用されただけの同じ文（issue の本文を読んだ結果など）は拾わない。Rust の Debug 形式を 2 段戻し、`` `<描いたコマンド>` rejected: <理由> `` はポリシーの拒否、
  `Failed to create unified exec process: …` はプロセス作成の失敗（同じ形に包まれて来る）、それ以外は `other`。描いたコマンドは POSIX の語分けで `[shell, -Command, script]` に戻す。
- 見つけたら `turnResult` の前に、会話へ `tool.start`（`name: "commandExecution"`、`input: { command, cwd: null, rejected: true }`、`id` は call id）と
  `tool.result`（`isError: true`、本文は「Codex の安全判定で実行前に拒否された（理由）」と生の文、`rejection` に構造）を出す。
  **会話を開き直すと消える**（履歴は `thread/read` から作り、そこに拒否は無い）。残すには Pleiad 側に別の記録を持って履歴に差し込む必要があり、
  差し込む位置（どの発言の間か）が `thread/read` の items からは決まらないので、今はしない。委譲の結果（`rejections`）には残る（docs/agent-delegation.md「実行前に拒否されたコマンド」）。
- 読めない・形が違うときは診断ログに記録し、ターンの結果は変えない。rollout の行の形は公開の約束ではないので、Codex の版で変わりうる。
- `approvalRequested` は、同じターンで同じ call id（承認要求の `itemId`）の承認を求められたか。
- 上流が拒否を `commandExecution`（`declined`）のアイテムとして出すようになれば、この読み取りは要らなくなる。

**worktree と作業ディレクトリ（承認済み（2026-10-05）、[ADR 0136](adr/0136-worktree-opt-in.md)）。** 会話の cwd が worktree（`<リポジトリ>.pleiad/<id>`）になるのは、人が作業場所の面で「worktree で始める」を選んだときか、委譲で `isolate: true` を指示したときだけ。前者は `setTurnSettings` の cwd で次のターンに予約する。片付けで消す前に会話の cwd と予約を元の場所へ戻す（理由 `worktreeBack`）。worktree の中の会話の行は `worktree: { id, branch, origin }` を持ち、最近の場所の候補は元の場所にする。

**codex の実行ファイル**は `AGENT_HOST_CODEX_BIN`（既定 `codex`）。
**agy の実行ファイル**は `AGENT_HOST_AGY_BIN`（既定 `agy`）。
**agy の起動の待ち**は `AGENT_HOST_AGY_START_MS`（既定 120 秒）、**中断の猶予**は `AGENT_HOST_AGY_CANCEL_MS`（既定 5 秒。§2.8）。
**agy のモデル一覧を古いとみなすまで**は `AGENT_HOST_AGY_MODELS_TTL_MS`（既定 5 分。§2.8）。
**次の発言を待つ agy を止めるまで**は `AGENT_HOST_AGY_IDLE_MS`（既定 30 分。`0` で止めない。§2.8「待っている agy を時間で止める」）。

### 2.7 ターンの外: 会話に残る裏の作業（2026-09）

Claude は裏の subagent を待つ間ターンを保持する（§2.2 の `phase: waiting`）。Codex は違い、
**バックグラウンド端末（issue #6）がターンの終わった後も残る。**
ターンの外に残る作業を扱うために、server はバックエンドに口を渡す。バックエンド非依存で、今は Codex が使う。

```js
backend.attachHost?.(host)   // server の起動時に 1 回。wrapBackend の後の各バックエンドに渡す
host = {
  background(sessionId, tasks),  // その会話でターンの外に残っている裏の作業の全量（tasks は §2.2 background と同じ形）。空で消える
  event(sessionId, event),       // ターンの外で起きた、会話に属する正規化イベント
}

backend.stopBackground?.(sessionId, taskId)   // その裏の作業を 1 本止める -> { stopped }。WS の stopBackground コマンドから
backend.getBackgroundTask?.(sessionId, taskId) // WS loadBackground から端末の詳細を読む。停止や再開はしない
```

`stopBackground` / `loadBackground` が探す先は 2 つある（server の `findBackgroundTask`）。
ターンの外に残っているもの（`runtime.background`。Codex）と、**走っているターンが抱えているもの**
（`turn.info.background`。Claude の `phase: waiting`）。画面はどちらも作業ダイアログの同じ行として並べる。

**Claude の停止**（`core/backends/claude.mjs`、2026-09）: バックグラウンドのコマンドはターンが保持しているので、
止める相手は走っている `query` そのもの。会話 id → `Query` の表（`liveQueries`）を持ち、`Query.stopTask(taskId)` を叩く。
CLI は `status: "stopped"` の `task_notification` を返し、tracker がそれで一覧から消す（**先回りして印を消さない**）。
SDK の `perTaskStopAffordance` は**宣言しない**。宣言すると中断（interrupt）がバックグラウンドのタスクを
殺さなくなり、「中断はターンごと」の約束が変わってしまう。`stopTask` はこの宣言なしで効く。

**Claude の出力の取得**（`getBackgroundTask`、2026-10）: 同じく走っている `query` の `Query.getTaskOutput(taskId)`
（control の `get_task_output`。SDK 0.3.288 で実在。`sdk.d.ts` の `Query` には宣言が無いので `typeof` で確かめて呼ぶ）。
返り値は `{ output, total_bytes, truncated }` で、`output` は**末尾 8 KiB**（UTF-8・端末の制御文字を含む）。
シェルと Monitor のタスクが対象で、走っている間も終わった直後も読める。知らない id・シェル以外は CLI が断る（null を返す）。
Pleiad は制御文字を落とし（`stripAnsi`）、`outputTruncated` と `outputTotalBytes`（画面の「出力は末尾のみ（全体 10.8 KB）」）を付ける。
コマンドの本文は SDK の `description` ではなく、`task_started` の `tool_use_id` でつないだ Bash の `tool_use` の `input.command`
（tracker の `taskDetail`）。状態・時刻も tracker から引く。サブエージェント（`kind: "agent"`）は出力ではなく `loadSubagent` で読むので null。
一覧から外れた（完了通知の来た）タスクも、ターンが走っている間は server が走っているターンのバックエンドへ尋ね、最後の出力を 1 回読める。
ターンが終わると `Query` を手放すので null（画面は最後に取った出力と「終了」を残す）。
試験は `tests/unit/claude-background-output.mjs`（SDK の身代わり）と `tests/browser/claude-background-output.mjs`
（偽の CLI `tests/lib/fake-claude-cli.mjs` が `get_task_output`・`stop_task` に本物と同じ口で答える）。

`sessionId` は**Pleiad の会話 id**（`runTurn` の `hostSessionId`）。バックエンドを乗り換えた会話では
ネイティブ id と別物なので、通知を引く鍵と報告先を分けて持つこと。

**`event`（2026-09）**: ターンを作らずに正規化イベントを 1 件だけ会話へ流す。`running` にも使用量にも出ない。
通せるのは `tool.result` だけ（server の `OUTSIDE_TURN_EVENTS`）。用途は 1 つで、Codex のバックグラウンド端末が
ターンの終わったずっと後に終わったとき、走ったままに見えているツールカードへ結果を差し込むこと。
何でも流せる口にはしない（本文や `turnResult` をターンの外から出すと、web の吹き出しと稼働表示の前提が崩れる）。

**会話単位の background**（`setBackground`）:
- server は `runtime.background` に会話ごとに持ち、`running.background` に載せる。変わったらすぐ `running` を配る。これがある間は 4 秒の定期便も回る
- `count` には入れない。デスクトップは `count > 0` の間は終了させない。ターンの外の作業（dev サーバの端末など）に終了を塞がせない
- 委譲の子の結果と、依頼元への完了通知は、終わりを待つもの（`behindOfTasks` と同じ基準。server の `awaitedBackground`）だけを待つ。端末は待たない（agent-delegation.md「子に残った裏の作業」）
- web: ターンが走っていない会話でも、待てるもの（§2.2 の `behindOfTasks`）が 1 本以上あれば衛星（一覧の行・畳んだ見出し・稼働表示）。
  ターンが走っていればターン行が優先（弧、または Claude の `waiting` なら衛星）。中断は出さない。
  Codex の端末は `kind: "terminal"` で待てるものに数えないので、端末だけなら衛星は出ない（会話末尾の「バックグラウンド N」から開く）

**requeue**（送れなかった）:
- server がターンを始められない（同じ会話が走っている・裏の作業が残っている・同時ターンの上限）とき、委譲の依頼と完了通知は `'requeue'` を返し、
  後で送り直す（[agent-delegation.md](agent-delegation.md)）
- バックエンドの `runTurn` が `{ requeue: true }`（相手が別のターンを走らせていて何も届かなかった）を返す口も残っている。今これを返すバックエンドは無い
- その場合 server は完了として扱わない: 使用量も `completedAt` も残さない、後続の送信待ちも保留しない。`turnEnd { requeued: true, completedAt: null }` を出す
- message-queue はその送信を `queued` に戻し、会話が空いたら改めて kick する
- web は出していた吹き出し（`userMessage` の `messageId`）を引っ込め、送信待ちの側に出す（届いてから改めて出る）

procway-code への対応は 2026-09 に終了した（旧会話は読むだけ。`core/backends/index.mjs` の `RETIRED`）。

**Codex での対応**（`core/backends/codex.mjs`、`core/backends/codex-background.mjs`、issue #6）:
- Codex の `unified_exec`（既定で有効）が起こした端末は、**ターンが終わっても動き続ける**（dev サーバ、`python -m http.server` など）。
  `turn/completed` は端末の終了を待たずに届き、端末の `item/completed` は**終わったターンの turnId のまま**、数分〜数十時間後に届く
- 見張りは**スレッドごと**で、`runTurn` の attach / detach とは独立に `rpc.onNotify`（全通知の聞き手）で受ける。
  以前は detach 以降の通知を捨てていたので、ターンが終わると同時に印が消え、ツールカードは「実行中」のまま残っていた
- 数え方: `item/started` で見た `commandExecution` のうち、`turn/completed` の時点で終わっておらず、`processId` を持つか
  `source` が `unifiedExec*`（`CommandExecutionSource` = `agent` / `userShell` / `unifiedExecStartup` / `unifiedExecInteraction`）のものを
  `kind: "terminal"` として持つ。`processId` は `item/started` で null のことがあるので `item/commandExecution/terminalInteraction` で補う
- 引くのは遅れて届いた `item/completed`。同時にその結果を `host.event` で会話へ流し、終わったターンのツールカードに差し込む
- `turn/completed` が来ない終わり方（`error` 通知・中断）でも `runTurn` の `finally` が裏へ回す
- **全部消す**のは app-server が落ちた・入れ替わったとき（`CodexRpc.onDown`。走っていた端末は道連れ）。
  contextRuntime のターンはターンの終わりに app-server ごと落とすので見張らない。`ephemeral`（タイトル生成）も数えない
- 見張るのは Pleiad が 1 度でもターンを回したスレッドだけ。子スレッド（サブエージェント）の通知も同じ接続に流れてくるが、
  会話を持たないので数えない（親のターンをまたぐ子は、親スレッド 18 本・親ターン 208 本の記録で 0 件。出てきたら同じ仕組みに `kind: "agent"` で足す）
- **`waiting` には数えない**。Codex は `phase` を出さず、端末が残るのはターンが終わった後。`running.background` には残すが、端末だけなら衛星もAIの経過時間も出さない。会話ヘッダーの「端末 · 件数」から開く。
  `ThreadStatus.activeFlags` は `waitingOnApproval` / `waitingOnUserInput` の 2 つだけで、「裏で走っている」を表す値が無い
- **照合**（`thread/backgroundTerminals/list`）: 取りこぼした終了を引くために、端末を数えている間だけ 60 秒ごとに問い合わせる
  （`AGENT_HOST_CODEX_RECONCILE_MS`）。**`generate-json-schema` の出力には現れない**（experimental）。
  実機に直接問い合わせ、端末を 1 本起こして確かめた形（codex-cli 0.154.0-alpha.6.2、2026-09-16）:

  | method | 引数 | 応答 |
  |---|---|---|
  | `thread/backgroundTerminals/list` | `{ threadId, cursor? }`（cursor は数字の文字列） | `{ data: [...], nextCursor: string\|null }` |
  | `thread/backgroundTerminals/terminate` | `{ threadId, processId }`（processId は数字の文字列） | `{ terminated: boolean }` |
  | `thread/backgroundTerminals/clean` | `{ threadId }` | `{}` |

  `data` の要素: `{ itemId, processId, command, cwd, osPid, cpuPercent, rssKb }`。
  `itemId` は `commandExecution` の id そのものなので、数えているものとそのまま突き合わせられる。

  一覧は**ページング**なので `nextCursor` を最後まで追う。**途中までのページで引いてはいけない**
  （次のページに居るだけの生きている端末を消すと、issue #6 の症状に戻る）。読み切れなければ何もしない。
  スレッドが**ロード済み**でないと `thread not found` になる（Pleiad は毎ターン resume するので通る）。
  古い版（0.147.0 で確認）はこの method を持たない。**「そんな method は無い」は `-32601` ではなく `-32600` +
  `unknown variant`** で返るので、そちらで見分ける。`-32600` でも `thread not found` は一時的な事情なので、
  そのスレッドを 1 回飛ばすだけにして、照合そのものは止めない
- **読む**（`loadBackground`）: 一覧の行を押すとコマンド・作業場所・起動時刻・出力を開く。Codex の出力は `item/commandExecution/outputDelta` をターン前後とも追跡し、末尾64K文字まで保持する。詳細を開いている間だけ取得する。終了後は最後に取得した内容であると明記する。
- **止める**（`stopBackground`）: 一覧・詳細の独立した停止ボタンから 1 本ずつ止める。行クリックでは停止しない。
  `background` の tasks の id は `commandExecution` の itemId だが、codex が求めるのは **processId** なので、
  見張りが覚えているものへ引き直す（`processIdOf`）。止めた後は**先回りして印を消さず**、codex に数え直させる
  （止めたつもりで生きている端末の印を落とす方が、消え遅れるより悪い）。
  web は作業ダイアログ（「裏で動いているもの」）に行として出し、`capabilities.stopBackground` のあるバックエンドにだけ
  「止める」を出す。中断（`abort`）はターンを止めるもので、これとは別物
- `thread/backgroundTerminals/clean` は使っていない（何をどこまで消すのかが実機で確かめられていない）
- **古い codex での振る舞い**: `backgroundTerminals` は 0.147.0 には無い（0.153 以降にある）。
  数えること自体は遅れて届く `item/completed` だけでできるので、**印は出る**。
  効かなくなるのは「取りこぼしの照合」と「止める」の 2 つだけ。止めようとしたときは生のプロトコルエラーを見せず、
  `codex update` で直せると伝える。Pleiad が使う codex は PATH の `codex`（`AGENT_HOST_CODEX_BIN` で上書きできる）で、
  ChatGPT デスクトップアプリが自前で持つ copy とは**別の install**（アプリを更新しても PATH の方は上がらない）

### 2.8 Antigravity CLI（`agy`、2026-09）

**Google のサブスク枠（AI Pro / Ultra）を正規の手段で使える唯一の道。** 経緯:

- 2026-06-18、Google は**個人向けの Gemini CLI を終了**し Antigravity へ移した。
  個人アカウントの `oauth-personal` は `This client is no longer supported for
  Gemini Code Assist for individuals … migrate to the Antigravity suite` で撥ねられる
  （利用者の実機で確認）。Code Assist Standard / Enterprise ならまだ通る
- Gemini API キーは**別建ての従量課金**で、サブスクの枠は流れない
- 公式の Antigravity SDK（Python）も **API キーか Vertex しか受けない**
  （[antigravity-sdk-python#20] が OAuth 対応の要望として open）
- そこで一度入れた gemini-cli（ACP）バックエンドは**廃止した**

**接続口**は `agy acp`（ACP。JSON-RPC 2.0 を stdio で、1 行 1 JSON。2026-11 に stream-json から替えた。[ADR 0365](adr/0365-antigravity-on-acp.md)）。
共通の口 `AcpClient`（`core/backends/acp-client.mjs`）に agy 固有の差（`core/backends/antigravity-acp.mjs`）を載せ、保持役は `core/backends/acp-held.mjs`（会話の寿命 `lifetime: 'conversation'`）。
最低の版は 1.5.15（`MIN_ACP_VERSION`）。それ未満は古い口へ落とさず、「`agy update` で更新してください」と返す（送信・圧縮・ログイン状態の確認のどれでも同じ文）。
旧い口 `agy --print= --input-format stream-json --output-format stream-json` は廃止した。`agy --print` は `/usage`（`antigravity-usage.mjs`）と、使っていない提案（`antigravity-suggest.mjs`）にだけ残る。

実機で確かめたこと（1.2.x は旧い口、1.5.17 は ACP。項ごとに版を書く）:

- 未ログインだと（1.2.4 の `--print` の口。`agy acp` では未確認）stderr に OAuth の URL を出し「Or, paste the authorization code here and press
  Enter:」と促す。**ただしその入力は端末からしか読まない。** パイプした stdin に認可コードを
  書いても完全に無視され、60 秒で `authentication failed or timed out` になる（実測）。
  公式も同じことを書いている: *Headless mode uses your cached credentials. Authenticate once
  with an interactive `agy` session first.*
  **だから Pleiad はログインを自分で回さない**（§下）
- 認証が要るとき、`sign in`・`authentication required` を含むエラーで落ちる。Pleiad はこれを未ログインの確定（`authGuess = 'out'`。`AUTH_REQUIRED`）にして、端末で叩くコマンドの案内を出す。`agy acp` が実物で返す文面は未確認（旧い口では `result` の `status: "ERROR"` で必ず出た）
- `agy models` は未ログインだと `Please sign in to view available models` で落ちる。
  資格情報は **OS の資格情報ストア**（macOS のキーチェーン: service `gemini` / account `antigravity`）に
  あってファイルとして読めないので、**ログイン判定は `agy models` に聞く**
- `agy models` は `agy --print …` 系と違って **headless の公式保証が無い**（実機では「Please sign in」で落ちたが、
  環境によっては認証待ちになり得る）。**だから、このプロセスでログイン済みと確かめられた所でだけ起こす**:
  - 人の明示（`authStatus` の probe・ログインの見張り）で引き、その一覧を控える
  - 認証を通ったターンの `session/prompt` の応答でも確かめる（このプロセスが受けた・本文のある `stopReason: 'end_turn'` だけ。
    保持役の付け直しが再生した過去の行・本文の無い完了は証拠にしない）
  - 一覧が無いのに送信が覚えたエフォートを要るときは、公式の読み取り専用 `/usage`（1.1.11+。
    未認証なら `authentication required` で落ちて OAuth を始めない）でログインを確かめてから自分で引く。
    引けなければ、別の強さで黙って走らないようその送信を止める（`requireModelCatalog`）。
    「確かめる→引く」の全体は 1 本の promise に束ねるので、再起動直後に並ぶ送信は同じ結果を受け取り、
    `/usage` も `agy models` も 1 本だけ起こす。**再試行は直前の失敗から 30 秒**控える
    （`AGENT_HOST_AGY_MODELS_GATE_RETRY_MS` で縮められる）。裏の取得が一時的な理由で落ちても、
    TTL いっぱい送信が断られないように、裏の引き直しの間隔（TTL）とは分けている
  - 使用量（`/usage`）が読めて一覧が無いときは、裏で 1 回引く（間隔の制限あり）
  - ログイン済みの間は、`models()` が読まれたときに TTL を超えた一覧を裏で引き直す（下）
  見通しが未確認（'unknown'）・未ログイン（'out'）の間は、受動の照会も送信の関所も `agy models` を起こさない。
  取れた一覧は `AGENT_HOST_DATA/antigravity/models.json` に写す（取れた時刻 `fetchedAt` 付き。再起動後も
  保存済みのモデル・エフォートを戻すため）。**写しはログインの証拠にしない**（`authGuess` は動かさない）
- `agy models` の出力は `id<TAB>表示名`（例 `gemini-3.8-flash-high<TAB>Gemini 3.8 Flash (High)`）。段違いは別の id で並ぶ（1.2.8 で確認）。agy 1.5.7 で `gemini-4-hydrogen-{low,medium,high,xhigh}` が増え、xhigh は Hydrogen の系統の 4 つ目の段になった（ほかの系統は 3 段のまま）。
  既定のモデルは設定ファイルに出ない。agy は起動のたびにログへ `Propagating selected model override to backend: label="…"` を書くので、
  Pleiad は `agy --log-file <一時ファイル> models` で呼び、その label を既定として読む（公開の口ではないので、取れなければ「既定（agy の設定）」）
- 「既定」（モデル `''`）のターンでも、読んだ既定のモデル（`models[""].resolvesTo`）を `session/set_config_option`（`model`）で明示する（`agyTarget`・`applyTarget`）。
  省くと agy はその時点の自分の既定を使い、Pleiad が読んだ後に agy 側で既定が変わると、画面の「既定（モデル名）」・使用量の枠と別のモデルで走って別の枠が減る（issue #161）。
  既定が読めていなければ何も渡さない。読んだ一覧は `AGENT_HOST_AGY_MODELS_TTL_MS`（既定 5 分）を過ぎると、**ログイン済み（'in'）の間だけ**、一覧を読んだとき（`models()`）に裏で `agy models` を引き直す。
  失敗したら前の一覧を残し、TTL まで試さない。写しから戻しただけ（'unknown'）では起こさない。モデルは走らせたままでも替わる（`session/set_config_option`。今のモデルと違うときだけ呼ぶ）ので、agy は起こし直さない
- 1.2.8 では `agy -p "/model"` などの slash コマンドは**通常のプロンプトとして LLM に送られる**（changelog 1.1.11 の「quota を使わずに答える」は当てはまらなかった。実測）。調べるのに使わない（ACP の `/compact` は、`available_commands_update` に載っているときだけ `session/prompt` で送る。下の「圧縮と文脈の量」）
- サブコマンドは `agent(s)` / `models` / `mcp` / `plugin` / `remote-control` / `update` /
  `changelog` / `install` / `help`。**会話を列挙するサブコマンドが無い**（ACP の `session/list` で取り込むかは決めていない。ADR 0365）
- **`session/prompt` には時間切れを付けない**（`timeoutMs: 0`）。旧い口の `--print-timeout`（既定 5m0s。5 分を超えたターンを
  `status:"SUCCESS"` / `response:""` / `usage` 全 0 の `result` で打ち切り、agy 本体は裏で走り続けた。2026-09-16 に実測）は ACP には無い
  （`AGENT_HOST_AGY_PRINT_TIMEOUT` も無くなった）。ターンの終わりは `stopReason`（`end_turn`・`cancelled`・`max_tokens`・`max_turn_requests`）で決まる。
  止めるのは、中断（`session/cancel`。`CANCEL_GRACE_MS` の 5 秒待っても終わらなければ agy を止める）と、会話ごとの待ちの時間切れ（`IDLE_MS`。下）だけ
- **MCP のツールは `call_mcp_tool` の名前で、`{ ServerName, ToolName, Arguments }` の引数で出る**（stream-json の `tool_info` で 1.2.14 に実測。ACP では `tool_call` の `title`（無ければ `kind`）と `rawInput` から同じに読む。実物の `agy acp` での形は未確認）。
  `ServerName` はモデルが埋めず空のことが多いので、`ToolName` で見分ける。ツールの定義はサーバー名の階層なしで
  `~/.gemini/antigravity-cli/mcp/<ツール>.json` に書かれるので、一般的な名前は他のサーバーと衝突しうる（`ply_computer` は中継で `ply_computer_` を付けて見せる）。
  `output` は text ブロックをつないだもので、画像はファイルに退避して末尾に `[Resource offloaded to file:///…]` を足す（モデルは `view_file` で開く）。
  **旧い口では、1 回の MCP の呼び出しは 3 分で切れ**、agent.md の `mcpServers` に何を書いても伸びない（computer-use.md「エージェントごとの値」）。ACP の口での上限は未確認
- **ツールは `tool_call`（開始）と `tool_call_update`（完了）の通知で来る。** `status` が `completed`・`failed` のものを `tool.result`、それ以外の初出を `tool.start` にする。
  同じ `toolCallId` は 1 つのツールとして畳み、結果は 1 度だけ出す（`finished`）。結果の本文は `rawOutput.output`（無ければ `content` の text）。
  旧い口の `step_update` が同じ `step_index` で `ACTIVE` → `DONE` の 2 回来て、両方を同じに扱うとツールが二重に並んだ問題に当たる
- 調べるときのログは `~/.gemini/antigravity-cli/log/cli-<日時>.log`（`cli.log` が最新への symlink）

| | Antigravity CLI |
|---|---|
| プロセス | `agy acp`。**1 プロセス = 1 会話**（codex / claude の共有 1 プロセスとは違う）。保持役の `lifetime: 'conversation'`（`acp-held.mjs`） |
| 新規 | `initialize` → `session/new { cwd, mcpServers, _meta }`。`sessionId`（agy が決める UUID）をそのまま Pleiad の会話 id にする |
| 再開 | `session/resume` → `session/load`（どちらにも `cwd`・`mcpServers`・`_meta` を渡す）。会話が無い（`notFound`。-32002）ときだけ `session/new` で新しい会話にする |
| 本文 | `session/update` の `agent_message_chunk`（**真のデルタ**） |
| 思考 | **流さない**（thought chunk は出さない。`thinking_tokens` は `usage_update` の集計だけ） |
| ツール | `tool_call` / `tool_call_update`（上の実測と読み方。開始と完了に分ける） |
| 承認 | **あり**。`session/request_permission`（`allow_once`・`reject_once`・`allow_always`）を承認カードへ繋ぐ（§下。`approvals: 'interactive'`・`alwaysAllow`） |
| 中断 | `session/cancel`（通知）。`CANCEL_GRACE_MS`（5 秒）待って終わらなければ agy を止める。会話は agy 側に残るので、次の発言は同じ会話の続き |
| 途中送信 | **あり**。走っているターンへ `session/prompt` を重ねる（`acp-steer.mjs`。`steer`・`steerConfirms`） |
| 完了 | `session/prompt` の応答の `stopReason`（`end_turn` → ok、`cancelled` → 中断、`max_tokens`・`max_turn_requests` → limited、ほかは失敗）。拒否された操作は応答の `_meta.antigravity.deniedActions` |
| 使用量 | `usage_update` の `_meta.antigravity.usage`（`input_tokens` / `output_tokens` / `cache_read_tokens` / `thinking_tokens`。`input_tokens` はキャッシュ読みを含まず、`total_tokens` = input + output + thinking。形と累計の性質は agy 1.5.2 の stream-json の `result.usage` で実測したもの。ACP の `usage_update` が同じ累計かは、実物ではまだ確かめていない）。**値は agy の会話の始まりからの累計**と見て、`session/resume` で起こし直した別のプロセスでも続きから数える。Pleiad はそのターンの生の累計を控えのターンの記録（`turnResults` の `usage`。`core/backends/antigravity-store.mjs`）に残し、次のターンは控えにある前のターン（送信の時刻が前で最も新しいもの）の累計との差をそのターンの使用量にする。控えから読むので、サーバーの再起動・保持役の付け直し・プロセスの入れ替えを挟んでも基準が残り、同じターンを読み直しても差は変わらない。新しい agy の会話は 0 を基準にする。基準の無い再開（控えに累計を残す前から続く会話の、最初の 1 ターン）は多めに数えないよう使用量を出さず、累計だけを控えて次のターンの基準にする。どれかの値が前のターンの累計より減っていたら、agy が数え直したとみなし、その累計をそのままそのターンの分にする。全部 0 の累計（打ち切りなど）は使用量を出さず、再開では基準にもしない（`core/backends/antigravity.mjs` の `usageDelta`・`usageBaseOf`）。usage の出来事には Claude・Codex と同じ形にそろえて渡す: `inputTokens` = input + cache_read（入力はキャッシュ読みを含み、`cachedTokens` = cache_read はその内訳）、`outputTokens` = output + thinking。そろえる前（〜2026-10-04）の記録は `cachedTokens` が `inputTokens` を超える |
| 文脈の量 | `usage_update` の `used` / `size`（`contextWindow`） |
| 一覧・履歴 | **無し**（agy 側の会話の一覧は取り込まない）→ Pleiad が控える（§下） |
| タイトル・状態タグ・fork | 無し → sidecar / Pleiad の写し（分岐は [message-fork.md の「Antigravity の境界調査」](message-fork.md#antigravity-の境界)） |
| モード | `default`（都度確認）・`accept-edits`・`auto`・`plan`（`session/set_config_option` の `mode`。走らせたままでも替わる）と、`yolo`（起動の旗 `--dangerously-skip-permissions`。起動の時にしか決まらない）。新しい会話の既定は `yolo`（§下） |
| モデル・effort | `session/set_config_option`（`model`）。走らせたままでも替わる（liveModel / liveEffort / liveMode は `true`）。effort は段違いの id（`gemini-3.8-flash-low` / `-medium` / `-high`、Hydrogen は `-xhigh` も）を選ぶことと同じなので、段は同じ系統の id に解決して `model` に載せる（`agyTarget`。`core/backends/antigravity-models.mjs`）。`thought_level` を設定するのは、モデルの id が分からず段だけ決まっているときの最後の手で、実機では確かめていない |
| 認証 | **端末でのサインインが要る**（Pleiad からは回せない。§下） |

呼び出しと通知の形（`agy acp` が話す ACP。1 行 1 JSON。値は抜粋）:

```jsonc
// Pleiad → agy（要求）
{"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}}
{"method":"session/new","params":{"cwd","mcpServers":[…],"_meta":{"antigravity":{"systemPrompt":{"append"}}}}}
{"method":"session/set_config_option","params":{"sessionId","configId":"mode|model|thought_level","value"}}
{"method":"session/prompt","params":{"sessionId","prompt":[{"type":"text","text"}]}}
// Pleiad → agy（通知）
{"method":"session/cancel","params":{"sessionId"}}
// agy → Pleiad（通知）
{"method":"session/update","params":{"sessionId","update":{"sessionUpdate":"agent_message_chunk|tool_call|tool_call_update|usage_update|available_commands_update|current_mode_update|config_option_update"}}}
// agy → Pleiad（要求）
{"method":"session/request_permission","params":{"sessionId","toolCall":{"toolCallId","title","rawInput"},"options":[{"optionId","kind":"allow_once|reject_once|allow_always"}]}}
// session/prompt の応答
{"result":{"stopReason":"end_turn|cancelled|max_tokens|max_turn_requests","_meta":{"antigravity":{"deniedActions":[{"action","display_name"}]}}}}
```

**承認は `session/request_permission` で受ける**（`approvals: 'interactive'`。2026-11。旧い口では対話承認が無く、`approvals: 'none'`・`alwaysAllow` は不可能だった）:

- agy が出すツールの確認（`allow_once`・`reject_once`・`allow_always`）を、Pleiad の承認カード（`askPermission`）へ繋ぐ。「常に許可」（`alwaysAllow`）が使える。
  `askPermission` が無い呼び出しと題の無い要求は拒否で返し、ターンの中断のときは `cancelled` で返す
- モード（`MODES`。`core/backends/antigravity.mjs`）:

  | モード | 範囲 | 自律 | 渡し方 |
  |---|---|---|---|
  | `default`（都度確認） | full | ask | `session/set_config_option`（`mode`） |
  | `accept-edits` | full | ask | 同上 |
  | `auto` | full | judge | 同上 |
  | `plan` | readonly | ask | 同上 |
  | `yolo`（確認しない） | full | never | 起動の旗 `--dangerously-skip-permissions` |

- **`yolo` は起動の時にしか決まらない**。`yolo` とそれ以外の行き来は agy を起こし直す（`session/resume` で会話は続く。`setModeLive` が false）。それ以外どうしは走らせたままで替わる
- **新しい会話の既定は今までどおり `yolo`**（確認しない利用を黙って変えない。既定を `default` にするかは [ADR 0365](adr/0365-antigravity-on-acp.md) の残る課題）
- `session/set_config_option` は、返ってきた `configOptions` の `currentValue` が頼んだ値と違えば断られたと見なして失敗にする（`configRejected`）
- 範囲（`scope`）は宣言で、機械的には強制できない（`enforced: false`）

**制限した会話だけカスタムエージェント**: Pleiad 担当の Skills または MCP で agy 自身の分を止める会話（`agyRestricted`）だけ、`--agent ply-context` で走る。
agy のカスタムエージェントは frontmatter に `tools` を書かないと書き込み系ツールを一切持たず、`--dangerously-skip-permissions` を付けても（`permission_mode` は
always-proceed のまま）読むだけになる（旧い口で観測）。そこで定義に `tools` を明示する。
名前を書ける範囲と、`tools: "*"` を採らない理由は `core/backends/antigravity-context.mjs` の `TOOLS`。
**それ以外の会話は既定のエージェントのまま**で、Pleiad の指示は `session/new` の `_meta.antigravity.systemPrompt.append`、
MCP は `mcpServers`（1 本に束ねた stdio の中継 `ply_<先頭の種類>`。env は `[{ name, value }]`）で渡す。既定のツールと、作業場所の `AGENTS.md` の読み込みはそのまま持つ。
渡すものの鍵が前のターンと変われば、起動の時にしか渡せないので agy を起こし直す（`keysOf`）。

**組織の管理ポリシー**（issue #169）: 組織のアカウント（Gemini Enterprise）でログインした agy では、
管理者の設定（Gemini Enterprise › 設定 › AI デベロッパー ツール › セキュリティ。英語の画面は Settings › AI developer tools › Security）が
`--dangerously-skip-permissions` より優先される。実機（agy 1.5 系）の旧い口で確かめた形。ACP の口は同じ意味の値を別の場所から読む（組織のアカウントでの ACP の実測はまだ）:

- 「ターミナル自動実行モード」（値は「要審査」「サンドボックスで続行」「常に続行」）が「要審査」だと、`permission_mode` が `request-review` になる
  （skip のときは `always-proceed`。「サンドボックスで続行」のときの値は見ていない）。旧い口は `init` の行、ACP は `session/new` の応答の `_meta.antigravity.permissionMode`（無ければ `modes.currentModeId`）から読む
- 確認の要るツールは、確認を出せないまま拒否される。旧い口では `ACTIVE` の後に output 無しの `ERROR` と
  `tool_info.error`（`type: "TOOL_ERROR"`、文面は `permission check failed … user denied permission …`）で来た。
  ACP では、失敗したツール（`tool_call_update` の `status: 'failed'`）の出力が同じ文面（`DENIED_RE`）のときに拒否とみなす。ACP での文面は未確認
- ターンの終わりは、旧い口が `result` の `status: "SUCCESS"`・`response: ""`・`denied_actions: [{ action, display_name }]`。
  ACP は `stopReason: 'end_turn'`・本文なし・応答の `_meta.antigravity.deniedActions: [{ action, display_name }]`
- 「ファイル アクセス ポリシーの外部」（値は「許可しない」「常に確認する」「許可」）が「常に確認する」だと、作業場所の外のファイルの操作も確認を出せないまま拒否されると見ている（実機では確かめていない）
- 「MCP サーバー」が無効のとき、Pleiad の中継（ply_context・ply_agents など。制限した会話はカスタムエージェント、それ以外は `mcpServers` に渡したもの）が起動されない。
  旧い口の stream-json には何も出なかった（理由がこの設定だというのは推測。許可するサーバーの構成に中継が無いときも同じになると見ている）。ACP でも同じ形と見て、接続の有無で知らせる（下）

Pleiad は黙って普通の完了にせず、次のように出す（`core/backends/antigravity.mjs`）:

- 失敗したツール（`tool_call_update` の `status: 'failed'`）は、失敗したツール（`isError`）として画面と控えに出す。
  拒否の文面なら、管理者に頼む設定と値（「ターミナル自動実行モード」を「常に続行」、「ファイル アクセス ポリシーの外部」を「許可」）を添え、
  `rejection`（`kind: "policy"`・`via: "antigravity"`）を付けて委譲の結果に集める
- 返答が空のまま `deniedActions` のある `end_turn` は、失敗のターンにする。理由に拒否された操作と頼む設定を書く
- その agy の最初の `end_turn` で 1 度だけ、確認なしで渡したのに `permissionMode` が確認の要ると分かっている値（`request-review`）のとき、
  または中継に渡したトークンで Pleiad の MCP の口へ 1 度も接続が来ていないとき（`core/mcp-contact.mjs`）、
  返答の後ろに「Pleiad からの知らせ」を引用の段落で足す。本文に入るので控えと委譲の結果にも残る。
  保持役から付け直した agy（サーバーの入れ替え）と、口を持たないプロセス（`core/server.mjs` を読まずにバックエンドだけを使う試験など）では
  MCP の接続を見ない（前のサーバーが受けた接続・ほかのプロセスの口に来た接続は分からない）

要審査（`request-review`）のとき、確認の要るツールが `session/request_permission` として届いて承認カードに出るのか、届かずに拒否されるのかは、組織のアカウントで確かめていない（issue #170）。
届かずに拒否されるなら、上のとおり失敗として出す。

**一覧と履歴を Pleiad が控える**（`core/backends/antigravity-store.mjs`）:
gemini では本体が書いた記録を**読んだ**が、agy には読めるものが無い
（会話を列挙するサブコマンドが無く、`conversation_summaries.db` は非公開スキーマの SQLite）。
そこで**ターンの最中に見た正規化メッセージをそのまま控える**。置き場は sidecar と同じ
`AGENT_HOST_DATA` の下の `antigravity/<conversation_id>.json`。
控えは**ターンの終わりを待たずに書き足す**（`runTurn`）: ユーザー発言は会話の id が分かってプロンプトを渡した時点で、
AI の発言はツールの完了ごと（本文は `AGENT_HOST_AGY_SAVE_MS`、既定 2 秒おき）にターンの間変わらない uuid で差し替え、
終わりで完了の時刻に打ち直す。失敗・中断・打ち切り・途中で落ちたターンも、そこまでのツールと本文が残る
（中断の印は sidecar の `interrupted`）。書き込みは会話ごとに 1 本ずつで、`runTurn` は積んだ分を書き終えてから返る。
再開した会話の途中と失敗の書き込みは、控えが無ければ作らない（forget した控えを作り直さない）。
控えなので agy 側で消えた会話が残りうる。`session/resume`・`session/load` が `notFound` を返したら、`session/new` で新しい会話（新しい id）にして続ける（控えは落とさない。使用量は 0 から数え直す）。

**思考の署名が通らない会話**（2026-11）: 再開した会話が、ツールを 1 つも出さず本文も無いまま、`INVALID_ARGUMENT (code 400): Invalid thought signature.` のエラーで終わり、何度送っても同じ失敗を繰り返すことがある
（agy 1.5 系の旧い口で観測。ACP の口は同じ文面で同じに判定する）。
会話の中に残る思考の署名（thought signature）が、送り先の検証に通らなくなったもの。会話を作ってから再開するまでに agy の認証の方式
（個人の Google アカウントと Google Cloud の認証）が変わったことが最も考えやすい原因（推論）。同じ認証のままモデルの段・系統を変えて再開しても起きないことは実機で確かめた。
一度こうなった会話は同じ会話のままでは戻らないので:

- **見分け方は狭くする**（`SIGNATURE_RE` と `decorateError` の `thoughtSignature`。`core/backends/antigravity-acp.mjs`。判定は `core/backends/antigravity.mjs`）: エラーの文面に `Invalid thought signature`（大小文字は見ない）・
  そのターンにツールが 1 つも始まっていない・本文が無い、が全部揃ったときだけ。ほかの 400（モデルの id の誤りなど）やツールの後の同じ失敗では、
  agy の中の文脈を黙って捨てないよう、今までどおりの失敗にする（渡った合図が無ければ結果不明）
- **当たったら、そのターンの発言を控えから外す**（`appendMessages` の `drop`）。agy を落として手を離し、error の `turnResult` は出さずに
  `undelivered`・`retracted`（外した発言の uuid）、再開した会話なら `nativeUnusable` の印を付けたエラーを投げる
- **再開した会話なら、記録を新しい会話へ引き継いで一度だけ送り直す**: `core/conversations.mjs` の `wrapped.runTurn` が `nativeUnusable` を見て
  `markForRebuild(id, { kind: 'recover' })`（ネイティブだけの会話は先にホスト管理へ変える）を立て、もう一度 `runOnce` を呼ぶ。巻き戻しの拒否
  （`rewindRejected`。[message-fork.md](message-fork.md)）と同じ形。引き継ぎは記録から組み立て直す機能（[ADR 0287](adr/0287-context-rebuild-at-boundaries.md)）が入っていればその包み、
  切れていれば今の JSON の写し。どちらでも新しい会話を採用したところで区切り `recover`（「前の会話を続けられなかったため、記録を新しい会話へ引き継いで、もう一度送りました」）を残す
- **二重にしない**: 断られた発言は控えにも、ターンの途中に取り込んだ記録（`retracted` の uuid）にも残さない。引き継ぎの中では、送った発言は末尾の
  「今のユーザーのメッセージ」としてだけ入り、会話の記録には送った原文で 1 回だけ並ぶ
- **また断られたら「失敗」で止める**: 送り直しは新しい会話なので `nativeUnusable` は付かない。新しい会話の最初の発言で同じ断りが来たら（作り直した会話もまた断られた・
  新しく始めた会話がいきなり断られた）、`undelivered` のまま投げ、送信待ちは「失敗」になる（何も実行していないと分かっているので「結果不明」にしない）。
  「失敗」は利用者が再送・再開を選ぶまで送り直さないので、同じ会話へ送り続けない。作り直した会話の控えは空なので採用を戻し（空の控えは一覧に出さない）、
  次の送信も記録からの引き継ぎで始める
- **印で分ける**: エージェントの id は比べない。ほかのエージェントでも、何も実行する前に会話そのものが使えなくなったと分かる失敗に
  `nativeUnusable`（と `undelivered`・`retracted`）を付ければ同じ道を通る
- 失うもの: agy の中にだけあった文脈（ツールの結果の全文・思考）は、Pleiad の記録からの引き継ぎに置き換わる。文言が変われば当たらなくなり、今までどおりの結果不明に戻る

**ログインの導線**: Pleiad は OAuth を回さず、**端末で叩くコマンドを案内して、終わるのを見張る**。

- `auth.login` は `agy models` が通るようになるまで見張る（既定 3 秒間隔 / 10 分）。
  利用者は端末でログインするだけでよく、「再確認」を押さなくても画面が切り替わる
- 案内に出すコマンドは `cliCommand` が解決した**絶対パス**。インストーラが PATH を書いても、
  起動済みの端末や Pleiad には届いていないことがある
- **貼り付け欄を出さない。** `capabilities.submitCode`（`auth.submitCode` の実在）を web に渡し、
  受け取れるバックエンドにだけ入力欄を出す。受け取る口が無いのに出すと、
  貼っても何も起きない欄になる（実際にそうなっていた）
- ログアウトも口が無い。資格情報は OS の資格情報ストア（macOS のキーチェーン:
  service `gemini` / account `antigravity`）にあり、Pleiad からは消せない

**インストールの導線**（`core/cli-installation.mjs`）:

- `installation()` は **backend.id で引かれる**ので、`INSTALL_URLS` の鍵も `antigravity` にする。
  実行ファイル名が `agy` だからと鍵を `agy` にすると、`installation("antigravity")` が
  「URL を持たない = 常にインストール済み」になり、**インストール導線が一度も出ない**
- 実行ファイル名だけが違うので、既定のコマンド名は `{ antigravity: "agy" }` で引く
- Windows のインストーラ（`install.ps1`）は `%LOCALAPPDATA%gyin` へ置き、PATH はそのあと
  `agy install` が書く。**起動済みの Pleiad は PATH の変更を拾えない**ので、
  findExecutable はこの置き場を直接見る。見ないと「入れたのに未インストールのまま」になり、
  Pleiad の再起動が要る。Unix 版（`install.sh`）は `$HOME/.local/bin` なので元から見ている

**孤児の `agy` を残さない**（2026-11 に ACP へ替えて、pid の控え `antigravity-pids.mjs` は廃止した。[ADR 0365](adr/0365-antigravity-on-acp.md)）:
1 プロセス = 1 会話なので、Pleiad が落ちると agy が裏に取り残される（旧い口では前の起動のものが走り続けていた実例あり）。

- **`agy acp` は stdin を閉じると自分で終わる**（1.5.17・Windows x64 の実測。`initialize` に答えたあと stdin を閉じて 21 ms 後に終了コード 0）。
  サーバーが強制終了・クラッシュしても OS が子の stdin を閉じるので、直下の子は残らない。pid の控え（`AGENT_HOST_DATA/antigravity/pids.json`）と、
  次の起動で生き残りを落とす掃除は要らない。以前の版が置いた `pids.json` が残っていても、一覧は拾わない
- サーバ終了時に、生かしている直下の agy（保持役に載っていないもの）を全部落とす（`process.once("exit")`）。
  **`SIGINT` / `SIGTERM` のハンドラは足さない**（server はワーカースレッドでも動くので、既定の終了挙動を変えない）
- **保持役に載せた agy は、stdin の終了では終わらない**（保持役が持つ。無停止の更新 段階 3。`core/backends/acp-held.mjs`・[stage3-agy.md](zero-downtime-update/stage3-agy.md)）。
  `AGENT_HOST_AGY_HOLDER`（既定は実行場所の置き場があるとき on）で、会話ごとの agy が保持役の子（`lifetime: 'conversation'`。子の id は `acp-agy-…`）になり、サーバーが入れ替わっても走り続けて、新しいサーバーが付け直す。
  保持役の子は終了時（`process.once("exit")`）は止めない（アプリの終了だけが止める）。ターンの間の子（idle）は、
  サーバーを止めた・更新した・落ちた後の次の起動が止める（`restoreAdoptedTurns` の後の `sweepIdleAtStart`。付け直すターンの子は残す）

**待っている agy を時間で止める**（2026-11、`core/backends/antigravity.mjs` の `armIdle`）:
ターンを終えた agy は、次の発言を待って会話のあいだ生きる（保持役の子も同じ。上）。長く生かすと、ログインの切り替えが戻る。

- 実機（1.5.2・macOS）の観測: 動いている agy は、資格情報を**起動の時にだけ**キーチェーンから読み、以後はメモリのトークンを
  約 1 時間ごとに更新して**キーチェーンへ書き戻す**。走っている間に読み直さない。切り替える前から生きている agy が、
  切り替えた後のログインを古い方の資格情報で上書きし、次に起きた agy は古い方で動く（agy の不具合。Pleiad からは直せない）
- そこで、ターンの終わりに `AGENT_HOST_AGY_IDLE_MS`（既定 30 分）のタイマーを付け、次のターンがその agy を取ったら外す。
  過ぎたら落とし、エージェント定義の置き場も片付ける（`releaseConversation` と同じ道）。次のターンは `session/resume` で起こし直す（会話は続く）。ターンの間は止めない
- 値は setTimeout の上限（2^31−1 ms。約 24.8 日）まで。超える値・`Infinity` は `0` と同じく止めない（そのまま渡すと 1 ms になり、ターンのたびに止まる。`idleDelay`）
- タイマーはサーバーのメモリにある。保持役に載せた idle の agy は、サーバーを止めた・更新した後に誰のタイマーも持たないので、次の起動が止める（上。[stage3-agy.md](zero-downtime-update/stage3-agy.md) §3.3）
- **既定を 30 分にした理由**: 拾いたいのは、数時間〜数日待ったままの agy だけで、書き戻しの間隔（約 1 時間）より短ければ足りる。
  Pleiad のコンテキストの接続の待機（`WARM_IDLE_MS`、10 分。`core/context-connections.mjs`）には合わせない。
  10 分では、少し間を空けて続ける会話のたびに起こし直しになり、起動を待たせる
- 残り: 走っているターン（と、30 分より短い間に切り替えたとき）は避けられない。端末で動かしている agy も同じ。
  切り替えた後に古い方へ戻ったら、走っている agy を止めてからログインし直す

**裏へ回ったコマンド**（2026-10、`core/backends/antigravity-background.mjs`）:
agy 1.3.4 の `run_command` は、`WaitMsBeforeAsync`（20 秒）たっても終わらないコマンドを裏へ回し、モデルは終わるまで待ち続ける
（`npm run dev`・`node -e "setInterval(()=>{},1000)"` のような終わらないものは、ターンごと永久に止まる）。旧い口の stream には ACTIVE が出たままで、
DONE はコマンドが本当に終わったときにしか来なかった。裏へ回ったことを示す行は無い。ACP の口でも、`tool_call` が完了しないまま残ることで同じに見分ける
（実物の `agy acp` での形は未確認）。そこで:

- `run_command` の `tool_call` から `AGENT_HOST_AGY_BACKGROUND_MS`（既定 30 秒）たっても完了（`tool_call_update` の `completed`・`failed`）が来なければ、§2.2 の `background` を出す。
  形は `{ id, kind: "shell", label }`（`id` はツールの id = `<会話の id>:<toolCallId>`、`label` はコマンドラインを 80 文字で切ったもの）。
  `waitable` は付けない（終わりの合図はコマンドの終わりだけで、待つ印にならない）。毎回全量を出し、完了・ターンの終わり・中断で外す（空の一覧で流す）
- **`phase` は出さない（`active` のまま）。** 理由: agy の main はコマンドの終わりを待ってツールを呼んだままで、Claude の「返答を終えて止まっている」とは違う。
  `waiting` にすると委譲の子では依頼元へ裏作業の通知（ADR 0170）が飛び、子が終わったかのように見える（今は途中送信を持つが、この理由は変わらない）
- **止める口**（`stopBackground(sessionId, taskId)`。作業ダイアログの停止ボタン）は、そのコマンドを走らせているシェルの木だけを落とす:
  1. その会話の agy の pid を引く。直に起こしたものは `entry.pid`。保持役に載せたもの（pid を持たない）は、保持役の子の状態（付け直しの答え・起動時の一覧）の pid か、
     保持役の直下の子から agent の置き場（`entry.home`）が入っているものを 1 つだけ選ぶ（`pickHeldAgy`）
  2. **agy の直下の子**だけを見て、コマンドラインにそのコマンドが入っているものを選ぶ（`pickCommandProcess`。引用符・`\`・空白の違いは
     `commandKey` でならす。実機の 1.3.4 / Windows は `powershell -Command "<コマンド>"`）。agy 自身・中継（`agy-context-relay`）・孫・会話の外は選ばない。
     プロセスの一覧は win32 が `Get-CimInstance Win32_Process`（`ParentProcessId` で絞る）、posix が `ps -A -o pid=,ppid=,args=`
  3. 見つからない・2 つ以上当たる・agy の pid が分からないときは**何も落とさずにエラーを返す**
  4. 木ごと落とす（win32 は `taskkill /PID <pid> /T /F`、posix は子孫を引いて SIGKILL）。agy 自身は落とさない。
     taskkill /T は子を落としてから根を落とすので、子が終わると自分も終わるシェルは taskkill が根に届く前に終わりかけ、
     「実行中のタスクのインスタンスがありません」「実行しようとした操作はサポートされていません」で失敗が返る。根が 2 秒以内に消えれば落とせたとみなす
  5. agy の完了の通知（`AGENT_HOST_AGY_STOP_WAIT_MS`、既定 15 秒まで）を待ってから `{ stopped: true }` を返す。旧い口の実機（1.3.4）では止めて 2 秒ほどで出力の空の DONE が来て、
     モデルはコマンドが終わったとして続け、ターンは `result`（SUCCESS）で終わった
- 中断は `session/cancel`（5 秒待って終わらなければ agy を止める）で、コマンドのシェルを狙っては落とさない（agy と一緒に落ちるかは実機で確かめていない）

実行ファイルは `AGENT_HOST_AGY_BIN`（既定 `agy`）。起動の待ちは `AGENT_HOST_AGY_START_MS`（既定 120 秒）、中断の猶予は `AGENT_HOST_AGY_CANCEL_MS`（既定 5 秒）。

**まだ確かめていないこと**（ACP の口。[ADR 0365](adr/0365-antigravity-on-acp.md)）: 実物の agy・実際のモデルでの、`usage_update` の累計の性質、途中送信が折り込みか待ち行列か、
`thought_level` の振る舞い、未ログインのときの `agy acp` の挙動、組織の管理ポリシー下の `session/new`・`session/request_permission`・`tool_call_update` の形、
`call_mcp_tool` の `rawInput` の形。知らない `sessionUpdate` は黙って落とす作りにしてある。

[antigravity-sdk-python#20]: https://github.com/google-antigravity/antigravity-sdk-python/issues/20

### 2.6 host ツールの非対称（v3 の既知の穴）

公開 `present` MCP は廃止した。Claude・Codex 共通の Visualize 参照で表示・保存する。詳細は [可視化仕様](visualize.md)。
Codexの新規・再開スレッドは `config['mcp_servers.ply']`、Claudeは `mcpServers.ply` で接続する。
Codexの `set_status / set_title / fork` は未接続なので、`capabilities.hostTools` は `covered`
（`ply_control` の `sessions.setTitle`・`sessions.setStatus`・`sessions.fork` で同じことができる）。
可視化へ移した理由は [ADR 0008](adr/0008-retire-present-mcp-for-visualize.md)。

### 2.9 エージェントを足す

エージェントごとの知識は `core/backends/` に置き、ほかの場所は能力の印とエージェントの記述から引く（[ADR 0220](adr/0220-backend-contract-and-agent-descriptors.md)・[0273](adr/0273-capability-states.md)・[0274](adr/0274-capability-traits-and-public-marks.md)・[0364](adr/0364-consolidate-backend-leak-guards.md)）。

**宣言**（`core/backends/agents.mjs` の `AGENTS`、`core/backends/agent-marks.mjs` の状態と性質）・**バックエンド**（`core/backends/<id>.mjs`。§2.3 の形）・
**身代わりと RIGS**（`tests/lib/fake-<id>.mjs` と `tests/lib/backend-common.mjs` の `RIGS` の 1 行）を書き、
`npm test -- backend-contract backend-common agents-lint` が落ちた文に従う。落ちた文が「どのファイルに何を書くか」を案内する。
印や性質を足すときも同じ（印は `capability-marks.mjs` の `CAPABILITIES` と `CAPABILITY_DOCS`）。
実物の CLI では `npm run test:delivery -- <id>` で 1 ターン流す（下の「実物の CLI で確かめる」）。

秘密情報と変数の途中反映は性質 `liveSecrets` で表す（Claude・OpenCode・試験用の fake）。`control.readSecretsEnv()` で cwd の現在の env を読み、バックエンドは `control.updateSecrets(env)` を登録して既存の注入先の全体を置き換え、成功なら true を返す。初期化・保持役からの付け直しでも最新の env を読む。`ply_shell` はコマンドごとに読み直す。途中反映できないエージェントへの保存通知は、その制約と `ply_shell` の可否を伝え、既存の設定承認の台帳の `nextTurn` で終了後の継続を一度届ける（[ADR 0217](adr/0217-secrets-and-variables-for-agents.md) の 2026-11-16 の追記）。

**runArgs の配達物**（エージェントへ機能を渡すキー: `browserEnv`・`controlRuntime`・`secretsRuntime` など）は `contract.mjs` の
`RUN_ARG_FEATURES` に「キー → 能力の印」の行が要る。`server.mjs` は runArgs を組み立てるところと、バックエンドへ渡す前の `gateRunArgs` の
両方で印を見るので、印の無いバックエンドにはその配達物が届かない（消したキーはバックエンドの既定値に落ちる）。一覧に無いキーを runArgs に
足すと試験（`PLEIAD_BACKEND_CONTRACT=strict`）で `gateRunArgs` が例外にするので、新しい配達物は必ず `RUN_ARG_FEATURES`（機能）か
`RUN_ARG_PLUMBING`（プロンプト・承認など全バックエンドに渡る回線）のどちらかに登録する。配達物の機能を足したら、対応する印も足し、
受け取れないバックエンドは `covered`・`impossible('理由')`・`todo('#Issue')` のどれかで宣言する。状態なのに配達される組み合わせは起きない
（`gateRunArgs` が状態を今までの値に引いてから見る）。

#### 公開文書のエージェントのページ（ADR 0274）

`site/docs/scripts/generate.mjs` が、エージェントの一覧と、エージェントごとの「できること・できないこと・対応予定」のページを
日本語（`/docs/agents/<id>/`）と英語（`/docs/en/agents/<id>/`）で作る。材料は `core/backends/agents.mjs`・
`capability-marks.mjs`（印の定義と `CAPABILITY_DOCS`）・`agent-marks.mjs`（状態と性質）・`computer-timing.mjs` だけで、
SDK などを読まない。`site/tools/build-site.mjs` は、最新の安定版のタグから `site/tools/docs-sources.mjs` の
`DOCS_SOURCE_FILES` を raw で取る（一覧は相対 import の閉包。`tests/unit/docs-source.mjs` が突き合わせる）。
古いタグ（v0.40.0）には新しいファイルが無いので、`agents.mjs` だけを取って一覧だけを作る。ビルドは落とさない。
手で書く「つなぎ方」は `site/docs/src/content/docs/agents/<id>/_connect.md`（英語は `en/agents/<id>/_connect.md`）に置く。
性質はページにも表にも出さない。`todo` は「対応予定」とだけ出し、Issue 番号は出さない。

#### 実物の CLI で確かめる

偽のプロセスで確かめる `tests/unit/backend-common.mjs` とは別に、本物の CLI で 1 エージェント 1 ターンだけ流す入口を持つ:
`npm run test:delivery`（引数なしは 6 エージェント。`npm run test:delivery -- claude devin` で選ぶ）。1 ターンで、Pleiad の指示
（設定 › 指示に足した合言葉）が返答に入るか、`ply_control` の `list_ops` を呼べるか、秘密情報の変数が会話のシェルにあるか、
モデルの一覧が 1 件以上返るか、モデルを指定しない会話が一覧の既定のモデルで走るかを見る。実行ファイルは記述（`cli.binEnv`・`cli.exe`）から戻し、
エージェントごとの上書き（ログインの置き場・既定の代わりに流すモデル）は `tests/delivery-cli.mjs` の `REAL_OVERRIDES` に全員分書く。
データ置き場と作業場所は一時ディレクトリ、モードは Bypass（承認で止まらないように）。CI では回さない。CLI が無い・ログインしていない
エージェントは SKIP と理由を出す。手順は `docs/dev-verification.md`「配達物を実物の CLI で確かめる」。

#### id で分けない

`core/backends/` の外で `'claude'`・`'codex'`・`'antigravity'` を比べる・並べる・引くと、エージェントを足したときに黙って足りなくなる
（一覧に無い・分岐に当たらない）。`npm test` の agents-lint（`tests/lint-agents.mjs` の規則 1 id-literal）が、ファイルごとの件数を基準（`tests/backends-baseline.json`）と比べ、
増えたら落とす。減らしたら `node tests/lint-agents.mjs --update-baseline` で基準を下げる（上げる更新は拒む）。走査するのは `core/`（`core/backends/` を除く）・`web/`・`desktop/`・`bin/`・`scripts/`・`site/`。
そのエージェントだけの事情で、印にする意味が無いもの（Claude の transcript の救済など）は、行に `backend-allow: 理由` の印を付ける。
印の総数も基準（`allowMarks`）で増やせず、当たる直書きの無い印（その行にも次の行にも id が無い）は死んだ印として落とす。
一覧への入れ忘れは同じ lint の規則 2 agent-list が拾う。`{ ... }` のキー・`[ ... ]` の要素にエージェントの id が
2 個以上並んだ一覧を、全エージェントを持つか、理由を宣言した部分一覧（`ALLOWED`。記述から引ける組は `expect` で宣言する）に限る。
README・AGENTS.md の名簿と環境変数の表もエージェントの記述と照合する。
基準に残っている分（フック・MCP とコンテキストの設定の読み方・互換の接続先・委譲先の自動選択・Claude のアカウント）は、[issue #91](https://github.com/OzEngineJP/pleiad/issues/91) で減らす。

### 2.10 OpenCode v2（2026-10-18）

対象は **v2.0.32 以降の v2**。HTTP/SSE と専用 plugin を使い、公開 backend の機能を維持する（[ADR 0232](adr/0232-opencode-v2-http-plugin-contract.md)）。公式 commit は `843a6c514e606b436a7fe713422ace0a93ad3d61`。

`serve --stdio --hostname 127.0.0.1 --port 0` の stdout JSON から URL を読み、起動ごとの Basic 認証でつなぐ。保持役が stdin を維持し、共有プロセスをアカウントごとに持つ。場所は `x-opencode-directory`、出来事は `/api/event`。内部の旧形式のパス名は `opencode-v2.mjs` が v2 API に変換するための私有の契約で、v1 サーバーには送らない。

| 機能 | v2 の契約と Pleiad の扱い |
|---|---|
| 会話の作成・継続・題 | `/api/session`。会話 ID とアカウントの組を維持する |
| 送信・途中送信 | `prompt { id, text, delivery: steer }`。受付と配送を区別し、発言 ID を照合する。応答消失は inbox と履歴で確認する |
| 本文・推論・ツール | native event envelope を内部イベントへ変換。text と reasoning は種類ごとの ordinal を使う |
| 承認・質問 | 会話別の permission・form と reply。選択肢は表示名から native の値に戻し、拒否・取り消しも返す |
| 承認モード | `permissions: [{ action, resource, effect }]`。Code Mode 自体も都度確認・編集・計画モードの承認にかける。移動・外部 worktree は Bypass に限る |
| 中断 | inbox の未配送入力を取り消し、`interrupt?resume=false` で止める |
| 履歴 | message を cursor でページ取得。起動していなければ SQLite を読み取り専用で開く。移行途中は旧テーブルを読む |
| 分岐・巻き戻し | `fork { before }` に次の発言 ID を渡して選んだ発言までを含める。ファイルの巻き戻しは Pleiad の snapshot を使う |
| 子の会話 | `subagent` の native session ID を取得。親を確かめ、子孫の承認・質問と環境を復元する |
| 圧縮 | `compact` の受付 ID と compaction の完了を照合。running・failed を要約の区切りにせず、費用も加算する |
| モデル・使用量 | `/api/model`・default と credential を利用。variant をモデル切替へ渡す。同じ発言の使用量を重複加算しない。再試行は待ちの時刻・回数を表示し、確定した上限は limited で終える |
| ログイン・複数 account | `auth login` を案内。v2 credential の active・作成時刻・ID の降順で選ぶ。HOME・設定・DB と relay token を分ける |
| 添付・`!` | 添付の保存は Pleiad が担う。`!` の出力は `synthetic { resume:false }` で、返答を起こさず積む |

**Pleiad の MCP・指示・Hooks。** `tools/call` の `_meta["ai.opencode/sessionID"]` と account token を使って会話の橋へ配送する。引数による会話 ID の指定は信頼しない。MCP の接続先は `PUT /api/experimental/mcp/:server` で登録し、接続と tool registry の準備を待つ。Pleiad のツールは `codemode:false` で直接使える。

plugin は `opencode/pleiad-plugin-v2/` の package として配置する。ツール前の Hooks は拒否・引数変更を反映し、連携できなければ実行を断る。ツール後と context・compaction・title・generate の補助 hook は、遅い失敗で完了済みの処理を壊さない。指示は会話ごとに system に注入する。会話の環境は native environment API に設定し、shell の起動 hook でも連携用の認証情報を取り除く。

**コンテキストの担当。** Pleiad 担当のターンは専用プロセスを使い、独立 HOME と設定の写しから担当の指示・Skills・MCP を外す。作業場所の設定を無効にし、OpenCode に任せる設定だけを絶対パスで渡し直す。v2 が自動で読む指示名は AGENTS.md。下位の read が追加した native 指示も、Pleiad 担当ならモデルの文脈から除く。分離できない OS のシステム設定がある場合は開始を断る。専用プロセスはターンの終わりに止まり、更新はその終了を待つ。

**移行と更新。** v1 の会話がある場合は、CLI 起動前に SQLite の一貫した `.pleiad-before-v2.db` バックアップを作り、公式変換の完了を待つ。継続する会話は発言・添付まで検証し、欠落があれば原本を残して開始を断る。外部 URL の v1 添付は公式変換で内容を保持できない場合がある。

最初の v1→v2 更新は旧サーバーの作業が終わってから切り替える。以降の共有プロセスは保持役のまま、札・履歴・保留中の承認と質問・active・inbox からターンを復元する。本文は snapshot と差分を重ねず、終了時の全文で補う。plugin は小さな接続先ファイルを毎回読み、新しい Pleiad は MCP の URL も更新する。ポートが変わっても OpenCode を止めない。処理中に切り替わった MCP 呼び出しは一度失敗する場合があり、以降は新しい接続先を使う。

### 2.11 モデルの一覧をアカウントごとに引く（Claude、2026-11）

Claude のモデルの一覧は、アカウント（組織）で変わる（承認された組織のアカウントにだけ出るモデルがある）。`capabilities.accounts` が `'token'` のバックエンド（Claude）は、一覧を引く単位に作業場所のほかアカウントを足し、アカウントごとに引いて確かめる。ADR 0310（作業場所ごと・正確な一致）の続きで、経緯と決めたことは [ADR 0329](adr/0329-claude-per-account-model-catalog.md)。

- **束縛。** サーバーは、会話・委譲先・bot のアカウントごとに `backendForAccount(backend, account)` で束縛した backend を使う（Claude は `forAccount` を実装している）。束縛した `models()`・`warmModels()`・`validModel`・`matchModel`・`runTurn`・`internalTurn` は、そのアカウントのトークンだけを `claudeEnv(process.env, { token })` で渡して動く（設定フォルダーは共有のまま）。削除済み・トークンの無いアカウントは、ログイン中のアカウントへ落とさず、一覧・確かめ・実行を断る backend（`accountUnavailableBackend`。`'agent'` 種の `offlineAccountBackend` と同じ形）で包む
- **状態。** 一覧の記憶・「どれか 1 件取れた一覧」・起動直後の待ち・進行中の取得・無効化の世代は、鍵 `'login'` / `'account:<id>'`（トークンは入れない）ごとに別。別のアカウントの一覧を代わりに返さず、一覧をまだ取れていないアカウントは、短く待って固定の一覧で答える（そのあいだ形の正しい ID は断らない）
- **引く時機。** 画面の要求・確かめは手元の一覧で答え、寿命（30 分）を過ぎていれば裏で引き直す。`models(cwd, { passive: true })` は手元の一覧だけで答える（CLI を起こさない・待たない。使用量の取り置きの判定用）。起動時・SDK 取得後の先読み（`warmModels`）は、ログイン中と使える登録アカウントを 1 つずつ順に引く。アカウントの追加・トークンの差し替え・削除は `invalidateModels(accountId)` でそのアカウントの記憶だけを捨て、追加・差し替えは引き直す。一覧が手元に入った・変わったときは `onModelsChanged` の口で知らせ、サーバーが画面へ `claudeAccountsChanged` を送る
- **画面。** 語彙の要求・取得の鍵にアカウントを入れ、アカウントを替えたら引き直す。アカウントを替えて今のモデルが新しい一覧に無いときは、`accounts: 'agent'` のバックエンドと同じ扱い（会話は `settings.modelUnavailable` で断る）

### 2.12 Pleiad Agent（標準入出力、試験中）

[機能ごとの入口と提供前の検証](pleiad-agent-verification.md) に、配布物・イメージで確認した範囲と現在の制限を記録している。

会話のメニューから分岐し、送信済みの自分の発言を編集して巻き戻せる。実行中の会話を分岐するときは、Pleiad が保存済みの履歴と添付を枝へ写す。入力欄の `/compact` はモデルへ渡す文脈を圧縮する。圧縮の前の発言と添付は、引き続き会話で読める。

指示と Skills はプラグイン設定で選んだものを使う。Pleiad が渡す Hooks は送信時と道具の実行の前後に動く。外部 MCP と ToDo は会話にひも付いた Pleiad の道具から使える。HTML の可視化は、会話の添付と同じ画面から開ける。

通常のホストで試すには、起動時の `AGENT_HOST_BACKENDS` のカンマ区切り一覧に `pleiad-agent` を含める。管理下ホストでは Pleiad Agent だけが登録される。

Pleiad は `pleiad-agent` を GitHub の完全なコミットで固定し、`pleiad-agent stdio` を起動する。開発時は `AGENT_HOST_PLEIAD_AGENT_BIN` にローカルの `src/cli.mjs` を指定できる。ターンを実行する間だけ会話ごとに子プロセスを持ち、終了後は履歴を Pleiad データディレクトリの `pleiad-agent` から読む。次のターンは同じ会話 ID で開き直す。[標準入出力プロトコル](https://github.com/OzEngineJP/pleiad-agent/blob/d509ffc01b022f9a1697ddf03f4aa9cf0d8e0637/docs/stdio.md)

会話 ID の確定を保存してからプロンプトを送る。子は受付とモデルへの配達を別に通知し、履歴に残した送信 ID で重複を判定する。確定前に子が終了した場合はターンを失敗として扱い、自動で再送しない。Pleiad は本文、道具の呼び出しと結果を既存の会話イベントに変換し、添付と送信待ちは共通の処理を使う。旧 Procway の履歴は Pleiad の保存データから開ける。

| 子からの通知 | Pleiad の会話での扱い |
|---|---|
| `opened` | `session` で子の会話 ID を保存する |
| `accepted` | 以降の途中指示を受け付ける |
| `delivered` | `userMessage.delivered` で送信を確定する |
| `assistant.message.delta` / `assistant.message.completed` | `text.delta` と `text.end` で応答を表示する |
| `assistant.reasoning.delta` | `thinking.delta` で途中の推論を表示する |
| `tool.call.scheduled` / `tool.call.completed` | `tool.start` と `tool.result` を同じ道具の ID で結ぶ |
| `usage.recorded` | 道具実行を挟む各モデル呼び出しの使用量を合算する |
| `approval.request` / `interaction.request` | 既存の承認・質問カードを表示する。ファイル作成の本文とパッチは承認前に編集できる |
| `decision.cancel` | 中断・モード変更・時間切れでカードを閉じる |
| `finished` / 確定前の切断 | `turnResult` で終了結果を確定する |

既定の権限では、ファイルへの書き込みとホストの道具の呼び出しを承認カードで確認する。読み取り・計画モードではファイルを読んだり質問したりできる。計画を確認した後は、利用者が入力欄で実行時の権限を選ぶ。再起動時は Pleiad の未解決カードとエージェントの保存済みの要求を照合し、同じ承認・質問カードを再表示する。元の発言は一度だけ記録され、既に完了した道具も再実行されない。

Pleiad の委譲・ブラウザー・デスクトップ・操作・コンテキスト・シェルは、会話と実行中のターンに結び付けた認証済みの Model Context Protocol（MCP）の接続で子に渡す。接続用の認証情報はモデルの入力と会話履歴に含めない。画像に対応したモデルには道具の画像が届き、構造化された結果はテキストとして届く。

題の提案と次の発言の候補は、会話で選んだ接続先・モデルで独立した `complete` を一度呼び、使用量を内部呼び出しとして記録する。呼び出しには道具を渡さず、履歴や手動で付けた題を書き換えない。次の入力や中断で候補の生成を止める。

Pleiad Agent のターンが実行中の場合、アプリの更新はターンの終了を待つ。モデルへの接続はターンを始めたサーバーが持つ。終了したターンの履歴は更新後も同じ会話 ID で開ける。

通常のホストでは、エージェントの設定で Pleiad Agent の［接続先］を開く。OpenAI 互換・Anthropic・OpenRouter の接続先を追加し、確認した API キーを「秘密情報と変数」に保存して使う。入力欄で接続先、モデル、対応するモデルの推論の強さを選べる。ターンの使用量は、道具を挟むモデル呼び出しごとに合算する。すべての呼び出しから費用が返った場合は、使用量とともに米ドルで表示する。

Pleiad Plus は同じ［接続先］から選べる。管理下ホストでは Pleiad Plus だけを使う。Pleiad の親プロセスが Plus API からモデルのリクエストごとに短命の券を取り、`Authorization: Bearer <券>` を付けて `/v1/chat/completions` に `stream: true` と道具の定義を送る。モデル一覧は Plus の `/v1/models`（Plus の許可リストの順に、表示名と推論の強さを返す）から取得するので、Plus がモデルを足しても Pleiad の変更は要らない。一覧の口が未提供の環境では、Plus が許すモデル `qwen/qwen3.8-27b`、`deepseek/deepseek-v4.1-flash-1017`、`z-ai/glm-5.3-flash` を提示する（`core/plus/model-connection.mjs`。Plus の許可リストと合わせる）。利用者の API キーと Plus の認証情報はエージェントの子プロセスに渡さない。

通常のホストで開発用の接続を起動時に指定する場合は、次の環境変数を使う。

| 環境変数 | 値 |
|---|---|
| `AGENT_HOST_PLEIAD_AGENT_MODEL` | モデル ID |
| `AGENT_HOST_PLEIAD_AGENT_PROVIDER` | `openai`（既定、Chat Completions）または `anthropic`（Messages） |
| `AGENT_HOST_PLEIAD_AGENT_BASE_URL` | API のベース URL。既定は選んだプロバイダーの公式 API。HTTP はループバックのみ |
| `AGENT_HOST_PLEIAD_AGENT_KEY_ID` | Pleiad に保存した API キーの ID |
| `AGENT_HOST_PLEIAD_AGENT_API_KEY` | ホスト環境から直接渡す場合のキー。公式 API では `OPENAI_API_KEY` または `ANTHROPIC_API_KEY` も使える |
| `AGENT_HOST_PLEIAD_AGENT_VISION` | 画像を入力できるモデルでは `1` |


## 3. 変えないこと

- 承認の保留・猶予・中断（design.md §8.5）。`server.mjs` の
  `graceExpired` / `giveUp` / `attach` / `detach` / `settleAll` / `askPermission` は触らない
  （行番号で書くとすぐずれる。関数名で探すこと）
- 「接続が来ても古い接続を閉じない」
- md レンダリング・CSP・提示の永続化
- `tests/unit/stream-routing.mjs` などの「規則の写経」は、写経元を動かしたら同時に直す

## 圧縮と文脈の量（2026-09-27）

| バックエンド | 圧縮の検出・手動実行 | 文脈の量 | 要約 |
|---|---|---|---|
| Claude Code | SDK の `status.compacting`・`compact_result`・`compact_boundary`、PreCompact / PostCompact。手動は `/compact` | `getContextUsage()` の `total_tokens` / `raw_max_tokens` | PostCompact |
| Codex | app-server 0.156.1 の `contextCompaction` item と `thread/compacted`、手動は `thread/compact/start` | `thread/tokenUsage/updated` の `last.totalTokens` / `modelContextWindow` | 現在の item 形からは取得できない |
| Antigravity | 内部の自動圧縮の通知は正規化しない（`checkpoint` の意味は未確認）。手動は `/compact` を prompt の本文として送る（ACP のスラッシュコマンドの形。`available_commands_update` に `compact` が出ているときだけ） | `usage_update` の `used` / `size` | 取得しない |
| Devin | 内部の自動圧縮は `_cognition.ai/compaction` 通知（`ext_notification`）で拾って区切りに載せる。手動は `/compact` を prompt の本文として送る（ACP のスラッシュコマンドの形） | `usage_update` の `used` / `size` | 通知の `summary` と、transcript（sessions.db の継続ノード）の `<summary>` |
| Grok | 正規化しない（自動の圧縮は Grok 自身が `config.toml` の `[session] auto_compact_threshold_percent` で決める） | `usage_update` の `used` / `size`（2026-10-19 の実機では届かなかった）。`turn_completed` の `usage` は使わない: ターンのモデル呼び出しの合計（課金の量）で、複数のモデル呼び出しでは同じ文脈を繰り返し数えるため、文脈の占有量に使えない。`_x.ai/session/usage` も同じ合計を返し、使用枠の残り・リセットの時刻は返さない | 取得しない |

core は圧縮の開始・完了・失敗を `compaction`、文脈量を `contextWindow` として送る。既存の `contextUsage` はプラグインの読み込み記録なので保持する。Claude の `compact_boundary` と Codex の `contextCompaction` item をネイティブ履歴から優先して読み、sidecar の `compactions` から要約・trigger・失敗理由を補う。ID のない記録も同じターン、または近い時刻で照合して重複を除く。ネイティブ境界が無い分は sidecar から区切りを戻し、ネイティブ履歴の発言と一緒に描く。Devin の区切りは `compact()` が圧縮の直前の発言の uuid を `afterMessageId` として記録し、画面はそのアンカーで置く（Devin の発言は時刻を持たないので、時刻での位置決めは使えない）。自動圧縮の予約は送信受理・手動圧縮・未送信会話の削除・バックエンド切替・対象外への設定変更・キャンセルで取り消す。画面の会話切替では残す。見えている予約はファイルに保存し、Pleiad の再起動後に予定の時刻から 8 分以内のものを戻す（[ADR 0039](adr/0039-conversation-compaction.md)、[ADR 0069](adr/0069-idle-compaction-schedule-survives-restart.md)）。

## Codex の履歴の読み出し（2026-10-12）

Codex の会話一覧は `core/backends/codex-list.mjs` の `listThreads` で読む。`thread/list` のプレビューも大きくなり、100 件の応答が保持役の上限を超える場合がある。最初は依頼された件数で読み、`LINE_OVERFLOW` なら同じ cursor から件数を半分にして再取得する。成功したページの `nextCursor` で必要な件数まで読み、減らした件数を接続ごとに覚える。1 件でも超えた場合と 30 秒応答が無い場合は失敗にして、サーバーが持つ会話の記録から一覧を組み立てる。上限超過を待ち続けると、すべてのエージェントの一覧を待つ画面の初期化や新規会話の作成も止まる。

保持役の 16 MiB は通信方式の制約ではなく、出力の蓄積・JSON の解析・記録でメモリを際限なく使わないための既定値である。16 という境界値を選ぶ測定上の根拠は残っていない。読み手はこの値を前提とせず、保持役が通知する上限超過を処理する。上限を引き上げるだけでは、件数やプレビューが増えたときに再発する。

Codex の会話の履歴（`getMessages`・`getCompactions`・`getSubagentMessages`・巻き戻し・子の一覧）は `core/backends/codex-history.mjs` の `readThread` で読む。返す形は `thread/read { includeTurns: true }` と同じ（`thread.turns[].items[]`）。

**問題.** `thread/read { includeTurns: true }` は会話を 1 行の応答で丸ごと返す。画像を作った会話は、1 枚につき 1.6 MB ほどの base64（`imageGeneration` の `result`）を抱える。14 枚で 22 MB を超え、保持役の 1 行の上限（16 MiB。`core/holder/protocol.mjs` の `DEFAULT_MAX_LINE_BYTES`）で捨てられた。`getMessages` には時間切れが無かったので、Pleiad は応答を待ち続けた。会話が開けず、`ply_task_send` の追加の指示が届かず、終わった子が「実行中」のまま残った（2026-10-11）。`thread/resume`・`thread/fork` も、既定では会話の中身ごと返すので同じだった。

**読み方.**

- まずメタデータだけの `thread/read` を読む。
- スレッドが paginated（`historyMode`。codex-cli 0.156 以降に作った会話）なら、ページに分けて読む。
  - `thread/turns/list { itemsView: "notLoaded", sortDirection: "asc", limit: 100 }` でターンの並びと時刻を読む。
  - `thread/items/list { sortDirection: "asc" }` でアイテムを読む。最初は 32 件ずつ。画像を含むページの次は 2 件にし、画像の無いページが続けば倍に戻す。
  - 1 行が上限を超えたら（下の `LINE_OVERFLOW`）、同じ位置を半分の大きさで読み直す。1 件でも超えるなら「大きすぎて読み込めない」（`codex.errors.historyTooLarge`）で失敗にする。
  - ターンの一覧の後に始まったターンのアイテムは、末尾のターンとして足す。
- legacy のスレッドと、ページ読みを知らない版（`unknown variant`。以後は試さない）は、今までどおり 1 回で読む。
- どちらの読み方でも、保存先（`savedPath`）のある画像の base64 は捨てる。画面は `/local-file` で保存先を開く。保存先の無い画像は、base64 が画面に出す元なので残す。
- 1 回の応答は 30 秒で打ち切り、「30 秒で読み込めなかった」（`codex.errors.historyTimeout`）で失敗にする。
- 会話を開くと `getMessages` の直後に `getCompactions` が同じ会話を読む。5 秒以内なら、直前に読んだものを使う（2 度読まない）。
- `thread/resume`・`thread/fork` には `excludeTurns: true` を付ける。知らない版に撥ねられたら、以後は付けない。

**保持役が行を捨てたとき.** 保持役は `overflow { id, reason: "line", bytes }` を送る（捨てた行の依頼の id は分からない）。`HeldAppServer` は自分の子の `reason: "line"` だけを `CodexRpc` に渡す。`CodexRpc` は、大きな答えになりうる待っている依頼をすぐ失敗にする（`LINE_OVERFLOW`）。対象は `thread/list`、`thread/items/list`、`itemsView` が `notLoaded` でない `thread/turns/list`、中身つきの `thread/read`、`excludeTurns` の無い `thread/resume`・`thread/fork`。巻き添えで失敗したページ読みは、小さくして読み直すので害が無い。時間切れには `RPC_TIMEOUT` を付ける。

**読めないとき.** ターンの後の取り込みと委譲の結果の読み出しは、この 2 つの失敗（`historyGaveUp`）でターンや委譲を失敗にしない（docs/agent-delegation.md「履歴が一時的に読めないとき」）。

**使わなかった道.** codex の `thread_history_1.sqlite`（`thread_items`）を直に読む手もある。採らなかった理由:

- codex の内部の形である。
- legacy のスレッドが載らない。
- `CODEX_HOME` ごとに場所が変わる。

app-server のページ読みなら、codex の公開の口だけで済み、どの CODEX_HOME でも同じに動く。

**差分読みは入れていない（[ADR 0332](adr/0332-codex-history-keeps-full-paged-read.md)）.** Claude の transcript（ADR 0330）と違い、開くたびに全ページを読む。実機で測った全ページ読みは、アイテム 1,300〜3,800 件の会話で 0.2〜0.4 秒（イベントループの止まりは最大 36 ms）、171 件で 26〜45 ms。会話ごとのアイテム数の中央値は 20 件で、1,000 件以上は 2,226 会話のうち 45 会話。app-server 0.160 の `thread/items/list` は `cursor: { type: "item", itemId }`（`turnId` が必須）で「この後ろだけ」を返すので、差分読みの道は技術的にはある。進行中のアイテムは同じ id のまま更新され、完了済みのターンの書き換え（圧縮・巻き戻し・編集）を見抜く強い印も無いため、遅さに見合わないと判断した。見直す条件と入れるときの形は ADR に書いた。

**試験.**

- `tests/unit/codex-history.mjs`: 偽の app-server。読み方・上限超え・時間切れ・overflow を確かめる。
- `tests/unit/server-codex-large-history.mjs`: 本物の保持役と、fake の app-server の `images:14`（22 MB）。開く・追加の指示・完了・legacy の失敗を確かめる。

## Devin ACP の大きなツール情報

Devin の受信は 1 行 64 MiB までとし、改行までのバイト数を加算して管理する。超過した行はバッファーから解放し、次の改行まで読み飛ばす。接続は保ち、本文を含めず超過を検知した時点のバイト数をサーバーログに残す。送信側にはサイズ上限を設けない。

破棄した行の ID は特定できない。既存の要求の期限は維持し、期限なしで待っている要求にも超過を検知した時点から通常の要求と同じ期限（既定 30 秒）を付ける。その間に応答があれば受け付け、無ければその要求を時間切れにする。通知や承認要求を捨てた場合、その情報は復元できない。

ツールの入力・出力・content などは、各フィールドにキーを含む文字列 16,384 文字の予算を設け、値は 256 個、深さは 12 段までに制限してから、ツール状態・履歴・画面へ渡す。巨大な `oldText` / `newText` は共通の前後を除き、変更部分と前後それぞれ 160 文字、元の文字数、省略の印を残す。変更部分自体が大きいときは前後それぞれを 4,096 文字までにし、文字予算も適用する。省略の印は文字予算とは別に付ける。結果テキストは他のバックエンドと同じ `MAX_RESULT_CHARS`（2,000 文字）で切る。

この情報は表示用の抜粋であり、完全なパッチではない。Devin CLI が管理する DB や実行する編集内容は変更しない。履歴再生とライブ更新は同じ処理を通る（[ADR 0230](adr/0230-devin-large-tool-previews.md)）。

## ACP の記録（Devin・Grok）の発言と再生の照合（2026-10-19）

ACP には指示の欄が無いので、Pleiad の指示（visualize・browser・control・secrets・bot・追加の指示）は発言の本文の前に足して送る。エージェントにはこれまでどおり全部が届く。

**Grok のコンテキスト中継（issue #179）**は、外部 MCP やファイルの中継が必要なターンに `ply_context` を ACP の `mcpServers`（type: `http`）で渡す。新規の `session/new` と、再開の `session/resume` または `session/load` には、そのターン専用の接続先と認証情報が入る。Grok 自身の指示・Skills の読み込みは続くため、旧設定の「Pleiad がそろえる」を使う場所では重複して届くことがある。

**Pleiad 担当のコンテキスト（Devin、issue #102）**も同じ形で届く: 指示の本文・Skills の一覧（カタログ）を注入文として発言の前に足し、本文の読み出し（`load_skill`・`instructions_for_path`）と Pleiad が中継する外部 MCP は `ply_context` を ACP の `mcpServers`（type: `http`）に載せて渡す（ply_browser・ply_control と同じ経路）。口はターンごとのトークン（`plyContext: 'turn'`）で、再開（`session/load`）でもその回の口を渡し直す。外部 MCP のツールの承認は Devin が `session/request_permission` で聞く（`mcpApproval: 'agent'`）。**Devin 自身の読み込みは止めていない**: `read_config_from` の取り込みや `.devin/`・`mcp_config.json` の rules・Skills・MCP は ACP から止める口が無く、Pleiad 担当の種類でもネイティブに読まれた分と重複して届くことがある（抑制は別課題）。

**記録する発言.** mapper（`devin-normalize.mjs`・`grok-normalize.mjs`）の `beginTurn(sent, shown)` は、行の `text` を `shown`（人が書いた分。先頭のメモと `!` の結果を含む）にする。`sent`（送った全文）は `user_message_chunk` のエコーとの照合にだけ使う。分割されたエコーは連結して照合する。`mergeMessages` は `sent` を保存せず、`promptHash`（改行コードだけを LF にそろえた全文の sha256）を残す。空白は詰めない。字下げだけが違うコードの発言を取り違えないためである。

**再生の照合.** `session/load` の再生では、user 行が送った全文で返り、uuid は配列の位置から作られる。圧縮でネイティブが古い発言を落とすと位置がずれ、同じ uuid が別の発言を指す。そこで mapper は再生の行に `positional: true` を付ける。ライブの行には、位置の uuid とは別に、ターンごとの乱数の入った `liveUuid` を付ける。`mergeMessages` は `positional` の行が来たときだけ、次の手順で照合する（`core/conversations.mjs` の `alignPositional`）。ほかのバックエンドの照合は変えない。

1. 再生の user 行の全文のハッシュが記録の行の `promptHash` と一致したら、その行の本文（原文）に戻す。一致しなければ全文のまま残し、見出しで推測して剥がすことはしない。
2. ライブの行は `liveUuid` を uuid にして照合する。
3. 再生の行は、記録の末尾の窓と順序を保って 1 対 1 に照合する。照合の鍵は role・本文・ツールの id の並び。末尾の共通部分を先に当て、残りを最長共通部分列で当てる。同じ数の当て方が複数あれば末尾側を取る。表が 400 万セルを超えるときは、末尾から 64 行の範囲で同じ鍵の行へ貪欲に当てる。
4. 照合できた行は、記録の uuid を保ったまま中身（ツールの結果など）を更新する。照合できない行は、直前に照合できた行の後ろに差し込む。uuid が重なるときは `#k` を付ける。照合できなかった記録の行は消さない。

**発言の id.** mapper の行の `uuid` は、ライブでも再生でも配列の位置から作る。ホスト記録の無いネイティブの会話（旧来の会話）はネイティブの行をそのまま返すので、再開・サーバーの再起動の後も、ライブで出た行と同じ uuid で読める。ホスト記録に重ねるときだけ、`mergeMessages` が `liveUuid` を uuid として採用し、記録の uuid の形（`バックエンド:ネイティブの id:…`）にする。`text.end` の発言の id も同じ組み合わせにそろえる。mapper は `uuid`（位置）と `liveUuid` を両方出す。ホスト記録の会話では `hostEvent` が `liveUuid` を記録の行と同じ形の uuid に直し、ホスト記録の無い会話では `liveUuid` を外して渡す。通知の飛び先（`turn.lastUuid`）と画面の行の照合が、どちらの会話でも読み直した履歴の行に当たる。ホスト記録の無い会話の履歴からは、記録に重ねるときだけ使う印（`sent`・`positional`・`liveUuid`）を外して返す。ホスト記録の無い会話の再生の user 行は、修正前と同じく送った全文のままである（原文の記録が無い）。

role と本文で全体を重複排除することはしない。正当な「OK」「続けて」の繰り返しが消えるためである。

引き継ぎの文（`record.injected`）は、ライブの行と他のバックエンドの行では、メモや `!` の結果が前に付いた行でも末尾の引き継ぎの文だけを原文に戻す。再生の行には、末尾だけの書き換えをかけない。ハッシュは書き換える前の全文から求め、手順 1 で原文に戻す。ハッシュの無い修正前の記録に備えて、再生の行の全文が引き継ぎの文と一致するときだけは原文に戻す（修正前の記録は、指示を足さずに送った引き継ぎの発言を原文で持っている。指示が前に付いた発言は全文で持っているので、末尾だけを書き換えると合わなくなる）。

修正前の記録に残った、指示の全文が入った発言と重複した行は、自動では直さない。注入の部分を正しく見分ける材料が記録に無いためである。試験は `tests/unit/acp-record-merge.mjs`・`tests/unit/devin-normalize.mjs`。偽の ACP サーバー（`tests/lib/fake-devin.mjs`・`fake-grok.mjs`）は、発言に `[compact-rewrite]` があると最初の 1 往復を落として履歴を書き換える。`tests/unit/server-devin.mjs`・`server-grok.mjs` はこれを使い、ホスト記録の会話の圧縮・指示の付加・再起動と、ホスト記録の無い会話の再開・再起動の uuid と発言の id を確かめる。
