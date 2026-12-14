// core/・desktop/・bin/ がデータ置き場（や、その外のファイル）を書く・置き換える箇所の許可リスト（tests/unit/data-writes.mjs が突き合わせる）。
//
// 決まり: 記録の件数や会話の長さとともに大きくなる単一ファイルを、データ置き場に作らない。
// 件数で増える記録は DB（pleiad.db）の行にする。JSON ファイルは上限の決まったものだけで、上限と理由をここに書く。
// 新しく書く箇所を足したら、ここへ 1 件足す（file・sites・targets）。足せないなら、行にする。
//
//   file     core/・desktop/・bin/ の相対パス
//   sites    そのファイルにある書き込み呼び出しの数（tests/lib/data-writes-scan.mjs が数える。増減したら見直す）
//   targets  書く先ごとに:
//     name       データ置き場からの相対パス（外なら「(置き場の外)」と書く）
//     limit      大きさを決めるもの（定数名と値、または「ユーザーが数個作る」など）。空にしない
//     reason     丸ごと書いてよい理由
//     unbounded  true: 上限が決まっていない（件数・会話の長さで増える）うえに、変更のたびに丸ごと書く。既知の例外で、DB の行へ移す宿題（「影響」）。
//                増やさない。減らすときは行へ移したとき
//     appendOnly true: 追記だけで、丸ごとは書かない（1 回の更新が 1 行の追記。大きさは件数で増えるが、更新の重さは大きさに比例しない）。
//                ログ・操作の記録の置き場。件数の上限は決めない

export const DB_ONLY = ['sessions.json', 'agent-tasks.json', 'usage.json', 'conversations.json'];

