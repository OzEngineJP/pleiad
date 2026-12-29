<!-- Hand-written fragment (connecting). generate.mjs embeds this into Codex's page.
     The leading underscore keeps this file from becoming a page of its own. -->

## Connecting

1. Install the Codex CLI ([setup guide](https://developers.openai.com/codex/cli/)).
2. In Pleiad, open Settings › "Connections" and press "Recheck status" on the Codex row.
3. Open "Connections" and press "Sign in" on the "CLI login" card. A sign-in link appears — press "Open the sign-in page" to open your browser and authorize with your ChatGPT account (if the browser does not open, use "Copy link").
4. Wait for it to finish (it times out after about 10 minutes). When the row shows "Signed in", Codex is ready.

- To sign out, press "Sign out" on the "CLI login" card under "Connections".
- To stop a sign-in in progress, press "Cancel".

## Choosing the executable

In Settings › "Connections", the Codex row has a "Codex executable" section where you choose which codex Pleiad launches.

- "Auto (newest stable version)" uses the newest stable codex installed on the PC (prereleases such as alpha or beta are not picked).
- You can pick one of the detected candidates (PATH, standalone install, npm, the Codex app, and so on), or enter a full path with "Choose a path".
- The switch happens once running Codex conversations finish (until then it shows "Switch pending" and keeps using the current executable). To switch immediately, press "Switch now", which interrupts running conversations.
- If the `PLEIAD_CODEX_BIN` environment variable is set, it takes precedence and the executable cannot be chosen from the screen.

This setting applies only to this PC.
