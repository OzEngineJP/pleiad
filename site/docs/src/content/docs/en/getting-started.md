---
title: Getting started
description: Install Pleiad, connect an agent, and start your first conversation.
---

## Install

Get the build for your OS from [Download](https://pleiad.dev/download/).

- **Windows** (10 / 11): x64 or ARM64 installer. SmartScreen may appear on first launch — choose "More info" → "Run anyway".
- **macOS** (13 or later): Apple Silicon / Intel installer.
- **Linux**: there is no desktop app. There is a [browser version you run from source](https://github.com/OzEngineJP/pleiad#run-from-source).
- **Android** (13 or later): an app (APK) that connects to Pleiad running on your PC. It needs a relay server.

The desktop app notifies you about updates automatically. You can also check manually under Settings › "About". You can also ask in a conversation, for example "update Pleiad" or "restart Pleiad": the agent checks for, downloads and applies the update, or restarts on the same version, and confirms the result after reconnecting (applying and restarting follow the conversation's approval settings).

## Connect an agent

Pleiad is a host for AI agents. Each agent you use needs its own CLI installed and its own sign-in. Pricing and terms belong to each agent's provider.

1. Install the agent's CLI (each agent's guide explains how — the "Install" button under Settings › "Connections" opens it too).
2. In Pleiad, open Settings › "Connections" and press "Recheck status" so Pleiad finds the installed CLI. While you wait after pressing "Install", Pleiad notices the install by itself and the row switches without a press.
3. Open "Connections" on the agent's row and press "Sign in" on the "CLI login" card.
4. When the row shows "Signed in", the agent is ready to use.

How sign-in proceeds differs per agent:

| Agent | How you sign in | Signing out |
| --- | --- | --- |
| Claude | Open the sign-in page in a browser and authorize with your Anthropic account | "Sign out" on the "CLI login" card |
| Codex | Open the sign-in page in a browser and authorize with your ChatGPT account | "Sign out" on the "CLI login" card |
| Antigravity | Run the shown command (`agy`) in a terminal and sign in with Google | Done on the `agy` side (credentials live in the OS credential store; the "CLI login" card has no "Sign out" and shows how to sign out instead) |
| OpenCode | Run `opencode auth login` in a terminal and pick a provider | Run `opencode auth logout` in a terminal |
| Devin | Run `devin auth login` in a terminal and authorize in a browser | "Sign out" in Pleiad |
| Grok | Run `grok login` in a terminal (`grok login --device-auth` when there is no browser) | "Sign out" on the "CLI login" card |

- For Claude, Codex, OpenCode, Grok and Antigravity, "Connections" lists the CLI login, any accounts you added and compatible endpoints in one list. Add one with "+ Add connection" and pick the one new chats use with "Make default". Devin keeps "Sign in" / "Sign out" on the row.
- Sign-in waits for about 10 minutes. Press "Cancel" to stop waiting.
- Claude needs the Claude Agent SDK as well as the CLI. Press "Download" on the Claude row — you don't have to wait for the CLI install or sign-in to finish. If the download fails, press "Try again" on the row.
- OpenCode's free models work without signing in; sign in when you want to connect other providers.
- When you are using Pleiad from a phone or another PC, sign in on the PC where Pleiad runs (the host).

- On the desktop app too, if you are signed in to Pleiad Plus, you can pick Pleiad Agent from the default list of agents. When you sign out, it stays in the list but can't be selected (no restart needed). If the agent list is set by an environment variable (`PLEIAD_BACKENDS`), that list takes precedence.

See [Agents](./agents/) for the list of agents Pleiad can connect to.

## Start your first conversation

The first time you launch Pleiad, a "Welcome to Pleiad" screen appears.

1. Pick the **agent to use**. The list shows every agent — rows for agents that are not installed show "Install", and ones you are not signed in to show "Sign in", so you can connect right there. For agents whose install command is known, the row also shows the command with "Copy".
2. Pick a **working directory**. The agent reads and writes files inside this folder.
3. Press "Start conversation".

Then just write what you want in the message box and send it. For actions that need care — changing files, running commands — an approval prompt appears (answer with "Allow", "Always allow", or "Deny").

This screen cannot be closed (and "Start conversation" stays disabled) until at least one agent is usable. As soon as one is, it is selected and you can continue. Even after you have finished this screen once, if no agent is usable when Pleiad starts, a "No agent is available" screen appears.

If you send a message and the agent can't be found, the send line shows "Resend" and "Cancel". Install or sign in right there, then press "Resend" to carry on.

You can change the agent and working directory in the conversation at any time. You can also add agents and sign in later under Settings › "Connections".

Conversation to-dos prompt the agent to read the list before work, add tasks for work with several steps, and record starts, completions, and outputs. An item that cannot start until earlier items are done gets that link even when the steps form a single line. Finished items stay, marked done. This is on by default for all agents, including delegated conversations. To turn it off, open Settings › "Plugins" › "Instructions", then "Pleiad instructions", and switch off "Conversation to-dos".

## Open visualizations and files in the side panel

When an agent produces HTML or a visualization, it appears as a card in the conversation. In the side panel (the conversation browser) you can open them as pages, alongside files, folders, git, and plugins.

- "Open in page" on a card opens the **current contents of the original HTML** in the side panel. If the original file is gone, it switches to the version saved in the conversation and tells you so.
- Under "+" (new tab), "This conversation" lists shortcuts to Changes and Plugins, plus the conversation's visualizations (newest five with "Show all"). Pressing a row opens the original HTML; records without a recorded original open the "saved version" directly.
- A "saved version" tab shows a "Saved version" badge and its title in the address bar. It is a snapshot of how it looked when saved — not the current original file.
- Cards have an "Open in default browser" button, and the "⋯" on a row or card lets you reveal the original in Explorer, copy its path, open the saved version, or save the HTML (records without an original path do not show path-based actions. On screens opened from another device, actions that operate on the PC running Pleiad are not shown).

### Move the side panel to a separate window

On a computer, open "⋮" in the panel's address bar and choose "Move to new window". To put the panel back, open "⋮" in the new window and choose "Return to main window". **Closing the new window also closes the panel.** The move option is unavailable in the phone layout and mobile app.

Press the side panel button in the main window to bring the new window to the front. When you switch conversations, the new window shows the selected conversation's panel. Files, Git, and browser tabs open there. The table of contents and conversation search stay in the main window.

- **Desktop app** — The panel uses the same title bar as the main window and remembers its last position and size. If that display is unavailable, the app tries the right side of the main window, then the left, then overlaps it. The panel window stays open and reconnects when you reload the main window.
- **Web app** (including Pleiad Plus) — The panel opens in a picture-in-picture window if supported, or in a regular window with an address bar. Reloading the main window closes the separate window and returns the panel to the right.

## "Chats" and "Bots" in the sidebar

The switch at the top of the sidebar picks one of two lists.

- **Chats**: ordinary conversations only.
- **Bots**: routines, bots, and channels. Each bot appears once. Open a direct message (DM) thread from its original post in the DM. Temporary chats with bots appear under Chats.

### Use multiple hosts

Conversations on PCs and cloud hosts using the same [data location](../data-location/) appear in one list. With several hosts, the list and search results show “host name / folder name”. Filter by one host in the sidebar to see only its conversations, with just the folder name on each row.

When a PC is offline, you can still see titles and status and search by title. Reconnect the PC to search messages or reply.

Chats, threads, and bots you create while the sidebar list is filtered by host, working folder, agent, and so on inherit that filter. A new item never disappears from the list right after you create it. When you filter by several agents, the default agent is used if it is among them; otherwise the first one.

### Start a channel thread

Creating a channel doesn’t require a host. Choose a host in the input when posting to start a new thread. Threads on different hosts appear in the same channel. The unread count is the number of unread threads.

The first message fixes the host for a chat or thread. Every bot you call in a thread runs on that host.

## Organization workspaces and PCs

To start a thread in a team channel or DM, choose a PC shared with the team or an organization cloud host. A regular member’s host can start threads only in channels and DMs that member belongs to. An owner’s or administrator’s shared host can start threads in any channel.

To start new threads on a shared PC, turn on “Let members use this PC” in Settings › “Remote access” › “Share with organization” and register a working folder.

A chat in an organization workspace runs only on PCs connected to that organization (and the organization's cloud PCs). In the input's host list, a PC that isn't connected shows as an unavailable row, "Not connected to this workspace". Press "Connect" on the row to open Settings › "Remote access" › "Share with organization" › "Workspaces this PC uses", with that organization's checkbox focused.

- When no host is usable, the host chip reads "Choose a host" and shows "No usable host" with "Connect this PC". The button is not shown for organizations that don't allow personal PCs.
- If the PC of an earlier conversation isn't connected to the organization, sending shows "This conversation's PC is not connected to <organization>". A conversation can't be moved to another host.
- Right after launch or sign-in, Pleiad checks only after it has finished reading your Plus subscription, so the first message is no longer rejected with "This PC is not shared".

On a cloud PC, Pleiad Agent is included among the automatic-delegation candidates (the list is never empty, so delegation works). The cost of judging how hard a task is, to choose where to delegate, is charged to the organization that owns the cloud PC. Automatic delegation on the desktop app is unchanged.

## Edit or delete a post

In channels and threads, use the menu on your own post ("⋯") to edit or delete it later.

- **Edit**: change the text in the band above the input and press "Save". An edited post shows "(edited)"; hover to see when. Editing alone doesn't wake a bot — only a bot you newly `@`-mention in the edit is woken.
- **Delete**: the post disappears immediately without a confirmation, and "Post deleted" with "Undo" shows for about 6 seconds. Press it in that time to restore the post. If there are posts after it, a "Deleted post" row remains. Deleting a root post keeps the thread's replies.
- **What bots see**: a bot that read the post gets a mark that it was edited or deleted the next time something is delivered to it.
- **Whose posts**: you can edit and delete your own posts. A bot's post can be deleted but not edited. In an organization channel, neither is offered until the post records who wrote it.

## Archive or delete a channel

Choose "Archive" from the channel row's "⋯" menu to move the channel into "Archived channels" in the list. Archived channels cannot receive new posts. To bring one back, choose "Unarchive" from its "⋯" menu.

An archived ordinary channel can be permanently deleted with "Delete channel" in its "⋯" menu. Pressing "Delete" in the confirmation removes the channel, its posts, threads, conversations, and any routines configured for it. Deletion cannot be undone.

## Create a bot

In the Bots list, press "＋" on the "Bots" heading. If you have no bots yet, opening the Bots list starts at step 1.

1. Enter a **name**.
2. Choose a **color**.
3. Write a **persona** (personality, role, tone) and press "Create". The persona can be left empty.

"Next" and "Back" move between steps. The agent, model, and approval mode are set to their defaults and can be changed later on the bot's page. When the bot is created, its DM opens.

### Continue a DM with a bot

Each new post in a bot DM starts a thread. To continue a conversation, reply in its thread. Previous messages are grouped in “Earlier conversation”.

### Choose where bots and routines run

A new bot DM thread defaults to the bot’s “Main host”. To change the default, select another host under “How it runs” on the bot page and choose “Make this the main host”.

For the candidate order and approval mode on other hosts, choose “Same as the main host” or “Only for this host”. The bot skips unavailable candidates. If none work, choose a candidate available on that host. Set allowed folders separately for each host.

A routine runs only on the host where you created it. To move it, ask a bot or a chat to run the routine on another host, and approve the change. It takes effect on the next run. Check the bot’s folder on the new host too.

## Change a bot's color

A bot's face is a single big-eyed face. You can only choose one of 8 colors — emoji and images are no longer available. On the bot's page, press the face and pick a color; it changes right away.

Bots that previously had an emoji or an image are shown with a colored face (the saved emoji and image are kept but not used for display).

## Send a DM to another member

In an organization workspace, you can send one-on-one direct messages (DMs) to other members of the same workspace. Member DMs are unavailable in personal workspaces.

Open "Bots" in the sidebar, press "+" next to "DM", and choose a member. To return to the conversation, select their name under "DM".

Only the two of you can read the conversation. Bots won't respond even if you mention them with `@`, and they don't save the conversation to memory. Posts and replies from the other member follow your notification settings for mentions.

## Make a call

Press "Start a call" in a channel, thread, or DM. In a DM with another member, you can talk one-on-one. In the desktop app, calls open in a separate window. Minimize it to switch to a compact view.

The person you call gets an incoming call notification. If they don't answer, they see a missed call and you can press "Call again" while the call is still open.

If you start a call in a DM or thread, messages you type during the call go to that DM or thread. In a channel, they go to a new thread created when the call starts.

The transcript appears on the call screen. It isn't posted to the chat. The conversation shows when the call started and ended and who joined.

In channels and threads, bots don't join automatically. Choose "Add a bot" on the call screen to add one. In a DM with a bot, the bot joins from the start. On your organization's cloud, voice is available only in DM calls between you and a bot.

## Call a bot with @

Type `@` in the input of a channel or its thread to see bot suggestions. The bot you pick becomes one block of "face + name", and one Backspace or the block's "×" removes it. You can line up as many as you like, and all of them are reached. After sending, the recipients still show as blocks in the bot's color.

- **Without @**: in a DM with a bot, the message goes to that bot; in a thread a bot has already answered, it goes to the bot that answered before. A channel's first post, or a thread no bot has answered yet, gets no response. Before you send, a line above the input says "Nobody is mentioned, so no bot will respond" with a "Call @bot" button; press it to insert the block.
- **Bots that aren't members**: calling a bot that isn't a channel member with `@` adds it to the members when you post, and tells you ("Added … to the channel members").
- **How a bot runs**: under a thread's input there are only attachments and send. The model, working folder, and approval mode are set on the bot's page (they can't be changed per thread).

## Use a bot's next-message suggestions

After a bot replies in a channel, thread, or DM, the input shows suggested next messages based on the conversation. Choose one to put it in the input as a draft, then edit it before sending. Choosing a suggestion does not send it. Use Tab to select a suggestion and Shift+Tab to switch suggestions.

## Delete a bot you created

On the bot's page, press the "⋯" next to "Open DM" and choose "Delete bot…". You can also right-click the bot in the sidebar. Review what will be deleted and which conversations will be kept, then press "Delete". Built-in bots cannot be deleted.

Deleting a bot removes its settings, activity notes, and dedicated memories, and pauses its routines. Past conversations remain available under Chats for reading, but you cannot send more messages to them. If work, approval, or sending is pending, wait for it to finish before deleting the bot. Deletion cannot be undone.
