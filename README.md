# EDHspace Discord

A guild-only Discord app for recording a pod's games on [EDHspace](https://edhspace.com). This repository provides the interaction adapter, not a hosted app or a game database. Running tests does not install or register anything.

## Pod commands

- **`/stats`** — Any member of the paired server can get a read-only overview link when the pod leader has enabled overview sharing. Anyone with the link can open it without signing in. **Revoke all overview links** disables it until the leader creates a new overview link.
- **`/wrapped`** — Get a private **View Pod Wrapped** button for the linked pod's latest year with games. No EDHspace login is needed. It uses the same revocable overview link as `/stats`, so overview sharing must already be enabled. For an existing paired server, its pod leader can choose **Refresh Discord commands** in pod settings once to add the command without reconnecting.
- In the website's selected stats pilot servers, `/stats` also shows a 30-day game snapshot. **`/standings`** shows wins and win rates for that period; **`/lastsession`** summarizes games from the latest played calendar date in the pod's timezone. Draft results are excluded. The website registers these pilot commands when a leader refreshes Discord commands in pod settings; the standalone registrar deliberately retains the base command set. Replies are private and require overview sharing.

- **`/pod connect code:<code>`** — Any member can pair the server with a current code from a pod leader for that server. Older pilot codes that aren't tied to a server still require **Manage Server**.
- **`/loggame`** — Any member of the paired server can request a private link to the web tracker. The first person to claim it can record one Commander game, Pauper EDH game, or draft result without an EDHspace account. Run the command again for the next game.
- **`/pod disconnect`** — A member with **Manage Server** disconnects the server and invalidates unused links.

Only the person running a command sees its reply. Treat an unclaimed link like a password: forwarding it lets the recipient claim it. Opening a preview must not claim it. A link doesn't grant pod membership, reveal secret decks, or allow changes to game history.

## Run locally

Use Node.js **24.x** and `npm ci`. No gateway connection is required.

```sh
npm test              # temporary local sockets and keys; no external API calls
npm run commands      # print command definitions only
npm start             # requires the two adapter settings below
```

