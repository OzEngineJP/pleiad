# Pleiad のエージェント間委譲

登録アカウントの選択は Claude・Codex・OpenCode に対応する。`ply_usage` の各エージェントの行にある `account`（`login` または `acct-…`）を、同じ `backend` と一緒に `ply_delegate`・`ply_task_send` へ渡す。未登録・認証情報なしの場合は断り、別のアカウントへ黙って替えない（選んだモデルの枠が満杯と分かっているだけでは断らない。[ADR 0352](adr/0352-no-preemptive-limit-stop.md)）。アカウントを省いた依頼（自動の振り分け・`backend` だけを書いた固定）は、設定 › 委譲の段に入っているアカウントだけを使う（2026-10-24、[ADR 0264](adr/0264-delegation-account-scope.md)。下の「段の候補とアカウント」）。認証の登録と削除は設定画面で行う。[ADR 0222](adr/0222-agent-accounts-and-provider-quota.md)。


Claude・Codex の会話から、`ply_agents` MCP の `ply_delegate` で別の子会話を作成できる。
`kind`（仕事の種類）は必ず書く。`backend`（`claude` / `codex` / `antigravity`）を書けばその委譲先に固定し、
省けば Pleiad が委譲先を選ぶ（下の「委譲先の自動選択」。設定で自動選択を無効にしていれば `backend` も必須で、エージェントに渡す説明もそう書く）。同じバックエンドへの委譲もできる。
エージェントがシェルから別の CLI を起動する必要はなく、Pleiad の既存バックエンド接続を使う。

## ツール

| ツール | 引数 | 動作 |
|---|---|---|
| `ply_delegate` | `kind`, `task`, 任意の `title`, `backend`, `context`, `cwd`, `model`, `effort`, `isolate`, `account`, `host`（下の「リモートのホストへ任せる」） | 子会話を作り、すぐ `taskId`（先頭のキー）・短い `title`・`routing`（どう選んだか）・worktree なら `worktree`（`{ id, branch, path, origin, baseBranch }`）を返す。依頼文 `task` は返し直さない（依頼元が持っている。`core/agent-tasks.mjs` の `delegateReply`）。画面は結果の `taskId` でカードを子に結び付けるので、履歴に載せるときも `ply_delegate` の結果は 2000 文字で切らない（`core/backends/shared.mjs` の `keepsFullResult`）。`title` は一覧と子会話の見出しに使い、無ければ依頼の最初の空でない行。`model` / `effort` は `backend` を書いたときだけ。`model` は文字列の形だけを確かめ、全 backend で指定した文字列をそのまま渡す。一覧に無くても拒否せず、正式な ID は一覧の id または resolvedModel に正確に一致する行があるときだけ読み替える。使えなければ CLI/API のエラーを返し、別のモデルへ落とさない（ADR 0343）。`account` は下の「Claude のアカウントを選ぶ」。`isolate`（真偽）は下の「worktree」 |
| `ply_task_status` | `taskId`, 任意の `offset` | 状態と結果。結果は16,000文字ずつ返し、`nextOffset` で続きへ進む。子で実行前に拒否されたコマンドは `rejections`（下の「実行前に拒否されたコマンド」） |
| `ply_task_wait` | `taskId`, 任意の `seconds`（1〜30、既定30） | 上限まで待つ。承認待ちになったらすぐ戻る。未完了なら現在の状態を返す |
| `ply_task_send` | `taskId`, 任意の `message`, `backend`, `model`, `effort`, `account` | `backend` / `model` / `effort` / `account` を書くと子の設定を替える（下の「子の設定を替える」。設定だけなら `message` を省ける）。`message` は同じ子会話に追加指示。子のターンが走っていて途中送信を受けられるなら、今のターンへ途中送信（`control.steer`）で渡す（下の「追加指示の配送」）。起動準備中は受信可能になり次第、現在のターンに送る。待機分は順序を保ってまとめる。途中送信を受けられない場合は次のターンに送る。完了後・停止後なら再開する（止まった直後に送った指示も捨てずに走らせる）。止めている途中（`cancelling`）は断る |
| `ply_task_cancel` | `taskId` | タスクと、その配下の Pleiad タスクに止める合図を送り、すぐ戻る（戻り値は合図を送ったことと今の状態）。止まったことは、ほかの終わり方と同じ終了通知（「依頼元が取り消しました」）で届く。もう終わっていて通知も届いていれば「もう終わっています」、届いていなければその通知を届ける（[ADR 0355](adr/0355-delegated-child-wake-notifies.md) §7） |
| `ply_task_list` | なし | 呼び出し元が作成した Pleiad タスクだけを列挙する。結果の本文は載せず、拒否は件数（`rejectionCount`）だけ |
| `ply_usage` | 任意の `backend` | 各バックエンドの使用枠（枠ごとの `usedPercent`・`resetsAt`、`plan`、`checkedAt`、`message`）。省略時は使用枠を読めるバックエンドすべて。Claude の `accounts` の各行の `account` は `ply_delegate` / `ply_task_send` の `account` に書ける名前で、`inTiers` はそのアカウントが設定 › 委譲のどこかの段に入っているか（入っていないアカウントは、`account` を書いたときだけ使う。2026-10-24）。`held` は上限で今止まっている枠（`model`・`account`・`until`・`resetsAt`・`window`）で、日次・週次の枠が低くても使えない。`until` は自動の振り分けが外す時刻（`null` なら再試行の待ちで時刻が分からない）、`resetsAt` は告げられた解除の見込み（`null` なら分からず、`until` は Pleiad の見積もり）。`window` は 5 時間・週などアカウント全体の枠で止まったときの枠の名前で、そのときの `model` は `null`（どのモデルでも止まっている） |

**子の設定を替える**（`ply_task_send` の `backend`・`model`・`effort`・`account`。[ADR 0134](adr/0134-parent-changes-child-settings.md)・[ADR 0205](adr/0205-ai-chooses-claude-account.md)。`core/server.mjs` の `taskSettingsPlan` / `applyTaskSettings`）:
- 子の会話の「次のターンから適用」（`nextSettings`。人の入力欄と同じ予約）に入れる。子が走っていても今のターンは止めない。走っていなければ次に走るとき（設定だけでは走らせない。上限で止まっている子の指示も、解除時刻を待たずにふつうに走る。ADR 0352）。一緒に積んだ `message` は、予約がある間は走っているターンへ途中送信しない（`canSteerNotice`）ので、替えた後のターンで読まれる。同じエージェントのモデルだけは、`sessions.setModel` と同じく走っているターンにも即時に伝える（できるエージェントだけ。返り値の `settings.modelLive`）。返り値はタスクの状態と `settings`（`{ backend, model, effort, mode, appliesTo: 'nextTurn', modelLive? }`）
- エージェントを替えると、子の次のターンで引き継ぎ（`docs/backend-handoff.md`）を通って会話の履歴を渡す。作業場所はそのまま。子の承認モードは `resolveDelegatedMode` で、親の強さと子の今の強さ（人が下げていればそれ）の弱い方を上限にして決め、収まらなければ親の会話で 1 回承認を求め、断ったら何も変えない。元のエージェントへ戻したときは子の会話の今のモードのまま
- アカウントは `account` を書いたときだけ替える（下の「Claude のアカウントを選ぶ」。子が Claude のとき、または同じ送信で `backend: "claude"` に替えるときだけ）。予約（`nextSettings.account`）に入れるので、人が入力欄でアカウントを選んだときと同じく次のターンから。書かなければ子の会話のアカウントのまま（別のエージェントへ替えるときは、下の「段の候補とアカウント」の固定の規則で段のアカウントから選ぶ）。モデルを書かずにアカウントだけ替えたときも、今のモデル名を一覧で拒否せず次のターンへ予約する。接続先は `ply_delegate` と同じ規則で、`account` を書いたときは公式（互換の接続先から外れるなら、モデルを省いたときは公式の既定に戻す）
- モデル名の形が不正・既知のモデルで選べない思考の強さ（未掲載モデルの明示した段は CLI に渡す）・自分が委譲していないタスク・止めている途中・子のターンが始まるところ（`agent:tasks.childStarting`）・`message` が空白だけか長すぎる・承認カードを待つ間に子の設定やタスクの状態が変わった（`agent:tasks.settingsMoved`。承認の後に計画を作り直して比べる）・`account` が使えない（下の「Claude のアカウントを選ぶ」の断る理由。Claude 以外の子は `agent:tasks.accountClaudeOnly`）は断り、何も変えない。断る理由はすべて書く前に確かめる。書くのは子の予約 → タスクの記録 → 指示の順で、後の失敗（保存・受け付け）では書いた分を前に戻す
- 記録: 子の会話の変更の記録（`backend`・`model`・`effort`・`account`。by: `agent`・via・bySession、理由「依頼元の AI が変更」。`account` は内部の id ではなく伏せた見出しで残す）。タスクの `backend`・`model`・`effort`（替えたなら `mode`）を新しい値にし、`routing.target` を新しい委譲先（Claude なら `account`・`accountLabel` も）に、`routing.changed`（`{ by: 'parent', at, from, count }`。`from` は最初の委譲先で、Claude なら `account`・`accountLabel` も）を足す（今と同じ値なら書かず、最初の委譲先へ戻したら印を外す）。`ply_task_status` の値は子の次のターンからのもの。子のターンが始まるときは、タスクの記録を子が実際に走る値に合わせる（`agentTasks.sync`。人が子の予約を取り消した・替えたとき）。画面へは `agentTaskChanged { taskId }` で知らせ、委譲カードは新しい委譲先と「依頼元が変更（元: …）」を出す

`ply_usage` は重い委譲・並列委譲の前に、使用率の高いバックエンドを避けるために呼ぶ。読むだけなので、読み取り・計画モードの会話からも呼べる（`ply_delegate` / `ply_task_send` だけが `DELEGATING_TOOLS` として制限される）。
取得は設定の「使用量」（`providerUsage`）と同じ `quotaStore` を通す。手元に値があればすぐに返し、必要に応じて裏で取り直す。値がないときだけ取得を待つ。取得時刻は `checkedAt` で確認できる。リセット時刻を過ぎた枠の `usedPercent` は、画面と同じく今の値ではないので `null`（不明）にする。
ローカルの使用実績（トークン数・参考費用）は返さない。Claude でアカウントを登録していれば `accounts` にアカウントごとの枠を並べ、表示名にメールアドレスが含まれる場合はローカル部を1文字残して伏せる。各行の `account` は `account` に書ける名前（ログイン中のアカウントは `login`、登録したアカウントは内部の id `acct-…`）で、トークンが無い行には `runnable: false`、段に入っているかを `inTiers` で付ける。内部の id は登録のたびに作る乱数で、資格情報ではない（トークンは id を鍵に別に暗号化して保存する）。資格情報・メールアドレスは返さない（[ADR 0205](adr/0205-ai-chooses-claude-account.md)）。

**Claude のアカウントを選ぶ**（`ply_delegate` / `ply_task_send` の `account`。[ADR 0205](adr/0205-ai-chooses-claude-account.md)。`core/server.mjs` の `requestedAccount`）:
- `ply_delegate` では `backend: "claude"` と一緒のときだけ書ける。`backend` が無ければ `agent:routing.accountPinOnly`（自動選択が無効なら、先に `backend` を求める `agent:routing.backendRequired`）、Claude 以外なら `agent:routing.accountClaudeOnly` で断る（自動の振り分けは段の候補のアカウントを使う）。書いた子は親の会話の接続先を継がず公式で走り、`routing.target` に `account`・`accountLabel`（伏せた見出し）を書く
- 書けるのは `ply_usage` の `account` の値。登録に無い名前（`agent:delegation.accountUnknown`）・トークンが無いアカウント（`agent:delegation.accountNoToken`）は、選べる名前を添えて断る。使用枠が満杯と分かっているだけでは断らない（先回りして止めない。[ADR 0352](adr/0352-no-preemptive-limit-stop.md)。実際に断られれば、その子が上限で止まる）。黙ってほかのアカウントに落とさない
- `host` と一緒には使えない（`agent:delegation.remote.accountUnsupported`。アカウントはこの PC のもの）。ホスト側でも `account` の付いた依頼は断る
- 書いたアカウントは、設定 › 委譲の段に入っていなくても使う（明示したもの。2026-10-24、[ADR 0264](adr/0264-delegation-account-scope.md)）

**段の候補とアカウント**（2026-10-24、[ADR 0264](adr/0264-delegation-account-scope.md)。`core/delegation-routing.mjs` の `parseCandidate`・`tierAccounts`・`pickAccount`、`core/server.mjs` の `tierAccountFor`）:
- 段の候補は「エージェント・モデル・アカウント」の組。id は `backend:model`（アカウントを登録したエージェントではログイン中のアカウント、登録していないエージェントはアカウント無し）と `backend@<acct-…>:model`（登録したアカウント）。最初の `:` の前の `@` から後ろがアカウント（`^[A-Za-z0-9_-]{1,64}$`）。同じモデルを別のアカウントで別の段・別の順に置ける
- 自動の振り分けが使うのは、どこかの段に入っているアカウントだけ。新しく登録したアカウントは段に入れるまで使わない。保存済みの `backend:model` は読み方でログイン中のアカウントの候補になる（prefs は書き換えない）
- `account` を書かない固定の委譲（`ply_delegate` の `backend` だけ、`ply_task_send` で別のエージェントへ替える）も段のアカウントだけを使う。継ぐアカウントが段に入っていればそのまま、入っていなければ段のアカウントの中から使用量で選ぶ（`pickAccount`: 余裕あり → 余裕が少ない、同じ組なら苦しくない方、なお同じなら段の順）。そのエージェントのアカウントが 1 つも段に無ければ `agent:delegation.accountNotInTiers` で断り、`backend` を省いて自動の選択で頼むように返す。振り分けを無効にしていても同じように断る（返す文だけ `agent:delegation.accountNotInTiersRoutingOff` に替え、自動の選択は勧めず、ほかの `backend` で頼み直すかユーザーに確かめるように返す）。互換の接続先で走る子には当てない
- 登録を削除したアカウントの候補は、段（と思考の強さの上書き）から外す（`dropAccountCandidates`）
- 断る理由はすべて書く前に確かめ、断ったら何も作らず何も変えない

**互換の接続先の候補と `endpoint`**（2026-11-26、[ADR 0361](adr/0361-delegation-compat-candidates.md)。`core/delegation-routing.mjs` の `parseCandidate`・`checkCandidate`・`tierEndpoints`・`endpointSlot`、`core/server.mjs` の `requestedEndpoint`・`routingEndpoints`・`usageEndpoints`・`dropEndpointCandidates`）:
- 段の候補に `backend@ep-<12 桁>:<モデル>`（互換の接続先。モデルは接続先の明示の ID）も置ける。`@` の後ろが `ep-` で始まれば接続先、ほかはアカウント。既定のレベルには入れない。段の中は人が決めた順で、公式と互換の先後も並び順で決める
- 互換の候補は使用量を返さないが、後回しにしない（使える）。外すのは `unavailable` の `no_endpoint`（登録に無い・別のエージェントの接続先）・`check_failed`（接続の確認に失敗）・`key_unreadable`（キーを読めない）と、`recently_limited`（直近に 429。枠はエージェント・実際に送ったモデル・アカウント欄 `endpoint:<id>`、通った回で外す）だけ。エージェントが入っていなければ公式と同じく `unavailable`
- 選ばれた互換の候補は、自動の選択でもやり直し（人の［やり直す］・上限での切り替え）でも、その接続先で子を走らせる（子の会話に `compatEndpoint`）。`routing.target` は `{ backend, model, account: null, endpoint, endpointLabel, effort }`、飛ばした候補の行は `- codex@ep-…:z-ai/glm-4.6 [OpenRouter] (t1): check_failed`
- `ply_delegate` の `endpoint`（接続先の id か名前。大文字・小文字を区別しない）で名指しできる。`backend` を省けば接続先のエージェント。段に無い接続先も通す。断る（何も作らない）: 登録に無い `endpoint_unknown`・名前が 2 つ以上に当たる `endpoint_ambiguous`・別のエージェントの接続先 `endpoint_other_agent`・確認に失敗 `endpoint_check_failed`・キーを読めない `endpoint_key_unreadable`・`account` と一緒（`agent:delegation.endpointWithAccount`）・`host` と一緒（`agent:delegation.remote.endpointUnsupported`）
- `account` も `endpoint` も書かない同じエージェントの固定の委譲は、今までどおり依頼元の互換の接続先を継ぐ（ADR 0359）
- `ply_usage` のエージェントごとに `endpoints: [{ id, name, kind, mainModel?, models, ready, inTiers, held? }]`（キー・使用量は出さない）
- 接続先を消すと、その候補を段（と思考の強さの上書き）から外す
不明な `backend` はエラー。1つのバックエンドの取得失敗はそのバックエンドの `message` に入れ、他は返す。