export const DATA_WRITES = [
  { file: 'core/store.mjs', sites: 8, targets: [
    { name: 'prefs.json', limit: '設定。computerUse.alwaysAllowed は COMPUTER_APP_LIMIT=500。agentSitePermissions だけ上限が無い（エージェント×origin）', reason: '設定。読むのは起動時と変更時だけで、通常は数 KB', unbounded: true },
    { name: 'statuses.json', limit: '個人の会話の状態グループ（古い版と同じ平らな表）。ユーザーが数個作る', reason: '台帳。数十行以下。version・workspaces は入れない（古い版が状態の名前として読むため）' },
    { name: 'statuses.workspaces.json', limit: '組織の会話の状態グループ（{ version: 2, workspaces: { <tenant id>: 表 } }）。組織ごとにユーザーが数個作る', reason: '台帳。数十行以下。個人の表を statuses.json に残すため、組織の定義は古い版が読まない別のファイルに置く' },
    { name: 'statuses.pre-split-<時刻>.json', limit: '開発中の { version: 2, workspaces } 形の statuses.json を、個人の平らな表と組織の別ファイルへ分け直す 1 回だけ（分ける前の写し。分け終えた後は作らない・書き換えない）', reason: '移行の前の写し。元の形のまま残し、手で戻せるようにする' },
    { name: 'status-renames.json', limit: 'STATUS_RENAME_MAX=200 件・STATUS_RENAME_RETENTION_MS=90 日（書くとき・読むときに古いものを落とす）', reason: '状態グループの人の改名・削除の記録。改名の時に届かなかったホストの旧名を、画面が直すために読む。statuses.json に混ぜると古い版が「状態の名前」として読むので別のファイルにした' },
    { name: 'prefs.broken-<時刻>.json / statuses.broken-<時刻>.json / statuses.workspaces.broken-<時刻>.json', limit: 'MAX_BROKEN=5（壊れたファイルを書く前に名前を変えて残す。超えたら古い物から消す）', reason: '壊れた設定ファイルを消さずに残す（調べる・手で戻すため。context-mcp-was.json と同じ決まり）。書き換えない' },
  ] },
  { file: 'core/atomic-file.mjs', sites: 2, targets: [
    { name: '(呼び出し側の書き込み先)', limit: '呼び出し側の許可に従う（writeAtomic は共通の土台）', reason: '一時ファイルに書いてから置き換える共通の部品。自分では書き先を決めない' },
  ] },
  { file: 'core/pleiad-account.mjs', sites: 1, targets: [
    { name: 'skills/.account/<名前>.json（アカウントの層の状態）/ skills-host/.state/<名前>.json（この PC の層の状態）', limit: 'STATE_LIMIT_BYTES=256KB（超えたファイルは読まない）。名前は skills・instructions の 2 つだけ', reason: 'Pleiad の Skills と指示の、アカウントの層とこの PC の層の選び（入れる・渡す場所・指示の項目）。ユーザーが数十個作る程度で、変更のたびに丸ごと書く' },
  ] },
  { file: 'core/pleiad-skills.mjs', sites: 1, targets: [
    { name: 'skills/<名前>/SKILL.md（アカウントの層）/ skills-host/<名前>/SKILL.md（この PC の層）', limit: 'MAX_SKILLS=100 個・1 つ MAX_BODY=64KB（保存のとき検査）', reason: 'Pleiad が持つ Skill の手順書。1 つ 1 ファイルで、保存のたびにその 1 つだけ書く（削除は、その Skill のフォルダーだけを消す）' },
  ] },
  { file: 'core/schema-migration.mjs', sites: 9, targets: [
    { name: 'data-schema.json', limit: '固定（{ schema: N }）', reason: '形式番号。移行の最後に 1 回だけ書く' },
    { name: 'backup-schema1-<日時>/（移行前の JSON と形式番号の写し）', limit: '移行 1 回につき JSON 5 つまで。移行前の大きさのまま増えない', reason: '移行前のデータの写し（docs/desktop-releases.md「適用とデータ保護」）。書き換えない。自動では消さない' },
    { name: 'backup-schema2-<日時>/（pleiad.db・data-schema.json・memory/log.jsonl の写し）', limit: '移行の試行ごとに最大3ファイル。移行開始時の大きさで固定し、その後は書き換えない', reason: '形式2→3の照合・復旧用の写し。追加した2箇所は形式番号のコピーと旧記憶履歴の保存。DBはVACUUM INTOで写し、以後の履歴更新はmemory_stateの行で行う（docs/specs/host.md）' },
    { name: 'backup-schema3-<日時>/（pleiad.db・data-schema.json の写し）', limit: '移行の試行ごとに 2 ファイル。移行開始時の大きさで固定し、その後は書き換えない', reason: '形式3→4（会話の ToDo の表を足す）の復旧用の写し。DB は VACUUM INTO で写す。自動では消さない' },
    { name: 'backup-schema4-<日時>/（pleiad.db・data-schema.json の写し）', limit: '移行の試行ごとに 2 ファイル。移行開始時の大きさで固定し、その後は書き換えない', reason: '形式4→5（ページとデータベースの表を足す）の復旧用の写し。DB は VACUUM INTO で写す。自動では消さない' },
    { name: 'backup-schema5-<日時>/（pleiad.db・data-schema.json・memory/user.md・memory/log.jsonl の写し）', limit: '移行の試行ごとに最大 4 ファイル。移行開始時の大きさで固定し、その後は書き換えない', reason: '形式5→6（全 bot 共通の記憶の層を無くす）の復旧用の写し。写しを書く箇所は 1 つの部品（無ければ何もしない）にまとめた。DB は VACUUM INTO で写す。自動では消さない' },
    { name: 'backup-schema6-<日時>/（pleiad.db・data-schema.json の写し）', limit: '移行の試行ごとに 2 ファイル。移行開始時の大きさで固定し、その後は書き換えない', reason: '形式6→7（スレッドの bot の ToDo を会話から bot とスレッドの組へ移す）の復旧用の写し。DB は VACUUM INTO で写す。自動では消さない' },
  ] },
  { file: 'core/workspace-data/store.mjs', sites: 2, targets: [
    { name: 'workspace-attachments/<SHA-256>（保存中は同じ場所の .<UUID>.tmp）', limit: '同じ内容の添付ファイルは 1 ファイル。添付元と同じ大きさで保存後は書き換えない', reason: '元のバイト列を保存し、ページとの対応は DB の行に置く。一時ファイルへの書き込みを終えてから名前を変える' },
  ] },
  { file: 'core/data-schema.mjs', sites: 3, targets: [
    { name: '(置き場の外) pleiad-ro-*/pleiad.db と pleiad.db-wal', limit: '読み取り中の 2 ファイル。各 READ_DB_CAP（256 MiB）まで', reason: '停止中の元データを変更せずに SQLite で読むための一時コピー。解放時と失敗時に削除する' },
    { name: 'fresh-install.json', limit: '固定（{ createdAt }）。flag wx で 1 回だけ', reason: '新しく入れた置き場の印。最初の起動が、データの形を作る前に書く。増えない' },
  ] },
  { file: 'core/stopped-read/safe-fs.mjs', sites: 1, targets: [
    { name: '(置き場の外) pleiad-ro-*/pleiad.db と pleiad.db-wal', limit: '各 READ_DB_CAP（256 MiB）まで', reason: 'openDataReadOnly が指定した一時コピー先に、上限を確認しながら分割して書く' },
  ] },
  { file: 'core/review-mode.mjs', sites: 1, targets: [
    { name: 'review-data.json', limit: '固定（{ review, createdAt }）', reason: '審査モードの置き場の印。空の置き場に起動のとき 1 回だけ書く' },
  ] },
  { file: 'core/cli-installation.mjs', sites: 2, targets: [
    { name: 'codex-cli-versions.json', limit: 'CODEX_CACHE_ENTRIES_MAX=100 件（書くとき新しい方だけ残す）。1 件はパス・版・更新日時の数行', reason: 'Codex の実行ファイルの版の読み取りの覚え。--version を毎回走らせないため、パスと更新日時をキーに残す。壊れても読み直すだけで、消してよい' },
  ] },
  { file: 'core/data-lock.mjs', sites: 1, targets: [
    { name: 'pleiad.lock', limit: '固定の小ささ（PID・トークン・時刻）', reason: 'データ置き場をプロセス単位で排他するロックファイル。終了で消す' },
  ] },
  { file: 'core/agent-tasks.mjs', sites: 2, targets: [
    { name: 'agent-tasks-errors.log', limit: 'LOG_MAX=64KiB。超えたら新しい半分だけ残す', reason: '保存障害の記録。DB に書けないときの記録なので DB には置けない' },
  ] },
  { file: 'core/usage-migrations.mjs', sites: 1, targets: [
    { name: 'usage.v1-backup.json', limit: '移行の前に 1 回だけ（flag wx。既にあれば書かない）', reason: '直す前の記録の写し。増えない' },
  ] },
  { file: 'core/usage.mjs', sites: 1, targets: [
    { name: 'usage-quota.json', limit: 'エージェントごとに 1 つ（QUOTA_SNAPSHOTS_MAX=20）。固定の小ささ', reason: '使用枠の正本（quotaStore）の最後の値。再起動直後に stale 付きで出すための写し。取れたときだけ書く' },
  ] },
  { file: 'core/conversations.mjs', sites: 4, targets: [
    { name: 'conversations/<id>.json', limit: '会話の長さ（発言の数）', reason: '会話の本文。変更のたびに 1 会話分を丸ごと書く。索引（conversations）は行にした。本文を行へ移すのは別の作業', unbounded: true },
    { name: 'handoff-<sha256>.json', limit: '会話の長さ（ターンの始まりごとに全文の写しを書き直す）', reason: '引き継ぎで読ませる全文の写し。会話ごとに 1 ファイル', unbounded: true },
  ] },
  { file: 'core/history.mjs', sites: 4, targets: [
    { name: 'presents/<sessionId>.jsonl', limit: '提示物の件数（1 件は MAX_INLINE_BYTES=8MiB まで）', reason: '追記が主で、全体の書き換えは巻き戻し・添付の固定・分岐した子への写し（seedPresents）のときだけ。1 会話 1 ファイル', unbounded: true },
  ] },
  { file: 'core/backends/antigravity-store.mjs', sites: 1, targets: [
    { name: 'antigravity/<conversationId>.json', limit: '会話の長さ', reason: 'Antigravity の会話の控え。ターン中に何度も書き直す', unbounded: true },
  ] },
  { file: 'core/backends/antigravity.mjs', sites: 1, targets: [
    { name: 'antigravity/models.json', limit: 'MODELS_CACHE_MAX_ROWS=64 行・id 128 字・label 256 字・MODELS_CACHE_MAX_BYTES=64KiB', reason: '`agy models` の一覧の写し。明示の probe で取れたときだけ置き換え、再起動で保存済みの明示モデル・エフォートを `agy models` 無しで戻す（認証の証拠には使わない）' },
  ] },
  { file: 'core/backends/fake.mjs', sites: 3, targets: [
    { name: '(環境変数 FAKE_INTERNAL_LOG が指す、試験の一時ファイル。未設定なら書かない)', limit: '設定した試験の内部呼出し 1 回につき 1 行。環境変数が無ければ書かない', reason: '試験専用の身代わりが、内部呼出しへ渡った指示文を確認するための追記ログ。製品のデータ置き場には書かない', appendOnly: true },
    { name: '(環境変数 PLEIAD_FAKE_MODELS が指すファイル + .calls。試験の一時ファイル。未設定なら書かない)', limit: '設定した試験の models() 1 回につき 1 行。環境変数が無ければ書かない', reason: '試験専用の身代わりが、モデル一覧の取り直し（{ refresh }）が走ったかを確認するための追記ログ。製品のデータ置き場には書かない', appendOnly: true },
    { name: '(環境変数 PLEIAD_FAKE_STATE_DIR が指すフォルダーの sessions.json。試験の一時フォルダー。未設定なら書かない)', limit: '設定した試験の fake の会話の控え 1 ファイル（会話数に比例するが、試験の数件）。環境変数が無ければ書かない', reason: '試験専用の身代わりが、サーバーの再起動をまたいで会話を引き継げること（共通の試験 backend-common の「再起動後の続き」）を確認するための控え。製品のデータ置き場には書かない' },
  ] },
  { file: 'core/backends/devin-retention.mjs', sites: 1, targets: [
    { name: 'devin/sessions/cli/sessions.db（Devin CLI の会話の DB。Pleiad のデータではない）。作り直しの写しは同じ場所の sessions.db.shrink-tmp', limit: '残す会話の大きさ（消した分の空きを返すので、整理のたびに小さくなる）。写しは 1 つだけで、置き換えるか失敗で消す', reason: 'Devin は保持も縮小もしないので、古い会話を消した後に VACUUM INTO の写しへ入れ替えて空きをファイルから返す（rename 1 回）。写しの件数と整合性を確かめてから置き換え、ほかのプロセスが開いている間・容量が足りないときは何もしない' },
  ] },
  { file: 'core/backends/devin-config.mjs', sites: 3, targets: [
    { name: 'devin/metadata-config/devin/config.json', limit: '固定 1 ファイル。METADATA_CONFIG の 7 個の import 無効化と hooks/auto_update/notify だけ（1 KiB 未満）', reason: 'モデル一覧の取得を専用 cwd と固定設定で行う。利用者の設定・認証情報をコピーせず、会話数によって増えない' },
    { name: 'devin/turn-configs/<uuid>.json', limit: '最大 1 MiB・会話ごとに 1 ファイル', reason: 'Hooks / nativeShellOff を会話単位で適用し、Devin のプロセスが終わったら削除する（Devin は session/new のときに読む。閉じずに残ったものは 1 日で消す）。Devin の --config は利用者の config.json を置き換えるので、中身は利用者の config.json に Pleiad の分を重ねたもの（利用者のファイルには書かない。所有者だけが読める 0600）' },
    { name: 'devin/metadata-config/devin/mcp_config.json', limit: '固定 1 ファイル。{"mcpServers":{}} の 17 bytes', reason: 'metadata 専用の空 MCP 設定。会話やカタログを保存せず、同じ固定パスだけを書き直す' },
  ] },
  { file: 'core/backends/opencode-held.mjs', sites: 2, targets: [
    { name: 'run/opencode-env-<uuid>.json（更新中は .json.<uuid>.tmp）', limit: '保持役に載せた OpenCode のターンごとに 1 つ（会話のシェルの環境変数。数 KB）。ターンの終わりに消し、消し損ねは起動時に片付ける', reason: '無停止の更新で付け直す新しいサーバーが読む、秘密情報を含む環境変数（権限 0600。札には名前だけを置く）' },
  ] },
  { file: 'core/backends/opencode-context.mjs', sites: 5, targets: [
    { name: 'opencode/managed/<担当の組み合わせ>/opencode/…', limit: '担当の組み合わせ・止めた名前の組ごとに 1 つ（使ったのが新しい 12 個まで。超えたら古いものから消す）。中身は OpenCode の全体の設定ファイルの写し（数 KB）と junction だけ。ターンごとに作り直す', reason: 'Pleiad 担当のコンテキストのターンの専用の OpenCode に渡す設定の置き場（担当の種類の AGENTS.md・skills・mcp を外した写し。docs/specs/host.md）' },
  ] },
  { file: 'core/backends/opencode-plugin.mjs', sites: 3, targets: [
    { name: 'opencode/pleiad-plugin-v2/{package.json,index.js}', limit: '固定 2 ファイル（数 KB）', reason: 'OpenCode v2 が読む plugin package。本文が変わったときだけ書き直す' },
    { name: 'run/opencode-relay-<account hash>.json', limit: 'アカウントごとに固定 1 ファイル。接続先 URL 2 個だけ', reason: '更新後の Pleiad の待ち受けを、継続中の plugin に原子的に渡す。秘密は含めない' },
  ] },
  { file: 'core/backends/opencode-migration.mjs', sites: 1, targets: [
    { name: '<OpenCode DB>.pleiad-before-v2.db', limit: '移行元 DB ごとに 1 つ。元の DB と同じ大きさ', reason: '公式 v1 移行前の一貫した SQLite バックアップ。元のデータと資格情報を含むため 0600 で保持する' },
  ] },
  { file: 'core/backends/antigravity-context.mjs', sites: 3, targets: [
    { name: 'antigravity/context/<pid>-<乱数>/…', limit: '1 ターン分の一時の home。数ファイル', reason: '終了時に消す一時ファイル' },
  ] },
  { file: 'core/backends/antigravity-internal.mjs', sites: 2, targets: [
    { name: '(置き場の外) os.tmpdir()/pleiad-agy-internal/<pid>-<乱数>/…', limit: '内部呼出し 1 回につき固定の agent.md 1 つと、2 つ目以降のアカウントでは token 写し 1 つ。呼出しの終わりに消し、持ち主の居ない残りは次の呼出しで消す', reason: 'agy に履歴を残さない内部呼出しの使い捨てホーム。利用者の ~/.gemini ではなく一時の場所へ書かせる' },
  ] },
  { file: 'core/backends/devin-internal.mjs', sites: 3, targets: [
    { name: '(置き場の外) os.tmpdir()/pleiad-devin-internal/<pid>-<乱数>/…', limit: '内部呼出し 1 回につき固定 3 ファイル（deny-tool.cjs・config.json・mcp_config.json）。呼出しの終わりに消し、持ち主の居ない残りは次の呼出しで消す', reason: 'devin に履歴を残さない内部呼出しの使い捨て設定。道具と MCP を閉じ、sessions/config を利用者の置き場から分ける' },
  ] },
  { file: 'core/backends/grok-internal.mjs', sites: 3, targets: [
    { name: '(置き場の外) os.tmpdir()/pleiad-grok-internal/<pid>-<乱数>/…', limit: '内部呼出し 1 回につき固定 3 ファイル（profile.md・config.toml・auth.json）。呼出しの終わりに消し、持ち主の居ない残りは次の呼出しで消す', reason: 'grok に履歴を残さない内部呼出しの使い捨てホーム。refresh_token を写さず、道具・memory・MCP を閉じる' },
  ] },
  { file: 'core/backends/mcp-off-home.mjs', sites: 9, targets: [
    { name: 'devin/mcp-off/<組み合わせ>/devin/{mcp_config.json,config.json}（とリンク）',
      limit: '本物の設定の置き場 × 止める名前の組ごとに 1 つ（使ったのが新しい 12 個まで。超えて 24 時間使っていないものは古い順に消す。MCP_OFF_KEEP）。中身は本物の設定ファイルの写し（数 KB）とリンクだけ',
      reason: 'Devin 自身の MCP を名前で止めるターンに渡す設定の置き場。利用者の本物の設定ファイルを書き換えずに止めるため、止める名前を書いた写しだけを Pleiad が書く' },
    { name: 'devin/mcp-off/<組み合わせ>/devin.pleiad.json',
      limit: '写し 1 つにつき 1 ファイル。本物の置き場と kept のパス、Pleiad が書くファイルの名前と指紋、本物へ運んでよい新しい名前（1 KiB 未満）',
      reason: '写しの中で置き換わったファイルを本物へ運ぶとき（settle）に、運ぶ先と Pleiad が書いたファイルかを見分ける記録。写しと一緒に消す' },
    { name: 'devin/mcp-off-kept/<日時>-<乱数>-<組み合わせ>-[replaced-]<名前>',
      limit: 'MCP_OFF_KEPT_MAX=50 個まで・MCP_OFF_KEPT_MAX_AGE_MS=30 日まで（どちらかを超えたら古いものから消す。ターンを起こすたびにも消す）。中身は Devin の設定・認証情報のファイル 1 つ（数 KB）か、写しの中で作られたフォルダー 1 つ。秘密を含みうるので scripts/copy-data-dir.mjs は写さない',
      reason: '写しの中の Devin の書き込みを本物へ運べないとき（本物のほうが新しい・Pleiad が書く mcp_config.json の書き換え・古い写しを消すときに運べなかったもの）と、本物へ運ぶ前の本物の中身（replaced-）を、消さずに残す場所' },
    { name: '.mcp-off-link-probe-<乱数>/{file,dir,file-link,dir-link}',
      limit: '空のファイル 1 つ・空のディレクトリ 1 つ・リンク 2 つ。作ってすぐ消す。作れると分かったらプロセスの間は作らない。作れない PC では、一覧を出すときなどに 2 秒（MCP_OFF_NOLINK_RECHECK_MS）以上空けて作り直す',
      reason: 'この PC でシンボリックリンク・ジャンクションを作れるか（写しの置き場を作れるか）を確かめる。作れない PC は Devin の名前の off を鍵にする' },
    { name: '(置き場の外) 利用者の Devin の設定の置き場（%APPDATA%\\devin など）の、写しの中で Devin が置き換えた・作ったファイル',
      limit: 'Devin が写しの中で書いた中身そのまま（1 ファイルずつ。Devin が自分で書く大きさ）。一時ファイルらしい名前・SQLite の DB・ロック・Pleiad が書くファイルは運ばない',
      reason: '写しの中で Devin が rename で置き換えた認証情報・設定を本物へ運ぶ（写しを使わないターンなら Devin が本物に書く中身）。運ばないと、写しを消すときに失われる' },
  ] },
  { file: 'core/backends/grok-accounts.mjs', sites: 1, targets: [
    { name: 'accounts/grok/<account-id>/auth.json', limit: '登録した Grok アカウントごとに 1 ファイル', reason: 'Grok CLI が読むアカウント別ホームの認証情報。Pleiad の保護されたデータ置き場に保存し、既定の ~/.grok は変更しない' },
  ] },
  { file: 'core/backends/grok.mjs', sites: 4, targets: [
    { name: 'grok-endpoint-homes/<endpoint-id>/config.toml', limit: '互換の接続先ごとに 1 ファイル（数百 bytes）。同じ接続先の会話は置き場を共有し、ターンごとに同じファイルを書き直す', reason: 'Grok CLI が読む接続先の設定（GROK_HOME）。会話限定の置き場にして、利用者の ~/.grok の設定は変えない' },
    { name: 'grok-endpoint-homes.json', limit: '固定 1 ファイル。互換の接続先で始めた Grok の会話の id → 置き場の対応だけ', reason: '再開したときに同じ置き場（会話の記録がある GROK_HOME）を使うため' },
  ] },
  { file: 'core/backends/grok-hooks.mjs', sites: 2, targets: [
    { name: 'grok-hooks/<pid>-<乱数>/hooks/hooks.json', limit: '同時に走る Grok のターンの数まで（1 ターン 1 ファイル）。ターンの終わりに消し、持ち主の居ない残りは次の書き込みで消す',
      reason: 'Grok へそのターンだけ渡すプラグイン（_meta.pluginDirs）。Grok はセッション限定のプラグインを保存しない' },
    { name: 'grok-hooks/<pid>-<乱数>/profile.md', limit: '同時に走る Grok のターンの数まで（1 ターン 1 ファイル）。ターンの終わりに消し、持ち主の居ない残りは次の書き込みで消す',
      reason: 'Grok のネイティブ shell だけをそのターン中に無効にするエージェントプロファイル' },
  ] },
  { file: 'core/voice/usage.mjs', sites: 1, targets: [
    { name: 'voice-usage.json', limit: 'KEEP_DAYS=31 日分（1 日 3 つの数）。書くたびに古い日を捨てる', reason: '通話の使用量の台帳（費用の安全弁。docs/specs/web.md）。数秒にまとめて書く。固定の小ささ' },
  ] },
  { file: 'core/voice/notes-voices.mjs', sites: 5, targets: [
    { name: 'notetaker-voices/<ref>.json（書く途中は同じ場所の .<UUID>.part）', limit: 'ノートテイカーのブロックごとに 1 ファイル（書くたびに新しい ref にし、この PC で書き、この PC のページ（ゴミ箱も）を全部読んでどこにも指されていない古いファイルは、整理が SWEEP_GRACE_MS=8 日続けて確かめてから消す。Plus で書いた・Plus へ出した（pin した）ファイルは消さず残る）。1 ファイルは NOTETAKER_LIMITS.rows=8000 行まで（1 行は 192 個の数で約 1KB、多くておよそ 9MB）',
      reason: '話者を分けるための声の特徴（埋め込みの数値）と、書いたときのブロックの場所だけを残す。音は書かない。ページの文書にも同期にも入れず、この PC にだけ置く。書くのは録音を止めたときと分け直したときに、新しい 1 ファイルだけ（一時ファイルに書き終えてから名前を変える。前のファイルは書き換えない）。例外は pin だけ: ref を Plus へ書く前に、同じファイルを owner を外して書き直す（中身の特徴は変えず、大きさは増えない。外したファイルは整理で消さない）' },
    { name: 'notetaker-voices/.sweep.json', limit: '指されていないと分かった声の特徴のファイルの数（1 件は ref と時刻）。消したファイルと、また指されたファイルの行は次の整理で落とす',
      reason: '整理（起動の 5 分後と 24 時間ごと）の覚え。指されていない状態が続いた長さを数えるため。整理のたびに丸ごと書くが、行は消す前のファイルの数より増えない' },
  ] },
  { file: 'core/voice/voiceprint.mjs', sites: 2, targets: [
    { name: 'voice-models/<VOICE_MODEL.file>（取り込み中は同じ場所の .<UUID>.part）', limit: 'VOICE_MODEL の 1 ファイル（約 28MB。maxBytes=64MB を超えたら取り込みをやめる）。sha256 が合うときだけ置き、置いた後は書き換えない',
      reason: '話者を分けるモデル（CAM++）。リポジトリに入れず、初めて使うときに決まった出どころから取る。音も声の特徴も書かない' },
  ] },
  { file: 'core/voice/stt-speech.mjs', sites: 1, targets: [
    { name: 'voice-models/cohere-transcribe-2.0/<sha256>/LICENSE', limit: '重みの版ごとに同梱の LICENSE 1 ファイル（約 12 KB）。再取得時は同じ場所に上書きする',
      reason: '別途取得する Cohere Transcribe 2.0 の重みの隣に Apache License 2.0 の全文を置く' },
  ] },
  { file: 'core/voice/tts-qwen.mjs', sites: 1, targets: [
    { name: 'voice-models/qwen3-tts-1.7b/<sha256>/LICENSE', limit: '重みの版ごとに同梱の LICENSE 1 ファイル（約 12 KB）。再取得時は同じ場所に上書きする',
      reason: '別途取得する Qwen3-TTS の重みの隣に Apache License 2.0 の全文を置く' },
  ] },
  { file: 'core/voice/model-download.mjs', sites: 2, targets: [
    { name: 'voice-models/<STT_MODEL.dirName>/<各ファイル>（取り込み中は同じ場所の .<UUID>.part）', limit: 'STT_MODEL の 5 ファイル（合わせて約 600MB。1 つごとに決まった大きさを超えたら取り込みをやめる）。sha256 が合うときだけ置き、置いた後は書き換えない',
      reason: '声を文字にするモデル（Cohere Transcribe 2 Nano int4）。リポジトリに入れず、初めて使うときに決まった出どころから取る。音も文字も書かない' },
  ] },
  { file: 'core/call/records.mjs', sites: 1, targets: [
    { name: 'call-records.json', limit: '保存を止めた組織ごとに 1 行。既存の通話記録は増やさない',
      reason: '組織の管理者が通話記録の保存設定を変更したときだけ書く' },
  ] },
  { file: 'core/call/pages.mjs', sites: 1, targets: [
    { name: 'call-pages.json', limit: 'PAGES_MAX=2000 件（書くとき終わりの古いものから捨てる）。1 件は通話の id・ページの id・題・ホスト・チャンネル・スレッド・終わりの時刻の 1 行',
      reason: 'どの通話をこの PC のどのページに写したかの対応（docs/specs/host.md「終わった通話をページに残す」）。書き起こしの本文はページ（DB の行）に置き、ここは対応だけ。通話のページを作ったときと、人が消したページに印を付けたときだけ丸ごと書く' },
  ] },
  { file: 'core/schedule.mjs', sites: 1, targets: [
    { name: 'schedule.json', limit: '予約中の再開・送信の件数。実行すると行が消える', reason: '台帳。通常は数件。件数に上限は無い', unbounded: true },
  ] },
  { file: 'core/setting-approvals.mjs', sites: 1, targets: [
    { name: 'setting-approvals.json', limit: '承認待ちと通知の件数。決着・配達で消える', reason: '一時の台帳。通常は数件。件数に上限は無い', unbounded: true },
  ] },
  { file: 'core/worktrees.mjs', sites: 8, targets: [
    { name: 'worktrees.json', limit: 'worktree の数。削除で行が消える', reason: '台帳。通常は数個から数十。件数に上限は無い', unbounded: true },
    { name: 'worktrees.log', limit: 'LOG_MAX_BYTES=64KB（超えたら古い半分を捨てて書き直す）', reason: '片付けの出来事の追記（消せなかった経緯の調査用）。1 行 1 出来事' },
    { name: 'worktree-sweeps.log', limit: 'SWEEP_LOG_MAX_BYTES=48KB（超えたら古い半分を捨てて書き直す）', reason: '自動の片付け 1 回ごとの集計（範囲・時間・git の本数・省略と点検の件数）。本番で点検を省けているかを読む。1 行 1 回' },
    { name: '(置き場の外) <wt>.ply-removing', limit: 'worktree ごとに 1 つ（rename の往復で残るのは戻せなかったときだけ。次の機会に戻す）', reason: '消す前にフォルダーが掴まれていないか rename で確かめる一時名' },
  ] },
  { file: 'core/context-settings.mjs', sites: 5, targets: [
    { name: 'context-scans.json', limit: 'ユーザーが設定した場所（places）の数。通常は数個から数十', reason: '探索の設定。件数に上限は無い', unbounded: true },
    { name: 'context-scans.v<N>-backup.json', limit: '形式の移行の前に 1 回だけ（flag wx）', reason: '形式移行前の写し。増えない' },
  ] },
  { file: 'core/context-agents.mjs', sites: 2, targets: [
    { name: 'context-agents.json', limit: 'places 上限 MAX_PLACES=100、合計項目上限 MAX_AGENT_KEYS=2000（書くとき、もう無いフォルダーの場所を外す）', reason: '指示と Skills の名前ごと・エージェントごとの設定。旧版（beta.31）の strict スキーマが読む context-scans.json と分けてダウングレード互換を守る' },
    { name: 'context-agents.broken-<時刻>.json', limit: 'MAX_BROKEN_BACKUPS=5（利用者が「壊れたファイルを退避して直す」（context.repairDocAgents）を押したときの rename。超えたら古い物から消す）', reason: '読めなかった設定ファイルを消さずに残す（調べる・手で戻すため）' },
  ] },
  { file: 'core/context-mcp-was.mjs', sites: 2, targets: [
    { name: 'context-mcp-was.json', limit: 'MCP_WAS_MAX_PLACES=200・場所ごとに MCP_WAS_MAX_NAMES=500・名前ごとにエージェント 24（超えたら先に入れた物から外す）', reason: '外部 MCP の行のスイッチを「オフにする前に使っていたエージェントの組」へ戻すための覚え。設定（context-scans.json）の strict スキーマに足さず別に置くので、旧い版は存在を知らず、無い・壊れている・形が違うときは空として既定へ戻る（読めない失敗は投げ、空で上書きしない）' },
    { name: 'context-mcp-was.broken-<時刻>.json', limit: 'MCP_WAS_MAX_BROKEN=5（壊れた覚えを次に書くときの rename。超えたら古い物から消す）', reason: '壊れた覚えのファイルを消さずに残す（調べる・手で戻すため。context-agents.json と同じ）' },
  ] },
  { file: 'core/context-claude-extras.mjs', sites: 1, targets: [
    { name: 'claude-connectors.json', limit: 'CONNECTOR_CACHE_MAX=200（claude.ai のコネクターの名前。実際は数個）', reason: '最後に読めたコネクターの一覧。次に設定を開いたとき、読み取りを待たずに出すための覚え' },
  ] },
  { file: 'core/agent-accounts.mjs', sites: 2, targets: [
    { name: 'agent-accounts.json', limit: 'MAX_ACCOUNTS=100', reason: 'エージェントごとの登録アカウントの台帳。秘密は別の暗号化ストア' },
  ] },
  { file: 'core/backends/codex-accounts.mjs', sites: 3, targets: [
    { name: 'accounts/codex/<id>/auth.json', limit: 'アカウントごとに1つ。CLIの認証情報', reason: '専用CODEX_HOMEに必要な資格情報の初回配置。既存ファイルは上書きしない' },
    { name: 'accounts/codex/<id>/.logged-out', limit: 'アカウントごとに1つ。1文字', reason: '明示ログアウト後に保存した資格情報を復元しないための印' },
    { name: 'accounts/codex/<id>/<共有リンク>', limit: 'dirs・filesの固定の一覧', reason: 'CLIの設定・会話・書き手のロックの共有。リンク先の内容は書かない' },
  ] },
  { file: 'core/backends/opencode-accounts.mjs', sites: 2, targets: [
      { name: '(置き場の外) OpenCode DB.pleiad-import-auth', limit: 'DB ごとに1つ。IMPORT_ATTEMPTS=5 までの回数を記した 32 bytes 以下の印', reason: '新規 v2 DB への資格情報取り込みを再開する印。公式 API で完了または5回失敗した後に消す' },
    { name: 'accounts/opencode/<id>/data/opencode/auth.json', limit: 'アカウントごとに1つ。接続先の資格情報', reason: 'OpenCodeが必要とする資格情報の初回配置。既存ファイルは上書きしない' },
  ] },
  { file: 'core/claude-accounts.mjs', sites: 3, targets: [
    { name: 'claude-accounts.json', limit: 'Claude のアカウント。ユーザーが数個作る', reason: '設定の台帳' },
    { name: 'claude-usage/<id>/<印>', limit: 'アカウントごとに 1 つ。固定の小ささ', reason: '使用量ログイン済みの印' },
  ] },
  { file: 'core/claude-own-dir.mjs', sites: 5, targets: [
    { name: 'claude-usage/<id>/<共有リンク>（projects・skills・plugins・settings.json）', limit: 'entries の固定の 4 つ。リンクだけでリンク先の中身は書かない', reason: '専用フォルダ方式で、アカウントの設定フォルダから共有の設定フォルダへの履歴・Skills・プラグイン・設定の共有' },
    { name: '(置き場の外) 共有の設定フォルダ（~/.claude）の projects・skills・plugins の下と settings.json', limit: 'アカウントのフォルダに元からあった分を 1 回だけ移す（link・copyFile は既存を上書きしない）。足すのは中身の無い settings.json（{}）だけ', reason: '切り替えのとき、アカウントのフォルダにあった履歴・Skills・設定を共有先へ移す。同じ名前があれば上書きせず退避へ' },
    { name: 'claude-usage/<id>/../<元の名前>.pleiad-moved-<時刻>-<uuid>', limit: '共有先と同じ名前のときだけの rename（entries の 4 つの中の、元からあった物の数まで）', reason: '共有先と名前が重なった分を消さずに脇へ退避する（設定を切り替えたときに何をしたかを表示する）' },
  ] },
  { file: 'core/claude-connectors.mjs', sites: 1, targets: [
    { name: 'claude-account-connectors.json', limit: '登録した Claude アカウントの数（有効化フラグだけ）', reason: 'アカウントごとの claude.ai コネクター有効化設定。秘密・トークン・メールを含まない' },
    { name: 'claude-account-connectors-cache.json', limit: 'maxAccounts=50・各 maxConnectors=200（超えたら古い順に捨てる）', reason: 'アカウントごとの claude.ai コネクター一覧と要認可状態の覚え（設定 › 外部 MCP で起動を待たず表示）。認証・メール・組織 id は sha256 の短いハッシュだけで持ち、平文を残さない' },
  ] },
  { file: 'core/claude-connectors-auth.mjs', sites: 2, targets: [
    { name: '(置き場の外) 共有の設定フォルダ（~/.claude）の .claude.json', limit: 'CLI 自身が丸ごと書く設定のファイル。足すのは許可した項目（mcpServers・作業場所ごとの数項目）だけで、足りない分だけ。数 KB', reason: 'コネクターを使う会話の CLI に、ホームの設定の許可した項目を渡す。足す物が無ければ書かない。CLI と同じ印（<ファイル>.lock のフォルダ）を取り、印の中で読み直して足りない分だけ足し、一時ファイルに書いて名前を付け替える（途中の状態を CLI に読ませない。付け替えの直前に変わっていたらやり直し、書いた後に読み直して確かめる）。壊れている・オブジェクトでなければ書かない' },
  ] },
  { file: 'core/claude-sdk.mjs', sites: 1, targets: [
    { name: 'claude-sdk/consent.json', limit: '固定（{ acceptedAt, reason?, evidence? }）', reason: 'Claude Agent SDK の取得への同意の印。「取得する」を押したときと、前の版から Claude を使っていた人をみなしたときだけ書く' },
  ] },
  { file: 'core/claude-sdk-legacy.mjs', sites: 1, targets: [
    { name: 'claude-sdk/legacy-check.json', limit: '固定（{ checkedAt, existingClaudeUser }）', reason: '前の版から Claude を使っていた形跡を見た結果（無かった）の印。一度だけ書き、以後は見直さない' },
  ] },
  { file: 'core/claude-sdk-install.mjs', sites: 4, targets: [
    { name: 'claude-sdk/<版>/（npm の tarball の中身）', limit: 'MAX_UNPACKED=256MiB（実物は 0.3.288 で 5 MB ほど）。固定の版と、最後に使った 1 つ前の版だけ残す（cleanupSdk）', reason: '取ってきた SDK。一時フォルダーに展開して確かめてから名前を替えて置き、書き換えない' },
    { name: 'claude-sdk/<版>/.pleiad-sdk.json・.pleiad-used', limit: '固定の小ささ（名前・版・integrity・時刻）', reason: '取り終えた印と、最後に読んだ時刻（片付けが古い版を選ぶ）' },
  ] },
  { file: 'core/api-keys.mjs', sites: 1, targets: [
    { name: 'api-keys.json', limit: 'API キーの台帳。MAX_KEYS=200 件（キーの値は持たない。値は api-key-secrets.json）', reason: '設定の台帳。名前・プロバイダー・確認の結果・割り当てだけ。固定の小ささ' },
  ] },
  { file: 'core/secrets.mjs', sites: 1, targets: [
    { name: 'secrets.json', limit: '秘密情報と変数の台帳。MAX_ITEMS=500 件（秘密の値は持たない。値は secret-values.json）。最後の入力（lastUse）は項目ごとに 1 つを上書き', reason: '設定の台帳。名前・種類・使い道・メモ・変数の値だけ。固定の小ささ' },
    { name: 'secrets-account.json', limit: 'アカウントの層の台帳。MAX_ITEMS=500 件（秘密の値は持たない。値は secret-values.json の account:<id>）と持ち主の uid 1 つ', reason: '設定の台帳。この PC の層と同じ形で、同期で受けた項目もここに書く。固定の小ささ' },
  ] },
  { file: 'core/compat-endpoints.mjs', sites: 3, targets: [
    { name: 'compat-endpoints.json', limit: '互換の接続先。ユーザーが数個作る', reason: '設定の台帳' },
    { name: 'run/claude-compat-<uuid>.json', limit: 'ターンごとに 1 つ。dispose で消す', reason: 'ターン中だけの一時ファイル' },
  ] },
  { file: 'core/claude-env-file.mjs', sites: 3, targets: [
    { name: 'run/claude-env-<uuid>.sh・run/claude-env-<uuid>.vals（更新中は .vals.<uuid>.tmp）', limit: 'ターンごとに 1 組。dispose で消す（消し損ねは起動時に片付ける）', reason: 'Claude のシェルへ渡す秘密情報と変数（権限 0600）。値は .vals にだけ書き、CLAUDE_ENV_FILE の .sh は読む行だけ（値が bash.exe -c の引数に載らないように）' },
  ] },
  { file: 'core/claude-mcp-file.mjs', sites: 1, targets: [
    { name: 'run/claude-mcp-<uuid>.json', limit: 'ターンごとに 1 つ。dispose で消す（消し損ねは起動時に片付ける）', reason: 'Claude へ渡す HTTP の MCP の設定（トークンを含む、権限 0600）。--mcp-config にはパスだけを渡し、トークンが argv に載らないようにする。ターン中だけの一時ファイル' },
  ] },
  { file: 'core/pleiad-mcp.mjs', sites: 2, targets: [
    { name: 'mcp-servers.json', limit: 'Pleiad に登録した MCP サーバー。ユーザーが数個作る', reason: '設定の台帳' },
  ] },
  { file: 'core/pleiad-hooks.mjs', sites: 2, targets: [
    { name: 'hooks.json', limit: 'hooks の登録・担当・場所ごとの設定。ユーザーが数個作る', reason: '設定の台帳' },
    { name: 'hooks.broken-<日時>.json', limit: '修復ボタンを押すたびに 1 個', reason: '壊れた設定の退避' },
  ] },
  { file: 'core/hooks-agents.mjs', sites: 5, targets: [
    { name: 'hooks-agents.v1-backup.json', limit: '形式 1 から形式 2 へ移すときに 1 回だけ（flag wx。既にあれば残す）', reason: '移行の前の形式 1 の写し' },
    { name: 'hooks-agents.json.migrate.<pid>.<乱数>.tmp', limit: '移行のあいだだけ 1 つ。確かめてから hooks-agents.json へ名前を変える（失敗したら消す）', reason: '移行の書きかけ' },
    { name: 'hooks-agents.json', limit: 'Hook × エージェントの選択。行（登録・エージェントの設定の定義）と場所の数まで。ユーザーが数十個まで。seen（書き換えた定義の突き合わせ）はエージェント・scope・ファイル・イベントの組の数まで', reason: '設定の台帳' },
    { name: 'hooks-agents.broken-<日時>.json', limit: '読めないファイルを修復・戻すの操作で直すたびに 1 個（名前を変えるだけで中身は書かない）', reason: '読めない選択のファイルの退避（「保存」）' },
  ] },
  { file: 'core/secret-store.mjs', sites: 8, targets: [
    { name: 'mcp-secrets.json・agent-account-secrets.json・compat-endpoint-secrets.json・voice-secrets.json・api-key-secrets.json・secret-values.json・webhook-secrets.json・remote/secrets.json・plus-secrets.json', limit: 'MCP サーバー・アカウント・接続先・API キー（MAX_KEYS=200）・秘密情報（この PC の層とアカウントの層、それぞれ MAX_ITEMS=500）・端末の数・Plus のセッション 1 件。ユーザーが数個', reason: '暗号化した秘密。1 件ごとに小さい' },
    { name: '<上の秘密ファイル>.lock', limit: '固定の小ささ（pid だけ）', reason: 'ロックファイル' },
  ] },
  { file: 'core/remote/devices.mjs', sites: 2, targets: [
    { name: 'remote/settings.json・remote/devices.json・remote/resident.json', limit: 'リモートの設定と、ペアリングした端末の一覧。ユーザーが数個', reason: '設定の台帳' },
    { name: 'remote/revoked.json', limit: '取り消した端末の鍵 1 つにつき 1 行。同じ鍵は 1 行にまとめる。ユーザーが取り消した数だけ', reason: '取り消した鍵の一覧。台帳やトークンが残っていても、この鍵は受けない' },
    { name: 'remote/plus-requests.json', limit: 'Plus のアカウント 1 つにつき、直近 1 時間に断った時刻（3 つまで）と止めている期限', reason: '公式の中継からの申し込みを続けて断ったときに止める数。再起動しても続ける' },
  ] },
  { file: 'core/remote/shared-host-policy.mjs', sites: 1, targets: [
    { name: 'shared-host.json（保存中は同じ場所の .<uuid>.tmp）', limit: '同意 1 件と、ワークスペースごとに作業フォルダー MAX_POLICY_FOLDERS=50・秘密情報 MAX_POLICY_SECRETS=200（どちらも id だけ）。ワークスペースは設定画面に出る Plus の組織の数で、通常は数個', reason: '設定の台帳。共有の同意と、組織に使わせるフォルダー・秘密情報の id。秘密の値は持たない' },
  ] },
  { file: 'core/plus/config.mjs', sites: 1, targets: [
    { name: 'plus-config.json', limit: '固定（/v1/auth/config の応答の写し。秘密を含まない）', reason: 'Pleiad Plus の設定の写し。api に届かないときに使う。読めたときだけ書き直す' },
  ] },
  { file: 'core/plus/workspace-selection.mjs', sites: 2, targets: [
    { name: 'plus-workspace.json（保存中は同じ場所の .<pid>.tmp）', limit: '固定（{ version, uid, tenantId, kind } の 1 件。数百バイト。秘密ではない id と種類だけ）', reason: 'デスクトップの「ページ」で選んでいる Plus のワークスペース（tenant）の覚え。次の起動でも同じ所を開くためのもので、選びを変えたときと、種類（個人・組織）を覚え直したときだけ一時ファイルに書いてから置き換える。選びを消すときはファイルごと消す' },
    { name: 'workspace-last.json（保存中は同じ場所の .<pid>.tmp）', limit: '入っているワークスペース 1 つにつき 1 行（ワークスペースの id と会話の id）。ワークスペースの数は Plus の所属の数で、通常は数個', reason: 'ワークスペースごとに、デスクトップの主の枠で最後に開いた会話の覚え。開く会話が変わったときと、覚えている会話を消したときだけ書く' },
  ] },
  { file: 'core/plus/default-place.mjs', sites: 2, targets: [
    { name: 'page-default-place.json（保存中は同じ場所の .<pid>.tmp）', limit: '固定（{ version, place } の 1 件。数十バイト。\'pc\' か \'plus\' の 1 語だけ）', reason: '新しいページ（親の無いもの）を置く場所の既定の覚え。画面で選んだ置き場所と、AI がページを作るときの既定が同じ値を見るためのもので、選びを変えたときだけ一時ファイルに書いてから置き換える' },
  ] },
  { file: 'core/plus/sync/engine.mjs', sites: 1, targets: [
    { name: 'plus/sync-state.json', limit: '同期する項目 1 つにつき 1 行（itemId・rev・sha256・mtime）。項目は Pleiad の skill のファイルと、アカウントの範囲の既定でない設定で、合計はサーバーの返す limitBytes に従う。消した項目の行も残る', reason: '同期の手元の覚え。1 回の同期の終わりに書く。中身・鍵は入れない' },
  ] },
  { file: 'core/plus/sync/targets.mjs', sites: 1, targets: [
    { name: 'skills/（Pleiad の skill）', limit: '1 ファイル ITEM_LIMIT_BYTES=1MiB 以下。ユーザーの Pleiad の skill の数', reason: 'ほかの PC から受けた Pleiad の skill。リンクの先には書かない。置き場の外（~/.claude・~/.agents・指示ファイル）には書かない' },
  ] },
  { file: 'core/control-file.mjs', sites: 1, targets: [
    { name: 'control.json', limit: '固定', reason: '起動中ホストの接続情報' },
  ] },
  { file: 'core/main-link.mjs', sites: 1, targets: [
    { name: 'main-link.json', limit: '固定', reason: 'main がパイプにつなぐための名前・秘密（権限 0600。起動ごとに書き直し、終了で消す）' },
  ] },
  { file: 'core/holder/holder.mjs', sites: 2, targets: [
    { name: '(置き場の外) 版ごとの実行場所の run/holder-<キー>-v<規約の版>.json', limit: '固定の小ささ（pid・パイプの名前・秘密・世代・版）。保持役 1 つにつき 1 ファイル', reason: 'サーバーがターンの保持役のパイプにつなぐための名前・秘密（権限 0600。起動ごとに書き直し、終了で自分のものだけ消す。データ置き場には書かない。docs/specs/desktop.md）' },
    { name: '(置き場の外) 版ごとの実行場所の run/holder-<キー>-v<規約の版>.spool/<pid>-<番号>.seg', limit: '子ごとに DEFAULT_MAX_SPOOL_BYTES=1GiB（メモリの分と合わせた記録の上限。超えたら古い行から捨てる）。ファイルは DEFAULT_SPOOL_SEGMENT_BYTES=16MiB ごとに分け、中の行が全部捨てられたものから消す。子の記録を手放したとき・保持役が終わるとき・次の保持役が起きるときに残りを消す', reason: '保持役の子の記録のうち、メモリの上限（DEFAULT_MAX_RECORD_BYTES=32MiB）を超えた古い行の逃がし先。付け直しは走っているターンの印から後を全部読み直すので、長いターンの記録をメモリだけで持つと欠ける（無停止の更新。docs/specs/host.md「記録の欠け」）。区切りの末尾へ足していくだけで、丸ごとは書かない。データ置き場には書かない' },
  ] },
  { file: 'core/server-log.mjs', sites: 1, targets: [
    { name: '(置き場の外) 版ごとの実行場所（PLEIAD_SERVER_LOG）の logs/server.log と、1 世代前の server.log.old', limit: 'SERVER_LOG_MAX_BYTES=1MB を超えたら .old へ回す（2 つで約 2MB まで）', reason: 'main の子でない形で起こしたサーバー（stdio が無い）の標準出力・標準エラー。起動の失敗の理由を main が末尾から読む。追記だけで、回すときは名前を替えるだけ', appendOnly: true },
  ] },
  { file: 'core/backend-shape-diagnostics.mjs', sites: 1, targets: [
    { name: 'backend-shape-errors.log', limit: 'MAX_BYTES=64KiB。超えたら新しい半分だけ残す。同じ組は重複させない', reason: '非公開形式の変化の記録' },
  ] },
  { file: 'core/cpu-profile.mjs', sites: 1, targets: [
    { name: 'diagnostics/cpu-profiles/cpu-<時刻>-<UUID>.cpuprofile', limit: '直近 3 本、採取は 1 本ずつ最長 300 秒', reason: 'ホストの CPU プロファイルを保存し、停止の時刻に対応する処理を調べる' },
  ] },
  { file: 'core/bounded-log.mjs', sites: 2, targets: [
    { name: 'slow-commands.log', limit: 'DEFAULT_SLOW_LOG_MAX_BYTES=128KiB。超えたら新しい半分だけ残す', reason: '遅い WS 命令・イベントループ・送信待ちの診断記録。記録自体が処理や DB を待たせないよう独立した追記ファイルへ書く（上限つきの追記は core/bounded-log.mjs の 1 か所）' },
    { name: 'routing-history.jsonl', limit: 'DEFAULT_ROUTING_HISTORY_MAX_BYTES=256KiB。超えたら新しい半分だけ残す。1 件は項目ごとに 1500 文字で切る', reason: '委譲の設定の保存の履歴（いつ・どの層・何を・どこから）。変更のたびに 1 行足すだけで、遅い保存や DB を待たせない。古い版の画面の上書きを後から調べるため。キー・トークンは持たない' },
  ] },
  { file: 'core/computer-use/shots.mjs', sites: 2, targets: [
    { name: 'computer-use/shots.json', limit: '1 会話あたり MAX_SHOTS_PER_SESSION=300、合計 MAX_SHOTS_BYTES=1GiB で古い順に消す', reason: 'スクリーンショットの索引。画像の合計の上限で行数も間接的に抑えられる' },
    { name: 'computer-use/shots/<id>.jpg', limit: '1 枚 1 ファイル', reason: '成果物（書き換えない）' },
  ] },
  { file: 'core/chrome/close-window.mjs', sites: 1, targets: [
    { name: 'uploads/chrome-window/<会話の SHA-256>/<時刻>-<UUID>.(png|jpg)', limit: '1 枚 MAX_IMAGE=10MiB。窓を閉じるたびに 1 枚を追加し、会話の削除で消す', reason: '閉じた窓の静止画。会話の present にはパスだけを記録する' },
  ] },
  { file: 'core/chrome/window-shots.mjs', sites: 1, targets: [
    { name: 'uploads/chrome-window/<会話の SHA-256>/<元のファイル名>', limit: '分岐した会話へ 1 枚ずつ複製（元の 1 枚は close-window.mjs の MAX_IMAGE=10MiB 以下）。会話の削除で消す', reason: '分岐した会話の閉じた窓の静止画。元の会話を消してもパスが残るよう、複製を持たせる' },
  ] },
  { file: 'core/chrome/input.mjs', sites: 1, targets: [
    { name: '(置き場の外) os.tmpdir() の pleiad-browser-input-*/<ファイル名>', limit: '1 回の選択で合計 8 MiB まで。失敗したらすぐ、入力を閉じたら消す', reason: 'スマホの映像からファイルの選択に渡すファイル（DOM.setFileInputFiles はパスしか受けない）。データ置き場には書かない' },
  ] },
  { file: 'core/browser-unify-listeners.mjs', sites: 1, targets: [
    { name: 'page-ports.json', limit: '固定（{ pages, isolated }）', reason: 'ファイルのページと隔離のリスナーの port。次の起動でも同じ port を試し、開いたページのタブの URL を変えないための控え。port が変わったときだけ書く' },
  ] },
  { file: 'core/isolated-origins.mjs', sites: 1, targets: [
    { name: 'page-secrets.json', limit: '固定（32 バイトの key 1 つ）', reason: 'アプリの出どころの印と HTML の鍵を閉じる秘密。無い・壊れているときに作り直すだけで、通常は読むだけ' },
  ] },
  { file: 'core/context-bases.mjs', sites: 1, targets: [
    { name: 'context-bases.json', limit: 'CONTEXT_BASES_LIMIT=50 件（作業場所 × モデル）', reason: '委譲の子の固定の部分（最初のリクエストの文脈）の直近の値。自動圧縮の閾値の見積もり' },
  ] },
  { file: 'core/context-runtime.mjs', sites: 1, targets: [
    { name: 'context-snapshots/<hash>.txt', limit: '内容アドレス。同じ中身は 1 つ（flag wx）', reason: '会話に固定した指示の本文。書き換えない' },
  ] },
  { file: 'core/viz-bundle.mjs', sites: 3, targets: [
    { name: 'viz-blobs/.swept', limit: '固定（時刻のミリ秒 1 つ。片付けのたびに上書き）', reason: '起動の片付けを終えた時刻。前の片付けから 7 日は、記録のファイルを全部読む片付けをしないために読む。無い・壊れていれば毎回片付ける' },
    { name: 'viz-blobs/<sha256>（一時ファイル <sha256>.<乱数>.tmp から名前を変える）', limit: '内容アドレス。束は 200 ファイル・32 MiB・1 ファイル 8 MiB まで。同じ中身は 1 つ', reason: '可視化の束の中身と目録。書き換えない。記録に名前が出ないものは起動の片付けで消す' },
  ] },
  { file: 'core/agent-browser.mjs', sites: 3, targets: [
    { name: 'agent-browser/<hash>/agent-browser.json', limit: '固定（{ cdp }）', reason: 'エージェントのブラウザー（Chrome の中継）の接続先。ターンごとに上書き' },
    { name: '(置き場の外) %TEMP%/ply-ab-<hash> の <セッション名>.config・<セッション名>.ply-prestart', limit: '固定（16 桁の指紋・pid）', reason: 'Windows で agent-browser のデーモンを先に起こすときの、CLI が見る設定の指紋と、先に起こした印。デーモンを起こすたびに上書き' },
  ] },
  { file: 'core/hooks-unify.mjs', sites: 2, targets: [
    { name: 'hooks-runtime/hook-adapter-<hash>.mjs', limit: 'アダプターごとに 1 つ。コードの複製', reason: '生成したコード' },
    { name: 'hooks-runtime の runs.jsonl（.1 へ入れ替える）', limit: '入れ替えで 2 世代まで', reason: '別プロセスのアダプターが追記する記録の世代交代' },
  ] },
  { file: 'core/hook-adapter.mjs', sites: 2, targets: [
    { name: '(置き場の外) os.tmpdir() の pleiad-hook-stop-*.json、アダプターの runs.jsonl への追記', limit: '固定の小ささ／追記', reason: 'データ置き場ではない。別プロセスで動くアダプター' },
  ] },
  { file: 'core/folder-uploads.mjs', sites: 7, targets: [
    { name: 'uploads/…（manifest.json と、利用者が選んだ作業フォルダーへの写し）', limit: '手元のフォルダーの送信 1 回につき 1 組。7 日触られなければ掃除する', reason: '成果物と送信の途中の台帳。作業フォルダーへの書き込みは置き場の外' },
  ] },
  { file: 'core/git-info.mjs', sites: 1, targets: [
    { name: '(置き場の外) os.tmpdir() の pleiad-index-*', limit: 'git の索引 1 つの写し。呼び出しごとに作って消す', reason: '作業場所の git の索引を汚さずに差分を取るための一時ファイル（作業ツリーの撮影 snapshotTree と、ステージ済みの tree を読む indexTree の 2 か所が、写す関数 copyIndex 1 つを通る。写しには元の index の更新時刻も移す）' },
  ] },
  { file: 'desktop/agent-browser-bin.cjs', sites: 1, targets: [
    { name: 'agent-browser-bin/agent-browser(.exe)', limit: '同梱の実行ファイル 1 つ。大きさが違うときだけ写し直す', reason: '開発時（未パッケージ）に実行ファイルを置き場へ写す。書き換えない成果物' },
  ] },
  { file: 'desktop/runtime.cjs', sites: 13, targets: [
    { name: '(置き場の外) %LOCALAPPDATA%/agent-host-runtime の store/<sha256>・app/<版>（store へのハードリンク）・node/<版>/pleiad-node.exe・agent-browser/<版>', limit: '今の版を含む 3 版（KEEP_TREES）。2 版目からは変わった分だけ増える（約 107 MB・4,000 ファイルが 1 版目、変わった分は数 MB）。使われなくなった版・どの木にもリンクされない実体は掃除（cleanup）が消す', reason: '無停止の更新で、更新に止められない版ごとの実行場所を組む。中身のハッシュで 1 度だけ置き、書き換えない成果物（置いてから rename）。データ置き場には書かない' },
    { name: '(置き場の外) 実行場所の app/<版>/.runtime.json・runtime-node.txt', limit: '固定の小ささ（版・ビルド・組んだ時刻・Node の置き場の名前）。版ごとに 1 組', reason: '組み終えた木の印と、起動口（bin/pleiad.cmd）が読む Node の置き場の名前。組み立ての最後に書く' },
    { name: '(置き場の外) 実行場所の cli/pleiad-node.exe・pleiad-cli.mjs・cli-current.txt', limit: '固定 Node と起動スクリプト 1 組・1 行の版ポインター', reason: '外の AI の MCP・CLI 設定が更新で止まらない固定起動口を参照する。起動口は中身が変わった時だけ一時ファイルから置き換え、pointer はサーバー起動後に置き換える' },
  ] },
  { file: 'desktop/panel-window.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData/panel-window.json', limit: '最後の位置と大きさ、ディスプレイ ID の 1 件（数値 5 個）', reason: '右パネルを前と同じ場所に開くため、閉じるたびに上書きする' },
  ] },
  { file: 'desktop/call-window.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData/call-window.json', limit: '最後の位置と大きさ、ディスプレイ ID の 1 件（数値 5 個）', reason: '通話の別窓を前と同じ場所に開くため、閉じるたびに上書きする' },
  ] },
  { file: 'desktop/server-port.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData の、前回のポート', limit: '固定（{ port }）', reason: '画面の origin を保つための印' },
  ] },
  { file: 'desktop/updates.cjs', sites: 2, targets: [
    { name: '(置き場の外) Electron の userData の、更新の設定', limit: '固定（チャンネル・自動確認・自動ダウンロード・最後の版）', reason: '更新の設定。一時ファイルに書いて置き換える' },
  ] },
  { file: 'desktop/main.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData/update-restart-notice', limit: '更新依頼の UUID または固定の 1 文字', reason: '次の起動で画面に更新を知らせ、実行した更新依頼の結果を照合する' },
  ] },
  { file: 'desktop/mac-migration.cjs', sites: 3, targets: [
    { name: '秘密のファイル（mcp-secrets.json など。userData/remote-hosts/secrets.json）', limit: '既にあるファイルと同じ大きさ（項目の暗号文を新しい鍵で書き直すだけ。増えない）', reason: 'mac の N+1 で旧い鍵の暗号文を新しい鍵に替える（1 回だけ。印は secret-key-migration.json）。一時ファイルに書いて rename する' },
    { name: '<秘密のファイル>.legacy-key.bak', limit: '書き直すファイルごとに 1 つ（既にあれば書かない）。元のファイルと同じ大きさ', reason: '書き直す前の写し。旧い鍵のままの暗号文で、入れ直しになったときの手がかり' },
    { name: '(置き場の外) Electron の userData/secret-key-migration.json・mac-identity-cleanup.json', limit: '固定の小ささ（done・結果・試行の数・時刻）', reason: '書き直しと片付けを 1 回で終えるための印' },
  ] },
  { file: 'desktop/lifecycle.cjs', sites: 2, targets: [
    { name: 'desktop-lifecycle/<uuid>.json', limit: '適用・再起動の依頼ごとに 1 ファイル。依頼番号・版・起動情報・結果だけで、エラー文は 500 文字まで。決着後 30 日で削除', reason: '本体とサーバーが止まる前に記録し、再接続後の結果照会と同じ依頼の二重実行防止に使う。サーバーの停止中も本体から結果を記録できる' },
    { name: 'desktop-lifecycle/<uuid>.json.invalid', limit: '壊れた記録ごとに 1 ファイルを移動。30 日で削除', reason: '壊れた記録を照合から外し、同じ依頼番号で停止が再実行されるのを防ぐ' },
  ] },
  { file: 'desktop/browser-partition-cleanup.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData/browser-partition-cleared', limit: '固定の小ささ（{ done, attempts }）', reason: '前の版の内蔵ブラウザーの保存領域を消した印。2 回目の起動から何もしないため' },
  ] },
  { file: 'desktop/update-log.cjs', sites: 2, targets: [
    { name: '(置き場の外) Electron の userData の logs/updater.log と、1 世代前の updater.log.old', limit: 'MAX_BYTES=1MB を超えたら .old へ回す（2 つで約 2MB まで）', reason: '更新ライブラリーの記録。1 行ずつ追記し、回すときは名前を替えるだけ', appendOnly: true },
  ] },
  { file: 'desktop/desktop-log.cjs', sites: 3, targets: [
    { name: '(置き場の外) Electron の userData の logs/desktop.log と、1 世代前の desktop.log.old', limit: 'MAX_BYTES=1MB を超えたら .old へ回し、rename 失敗時は先頭から書き直して約 2MB までに収める', reason: 'renderer の終了・読み込み失敗・無応答・子プロセスの終了の記録。1 行ずつ同期追記し、回すときは名前を替える（失敗時のみ先頭書き換え）', appendOnly: true },
  ] },
  { file: 'desktop/remote-hosts.cjs', sites: 1, targets: [
    { name: '(置き場の外) Electron の userData の remote-hosts[-dev]/settings.json', limit: '固定の小ささ（{ plus: { use } } などリモート設定のみ）', reason: '端末のリモート設定（公式の中継を使うか等）。変更時に丸ごと書く' },
  ] },
  { file: 'desktop/mac-bridge.cjs', sites: 4, targets: [
    { name: '(置き場の外) Electron の appData/Pleiad/bridge/stage/ の update.zip と extracted/', limit: '更新の zip 1 つ（配布物の大きさ。同じ版は取り直さない）と、その展開 1 つ。確かめに落ちたら stage/ ごと消し、入れ替えが終われば消える', reason: 'mac の橋（#134）。別の bundle id の新しい版を、electron-updater を通さずに取って署名を確かめるための作業場所。確かめた後だけ入れ替える。印（下）は stage/ の外に置き、取り直しで消えない' },
    { name: '(置き場の外) Electron の appData/Pleiad/bridge/bridge-admin-guidance.json（失敗の印 bridge/bridge-failed.json も入れ替えのスクリプトが同じ場所へ書く）', limit: '固定の小ささ（{ version, at } の 1 件、数百バイト以下）。案内を出す版ごとに上書きし、別の版では読み捨てる', reason: '管理者が要る入れ先で DMG の案内を出した版（同じ版の案内を繰り返さない）。bridge/ の中に置くのは、直下だと identity-move が中途半端な新フォルダーと見なして脇へ置くため（PRESERVED_ENTRIES は legacy-app と bridge だけ）' },
    { name: '(置き場の外) Electron の appData/Pleiad/legacy-app/.swap-in-progress.json', limit: '固定の小ささ（{ target, at } の 1 件、数百バイト以下）。入れ替えのたびに上書きし、成功か、入れ先が残ったとき消す', reason: '入れ替え中の記録（入れ先の path）。起動時の復元は、この記録があるときだけ、記録の入れ先へ旧い版を戻す（入れ替えの入れ先と戻す先がずれないため）' },
    { name: '(置き場の外) Electron の appData/Pleiad/legacy-app/Pleiad.app → 記録の入れ先（/Applications か ~/Applications の Pleiad.app）', limit: '入れ先が無いときだけ 1 回の rename（コピーせず動かすだけで増やさない）', reason: '入れ替えが途中で止まったとき、起動時に旧い版を入れ先へ戻す' },
  ] },
  { file: 'desktop/identity-move.cjs', sites: 6, targets: [
    { name: '(置き場の外) Electron の appData/Pleiad の legacy-app・bridge（mac の橋の置き場）の退避と戻し', limit: '移行時に 2 回の rename（退避 1 回・戻し 1 回。中身は増やさない）', reason: '#134 mac の橋の旧い版・作業場所が、中途半端な新フォルダーの退避（.stray-）に巻き込まれないように、移動の間だけ脇に置く' },
    { name: '(置き場の外) Electron の appData/Pleiad（agent-host からの移動）と Pleiad.stray-<時刻>（中途半端なフォルダーの退避）', limit: '移行時に rename 1 回（退避は中途半端な新フォルダーがあったときだけ 1 回。元のフォルダーを動かすだけで増やさない）', reason: 'userData を旧い名前（agent-host）から新しい名前（Pleiad）へ移す。SQLite DB 起動前の冷えた起動時に実行するため DB の行にはできず、中途半端なフォルダーも壊さないよう退避する' },
    { name: '(置き場の外) Electron の userData/pleiad-identity.json', limit: '固定の小ささ（{ movedFrom, at, version } の 1 件、数百バイト以下）', reason: 'userData の移行完了と出来上がりの印。SQLite DB 起動前の冷えた起動時に参照するため DB の行には置けない。移行時に 1 回だけ書く' },
    { name: '(置き場の外) Electron の userData/pleiad-move-retry.json', limit: '固定の小ささ（{ code, at, version } の 1 件、数百バイト以下）', reason: 'rename が EPERM・EBUSY 等で失敗したときに旧い userData に残す再試行の印。SQLite DB 起動前の冷えた起動時の処理のため DB の行には置けず、移行成功後に削除する' },
  ] },
  { file: 'core/bots/store.mjs', sites: 3, targets: [
    { name: 'bots.json', limit: 'bot の定義。人が 1 件ずつ作る（1 件の大きさは NAME_MAX=32 字・PERSONA_MAX_CHARS=6000 字・FOLDERS_MAX=20・SEND_TARGETS_MAX=100。件数の上限はコードに無いが、通常は数個から数十）', reason: '設定の台帳。増え方は利用量ではなく利用者の操作に比例する' },
    { name: 'bots.memory-seeded（bots.json の隣の印）', limit: '固定の小ささ（写し終えた時刻の 1 行）。1 つの置き場に 1 ファイルで、1 回だけ書く', reason: '全体の記憶の設定を bot ごとへ写し終えた印。旧版が bots.json を書き直しても、止めた bot が全体の設定から ON に戻らないようにする' },
    { name: 'bots.workspaces.json（bots.json の隣の控え）', limit: '組織の bot 1 件につき 1 行（bot の id と tenant の id）。組織の bot が無ければファイルごと消す', reason: 'bot のワークスペースの控え。旧版が bots.json を書き直して欄が消えても、読むときに戻す。bots.json と同じく利用者の操作に比例する' },
  ] },
  { file: 'core/bots/resting.mjs', sites: 2, targets: [
    { name: 'channels/resting.json', limit: '休んでいる bot（bot ごとに 1 件・知らせた場所）と送信待ち（KEEP_WAITING=200 件まで）', reason: '休憩中と、休みの間に届いた @ の送信待ちを、開き直しても残すための記録。変更のたびに丸ごと書くが、大きさは bot の数と 200 件に収まる' },
    { name: 'channels/resting.json.unreadable', limit: '1 つ（読めない resting.json を名前を変えて残す。次の分は上書き）', reason: '読めない・知らない版の resting.json を、次の保存で上書きする前に残すため。中身は書き足さない（rename だけ）' },
  ] },
  { file: 'core/bots/service.mjs', sites: 1, targets: [
    { name: 'uploads/bot-icons/<botId>-<random>.(png|jpg|webp)', limit: 'マジックバイトを確かめた PNG・JPEG・WebP を ICON_INPUT_MAX=1MiB まで写す。画面からの画像は送信前に 256×256 WebP に縮小する。bot ごとに現行の 1 枚だけ保持する', reason: 'bot の画像アイコンの写し。保存成功後に古い写しを消す' },
  ] },
  { file: 'core/routines/store.mjs', sites: 1, targets: [
    { name: 'routines.json', limit: 'ルーティンの定義と最後に動いた時刻（last）。人が 1 件ずつ作る（1 件は NAME_MAX=80 字・PROMPT_MAX=12000 字。件数の上限はコードに無いが、通常は数個から数十）', reason: '設定の台帳。発火のたびに last を書き直すが、行は定義の数しか無い' },
  ] },
  { file: 'core/bots/inbox.mjs', sites: 1, targets: [
    { name: 'channels/inbox.json', limit: '送り終えた（sent）・結果不明（unknown）は新しい KEEP_DONE=100 件だけ。pending・delivering は配り終えると sent になる一時のもの', reason: 'bot へ届ける前の出来事の保存（保存できなければ受け付けない）。件数は一時の数と 100 に収まる' },
  ] },
  { file: 'core/channels/store.mjs', sites: 3, targets: [
    { name: 'channels/index.json', limit: 'チャンネル・DM の定義と既読の印（channels と reads）。チャンネルを作るのは人と AI で、件数の上限はコードに無いが、通常は数個から数十', reason: '設定の台帳。投稿は入れない（投稿は下の追記ログ）' },
    { name: 'channels/thread-statuses.json', limit: 'チャンネルごとのスレッドの状態の組（チャンネルの数。組の中の状態は 100 個まで）と、前の版のワークスペースごとの組（読むだけ）と、読み替えの印の数 1 つ', reason: '設定の台帳。チャンネルの数に比例し、チャンネルを消すと組も消す。index.json の外に置く（前の版が index.json を書き直しても消えないように）。変更のときだけ丸ごと書く' },
    { name: 'channels/<channelId>.jsonl', limit: '投稿・編集・削除・リアクションの操作の数（1 行 1 操作）', reason: 'チャンネルの正本。追記だけで、1 投稿の保存が 1 行の追記。読むときに畳む', appendOnly: true },
  ] },
  { file: 'core/memory/store.mjs', sites: 2, targets: [
    { name: 'memory/bots/<botId>.md', limit: '層ごとの記憶の件数（1 件は MEMORY_TEXT_MAX=300 字。層の件数の上限はコードに無い）', reason: '記憶の正本は人が読んで直せる markdown（全 bot 共通の層は無くした）。変更のたびに 1 層を丸ごと書く。DB の行へ移すと、人が直せる形をやめることになるので、別の決定が要る', unbounded: true },
    { name: 'memory/log.jsonl', limit: '記憶の変更（add・edit・forget・unforget）の数', reason: '変更の記録（rev・墓石）。追記だけで、1 変更が 1 行', appendOnly: true },
  ] },
  { file: 'core/hooks-config.mjs', sites: 2, targets: [
    { name: '(置き場の外) 利用者の ~/.claude・~/.codex・プロジェクトの hooks 設定', limit: '利用者の設定ファイル', reason: 'データ置き場ではない' },
  ] },
  { file: 'core/mcp-config.mjs', sites: 2, targets: [
    { name: '(置き場の外) .mcp.json・~/.claude.json・~/.codex/config.toml', limit: '利用者の設定ファイル', reason: 'データ置き場ではない' },
  ] },
  { file: 'core/image-import.mjs', sites: 1, targets: [
    { name: 'uploads/<会話>/<時刻>_<名前>.(png|jpg|gif|webp|avif)', limit: '1 枚 IMPORT_MAX_BYTES=10MiB・同時 IMPORT_MAX_ACTIVE=6 件・1 回の貼り付けで 20 枚（貼る側）。先頭のバイトを確かめた画像だけ', reason: '貼り付けた HTML の画像の写し。添付と同じ置き場で、書き換えない（同名は枝番）' },
  ] },
  { file: 'core/server.mjs', sites: 5, targets: [
    { name: 'compaction-schedule.json', limit: '予約中の会話の数。猶予 8 分で捨てる一時のもの', reason: '自動圧縮の予約の台帳' },
    { name: 'onboarding.json', limit: '固定', reason: '初回表示済みの印とセットアップ結果' },
    { name: 'uploads/<会話>/<時刻>_<名前>', limit: '添付 1 つ 1 ファイル（ATTACH_MAX_BYTES=100MiB）', reason: '成果物（書き換えない）' },
    { name: '(置き場の外) PLEIAD_COMPUTER_LOG', limit: 'テスト用の環境変数が指すファイルへの追記', reason: 'テストの確認用。既定では書かない' },
  ] },
];
