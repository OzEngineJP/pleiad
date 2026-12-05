# React 完全移行のファイル仕分け

2026-12-03 の調査（基準コミット `05e2e2b8e`）の 210 ファイルを、移行する機能、残す理由、削除する時期で整理する。画面と入出力が混在するファイルは移行担当を付ける。Markdown の変換・安全化などの入出力は、移行時に既存の変換層へ残す。

| 仕分け | ファイル数 |
| --- | ---: |
| 移す | 198 |
| G1 サイドバー | 11 |
| G2 設定 | 36 |
| G3 入力欄 | 30 |
| G4 会話の本文・履歴 | 36 |
| G5 Channels | 26 |
| G6 右パネル・ブラウザー | 32 |
| G7 ToDo・Markdown の編集・その他 | 27 |
| 残す | 11 |
| 消す | 1 |

## 残す

残すファイルに限り、以下の理由に対応するブラウザーの DOM 操作を許す。画面からホスト命令を呼ぶ操作と共通部品の迂回は引き続き検査する。この表を検査の許可一覧として読む。

| ファイル | 理由 |
| --- | --- |
| `web/client-format.mjs` | ブラウザーの文字列エスケープを使い、入力から安全な HTML 文字列を返す。 |
| `web/client-wire/frame.mjs` | 共通画面枠とストアを起動し、静的な取り付け先とテーマを参照する。 |
| `web/client-wire/panels.mjs` | 右パネルの取り付け先と起動時の操作を接続する。 |
| `web/client-wire/runtime.mjs` | 起動時に静的な取り付け先と実行環境を接続する。 |
| `web/link-open.mjs` | 外部リンクを開く端末 API への橋渡しと、iframe からの通知の接続を担う。 |
| `web/md-decorations.mjs` | 渡された Markdown の要素にメンションとチェックリストの装飾を適用する。 |
| `web/md-mermaid-sandbox.mjs` | 隔離した iframe 内で図の描画ライブラリを読み込み、結果を返す。 |
| `web/md-mermaid.mjs` | 図の変換結果を SVG や HTML の文字列として返す。 |
| `web/md-render.mjs` | Markdown を文字列に変換し、一時的な要素で安全化と装飾を適用する。 |
| `web/pages/app.mjs` | 読み取りページの取り付け先を探し、React の起動や起動失敗を伝える。 |
| `web/visualize-document.mjs` | 隔離した iframe 用の HTML と、その内部でだけ動く橋渡しを生成する。 |

## 消す

- `web/dom.mjs` は移行後に利用箇所が 0 件になった時点で削除する。現行の呼び出しは各担当が移行時に外す。

## 移す

### G1 サイドバー

- `web/emoji-picker.mjs`
- `web/open-sidebar-mark.mjs`
- `web/reorder.mjs`
- `web/session-list-sync.mjs`
- `web/side.mjs`
- `web/sidebar-drawer.mjs`
- `web/sidebar-menus.mjs`
- `web/sidebar-writes.mjs`
- `web/tab-count-badge.mjs`
- `web/tab-strip.mjs`
- `web/tree.mjs`

### G2 設定

- `web/agent-accounts.mjs`
- `web/agent-connections.mjs`
- `web/agent-row.mjs`
- `web/agent-setup-presentation.mjs`
- `web/api-key-ui.mjs`
- `web/api-keys-settings.mjs`
- `web/browser-settings.mjs`
- `web/claude-accounts.mjs`
- `web/compat-endpoints.mjs`
- `web/computer-settings.mjs`
- `web/conn-card.mjs`
- `web/context-matrix.mjs`
- `web/context-scope-marks.mjs`
- `web/context-tabs.mjs`
- `web/context.mjs`
- `web/delegation-routing-view.mjs`
- `web/delegation-settings.mjs`
- `web/hooks-card.mjs`
- `web/hooks-matrix.mjs`
- `web/hooks-unify-ui.mjs`
- `web/input-settings.mjs`
- `web/lock-tip.mjs`
- `web/mcp-config.mjs`
- `web/mcp-matrix.mjs`
- `web/notify-settings.mjs`
- `web/plus-key-row.mjs`
- `web/plus-settings.mjs`
- `web/pleiad-instructions-card.mjs`
- `web/remote-badge.mjs`
- `web/remote-hosts.mjs`
- `web/remote-parts.mjs`
- `web/remote-plus-hosts.mjs`
- `web/remote.mjs`
- `web/routing-levels.mjs`
- `web/setting-change.mjs`
- `web/settings-trace.mjs`

### G3 入力欄

- `web/attach-menu.mjs`
- `web/attachment-list.mjs`
- `web/background-chip.mjs`
- `web/combo.mjs`
- `web/composer-controls.mjs`
- `web/composer-wait.mjs`
- `web/composer/attachments.mjs`
- `web/composer/chat-attachments.mjs`
- `web/composer/chat-delivery.mjs`
- `web/composer/chat-shell.mjs`
- `web/composer/chat-voice.mjs`
- `web/composer/child-composer.mjs`
- `web/composer/composer.mjs`
- `web/composer/edit-mode.mjs`
- `web/composer/message-editing.mjs`
- `web/composer/recall.mjs`
- `web/composer/suggestion.mjs`
- `web/composer/work-composer.mjs`
- `web/effort-select.mjs`
- `web/folder-upload.mjs`
- `web/model-switch.mjs`
- `web/paste-images.mjs`
- `web/send-menu.mjs`
- `web/shell-composer.mjs`
- `web/slash-skills.mjs`
- `web/voice/delivery.mjs`
- `web/voice/index.mjs`
- `web/voice/live-bubble.mjs`
- `web/voice/reading-mark.mjs`
- `web/voice/view.mjs`