**委譲の指示**: 委譲の使い方は、利用者の指示ファイルではなく Pleiad の指示として Pleiad が入れる（[ADR 0023](adr/0023-pleiad-added-delegation-instructions.md) を [ADR 0026](adr/0026-context-global-settings-and-ply-instructions.md) で置き換え）。`ply_agents` の instructions の後ろに毎ターン足す。**委譲を勧める指示は入れない**（委譲するか・どこまで任せるかは、利用者が自分で足した指示で決める。前の版の既定「委譲の進め方」は無くした。[ADR 0210](adr/0210-no-builtin-delegation-push.md)）。依頼元の会話には「委譲先の自動選択の使い方」（`kind` を付けて `backend` を書かない。同じリポジトリに書く子を並べるなら worktree を使うかユーザーに聞くこと・完了通知や `ply_task_status` に「作業場所: worktree …（未取り込み）」とあればそのブランチを元の作業場所へ取り込むのは自分の仕事で競合も自分で解くことも書く。委譲と連動で編集できず、自動選択が無効なら入れない。そのときは `ply_agents` の instructions とツールの説明も「`backend` は必ず書く」の文に替える。下の「自動選択が無効なときにエージェントへ渡す文」）、委譲された子の会話には「委譲された会話でのコマンドの扱い」（コマンドには時間上限を付ける・常駐するサーバーやアプリはバックグラウンドで起動して PID を控え、自分で止める・`Start-Process -Wait` のような無期限待機をしない。編集できる）、Codex の子にだけ「Codex の実行前の拒否」（承認なしのモードでも Codex 自身の安全判定で拒否されることがある。言い換えで回避せず、実行できなかったコマンドと理由・残ったものを報告する。編集・切り替えできる）。項目・スイッチ・記録は context-runtime.md「Pleiad の指示」。Antigravity の子にも、コマンドの時間上限と PID の管理の指示をカスタムエージェントの本文に足す。親とユーザーの会話には足さない（[ADR 0048](adr/0048-delegation-silence-notice.md)）。編集済みの子向け指示は上書きせず、既定に戻すと新しい文面になる。

タスク ID は `ply-task-<UUID>`。Claude / Codex のネイティブサブエージェントとは別に管理する。
`ply_agents` は専用の接続で注入するため、外部 MCP 中継のハッシュ化されたツール名にならない。

## 委譲先の自動選択

決定は [ADR 0022](adr/0022-delegation-routing.md)。コードは `core/delegation-routing.mjs`（規則・段・候補・使用量の判定。純粋な関数）、`core/delegation-judges.mjs`（自動選択に使うモデルの HTTP）、`core/delegation-usage.mjs`（使用量の取り置き）。

**`kind`**（9 種類。ツールの説明に定義と境目の例を会話の言語で載せる。`kind` の値は訳さない）:

| kind | 定義 |
|---|---|
| `trivial` | 1 手で、確かめることが無い（決まった文字列の置き換え、ファイルの移動） |
| `mechanical` | 決まった数手で、結果をコマンドや比較で確かめられる（テストを流して要約、ログ集め、1 つの規則での一括置換、手順の決まったブラウザー操作） |
| `investigate` | 成果物が事実・原因・今の状態の説明 |
| `implement` | 仕様が決まっている変更（画面に触れるものでも） |
| `review` | 差分や成果物を確かめる |
| `design` | 成果物が推奨・計画・選んだやり方（作業の大半が事実集めでも） |
| `ux_change` | 既存の画面の見た目や流れを変え、形を子が決める。複雑ではないもの |
| `ux_new` | 新しい画面や製品の UX、または複雑な UX の作り直し |
| `visual` | 3D モデリング、生成画像のベクター化、イラスト・ロゴなど、見た目の出来栄えが成果を決める高度なクリエイティブ作業（図・グラフ・画面のモックは含めない。形が決まっていれば `implement`、形を子が決めるなら `ux_change` / `ux_new`） |

`kind` が無い・不正なら、9 種類の一覧（定義つき）を付けたエラーを返す。`backend` を書いたときも `kind` は記録する。
振り分けが無効な設定で `backend` が無ければ、`backend` を求めるエラー（`agent:routing.backendRequired`。`account`・`model`・`effort` だけを書いた依頼にも、ほかのエラーより先にこれを返す）。振り分けが有効で、`backend` 無しで `model` / `effort` を書いたらエラー（黙って捨てない）。

**自動選択が無効なときにエージェントへ渡す文。** 設定 › 委譲 › 委譲先を自動で選ぶ がオフのあいだは、エージェントに「`backend` を省くと Pleiad が選ぶ」と言わない。有効なときの文は 1 字も変えない（同じバイト列にして、プロンプトのキャッシュを外さない）。

- **替える文**: `ply_agents` の instructions（`agent:bridge.instructions` → `agent:bridge.routingOff.instructions`）、`ply_delegate` の説明の先頭の段（`bridge.tools.ply_delegate` → `bridge.routingOff.ply_delegate`）、`ply_usage` の説明（`bridge.tools.ply_usage` → `bridge.routingOff.ply_usage`）。無効の文は「`kind` と `backend` は必ず書く。自動選択は設定で無効で、`backend` を省くとエラーになる」と言い、ほかの所（`account`・`model`・`isolate`・完了の届き方）は有効の文と同じ。有効の文を直したら無効の文も同じく直す（`tests/unit/i18n-agent.mjs` が、違うのは委譲先の選び方の文だけであることを確かめる）
- **替えないもの**: ツールの名前と引数（`backend` は無効のときも必須の引数にしない。省いた依頼は上のエラーで導く。`host` を書いた依頼はホストの設定で決まるため）、`kind` の一覧、ホストへ任せる案内（`bridge.hosts` の「`backend` を省けばホストが委譲先を選ぶ」。ホストの設定は端末から分からない）
- **切り替わる時**: instructions は Pleiad がターンごとに今の設定で作って渡すので、会話の途中で設定を切り替えても次のターンから替わる（Pleiad の指示の「委譲先の自動選択の使い方」を入れる・入れないと同じ時）。ツールの説明は、エージェントが一覧を取り直した時（`tools/list` のたびに今の設定で作る）。エージェントが前の文を持ったまま `backend` を省いて頼んでも、上の `backend` を求めるエラーが正しい使い方を返す

**流れ**（`backend` が無いとき。`core/server.mjs` の `routeDelegation`。選んだ後は、書いた `backend` と同じく承認の強さの判定・承認カードを通る）:

1. **難しさを決めるモデルは 1 つ。** 設定の `judge`（2026-11-06、[ADR 0291](adr/0291-delegation-routing-user-levels.md)。前の版の種類ごとの自動選択 `judgeByKind` と「Jev が迷ったら Qwen」は廃止）。`none` なら難しさはいつも `mid`。
2. **難しさの手がかりを得る。** 作業の種類の低・中・高がすべて同じレベルなら判定を呼ばず、`judge: 'none'`・`fallback: 'same_level'` を記録する。それ以外では判定のモデルへ `kind` の名前（名前が空なら id）・依頼文（`task`。8,000 文字で切る）と固定の判定指示を送る。種類の説明・`context`・使用量・振り分けの表・会話の記録は送らない。答えは 6 つの手がかりの真偽。
   - 既定は OpenRouter `POST https://openrouter.ai/api/alpha/decisions`、`perplexity/pplx-decider-v1.2`、Noul 6 つ。はいの確率はすべて 0.5 の閾値で真偽にする（`DECISION_THRESHOLD`。前の版の手がかりごとの閾値は廃止）。問いの文面（英語）は `core/delegation-judges.mjs` の `QUESTIONS`。Noul の false 側は「The statement for <id> is false for this task.」。
   - 時間切れは 1 回 3 秒（Pleiad Plus 経由は 8 秒）。判定が失敗・使えなければ別のモデルは試さず難しさ `mid` で続ける。`fallback` に理由のコード: `no_key` `key_unreadable` `timeout` `network` `http_<status>` `bad_response` `judge_none`（判定しない設定）、Plus 経由では `rate_limited` `credit_exhausted` `not_plus` `account_disabled` `unauthenticated` `upstream_error` など中継の `code`。
3. **難しさの規則（v3・規則 A）。** `security_gate` → `high`。それ以外は `diagnose` `choose` `long_procedure` `many_parts` のはいの数 0 → `low`、1〜2 → `mid`、3〜4 → `high`。`writes_shared` がはいで `low` なら `mid`。
4. **レベル。** 種類 × 難しさの表（`table`。セルはレベルの id。利用者がレベルを足せるので id は `t1`〜`t4` とは限らない。既定の表）:

   | kind | low | mid | high |
   |---|---|---|---|
   | trivial | t1 | t1 | t2 |
   | mechanical | t1 | t2 | t3 |
   | investigate / implement / review | t2 | t3 | t4 |
   | design | t3 | t4 | t4 |
   | ux_change / ux_new | t4 | t4 | t4 |
   | visual | t4 | t4 | t4 |

   レベルの候補（既定、左から）: t1 = antigravity `gemini-3.8-flash-high` → claude `haiku`。t2 = antigravity `gemini-3.8-flash-high` → codex `gpt-6-luna` → antigravity `claude-opus-4-6-thinking` → claude `sonnet`。t3 = codex `gpt-6-sol` → claude `sonnet`。t4 = claude `opus` → claude `fable` → codex `gpt-6-astra`（前の版のクリエイティブの段 tv の候補は最後のレベルの末尾に畳む。`visual` の表の行は t4。レベルは利用者が名前を付けて足せる・順を変えられる・消せる。[ADR 0291](adr/0291-delegation-routing-user-levels.md)）。
5. **候補を 3 組に分ける。** アカウントの候補は、そのアカウントの使用枠だけで判定する（[ADR 0040](adr/0040-delegation-routing-headroom.md)、2026-10-24 から [ADR 0264](adr/0264-delegation-account-scope.md)）。候補のアカウントが登録に無ければ `unavailable`（`no_account`）で、ほかのアカウントへは落とさない。
   - **使えない（外す）:** `unavailable`（バックエンドが有効でない・CLI が無い・Claude の登録アカウントにトークンが無い）、`model_rejected`（そのモデルを CLI/API に断られて、しばらく外している。下の「モデルを断られたとき」）、委譲先での再確認による `rejected`。使用率が 100% 以上でも、それだけでは外さない（先回りして止めない。[ADR 0352](adr/0352-no-preemptive-limit-stop.md)。追加の使用量が有効なら実際には使えるため）。外すのは実際に断られた枠（下の `recently_limited`）だけで、100% 以上の非 5 時間の枠は下の `quota_high` として後回しにする。古い記録に残る `quota_full` は画面の表示だけ読む。`unavailable` の中身は `skipped[].detail`（`disabled`・`not_installed`・`no_token`。使用量をまだ一度も取っていないときは付けない）で、画面は「使えない（未インストール）」と添える。
   - **余裕が少ない（後回し）:** `usage_unknown`（取得失敗・取得中・枠なし・不明な枠あり）、`usage_stale`（取得間隔の 3 倍＝15 分を超えて古い。閾値は設定にはなく内部の定数）、`quota_high`（効く 5 時間以外の枠のどれかが後回しの線、既定 80%、以上）、`pace_high`、`pace_unknown`。`avoidPercent` は候補を除く線ではなく後回しにする線。5 時間の枠（`minutes === 300`）は 100% 以上のときだけ使えないと判定し、100% 未満なら後回しの判定には使わない。5 時間の使用率が不明でも、それだけでは `usage_unknown` にしない。
   - **余裕あり:** 上記のどれにも当たらない候補。
   - 上限に当たっている委譲先（[ADR 0229](adr/0229-opencode-limit-retry-wait.md)）も**使えない（外す）**に入れる。`retry_waiting`（その backend・モデル・アカウントで走っているターンが、上限・一時的な失敗のあと再試行を待っている）と `recently_limited`（その委譲先のターンが最近 `turnResult limited` で止まった）。`recently_limited` の戻す時刻は `core/slot-limits.mjs` が決める: 告げられた解除時刻 `resetsAt` と「止まってから 1 分」の遅い方。解除の見込みを過ぎた直後（30 分以内）に同じ枠がまた止まったら、前回の保留の 2 倍に延ばす（30 分で頭打ち。プロバイダーの見込みは下限で、試すたびに後ろへずれるため）。保留の間に並べて走っていた子が止まっても延ばす回数には数えない。同じ枠のターンが通ったら回数を戻す。解除の時刻が分からない上限は 30 分だけ外す（再発しても 30 分。通るまで外すと、振り分けがその枠を選ばないので通らず、上限が解けた後も外したままになる）。アカウント全体の枠（Claude の `five_hour`・`seven_day` など。`turnResult` の `scope: 'account'`）の上限は、モデルを問わずそのアカウントの枠として 1 つ記録し、そのアカウントのどのモデルも外す（`seven_day_opus` のようなモデルの系統だけの枠はそのモデルだけ）。そのアカウントのどのモデルのターンが通っても外す。どちらも `skipped[].until`（ISO。分かるときだけ）に戻る見込みを載せ、使える委譲先が無いときのエラー文の候補行にも ` until <ISO>` を添える（委譲カードはこれを読み、「〜まで」と出す）。止まっている枠は `ply_usage` と設定 › 使用量・入力欄の使用量の札にも `held` として出す（日次・週次が 0% でも止まっていることがあるため）。記録はメモリだけ（`core/server.mjs` の `slotBlocked`）。固定の委譲（`backend` を書いた）には使わない。
   - `pace_high`: 週次の枠のペース（使用率 ÷ 経過率）が 1.2 を超える。経過率はリセット時刻と期間から出し、20% 未満は見ない。
   - `pace_unknown`: 経過率が出せない週次の枠で、使用率が 20% × 1.2 = 24% を超える（24% 以下なら、経過率がいくつでもペースで落ちないので通す）。
   - リセット時刻を過ぎた枠は、使い直しが始まっているので使用率 0 とみなす。
   - 候補に効く枠: claude は 5 時間・週次と、そのモデルの系統の週次（`seven_day_opus` など、`model_scoped` の表示名・枠名。Mythos のモデルは Fable と使用枠を共有するので `'fable'` の枠を使う。[ADR 0329](adr/0329-claude-per-account-model-catalog.md)。`seven_day_oauth_apps` も念のため全モデルに効かせる）。codex は主の枠と、名前がそのモデルに当たる追加の枠。antigravity はモデル名の語をいちばん多く含むグループ（`gemini-*` → Gemini のグループ、`claude-*` / `gpt-*` → Claude and GPT のグループ）。ただし専用のグループ（`Gemini 4 Argon` など）は、系統・汎用の語を除いた名前の語がすべてモデルの id に含まれるときだけ当たる。agy 1.5.2 の形（`All Models` の 1 グループに、モデルと段ごとの枠）では、段を外したモデルの系統ごとの行がそれぞれ 1 グループになり、モデルの系統の行が当たる（`gemini-3.8-flash-high` → `Gemini 3.8 Flash`）。グループが見つからなければ `usage_unknown`。
6. **アカウント。** 候補ごとにアカウントが決まっているので、振り分けはアカウントの間で釣り合わせない（2026-10-24、[ADR 0264](adr/0264-delegation-account-scope.md)。前の版の「余裕のあるアカウントを使用量で選ぶ」・同じ人の重複のまとめ・`lower_priority` は無くした）。ログイン中のアカウントが登録したアカウントと同じ人（**組織（`.claude.json` の `oauthAccount.organizationUuid`）とメールアドレスの両方が分かって一致する**。`sameIdentity`）なら、画面は「ログイン中のアカウント（<表示名>）」と書くだけで、候補は別々のまま。
7. **レベルを選ぶ。** 表のレベル（`baseTier`）から上へ、各レベルの候補を左から見て余裕ありを先に選ぶ。無ければ表のレベルから上へ 1 レベルずつ余裕が少ない候補を選ぶ。同じレベルでは使用量が分かるもの（`usage_unknown` / `usage_stale` 以外）→ 5 時間以外の効く枠の最大使用率が低い順 → 週次のペースが低い順 → 5 時間の使用率が低い順 → レベルの候補の順。表のレベルから上がすべて使えないときは 1 レベルずつ下り、各レベルで余裕あり、次に余裕が少ない候補を選ぶ。見たすべてのレベルで全候補が使えないときだけエラー。エラー文は後回しの線と Claude のアカウントごとの理由を含む。行は言語によらない `- <候補の id> [アカウントの表示名] (レベル): 理由 (中身) 枠 使用率% pace ペース` の形（アカウントの無い候補は角括弧なし。ログイン中のアカウントの候補は `[login]`）にし、画面はこの行を読む。
8. 選んだ backend / model / account で子の会話を作る（`prepare`）。**自動で選んだ子は親の会話の接続先を継がず公式で走る**（候補を公式の使用枠で選んでいるため）。選んだ候補が互換の接続先なら、その接続先で走る（ADR 0361）。アカウントは選んだ候補のもの（`''` はログイン中）。選んだ候補のモデルは、一覧にあるかを見ない（一覧は正本ではなく、使えるかは CLI/API が決める。ADR 0311）。形（`isModelId`）だけ確かめ、外れたら次の候補から選び直す。それでも子の会話を作る時点で使えなければ、既定に落とさずエラー。子の思考の強さも、このとき段・候補から決める（次の節）。

