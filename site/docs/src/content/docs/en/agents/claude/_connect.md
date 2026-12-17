<!-- Hand-written fragment (connecting). generate.mjs embeds this into Claude's page.
     The leading underscore keeps this file from becoming a page of its own. -->

## Connecting

1. Install Claude Code ([setup guide](https://code.claude.com/docs/en/setup)). Pressing "Install" on the Claude row in Pleiad opens this guide and shows the official command for your OS on the row (use "Copy" to copy it). Pleiad notices the install by itself.
2. In Pleiad, open Settings › "Agents" and press "Recheck status" on the Claude row.
3. Open "Connections" and press "Sign in" on the "CLI login" card. A sign-in link appears — press "Open the sign-in page" to open your browser and authorize with your Anthropic account (if the browser does not open, use "Copy link").
4. Wait for it to finish (it times out after about 10 minutes). When the row shows "Signed in", Claude is ready.

Claude needs the Anthropic Claude Agent SDK as well as the CLI. Press "Download" on the Claude row — you don't have to wait for the CLI install or sign-in to finish. If the download fails, press "Try again" on the row.

- To sign out, press "Sign out" on the "CLI login" card under "Connections".
- To stop a sign-in in progress, press "Cancel".

## Choosing the executable

In Settings › "Agents", the Claude row has a "Claude executable" section where you choose which claude Pleiad launches.

- "Auto (newest stable version)" uses the newest stable claude installed on the PC (prereleases such as alpha or beta are not picked).
- You can pick one of the detected candidates (PATH, native installer, Claude local, npm, WinGet, and so on), or enter a full path with "Choose a path".
- The switch happens once running Claude conversations finish (until then it shows "Switch pending" and keeps using the current executable). To switch immediately, press "Switch now", which interrupts running conversations.
- If the `PLEIAD_CLAUDE_BIN` environment variable is set, it takes precedence and the executable cannot be chosen from the screen.

This setting applies only to this PC.
