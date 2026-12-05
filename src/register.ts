import { pathToFileURL } from "node:url";
import { commands } from "./commands.ts";
import { snowflake } from "./interactions.ts";

export async function register(args: string[], env: NodeJS.ProcessEnv, send: typeof fetch = fetch) {
    if (!args.length) return JSON.stringify(commands, null, 2);
    if (args[0] !== "--apply" || !((args.length === 2 && args[1] === "--global") ||
        (args.length === 3 && args[1] === "--guild" && snowflake(args[2])))) {
        throw new Error("Usage: npm run commands -- --apply --guild GUILD_ID or --apply --global");
    }
    if (!snowflake(env.DISCORD_APPLICATION_ID) || !env.DISCORD_BOT_TOKEN?.trim()) {
        throw new Error("Registration requires DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.");
    }
    const guild = args[2];
    const url = `https://discord.com/api/v10/applications/${env.DISCORD_APPLICATION_ID}${guild ? `/guilds/${guild}` : ""}/commands`;
    for (const { contexts, integration_types, ...command } of commands) {
        // Upsert these commands by name; never bulk-replace unrelated commands.
        const res = await send(url, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
            headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify(guild ? command : { ...command, contexts, integration_types }),
        });
        await res.body?.cancel();
        if (!res.ok) throw new Error(`Registration failed for ${command.name} (HTTP ${res.status}).`);
    }
    return `Registered ${commands.length} ${guild ? "guild" : "global"} commands.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try { console.log(await register(process.argv.slice(2), process.env)); }
    catch { console.error("Registration failed. Check the arguments, credentials and Discord rate limits."); process.exitCode = 1; }
}