**子の思考の強さ**（[ADR 0164](adr/0164-delegation-child-effort.md)。承認済み 2026-10-08）。自動の振り分け・人が選び直した（やり直し）子は、`prefs.json` の `delegationRouting.efforts` で強さを決める。決めるのは `prepare`（`core/server.mjs`。`decideEffort`）で、`ply_delegate` の `effort` は自動のときは書けない（`backend` を書いた固定の委譲だけ。持たない値は今までどおり断る）。

- **決まり方**: ① `efforts[レベル][候補の id]`（その候補だけの上書き）→ ② `efforts[レベル]["*"]`（レベルの既定。無ければ組み込みの既定）→ ③ そのモデルが持つ強さに合わせる。値は `low` `medium` `high` `xhigh` `max`、`""` は会話の既定（エージェント設定の強さ。`resolveEffort` の継ぎ先）に従う。持たない強さは、いちばん近い下の強さに合わせる（`xhigh` → `high`。下が無ければ持つ中でいちばん弱いもの）。**振り分けでは断らず**、合わせたことを記録に残す。レベルは選んだ候補のレベル（`routing.tier`）。やり直しは、元のレベルにその候補があればそのレベル、無ければ候補が入っている最初のレベル（`effortTierFor`）。どのレベルにも無ければ会話の既定。
- **持たない・選べない**: 強さを持たないモデル（Claude の Haiku など）には送らない（`none`）。強さがモデル名に入るモデル（Antigravity。`traits.effortInModelId`）にも `--effort` は渡さず、名前の強さ（`gemini-3.8-flash-high` なら `high`）を記録する（`model`）。モデルが持つ強さは `core/effort.mjs` の `effortCapability`（`effortOptions` と各 backend のモデル一覧の `efforts`）から取り、固定の表は持たない。
- **既定**: レベル 1 = low・レベル 2 = medium・レベル 3 = medium・レベル 4 = high。既存の利用者にも告知なしで効く（前の版の tv の `""` は引き継がず、t4 の既定 high のまま）。
- **保存の形**: `efforts = { <レベル>: { "*": <レベルの既定>, "<backend:model>": <上書き> } }`。候補の id で結ぶので並べ替えでも別の候補に付かず、レベルから外した候補の上書きは読むときに持ち越さず、保存のときも捨てる（`pruneEfforts`）。保存では形だけ（レベル・語彙・候補の id の書式）を検証し、モデルが持つかは走らせるときに確かめる。`tiers` は文字列の列のまま。
- **記録**（`routing`）: `target.effort`（実際に走る強さ。送らないときは `null`。固定の委譲にも付く）、`effortSource`（`override` `tier` `conversation` `model` `none`。依頼元が替えたら `parent`。固定の委譲には付けない）、`effortTier`（`tier` `override` のときのレベル）、`effortAsked`（モデルに合わせたときの元の強さ）。会話の既定に従ったときの `target.effort` は、走る強さ（未設定なら `null`）。`ply_task_send` で `effort` を替えると `target.effort` を新しい値にし、由来は `parent` にする（[ADR 0134](adr/0134-parent-changes-child-settings.md)）。

**使用量の取り置き。** 振り分けのたびに使用量を取りに行って待たない。サーバーは待ち受けを始めてから、既存の使用量の取得（`providerQuota`。設定の「使用量」・`ply_usage` と同じ 1 分のキャッシュを通す）を 5 分ごとと委譲の直後に呼び直し、振り分けはその値を同期的に読む。起動直後でまだ一度も取れていない、または有効なバックエンドのどれかの値が古い（取得間隔の 3 倍を超える。取得中ならそれに相乗り）ときだけ、取り直しを判定と同じ 3 秒まで待つ（`createUsageMonitor` の `ensureFresh`）。それでも間に合わなければ、これまで通り `usage_stale` / `usage_unknown` で後回しになる。一覧は使えるかの判定には使わず、設定の警告（一覧に見当たらない候補の知らせ）にだけ使う。一覧がアカウントごとに違う Claude では、この判定は手元の一覧だけで答え（`createUsageMonitor` の `modelKnown` の `passive`。一覧の CLI を起こさない・待たない。手元に無ければ固定の一覧）、一覧に無い候補があったときの確かめ直し（`warm`。バックエンドごとに 30 分に 1 回まで。ログイン中のアカウントが未ログインでも、一覧の取得が失敗しても、回したら 30 分は繰り返さない）は、使用量を公開した後に 1 本の列で順に回す。取り直しのたびにアカウントの数だけ一覧の CLI が並んで起きず、公開も遅れない。ほかのエージェントはこれまでどおり、ログインの確認（`auth.status`）だけで一覧は引かない（`createUsageWarm`）。そのぶん、一覧に出たばかりのモデルは、手元の一覧が次に引き直される（寿命 30 分）まで「一覧に見当たらない」と出ることがある（[ADR 0329](adr/0329-claude-per-account-model-catalog.md)）。振り分けが無効なら取らない。

**`routing`**（返り値・DB（`agent_tasks`）のタスク・子の会話のメタデータ `routing`・会話の一覧の行に同じ形）:

```jsonc
{ "mode": "auto" | "pinned" | "manual", "kind": "implement",   // manual は人が「別の候補でやり直す」で選んだもの（下）
  "judge": "<モデルの id>" | "none" | null,              // 答えを使った判定のモデル（失敗・判定しないは "none"）。固定なら null（前の版の記録は "jev"・"qwen"・"cerebras" もある）
  "signals": { "diagnose": false, … } | null, "probabilities": { "diagnose": 0.12, … } | null,  // 判定に答えさせたとき
  "difficulty": "low" | "mid" | "high" | null, "baseTier": "t2", "tier": "t3",   // baseTier は表のレベル、tier は選んだ候補のレベル（自動のときだけ）。それぞれ Name（レベルの名前）・Index（表の順）も持つ
  "target": { "backend": "claude", "model": "opus", "account": "oz", "accountLabel": "OZ", "effort": "high" }, // accountLabel は伏せた表示名。account の '' はログイン中。effort は走る強さ（送らなければ null）
  "effortSource": "tier", "effortTier": "t4", "effortAsked": "max",  // 強さの由来（自動・やり直しのとき）。effortAsked はモデルに合わせたときだけ
  "targetWindows": [{ "label": "…", "minutes": 10080, "usedPercent": 11 }],      // 選んだ候補に効いた枠の、選んだ時点の使用率（委譲カードの内訳）
  "selectedWithLowHeadroom": { "reason": "quota_high", "window": { "label": "週次", "minutes": 10080, "usedPercent": 83 }, "avoidPercent": 70 }, // 余裕が少ない候補を選んだときだけ
  "skipped": [{ "candidate": "claude:opus", "tier": "t4", "account": "", "accountLabel": "ログイン中", "reason": "quota_high",
                "window": { "label": "週次", "minutes": 10080, "usedPercent": 85 }, "windows": [ … ] }], // Claude は認証ごとに 1 行
  "usageAt": "2026-09-26T03:00:00.000Z",   // 選んだ候補の使用量の取得時刻（選べなければ見た中で最も古いもの）。skipped[] にも各自の checkedAt
  "fallback": null,                        // モデルを使えなかった理由（no_key など）
  "escalated": true,                       // 前の版の「Jev が迷ったら Qwen」で聞き直した記録にだけある（2026-11-06 以降は付かない）
  "retry": { "of": "ply-task-…", "from": { "backend": "…", "model": "…", "account": null }, "by": "user" } }  // manual のときだけ
```

依頼文・モデルの生の応答・キーは保存しない。アカウントの見出しに含まれるメールアドレスは `ply_usage` と同じく伏せる。
固定（`mode: "pinned"`）の `target` は実際に使う値（モデルが既定に戻った、継いだアカウント、段のアカウントから選び直したアカウント、`account` で選んだアカウント）で書く。
後で規則を見直すため、失敗はタスクの `status`（`failed`）と `routing` で数えられる。人が別の候補でやり直したことは、やり直したタスクの `routing.retry`（`of` が元のタスク、`from` が元の委譲先）で数え、元のタスクの `routing` と `of` で結び付ける。集計の画面はまだ無い。

**仕事を始める前に断られた委譲の任せ直し**（[ADR 0302](adr/0302-delegation-prework-reroute.md)）:

- 自動の振り分け（`routing.mode: 'auto'`）の最初の回だけ、子が `error` で終わり、ターンが**何も仕事をしていなければ**、同じタスクのまま次の候補へ任せ直す。「仕事をした」の印は実行の控えの `touched`（`text.delta` / `thinking.delta` / `tool.start` / `tool.result` / `task.activity` / `task.command` と、作業を意味する `activity`（`writing`・`running`・`compacting`・`waiting`・`retrying`）のどれかが来たら立つ。`thinking`・`preparing`・`idle`・`stopping` の稼働表示は受理の合図で仕事の痕跡ではないので数えない）。**経過時間は目印に使わない**。
- 任せ直しは失敗した候補を `rejected`（理由 `rejected_before_work`）に足して `route()` を呼び直す。同じ候補は二度選ばない。上限は 2 回の任せ直し（合計 3 候補）。候補が尽きた・上限に達した・任せ直せる失敗でないときは、失敗として届ける。
- 任せ直すと同じ依頼の本文で新しい子の会話を作り、タスクの記録（`sessionId`・`backend`・`model`・`effort`・`mode`・`cwd`・`routing`）を新しい子へ書き換える。worktree は作り直さずタスクのものを継ぎ、任せ直しでは片付けない（回の終わりに、前の子の会話の cwd も元の場所へ戻してから 1 度だけ片付ける。[ADR 0360](adr/0360-delegated-worktree-settle-once.md)）。失敗した子の会話は消さず、`delegation` に `superseded: <新しい sessionId>` を添えて残し、`ended` で実行資材（ブラウザーのデーモンなど）を片付ける。
- 失敗した回は `routing.attempts` に `{ target: { backend, model, account }, sessionId, outcome, error }` を足していく（`error` は完了通知に載せるのと同じ伏せ済みの文言）。タスクの行・`ply_task_status`・新しい子の会話の `routing` に同じ `attempts` が残る。完了通知には任せ直しが起きたときだけ `agent:delegation.noticeReroutedError` / `noticeReroutedLimited` の 1 行（元の委譲先・理由・実際に走った委譲先）を添える。
- 対象外: 固定・手動の振り分け（`mode` が `auto` 以外）、追加指示（`ply_task_send`）の回、付け直したターン（`adoptRun`）、`requeue`・`aborted`・取り消し、ホストに任せたタスク（`row.host`）、`prepare` の時点で落ちたもの（preflight の `rejected` の仕組みの側）。

**別の候補でやり直す**（委譲カードの操作。画面は design-system.md「委譲カード」、WebSocket の `retryAgentTask { taskId, candidate, account?, stop?, approved? }`。`core/server.mjs` の `retryAgentTask`）:
- 自動で選んだ委譲のカードからだけ出す。候補は設定 › 委譲と同じ一覧（`delegationRouting` の `candidates`）のうち、余裕あり・余裕が少ないもの（使用量の取り置きで確かめる）。アカウントは候補の id に含む（`claude@acct-…:opus`。2026-10-24）。元の委譲先と同じ backend・model・account の組だけ除く。サーバーでもアカウントを含めて確かめ、使えない・元と同じ・形が不正なら断る。前の版の画面が送る `account` は候補の id に畳んで受ける
- 同じ依頼（`task` と `context`）で**新しいタスク**を作る。元のタスクは書き換えない。タスクは最初の `context` を持つ（タスクの記録の `context`。一覧・`ply_task_status` には載せない）。`context` を持つ前に作ったタスクは `task` だけを渡す
- 依頼元は元のタスクと同じ会話（`parentSessionId`）。依頼元のターンの外で作る（`prepare` は `routing.mode: manual` のときだけ依頼元のターンを求めない）。作業場所は元のタスクの `cwd`。自動のときと同じく接続先は継がず公式で走り、アカウントは候補のもの
- 子の承認モードは `ply_delegate` と同じく依頼元の会話の強さまで（`resolveDelegatedMode`）。それを超えるなら作らずに `{ confirm: { agent, mode } }` を返し、画面が 1 行で示して `approved: true` で頼み直す。依頼元の会話が読み取り・計画モードなら断る
- 元のタスクが動いている（`queued` / `running` / `cancelling`）ときは `stop`（真偽）が要る。画面で「止めて◯◯でやり直す」「止めずにやり直す」を選ばせる。`stop: true` なら元のタスクを止めてから作る（止めたタスクの完了通知は出さない）
- やり直したタスクの完了通知は依頼元のエージェントに届く。依頼元が作ったタスクではないので、通知の 2 行目に「利用者が <元の taskId> を別の委譲先でやり直したタスク」を添える（`agent:delegation.noticeRetry`）。依頼元は `ply_task_*` で同じように読める

**設定**（`prefs.json` の `delegationRouting`。未設定の項目は既定値。画面から `null` を送った項目は既定に戻す。読むときに不正な項目は既定に戻し、保存のときは全体を断る）:

```jsonc
{ "enabled": true,
  "judge": "perplexity/pplx-decider-v1.2",   // 難しさを決めるモデル 1 つ。"none" は判定しない
  "avoidPercent": 80, "paceLimit": 1.2,
  "levels": [{ "id": "t1", "name": "" }, { "id": "t2", "name": "" }, { "id": "t3", "name": "" }, { "id": "t4", "name": "" }],  // 利用者が足せる・名前・順。弱い方から強い方
  "kinds": [{ "id": "trivial", "name": "", "desc": "" }, …],   // 利用者が足せる。desc は依頼元の AI へ渡す説明（判定のモデルへは送らない）
  "tiers": { "t1": ["antigravity:gemini-3.8-flash-high", "claude:haiku"], … },   // 候補は "backend:model" か "backend@acct-…:model"
  "table": { "trivial": ["t1", "t1", "t2"], … },                               // low・mid・high のレベル
  "efforts": { "t1": { "*": "low" }, "t2": { "*": "medium" }, "t3": { "*": "medium", "claude:sonnet": "high" }, "t4": { "*": "high" } } } // 子の思考の強さ
```

前の版の `judgeByKind`・`escalateToQwen`・`escalateToCerebras`・クリエイティブの段（`tiers.tv`・表の `tv`・`efforts.tv`）は読むときに今の形へ直す（`core/delegation-routing.mjs` の `migrateLegacySettings`: 種類ごとに判定器が 1 つでもあれば `judge` は既定のモデル、全部 `none` なら `none`。tv の候補は最後のレベルの末尾、表の `tv` は最後のレベル、tv の行の既定は捨てる。画面・操作からの保存でも断らない）。`prefs.json` は起動では書き直さず、次に委譲の設定を保存したときに今の形で書く（[ADR 0291](adr/0291-delegation-routing-user-levels.md)。2026-10-09 の Cerebras → OpenRouter は [ADR 0177](adr/0177-judges-via-openrouter.md)）。

画面（委譲カード・設定 › 委譲。design-system.md）が使う WebSocket のコマンド（`core/protocol.mjs`）: `delegationRouting { refresh? }`（設定・既定値・一覧・キーの `hasKey`・秘密の置き場の状態・今のモデル一覧に無い候補と使えないバックエンド `warnings`・候補ごとの今の使用量と使えるかどうか `candidates`。候補ごとにそのモデルの強さの持ち方 `effort: { levels, fixed }` を持ち、エージェントごとの会話の既定を `conversationEfforts` に返す）、`setDelegationRouting { settings }`、`setApiKeyUse { use: 'judge:routing', id | null }`（判定に使うモデルへ送る OpenRouter のキーか Pleiad Plus を設定 › 秘密情報と変数から選ぶ。human-only。前の版の `judge:jev`・`judge:cerebras` は読み替える）。古い口 `setDelegationRoutingKey { service, key }`・`deleteDelegationRoutingKey { service }`（`service` は `openrouter` だけ。`cerebras` は断る）は、同じ値のキーを登録して選ぶ橋渡しとして残してある（後片付けで外す）。`delegationRouting` の `key` は `{ via, hasKey, keyRef, plus }`（`via` は `'plus'`・`'key'`・`null`。`plus` は Pleiad Plus の行の状態 — docs/plus.md「画面の行」）。変わったら `delegationRoutingChanged` イベント（`change: 'settings'`）。使用量の取り直しが終わったときは同じイベントの `change: 'usage'`。種類のない旧イベントは設定の変更として扱える。設定保存は使用量の取得を待たない。自動選択をオンにしたとき、または使用量をまだ持たない候補を増やしたときだけ裏で取り直す。タスクごとの `routing` は `agentTasks` の各行（`running` の配信の `tasks` には載せない。下の「保存・画面・再起動」）。やり直しは `retryAgentTask`（上）。

**鍵と外部送信。** 自動選択に使うキーは設定 › 秘密情報と変数（`api-key-secrets.json`。[ADR 0155](adr/0155-api-keys-in-one-place.md)）に登録し、自動選択の「使うキー」を 1 つ選ぶ（`api-keys.json` の `uses` の `judge:routing`。前の版の `judge:jev`・`judge:cerebras` の割り当ては読み替える）。画面には `hasKey` と `keyRef` だけ返す。キーの中身は確かめない（判定のときに初めて送る）。キーをログ・タスク・会話の記録・エラーに出さない。**外部送信の同意はキーを選ぶこと**（0022 のときは登録）: キーを選んでいなければ外へは何も送らず、難しさは `mid`。移行では、今キーを登録済みだった自動選択のサービスだけ選んだ状態で引き継ぐ。送り先の URL は固定で、リダイレクトは追わない。

