import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { Buffer } from "node:buffer";

const service = "https://edhspace.com/api/pods?discord=interaction";
const unavailable = "EDHspace couldn't complete this command. Try again in a moment.";
const grant = /^https:\/\/edhspace\.com\/pod-log#[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}\.[A-Za-z0-9_-]{43}$/;
const overview = /^https:\/\/edhspace\.com\/pods\/[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}\/shared#token=[A-Za-z0-9_-]{43}$/;
const wrapped = /^https:\/\/edhspace\.com\/pods\/[\da-fA-F]{8}-(?:[\da-fA-F]{4}-){3}[\da-fA-F]{12}\/shared\?wrapped=latest#token=[A-Za-z0-9_-]{43}$/;
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
export const snowflake = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,19}$/.test(x);

export function config(env: NodeJS.ProcessEnv) {
    if (!snowflake(env.DISCORD_APPLICATION_ID) || !/^[a-f\d]{64}$/i.test(env.DISCORD_PUBLIC_KEY ?? "")) {
        throw new Error("Set DISCORD_APPLICATION_ID and DISCORD_PUBLIC_KEY.");
    }
    return {
        applicationId: env.DISCORD_APPLICATION_ID,
        key: createPublicKey({
            key: Buffer.from("302a300506032b6570032100" + env.DISCORD_PUBLIC_KEY, "hex"),
            format: "der", type: "spki",
        }),
    };
}

export function signed(key: KeyObject, bytes: Buffer, stamp?: string, signature?: string) {
    if (!stamp || !/^\d{10}$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 ||
        !signature || !/^[a-f\d]{128}$/i.test(signature)) return false;
    return verify(null, Buffer.concat([Buffer.from(stamp), bytes]), key, Buffer.from(signature, "hex"));
}

function commandError(data: unknown, permissions: unknown) {
    if (object(data) && data.type === 1) {
        if (["loggame", "stats", "standings", "lastsession", "wrapped"].includes(String(data.name)) && data.options === undefined) return;
        if (data.name === "pod" && Array.isArray(data.options) && data.options.length === 1) {
            const sub = data.options[0];
            if (object(sub) && sub.type === 1 && (sub.name === "connect" || sub.name === "disconnect")) {
                if (typeof permissions !== "string" || !/^\d{1,20}$/.test(permissions))
                    return "Couldn't verify your server permissions. Try again.";
                if (sub.name === "disconnect" && (BigInt(permissions) & 40n) === 0n)
                    return "You need Manage Server to disconnect this server.";
                if (sub.name === "disconnect" && sub.options === undefined) return;
                if (sub.name === "connect" && Array.isArray(sub.options) && sub.options.length === 1) {
                    const code = sub.options[0];
                    if (object(code) && code.type === 3 && code.name === "code" &&
                        typeof code.value === "string" &&
                        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.[A-Za-z0-9_-]{43}$/i.test(code.value)) return;
                }
            }
        }
    }
    return "This command isn't available. Choose /stats, /wrapped, /loggame or a /pod command.";
}

const messageData = (content: string) => ({ content, allowed_mentions: { parse: [] } });
const privateReply = (content: string) => ({ type: 4, data: { ...messageData(content), flags: 64 } });

async function smallJson(response: Response): Promise<unknown> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty service reply");
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return JSON.parse(Buffer.concat(parts).toString("utf8"));
        length += value.length;
        if (length > 16384) {
            await reader.cancel();
            throw new Error("Oversized service reply");
        }
        parts.push(value);
    }
}

async function result(bytes: Buffer, signature: string, stamp: string, send: typeof fetch, command: unknown) {
    try {
        const res = await send(service, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
            headers: { "content-type": "application/json", "x-signature-ed25519": signature, "x-signature-timestamp": stamp },
            body: new Uint8Array(bytes),
        });
        const value = await smallJson(res);
        if (!object(value)) return messageData(unavailable);
        const text = value[res.ok ? "message" : "error"];
        // Only the separate URL field may introduce a link.
        if (typeof text !== "string" || !text.trim() || text.length > 1800 ||
            !/^[\p{L}\p{M}\p{N} \n%,·.'’“”!?():;–—/-]+$/u.test(text) ||
            /(?:[.:]\S|\/\/)/u.test(text)) return messageData(unavailable);
        if (!res.ok || value.url === undefined) return messageData(text);
        const stats = command === "stats" || command === "standings" || command === "lastsession";
        const pattern = stats ? overview : command === "wrapped" ? wrapped : command === "loggame" ? grant : null;
        if (typeof value.url !== "string" || !pattern?.test(value.url)) return messageData(unavailable);
        return { ...messageData(text), components: [{ type: 1, components: [
            { type: 2, style: 5, label: stats ? "View pod stats" : command === "wrapped" ? "View Pod Wrapped" : "Record a game", url: value.url },
        ] }] };
    } catch { return messageData(unavailable); }
}

type Answer = { status: number; reply: object; finish?: () => Promise<void> };

export function interaction(settings: ReturnType<typeof config>, bytes: Buffer, stamp: string | undefined,
    signature: string | undefined, send: typeof fetch): Answer {
    if (!signed(settings.key, bytes, stamp, signature)) return { status: 401, reply: {} };
    let body: unknown;
    try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return { status: 400, reply: {} }; }
    if (!object(body) || body.application_id !== settings.applicationId) return { status: 403, reply: {} };
    if (body.type === 1) return { status: 200, reply: { type: 1 } };
    if (body.type !== 2) return { status: 400, reply: {} };
    const owners = body.authorizing_integration_owners;
    const podCommand = object(body.data) && body.data.name === "pod";
    if (!snowflake(body.guild_id) || (body.context !== undefined && body.context !== 0) || !object(body.member) ||
        ((podCommand || owners !== undefined) && (!object(owners) || owners["0"] !== body.guild_id))) {
        return { status: 200, reply: privateReply("Use this command in a Discord server.") };
    }
    const error = commandError(body.data, body.member.permissions);
    if (error) return { status: 200, reply: privateReply(error) };
    const command = object(body.data) ? body.data.name : undefined;
    const token = body.token;
    if (typeof token !== "string" || !/^[A-Za-z0-9._-]{1,512}$/.test(token) || token === "." || token === "..") {
        return { status: 400, reply: {} };
    }
    return {
        status: 200, reply: { type: 5, data: { flags: 64 } },
        async finish() {
            const data = await result(bytes, signature!, stamp!, send, command);
            const res = await send(`https://discord.com/api/v10/webhooks/${settings.applicationId}/${token}/messages/@original`, {
                method: "PATCH", redirect: "error", signal: AbortSignal.timeout(5000),
                headers: { "content-type": "application/json" }, body: JSON.stringify(data),
            });
            await res.body?.cancel();
            if (!res.ok) throw new Error("Private reply could not be updated");
        },
    };
}
