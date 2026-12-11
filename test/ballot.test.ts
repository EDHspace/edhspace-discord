import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { buildConfig, pilotGuild, publicBallot } from "../src/ballot.ts";
import { config, interaction } from "../src/interactions.ts";
import { postBallot } from "../src/post-ballot.ts";

const pod = "01234567-aaaa-4bbb-accc-012345678901", build = "01234567-aaaa-4bbb-accc-012345678902";
const round = "01234567-aaaa-4bbb-accc-012345678903", channel = "123456789012345678";
const app = "987654321012345678";
const key = generateKeyPairSync("ed25519");
const token = "Z".repeat(43);
const env = { POD_BUILD_CHANNEL_ID: channel, POD_BUILD_LINK: `https://edhspace.com/pods/${pod}/builds/${build}#token=${token}`,
    DISCORD_BOT_TOKEN: "offline-bot", DISCORD_APPLICATION_ID: app,
    DISCORD_PUBLIC_KEY: key.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex") };
const settings = config(env);
const endpoint = `https://edhspace.com/api/pods?pod=${pod}&build=${build}&discordBallot=true`;
const base = { id: String(BigInt(Date.now() - 1420070400000) << 22n),
    type: 3, guild_id: pilotGuild, channel_id: channel, application_id: app, context: 0, token: "offline.interaction",
    authorizing_integration_owners: { "0": pilotGuild }, member: { user: { id: "987654321012345679" } } };
const vote = { custom_id: `podvote:${round}`, component_type: 3, values: [build] };
const suggest = { custom_id: `podsuggest:${round}`, components: [{ type: 1, components: [{ type: 4, custom_id: "card", value: "Opt" }] }] };
const click = (id: string) => ({ component_type: 2, custom_id: id });
const suggestions = Array.from({ length: 28 }, (_, i) =>
    ({ name: `Card ${i}`, votes: i, id: `aaaaaaaa-bbbb-4ccc-addd-${String(i).padStart(12, "0")}` }));
const ballot = { name: "@everyone", status: "active", round: { id: round, number: 2, closesAt: "2099-01-01T12:00:00Z", suggestions } };
const never: typeof fetch = async () => { assert.fail("Unexpected network request"); };
function run(body: object, send = never, cfg = settings) {
    const raw = Buffer.from(JSON.stringify(body, null, 2) + "\n");
    const stamp = String(Math.floor(Date.now() / 1000));
    const sig = sign(null, Buffer.concat([Buffer.from(stamp), raw]), key.privateKey).toString("hex");
    return { answer: interaction(cfg, raw, stamp, sig, send), raw, stamp, sig };
}

it("leads with suggesting until players have submitted cards to vote on", () => {
    const current = { name: "Pod build", id: round, number: 2, closes: Date.now() };
    const actions = (items: typeof suggestions) => JSON.stringify(publicBallot({ ...current, suggestions: items }).components[0].components[0]);
    assert.match(actions([]), /podadd:/);
    assert.match(actions(suggestions.slice(0, 1)), /podpage:/);
});

it("limits bearer links, rejects off-pilot, malformed and disabled components before I/O", () => {
    for (const link of [undefined, env.POD_BUILD_LINK.replace("https:", "http:"),
        env.POD_BUILD_LINK.replace(".com/", ".com.example/"), env.POD_BUILD_LINK + "&extra=1",
        env.POD_BUILD_LINK.replace("#", "?")])
        assert.equal(buildConfig({ ...env, POD_BUILD_LINK: link }), undefined);
    for (const patch of [{ guild_id: "456" }, { channel_id: "123" }, { context: 1 }, { authorizing_integration_owners: { "1": "987" } },
        { member: null }, { data: { ...vote, values: ["x"] } }, { type: 5, data: vote },
        { type: 5, data: { ...suggest, components: [] } }, { data: click(`podadd:${round}:extra`) }]) {
        const { answer } = run({ ...base, data: vote, ...patch });
        assert.equal(answer.finish, undefined);
        assert.equal((answer.reply as {data:{flags:number}}).data.flags, 64);
    }
    assert.equal(run({ ...base, data: vote }, never, config({ ...env, POD_BUILD_LINK: "" })).answer.finish, undefined);
    const modal = run({ ...base, data: click(`podadd:${round}`) }).answer;
    assert.match(JSON.stringify(modal.reply), /"type":9/);
    assert.match(JSON.stringify(modal.reply), /"custom_id":"card"/);
    const web = run({ ...base, data: click(`podweb:${round}`) }).answer;
    assert.match(JSON.stringify(web.reply), /"flags":64/);
    assert.ok(JSON.stringify(web.reply).includes(env.POD_BUILD_LINK));
});

it("forwards the original signed vote and modal with only the share token; replies privately", async () => {
    for (const [type, data, status] of [[3, vote, 200], [5, suggest, 200], [3, vote, 409]] as const) {
        const calls: { url: string; init?: RequestInit }[] = [];
        const { answer, raw, stamp, sig } = run({ ...base, type, data }, async (url, init) => {
            calls.push({ url: String(url), init });
            return init?.method === "PATCH" ? new Response() :
                Response.json(status === 200 ? { message: "Choice saved." } : { error: "Round closed." }, { status });
        });
        assert.deepEqual(answer.reply, { type: 5, data: { flags: 64 } });
        await answer.finish!();
        assert.deepEqual(calls.map(c => c.url), [endpoint, `https://discord.com/api/v10/webhooks/${app}/offline.interaction/messages/@original`]);
        assert.equal(calls[0].init?.method, "POST");
        assert.equal(calls[0].init?.redirect, "error");
        assert.deepEqual(calls[0].init?.headers, { "content-type": "application/json", "x-pod-token": token,
            "x-signature-ed25519": sig, "x-signature-timestamp": stamp });
        assert.deepEqual(Buffer.from(calls[0].init?.body as Uint8Array), raw);
        assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { content: status === 200 ? "Choice saved." : "Round closed.", allowed_mentions: { parse: [] } });
        assert.equal(interaction(settings, Buffer.concat([raw, Buffer.from(" ")]), stamp, sig, never).status, 401);
    }
});

