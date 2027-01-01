// host <-> core のプロトコル。
// 互換のある追加は番号を据え置き、既存メッセージの意味が変わるときに上げる。
//
// v2: `sdk`（生の SDK メッセージ素通し）を廃止し、正規化イベントに置き換えた。
//     バックエンドを跨いで同じ形で流れる（docs/specs/host.md）。
// v3: 状態グループのアイコン（setStatusIcon / statusIcon、listStatuses に icon）、
//     runTurn の status（新規セッションに最初から状態を付ける）、lineage（系譜）、
//     text.end の uuid（走っている最中の発言から分岐できるように）。
// v4: 待ちカードを waitingCards の一覧で配信する。
export const PROTOCOL_VERSION = 4;

// ホストの状態の語（HostState）。画面・Plus・スマホはこの語に合わせる（正本は web/host-state.mjs。web は core を読めないので、ここは再公開）
export { HOST_STATE_WORDS, hostStateOf, isHostState } from "../web/host-state.mjs";

/**
 * イベントに sessionId を付ける。全イベントに sessionId が付く（無いものは null）のが契約。
 * バックエンドが書かなかったものだけターンの id で補う。**明示的な null は残す**
 * （statusIcon のようにセッションに紐づかないことを null で表すイベントがある。
 * `??` で埋めると、そのターンのセッションのものとして届いてしまう）。
 */
export function stampSessionId(event, fallback) {
  return { ...event, sessionId: event.sessionId !== undefined ? event.sessionId : fallback ?? null };
}

// server -> client
export const READY = "ready";   // { protocolVersion, version（アプリの版）, build（ビルドの短いハッシュ。開発は null）, homeDir, resumedTurn, startedAt（サーバーの起動時刻 ms）, now（送った時のサーバーの時刻 ms。画面が端末の時計とのずれを補う）, locale, notify（スマホへの通知に対応していれば 1） }。version・build が画面を配った版と違えば、画面は 1 回だけ読み直す（protocolVersion は変えない）
export const EVENT = "event";
export const RESPONSE = "response";

export function commandResponse(id, ok, payload, { bulk, code, extra } = {}) {
  if (bulk) return { kind: RESPONSE, id: id ?? null, ok, bulk };
  if (ok) return { kind: RESPONSE, id: id ?? null, ok, result: payload };
  return { kind: RESPONSE, id: id ?? null, ok, error: payload, ...(code ? { code } : {}), ...extra };
}

export function eventFrame(event) {
  return { kind: EVENT, event };
}
export const ERROR = "error";

// client -> server
export const COMMAND = "command";

