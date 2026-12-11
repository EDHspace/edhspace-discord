import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { it } from "node:test";
import { config, interaction } from "../src/interactions.ts";
import { createAdapter } from "../src/server.ts";
import { register } from "../src/register.ts";

const keys = generateKeyPairSync("ed25519");
const settings = config({ DISCORD_PUBLIC_KEY: keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"),
    DISCORD_APPLICATION_ID: "123" });
const base = { type: 2, application_id: "123", guild_id: "456", context: 0, token: "offline.token",
    member: { permissions: "0" }, authorizing_integration_owners: { "0": "456" }, data: { type: 1, name: "loggame" } };
const link = `https://edhspace.com/pod-log#360a8cd4-fd77-4c48-bb3e-632a2aab61dd.${"Z".repeat(43)}`;
const noRequests: typeof fetch = async () => { throw new Error("Unexpected request"); };

function fixture(value: unknown = base, seconds = 0) {
    const bytes = Buffer.from(typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n");
    const stamp = String(Math.floor(Date.now() / 1000) + seconds);
    const sig = sign(null, Buffer.concat([Buffer.from(stamp), bytes]), keys.privateKey).toString("hex");
    return { bytes, stamp, sig };
}
function run(value: unknown, send = noRequests) {
    const f = fixture(value);
    return interaction(settings, f.bytes, f.stamp, f.sig, send);
}
function checkPrivate(value: unknown) {
    const { status, reply, finish } = run(value);
    assert.equal(status, 200);
    assert.ok("data" in reply && typeof reply.data === "object" && reply.data && "content" in reply.data);
    assert.equal(typeof reply.data.content, "string");
    assert.deepEqual(reply, { type: 4, data: { content: reply.data.content, flags: 64, allowed_mentions: { parse: [] } } });
    assert.equal(finish, undefined);
}

it("answers authenticated PING only for this application", () => {
    assert.deepEqual(run({ type: 1, application_id: "123" }), { status: 200, reply: { type: 1 } });
    assert.equal(run({ type: 1, application_id: "321" }).status, 403);
    assert.equal(run("{").status, 400);
    assert.equal(run({ ...base, type: 4 }).status, 400);
    assert.throws(() => config({ DISCORD_APPLICATION_ID: "123", DISCORD_PUBLIC_KEY: "ab" }));
});

it("rejects forged, malformed, missing, expired or future signatures", () => {
    const f = fixture();
    for (const [bytes, stamp, sig] of [
        [Buffer.concat([f.bytes, Buffer.from(" ")]), f.stamp, f.sig],
        [f.bytes, f.stamp, undefined], [f.bytes, undefined, f.sig], [f.bytes, "invalid", f.sig],
        [f.bytes, f.stamp, "ab".repeat(64)], [f.bytes, f.stamp, f.sig + "," + f.sig],
    ] as const) {
        assert.equal(interaction(settings, bytes, stamp, sig, noRequests).status, 401);
    }
    for (const age of [-301, 301]) {
        const { bytes, stamp, sig } = fixture(base, age);
        assert.equal(interaction(settings, bytes, stamp, sig, noRequests).status, 401);
    }
});

it("allows members to submit a pairing code but requires Manage Server or Administrator to disconnect", () => {
    for (const change of [{ guild_id: null }, { context: 1 }, { member: null }, { data: { name: "unknown", type: 1 } },
        { authorizing_integration_owners: { "1": "999" } }, { authorizing_integration_owners: { "0": "999" } }]) {
        checkPrivate({ ...base, ...change });
    }
    for (const sub of [
        { type: 1, name: "connect", options: [{ name: "code", type: 3, value: link.split("#")[1] }] },
        { type: 1, name: "disconnect" },
    ]) {
        const data = { type: 1, name: "pod", options: [sub] };
        checkPrivate({ ...base, data, authorizing_integration_owners: undefined, member: { permissions: "32" } });
        for (const permissions of ["-1", undefined]) checkPrivate({ ...base, data, member: { permissions } });
        if (sub.name === "disconnect") checkPrivate({ ...base, data });
        for (const permissions of sub.name === "connect" ? ["0", "32", "8"] : ["32", "8"]) {
            assert.deepEqual(run({ ...base, data, member: { permissions } }).reply, { type: 5, data: { flags: 64 } });
        }
    }
    checkPrivate({ ...base, member: { permissions: "32" }, data: { type: 1, name: "pod", options: [{ type: 1, name: "connect" }] } });
    for (const token of ["", "..", "a/b", "a?b"]) assert.equal(run({ ...base, token }).status, 400);
});

it("serves HTTP, preserves original signed bytes and sends a link button only in the deferred private reply", async t => {
    const f = fixture();
    const edited = Promise.withResolvers<void>();
    let forwarded = 0;
    const server = createAdapter(settings, async (url, init) => {
        try {
            assert.equal(init?.redirect, "error");
            if (init.method === "POST") {
                forwarded++;
                assert.equal(url, "https://edhspace.com/api/pods?discord=interaction");
                assert.deepEqual(init.headers, { "content-type": "application/json",
                    "x-signature-ed25519": f.sig, "x-signature-timestamp": f.stamp });
                assert.deepEqual(Buffer.from(init.body as Uint8Array), f.bytes);
                return Response.json({ message: "Here's your link.", url: link });
            }
            assert.equal(init.method, "PATCH");
            assert.equal(url, "https://discord.com/api/v10/webhooks/123/offline.token/messages/@original");
            assert.deepEqual(JSON.parse(String(init.body)), { content: "Here's your link.", allowed_mentions: { parse: [] },
                components: [{ type: 1, components: [{ type: 2, style: 5, label: "Record a game", url: link }] }] });
            edited.resolve();
            return new Response(null, { status: 204 });
        } catch (e) { edited.reject(e); throw e; }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/interactions`;
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await fetch(url + "/wrong")).status, 404);
    assert.equal((await fetch(url, { method: "POST", body: f.bytes })).status, 401);
    assert.equal((await fetch(url, { method: "POST", body: Buffer.alloc(65537) })).status, 413);
    const ack = await fetch(url, { method: "POST", body: f.bytes,
        headers: { "x-signature-timestamp": f.stamp, "x-signature-ed25519": f.sig } });
    assert.equal(ack.status, 200);
    assert.deepEqual(await ack.json(), { type: 5, data: { flags: 64 } });
    await edited.promise;
    assert.equal(forwarded, 1);
});

it("returns plain service errors privately and fails closed on malformed replies, links and network failures", async () => {
    const fallback = "EDHspace couldn't complete this command. Try again in a moment.";
    const cases: [Response | null, string][] = [
        [Response.json({ error: "Run /pod connect first.", url: link }, { status: 409 }), "Run /pod connect first."],
        [Response.json({ message: "Run /loggame to record your next game." }), "Run /loggame to record your next game."],
        [Response.json({ message: "Visit bad.example" }), fallback],
        [Response.json({ message: "Use [this](https://bad.example)" }), fallback],
        [Response.json({ message: "@everyone" }), fallback],
        [Response.json({ message: "x".repeat(17000) }), fallback],
        [new Response("not JSON"), fallback], [null, fallback],
        ...[link.replace("https:", "http:"), link.replace(".com/", ".com.evil/"), link.replace(".com/", ".com@evil/"),
            link.replace("log#", "log?q=1#"), link.replace("#", "/#"), link.slice(0, -1), link + "/x",
            link.replace("360a8cd4", "notauuid")].map((url): [Response, string] => [Response.json({ message: "Open", url }), fallback]),
    ];
    for (const [res, expected] of cases) {
        let body;
        const { finish } = run(base, async (_url, init) => {
            if (init?.method === "PATCH") { body = JSON.parse(String(init.body)); return new Response(); }
            if (res) return res;
            throw new Error("sensitive network error");
        });
        await finish!();
        assert.deepEqual(body, { content: expected, allowed_mentions: { parse: [] } });
    }
});

it("offers the signed-out overview button only for a matching command and destination", async () => {
    const shared = `https://edhspace.com/pods/360a8cd4-fd77-4c48-bb3e-632a2aab61dd/shared#token=${"Z".repeat(43)}`;
    for (const [name, url] of [["stats", shared], ["standings", shared], ["lastsession", shared], ["loggame", shared], ["stats", link],
        ["stats", shared.replace(".com/", ".com.example/")]]) {
        let body;
        const answer = run({ ...base, data: { type: 1, name } }, async (_, init) => {
            if (init?.method !== "PATCH") return Response.json({ message: "Open the overview.", url });
            body = JSON.parse(String(init.body));
            return new Response();
        });
        assert.deepEqual(answer.reply, { type: 5, data: { flags: 64 } });
        await answer.finish!();
        assert.deepEqual(body, ["stats", "standings", "lastsession"].includes(name) && url === shared
            ? { content: "Open the overview.", allowed_mentions: { parse: [] },
                components: [{ type: 1, components: [{ type: 2, style: 5, label: "View pod stats", url }] }] }
            : { content: "EDHspace couldn't complete this command. Try again in a moment.", allowed_mentions: { parse: [] } });
    }
});

it("offers Wrapped privately only for its exact signed-out recap destination", async () => {
    const shared = `https://edhspace.com/pods/360a8cd4-fd77-4c48-bb3e-632a2aab61dd/shared#token=${"Z".repeat(43)}`;
    const wrapped = shared.replace("/shared#", "/shared?wrapped=latest#");
    const wrongLinks = [
        shared, link, wrapped.replace("latest", "2026"), wrapped.replace("latest", "latest&extra=1"),
        wrapped.replace("?wrapped=latest", "?extra=1&wrapped=latest"), wrapped.replace(".com/", ".com.example/"),
        wrapped.replace("https:", "http:"), wrapped.replace("/shared?", "/shared/?"),
        wrapped.slice(0, -1), wrapped + "&extra=1",
    ];
    for (const [name, url] of [
        ["wrapped", wrapped], ...wrongLinks.map(url => ["wrapped", url]),
        ...["stats", "standings", "lastsession", "loggame"].map(name => [name, wrapped]),
    ]) {
        let body;
        const answer = run({ ...base, data: { type: 1, name } }, async (_, init) => {
            if (init?.method !== "PATCH") return Response.json({ message: "Anyone with this link can view Pod Wrapped without signing in.", url });
            body = JSON.parse(String(init.body));
            return new Response();
        });
        assert.deepEqual(answer.reply, { type: 5, data: { flags: 64 } });
        await answer.finish!();
        assert.deepEqual(body, name === "wrapped" && url === wrapped
            ? { content: "Anyone with this link can view Pod Wrapped without signing in.", allowed_mentions: { parse: [] },
                components: [{ type: 1, components: [{ type: 2, style: 5, label: "View Pod Wrapped", url }] }] }
            : { content: "EDHspace couldn't complete this command. Try again in a moment.", allowed_mentions: { parse: [] } });
    }
    checkPrivate({ ...base, data: { type: 1, name: "wrapped", options: [{ type: 3, name: "year", value: "2026" }] } });
});

it("previews offline and registers only after explicit opt-in, without deleting other commands", async () => {
    let calls = 0;
    const env = { DISCORD_APPLICATION_ID: "123", DISCORD_BOT_TOKEN: "test-token" };
    const preview = JSON.parse(await register([], {}, noRequests));
    assert.deepEqual(preview.map((c: { name: string }) => c.name), ["loggame", "stats", "wrapped", "pod"]);
    assert.equal(preview.find((c: { name: string }) => c.name === "pod").default_member_permissions, null);
    for (const args of [["--apply"], ["--guild", "456"], ["--apply", "--guild"], ["--apply", "--guild", "abc"], ["--apply", "--all"]]) {
        await assert.rejects(register(args, env, noRequests), /Usage/);
    }
    await assert.rejects(register(["--apply", "--global"], {}, noRequests), /requires/);
    for (const guild of [false, true]) {
        await register(guild ? ["--apply", "--guild", "456"] : ["--apply", "--global"], env, async (url, init) => {
            assert.equal(url, `https://discord.com/api/v10/applications/123${guild ? "/guilds/456" : ""}/commands`);
            assert.equal(init?.method, "POST");
            assert.equal(init.redirect, "error");
            assert.equal(new Headers(init.headers).get("authorization"), "Bot test-token");
            const command = JSON.parse(String(init.body));
            const { contexts, integration_types, ...rest } = preview[calls++ % preview.length];
            assert.deepEqual(command, guild ? rest : { ...rest, contexts, integration_types });
            return new Response();
        });

    }
    assert.equal(calls, 8);
    await assert.rejects(register(["--apply", "--guild", "456"], env, async () => new Response("sensitive error", { status: 429 })), /HTTP 429/);
});

it("renders a bounded native session summary with no mention parsing", async () => {
    const shared = `https://edhspace.com/pods/360a8cd4-fd77-4c48-bb3e-632a2aab61dd/shared#token=${"Z".repeat(43)}`;
    const message = "Friday · Last session · 2026-12-05\n1 game · 0 draws\n1. house_cat — 1 win / 1 game (100%)\nGame 1 (7 turns): house_cat — Dragon tokens";
    let body;
    const answer = run({ ...base, data: { type: 1, name: "lastsession" } }, async (_, init) => {
        if (init?.method !== "PATCH") return Response.json({ message, url: shared });
        body = JSON.parse(String(init.body));
        return new Response();
    });
    assert.deepEqual(answer.reply, { type: 5, data: { flags: 64 } });
    await answer.finish!();
    assert.equal(body.content, message);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
});