Set `DISCORD_APPLICATION_ID` (application ID) and `DISCORD_PUBLIC_KEY` (64 hex characters from the app's General Information page). `PORT` defaults to 3000. No bot token is needed by the running adapter.

On Vercel, import this repository as a separate project, set those two variables for production and deploy `main`. Set Discord's **Interactions Endpoint URL** to `https://<production-host>/api/interactions`, accessible without a Vercel login. The function verifies the original bytes and uses `waitUntil` to complete the deferred private reply. The standalone Node server below is an alternative, not a second service requirement.

For an authorized pilot, expose **`POST /interactions`** behind HTTPS. Configure that public URL as the app's **Interactions Endpoint URL** in Discord. Preserve the request bytes and the `X-Signature-Ed25519` and `X-Signature-Timestamp` headers. The adapter verifies Ed25519 over `timestamp || original bytes`, requires a timestamp within five minutes and checks the application ID before responding to PING. Keep the host clock synchronized.

### Installation and registration (operator opt-in)

Use **Guild Install** with both `bot` and `applications.commands` scopes. Select **no additional bot permissions** (permissions integer `0`) and **no privileged intents**. No channel reading or member enumeration is needed. A server manager must install the bot for EDHspace to verify live guild membership.

Command registration is separate from startup and installation. Preview with `npm run commands`. Only when authorized, supply `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN` from your secret manager and explicitly choose a scope:

```sh
npm run commands -- --apply --guild GUILD_ID   # one pilot server
npm run commands -- --apply --global          # only for an explicitly authorized general rollout
```

These commands upsert `/pod`, `/stats`, `/wrapped` and `/loggame` by name without deleting other commands. Registration can partially succeed; check the chosen scope before retrying. Don't publish the token or give it to the browser.

For private testing, repeat the `--guild` command for each selected server. Install Board State in each server and pair it with a different test pod; do not disconnect the first server to add the next. Use `/stats` to check the destination before saving a real result. A game submitted during testing is saved to the paired pod's real history.

## Service contract

For a supported guild command, the adapter checks server context and requires **Manage Server** or **Administrator** for disconnect, then acknowledges with an ephemeral deferred reply. It POSTs the **unchanged request body** and both signature headers to `https://edhspace.com/api/pods?discord=interaction` without following redirects. EDHspace verifies the leader's code and its server binding. Creating a guild-bound code on the website updates an older manager-only `/pod` registration; for a paired server, its pod leader can choose **Refresh Discord commands** without disconnecting. No shared signing secret or bot authorization header is forwarded.

EDHspace independently verifies the signature, freshness, app, command, permissions and active pairing. One Discord server pairs with one pod. On PostgreSQL, a unique index routes commands by the signed server ID and keeps competing pairing requests from connecting the same server twice. Existing pairings remain active. New servers install the same app and use their own leader-issued code; no new bot token, server-specific registration, or deployment is needed once the guild-install commands are registered globally. Deploy the website's schema migration 29 before enabling this flow. Blob-only installations retain the single-pod `DISCORD_POD_ID` pilot.

The website uses **server-only** `DISCORD_BOT_TOKEN` to check live bot guild membership on claim and submit and fails closed after uninstall or if verification fails. EDHspace owns pairing, grant expiry, one-time claims and idempotent result storage; a fresh signature alone does not prevent duplicate delivery.

Return JSON `{ "message": "..." }` for success, with an optional `url`; return `{ "error": "..." }` with a non-2xx status for failure. Use short plain text without markup, embedded links, codes or tokens. The adapter accepts only `https://edhspace.com/pod-log#<uuid>.<token>` for `/loggame`, `https://edhspace.com/pods/<uuid>/shared#token=<token>` for the stats commands, and `https://edhspace.com/pods/<uuid>/shared?wrapped=latest#token=<token>` for `/wrapped`; all tokens are 43 base64url characters. Other query parameters and cross-command destinations are rejected. The fragment stays out of normal web requests. The adapter edits the original private reply, disables mentions and suppresses link previews. Invalid replies, timeouts and network errors produce a generic private message; failed delivery is never retried in a public channel.

Don't enable request/response body logging, fetch tracing, or webhook URL logging on the adapter or proxy. Interaction tokens, pairing codes and tracker links are credentials. Test locally before an authorized test-server pilot; the offline suite doesn't certify a deployed service or Discord configuration.

## Community build ballot (opt-in pilot)

Only guild `1578867231423602830` is supported. The guild must already be paired with the build's pod. No new slash command registration, gateway, player account linking, or privileged intent is required. The public post lists the current options and vote counts (first 12 for large rounds). **Open ballot** shows all options in pages of 12. Members can vote or suggest a card inside Discord regardless of whether they're signed in to EDHspace. Discord identities aren't mapped to website accounts. **View on EDHspace** gives only the requesting member the shared build link; anyone they forward it to can participate.

Each round starts empty. The bot invites players to suggest the first card; it never nominates cards. Members can open the ballot to see new suggestions before the public post refreshes.

### Website-paired ballots

For ballots posted through the website's channel binding, the interaction adapter needs only its existing Discord application ID and public verification key. No channel ID, build link, bot token or local scheduler is required by the adapter. EDHspace verifies the signed channel and its binding to this build and round before returning data or saving a choice.

The adapter checks the Discord signature, application, pilot guild, guild installation and member before handling `db:<action>:<build UUID>:<round UUID>` controls:

- `add` opens a **Suggest a card** modal immediately, without a network request. `suggest` submits the `card` text input; `vote` submits one selected suggestion UUID.
- `page` takes an additional zero-based `:<page>` suffix. The website returns `{name,round:{id,number,suggestions:[{id,name,votes}]}}`; the adapter checks the round and shows up to 12 choices privately.
- `web` expects `{url}`. Only an HTTPS shared-build link on `edhspace.com` for the requested build is shown, in a private reply.

For `suggest`, `vote`, `page` and `web`, the adapter defers privately, then POSTs the original Discord bytes and both signature headers to `https://edhspace.com/api/pods?discord=build-ballot`. It doesn't follow redirects or send a share token header. Writes return `{message}`; a failed write isn't automatically retried. Never log the signed interaction or returned share link.

### Legacy single-channel scheduler

The `pod…` controls on existing posts still use their original configuration and endpoint. The following prerequisites apply only to that flow:

1. Enable build sharing and the website's Discord ballot adapter. Keep the existing Discord application ID and public verification key configured on the interaction host. Configure `POD_BUILD_CHANNEL_ID` (one standard text channel) and `POD_BUILD_LINK` (the complete `https://edhspace.com/pods/<pod-uuid>/builds/<build-uuid>#token=<share-token>` link) **server-side** on the interaction host and scheduler. Missing or invalid settings disable ballot interactions without affecting existing commands. Do not log, commit, or put the link in a public channel message.
2. Install the same bot in the pilot guild. Grant **View Channel** and **Send Messages** in the selected channel only. The scheduler needs a server-only `DISCORD_BOT_TOKEN`; the interaction adapter does not. The **website** independently needs the pilot channel ID, app ID, verification key and bot token for installation checks. Before each channel post or edit the sender fetches that channel from Discord and checks its ID, text-channel type and exact guild ID.
3. Use a single Node 24 scheduler with a stable private disk. Set `POD_BUILD_STATE_DB` to an absolute path for a persistent SQLite ledger (not an ephemeral/serverless filesystem). All invocations must use the same ledger. After rollout approval, schedule `npm run ballot:post` from this checkout, for example every 10 minutes. **This is a live-send command**, not a preview. Nothing schedules or sends on install, server startup, or deployment. Run `npm test` for offline verification instead.

The sender posts once per open round per UTC day and edits that post when its displayed options or counts change. It skips closed/expired rounds. Overlapping create attempts share a durable claim and deterministic Discord nonce. If delivery is uncertain, it **does not retry the create**: stop the scheduler, inspect the pilot channel and ledger, and reconcile the row (record the existing message ID, or clear the claim only after confirming no delivery). Don't discard the ledger or automatically retry with another database. To disable the pilot, stop the scheduler and unset its two ballot settings on both hosts. Revoke the build share link on EDHspace if it was exposed.

The adapter reads `GET /api/pods?pod=<pod>&build=<build>&discordBallot=true` with the `x-pod-token` header, expecting `{name,status,round:{id,number,closesAt,suggestions:[{id,name,votes}]}}`. For a vote (type 3 select, `podvote:<roundUUID>` and one suggestion UUID) or suggestion (type 5 modal, `podsuggest:<roundUUID>` and text field `card`), it sends the unchanged signed bytes by POST to that exact URL with the same token and both original Discord signature headers. No Discord bot credential is sent to EDHspace, and neither request follows redirects. The website must independently verify the signed app, guild, channel, member, freshness, current round, share token, and duplicate submissions. Its `{message}` or non-2xx `{error}` becomes a private Discord reply. Native participation requires the website's POST contract, not a web session.
