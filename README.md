# EDHspace Discord

A proposed Discord app for recording a pod's games on [EDHspace](https://edhspace.com). The app will open the web tracker rather than ask players to fill out a second game form in chat.

**Status:** this repository contains the pilot design and slash command definitions. There is no installable app, hosted interaction endpoint, or live pairing yet.

## How the pilot will work

1. A pod leader opts in on EDHspace. A Discord server manager pairs that server with the pod using an expiring code.
2. Any member of the paired server runs `/loggame`. Only that member sees the reply with the tracker link. No EDHspace account is required.
3. The first person to claim the link can submit one Commander game, Pauper EDH game, or draft result. They can choose existing players and decks or add new ones, just as on the signed-in tracker. New managed players and decks remain in the pod.
4. The result appears once in the pod's history and stats. Run `/loggame` again for the next result.

The link is a bearer credential: forwarding an unclaimed link gives the recipient the ability to log that result. A link preview must not claim it. The Discord user who requested the link is not necessarily the person who submitted it or a participant in the game.

## Implementation boundary

| Discord app (this repository) | EDHspace service |
| --- | --- |
| Define guild-only commands, verify signed interactions, and reply privately. | Verify Discord's signed request independently and enforce the active pairing. |
| Forward the original signed interaction to the configured EDHspace origin. | Issue and redeem short-lived, single-use grants; serve only the form data needed to record a result. |
| Handle Discord acknowledgement deadlines and report service failures without exposing links or tokens. | Validate and atomically save the result and any new players/decks. Retried submissions must not create duplicates. |

Neither the app nor a tracker link confers pod membership, access to secret decks, or permission to edit game history. The integration does not need to read channel messages or enumerate server members. Either side must be able to disconnect the pairing and invalidate outstanding links.

## Command definitions

[`src/commands.ts`](src/commands.ts) defines the proposed global application commands. They are restricted to guild installs and guild contexts. `/pod connect` and `/pod disconnect` default to members with **Manage Server**; the future handler must also enforce that permission on every setup request.

To print the command definitions locally with Node.js 24 or later:

```sh
node --input-type=module -e 'import { commands } from "./src/commands.ts"; console.log(JSON.stringify(commands, null, 2))'
```

Printing definitions does not register commands or contact Discord. Next steps are the signed interaction handler, the EDHspace pairing and grant contract, then a test-server pilot. See Discord's [application command reference](https://docs.discord.com/developers/interactions/application-commands).