it("pages over all current choices privately and rejects last round's ballot", async () => {
    for (const [id, count] of [[`${round}:1`, 12], [`${round}:2`, 4], [`${build}:0`, 0]] as const) {
        let reply = "";
        const { answer } = run({ ...base, data: click(`podpage:${id}`) }, async (url, init) => {
            if (init?.method === "PATCH") { reply = String(init.body); return new Response(); }
            assert.equal(url, endpoint);
            assert.deepEqual(init?.headers, { "x-pod-token": token });
            return Response.json(ballot);
        });
        await answer.finish!();
        if (count) {
            const menu = JSON.parse(reply).components[0].components[0];
            assert.equal(menu.options.length, count);
            assert.equal(menu.custom_id, `podvote:${round}`);
            assert.equal(menu.options[0].value, suggestions[count === 4 ? 24 : 12].id);
        } else assert.match(reply, /closed/);
        assert.ok(!reply.includes(token));
    }
});

const pairedSettings = config({ DISCORD_PUBLIC_KEY: env.DISCORD_PUBLIC_KEY, DISCORD_APPLICATION_ID: app });
const pair = (action: string) => `db:${action}:${build}:${round}`;

it("opens a paired suggestion modal immediately and rejects invalid signed contexts and controls", () => {
    const data = click(pair("add"));
    const { answer } = run({ ...base, data }, never, pairedSettings);
    assert.equal(answer.finish, undefined);
    assert.deepEqual((answer.reply as {type:number}).type, 9);
    assert.match(JSON.stringify(answer.reply), new RegExp(pair("suggest")));
    for (const patch of [{ guild_id: channel }, { context: 1 }, { authorizing_integration_owners: {} },
        { member: { user: {} } }, { type: 5 }, { data: click(`db:add:invalid:${round}`) },
        { data: click(`${pair("web")}:0`) }, { data: click(pair("page")) }, { data: click(`${pair("page")}:-1`) },
        { data: { ...vote, custom_id: pair("vote"), values: [] } }, { type: 5, data: { custom_id: pair("suggest"), components: [] } }]) {
        const rejected = run({ ...base, data, ...patch }, never, pairedSettings).answer;
        assert.equal(rejected.finish, undefined);
        assert.equal((rejected.reply as {data:{flags:number}}).data.flags, 64);
    }
});

async function pairedReply(data: object, type: number, result: unknown, cfg = pairedSettings, status = 200) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const { answer, raw, stamp, sig } = run({ ...base, channel_id: "987654321012345680", data, type }, async (url, init) => {
        calls.push({ url: String(url), init });
        return init?.method === "PATCH" ? new Response() : Response.json(result, { status });
    }, cfg);
    assert.deepEqual(answer.reply, { type: 5, data: { flags: 64 } });
    assert.equal(calls.length, 0);
    await answer.finish!();
    assert.deepEqual(calls.map(c => c.url), ["https://edhspace.com/api/pods?discord=build-ballot",
        `https://discord.com/api/v10/webhooks/${app}/${base.token}/messages/@original`]);
    assert.equal(calls[0].init?.method, "POST");
    assert.equal(calls[0].init?.redirect, "error");
    assert.deepEqual(calls[0].init?.headers, { "content-type": "application/json",
        "x-signature-ed25519": sig, "x-signature-timestamp": stamp });
    assert.deepEqual(Buffer.from(calls[0].init?.body as Uint8Array), raw);
    return JSON.parse(String(calls[1].init?.body));
}