## モデルを断られたとき（自動の振り分け。ADR 0311）

- 自動で選ぶ（`backend` を省いた）委譲は、モデルが一覧に無いことを理由に候補を飛ばさない。一覧は正本ではなく、候補を選ぶのと送るのが同時で、間に人がいないので、飛ばし間違えると黙って弱いモデルで走る。使えるかは CLI/API が決める。固定の委譲（`backend` と `model` を書く）と `ply_task_send` のモデル変更も、一覧で拒否せず指定した文字列を渡す（ADR 0343）。
- 子の最初のターンで CLI/API がモデルを断ったら（まだ仕事が始まっていない子だけ）、ADR 0302 の任せ直しの経路で次の候補で子を作り直す。断られた候補は `routing.skipped` に `model_rejected` で残し、`routing.attempts` の `reason` にも付く。候補が尽きたら理由（`routing.exhausted`）付きで失敗する。モデルを断られたときの任せ直しは 6 回まで（`MODEL_REROUTE_MAX`。ほかの理由の任せ直しは 2 回）。上限に達したら、最後の子の失敗（CLI の断りの文面）がそのまま結果になる。
- 断られた枠（エージェント・モデル・アカウント）は 30 分だけ選ばない（`core/model-rejects.mjs`。このサーバーの間だけ。何度断られても延ばさない・同じ枠のターンが通れば消す・振り分けの設定を保存すれば忘れる）。外している間は `skipped` に `model_rejected` と期限（`until`）が付く。
- 断りを見分けて `turnResult` の `kind: 'model'` で渡すのは Claude（`api_error_status: 404` の結果と断りの文面）と Codex（`model_not_found` など）と Devin。Devin は、その会話の ACP の `model`・`thought_level` の選択肢に無い名前・段を送らずに断り、送った値を CLI が `-32602` で断ったときも同じ印（`pristine: true`）にする（CLI がその会話で示した選択肢が答えなので、一覧の控えによる事前除外ではない。[ADR 0356](adr/0356-devin-models-from-acp-options.md)）。Antigravity・OpenCode・Grok は見分けず、理由つきの普通の失敗になる。
- 設定の警告（`warnings`）と候補の `modelNotListed` は「一覧に見当たらない（使えるかは CLI が決める）」という知らせで、止めない。一覧の照合は候補に書かれたアカウント（`accountModels`、未登録・未取得時はバックエンド共通の一覧）ごとに行い、行の `resolvedModel` に正確に当たる名前（`claude-fable-5-2`）は一覧にあるものとして数える（[ADR 0329](adr/0329-claude-per-account-model-catalog.md)）。

## リモートのホストへ任せる（`host`）

提案（画面のモックは承認済み、2026-10-06）、[ADR 0146](adr/0146-remote-agent-delegation.md)、issue #57。デスクトップ版の端末（ほかの PC の Pleiad をリモートで使う側）の会話の AI が、ペアリング済みのホストの Pleiad に仕事を任せる。道具は増やさず、`ply_delegate` に任意の `host` を足す。口とプロトコルは [docs/remote.md](remote.md) §4.5。

- **使い方**: `ply_delegate { host: "<ホストの名前>", kind, task, … }`。省けば今どおり手元。`ply_task_status`・`ply_task_wait`・`ply_task_send`・`ply_task_cancel`・`ply_task_list` は同じ `ply-task-` の ID で、ホストのタスクにも効く（`ply_task_list` の行・`ply_task_status` の返り値に `host` が付く）。`backend` を書かなければホストが委譲先を選び（ホストの設定 › 委譲の自動の振り分け）、`routing.decidedBy` は `host`。自動の振り分けはホストを選ばない（AI が `host` を書いたときだけ）。`ply_usage` は手元の使用枠だけ。`account` は手元のアカウントなので `host` と一緒には書けない（`ply_task_send` でホストのタスクの設定を替える機能もまだ無い）。
- **使えるホスト**: ペアリングしたホストのうち、ホストの 設定 › リモート › この PC へ の「ほかの端末からの操作を許可する」がオンで、つながっているものだけ（端末側に別の許可は無い。[ADR 0239](adr/0239-remote-single-permission.md)）。許可は人だけが変えられる。`ply_delegate` の説明には、使えるホストの名前（とオフラインの印）が会話ごとに入る。使えないホスト・オフラインのホストは、待たずに理由つきで失敗する。
- **作業場所**: `cwd` はホストのパス（省けばホストのホーム）、`isolate` はホストの worktree の規則。端末の `cwd` は使わない。初版は絞らない。
- **承認モード**: 子の承認モードは依頼元（端末の会話）に合わせる。端末は依頼元の会話の承認モードの位置（範囲・自律・強制できるか）を送り、ホストは手元の委譲と同じ `resolveDelegatedMode` で親の強さまでを継ぐ。ホスト側の上限は持たない（依頼元が確認なしなら、ホストの子も確認なしで動く）。引き上げが要るとき（`escalation`）は、ホストが子を作る前に計画を返し、端末が依頼元の会話で 1 回だけ確かめる（`permission.delegateEscalation`。見出しに ⇄ ホスト名）。許可されたら同じ鍵で確定する。Codex の親は手元と同じく、`full` / `yolo` 以外では端末で確かめる。`ply_delegate` の呼び出し自体は依頼元の会話の通常のツールの承認に従う。
- **端末の側のタスク**: 端末の `agent_tasks` に、ホストのタスクを写した行（`host`・ホストのタスク ID）を持つ。ホストの便り（状態・完了）で更新し、完了したら手元と同じ完了通知（依頼元の会話へ。「完了通知」）を出す。つながっていない間は最後に知っている状態を出し、つながり直したら `sync` で追いつく。再起動しても行は残り、実行中のものも `interrupted` にしない（ホストで続いているため）。端末の `ply_task_cancel` はホストのタスクを止める（オフラインなら止められないので失敗する）。
- **無音・長いコマンド・裏の作業待ち**: 新しいホストは、実行中の子の活動時刻・コマンド・裏待ちを `task.telemetry` にまとめ、変化があれば最大 30 秒ごとに送る。依頼元が手元の子と同じ閾値・文面・通知済みの印で判定し、題に `⇄ <ホスト名>` を添えて会話へ届ける（[ADR 0171](adr/0171-remote-delegation-notices.md)）。承認待ちとロック待ちは無音に数えず、裏待ち中は無音と長いコマンドを重ねない。オフライン・`hostLost` の間と完了後は送らず、復帰したらホストの今の状態から再開する。古いホストから `telemetry` が来なければ従来どおり完了通知のみ。古い依頼元は追加の項目を無視する。
- **ホストが落ちたまま**: 終わっていない子のあるホストが 10 分（`AGENT_HOST_OFFLINE_MINUTES`）以上オフラインのままなら、依頼元の会話へ、ホスト名・いつから・子の数と題・「PC が止まった、または Pleiad が起動していない可能性。つながり直せば追いつく」・待つか `ply_task_cancel` を 1 通で知らせる（ホストと依頼元の組ごと。続けば `AGENT_HOST_OFFLINE_REPEAT_MINUTES`（60）あけてもう 1 回だけ）。つながり直したら、`sync` の結果（走っている・終わった・ホストに記録が無い）を 1 通で知らせる。ホストの再起動で子の会話が無くなった行は `interrupted` で届き、完了通知になる（[ADR 0171](adr/0171-remote-delegation-notices.md)）。
- **ホストに任せた作業の経過**（承認済み（2026-10-07））: バックグラウンドの詳細は、手元の委譲と同じ筋（`readonlyThread`。依頼・発言・ツール・考えた内容・稼働の弧）でホストの子の会話を見せる。読むのは端末のサーバーが `/agent` の `view` で取る（docs/remote.md §4.5「経過の読み出し」。人の操作だけ。AI の `ply_task_*` は今までどおり要約の結果だけで、会話の中身は読めない）。詳細を開いている間だけ差分を引き、終わったものは 1 回で止まる。古い分は末尾 40 発言までで、筋の先頭に「古い N 件のやり取りは省いています」（デスクトップ版は「ホストで開く」つき）。ホストの子がホストで任せた孫は、一覧に字下げの行で出す（詳細を一度開いた後。端末の台帳には保存しない。孫の「停止」は出さない: 止めるのは根のタスクで、止めれば孫も止まる）。AI が `ply_task_send` で送った追加の指示は「追加の指示」の発言として筋に出る（人が詳細から送る口は手元にも無いのでホストでも足さない）。ホストがオフラインの間は、経過時間を止めて「オフライン · HH:MM までの分」を出し（弧は衛星）、つながり直したら続きを足す。読み出しを知らない古いホスト・読めなかったときも同じ筋で、端末の台帳にある分（依頼と、便りで写した結果の 1 つの発言）だけを描き、読めなかった旨の 1 行を添える。
- **ホストの側**: 任された子の会話には、出どころの印（`delegation.remote = { deviceId, deviceName, sessionTitle }`。画面は「⇄ <端末> の AI から」）が付き、タスクの親は仮の ID `remote:<deviceId>:<端末の会話の ID>`。完了通知は端末へ便りで届ける（ホストの会話に新しいターンは始めない）。任された会話（とその子孫）からも、さらに `host` を指定でき、端末の AI から始まった鎖にも委譲の深さの上限は無い（手元の委譲と同じ。2026-10-09 に、`host` の禁止と深さの上限（4）を外した）。端末ごとの上限は、動いているタスクが 8 件（任された子の子孫も数える）・`delegate` と `send` が 1 分に 20 件。取り消し・「すべて止める」は、任された子の子孫まで止める。記録は `by: agent`・`via: remote`・`deviceId`（子の会話に `delegate`・`send`・`cancel` と、人の答えが残る）。
- **端末を取り消す・許可を切る**: 任された動いている作業を止める（止めた旨は端末が次につながったときに知る）。端末側が許可を切った場合、ホストのタスクは続き、端末は新しい依頼も追跡もしない。

## 会話・権限・作業場所

子は新しい Pleiad 管理会話。親の会話全文や非公開の思考はコピーせず、`task` と明示された `context` を渡す。
`cwd` の既定は親の作業場所。相対指定は親の作業場所から解決する。

**worktree（承認済み（2026-10-05）、[ADR 0136](adr/0136-worktree-opt-in.md)）。** `ply_delegate` は `isolate: true` を明示したときだけ、Git リポジトリの隣に子専用の worktree を作る。省略と `false` は今の作業場所。ユーザーが worktree を指示したときだけ true を付け、同じリポジトリに書く子を並べるなら worktree を使うかユーザーに聞く。取り込みは依頼元が行い、Pleiad が片付ける。
- **作る条件**（`core/worktree-host.mjs` の `decideIsolation`）: `isolate: true` かつ Git の場所のときだけ作る。省略と `false` は今の作業場所。書き手の数や種類では自動判定しない。
- **置き場**: `<リポジトリの親>/<リポジトリ名>.pleiad/<id>`、ブランチ `pleiad/<id>`、ベースは今の HEAD。依存（`node_modules` など）は張らない。作れなければ（git でない・コミットが無い・失敗）今の場所のまま走らせる。
- **子への指示**（最初の依頼に足す。`agent:tasks.worktreeInstruction`）: 作業はこの作業場所の中だけ・元の場所の絶対パスに書かない・依存は入っていないので必要なら自分で入れる・終わったらこのブランチにコミットする。
- **依頼元へ返す**: タスクの記録に `worktree`（上の形）と、完了時の状態 `workspace`（`{ state: unmerged | merged | empty | unknown, files, ahead, dirty, removed }`）。完了通知の結果の後に `作業場所: worktree <branch>（未取り込み · N ファイル）`（`agent:delegation.noticeWorkspace*`。取り込み済み・変更なしで片付けたものはその旨、もう無いものは「片付け済み」）。`ply_task_status` / `ply_task_wait` は今の状態の 1 行 `workspaceSummary` と構造 `workspace` を返す。
- **片付け**（[ADR 0360](adr/0360-delegated-worktree-settle-once.md)）: タスクの回が終わったとき（完了・失敗・取り消し。変更なし・取り込み済みなら消す。この回の子の会話の cwd は元の場所へ戻してから）に 1 度だけ片付ける。上限・ログイン切れの切り替えと仕事前のエラーの任せ直しでは片付けず、同じ worktree・ブランチで次の委譲先が続ける。タスクの記録の `worktree` を書き換えるときは `cwd` もそのパスにする。ほかに起動時・git のページを開いたときに状態を見る。未取り込みは残り、git のタブの Worktree に出る（取り込みを頼む相手は依頼元の会話）。消す直前に、その中を cwd に持つ外部 MCP を畳んでから消す（Windows は cwd が掴まれた場所を消せない。畳まれた分は次の利用で起き直る）。追加の指示（`ply_task_send`）や外から起きたターンで片付け済みの子が再開したときは、元の場所から新しい worktree を作り直す。作り直せなければターンを始めず、元の場所では走らせない。追加の指示はタスクの失敗で返す（`agent:delegation.worktreeRenewFailed`）。外から起きたターン（人の送信など）は、タスクの行を変えず依頼元へも知らせず、発言を送信待ちに理由付きの「送れなかった」で残す（`server:queue.worktreeRenewFailed`。子の会話の吹き出しに理由と［再送する］［取り消す］が出る）。
- **一覧**: `agentTasks`（と `running` の `tasks`）の行の `worktree` に、台帳にまだあるか（`live`）。画面は作業場所が変わった（`worktreesChanged`）ら会話の分を読み直す。委譲カードの開いた内訳の「作業場所」は `⑂ worktree <branch>`、終わって取り込まれていなければ閉じた行の右端に「未取り込み」。

子の作業場所の変更を伝える完了通知の 1 行 `変更: <branch> · N ファイル +a −d · コミット k`（2026-10-03、[ADR 0085](adr/0085-host-reads-git-and-turn-snapshots.md) の決定 6。タスクの記録の `git`、`ply_task_status` / `ply_task_wait` の `git` / `gitSummary`、委譲カードの内訳の「変更」の行）は、2026-11-25 に消した（[ADR 0354](adr/0354-remove-turn-snapshots-and-guard-background-git.md)）。基準にしていた「会話の最初のターンの始まりの撮影」が無くなり、worktree を切らない子では同じ作業場所の別の会話のコミットまで混ざって当てにならなかったため（実例: main で動いた子に「34 ファイル +731 −1383 · コミット 7」と出た）。親が事実で確かめられるのは、worktree の子の上の `作業場所: worktree <branch>（未取り込み · N ファイル）` の行（ブランチの差）。worktree を切らない子には、変更の行を載せない。

子の承認モードは**親の強さまで継ぎ、それを超えない**。
承認モードは範囲（`none` < `readonly` < `workspace` < `full`）と自律（`ask` < `judge` < `never`）の
2軸で表してあり（`docs/multi-backend.md` §2.5、規則は `core/modes.mjs`）、
委譲先のモードのうち親の位置に収まるもののなかで、いちばん強いものを選ぶ。
どちらが強いとも言えないときは範囲を先に見る。読むだけに落とすと、書き込みを含む依頼をそもそも果たせないため。
たとえば Codex の `full` から Claude へ委譲すると子は `auto`、Claude の `auto` から Codex へなら子は `auto`。
親が `default`（都度確認）なら、子も都度確認の側で始まる。

収まるモードが無い、あるいは範囲を機械的に強制できないエンジンに「誰にも聞かない」を渡すことになる場合は、
**委譲した瞬間に1回だけ親の会話で承認を求める**。承認カードには、どのバックエンドをどのモードで動かすことになるかを表示する。
拒否すると委譲は失敗する。コマンドのたびに聞かれるのとは負担が違うので、1回に畳んでいる。
Antigravity は、旧い口（stream-json）では対話承認を持たず常に全部自動（`yolo`）だったので、親が無制限でない限りこの確認が出た。2026-11 に ACP へ替えて `default`・`accept-edits`・`auto`・`plan` を持った（[ADR 0365](adr/0365-antigravity-on-acp.md)）ので、親の範囲に収まるモードがあればこの確認は出ない（範囲は宣言で、`enforced: false`）。新しい会話の既定は今も `yolo`。
Codex の親は `full` / `yolo` 以外では必ず確認する。Codex は MCP のツール呼び出しを自前の承認に通さず、これが無いと委譲が起きたことに気づけないため。

親の自動許可・承認済み操作そのものは引き継がない。実行中の承認は子の会話で通常の Pleiad カードとして表示する。
範囲が `none` / `readonly` の親（Claude の `plan`、Codex の `readonly`）から
`ply_delegate` / `ply_task_send` は受け付けない。異なるエンジンの子による権限の拡大を防ぐため。
タスクを操作できる MCP 接続は作成元の会話に限定する。接続資格情報は会話にひもづく能力であり、バックエンドがそれをネイティブ子に継承する場合も同じ作成元として扱う。
接続は会話ごとに使い回し、ターンが終わっても閉じない。再開したセッションが同じ URL とトークンを持ち続けるため、ターン終了で閉じると次のターンの委譲が 401 になる。閉じるのは会話を削除したときだけ。接続にターンそのものを持たせず、呼ばれた時点で走っているターンを鍵から引く（持たせると終わったターンが回収されない）。

