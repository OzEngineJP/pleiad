# 0387 Antigravity の規約の改定を受け、2 つ目以降のアカウントを足す前の注意をやめる

- 状態: 承認（2026-12-01）
- 置き換えた: [0366](0366-antigravity-multiple-accounts.md) の §5「追加の前の注意（利用規約）」。ほかの決定（ファイル保存・ガード・§6 の候補）は 0366 のまま
- 関係: [0222](0222-agent-accounts-and-provider-quota.md)・[0365](0365-antigravity-on-acp.md)

## 状況

0366 §5 は、Google の FAQ の一文「Wrapping agy inside third-party coding agents or applications, or automating account rotation, is not supported under consumer plans.」を根拠に、2 つ目以降を足すたびに注意のモーダル（題「2 つ目の Google アカウントを追加します」、［理解して追加する］）を出した。Claude Code・Codex は［＋ 接続先を追加］を押せばすぐ名前の欄が開くのに、Antigravity だけ 2 回押す必要があった。3 つ目以降でも題は「2 つ目」のまま出ていた。

2026-12-01 に取った規約（https://antigravity.google/terms。版・施行日の表記はページに無く、2026-11-20 の写しは前の文）は次のとおりになっていた。

> Do not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to: (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or (c) sharing, pooling, or reselling individual entitlements across multiple users. However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party UI (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted. Violations may result in suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader Google account.

FAQ からは上の「automating account rotation」の文が消え、「headless の agy を別のハーネスからツール・サブエージェントとして呼ぶこと」への答えは「permitted」になった。違反の扱いも「Antigravity の利用の停止（異議の道あり）。Google アカウント全体には影響しない」に軽くなった。

Pleiad の呼び出し方は (a)(b)(c) のどれにも当たらない。(a) トークンは agy 自身が使い、Pleiad は印（ファイルの在り処）だけ見て中身を読まない（0366 §1）。(b) 使う口は `agy acp`（ACP）・カスタムエージェント・`session/new` の MCP・`_meta.antigravity.systemPrompt.append`・headless の `agy --print /usage` と `agy models` で、どれも規約が名指しで許可した口。agy 本体は改変していない。(c) 足せるのは本人のアカウントだけで、複数の利用者での共有・プール・転売ではない。

## 決定

1. **注意のモーダルを出さない。** エージェントの記述の `accountAddNotice`、`agentAccounts.addNotice.*`（ja・en）、追加の引数 `notice` を消す。Antigravity も［＋ 接続先を追加］を 1 回押せばすぐ名前の欄が開く（Claude Code・Codex と同じ）。画面に足す文は無い。
2. **使用量の上限での自動の切り替えは続ける**（`pickAccount`・0366 §1）。今の規約の (c) が禁じるのは複数の利用者の間の共有で、一人が自分のアカウントを回すことは明記の禁止から外れた。冒頭の「This includes, but is not limited to」は残るので、白とも言い切れない。止めるなら画面の文でなく振る舞い（選んだアカウントのまま止まる）で扱う。
3. **headless の `agy --print` は規約を理由に止めない。** 次の発言の候補づくり（`antigravity-suggest.mjs`）は、今は規約でなく「内部呼び出しを分離できる保証が無い」ことで使っていない（Issue #180）。再開するかは #180 で決める。
4. **0366 §6 の偽の `SSH_CONNECTION` の道は、引き続き入れない。** agy の挙動をごまかす方向で、(b) の「bypassing」に近い。
5. **残すもの。** ログアウトの確認（`logoutConfirm`）、ファイル保存のガード、`AGY_APP_DATA_UNREACHABLE`。規約と無関係。

## 理由

- 注意の根拠だった FAQ の文が消えた。事実と合わない注意を出し続けない。足す前に消せるものを探す（AGENTS.md）。
- 今の規約が禁じるのは複数の利用者での共有で、Pleiad は本人のアカウントしか足せない。利用者に注意する状況が無い。
- 採らなかった案: 題から「2 つ目」を外して残す（本文の候補は「Google の利用規約は、個人の利用権を複数の人で共有することを認めていません。」「自分のアカウントだけを足してください。」）。押す回数が増える割に、利用者の判断を変える情報が無い。上限での切り替えを止める: 明記の禁止が無くなった。

## 影響

- `core/backends/agents.mjs` の記述と `describeBackends` から `accountAddNotice` が無くなる。画面の ja・en の文言、`docs/backends.md`、公開文書（site/docs の Antigravity「つなぎ方」。手順が 1 つ減る）、`docs/channels.md` の古い記述（0366 で撤回済みの「Antigravity の bot は `''` だけ」）を今の形に直した。
- 規約には版・施行日の表記が無く、また変わりうる。取得日（2026-12-01）を残す。変わったら (a)(b)(c) への当てはめをやり直す。