it("keeps pages, votes, and suggestions on the signed build and round without legacy settings", async () => {
    const page = click(`${pair("page")}:1`);
    const result = { name: "Pod build", round: { id: round, number: 2, suggestions } };
    const reply = await pairedReply(page, 3, result);
    const menu = reply.components[0].components[0];
    assert.equal(menu.options[0].value, suggestions[12].id);
    assert.equal(menu.custom_id, pair("vote"));
    assert.deepEqual(reply.components[1].components.map((b: { custom_id: string }) => b.custom_id),
        [`${pair("page")}:0`, `${pair("page")}:2`, pair("add")]);
    for (const bad of [{ ...result, round: { ...result.round, id: build } },
        { ...result, round: { ...result.round, suggestions: [{ id: "x", name: "Opt", votes: 1 }] } }])
        assert.equal((await pairedReply(page, 3, bad)).components, undefined);
    for (const [type, data] of [[3, { ...vote, custom_id: menu.custom_id }], [5, { ...suggest, custom_id: pair("suggest") }]] as const) {
        assert.equal((await pairedReply(data, type, { message: "Choice saved." })).content, "Choice saved.");
    }
});

it("offers only a validated private link for the exact paired build, independent of legacy settings", async () => {
    const web = click(pair("web")), url = env.POD_BUILD_LINK;
    assert.equal((await pairedReply(web, 3, { url }, settings)).components[0].components[0].url, url);
    for (const invalid of [url.replace(build, pod), url.replace(".com/", ".com.example/"), url + "\n", url + "?extra",
        url.replace("https:", "http:"), url.replace("#token=", "?token=")]) {
        const reply = await pairedReply(web, 3, { url: invalid }, settings);
        assert.equal(reply.components, undefined);
        assert.ok(!JSON.stringify(reply).includes(token));
    }
    assert.equal((await pairedReply(web, 3, { url }, settings, 403)).components, undefined);
});

it("claims one public post per UTC day and round, and verifies the channel before every mutation", async t => {
    const db = new DatabaseSync(":memory:"); t.after(() => db.close());
    const calls: string[] = [];
    let guild = pilotGuild, current = ballot;
    const send: typeof fetch = async (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        assert.equal(init?.redirect, "error");
        if (url === endpoint) return Response.json(current);
        assert.equal(new Headers(init?.headers).get("authorization"), "Bot offline-bot");
        assert.equal(new Headers(init?.headers).has("x-pod-token"), false);
        if (!init?.method) return Response.json({ id: channel, guild_id: guild, type: 0 });
        const content = String(init.body);
        assert.ok(!content.includes(token) && !content.includes("@everyone"));
        assert.match(content, /Card 11/);
        assert.match(content, /16 more/);
        assert.deepEqual(JSON.parse(content).allowed_mentions, { parse: [] });
        assert.equal(calls.at(-2), `GET https://discord.com/api/v10/channels/${channel}`);
        return Response.json({ id: "4567", channel_id: channel });
    };
    const now = Date.parse("2026-01-01T12:00:00Z");
    assert.equal(await postBallot(env, db, send, now), "Ballot posted.");
    assert.equal(await postBallot(env, db, send, now), "Ballot is current.");
    current = { ...ballot, name: "Changed" };
    guild = "999";
    await assert.rejects(postBallot(env, db, send, now), /Not a pilot/);
    await assert.rejects(postBallot(env, db, send, now + 86400000), /Not a pilot/);
    guild = pilotGuild;
    assert.equal(await postBallot(env, db, send, now), "Ballot updated.");
    assert.equal(await postBallot(env, db, send, now + 86400000), "Ballot posted.");
    current = { ...ballot, round: { ...ballot.round, id: pod } };
    assert.equal(await postBallot(env, db, send, now + 86400000), "Ballot posted.");
    current = { ...ballot, status: "completed" };
    assert.equal(await postBallot(env, db, send, now), "No open round.");
    assert.equal(calls.filter(c => c.startsWith("POST")).length, 3);
    assert.equal(calls.filter(c => c.startsWith("PATCH")).length, 1);
});

it("doesn't double-post on concurrent runs or retry a create with unknown delivery", async t => {
    const db = new DatabaseSync(":memory:"); t.after(() => db.close());
    let creates = 0;
    const send: typeof fetch = async (url, init) => {
        if (url === endpoint) return Response.json(ballot);
        if (!init?.method) return Response.json({ guild_id: pilotGuild, id: channel, type: 0 });
        creates++;
        throw new Error("Ambiguous delivery");
    };
    await Promise.allSettled([postBallot(env, db, send), postBallot(env, db, send)]);
    await assert.rejects(postBallot(env, db, send), /already claimed/);
    assert.equal(creates, 1);
});
