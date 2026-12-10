import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { activeBallot, buildConfig, pilotGuild, publicBallot } from "./ballot.ts";
import { object, smallJson, snowflake } from "./replies.ts";

// Keep an ambiguous create claimed across restarts. Discord's short-lived nonce
// deduplication alone cannot make tomorrow's retry safe.
export async function postBallot(env: NodeJS.ProcessEnv, db: DatabaseSync, send: typeof fetch = fetch, now = Date.now()) {
    const settings = buildConfig(env);
    if (!settings || !env.DISCORD_BOT_TOKEN) throw new Error("Missing or invalid ballot settings.");
    const ballot = await activeBallot(settings, send, now);
    if (!ballot) return "No open round.";
    const day = new Date(now).toISOString().slice(0, 10);
    const key = `${settings.channel}:${settings.endpoint}:${ballot.id}:${day}`;
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const payload = publicBallot(ballot);
    const digest = hash(JSON.stringify(payload));
    db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS ballot_posts (key TEXT PRIMARY KEY, message TEXT, digest TEXT)`);
    const saved = db.prepare("SELECT message, digest FROM ballot_posts WHERE key = ?").get(key);
    if (saved && !snowflake(saved.message)) throw new Error("Post already claimed; check delivery before retrying.");
    if (saved?.digest === digest) return "Ballot is current.";
    const base = `https://discord.com/api/v10/channels/${settings.channel}`;
    const headers = { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "content-type": "application/json" };
    const channelRes = await send(base, { headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!channelRes.ok) { await channelRes.body?.cancel(); throw new Error("Couldn't verify ballot channel."); }
    const channel = await smallJson(channelRes);
    if (!object(channel) || channel.id !== settings.channel || channel.guild_id !== pilotGuild || channel.type !== 0)
        throw new Error("Not a pilot guild text channel.");
    if (!saved && !db.prepare("INSERT OR IGNORE INTO ballot_posts (key) VALUES (?)").run(key).changes)
        return "Ballot claimed by another run.";
    const res = await send(`${base}/messages${saved ? "/" + saved.message : ""}`, {
        method: saved ? "PATCH" : "POST", headers, redirect: "error", signal: AbortSignal.timeout(8000),
        body: JSON.stringify(saved ? payload : { ...payload, nonce: hash(key).slice(0, 24), enforce_nonce: true }),
    });
    if (!res.ok) {
        await res.body?.cancel();
        if (!saved && res.status === 429) db.prepare("DELETE FROM ballot_posts WHERE key = ? AND message IS NULL").run(key);
        throw new Error(`Discord rejected the ballot request (HTTP ${res.status}).`);
    }
    const msg = await smallJson(res, 65536);
    if (!object(msg) || !snowflake(msg.id) || msg.channel_id !== settings.channel || (saved && msg.id !== saved.message))
        throw new Error("Unexpected Discord message receipt.");
    db.prepare("UPDATE ballot_posts SET message = ?, digest = ? WHERE key = ?").run(msg.id, digest, key);
    return saved ? "Ballot updated." : "Ballot posted.";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const path = process.env.POD_BUILD_STATE_DB;
        if (!path || !isAbsolute(path)) throw new Error("Set a persistent absolute database path.");
        const db = new DatabaseSync(path);
        try { console.log(await postBallot(process.env, db)); } finally { db.close(); }
    } catch { console.error("Ballot not confirmed. Check pilot configuration, permissions and the delivery ledger."); process.exitCode = 1; }
}