### G4 会話の本文・履歴

- `web/arc.mjs`
- `web/branch-view.mjs`
- `web/code-copy.mjs`
- `web/context-strip.mjs`
- `web/conversation-nav-view.mjs`
- `web/conversation-nav.mjs`
- `web/conversation-presentation.mjs`
- `web/conversation-rail.mjs`
- `web/conversation-toc.mjs`
- `web/conversation-usage.mjs`
- `web/conversation-view.mjs`
- `web/dom-patch.mjs`
- `web/fold.mjs`
- `web/history-approval-cards.mjs`
- `web/history-approvals.mjs`
- `web/history-closed-questions.mjs`
- `web/history-pane.mjs`
- `web/history/boundaries.mjs`
- `web/history/branches.mjs`
- `web/history/delegate-cards.mjs`
- `web/history/message-rows.mjs`
- `web/history/navigation.mjs`
- `web/interrupt.mjs`
- `web/live-turn.mjs`
- `web/md-mermaid-browser.mjs`
- `web/message-actions.mjs`
- `web/outbox.mjs`
- `web/present-lazy.mjs`
- `web/render.mjs`
- `web/resend-band.mjs`
- `web/running-tools.mjs`
- `web/send-fail.mjs`
- `web/system-messages.mjs`
- `web/thread-nav.mjs`
- `web/tool-bundle.mjs`
- `web/user-message.mjs`

### G5 Channels

- `web/bot-enablement.mjs`
- `web/channels/agent-run.mjs`
- `web/channels/bot-delete.mjs`
- `web/channels/bot-icon.mjs`
- `web/channels/bot-page.mjs`
- `web/channels/cwd-field.mjs`
- `web/channels/deck.mjs`
- `web/channels/feed-settings.mjs`
- `web/channels/feed-skills.mjs`
- `web/channels/feed.mjs`
- `web/channels/fold-row.mjs`
- `web/channels/index.mjs`
- `web/channels/memory-list.mjs`
- `web/channels/mention-blocks.mjs`
- `web/channels/mention-complete.mjs`
- `web/channels/next-actions.mjs`
- `web/channels/post.mjs`
- `web/channels/reactions.mjs`
- `web/channels/routine-entry.mjs`
- `web/channels/routine-sheet.mjs`
- `web/channels/side-tabs.mjs`
- `web/channels/sidebar.mjs`
- `web/channels/thread-composer.mjs`
- `web/channels/thread-head.mjs`
- `web/channels/thread-stream.mjs`
- `web/channels/thread.mjs`

### G6 右パネル・ブラウザー

- `web/address-bar.mjs`
- `web/attachment-frame.mjs`
- `web/browser-tree.mjs`
- `web/browser-unify.mjs`
- `web/chrome-control.mjs`
- `web/chrome-downloads.mjs`
- `web/chrome-panel.mjs`
- `web/chrome-profile-menu.mjs`
- `web/chrome-profile-pill.mjs`
- `web/computer-use.mjs`
- `web/file-actions.mjs`
- `web/file-preview-content.mjs`
- `web/file-preview.mjs`
- `web/git-panel.mjs`
- `web/git-prs.mjs`
- `web/line-diff.mjs`
- `web/link-menu.mjs`
- `web/pages/git-data.mjs`
- `web/panel-handoff.mjs`
- `web/panel-moving.mjs`
- `web/phone-input.mjs`
- `web/preview-confirm.mjs`
- `web/remote/browser-shell.mjs`
- `web/remote/browser-view.mjs`
- `web/screencast-frame.mjs`
- `web/side-panel.mjs`
- `web/terminal.mjs`
- `web/visualize-frame.mjs`
- `web/visualize-widen.mjs`
- `web/work-detail.mjs`
- `web/work-side.mjs`
- `web/worktree-ui.mjs`

### G7 ToDo・Markdown の編集・その他

- `web/auth-expired.mjs`
- `web/auth-links.mjs`
- `web/brand-marks.mjs`
- `web/client-agents.mjs`
- `web/client-keyboard.mjs`
- `web/connectors-fail.mjs`
- `web/frame-bridge.mjs`
- `web/header-entries.mjs`
- `web/header-usage.mjs`
- `web/md-editor.mjs`
- `web/mobile-notify.mjs`
- `web/modal-title-bar.mjs`
- `web/notification-inbox.mjs`
- `web/onboarding.mjs`
- `web/plus-approval.mjs`
- `web/plus-host-rows.mjs`
- `web/plus-host-windows.mjs`
- `web/plus-inbox.mjs`
- `web/plus-sync.mjs`
- `web/release-notes.mjs`
- `web/session-context.mjs`
- `web/session-todo-tabs.mjs`
- `web/session-todo.mjs`
- `web/updates.mjs`
- `web/usage.mjs`
- `web/window-frame.mjs`
- `web/window-notice.mjs`
