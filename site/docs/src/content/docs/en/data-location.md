---
title: Data location
description: Use one list across PCs and find out where your messages stay when you move your data.
---

In versions with “Data location” in Settings, you can keep the following personal workspace data in one place.

- **Conversation list** — chat and thread titles, status, dates, times, host names, and working folder names.
- **Channels** — names, settings, and status headings.
- **Bots and memory** — bot settings, [memories](../memory/), routines, and bot to-dos.
- **Pages** — pages, databases, and page attachments. All pages appear in one list. You don’t choose a location for each new page.

**Chat and thread messages and attachments stay on the PC or cloud host where the conversation started.** This includes channel posts and replies. Moving your data won’t recover messages or attachments stored only on a lost PC.

## Choose a location

| Location | When to use it |
| --- | --- |
| This PC | You mainly use one PC. No sign-in is required. Other devices can’t open the list or pages when this PC is offline. |
| Your own server | You use several devices and want to manage server updates and backups yourself. |
| Pleiad Plus | You use several devices and want Pleiad to manage the server. You need a personal subscription. |

You can open and edit pages on any device connected to the same location.

Your personal list shows only data from the selected location. The [host name in the list](../getting-started/) tells you where that conversation runs.

## Move or add data

Signing in or subscribing alone doesn’t move data. If prompted after signing in, you can start the move there.

1. In your personal workspace, open Settings › “Data location” and select “Change”.
2. Choose a location. For Pleiad Plus, sign in. For your own server, enter the server URL and registration code, then select “Connect”.
3. Select “Next” and review “What moves” and “What doesn't move”.
4. Select “Move”. If the destination already has data, select “Add”.

If you see “Your data is in more than one place”, select “Combine”. Check the destination and the PCs included, then select “Combine”. Bots with the same name stay separate. The later arrival gets a number after its name.

If the move fails, you can still use the original data. Check the connection and try again. Deleting old data from “Previous location” after a move is permanent. Chat and thread messages and attachments remain on their hosts.

## Move back to this PC

On the PC you want to use, select “Change” and choose “This PC”. Check how many conversations started on other hosts will leave the list, then select “Move”. Their messages stay on those hosts. Your Pleiad Plus subscription continues.

## Add data you left on a PC

If you chose “Later” or a PC was offline when you combined data, its data stays out of the list. The bots and routines in that data stay paused until you add it.

Connect the PC and open Settings › “Data location” › “Data not moved yet”. Select “Add” beside the PC and confirm with “Add”. “Remove” only removes the entry from this section. It leaves the data on the PC.

## Signing out and the end of a subscription

If you use Pleiad Plus for storage, sign back in to the same account to access your data. Signing out doesn’t delete saved data. If signing out will stop conversations running on this PC, you’ll see how many before you confirm.

If you use this PC or your own server, you can keep using your personal data. Sign in to open a team workspace.

When your personal Pleiad Plus subscription ends, your data is read-only for 30 days. Before the displayed deadline, select “Move” to transfer it to this PC or your own server. Messages from conversations started in the cloud stay there. After the deadline, select “Resume Pleiad Plus” to access your Plus data.

## Connection problems

- **Your data location is unreachable** — You can use the last list you loaded and conversations on this PC. You can’t change channel or bot settings. Select “Check now” in “Data location” to check the connection.
- **The PC where a conversation started is offline** — Titles and status remain visible in the list. Reconnect that PC to read messages, send a reply, or change the title or status. You can start a new thread on another host.
- **Your sign-in has expired** — You can read the last list you loaded and conversations on this PC. Sign in again to send messages.

## Team data

Team channels, bots, and memories stay in the organization’s Pleiad Plus workspace when you change your personal location. Data on a PC for teams you belong to moves automatically while you’re signed in. Items you don’t have permission to move stay on the PC. They move too once the PC’s owner becomes an owner or administrator of the organization.

## Set up your own server

Enable storage on a dedicated relay server for your personal use. The server operator can read conversation titles, bot instructions, memories, pages, and page attachments.

1. From the root of the Pleiad source tree, run `docker build -f relay/Dockerfile -t pleiad-relay .`.
2. Generate a random registration code of at least 32 characters and set it as the `RELAY_ENROLL_SECRET` environment variable.
3. Start the server with the command below. Set both `RELAY_DATA_DIR` and the volume so data survives container replacement.

```sh
docker run -d --name pleiad-relay --restart unless-stopped -p 127.0.0.1:8080:8080 -e RELAY_ENROLL_SECRET -e RELAY_TRUST_PROXY=1 -e RELAY_DATA_DIR=/data -v pleiad-relay:/data pleiad-relay
```

Configure a reverse proxy to accept HTTPS connections and forward them to port 8080 on this server. Enable WebSocket forwarding. Use the HTTPS URL and registration code under “Your own server”.

Back up the entire volume. If you use “Reconnect” to connect to an empty server, you may be able to restore the conversation list, channels, bots, and memories from your PC. Pages can only be restored from a server backup.