// server.mjs に case を足したらここにも足す。無いコマンドはサーバーが黙って捨て、テストの cmd は応答待ちのまま止まる
export const COMMANDS = new Set([
  // 操作の一覧（core/ops/）の汎用の口。新しい機能はこの 1 つで足し、ここには足さない
  'invoke',   // { op, args } -> その操作の返り値。失敗は code（NOT_FOUND・INVALID・READ_ONLY_MODE・NEEDS_UI・NEEDS_APPROVAL など）と、INVALID のとき issues: [{ path, code, message }]
  'agentTasks', 'agentTaskInstructions', 'cancelAgentTask',
  'retryAgentTask',             // { taskId, candidate: 'backend:model', account?, stop?, approved? } -> { task } | { confirm: { agent, mode } }。Claude の account は選んだ認証（'' はログイン中）。委譲カードの「別の候補でやり直す」
  // 委譲先の自動選択（core/delegation-routing.mjs。docs/specs/host.md）。自動選択に使うキーは返さない（hasKey だけ）
  'delegationRouting',          // { refresh? } -> { settings, defaults, difficulties, signals, conversationEfforts, key: { hasKey, via, keyRef }, limit, storage, warnings, candidates, accounts }
  'setDelegationRouting',       // { settings } -> 同上。prefs.json の delegationRouting に重ねて保存（null の項目は既定に戻す）。不正なら全体を断る
  'setApiKey',          // { id?, provider, label?, key } -> { id }（id があれば値の差し替え）。キーは返さない。人だけ（秘密の値）
  'deleteApiKey',       // { id } -> { id, affected }。使っていた自動選択・wait_until の問いは「使わない」に、接続先はキー無しになる
  'setApiKeyUse',       // { use: judge:routing|computer:decider, id|null } -> { use, id }。使うキーを選んだときから外部へ送り始める
  'resolveApiKeyGuide', // { keep: id|null } -> { merged }。移行の案内への答え（まとめる / このままにする）
  'providerUsage', // { backend } -> subscription quota + locally recorded usage（Claude はアカウントを登録していれば quota.accounts にアカウントごと）
  'cliSelectionStatus', 'cliSelectionProbe', 'cliSelectionSelect', 'cliSelectionSwitchNow', // エージェントの実行ファイルの選択（設定 › エージェント設定。backend を渡す）
  'cliUpdate',           // { backend } -> cliSelectionStatus と同じ形。今使っている実行ファイルを更新し、終わってから返る（途中の状態は cliSelection イベント）
  // Claude のアカウント（会話ごとに選ぶ。アカウントごとの専用フォルダのログイン。core/claude-accounts.mjs）
  'claudeAccounts',      // {} -> { accounts: [{ id, name, usageLogin, usageExpired, connectors? }] }
  'saveClaudeAccount',   // { id, name } -> 名前の変更（追加は claudeLoginStart の name とログイン）
  'deleteClaudeAccount', // { id } -> 一覧から消す（専用フォルダも）。選んでいた会話は次の送信でエラーになる
  // アカウントの認可を Pleiad から行う（core/claude-login.mjs）。進み具合は claudeLogin イベント。一度に 1 つだけ（始めると前のものは取り消す）
  'claudeLoginStart',    // { kind?: usage-login, accountId?, name?, open? } -> { loginId }。accountId 無しなら name の新しいアカウント（ログインが済んだときだけ登録）
  'claudeLoginCode',     // { loginId, code } -> {}。ブラウザーに表示されたコードを CLI へ渡す
  'claudeLoginCancel',   // { loginId } -> {}
  // 互換の接続先（エージェントごと。会話ごとに選ぶ。core/compat-endpoints.mjs）。キーは返さない
  'compatEndpoints',        // { agent? } -> { endpoints: [{ id, agent, kind, name, baseUrl, auth, hasKey, roles, models, modelInfo, options, lastCheck, isDefault, ready }], defaults, storage }
  'compatEndpointCheck',    // { input, id? } -> { ok: true, receipt, auth, latencyMs, models, modelInfo, lines } | { ok: false, error, lines, code }。本物の 1 リクエストで確かめる
  'compatEndpointSave',     // { input, receipt, id? } -> { id }。確認の受領証が今の接続情報と合うときだけ保存する
  'compatEndpointRecheck',  // { id } -> { ok, lines?, error? }。保存済みを確かめ直して結果を記録する
  'compatEndpointDelete',   // { id } -> 一覧。キーも消す。選んでいる会話は次の送信の前に選び直しを求める
  'compatEndpointDefault',  // { agent, id } -> 一覧。新しい会話の既定（'' = 公式）
  // リモート（ホスト側。core/remote/connector.mjs、docs/specs/remote-relay.md）。どの画面からも触れる（全権限）。秘密・トークンは返さない
  // スマホ・この PC への通知（core/notify）。presence は各画面の「いま見ている会話」、notifyRegister は中継越しのスマホの通知鍵と設定の登録
  // Pleiad Plus（core/plus/）。状態は plusStatus イベントで全接続へ。トークンは返さない
  'plusStatus',           // { refresh? } -> PlusStatus（{ available, state, needsUpdate, signedIn, login, account, email, reachable, error, urls, host, checkedAt }）。操作 plus.status と同じ
  'plusBillingRefresh',   // { reconcile } -> PlusStatus。購入確認またはブラウザーからの復帰。
  'plusSettingsLink',     // { section, kind, theme, tenantId?, tab? } -> { url }（section は organization・billing・payment・storage。tab は organization で開く節）、または section: 'navigation' で設定一覧の表示情報を取得。
  'plusLogin',            // {} -> { started: true }。外のブラウザーでログインを始める。人だけ
  'plusLoginCancel',      // {} -> PlusStatus。進行中のログインをやめる。人だけ
  'plusLogout',           // {} -> PlusStatus。人だけ
  'plusAvatarSet',        // { image: base64（256×256 の WebP か JPEG、100 KB まで） } -> { avatarVersion }。プロフィール画像を置く・替える。人だけ
  'plusAvatarGoogle',     // {} -> { avatarVersion }。Google の写真を 1 回だけ写して置く（無ければ conflict）。人だけ
  'plusAvatarDelete',     // {} -> { avatarVersion: null }。プロフィール画像を消す。人だけ
  'plusProfileSet',       // { displayName: string | null } -> { displayName }。表示名を変える（null・空で初期値に戻す）。人だけ
  'remotePcWorkspaces',   // { pcHostId, tenantId?, enabled? } -> { workspaces }
  'workspaceHosts',       // {} -> { workspaceId, localShared, localAccepts, pcNotAllowed, hosts, pending? }（ペアリング端末には接続中の PC の状態だけ、hosts は空。pending はログインを読み終える前）
  'sharedHostPolicy',     // {} -> { cloud, consented, consentAt, workspacesError, workspaces: [{ id, name, folders, secrets }] }（設定 › 共有。ホストの画面の人だけ）
  'sharedHostPolicySet',  // { consent? } | { tenantId, folders, secrets } -> sharedHostPolicy と同じ形。同意と、ワークスペースごとに使ってよい作業フォルダー・秘密情報の id
  'presence',             // { visible, sessionId } -> 'ok'。見ている会話を知らせる（変わるたびと 1 分ごと）
  'notifyStatus',         // {} -> { pc: { done, reply, failed }, devices: [{ id, name, platform, connected, notify: { registered, enabled, muted, lastSentAt } }], relayConnected }（devices はスマホだけ）
  'setNotifyPc',          // { done?, reply?, failed? } -> notifyStatus。notifyStatus イベントで全接続へ
  'setNotifyDevice',      // { id, muted } -> notifyStatus。ホスト側でスマホ 1 台への通知を止める
  'notifyRegister',       // { key（base64url の 32 バイト）, settings } -> { registered, enabled, muted, lastSentAt }。端末の画面（中継越し）からだけ
  'remoteStatus',          // {} -> RemoteStatus（{ enabled, configured, relayUrl, hasEnrollSecret, hostName, hostId, connection, pairing: { offer, requests }, devices, storage }）
  'setRemoteSettings',     // { enabled?, relayUrl?, enrollSecret?, hostName?, plusConnect? } -> RemoteStatus。enrollSecret は省けば残し、'' で消す
  'remotePairingStart',    // {} -> { payload, expiresAt, hostId, hostName }。payload は QR とコピーに使う pleiad://pair?... の文字列（5 分・1 回）
  'remotePairingCancel',   // {} -> RemoteStatus。入場券を取り下げる
  'remotePairingApprove',  // { id } -> 追加した端末 { id, name, platform, app, createdAt, lastSeenAt, connected, connections }
  'remotePairingDeny',     // { id } -> RemoteStatus
  'remoteRevoke',          // { id } -> RemoteStatus。鍵を取り消した鍵に書き、一覧と中継から消し、つながり中のチャネルを切る。この端末が許可した端末も一緒に取り消す（端末からもできる）
  'remoteRevokedHide',     // { key } -> RemoteStatus。取り消した端末を一覧から消す（鍵は通さないまま）
  'remotePlusRequestsResume', // {} -> RemoteStatus。続けて断ったので止めていた、公式の中継からの申し込みを再開する（RemoteStatus.plus.paused を消す）。ホストの PC の画面だけ
  'plusCloudStoppedRead',  // { tenantId|null, hostId?, kind, params? } -> 止まったクラウドの読み取り（Plus stopped-read の本文。起こさない）
  'plusHostRebind',        // {} -> RemoteStatus。この PC の hostId がほかのアカウントに取られているとき、ホストの鍵を作り直して端末を全部取り消し、Plus へ登録し直す。人だけ
  'setRemoteResident',     // { sleep?: 'working'|'off' } -> RemoteStatus。常駐の設定（§6.3。RemoteStatus.resident に { available, keepRunning（いつも true）, sleep }）。前の版の keepRunning は受けて捨てる
  'contextSettings', // { cwd? } -> { defaults, places: [{ id, path, kinds: { <kind>: { value, override, from } }, roots, overrides, current }] } 種類ごとの設定と継承（core/context-settings.mjs）
  'slashSkills',     // { cwd } -> 入力欄「/」の候補。コンテキスト画面と同じ探索結果からのスキル一覧（説明文付き）
  'sessionContext', // { sessionId } -> { report, owners, pinned, changed, startedAt, refreshedAt, removedMcp, added, plyParts } この会話が読み込んだ記録。固定された会話では今のファイルと突き合わせる。added は Pleiad が入れた指示、plyParts は Pleiad が足した文の量 [{ id, tokens }]（どちらも直前のターン）
  // Pleiad の指示（core/pleiad-instructions.mjs）。担当によらず pleiad_agents を持つ会話へ毎ターン入る。すべての場所に共通
  'plyInstructions',    // {} -> { items: [{ id, tag: 'default'|'linked'|null, modified, name, body, target, agents, on, tokens }], total, routing }（文は画面の言語）
  'setPlyInstructions', // { action: 'save'|'toggle'|'delete'|'reset'|'order', … } -> 同上。prefs.json の plyInstructions に保存。始まっている会話にも次のターンから効く
  'refreshContext', // { sessionId } -> 開始後に変わった指示・Skills を、やり取りを引き継いだまま読み込み直す（固定を取り直す）。返答中は不可
  'contextDiff',    // { sessionId } -> { files: [{ path, name, kind, modifiedAt, before, after, beforeMissing, removed }] } 開始時と今の中身
  // git の動き（読み取りだけ）。作業場所は会話の cwd（会話の無い下書きは、使ったことのある場所だけ）。git が無い・git 管理外は git: null
  'gitStatus',      // { sessionId?, cwd?, fresh? } -> { git: { root, linked, branch, detached, head, upstream, ahead, behind, changed, untracked, conflicts, dirty, at } | null }
  'gitPanel',       // { sessionId, only?: 'changes'|'light'|'count' } -> { git, timeline: [{ kind: branch|commit|pr, at, uuid, toolId, branch?, hash?, subject?, number?, url? }], changes: { range: 'uncommitted', files: [{ path, orig?, state: A|M|D|R, add, del, binary, staged?, unstaged? }], total: { files, add, del }, groups?: { staged: [files], work: [files] }, failed? } | null, at } | { git: null }
  'gitDiff',        // { sessionId, path, stage?, commit?, from?, to? } -> { diff: { range, path, hunks: [{ header, lines: [{ t: '+'|'-'|' ', s }] }], binary, truncated } | null }
  'gitHistory',     // { sessionId, limit?, cursor? } -> { history: { root, head, commits: [{ hash, short, parents, author, at, refs: [{ kind: head|branch|remote|tag, name, pleiad?, detached? }], subject }], next } | null }。git log --branches --tags --remotes HEAD --topo-order（refs/pleiad/ は混ぜない）
  'gitCommit',      // { sessionId, hash } -> { commit: { commit: { hash, short, parents, author, at, subject, body }, merge, files: [{ path, orig?, state: A|M|D|R, add, del, binary }], total } | null }
  'gitWorktrees',   // { sessionId, only?: 'list'（git worktree list の 1 回だけ。各行の状態は空で partial: true） } -> { worktrees: { base: { path, branch, head }|null, total, partial?, rows: [{ path, branch, head, detached, locked, prunable, main, here, exists, dirty, ahead, behind, at, kind: here|plain|left|busy|clean, who?, leftover? }] } | null }
  'gitPrs',         // { sessionId, states?: false } -> { prs: [{ number, url, repo, title?, state?: open|draft|merged|closed, checks?: pass|fail|pending, child? }], reason: 'no-gh'|'no-auth'|null }。会話と、委譲した子の会話が作った PR（新しい順）。states: false は gh を呼ばず番号・repo・URL だけ
  'gitWorktree',    // { sessionId, worktree } -> { worktree: { path, head, base, committed: { files, total }, uncommitted: { files, total }, failed } | null }
  // worktree。作る・消すのはサーバーが決めた置き場・ブランチだけ（画面から任意のパスを受けない）
  'worktreeCheck',  // { sessionId?, backend?, mode? } -> { git, current: { id, branch, path, origin, … } | null, conflicts: [{ sessionId, title, child }], canSplit }。同じリポジトリで書き込み中の別の会話（読むだけの会話・git 管理外では出さない）
  'worktreeSplit',  // { sessionId? } -> { worktree: { id, branch, path, origin, … }, cwd }。今の作業場所の隣に worktree を作る。cwd の予約は画面が setTurnSettings で行う
  'worktreeDiscard', // { id } -> { action }。予約を取り消したときなど。使っていなければ片付ける（変更があれば残る）
  'worktreeKeep',   // { id, kept } -> { id, kept }。右パネルの「残す」
  'worktreeArchive', // { id } -> { action, ref?, why? }。退避の隠し ref に作業ツリー全体を撮ってから消す
  'worktreeRestore', // { ref } -> { worktree, cwd }。退避した作業場所を作り直す（右パネルの「元に戻す」）
  'setSessionMcp',  // { sessionId, name, removed } -> この会話だけ外部 MCP を外す（pleiad_context に出さない）/ 戻す。次のターンから効く
  'agentMcp',       // { cwd } -> { agents: { claude|codex: [{ name, transport, endpoint, command, path, scope, disabled }] } } 各エージェントの登録（読むだけ）
  'nativeInstructions', // { cwd, backend } -> { cwd, agent, entries: [{ id, name, path, scope, tokens }] | null } エージェント任せの指示を、そのエージェントの規則で探した量（読むだけ）
  'contextFindings', // { sessionId, cwd, backend } -> { duplicates: [{ score, sides: [{ path, scope, root, line, segments: [{ text, common }] }] }], missing: [{ path, scope, line, target, from }], more: { duplicates, missing } } | null 指示の量の面の気になる所（重複・無いパス。読むだけ・保存しない）
  'listMcpConfig', // { cwd, format, scope } -> native path, revision and names (no secrets)
  'readMcpServer', // { cwd, format, scope, name } -> explicitly opened server definition
  'saveMcpServer', // { cwd, format, scope, name, value, revision, mode } -> native registration
  // Pleiad 自身の MCP 登録（担当が Pleiad のときに Pleiad が接続するもの）。秘密の値は返さず、伏せ字（••••）で返す
  'listPlyMcp',    // {} -> { file, revision, servers: [{ name, transport, url, auth, authStatus, ... }], storage: { encrypted, backend, reason? } }
  'readPlyMcp',    // { name } -> { name, value（秘密は伏せ字）, revision }
  'savePlyMcp',    // { name, value, mode: add|edit, revision? } -> { name, oauthReset, registration, storage }。伏せ字のままの秘密は前の値を残す
  'deletePlyMcp',  // { name } -> 登録と秘密を消す。OAuth なら先に失効させる
  'mcpAuthStart',  // { name } -> { url, redirectUri }。ブラウザを開き、完了は mcpAuth イベント（phase: done|error）
  'mcpAuthStatus', // { name? } -> { servers: [{ name, state: signed-in|signed-out|expired|pending|locked|not-oauth, expiresAt?, scope?, client?: dynamic|manual|metadata-document, needsScope?, requiredScope?, message? }], storage }
  'mcpAuthLogout', // { name } -> { revoked, reason? }。revocation_endpoint があれば失効させ、トークンを捨てる
  'mcpReconnect',  // { name, cwd? } -> { status: connected|needs-auth|failed, tools, reason }。今の資格情報で接続を試す
  'renamePlyMcp',  // { name, to } -> { name, from, registration }。秘密・OAuth の状態・ロック名を引き継ぐ
  'importPlyMcp',  // { items: [{ format: claude|codex, scope: user|directory|local, cwd?, name, as?, auth? }], includeSecrets? } -> { results: [{ ok, name, auth, pending, needsLogin?, notes, error? }] }。トークンは流用しない
  'setPlyMcpSettings', // { clientMetadataUrl: https URL | null } -> 設定。Client ID Metadata Document の URL（既定は無し）
  'mcpMatrix', // { cwd?, refresh? } -> { agents: [id], rows: [{ key, name, kind, group, transport, registered, origins, plugin, cells: { <agent>: { state, mode } }, on }], locked, connectors: 'reading'|'ready'|'none' } 外部 MCP の一覧（名前 × エージェント。読むだけ）
  'setMcpAgent', // { name, agent, on, place?, cwd? } -> 外部 MCP を名前 × エージェントで入れる・外す。外すときは確認なし、広げるときは呼ぶ側が先に確かめる
  'setMcpRow', // { name, on, place?, cwd? } -> 外部 MCP の行のスイッチ。オフは鍵の無いオンをまとめて 1 度の保存で外し（鍵つきのオンは残る）、オンはオフにする前の組へ戻す
  'docMatrix', // { kind, cwd?, place? } -> 指示・Skills の一覧（項目 × エージェント。読むだけ）
  'setDocAgent', // { kind, key, agent, on, place?, cwd? } -> 指示・Skills の 1 項目をエージェントごとに入れる・外す
  'setDocRow', // { kind, key?, keys?, on, place?, cwd? } -> 指示・Skills の 1 項目または束をまとめてオン・オフにする
  'revertDocRows', // { kind, keys, place } -> フォルダーで変えた指示・Skills の行を上の設定へ戻す
  'contextScopes', // {} -> 設定 › プラグインのフォルダーの一覧（見つかるか・上のフォルダー・変えた数。読むだけ）
  'removeContextPlace', // { place } -> フォルダーの設定（スキャン場所・指示・Skills・外部 MCP・Hooks）を全部消す
  'repairDocAgents', // {} -> 読めない context-agents.json を context-agents.broken-<時刻>.json へ退避し、表を触る前の動きに戻す
  'setContextSettings', // { place: null|path, kind, value|null } / { place, kind?, roots|null } / { place, add|remove } -> 即時保存し contextSettings と同じ形を返す
  'scanContext', // { cwd, place?: 'default', scope?: 'user' } -> bounded inventory (entries, the home / Git roots and the MCP config file bodies); never launches tools or changes agents
  // Hooks（各エージェントの元の設定ファイル。core/hooks-config.mjs）。コマンドは実行しない。一覧の値は伏せ字
  'scanHooks',    // { cwd?, scope?: 'user', trust? } -> { files: [{ agent, scope, path, status: missing|none|ok|error, count, revision, error? }], entries: [行], events, order, trustPending? }。trust: true で Codex の信頼状態（hooks/list）を重ねる
  'readHook',     // { agent, scope, base?, file, loc: { event, group, handler, name? } } -> 編集のシートを開くときだけ、その handler の command・timeout・async とキーの名前
  'hookTargets',  // { scope, base?, agents? } -> { <agent>: { path, format } | { error } } 追加の書き先
  'saveHooks',    // { items: [{ op: add|edit|delete|enable, agent, scope, base?, file?, revision?, loc?, event, matcher, name?, command, timeout, async, enabled? }], dryRun?, allowReformat? } -> { results: [{ ok, path, before, after, reformatsFile, error? }] }
  'copyHooks',    // { source: { agent, scope, base?, file, loc, revision? }, targets: [{ agent, scope, base?, name?, matcher?, revision? }], dryRun?, allowReformat? } -> { source, results: [{ agent, status: ready|review|blocked, reasons, warnings, event, matcher, name?, path, adapter?, before, after, revision, ok, written?, error? }] }。元の定義はファイルから読み直す
  'sessionHooks', // { sessionId, cwd, backend, trust? } -> { agent, cwd, report, observable, observed: all|pleiad|null, owner, unify（Pleiad がそろえた会話の記録）, runs: [{ phase, hookId, name, event, outcome?, exitCode?, pleiad?, id?, source?, leak?, ms?, at }] }
  // Pleiad の Hooks の登録と担当（<data>/hooks.json。core/pleiad-hooks.mjs）。エージェントの設定ファイルは書かない
  'plyHooks',          // { cwd? } -> { defaults: { value: { owner, disabled } }, place: { value, override, from } | null, hooks: [登録（コマンドは伏せ字）], revision }
  'readPlyHook',       // { id } -> 登録 1 件（元のコマンド）。編集のシートを開くときだけ
  'savePlyHook',       // { value: { id?, name, agent, event, matcher, command, timeout?, async?, targets, matchers?, enabled }, cwd? } -> plyHooks と同じ形と id
  'removePlyHook',     // { id, cwd? } -> plyHooks と同じ形
  'togglePlyHook',     // { id, enabled, cwd? } -> plyHooks と同じ形
  'plyHookPreview',    // { value } -> { targets: { <agent>: { status: ok|blocked, reasons, warnings, event, matcher, adapter } | null } }。保存しない
  'hooksUnifyPreview', // { cwd?, direction: ply|native } -> { stops（止まる／再開する。importable・reasons）, keeps（動き続ける）, registry（登録ごとのエージェント別の渡し方）, owner, scope }
  'setHooksOwner',     // { place: null|path, value: { owner, disabled } | null, revision（確認票）, imports?: [{ id, digest }] } -> plyHooks と同じ形と added。取り込む定義はファイルから読み直し、digest と照合する
  'repairPlyHooks',    // { cwd? } -> plyHooks と同じ形。壊れた hooks.json を退避し、読めた部分だけで書き直す
  // Hook × エージェント（<data>/hooks-agents.json。core/hooks-agents.mjs）。外部 MCP の一覧と同じ形
  'hooksMatrix',       // { cwd?, trust? } -> { agents, labels（列の短い名前）, adopted, revision, place, skipFrom, compat, compatFrom, groups, groupRows: [{ group, from, overridden, overriddenAt? }], changes, places: [{ path, changes }], rows: [{ key, kind, group, agent, scope, event, matcher, command（伏せ字）, root?, rootScope?, from（場所のパス。全体なら null）, overridden, overriddenAt?（cwd が無いとき）, on, unused, switchable, here?, status?, cells: { <agent>: { state, mode, reason?, detail?, unknown?, warnings?, needsConfirm?, empty?（cwd つきで、この場所に定義が無い） } } }] }
  'setHookAgent',      // { key, agent, on, cwd?, revision? } -> { ok, revision, place }。押せないセルは断る。移行前なら今の動きを写してから変える
  'setHookRow',        // { key, on, cwd?, revision? } -> { ok, revision, place }
  'setHookGroup',      // { group: ply|own|place, agent?, on, cwd?, revision? } -> { ok, revision, place }
  'setHookPlace',      // { place, key?, use?, reset?, revision? } -> { ok, revision }
  'revertHookRow',     // { cwd, key? | keys?, dryRun?, revision? } -> { ok, removed: [行], revision, dryRun?, devinImportsStop? }（フォルダーの行の差分を消して受け継ぐ値へ）
  'removeHookPlace',   // { cwd, dryRun?, revision? } -> { ok, removed: 真偽, revision, dryRun?, devinImportsStop? }（フォルダーの差分を全部消す。フォルダーが無くても消せる）
  'resetHooksAgents',  // {} -> { ok }。hooks-agents.json を消し、担当の 2 択の動きへ戻す
  "onboardingStatus",
  "onboardingSeen",
  "completeSetup",
  "runTurn",
  "sendMessage", "messageAction", "listMessages", "compactConversation", "cancelCompaction", "setAutoCompaction", "setConversationAutoCompaction",
  // 入力欄の `!`（シェルの行。core/shell-runs.mjs）。送信待ちにも送り直しの控えにも積まない。同じ runId は 2 度走らせない
  'runShell',   // { sessionId, runId, command, cwd? } -> { runId, duplicate? }。走り出したら返す。進み具合は shell.start / shell.output / shell.done、渡したら shell.handed
  'stopShell',  // { runId } -> { stopped }
  'skipShell',  // { sessionId, runId, skip } -> { runId, skip }。次の発言で渡すか（'host' の会話だけ）。全部の接続へ shell.skip。渡しかけ・渡した後は断る
  "switchBackend",   // idle conversation -> a new native execution segment
  "abort",           // { sessionId?, reason?: user|update|quit, turn? } -> { aborted, reason, stale? }。sessionId 省略は全部。reason 省略・不正は user。止めた会話は interrupted { at, reason } で残る。turn = 確かめを開いた時のターンの開始時刻。今のターンと違えば何も止めず { aborted: 0, stale: true }
  "resume",          // { sessionId } -> { sent: "outbox"|"text", count }。中断した会話を続ける（保留・送れなかった未送信を送り直す。無ければ理由ごとの文を送る）。実行中（SESSION_RUNNING）・中断していない（NOT_INTERRUPTED）・結果不明の未送信がある（OUTBOX_UNKNOWN）会話は断る
  "listSessions",
  "loadSession",     // 履歴（本文 + present）を読み直す。outline: true は系譜の照合用に骨だけ返す（本文・ツール名つき）。outline: { digest: true } は本文を運ばず、本文とツール名の指紋と人の発言の抜粋だけを返す。watch: true はこの接続が開いた会話として登録する（下の watchSession）。from・check・presentFrom・presentCheck を付けると、持っている先頭が合うときだけ続きを返す
  "watchSession",    // { sessionId, slot? } 開いている会話を登録し直す。登録した接続には、流れの出来事をその会話の分だけ送る（turnEnd は全部）。slot は main（既定）か modal（作業のダイアログが映す子の会話）。窓口ごとに 1 つ、sessionId が null なら空にする（main の枠の null は宣言の取り下げで、全部届く形に戻る。'' は「どの会話も見ていない」の宣言で、流れの出来事は届かない）。slot: 'thread' は { channelId, threadId }（スレッドの画面が開いているスレッド。どちらかが空なら外す）で、そのスレッドの bot の書きかけ（text.delta・text.end・tool.start）をこの接続へ足して送り、いま書いている途中の分は返事の threadStream に載せる。slot: 'windows' は { sessionIds }（PC 版のプレビューの窓のタブの会話の一覧。一覧ごと置き換え、空なら外す）で、ページ・タブの頼みの関所（core/browser-unify-ws.mjs）だけに数え、流れの出来事は増やさない
  "newSession",      // 空の会話を作り sessionId を返す。includeSession: true なら一覧と同じ会話の行も返す。draft は送らず下書きとして保存する
  "saveDraft",
  "deleteUnsentSession",
  "deleteSession",   // { sessionId } -> "deleted"。送った会話も Pleiad の記録から消す（sessions.delete。ネイティブの会話は残す）
  "setTurnSettings", // durable agent/model/cwd/account choice, applied at the next runTurn（account: '' = ログイン中の Claude アカウント）
  "applyTurnSettingsNow", // { sessionId } -> { applied: 'live'|'stop'|'wait'|'none' }。作業中の予約を今のターンへ効かせる（帯の［今すぐ変える］。sessions.applyTurnSettings）
  "setStatus",
  "markRead",     // { reads: [[sessionId, completedAt], ...] } -> { reads: 変わった分 }。完了を確認した（ホストに 1 つ・大きい方だけ）。read イベントで全接続へ
  "setGrouped",   // { sessionId, ungrouped }。fork のグループから外す / 戻す（§4.1）
  "setTitle",
  "fork",
  "resolvePermission", // 承認ダイアログの応答
  "listStatuses",    // 既出の状態一覧（補完候補。強制ではない）
  "setMode",         // 承認モードの切り替え（人間のみ）
  "efforts",         // { backend, model, cwd? } -> { '': { resolvesTo? }, [段]: { isDefault? } }
  "modes",           // 使える承認モードの一覧 { backend }
  "setModel",        // モデルの切り替え（人間のみ）
  "models",          // 使えるモデルの一覧 { backend, cwd? }。'' には resolvesTo（既定が実際に当たる id）と efforts / defaultEffort
  "listDirs",        // { path?, files? } -> { path, parent, dirs: [名前], files?: [{ name, size, mtime }], truncated, roots }。files が true のときだけファイルも。path が空ならホーム
  // ファイルの操作（web/file-actions.mjs）。path は会話の中の参照（相対は sessionId・at か base で解く）。許可範囲は /file-preview と同じ
  "hostCapabilities", // {} -> { osActions, hostName }。この接続がサーバーのある PC の画面からか（OS の操作を出してよいか・添付の出どころを選ばせるか）
  "resolvePath",      // { path, sessionId?, at?, base?, lenient? } -> { path（実体）, cwd, kind: file|directory }。lenient は読まずに在り処と cwd だけ（無くてもよい）
  "revealPath",       // { path, sessionId?, at?, base? } -> { path }。エクスプローラーでファイルを選んだ状態で開く（フォルダーはその中）。遠隔の接続は断る
  "openPath",         // 同上。HTML だけ（フォルダーはフォルダーのページ）。遠隔の接続は断る
  "openDefault",      // 同上。既定のアプリで開く。許した拡張子（core/os-open.mjs の DEFAULT_APP_EXTENSIONS）のファイルだけ。遠隔の接続は断る
  "backends",        // 使えるバックエンドの一覧（capabilities / toolHints 付き）
  "authStatus",      // { backend } -> { supported, loggedIn?, account?, detail?, cliPath?（ホームは ~）, cliVersion?, expired?（会話で 401 を受けた） }
  "authLogin",       // { backend }。URL は auth イベントで出る
  "authLogout",      // { backend }
  "authSubmit",      // { backend, input }。コールバックを取れないときの手貼り
  "authCancel",      // { backend } -> { supported, cancelled? }。待っている authLogin をやめる（authLogin は CANCELLED で返る）
  "claudeSdkInstall", // {} -> 状態（claudeSdk イベントと同じ形）。Claude Agent SDK を npm から取る（取得の案内に同意して押した）。取り終わるか失敗するまで待つ
  "running",         // いま動いているものの一覧
  "loadSubagent",    // サブエージェントの会話を読む
  "findSubagent",    // { sessionId, toolId } -> { agentId }。委譲ツールの tool_use id から、それが生んだサブエージェントを引く
  "loadBackground",  // { sessionId, taskId } 裏の作業のコマンド・出力を読む
  "stopBackground",  // { sessionId, taskId } ターンの外で動いている裏の作業を 1 本止める
  "renameStatus",    // 状態の一括改名（to が空なら状態を外す＝グループ削除）
  "prefs",           // 次に新しく始めるときの既定
  "setPref",         // その既定を変える
  "attachFile",      // 人間が会話へ渡すファイル。中身を 1 通で送る古い口（8MB まで）
  // 添付を断片で送る（1 件 100MB まで。core/folder-uploads.mjs と同じ仕組み・512 KiB の断片）。今の画面はこちらだけを使う
  "attachStart",     // { sessionId, name, mime, size } -> { uploadId, path, received, chunkBytes }
  "attachChunk",     // { uploadId, offset, data（base64）} -> { received }。data が空なら今の位置だけ
  "attachFinish",    // { uploadId } -> { path, bytes, kind }
  "attachCancel",    // { uploadId } -> { cancelled }
  // 貼り付けた HTML の画像（https）をホストが取りに行く（core/image-import.mjs）
  "attachImport",    // { url, sessionId?, name?, importId? } -> { path, bytes, kind, mime, name }。取れなければ失敗（理由は画面に出さない）
  "attachImportCancel", // { importId } -> { cancelled }
  // 手元のフォルダーをホストへ送る（core/folder-uploads.mjs、docs/specs/remote-relay.md）。リモート専用ではない一般の口
  "uploadCheck",     // { name, dest?, paths } -> { dest, root, exists, inRoot, empty, conflicts, sample, needsConfirm }。送る前の下見
  "uploadStart",     // { name, dest?, files: [{ path, size, mtime }], overwrite } -> { uploadId, dest, received: [バイト], resumed, chunkBytes } | { needsConfirm, ... }
  "uploadChunk",     // { uploadId, file（files の位置）, offset, data（base64・512 KiB）} -> { received }。抜けがあれば書かずに今の位置
  "uploadFinish",    // { uploadId } -> { dest, files, bytes }。送り先へ移し、途中の置き場を消す
  "uploadCancel",    // { uploadId } -> { cancelled }
  "suggestTitle",    // AI にタイトルを考えてもらう
  "sessionChanges",  // { sessionId } -> { changes: [{ at, by, field, from, to, reason, reasonKey?, reasonParams? }] }。会話の変更の記録（会話の記録の history。古い順）
  "setStatusIcon",   // { status, icon }。空なら「なし」（既定）に戻す
  "createStatus",    // { status }。空のグループを作る（状態の見出しがある限り存在する）
  "lineage",         // { sessionId } -> 同じ根を持つセッション群（分岐の筋を描く材料）
  // エージェントの Chrome の窓の映像を見る・操作する（core/browser-screencast.mjs、core/chrome/screencast.mjs）。どれも args.source: 'chrome'。
  // ホストの画面もリモートの端末も受ける。入力は core/browser-screencast.mjs の screencastCommand（窓が無ければ no-window）
  'browserScreencast',       // { sessionId, tabId?, width, height, scale, device? } -> { tabId, state }。見始める
  'browserScreencastStop',   // { sessionId } -> {}。見るのをやめる（見る端末がいなくなれば止める）
  'browserScreencastAck',    // { sessionId, seq, mark? } -> {}。そのフレーム（mark なら印）を描き終えた（次のフレームを許す）
  'browserScreencastInput',  // { sessionId, tabId?, input: { type: tap|scroll|text|key, x?, y?, dx?, dy?, text?, key? } } -> {}
  // コンピューターの操作（docs/specs/desktop.md）。ホストの OS を操作する命令ではなく止める側なので、リモートの端末からも受ける
  'computerStop',            // { sessionId } -> { stopped }。その会話の走っているターン（貸している先の子のターンも）に止めた印を付け、main へ computer-stop を送る
  // エージェントのブラウザー（PC の Chrome）への接続（docs/specs/web.md）。つなぐ・切る・前に出すはホストの PC の画面だけ（browser.chrome*）
  'chromeStatus',            // {} -> { state: off|setup|permission|denied|connected|unsupported, reason, dialog, product }。変わったら chromeBrowser イベント
  'chromeConnect',           // {} -> 状態。つなぐ（denied のときは「もう一度」）
  'chromeDisconnect',        // {} -> 状態。切る・やめる（確認が出ていれば閉じる）
  'chromeRaiseDialog',       // {} -> { raised, method }。Chrome の許可の確認を前に出す
  'chromeConsent',           // {} -> 状態。接続のカードの「許可」（consent → Pleiad が Chrome の確認を押す）。画面とリモートの端末から
  'chromeEnable',            // {} -> { ok, reason }。接続のカードの「オンにしてつなぐ」（Chrome のリモート デバッグを Pleiad が入れる）。画面とリモートの端末から
  // エージェントの Chrome の窓の操作（core/chrome/control.mjs）。{ sessionId } -> { sessionId, state: running|idle|stopped|paused, since, error, by }。変わったら chromeControl イベント。画面とリモートの端末から
  'chromeTakeOver',          // 引き継ぐ: 窓を見える形に戻して前に出し、エージェントのコマンドを断る（paused）。{ by: 'device', width, height, scale } は端末から操作する（窓は出さない）。fromPc: true は PC の引き継ぎを端末へ移す
  'chromeResume',            // Return control to the agent and resolve any pending hand_to_user request.
  'chromeStop',              // 止める: 接続を閉じ、次の人の送信まで再接続を断る（stopped）
  'chromeCloseWindow',       // { sessionId, windowId? } -> { closed }。会話の専用窓を閉じ、最後の画面を残す。windowId があればそのウィンドウだけ（複数あるとき）。画面とリモートの端末から
  'chromeNavigate',
  'chromeAddress',
  'chromePinWindow',         // { sessionId, windowId|null, tabId? } -> { pinnedWindowId, pinnedTabId }。右パネルの映像に映すウィンドウ・タブを固定する・解く（null）。固定は会話に 1 つで、chromeWindow イベントの pinnedWindowId で全部の端末に配る。映像を見ている間だけ
  // ブラウザーの一本化（core/browser-unify-ws.mjs）
  'vizOnce',                 // { origins: string[] } -> { token: string|null }。可視化の「一度だけ読み込む」の印（隔離の origin の ?once=。10 分）。https の出どころが 1 つも無ければ null
  'pageResult',              // { sessionId, targetId?, requestId, ok, result?, error? } -> { delivered }。ページからの書き込みの頼み（worktree）の結果をページへ返す（pleiad:page-result）。その会話を見ている接続だけ
  'pageEnv',                 // { theme: auto|light|dark } -> { tabs }。画面のテーマの変化をファイルのページのタブへ知らせる（pleiad:env）
  'pageOpen',                // { sessionId, kind, path?|hash?|entry?, title?, line?, once? } -> { kind, url, ... }。ページ・HTML・可視化の開く先をサーバーが決める
  'pageResolve',             // { sessionId, url } -> { kind, path?|hash?, entry? }。隔離の origin の URL を開いている対象へ戻す（ページ内の移動の追跡と監視の取り直し）
  'pageWatch',               // { sessionId, path, kind? } -> { removed }。閉じたタブのファイル・フォルダーの見張りを外す
]);

