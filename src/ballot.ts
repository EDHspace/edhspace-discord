import { messageData, object, privateReply, privateUpdate, smallJson, snowflake } from "./replies.ts";

export const pilotGuild = "1578867231423602830";
const uuid = "[\\da-fA-F]{8}-(?:[\\da-fA-F]{4}-){3}[\\da-fA-F]{12}";
const isId = (value: unknown): value is string => typeof value === "string" && new RegExp(`^${uuid}$`).test(value);
const buildLink = new RegExp(`^https://edhspace\\.com/pods/(${uuid})/builds/(${uuid})#token=([A-Za-z0-9_-]{43})$`);
const unavailable = "Couldn't load this ballot. Try again from the current round.";

export function buildConfig(env: NodeJS.ProcessEnv) {
    const channel = env.POD_BUILD_CHANNEL_ID, link = env.POD_BUILD_LINK;
    const parts = link?.match(buildLink);
    if (!snowflake(channel) || !parts || parts[0] !== link) return undefined;
    const [, pod, build, token] = parts;
    return { channel, link, token, endpoint: `https://edhspace.com/api/pods?pod=${pod}&build=${build}&discordBallot=true` };
}
type Settings = NonNullable<ReturnType<typeof buildConfig>>;
type Suggestion = { id: string; name: string; votes: number };
type Ballot = { name: string; id: string; number: number; closes: number; suggestions: Suggestion[] };
type Round = Omit<Ballot, "closes">;
const pairedEndpoint = "https://edhspace.com/api/pods?discord=build-ballot";