Pleiad タスクには件数・深さの上限を置かない。同時に活動できる件数、1会話で作れる件数、委譲の深さ、追加指示の件数のどれも制限しない（2026-09-27 に、同時8件・1会話100件・深さ4階層・追加指示20件の上限を廃止）。会話をまたいだターンの同時実行数にも上限は無い（`docs/design.md`「送信待ち」）。

## 承認の中継と承認待ちの伝達

子の会話で承認が要るとき、その会話の祖先（委譲の親、さらにその親…最上位まで）にも同じ承認を出す。
人間は最上位の会話に居るので、1段だけ上げても誰も見ない場所に出るだけになる。
どれか1つで答えれば全部が決着し、残りのカードは消える。子の会話のカードは今までどおり出る。

子の Chrome のプロフィールは、作成時に親が選んでいたものを写す。親が未選択なら新しい会話の既定を使い、作成後は親子それぞれの選択を保つ。子の `hand_to_user` は承認待ちと同じ `waiting` として扱い、親に複製したカードから子の窓を引き継いで戻せる。同じ親の子が同じプロフィール・同じ origin で同時にログインを待つときは、親のカードを 1 枚にまとめ、最初の子の窓を前に出す。戻すと全員の待ちが解ける。

子の窓が開いている間、親の委譲カードの下に Chrome の印・プロフィール・状態・子の会話を開く操作・× を出す。子の一覧は `browser.chromeWindows({ sessionId })` が返す。親の `close_browser_window({ task })` は直接委譲したローカルの子だけを閉じられ、子のタスクと会話メタの所有関係を照合する。親子のタブは別の範囲にする。人が子のタブに触ったらそのタブだけを人の操作にし、ほかのタブと子は続けられる。最後の操作から 60 秒で戻すが、`hand_to_user` の依頼中と PC の窓を出している間は戻さない。「止める」はその子の会話全体に効く。人の操作中のタブへエージェントから通すのは、読むために明示して許したコマンドだけである。詳しくは [会話のブラウザー](inapp-browser.md#人とエージェントの操作) を参照。

中継したカードの見出しには委譲先のタイトル（委譲したときの `task` の先頭）を出す。どの会話の承認か分からないため。
中継したカードには「常に許可」を出さない。「常に許可」は子の会話で今後も通す約束で、
依頼元の画面からは子が今後何をするのか見えないまま恒久的な許可を与えることになる。子の会話を開けば従来どおり押せる。
中継の複製は、その会話のターンが終わっても取り下げない。元の会話が決着した（答えた・中断した・止めた）ときに一緒に消える。

承認が片付くと、サーバーは写しごとに（元のカードも祖先への複製も、id ごとに 1 つずつ）`permissionSettled`（`{ id, allow, reason? }`）を全部の接続へ流す。
画面は、答えを送っていないカードの写しを「別の場所で処理されました · 時刻」の 1 行に畳む（別の窓・リモートの画面・子の会話の側で答えた、子のターンが終わった、中断した、のどれでも同じ）。
取りこぼしても残らないよう、画面は出ているカードを `running` の `permissions` と突き合わせ、一覧に無いカードを少し待ってから畳む。
片付いた承認への `resolvePermission` は `ALREADY_RESOLVED` を返し、画面は失敗にせずそのカードを同じ 1 行に畳む。

子が人間の承認を待っているあいだ、`ply_task_status` と `ply_task_wait` は `status` に `waiting` を返し、
`ply_task_wait` は上限まで待たずにすぐ戻る。依頼元のエージェントには、どの会話で承認すればよいかを利用者へ伝えさせる。
`waiting` は「いま承認を待っているか」から導く見せかけの状態で、保存する状態（`queued` / `running` …）は変えない。
`ACTIVE` の集合と、再起動時に実行中を `interrupted` にする扱いを壊さないため。

**祖先が端末の会話のとき**（リモートのホストに任せた子。[ADR 0146](adr/0146-remote-agent-delegation.md)）: ホストは子（と子孫）の承認を、依頼元の端末へ `relay`（承認の ID・受領証・見出し・入力）として流し、端末のローカルのサーバーが依頼元の会話の中継のカードとして出す（見出し「委譲先「…」」の後に ⇄ ホスト名。「常に許可」は出さない）。ホストの画面にも子の会話のカードが出て、先に答えた方で決着する。端末で答えると「許可を送っています…」のあと 1 行に畳み、ホストで先に答えられたら「<ホスト> で許可した <時刻>」に畳む。ホストがオフラインの間は、ボタンを止めて「<ホスト> がオフラインのため、答えを送れません。つながり直すと送れます。」を出す（ホストの側ではカードが待ち続ける）。質問のカード（AskUserQuestion）も同じ道で中継し、選んだ項目を送る。同じカードは、バックグラウンドの詳細の筋の中でも出て答えられる（同じカード・同じ答えの道。「常に許可」は出さない。ホストの木の分すべてが根の詳細に、孫の詳細にはその子の分だけ。先に答えた方で決着し、残りは畳む）。依頼元の会話のカードの「子の会話を見る」は「詳細を見る」（作業の窓のそのタスクの詳細）になり、ホストのリモートの窓は詳細の頭の「ホストで開く」から開く。設定の変更の承認はホストの画面でしか答えられないので、端末のカードは「ホストの画面で答えてください」の知らせ（答えるボタンは無い）にし、`ply_task_status` の戻りにも `hostOnlyApproval` で書く。答えは端末の画面（人）の `resolvePermission` からだけ運ぶ（remote.md §4.5）。オフライン中に止めたタスク（`ply_task_cancel`・会話の中断）は「止める予定」として残り、つながり直したら送る。`ply_task_status` / `ply_task_wait` の `waiting` は、写した行に今待っている中継の承認があるかから導く。

## 無音と長いコマンドの通知

実行中の子の最後の動き（バックエンドのイベント、ツールの開始・結果、本文差分、承認待ちの開始・再開）を `lastActivityAt` に持つ。この時刻は `running` の配信（全端末・4 秒）の行にも載せる。同じ中身の配信は抑止されるので、これが無いと子が黙々と動いている間は、開いているバックグラウンドの詳細を読み直すきっかけが無い（2026-10-24）。Antigravity は履歴に残さない `agent_message_chunk`・`tool_call`・`tool_call_update`（`task.activity`）、Claude は SDK の `tool_progress`、Codex は `item/commandExecution/outputDelta` も数える。これらの活動だけで画面の表示を増やさない。`ply_task_status` / `ply_task_list` はこの時刻と `silenceMinutes`（実行中の無音分数。承認待ちは `null`）を返す。
既定で 5 分、子から動きが無ければ、親が受け取れるときに専用の無音通知で親のターンを 1 回始める。`AGENT_HOST_TASK_SILENCE_MINUTES` で分数を変えられ、`0` で無効。子は止めない。同じ無音期間には重ねて通知せず、人間の承認待ちは数えず、再開時から数え直す。親が忙しい間は通知を保留し、送ったか不明な失敗では自動再送しない（[ADR 0048](adr/0048-delegation-silence-notice.md)）。
待つためのコマンド（`until` / `while` のループ・`sleep`・`gh run watch` など。`isWaitingCommand`）が走っている間は、黙っていても知らせない。知らせるのは同じ子の同じ状態（走っているコマンドの組）で 1 回だけで、動きが戻って再び黙っても繰り返さない（別のコマンド・別の状態になれば知らせる。[ADR 0138](adr/0138-quiet-wait-notices.md)）。

コマンドの時間は無音とは別に数える。`AGENT_HOST_TASK_COMMAND_MINUTES`（既定 5 分、`0` で無効）に達すると、そのコマンドについて一度だけ親へ通知する。時計は人間の承認待ちだけを差し引く（出力・思考・別のツールの活動では延ばさない）。ただし、待つためのコマンド、実際の出力が伸びている間（最後の出力から 1 分以内。Codex のコマンド出力・Antigravity のメッセージとツールの通知だけが出力として数え、Claude の `tool_progress` の心拍は数えない）、子が別の作業で動いている間の裏のコマンドは知らせない。同じ子の同じコマンドは、やり直しても 2 回目を知らせない（[ADR 0138](adr/0138-quiet-wait-notices.md)）。親が忙しい間は保留し、未受領（`requeue`）だけ再送する。受領が不明な失敗は再送しない。通知はコマンド固有の ID を持ち、無音通知や完了通知とは区別する。
知らせるのは子が走っている（`running`）間だけで、止まった子（`completed`・`failed`・`cancelled`・`interrupted`）に残ったコマンドは知らせない（[ADR 0242](adr/0242-settle-commands-of-stopped-children.md)）。

`ply_task_status` / `ply_task_list` の `activeCommands` は、コマンドごとに `toolCallId`、`command`、`cwd`、`observedAt`、`startedAt`、`startKnown`、`elapsedMinutes`、`state`、分かれば `turnId`・`nativeTaskId`・`processId` を返す。本文と cwd は既存の秘密値の伏せ方を使い、本文は台帳で 2000 字、通知で 200 字に切る。既知の形式以外の秘密は伏せきれない。開始時刻がないものは最初の観測から数え、開始を推定して埋めない。`processId` はバックエンドの識別子であり OS の PID とは限らない。`stopSupported` はこの台帳が個別停止を提供するかを表し、現在は false。

| バックエンド | 開始 | 完了 |
|---|---|---|
| Antigravity | `run_command` の `tool_call` を正規化した `tool.start` | 同じ `toolCallId` の完了（`completed`・`failed`）を正規化した `tool.result` |
| Claude | Bash / PowerShell の `tool_use` を正規化した `tool.start` | 前景の `tool_result`、または task ID を結んだ `task_notification` / 終了状態の `task_updated` |
| Codex | `commandExecution` の `item/started` を正規化した `tool.start`（`startedAtMs` があれば保持） | 同じ item の `item/completed`。元のターンの終了後も受け取る |
| OpenCode | `bash` の部品（running）を正規化した `tool.start` | 同じ呼び出しの `tool.result` |
| Devin | ACP の `kind: "execute"` の `tool_call`（`tool.start` の `shell: true`） | 同じ呼び出しの `tool.result` |

シェルのツールの名前はエージェントの記述の `shellTools`（`core/shell-tools.mjs`）から引く。委譲の子でない会話の長いコマンドは、その会話自身へ知らせる（[ADR 0227](adr/0227-ply-shell-and-command-notices.md)。docs/design.md「長いコマンドの知らせ」）。

Claude の background 起動結果（`backgroundTaskId` または起動を示す本文）は完了ではない。`task_started` / `task_updated` で background に移ったものも、実際の終了まで残す。子の回が終わったら、終わりの合図が来ていない前景のコマンド（上限・異常終了で途中で止まった回の分）を外し、止まった子に残った裏のコマンドはバックエンドが挙げている間だけ残す（「子に残った裏の作業」）。台帳の通知は子を再実行しない。サーバー再起動後は保存済みコマンドの生存を確認できないため `state: unknown`・経過 `null` とし、再通知や自動停止はしない。

## 上限と再試行の待ち

[ADR 0229](adr/0229-opencode-limit-retry-wait.md)。子のエージェント（いまは OpenCode）が使用量の上限・一時的な失敗のあと再試行を待っている間は、子の会話の稼働表示を `retrying`（「上限で待機中・HH:MM に再試行（N 回目）」）にし、■ で止められる。

- **待ちの間**: 走っている子の会話の `turn.retry`（`{ attempt, next, message, reason, limit, since, seenAt }`）を見る。上限による待ち・次の時刻が分からない待ち・次の再試行まで 60 秒以上の待ち（`RETRY_WAIT_MS`）は、タスクを `status: waiting` に数える（`ply_task_wait` はすぐ戻る）。`ply_task_status` / `ply_task_wait` の返り値に `retryWaiting: { attempt, nextAt, reason, message, limit }` を付ける。短い待ち（数秒〜数十秒で自分で戻るもの）は数えない。
- **依頼元への知らせ**: 待ちの回（`since`）ごとに 1 回、依頼元へ再試行の予定と理由を知らせる（`agent:delegation.retryNoticeLimit` / `retryNoticeError`）。依頼元が `ply_task_wait` で待っていれば、その戻り値が知らせを兼ねる。待ちが明ければ（子のバックエンドが `running` を出せば）実行中に戻る。印はメモリだけ。
- **自動の振り分けで上限に達した子**: ターンが `limited` で終わると、通常の振り分けで次の候補を選ぶ。段・使用量・保留中の枠（`held`）を考慮し、子の現在の権限で動く候補だけを使う。同じターンで上限に達したバックエンド・モデル・アカウントの組は再度試さず、使える候補が尽きるまで続ける。
- **切り替えと通知**: 同じタスクと子の会話・作業場所（`isolate` の worktree も片付けずに）を保ち、既存の会話の引き継ぎで元の依頼と直前の指示を渡して続ける。依頼元の会話には切り替え先を一行で知らせる。タスクと `ply_task_status` の `routing.target` に現在の委譲先を、`routing.attempts` に切り替えた記録（`continued: true` と切り替え先の `continuedTo`）を残す。リモートのホストへ任せた場合、端末の写しにも切り替え先のバックエンドとモデル（`routing.limitSwitches`）が届く。
- **ログインが切れた子**（Issue #232）: 自動で選んだ子のターンがログイン切れ（`turnResult` の `kind: 'auth'`。仕事の途中でも）で失敗したら、上限と同じ経路で別の委譲先に切り替え、同じ子の会話で続ける。切れたバックエンド・アカウントの組は、モデルを問わず候補から外す（`skipped[].reason: 'login_expired'`。同じログインはほかのモデルでも断られるため）。`routing.attempts` の記録は `reason: 'login_expired'`、続きの依頼文は `agent:delegation.continueAfterAuth`、依頼元への一行は `agent:delegation.noticeAuthSwitched`。固定の子や切り替え先が無い子は `failed` のまま（子の会話の末尾に「ログイン切れ」とアカウントの名前・ログインし直す入口が残る）。
- **固定の子と候補が尽きた子**: 依頼元が `ply_delegate` または `ply_task_send` で委譲先を指定した場合は固定する。固定の子や切り替え先が無い子は `failed` で止め、`limit: { resetsAt, window, backend, model, account }` を残す。依頼元には解除の見込みを一行で知らせる。時刻が分からない場合はその旨を知らせる。同じ委譲先への `ply_task_send` は解除時刻の前でもふつうに送る（先回りして待たせない。警告・`limitHeld` は付けない。[ADR 0352](adr/0352-no-preemptive-limit-stop.md)）。まだ断られるなら、その回がまた `failed`（`limit`）で止まる。
- 子が OpenCode の task ツールで起こしたサブエージェントの会話の再試行は見ていない（ADR 0229 の「やらないこと」）。
- **Devin の短期レート制限**: CLI が再試行を終えて rate limit を返したとき、再試行可能の印（`cognition.ai/retryable: true`）があれば、送信済みのターンを `limited` にする（`core/backends/acp-error.mjs`）。実機の文面は `Your limit will reset in 45 seconds (at 16:01 UTC)` の形で、相対の見込みは `N second(s)`・`N minute(s)`・`N hours N minutes`（`0 seconds` もある）、括弧の中は分に切り上げた時刻。相対の見込みを応答受信時刻に足し、併記の時刻の方が遅く 2 分以内なら時刻の方を使う。時刻だけの形（`reset at HH:MM UTC`。今より前なら翌日）も読む。見込みは 1 秒〜24 時間に収める。見込みが読めない rate limit も `resetsAt: null` の `limited` にする（`error` にすると枠が止まらず、自動の振り分けがすぐ同じ枠を選び直すため）。同じ枠は `recently_limited` で最低 1 分（再発なら延ばして）自動選択の候補から外す。再試行可能の印が無い、またはプロンプト送信前の失敗は通常のエラーとして扱う。元のエラー本文・trace ID は渡さず、安全な分類文言と解除時刻だけを残す。

## 完了通知

Pleiad は結果を保存し、完了した時点で依頼元へ専用の完了通知を届ける（[ADR 0057](adr/0057-deliver-completion-notice-live.md)）。届け方は 2 通り。

- **走っている依頼元のターンへ途中送信（`control.steer`）で渡す。** 依頼元がターンを実行中で、`control.steer` を持ち、次ターンの設定の予約と人の送信待ち（outbox の未送・失敗・保留・結果不明）が無いとき。判定は `core/completion-notices.mjs` の `canSteerNotice`。圧縮のターン・中断や終了に向かっているターン・途中送信を持たないバックエンドには渡さない。人の送信を優先する決まりは変えない。
- **空いたときに新しいターンで送る。** 上の条件を満たさず、依頼元が走っておらず・裏の作業が残っておらず・送信待ちも無いとき。渡せなかった通知（途中送信が受理されない）もこちらへ戻る。

依頼元が bot のスレッドの会話で、使用量の上限で別の会話に置き換えられている（`bot.supersededBy`。channels.md「スレッドの会話の置き換え」）ときは、通知はそのスレッドの今の会話へ届ける（`createAgentTasks` の `ownerOf`。届ける行の `parentSessionId` だけ差し替え、保存した記録は変えない）。
子がさらに Pleiad の子を作った場合は、その結果通知と子の回答が終わるまで待ち、最終回答を依頼元へ返す。
OS の完了通知は依頼元の会話に出す。依頼元のターン後も子が動いている間は保留し、結果の配送で始まったターンが終わるか、キャンセルなどで結果が届かないまま作業がなくなった時点で 1 回出す。走っているターンへ渡した通知は新しいターンを作らないので、その依頼元のターンの終わりに 1 回出る。子の承認・質問が人間の返事待ちになったときは、その子の会話名で OS 通知を出す。
通知は画面で「Pleiad タスクの結果を受け取って再開しました」と表示し、人間の発言と区別する。走っているターンへ渡した通知も同じ 1 行（`taskNotice`）で、人間の吹き出し・送信待ち（outbox）にはしない。
通知の文は依頼元の会話の言語（`[Pleiad タスク完了通知 / <taskId>]` / `[Pleiad task completion notice / <taskId>]`。docs/design.md「多言語対応」）。人間の発言との区別は文言ではなく、送った本文のハッシュ（セッションの記録の `taskNotices`。`core/server.mjs` の `recordTaskNotice`。新しいターンの通知も途中送信の通知も同じ）で行う。子の会話は親の会話の言語を継ぎ、ply_agents の instructions・ツールの説明・エラーも会話の言語で返す。
バックエンドのネイティブ履歴には、この通知が入力メッセージとして残る。

### まとめて届ける

同じ依頼元へ届ける `pending` が複数あるときは 1 つの通知（1 ターン、または 1 回の途中送信）にまとめる。同じ依頼元への配送は同時に 1 つだけで、その間に完了した分は次の配送でまとめる。別の依頼元の通知は混ぜない。
1 件のときの文は今までどおり。2 件以上は `[Pleiad タスク完了通知 / N 件]` の見出し（`agent:delegation.noticeBatch`）の後に、`--- <taskId> ---` から始まる節（`agent:delegation.noticeSection`。実行先・状態・依頼・結果・拒否など、1 件の文と同じ中身）を完了の早い順に並べ、最後に「元の依頼に必要な作業を続けてください。」を 1 度だけ置く。結果は 1 件 16000 字までで、まとめたときは全体で 16000 字ほどに分け（1 件あたり 2000 字を下限）、切った分は `ply_task_status` の `offset` で読める。子の報告後に Pleiad が止めた裏の作業と、実行前に拒否されたコマンドの段落は、各節の中に入る。

### 受け取り済みの通知は送らない

依頼元が `ply_task_status` / `ply_task_wait` で終了状態（`completed` / `failed`）と結果を受け取ったら、通知を `read` にして送らない（まだ届けていない出来事 `events` も戻り値に載せ、`read` で消す）。走っている子・取り消し中の子（と取り消された子）では、戻り値に載せた出来事を消さないので、後の通知に同じ出来事がもう一度載る。結果が長く `nextOffset` が残っていても、受け取った時点で配達済み。
`ply_task_list` は結果を返さないので対象にしない。実行中の `status` も対象にしない。終わった直後で通知がまだ始まっていない（`none`）ときに受け取っても `read` にし、直後の `run.notice` が `pending` に戻さない。`delivering` 以降（送っている最中・送り終えた・不明・止めた）は変えない。`ply_task_send` は `none` に戻し、次に走る回の結果は通知する（走っている回に途中送信で渡した指示は、その回の結果が新しい指示も反映するので、通知はその回の完了で 1 回）。依頼元が `ply_task_wait` でそのタスクを待っている間は、終わっても通知を送らない（結果は待ちの戻り値で渡る。走っているターンへ同じ結果を重ねないため）。

### 状態と待つ条件

通知の状態は `none` → `pending`（届ける結果がある）→ `delivering`（送っている）→ `sent` / `unknown`（受領が不明）。止めた側の分からない取り消しは `suppressed`。依頼元が結果を先に受け取ったものは `read`。

| 状態 | いつ | 次 |
|---|---|---|
| `none` | 実行中・追加指示の受け付け直後 | 終わって `pending` / `suppressed`（止めた）/ `read`（受け取り済み） |
| `pending` | 届ける結果がある。親が受け取れない間はここで待つ | 送る直前に `delivering`。受け取り済みなら `read` |
| `delivering` | 送っている（保存してから渡す） | 親の会話が受け取った時点で `sent`（保存する。ターンの終わりは待たない）。受け取られない（`requeue`）ならメモリだけ `pending` へ。例外や再起動の後は依頼元の受領記録と照合する |
| `sent` | 親が受け取った | 走っているターンへ渡した分が、読まれないままターンが死んだら `pending`（`renotify`。同じ回のものだけ） |
| `unknown` | 依頼元の記録と照合しても受領を確認できない | 自動では再送しない。依頼元の会話の次のターンに、`ply_task_status` で結果を読む入口を添える |
| `suppressed` | 止めた側の分からない取り消し（`by` の無い取り消し。ホストの便りの口など）とホストに任せた子だけ。`ply_task_cancel`・人の取り消し・依頼元の会話の中断で止まった子は `suppressed` にせず、終了通知を作る（[ADR 0355](adr/0355-delegated-child-wake-notifies.md) §7）。依頼元の会話を人が中断したとき（と人の中断のままの間）は `pending` のまま、依頼元の次のターンの始めに渡す（`ownerStop`・`ownerStopped`・`takeHeld`）。上限・ログイン切れ・再起動など人の中断でない止まり方の依頼元は、子が終われば起こす（上限がまだ効いていれば、そのターンも上限で止まり、知らせは依頼元の履歴に残る）。走る回の無いまま（積まれて、まだ走り出していないまま）止めた子は、前の回の上限（`limit`）を外して「止めた」通知にする。`by` のある取り消しは `abortSessions` の「止めたもの」（「完了通知も届きません」）に残さない | — |
| `read` | 依頼元が結果を受け取った | `ply_task_send` で `none` |

親が受け取れない間は `pending` のまま何も書かない。「受け取れる」は、新しいターンを受けられる（`ready`。上の 2 つ目の条件）か、走っているターンへ渡せる（`steerable`。1 つ目）のどちらか。無音・コマンド・裏作業の通知は前者だけを使う（[ADR 0048](adr/0048-delegation-silence-notice.md)、[ADR 0170](adr/0170-delegation-background-notify-not-stop.md)）。
裏の作業に数えるのは終わりを待つものだけ（画面の衛星と同じ基準。`core/server.mjs` の `awaitedBackground`）。Codex のバックグラウンド端末（`kind: terminal`。dev サーバーなど）は数えない。以前は端末のある親には通知が届かなかった（2026-09-27）。裏の作業が残っているだけで依頼元のターンが走っていないときは、今までどおり保留する。
送る直前に `delivering` を保存し、保存できなければ送らない（同じ依頼元の分は 1 回の保存）。同時に保存する配送 ID で、依頼元の会話に保存した配送開始・受領の記録と照合する。配送前に落ちたものは `pending` に戻す。受領済みなら `sent` に戻し、受領を確定できなければ `unknown` にして結果への入口を残す。
`deliver` が `requeue` を返したら（受け取る直前に親が動き出した・走っているターンが途中送信を受理しなかった）、メモリだけ `pending` に戻し、ファイルは `delivering` のまま書かない。
次に送るとき、ファイルがすでに `delivering` なら書き直さない。以前は親が忙しい間、500ms ごとにファイル全体を 2 回ずつ書き直していた（2026-09-27）。
新しいターンで届けるとき（完了・無音・コマンド・裏の作業の通知。設定の承認の結果も同じ）は、`deliver` に渡す `{ accepted }` を、ターンが通知のプロンプトを受け取った時点（`ctx.onPromptDelivered`）で呼ぶ。
`accepted()` は先に `sent` を保存し、その会話を引き継ぎが待つ集合（`settling`・`settlingSessions()`）から外す。以後の `deliver` の結果（`ok`・`requeue`・例外）では状態を書き換えず、送り直さない。
配送の応答はターン終了まで保持しない。更新時に配送処理を待つ仕組みもなく、再起動後の配達状態は DB に記録した結果から復元する。受領の記録はタスクの `sent` より先に保存する。以前の版で配送 ID が保存されていない通知は、受領を確定できない場合として扱う。


走っているターンへ渡す道（`core/server.mjs` の `steerNotice`）は、outbox を通さず、item id `task-notice-<uuid>` で `control.steer` を呼ぶ。本文のハッシュを先に記録する。`true` は `sent`、`false` は `requeue`、例外は `unknown`。「渡った」合図を後から出すバックエンド（`steerConfirms`）では、合図（`userMessage.delivered`）で通知の 1 行を出し、捨てられた（`userMessage.dropped`）か、合図が来ないままターンが終わったら、`pending` に戻して送り直す（人間の発言と違い、通知は送り直してよい）。合図の無いバックエンドでは受理した時点で 1 行を出す。

子で実行前に拒否されたコマンドがあれば、通知の本文の最後（「元の依頼に必要な作業を続けてください。」の前）に 1 段落足す（`agent:delegation.noticeRejections`）。
件数と、先頭 3 件の `command`（伏せて切ったもの）と `reason` だけを並べ、全件は `ply_task_status` の `rejections` で読むよう案内する。拒否が無ければ何も足さない。

完了通知には、振り分けの行の後に「これまでの出来事（起きた順）」（`agent:delegation.noticeEvents`）と、届ける時点の子の状態の行を置く（[ADR 0355](adr/0355-delegated-child-wake-notifies.md) §7）。
出来事はタスクの行の `events`（DB に保存。50 件まで、超えた数は `eventsDropped`）で、子の回が終わるたびに終わり方・止めた人（人／依頼元の取り消し／依頼元の会話の中断）・きっかけ・返答を 1 つ、人が子の会話へ直接送った指示が渡るたびに中身（伏せて 300 字まで）と添付の数を 1 つ積む。
届けるときは、まだ届けていない出来事を全部載せて 1 通にし、届いた分だけ消す。依頼元を起こすのは回の終わりだけで、人の指示だけでは起こさない（次の回の終わりの通知に載る）。
同じ返答は 1 か所にだけ書く（`core/task-notice-events.mjs`）。子が止まっていれば最後の回の返答・エラーは「結果」「エラー」の段落に、前の回の返答は出来事の行に書く。最後の回が結果を書かずに止まった（積まれただけ・取り直しの途中で止めた・例外で失敗した）ときは、その段落を出さない（行の `result` は前の回の結果のままで、`ply_task_status` の `offset` と取り直しの復元に使うので消さない）。子が動いていれば段落を出さず、終わった回の返答は行にだけ書く（300 字まで）。
人の発言は、子に**渡った**時に子の会話の sidecar の台帳（`deliveries`）に載せ、載った時だけ出来事を積み、タスクの行の `humanInstructions`（累計。画面と試験が使い、知らせの文には載せない）を 1 つ増やす。受け付けただけで取り消した送信待ちと、同じ `messageId` の送り直しは積まない。親の AI の `ply_task_send`・「戻す」の続き・「再開」は人の指示ではない（台帳には `by: ai` / `handoff` / `resume` で載り、名札の見分けに使う）。

止まった子が外から起きたとき（[ADR 0355](adr/0355-delegated-child-wake-notifies.md)）は、誰が起こしたかに関係なく、タスクを running → completed と動かし、最新の返答を結果にして依頼元へ知らせる。
入口は、人が子へ直接送る（`byHuman`）・Chrome を「戻す」の続き（`continueAfterHandoff`。`byHandoff`）・「再開」（`resumeWritableSession`。`byResume`）・別の会話からの送信（`sessions.send`）・送信予定。
どれも送信待ち（outbox）の `start` から `agentTasks.external` に渡り、ターンが受け付けられた直後に行を `running` にする（片付いた作業場所はターンの前に作り直す。作り直せなければターンを走らせず、発言は送信待ちに理由付きの「送れなかった」で残る。タスクの行は変えず、依頼元へも知らせない。[ADR 0360](adr/0360-delegated-worktree-settle-once.md) §3）。
タスクの回が走っていればその回に合流し、回は合流したターンと送信待ちの次のターンが終わるまで締めない（`closeRun`）。1 回止まったら 1 回知らせる。
きっかけは、出来事の一覧のその回の行に「（きっかけ：依頼元の追加の指示／人の指示／Chrome を戻した続き／再開／別の会話からの送信）」（`agent:delegation.eventCause`）として書く。最初の回には付けない。
Chrome を戻した続きは、子の会話の名札を「Chrome を戻した続き」（`sentByHandoff`）に、「再開」の文は「再開」（`byResume` → `sentByResume`。`ui:dialog.work.resumeContinue`）にし、どちらも人の指示には数えない。ホストに任せた子（根）は対象外。試験は `tests/unit/server-task-wake.mjs`・`tests/unit/server-chrome-handoff-wake.mjs`・`tests/unit/server-worktree.mjs`・`tests/unit/agent-tasks-end-notice.mjs`・`tests/unit/task-notice-events.mjs`。

## 追加指示の配送

決定は [ADR 0065](adr/0065-steer-task-instructions.md)（[ADR 0044](adr/0044-task-instruction-delivery.md) の配送の規則を、走っている子のターンにも広げる）。

`ply_task_send` は指示を `queued` で受け付けた（保存できなければ断る）後、次の条件がそろえば待たずに**子の走っているターンへ途中送信**する。

- タスクが `running` で、子が委譲の実行中のターンとして走っている。
- 子が `control.steer` を持ち、追加指示用の `childTarget` の条件を満たす。圧縮中・中断や終了に向かっているターン・途中送信を持たないバックエンド・子の会話に人の送信待ちがあるときは渡さない。設定変更と同時の指示は、新設定のターンを待つ。
- 前の途中送信の配送確認を待たず、後続も送る。待機分が複数あれば、元の順序を保ち、空行で区切って1回の途中送信で渡す。起動準備中などで送れなかった指示は、子が受信可能になった時点で現在のターンへ送る。

渡す道は完了通知の `steerNotice` と同じ形（`core/server.mjs` の `steerInstruction`）。outbox は通さず、item id `task-send-<先頭の指示 ID>`（まとめた全指示の ID と照合する） で `control.steer` を呼ぶ。子の会話の中の位置は受け付けた時点で確定する: 保存できた直後に `taskInstruction` イベントを流し、画面はその出来事の位置に指示の行を置く（送信中・待機中・届かなかった分も同じ行で状態だけが変わる）。履歴にはバックエンドの記録が入る。

`steerInstruction` より先に `childTarget`（完了通知の `canSteerNotice` とは別の判定）が今のターンへ渡せるかを決める。人の発言の送信待ち（outbox に未配送がある）や圧縮のターンのあいだは追い越さず待つが、それは「次のターンへ」ではなく同じターンでの再試行（`wait`。準備が整った・送信待ちが消えたときにまた試す）で、明示的に受けられないときだけ次のターンへ回す（`requeue`）。`nextSettings` の予約は「設定と同じ呼び出しで積まれた指示」だけを替えた後のターンへ送るために待ち、関係ない指示は止めない（`instruction.nextTurn`）。

| `steer` の返り | 指示の状態 | 意味 |
|---|---|---|
| true、合図の無いバックエンド | `delivered` | 受理した時点で渡ったものとして扱う。新しいターンは走らない |
| true、`steerConfirms`（Claude・Codex・OpenCode・Devin・Grok） | `sending` | 受理しただけ。`userMessage.delivered` で `delivered`（合図にはネイティブ履歴の発言の id（`nativeId`）が付くので、届いた履歴行と ID で照合する） |
| false / 今のターンが一時的に受けられない（送信待ちの発言・圧縮中・設定の予約が残る替え先のターン宛の指示） | `queued` | 一時的な未受信。次のターンを待たず、子が受信可能になった時点（入力が開いた合図・次の `ply_task_send`）で同じターンへ再送を試す。スケジューラー（500 ms ごと）からの再送は、受理されないたびに間を 500 ms から倍にして 15 秒まで延ばす（`steerWaits`。受けない子へ 500 ms ごとに送り直し、そのたびに台帳を書いて一覧の変化を知らせていた）。受理されずに戻るだけの往復では一覧の変化を知らせない |
| false（このターンでは受けられない） | `queued` | 待機のまま次のターンで送る |
| throw | `dropped` | 結果不明。自動で送り直さない（届いているかもしれない）。`ply_task_send` の返り値に `warning`（`agent:tasks.steerUnknown`。送り直さず `ply_task_status` と子の結果で確かめる）を添える |

途中送信で渡した `sending`（合図待ち）の指示は、`userMessage.dropped` が来たか、合図が来ないまま子のターンが終わったら（`endTurn` が結果の確定より先に片付ける）`queued` に戻し、次のターンで送る。指示の ID で照合するので、渡った後に遅れて来た捨てられた合図では戻さず、二重に送らない。人の発言と違い親からの指示なので、送り直してよい。戻した後に子の回が失敗・停止で終わったときは、待機の指示と同じく `dropped` になる。止めたタスク（`cancelled`）へ戻すときも生き返らせず `dropped`。

走っている回に途中送信で渡した指示は、その回の結果が新しい指示への返答も含む（結果にするのは回の最後の返答。「子の結果」）。途中送信を受けられない場合も、待機分をまとめて次のターンへ送り、その回の結果が指示の結果になる。再起動で元のターンを引き継いだ場合、合図待ちの `sending` も引き継ぐ。引き継げず停止が確認できた場合は `delivered` に残し、走らせ直さない。
ターン開始の入力にした指示も `sending` にするが、バックエンドがそのターンのプロンプトを受け取った時点（`onPromptDelivered`。新しいターンは `execute` の `onAccepted`、付け直したターンは札の合図）で `delivered` にする。ターンの終わりまで `sending` のままにはしない。

受付時には直前の発言・ツール呼び出し・追加指示の ID を `anchor` として指示に保存する。履歴の時刻が欠けていても、その位置へ戻し、必要ならツールのまとまりを分けて指示を挿入する。古い記録や圧縮で参照先が消えた場合は、受付時刻を使う。配送済みで履歴との ID 対応がない記録は、重複を作らずネイティブ履歴の発言を表示する。

Grok は対応する CLI の `_x.ai/interject` で実行を中断せずに指示を送り、セッションの通知を受けた時点で配送を確認する。拡張が未実装の CLI では従来の `session/prompt` に戻す。確認できないまま終わった入力は結果不明として残し、自動で再送しない。
Grok は途中送信を、会話の読み直し（`session/load` の再生）でだけ `The user sent a message while you were working:` で始まる定型の包み（`<user_query>` の中が本文）に入れて返し、続けて送った分は 1 つの発言にまとめて返す（実測 1.0.62）。`core/backends/grok-normalize.mjs` は再生の発言の末尾に続く包みを外し、中身ごとに別の user の発言へ分ける（走っている間の記録の行と一致させ、読み直しで同じ指示が 2 回出ないようにする）。直す前に読み直して記録に入ってしまった包みの行は、記録の行を消さない合わせ方なので残る。
Codex の履歴（`thread/read`）は、ツールの後に書いた本文を同じ発言に畳む。畳んだ発言には `textAfterTools` を付け、ツールの錨の指示はそのツールと後の本文の間に置く（付けないと、読み直したときに指示が後の本文の後ろへずれる）。

### Antigravity の途中送信

Antigravity は、旧い口（agy 1.4.4 の `--output-format stream-json`）では走っているターンへ入力を足せなかった。標準入力の 2 行目は今のターンが終わった後の別のターンになり、途中の割り込みの口も無かった（実測 2026-10-21）。
2026-11 に ACP（`agy acp`）へ替えて、走っているターンへ `session/prompt` を重ねる途中送信を持った（`core/backends/acp-steer.mjs`。能力の印 `steer` を true にし、`control.steer`・`control.steerConfirms` を持たせる。[ADR 0365](adr/0365-antigravity-on-acp.md)）。
受理は書き込みが断られなかったことで、「渡った」の合図は `session/prompt` の決着で出す。agy が重ねた入力を今のターンへ折り込むのか、待ち行列に積んで次のターンとして走らせるのかは、実物の agy ではまだ測っていない（身代わり `tests/lib/fake-agy.mjs` の ACP モードでは段取りを確かめた）。
いまは途中送信できないエージェントは無い。圧縮のターン・人の送信待ちなど、途中で渡せないときの扱い（`queued` で次のターンへ）は、ほかのエージェントと同じ。

## 子の結果

結果にするのは、子の会話のこの回（最後の user の発言より後）の assistant の返答のうち、最後のもの（`core/agent-tasks.mjs` の `finalReply`）。
ただし、バックエンドが `stopHookFollowUp` の印を付けた返答は飛ばす。飛ばすと何も残らないときは、今までどおり最後の返答。

印は、Stop フックに止められて（exit 2・`decision: block`）main が続けた分のうち、**中身の仕事をしていない**ものに付く。何を続きとみなし、何を中身の仕事とするかは文面ではなくバックエンドが決める（docs/multi-backend.md §2.3 の `NormalizedMessage`）。

- **Claude**（`claude-normalize.mjs` の `stopHookFollowUps`）: transcript の `stop_hook_summary` の行で `hookErrors` があり `preventedContinuation` でないものを「止めた」とし、その後の assistant 行を続きとする。続きは次の人の発言・途中送信・裏の作業の完了通知で切れる。続きで呼んだツールが全部「調べるだけ」（ToolSearch・Skill・Read・Grep・Glob・LS・TodoWrite・WebSearch・WebFetch・MCP のリソースの読み出し・`ply_context` の load_skill / instructions_for_path など）なら、続きの返答に印を付ける。Edit・Write・Bash・PowerShell・ほかの MCP・サブエージェントを 1 回でも呼んだ続きは中身の仕事として扱い、印を付けない（Bash は読むだけのこともあるが、変えたかを見分けられないので仕事をした側に倒す。倒れた先は今までどおりの「最後の返答」）。
- **Codex・Antigravity**: 印を付けない。結果は最後の返答。

理由: 2026-09-27、Claude の子が報告を書いた後に、ナレッジの棚卸しを促す Stop フックで ToolSearch と load_skill を呼んで「ナレッジ化対象なし」と書いて終わり、その一言が依頼元への結果になって報告が届かなかった。フックの出力は isMeta の user として transcript にだけ残り、会話の記録からは続きだと分からない。本文で見分けると、フックの文面や子の言い回しが変わるたびに外れる。続きで直して報告し直した（フックが不備を指摘する型）なら、そちらが本当の結果なので選ぶ。
子の会話そのもの（画面）には続きの返答も残る。

### 履歴が一時的に読めないとき

子のターンの後には、履歴を 2 回読む。ターンの後の取り込み（`core/conversations.mjs` の `runOnce`。ネイティブの履歴を会話の記録へ入れる）と、結果の読み出し（`core/server.mjs` の `execute` の `lastReply`）。
どちらも、一時的な SQLite のエラー（I/O エラー・ロック中。`core/history-retry.mjs` の `transientStorageError`）なら 0.5・1・2 秒の間を空けて 3 回まで読み直す。それ以外のエラーはこれまでどおり投げる。

- 取り込みが読み直しても読めなければ、この回の取り込みは見送り、ターンは失敗にしない（次に会話を読むときに `getMessages` が取り込む）。
- 結果の読み出しが読み直しても読めなければ、タスクは失敗にせず `completed` にする。結果は実行中に流れてきた最後の返答（`text.delta` を `text.end` で区切った最後の分）で、`error` に注意書き（`agent:delegation.historyUnreadable`。元のエラーを含む）を載せる。完了通知にも載る。
- Codex のターン用の app-server（Pleiad が担当する会話。ターンごとに起こす）は、止めたプロセスが終わるまで待ってからターンを返す（`CodexRpc.stop()` の返り。上限 3 秒）。返った直後に共有の app-server が同じ履歴の DB を読むため。

Codex の履歴が大きすぎて読めない・30 秒で応答が無い（`core/history-retry.mjs` の `historyGaveUp`。code が `LINE_OVERFLOW`・`RPC_TIMEOUT`。docs/multi-backend.md「Codex の履歴の読み出し」）ときも、読み直さずに上と同じく扱う。注意書きは `agent:delegation.historyNotLoaded`（「一時的な」を言わない）。

理由: 2026-09-27〜10-05 に、作業と報告を終えた Codex の子が 5 件、取り込みの `codex -32603: … (code: 1546) disk I/O error`（SQLITE_IOERR_TRUNCATE）で `failed` になった。履歴の DB は壊れておらず、少し後に読み直すと読める。止めたばかりのターン用の app-server（またはウイルス対策ソフト）と、WAL の切り詰めがぶつかったとみられる（openai/codex #49605 も Windows で同じ形）。

## 子に残った裏の作業

子の結果は、子のターンが終わり、子が待つ裏の作業と子が作った Pleiad タスクが片付いてから確定する（`execute`）。**Pleiad は子の裏の作業を時間で止めない。** main がまだ結果を待っているコマンドは 5 分で知らせ（[ADR 0048](adr/0048-delegation-silence-notice.md)）、main が返答を終えた後の裏の作業は、依頼元へ知らせながら終わるのを待つ（[ADR 0170](adr/0170-delegation-background-notify-not-stop.md)）。止めるのは依頼元（`ply_task_cancel`）か人（子の会話のダイアログの入力欄の中断ボタン）。

- **Claude**: main が返答を終えても、裏のタスクが生きている間はターンを保持する（`phase: waiting`）。委譲の子では、待ち始めた時刻（`taskExecutions` の `waitingSince`。main が再開したら消し、再び `waiting` に入った時刻から数え直す）を元に、依頼元へ裏作業通知を送る（`core/agent-tasks.mjs` の `notifyBackground`）。
  - 最初は待ち始めて 1 分後（`agent:delegation.backgroundNotice`）。待っている裏の作業の見出し（サブエージェントも含む）、子のここまでの返答（4000 字で切る）、タスクは実行中のままで終われば完了通知で届けること、止め方（`ply_task_cancel`・子の会話の入力欄の中断ボタン）を書く。
  - まだ走っていれば `AGENT_HOST_TASK_BACKGROUND_MINUTES`（既定 30 分。`0` で送らない）ごとに送り直す（`backgroundStillNotice`。返答は添えない）。
  - 待っている間は、無音の通知とコマンドの 5 分の通知を送らない（同じ待ちを重ねて知らせない）。
  - 送る前に、送った回数と時刻をタスクの行（`backgroundNotice`）に保存する。待ち始めた時刻は札（turn card の `delegation`）に載るので、無停止の更新の後も最初からやり直さない。ホストに任せたタスクの依頼元（リモート）には送らない。
  - `ply_task_status` / `ply_task_list` のタスクには `backgroundWaiting`（`{ minutes, tasks }`）が載り、`silenceMinutes` は null になる。
  - 裏のシェルの出力ファイルが分かる作業（Claude の `local_bash`）は、`tasks` の行に `output`（`{ bytes, quietMinutes }`）が載り、通知の見出しにも「出力 N バイト。最後に伸びてから M 分」と添える。大きさと mtime は知らせるたびにファイルから読む（`core/server.mjs` の `backgroundOutput`）。出力の置き場は SDK の task 系のメッセージに無いので、シェルのツールの結果の本文（`Output is being written to: <パス>.output`）から拾う（`core/backends/claude-background.mjs`）。出力が伸びないまま待っている作業は、終わらないか、出力の口を握られて戻れなくなっている（Windows の agent-browser のデーモン。[ADR 0285](adr/0285-prestart-agent-browser-daemon.md)）。止めるかは今までどおり依頼元が決める。ホストに任せたタスクは、端末へ送る telemetry の `background.tasks` にも同じ `output` が載る。ファイルの場所はどちらの依頼元へも渡さない。
  - 裏の作業が終わると CLI が main を再開させ、ターンが終わる。結果は今までどおり最後の返答で、完了通知で届く。
- **Codex**: 端末はターンの外に残り、終わっても main は再開しない。子の結果と完了通知は端末を待たない。端末はターンの終わりに `background` になり、Codex が挙げている間は子の完了後も `activeCommands` に残る（長いコマンドの通知は送らない）。子の完了後も `ply_task_cancel` で、台帳とバックグラウンド一覧の ID が一致する端末を明示的に止められる。
- **Antigravity**: バックグラウンド移行の情報がなくても、`run_command` の `tool_call` から完了（`tool_call_update` の `completed`・`failed`）まで監視する。

コマンドの 5 分通知は開始から数え、裏作業通知は返答後の待機から数える。再起動時、実行中だった子タスクは従来どおり `interrupted` にし、再実行しない。

**止まった子に残ったコマンド**（[ADR 0242](adr/0242-settle-commands-of-stopped-children.md)）:

- 子の回が終わったら（`run.result`・`run.error`・取り消しで止まった回）、前景のコマンド（`running`・承認待ち）を `activeCommands` から外す。終わりの合図（`tool.result`・`task.command`）を出さないまま止まるバックエンド（Devin が上限で止まったときなど）の分が残らない。裏へ回ったもの（`background`）と生存が分からないもの（`unknown`）は残す。
- 止まった子に残った裏のコマンドは、バックエンドがまだ裏の作業として挙げている間だけ残す。見回り（500 ms ごと）が `commandAlive` に問い合わせ、挙げなくなったものを外す。server は `findBackgroundTask`（Codex の `runtime.background`・Claude のターンの `turn.info.background`・`ply_shell` の裏のジョブ）で答える。どのバックエンドも OS のプロセス ID を渡さないので、OS の上で生死は確かめない。
- 止まった子のコマンドは、長いコマンドとして知らせない。
- 子が意図して切り離した作業（`Start-Process`・`nohup`・デーモンを立てる CLI・エミュレーター・Electron・dev サーバー）は追わない。記録するのは起動したコマンドだけで、そのコマンドが終われば消える。後始末は子の仕事（子への指示 `agent:guide.commandLifetime`）。エージェントのブラウザーのデーモンだけは、子が止まったら Pleiad が止める（[ADR 0180](adr/0180-agent-browser-daemon-lifetime.md)）。
- CLI が裏の作業として挙げ続けている間（Claude の `phase: waiting`）は、[ADR 0170](adr/0170-delegation-background-notify-not-stop.md) のとおり止めずに知らせる。挙げられた作業が本当に動いているかは確かめられないので、`agent-browser open` のようにデーモンが出力を握ったまま bash が終わらない形（未確認）でも、依頼元が `ply_task_cancel` で止めるまで残る。

## 実行前に拒否されたコマンド

Codex は承認なしのモード（`full`・`yolo`）でも、Codex 自身の安全判定で一部のコマンドをプロセスを作る前に拒否する（`blocked by policy` など。削除に限らず `Stop-Process`・`Start-Process` なども）。
この拒否はアイテムにならず、通知にも `thread/read` にも出ないので、Pleiad は Codex の rollout から拾う（docs/multi-backend.md「Codex の実行前の拒否」、[ADR 0035](adr/0035-read-codex-rollout-for-rejections.md)）。
Antigravity（agy）は、組織の管理ポリシー（Gemini Enterprise の「ターミナル自動実行モード」が「要審査」など）で確認を出せずに拒否されたツールを `rejection` にする（`via: "antigravity"`・`kind: "policy"`・`command` はコマンドかファイルのパス。docs/multi-backend.md §2.8「組織の管理ポリシー」）。
委譲の子で拾ったものは、`execute` がターンの `tool.result` の `rejection` から集め、タスクの行の `rejections` に保存する。

```json
"rejections": [
  {
    "tool": "exec_command",
    "via": "code_mode",
    "command": "Remove-Item -LiteralPath 'C:\\work\\tmp\\cache.bin' -Force",
    "shell": "powershell.exe",
    "kind": "policy",
    "reason": "blocked by policy",
    "raw": "exec_command failed: CreateProcess { message: \"Rejected(…)\" }",
    "approvalRequested": false,
    "callId": "call_…",
    "turnId": "01a0…"
  }
]
```

- `via`: `code_mode`（custom tool の `exec` の中の `tools.exec_command`、またはその続きを待つ `wait`）/ `direct`（`exec_command` を直接）/ `antigravity`（agy。`shell`・`callId`・`turnId` は `null`）。
- `kind`: `policy`（ポリシーの拒否。`reason` は Codex の理由）/ `spawn`（プロセス作成の失敗。同じ形に包まれて来る）/ `other`。`command` は描かれたコマンドを `[shell, -Command, script]` に戻せれば script、戻せなければ描かれた文字列。分からなければ `null`。
- `approvalRequested`: 同じターンで同じ call id の承認を求められたか。`never` の拒否は承認を経ないので、今は `false` になる。
- 依頼元は別のエージェント・別の提供元のモデルのこともあるので、`command`・`reason`・`raw` は形で秘密を伏せてから 300 字で切る（`core/redact.mjs`。URL の userinfo とクエリの値、`Bearer …`、`sk-…`、`ghp_…`・`github_pat_…` などの既知のトークン、`password=` などの名前付きの値）。形を知らない秘密は残りうる。子の会話の画面は今までどおり伏せない。
- 1 タスク 50 件まで（超えた分は `rejectionsDropped` に数だけ）。
- 前の完了通知の後に走った回の分を足していく。`ply_task_send` を受けたとき、前の回の分をすでに依頼元へ渡していれば（通知が `delivering` / `sent` / `unknown` / `suppressed` / `read`）、次の回の分で置き換える。まだ渡していなければ（走っている・通知の前）足す。
- 拾えないもの: code mode のスクリプトが例外を握りつぶしたとき（形が崩れる）、1 つのセルで複数拒否されたときの 2 件目以降（最初の例外で止まる）、rollout を読めないとき（読めなければ黙って空）。

## 保存・画面・再起動

`AGENT_HOST_DATA/pleiad.db` の `agent_tasks`（1 タスク 1 行。[ADR 0115](adr/0115-records-in-sqlite.md)）にタスク、管理元、親会話、実行先、子会話、待機メッセージ、結果、通知状態、振り分けの記録（`routing`）、最初の `context`（やり直し用）、実行前に拒否されたコマンド（`rejections`。伏せて切ったもの）、実行中コマンド（`activeCommands`）と通知済みの印、子の報告後に Pleiad が止めた裏の作業（`stoppedBackground`）を保存する。
追加指示は各タスクの `instructions: [{ id, text, at, state }]` に受け付け順で保存する（[ADR 0044](adr/0044-task-instruction-delivery.md)）。配送の対応を確かにするため、配送に使った `deliveryId`（steer の item id・ターン開始の発言の messageId）と、合図が運んだ `nativeId`（届いた発言のネイティブ履歴の id。分かるバックエンドだけ）を足す。`nextTurn` は設定の変更と同じ呼び出しで積まれた印。`queue` は初回依頼の本文または `{ instructionId }` の FIFO。旧ファイルの文字列 `queue` は読み込み時に追加指示へ移し、初回依頼は区別する。`state` は `queued` → `sending` → `delivered`、受領前の再投入なら `queued`。`sending` は、途中送信で渡して「渡った」合図を待っている間と、ターン開始の入力にして子がプロンプトを受け取るまでの間に使う。途中送信で渡した指示は受け付け直後に `queue` から外して `sending` にし、渡れば `delivered`、渡らなければ `queued`（`queue` に元の指示順）へ戻る（「追加指示の配送」）。タスクが失敗・停止した場合や、再起動時に中断と確定した場合は、待機中の指示を `dropped` として残す。子のターンに渡した `sending` は、中断や再起動でも `delivered` とし、実行の例外では渡る前に失敗したものとして `dropped` にする。件数上限は設けない。
`ply_task_status` / `ply_task_list` は本文を含めず `pendingMessages` を保つ。`running` も待機件数と `instructionRevision` だけを含む。画面が選んだタスクの詳細を開くと `agentTaskInstructions` でそのタスクの本文を読み、指示を「追加の指示」の発言として会話の中の**受け付けた位置**に出す（`injectTaskInstructions`。走っている間は受付時の `taskInstruction` イベントが畳んだ位置の印、ターン開始の入力は `deliveryId`、届いた発言は `nativeId` で履歴行と照合して重複を省き、受付時の `anchor` または時刻に戻す。受付位置を復元できない旧記録だけ、ターン開始の入力位置を使う。どれも引けない待機中の分は受付時刻で置き、届いた分は履歴の発言が引き継ぐ。受け付け以後の発言がまだ無ければ末尾）。子へ渡る途中＝`sending` はその行に「次の区切りで AI に渡します」、待機＝`queued` は時計の印、未配送＝`dropped` は「✕ 届かずに終わった」を残す（画面は design-system.md「バックグラウンド」）。同じ本文を複数回送れるので、位置と配送の対応は指示 ID・`deliveryId`・`nativeId` で引き、発言の件数や本文の一致では重複を判定しない。ID の無い古い記録は推測で消さず、配送済みは今までどおり履歴の発言だけが出る。子の会話はメインの画面には出ない（[ADR 0318](adr/0318-child-conversations-only-in-modal.md)）。受付イベントのライブ表示も未配送の指示も、モーダルの筋で確認する。
会話メタデータの `delegation` に親とタスク ID を、`routing` にどう選ばれたかを記録する。会話の分岐を表す `parent` とは別にする。
`running`（全部の端末へ配る）の `tasks` は、終わっていないタスク（`queued`・`running`・`cancelling`）と、完了通知がまだ依頼元に届いていない（`notification` が `none`・`pending`・`delivering`）タスクだけの短い行（`agentTasks.running()`。題・状態・依頼元・子の会話・委譲先・モデル・時刻・通知・失敗の理由（500 字まで）・`pendingMessages`・`instructionRevision`・`worktree`・やり直しの元 `retryOf`）。依頼文・振り分けの記録・結果は載せない。
以前は消さない全部の記録（依頼文と振り分けの記録付き）を載せていて、実データで 1 回 3.26MB になり、中継経由のスマホで帯域を埋めていた（2026-10-03）。
委譲カードとバックグラウンドの一覧が使う過去のタスクは、画面が会話を開いたとき（つなぎ直したとき・一覧を開いたとき・作業場所が変わったときも）に `agentTasks { sessionId, tree: true }`（操作 `delegation.tasks` の `parentSessionId`・`tree`。子の会話がさらに委譲した子孫まで）でその会話の分だけを読み、`running` の行を重ねて使う（`web/task-cards.mjs`）。
`running` に新しく現れた行と、`running` から外れた行（終わって通知が届いた）は `agentTasks { taskIds }` でその行だけを読み直す。`tree`・`taskIds` で読む行は結果の本文と拒否の記録を載せない（結果は `delegation.status`）。
入力欄の上の「バックグラウンド N」（全件終了後は「バックグラウンド · 完了 M」。design-system.md「バックグラウンド」）で子の会話を読む・停止する・承認に答える。子の会話はこのモーダルが唯一の場所で、メインの画面には出さない（[ADR 0318](adr/0318-child-conversations-only-in-modal.md)）。通知・検索・ロックの待ちなどから子の id を開くと、依頼元の根の会話がメインに、子がモーダルに出る（孫も根まで辿る）。例外は、依頼元を消した子と端末の AI から任された子（根としてメインで開く）。完了後も札と、依頼元の会話の `ply_delegate` のカードの「開く」から確認できる。

保存は、書き換えたタスクの行だけを 1 つのトランザクションで書く（保存した JSON から変わった行だけ。変わっていない行は起動でも書き直さない）。書けなかったときの扱いは下のとおり。一時ファイルに書いてから置き換える保存（`core/atomic-file.mjs`）は、設定の台帳・`conversations/`・`presents/` に使う。
Windows では、別のプロセス（ウイルス対策・PowerShell の `Get-Content` など）が置き換え先を開いている間だけ rename が `EPERM` / `EBUSY` / `EACCES` になる。
この 3 つに限り、20ms から伸ばして合計 1.1 秒ほどやり直す。やり直すのは保存であり、子の実行や完了通知ではない。

それでも保存できないとき（保存障害）も、委譲の管理は閉じない。閉じるのはサーバーの終了（`close()`）だけ。
以前は 1 回の失敗で閉じ、再起動するまで全部の会話で委譲が「実行は中断されています」になっていた（2026-09-27）。

- 先へ進む前に保存が要る書き換え（新しい委譲・追加指示の受け付け、子の実行の開始、通知を送る前の `delivering`）は、失敗したらメモリを戻して進まない。
  依頼元には `ply_delegate` / `ply_task_send` のエラーとして理由を返す（`agent:tasks.storageFailed`）。障害中は、子の会話を作る前に書けるかを確かめる。
- 起きたことの記録（子の結果、送った通知、止めたこと）は取り消せないので、メモリはそのままにしてファイルを後で書き直す。
  利用者・依頼元の停止は、保存できなくても子に届く。
- 障害の間、スケジューラーは子の開始と通知の配送を止め、保存だけを間隔を空けて（500ms から倍にして最大 15 秒）やり直す。書けたら次のタイマーから再開する。
- `ply_task_list` / `ply_task_status` / `ply_task_wait` はメモリの状態を返し、障害中は `storageFault`（理由の文・`code`・`since`）を添える。所有権の制限は変わらない。
- 元の例外は errno・操作・タスク ID・時刻だけを stderr と `AGENT_HOST_DATA/agent-tasks-errors.log`（64KB を超えたら新しい半分を残す）に書く。パス・依頼文・結果・秘密は書かない。デスクトップ版はサーバーの stderr をファイルに残さないため。

再起動時は保持役に残ったターンを委譲タスクと照合し、引き継げる場合は同じタスクで結果を追う。引き継げなかった子が残っている場合は `stopUnconfirmed`（停止未確認）にし、依頼元へ伝える。子が終了したことを確認できるまで、`ply_task_send` は新しい指示を保存せず、復旧方法を返す。終了を確認してから送った指示は次のターンへ渡す。
サーバーの正常終了（`close()`。更新の適用でアプリを閉じるときなど）で走っていた子は、終了の abort を `cancelled` として書かない。
実行中のタスクはその状態で保存し、完了通知を作らず、次のターンを始めない。再起動時に保持役に残っていない実行中のタスクは `interrupted` になる。会話・CLI からのデスクトップの更新・再起動、または設定画面からの更新の適用を受け付けて停止した場合、待機中（`queued`）のタスクは依頼と追加指示を保ち、起動後に再び実行対象にする。使用枠の解除待ちも解除時刻まで続く。通常終了やクラッシュの後、または該当する受付記録を確認できないときは、待機中のタスクも中断したものとして依頼元に知らせる。更新・再起動のロック中は待機中のタスクの開始を止める。ターンの準備中や結果を確定中で、引き継げるターンがない子が居る場合は、ロックを取る前に理由を返す。
閉じる前に始まった保存・通知は、閉じた後も書き終えるまで続く。`close()` が返す Promise は、それらが書き終えると解ける。データ置き場を消す前（テストの後片付け）は、これを待つ（2026-10-03）。
利用者・依頼元の取り消し（`ply_task_cancel`・会話の中断）は先に `cancelling` にするので、これまでどおり `cancelled` を書く。
アプリを明示的に終了するときは、保持役の Codex の子に停止を求める。プロセスの終了を確認できたタスクは取り消し済み、待機の期限までに確認できなかったタスクは停止未確認として伝える。通知の途中で再起動した場合の扱いは「状態と待つ条件」を参照。
更新・終了の稼働判定には Pleiad タスクも含める。

## 検証

端末の AI からの委譲（`host`）は `tests/unit/remote-agent.mjs`（ホストの `/agent` の口）と `tests/unit/remote-agent-e2e.mjs`（端末のローカルのサーバー → main の橋 → 中継 → ホスト）で確かめる（remote.md §10）。
`npm test` でタスクの管理と SDK MCP クライアント接続、fake を使ったサーバー全体の委譲・継続・停止と、承認の中継・`waiting` を検証する。
完了通知は `tests/unit/agent-tasks-notice.mjs`（受け取り済み `read` は送らない・`ply_task_wait` の間は途中送信しない・同じ親の分を 1 回の配送にまとめる・`steerable` の途中送信で `sent`・受理されない/不明/捨てられた場合の状態・`canSteerNotice` の条件）と `tests/unit/server-delegation-notice.mjs`（fake の `bg` 台本で、依頼元のターンの中へ届く・人間の発言にしない・`ply_task_wait` の後は届かない・途中送信を止めている間に溜まった 2 件が 1 通・`steerConfirms` の合図と受理されない場合）。
追加指示の途中送信は `tests/unit/agent-tasks-steer.mjs`（受理・合図待ち・合図が先に来る・捨てられた・合図なしでターンが終わった・受理されない・一時的な未受信の再送の間隔・結果不明・渡せない・順序・合図待ちの間の次の指示・止めた後・再起動。管理側だけを身代わりで）と `tests/unit/server-delegation-steer.mjs`（fake の `bg` 台本で、同じターンに入り新しいターンを走らせない・`DECLINE_STEER`/`THROW_STEER`/次ターンの設定の予約で待機か未配送・`steerConfirms` の送信中と `DROP_STEER`/`SILENT_STEER` が次のターンで 1 回だけ）。
保存障害は `tests/unit/agent-tasks-storage.mjs`（rename に EPERM を差し込む。回復・閉じない・障害中の読み取りと断り・requeue を書かない・再起動後の送り直し）。
実行前の拒否は `tests/unit/codex-rejections.mjs`（rollout の解析・読む範囲・伏せ方）と `tests/unit/server-codex-rejections.mjs`（身代わりの Codex が rollout に拒否を書き、会話・`ply_task_status`・完了通知・`ply_task_send` の次の回まで）。
止まった子に残ったコマンドは `tests/unit/agent-tasks-command-settle.mjs`（上限の `failed`・例外・取り消しの後に `activeCommands` が空で通知が出ない・返答の後の裏の作業はバックエンドが挙げている間だけ残る・止まった後の終わりの合図）と `tests/unit/task-command-notice.mjs`（Codex の端末は子の完了後も残るが知らせない）。
子に残った裏の作業と子の結果は `tests/unit/server-delegation-background.mjs`（fake の台本 `bg-shell` / `active-shell` / `bg` / `term` / `hook-follow` で、報告後のコマンドを上限まで待って止める・台帳を閉じて完了通知に載せる・結果に止める前の報告を残す・返答前とユーザーの会話では止めない・サブエージェントは止めない・端末は子でも親でも待たない・Stop フックの続きの一言を結果にしない）と `tests/unit/delegation-result.mjs`（2026-09-27 の transcript と同じ行の形で、続きの印・中身の仕事をした続き・区切り・結果の選び方）と `tests/unit/claude-turn-end.mjs`（SDK の身代わりで、Stop フックの続きではターンが終わり、裏へ回ったまま終わらないコマンドがあると終わらず、`stopTask` で終わる）。
履歴が一時的に読めないときは `tests/unit/history-retry.mjs`（見分け・0.5・1・2 秒の読み直し・一時的でないエラーはすぐ投げる・`CodexRpc.stop()` がプロセスの終わりを待つ）と `tests/unit/server-delegation-history-retry.mjs`（fake の台本 `history-ioerr <回数>` で、読み直して読める・取り込みを見送っても結果は読める・読めないままなら流れた返答で注意書き付きの `completed`）。
振り分けは `tests/unit/delegation-routing.mjs`（規則・段・使用量・アカウント。自動選択のモデルは偽の fetch）と `tests/unit/server-delegation-routing.mjs`（偽の判定モデルと偽の agy でサーバー全体。別の候補でやり直す・承認モードの確かめ・動いている元のタスク・完了通知の一行も）、画面の文と並びは `tests/unit/delegation-routing-view.mjs`。テストのサーバーは使用量を定期的に取らず（`AGENT_HOST_ROUTING_USAGE=off`）、自動選択のモデルの送り先を手元に向ける（`AGENT_HOST_OPENROUTER_API`。本物へは送らない）。
子の設定を替えるのは `tests/unit/server-delegation-settings.mjs`（fake・身代わりの Codex と agy で、走っている子のモデル・思考の強さ、message なしと一緒、無いモデル・選べない思考の強さ、走っていない子のエージェントの切り替えと引き継ぎ、親より緩くなる切り替えの承認、他人のタスク、変更の記録）。
`npm run test:e2e -- agent-delegation` は実サービスを呼び、Claude → Codex、Codex → Claude と結果通知による再開を確認する。
単独確認には `E2E_DELEGATION_PARENT=codex` などを使える。

## モデル一覧の取得元と事前検査

モデルの実行可否は CLI/API が決める。一覧は選択肢の表示と段の説明のために使う（ADR 0343）。

| backend | 一覧の取得と取り直し |
|---|---|
| Claude | アカウント・作業場所ごとの SDK probe を新しく起こす。通常は 30 分、明示の refresh は TTL を無視するが成功直後・失敗後の 60 秒は待つ。CLI の更新でも控えを捨てる |
| Codex | app-server の model/list を全ページ読む。通常は 5 分の控え。refresh は取得専用の app-server を新しく起こし、取得後に閉じる。共有プロセスと走っている会話には触れない。refresh が同時に来たら取得中の Promise を共有する。失敗時は前の一覧を返し、TTL 内でも次の呼び出しで取得専用のプロセスから再試行する |
| Antigravity | agy models。ログイン済みと確認した間、期限切れは裏で取り直し、refresh は取得を待つ。失敗時は前の一覧を保つ |
| OpenCode | サーバーの /config/providers。共有サーバーの回答は 60 秒覚え、専用サーバーでは毎回聞く。認証変更時はサーバーを閉じる。refresh によるプロセス再起動は行わない |
| Grok | 新しい ACP 接続の initialize の一覧。通常は 5 分、refresh で新しい接続から取り直す |
| Devin | 一覧用の ACP の会話（`session/new`）の `model` の選択肢の値そのまま（名前を読み替えない）。強さは裏でモデルを選び替えて `thought_level` の選択肢を読む（`speed` は扱わない）。強さは CLI の版ごとに覚え、版が変われば読み直す。一覧と強さを読んだ会話は閉じたら置き場ごと消す。通常は 5 分、refresh で取り直し、失敗は覚えず次回に再試行する（[ADR 0356](adr/0356-devin-models-from-acp-options.md)） |

固定の委譲と ply_task_send は未掲載のモデル名と明示した思考の強さを通す。既知のモデルで非対応の段、互換の接続先の機能、モデル名の形、backend の有効性、権限・タスクの所有者・状態、アカウントの登録・トークンは検査する（満杯と分かった使用枠では断らない。ADR 0352）。これらは未掲載による拒否ではなく、指定どおりの強さ・実行先・操作権限を守る検査である。

host への新規委譲は受け側でも同じ規則。リモートの ply_task_send の設定変更は settingsUnsupported のまま（ホスト間に設定の予約・承認・失敗時の復元を届ける契約が無いため）。段の候補の保存とアカウント選択は一覧で候補を消さず、未掲載の注意だけを出す。Devin の過去の ACP の一覧による任せ直し候補の除外も行わない。通常の画面で選ぶときの検査と、モデルを省いた場合の既定の解決は維持する。
