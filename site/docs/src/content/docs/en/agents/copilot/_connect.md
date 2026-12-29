<!-- Hand-written fragment (connecting). generate.mjs embeds this into Copilot CLI's page.
     The leading underscore keeps this file from becoming a page of its own. -->

## Connecting

1. Install the GitHub Copilot CLI (`copilot`) ([setup guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)).
2. In Pleiad, open Settings › "Connections" and press "Recheck status" on the Copilot CLI row.
3. Open "Connections" and press "Sign in" on the "CLI login" card. Pleiad shows a command (`copilot login`). Press "Copy", run it in a terminal, and follow the prompts to sign in to GitHub Copilot (a gh CLI sign-in is also used when present).
4. The row switches to "Signed in" automatically when it finishes (it times out after about 10 minutes).

- To sign out, press "Sign out" on the "CLI login" card under "Connections" (this removes only the sign-in managed by Copilot CLI; sign out gh CLI logins or tokens from environment variables in a terminal).
- To stop waiting for sign-in, press "Cancel".