// Don't let card/build names become Discord markup, mentions, links or multiple lines.
const nameText = (value: string) => value.replace(/[\p{C}\s]+/gu, " ").trim()
    .replace(/[\\`*_~|<>\[\]#@:.]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).slice(0, 100);
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function readRound(value: unknown): Round {
    if (!object(value) || typeof value.name !== "string" || !object(value.round)) throw new Error("Invalid build.");
    const r = value.round;
    if (!isId(r.id) || !count(r.number) || !r.number || !Array.isArray(r.suggestions)) throw new Error("Invalid round.");
    const suggestions = r.suggestions.map((s: unknown) => {
        if (!object(s) || !isId(s.id) || typeof s.name !== "string" || !nameText(s.name) || !count(s.votes))
            throw new Error("Invalid suggestion.");
        return { id: s.id, name: nameText(s.name), votes: s.votes };
    });
    return { name: nameText(value.name), id: r.id, number: r.number, suggestions };
}

export async function activeBallot(settings: Settings, send: typeof fetch, now = Date.now()): Promise<Ballot | undefined> {
    const res = await send(settings.endpoint, { redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { "x-pod-token": settings.token }, cache: "no-store" });
    if (!res.ok) { await res.body?.cancel(); throw new Error("Couldn't read the build."); }
    const value = await smallJson(res, 1024 * 1024);
    if (!object(value)) throw new Error("Invalid build.");
    if (value.status === "completed" || value.status === "archived") return;
    const r = value.round;
    if (value.status !== "active" || !object(r) || typeof r.closesAt !== "string")
        throw new Error("Invalid round.");
    const closes = Date.parse(r.closesAt);
    if (!Number.isFinite(closes)) throw new Error("Invalid deadline.");
    if (closes <= now) return;
    return { ...readRound(value), closes };
}

const row = (...components: object[]) => ({ type: 1, components });
const button = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
const pageSize = 12;

export function publicBallot(b: Ballot) {
    const first = b.suggestions.slice(0, pageSize);
    const lines = first.map(s => `• ${s.name} — ${s.votes}`);
    if (!lines.length) lines.push("Suggest the first card for today's vote.");
    if (b.suggestions.length > first.length) lines.push(`…and ${b.suggestions.length - first.length} more. Open the ballot to see every card.`);
    const open = button("Open ballot", `podpage:${b.id}:0`), suggest = button("Suggest a card", `podadd:${b.id}`);
    return { ...messageData([`**${b.name} · Round ${b.number}**`, `Voting closes <t:${Math.floor(b.closes / 1000)}:R>.`, ...lines].join("\n")),
        components: [row(...(first.length ? [open, suggest] : [suggest, open]), button("View on EDHspace", `podweb:${b.id}`))] };
}

const ballotId = (action: string, round: string, build?: string) =>
    build ? `db:${action}:${build}:${round}` : `pod${action}:${round}`;

function ballotPage(b: Round, requested: number, build?: string) {
    const pages = Math.max(1, Math.ceil(b.suggestions.length / pageSize));
    const page = Math.min(requested, pages - 1);
    const items = b.suggestions.slice(page * pageSize, (page + 1) * pageSize);
    const nav = [];
    if (page > 0) nav.push(button("Previous", `${ballotId("page", b.id, build)}:${page - 1}`));
    if (page + 1 < pages) nav.push(button("Next", `${ballotId("page", b.id, build)}:${page + 1}`));
    nav.push(button("Suggest a card", ballotId("add", b.id, build)));
    const components = [];
    if (items.length) components.push(row({ type: 3, custom_id: ballotId("vote", b.id, build), placeholder: "Vote for a card",
        options: items.map(s => ({ label: s.name, value: s.id, description: `${s.votes} ${s.votes === 1 ? "vote" : "votes"}` })) }));
    components.push(row(...nav));
    return { ...messageData(items.length ? `Round ${b.number} · Page ${page + 1} of ${pages}` : "No suggestions yet. Suggest the first card."), components };
}

function cardField(data: Record<string, unknown>) {
    if (!Array.isArray(data.components) || data.components.length !== 1) return false;
    const r = data.components[0];
    if (!object(r) || r.type !== 1 || !Array.isArray(r.components) || r.components.length !== 1) return false;
    const f = r.components[0];
    return object(f) && f.type === 4 && f.custom_id === "card" && typeof f.value === "string" &&
        !!f.value.trim() && f.value.length <= 200;
}

export function buildInteraction(settings: Settings | undefined, app: string, body: Record<string, unknown>, bytes: Buffer,
    stamp: string, signature: string, send: typeof fetch) {
    const data = body.data;
    if (body.guild_id !== pilotGuild || !snowflake(body.channel_id) ||
        (body.context !== undefined && body.context !== 0) || !object(body.member) || !object(body.member.user) ||
        !snowflake(body.member.user.id) || !object(body.authorizing_integration_owners) ||
        body.authorizing_integration_owners["0"] !== pilotGuild || !object(data) || typeof data.custom_id !== "string")
        return { status: 200, reply: privateReply("This ballot isn't available here.") };
    const parts = data.custom_id.split(":");
    const paired = parts[0] === "db";
    const build = paired ? parts[2] : undefined;
    if (paired ? !isId(build) : !settings || body.channel_id !== settings.channel || !parts[0].startsWith("pod"))
        return { status: 200, reply: privateReply("This ballot isn't available here.") };
    const action = paired ? parts[1] : parts[0].slice(3);
    const [round, page, ...extra] = parts.slice(paired ? 3 : 1);
    const forward = () => send(paired ? pairedEndpoint : settings!.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { "content-type": "application/json", "x-signature-timestamp": stamp, "x-signature-ed25519": signature,
            ...(!paired ? { "x-pod-token": settings!.token } : {}) }, body: new Uint8Array(bytes),
    });
    const click = body.type === 3 && data.component_type === 2;
    if (isId(round) && !extra.length) {
        if (click && page === undefined && action === "add") return { status: 200, reply: { type: 9, data: {
            title: "Suggest a card", custom_id: ballotId("suggest", round, build), components: [row({
                type: 4, style: 1, custom_id: "card", label: "Card name", required: true, max_length: 200,
            })],
        } } };
        if (click && page === undefined && action === "web") {
            const web = (url: string) => ({ ...messageData("Anyone with this link can participate in the build. Share it only with your pod."),
                components: [row({ type: 2, style: 5, label: "Open shared build", url })] });
            if (!paired) return { status: 200, reply: { type: 4, data: { ...web(settings!.link), flags: 64 } } };
            return privateUpdate(app, body.token, send, async () => {
                try {
                    const res = await forward();
                    const v = await smallJson(res);
                    if (res.ok && object(v) && typeof v.url === "string") {
                        const match = v.url.match(buildLink);
                        if (match && match[0] === v.url && match[2] === build) return web(v.url);
                    }
                } catch { /* Don't expose unverified links or service errors. */ }
                return messageData(unavailable);
            });
        }
        if (click && action === "page" && /^\d{1,6}$/.test(page ?? "")) return privateUpdate(app, body.token, send, async () => {
            try {
                let b;
                if (paired) {
                    const res = await forward();
                    if (!res.ok) { await res.body?.cancel(); return messageData(unavailable); }
                    b = readRound(await smallJson(res, 1024 * 1024));
                } else b = await activeBallot(settings!, send);
                return b?.id === round ? ballotPage(b, Number(page), build) : messageData("That round has closed. Use the current ballot.");
            } catch { return messageData(unavailable); }
        });
        const vote = action === "vote" && body.type === 3 && data.component_type === 3 &&
            Array.isArray(data.values) && data.values.length === 1 && isId(data.values[0]);
        const suggest = action === "suggest" && body.type === 5 && cardField(data);
        if (page === undefined && (vote || suggest)) return privateUpdate(app, body.token, send, async () => {
            try {
                const res = await forward();
                const v = await smallJson(res);
                const text = object(v) && v[res.ok ? "message" : "error"];
                if (typeof text === "string" && text.trim() && text.length <= 1000 && !/[@<>\[\]`]|https?:/i.test(text) &&
                    (!settings || !text.includes(settings.token)) && !text.includes(String(body.token))) return messageData(text);
            } catch { /* The website may have saved the action even if delivery failed. */ }
            return messageData("Couldn't confirm your choice. Check the ballot before trying again.");
        });
    }
    return { status: 200, reply: privateReply("Use the buttons on the current ballot.") };
}