// 受信時だけ新名を既存のコマンドに戻す。権限表と操作一覧には同じ操作を二重に載せない。
const incomingAliases = new Map([
  ['pleiadInstructions', 'plyInstructions'],
  ['setPleiadInstructions', 'setPlyInstructions'],
  ['listPleiadMcp', 'listPlyMcp'],
  ['readPleiadMcp', 'readPlyMcp'],
  ['savePleiadMcp', 'savePlyMcp'],
  ['deletePleiadMcp', 'deletePlyMcp'],
  ['renamePleiadMcp', 'renamePlyMcp'],
  ['importPleiadMcp', 'importPlyMcp'],
  ['setPleiadMcpSettings', 'setPlyMcpSettings'],
  ['pleiadHooks', 'plyHooks'],
  ['readPleiadHook', 'readPlyHook'],
  ['savePleiadHook', 'savePlyHook'],
  ['removePleiadHook', 'removePlyHook'],
  ['togglePleiadHook', 'togglePlyHook'],
  ['pleiadHookPreview', 'plyHookPreview'],
  ['repairPleiadHooks', 'repairPlyHooks'],
]);

export function incomingCommand(name) {
  const command = incomingAliases.get(name) ?? name;
  return COMMANDS.has(command) ? command : null;
}

// event.type の一覧（server -> client の EVENT ペイロード）。
// 全イベントに sessionId が付く（emitGlobal が補う）。
export const EVENTS = new Set([
  'taskNotice',
  // { taskId, instructionId, text, at } 委譲の子への追加指示を受け付けた（pleiad_task_send）。会話の中の位置はこの出来事の位置。
  // 状態は instructions の記録（agentTaskInstructions）が正で、渡るまではこの行が「送信中」になる
  'taskInstruction',
  // { text, messageId? } 中断で止めたものを、このターンの発言の前に添えてエージェントへ伝えた（text は伝えた中身）
  'interruptionNote',
  // { phase: 'switched'|'stopped', from, to?, category?, notice?, nativeId? } 安全装置でモデルが替わった（switched）/ 替え先が無く応答が止まった（stopped）。会話の中の位置はこの出来事の位置（承認済み 2026-11-13）
  'modelSwitch',
  'usage', // { inputTokens?, outputTokens?, cachedTokens?, costUsd? } このターンの分（ターンの中では増えていき、最後の値が記録になる）。Claude は nativeSessionId と開始・終了時点の会話の累計 cumulativeStart / cumulativeEnd も付ける。分からない値は null か省略
  "outbox", "userMessage",
  // { messageId } 途中送信がエージェントに渡った（会話に入った）。渡るまでの表示を消す合図
  "userMessage.delivered",
  // { messageId } 受理した途中送信を、エージェントが読まないままターンが死んだ。吹き出しを下げ、送信待ち（保留）へ戻す
  "userMessage.dropped",
  // ---- ターンの流れ（バックエンドが正規化して出す）
  "text.delta",      // { text }
  "text.end",        // { uuid? } 本文の追記が終わった。uuid は確定した発言の id（分岐の起点に使う）
  "thinking.start",  // 考え始めた
  "thinking.delta",  // { text?, estimatedTokens? }
  "tool.start",      // { id, name, input, at, turnId?, startedAt?, processId?, shell? }。shell: true は名前で見分けられないシェルのコマンド（core/shell-tools.mjs）。at はサーバーが受けた時刻（ms。makeEmit が付ける）、startedAt はバックエンドが申告した開始（Codex）
  "tool.result",     // { id, text, isError, truncated }
  "activity",        // { state: thinking|writing|compacting|waiting|running|retrying|idle, label?, retry? }。retrying はバックエンドが上限・一時的な失敗のあと再試行を待っている。retry: { attempt, next（epoch ms）, message, reason, limit }
  "compaction", "contextWindow", "compactionSchedule", "autoCompactionSettings", "conversationAutoCompaction",
  "turnResult",      // { outcome: ok|error|aborted|limited, turns?, costUsd?, error?, reason?, resetsAt?, window?, scope? }。limited は使用量の上限で止まった（resetsAt は解ける時刻の epoch ms。分からなければ無い。window は止まった枠の名前、scope: 'account' はアカウント全体、'model' はモデル単体の枠）。costUsd はこのターンの推計費用（Claude はターン開始時の累計からの差分）。reason は aborted のときの中断の理由（user|update|quit|hostAway|hostRemoved）
  //   kind: 'auth' はログインの期限切れ（401）の失敗。pristine はツールの実行も返答の本文もまだ出ていなかった（最初の API 呼び出しで断られた）。
  //   verification: true は、期限切れではなくアカウントの確認を求める断り（Antigravity）。扱いは同じで、人に見せる文だけ分ける。
  //   kind: 'model' は選んだモデルを CLI/API が断った失敗（Claude は 404、Codex は model_not_found）。委譲の自動の振り分けの子なら、次の候補で作り直す。
  //   見分けは backend の中で行う。見分けられない backend は kind を付けず、ふつうの失敗として理由を出す。pristine が true なら返答・ツールがまだ出ていない
  //   server が auth: { mode: cli, email? } | { mode: token, accountId, name? } と backend を添える（互換の接続先の会話には添えない）
  // { text } 次の発言の候補（1 行）。Claude はターンの中（turnResult より前のこともある）、Codex・Antigravity はターンの後に届く。保存しない（core/prompt-suggestions.mjs）
  "promptSuggestion",

  // ---- セッションとメタ情報
  "session",      // sessionId が確定した { sessionId, model? }（model は実際に解決されたもの）
  "backend",      // { backend } 会話の実行先が変わった
  "nextSettings", // { sessionId, nextSettings, worktreePending?, applied?, contextLimit? }。contextLimit は自動圧縮の線を書いたときだけ付く（null は未選択へ戻した印）。applied: true は予約を今のターンへ効かせて消した印（送った・［今すぐ変える］）。今の値に戻した・取り消しには付かない
  "worktreesChanged", // worktree が増えた・消えた（sessionId は null）。右パネルの「残っている worktree」を取り直す
  "agentTaskChanged", // { taskId } 依頼元が委譲の子の設定を替えた（sessionId は null）。画面はその行を読み直す
  // ---- チャンネル・bot・記憶・ルーティン（docs/specs/host.md。どれも sessionId は null で全接続へ。リモートの端末にも届く）
  "channelsChanged", // { channel?: Channel, removed?: string } チャンネル・DM の定義と一覧の変化
  "channelPost",     // { channelId, op: add|edit|delete, post } 投稿の追加・編集・削除（bot のターンの投稿の進み具合は 1 秒に 1 回まで）
  "botNextActionsChanged", // { channelId, threadId } 入力欄に出す bot の候補の変化
  "channelReaction", // { channelId, postId, reactions } リアクションの付け外し
  "channelThread",   // { channelId, threadId, thread: ThreadState } スレッドの状態（作業中・トークン・止めた印）
  "channelRead",     // { channelId, threadId?, readAt } 別の端末・窓での投稿一覧またはスレッドの既読
  "rowsChanged",     // 一覧の行が変わった合図（rows.watch を頼んだ接続にだけ届く。中身は rows.changes で読む）
  "botsChanged",     // { bot?: Bot, removed?: string }
  "memoryChanged",   // { layer, rev } 記憶が増えた・直した・忘れた（中身は memory.list で取り直す）
  "brainChanged",    // { botId } bot の思考の流れ・気がかり・心拍の状態が変わった（中身は brain.view で取り直す）
  "routinesChanged", // { routine?: Routine, removed?: string }
  // { rows: [{ role: system, kind: channelEvent | contextNote, … }] } bot の会話へチャンネルの出来事・記憶の包みを渡した（会話の sessionId 付き。
  // 履歴の splitLeadingNotes と同じ行の形で、画面は履歴と同じ描き方をする）
  "channelEvent",
  "todosChanged", // { sessionId, rev, items, changed: [{ id, action }], by } スレッドは threadTodos: true を送った接続に sessionId の代わりに sessionIds でまとめて届ける
  // { items: [{ itemId, scopeKind, scopeId, sessionIds, botId? }] } ToDo の人の返事待ちの全部（接続した時と変わった時。sessionId は null）。
  // 脇の「◆ 回答待ち」と会話の頭の ToDo の入口の ◆ が使う。会話だけの範囲のブラウザー版の窓には、見てよい会話の分だけ
  "todoWaits",
  "notificationsChanged", // { unread, waiting } 通知の一覧（ベルのボタン）の件数が変わった（sessionId は null。リモートの端末にも届く）。中身は notifications.list で取り直す
  "loginExpired", // { login: { backend, account, name, stopped?, switchedTo?, reloggedIn?, at } } 接続先のログインが切れて返事が止まった（sessionId は null）。OS の通知は止まったものがあるときだけ、接続先ごとに 1 回
  "agentAccountsChanged", // 登録アカウントの変更。backend を付けて一覧を取り直す
  "claudeAccountsChanged", // Claude のアカウント一覧が変わった（sessionId は null）。中身は claudeAccounts コマンドで取り直す。アカウントごとのモデルの一覧が手元に入った・変わったときも送る（画面は固定の一覧を持ち続けず models も取り直す）
  "compatEndpointsChanged", // 互換の接続先の一覧・既定が変わった（sessionId は null）。中身は compatEndpoints コマンドで取り直す
  // { channelId, signal: joined|left|state|offer|answer|ice, from?, peer?, media?, sharing?, sdp?, candidate?, reason? } チャンネルの通話（core/call/）の合図。
  // 全接続へは配らない。同じ部屋の参加者の接続（offer・answer・ice は宛先の接続）だけへ送る（sessionId は null。docs/specs/host.md）
  "call",
  "apiKeysChanged", // API キーの登録・差し替え・削除・割り当て・確認の結果が変わった（sessionId は null）。中身は invoke の apiKeys.list で取り直す
  "secretsChanged", // 秘密情報と変数の項目・使い道・最後の入力が変わった（sessionId は null）。中身は invoke の secrets.list で取り直す。値は載せない
  "delegationRoutingChanged", // change: settings|usage（旧送信元では省略）。sessionId は null。中身は delegationRouting コマンドで取り直す
  "usageChanged", // { backend } 使用枠の正本（quotaStore）に新しい値が届いた・無効化した（backend は null。sessionId は null）。画面は providerUsage で取り直す
  "claudeSdk",    // { status: { source, version, ready, consent, fetching, error, prompt? } } Claude Agent SDK の取得の状態が変わった（sessionId は null）。prompt: true は同意が無いまま Claude の会話を始めようとした（画面は設定の Claude の行を開く）
  "claudeLogin",  // { loginId, kind, accountId, phase: url|code|verifying|done|error|cancelled, url?, message? } アカウントの認可の進み具合（sessionId は null）。トークンは載せない
  "remoteStatus",  // { status: RemoteStatus } リモートの設定・中継との接続・承認待ち・端末一覧が変わった（sessionId は null）
  "remotePairing", // { phase: connecting|request|approved|denied|cancelled|expired, request?, device? } ペアリングの進み具合。request のときに承認のダイアログを出す（sessionId は null）
  "sessionsChanged",
  "present",      // 成果物の提示
  "status",       // 状態が変わった
  "read",         // { reads: [[sessionId, readAt], ...] } 完了を確認した。どの端末・窓からの確認も全接続へ（sessionId は null）
  "group",        // { ungrouped } fork のグループから外れた / 戻った
  "placeChanged", // 個人のデータの保存先・移行の様子が変わった（sessionId は null。持ち主の画面だけに届く）。中身は place.status で取り直す
  "statusIcon",   // { status, icon } 状態の見出しが変わった（作成・改名・削除・アイコン。sessionId は null。全部が替わった時は status が null）
  "title",        // タイトルが変わった
  "fork",         // 分岐した
  "rewind",       // { renumbered, removed: { messages, userMessages } } 同じ会話の中で発言の手前まで巻き戻した（sendMessage の rewind）。画面は履歴を読み直す。renumbered は残る発言の uuid が変わった（Codex が別スレッドに差し替えた）
  // { requestId, outcome } 設定の変更や操作の結果。すでに畳んだカードの文言を更新する
  "settingApproval",
  "permission",   // デスクトップの一度限りの通知 { id, sessionId, notifyReply, conversationTitle?, computerApp?, settingChange? }
  "waitingCards", // { hostInstance, revision, cards, resolutions, connectionId }; 大きな入力は inputPreview と lazyInput.sig で /tool-input を参照
  // 会話に残し（loadSession の closedQuestions）、画面は「答えられずに閉じた質問」として答えを送る・もう一度聞く入口を出す（Issue #231）
  "questionsClosed",
  // { state: idle|running|waiting, holder?: { sessionId, title }, since? } コンピューターの操作のロック。running はこの会話のターンが持っている（借りている）、waiting は別の会話が操作中で待っている。承認と同じく全部の接続へ流す
  "computer.state",
  "auth",         // { backend, phase: url|done|error, url?, message? }
  "mcpAuth",      // { name, phase: url|done|error, url?, message? } Pleiad に登録した外部 MCP のログイン（sessionId は null）
  "mode",         // 承認モードが変わった
  "model",        // モデルが変わった
  "cwd",          // { cwd, by, reason } 再開のセッションの作業ディレクトリが変わった（次のターンから）
  // { names, count } 開始時と指示・Skills が変わっていたので、送信時に自動で読み込み直した（core/server.mjs の runTurn）
  "contextRefreshed",
  "running",      // 動いているものが増減した
  "turnEnd",       // { completedAt, outcome, interrupted: { at, reason, resetsAt?, window?, backend?, account?, endpoint?, model?, scope? } | null, requeued?, delegated? }
  // { state: off|setup|permission|denied|connected|unsupported, reason, dialog, product } Chrome への接続の状態（ホストの PC の画面だけに流す。リモートの端末には送らない。sessionId は null）
  "chromeBrowser",
  // { state: running|idle|stopped|paused, since } エージェントの Chrome の窓の状態（会話ごと。sessionId つき。computer.state と同じく全部の接続へ流す）。tap は { x, y, windowId } エージェントが押した位置（右パネルの輪）
  "chromeControl",
  "chromeTap",
  // { windows, operating } 会話の Chrome の窓（エージェント専用の窓）の有無と、エージェントが操作中か（右パネルの Chrome の入口。リモートの端末にも流す。sessionId は会話）
  "chromeWindow",
  "tab:info",
  "tab:holder",
  "tab:page-request",
  "tab:viewport",
  // { downloads: [{ id, name, state, received, total, path, startedAt, stoppable }] } 会話の Chrome のウィンドウで始まったダウンロードの一覧（新しい順・全量。core/chrome/downloads.mjs）
  "tab:downloads",
  // { path } 開いているファイル・フォルダーが変わった（core/page-watch.mjs → browser-unify-ws）。その会話を見ている画面と、同じファイルを出しているタブへ
  "page:changed",
  // { ports, previous } ページ・隔離の port が替わった（再起動・ポートの移り）。見ている画面は残ったタブの URL を付け替える
  "page:moved",
  // ---- 上の一覧に載せ忘れていた種類（別のホストから届いたときの扱いは web/client-wire/remote-events.mjs が種類ごとに決める。足したら表にも足す）
  "chromeProfile",      // 会話の Chrome のプロフィールが変わった（sessionId つき）
  "cliSelection",       // エージェントの実行ファイルの選択の状態が変わった（backend つき、sessionId は null）
  "completionReady",    // 会話の完了の確認の準備ができた（sessionId つき）
  "contextRebuild",     // 文脈の組み直しの進み（sessionId つき）
  "contextUsage",       // 文脈の使用量の内訳（sessionId つき）
  "notifyStatus",       // 通知の連携の状態（sessionId は null）
  "plusStatus",         // Plus の接続の状態（sessionId は null）
  "plusSyncStatus",     // Plus との同期の状態（sessionId は null）
  "prefs",              // prefs.json の値が変わった（sessionId は null）
  "schedules",          // 予約の一覧が変わった（sessionId は null）
  "settingsChanged",    // 設定の一覧の値が変わった（sessionId は null）
  "statusProgress",     // 起動・更新の進み具合（sessionId は null）
  "todoListChanged",    // ToDo の一覧そのものが変わった（sessionId は null）
  "workspaceHostsChanged", // 作業先のホストの一覧が変わった（sessionId は null）
  "botEnablementChanged",  // bot の有効・無効が変わった（sessionId は null）
  "shell.start", "shell.output", "shell.done", "shell.skip", "shell.handed", // 会話のシェルのコマンドの流れ（sessionId つき）
]);
