export const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
export const snowflake = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,19}$/.test(x);
export const messageData = (content: string) => ({ content, allowed_mentions: { parse: [] } });
export const privateReply = (content: string) => ({ type: 4, data: { ...messageData(content), flags: 64 } });

export async function smallJson(response: Response, limit = 16384): Promise<unknown> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty service reply");
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return JSON.parse(Buffer.concat(parts).toString("utf8"));
        length += value.length;
        if (length > limit) {
            await reader.cancel();
            throw new Error("Oversized service reply");
        }
        parts.push(value);
    }
}

export function privateUpdate(applicationId: string, token: unknown, send: typeof fetch,
    buildData: () => Promise<object>) {
    if (typeof token !== "string" || !/^[A-Za-z0-9._-]{1,512}$/.test(token) || token === "." || token === "..")
        return { status: 400, reply: {} };
    return {
        status: 200, reply: { type: 5, data: { flags: 64 } },
        async finish() {
            const data = await buildData();
            const res = await send(`https://discord.com/api/v10/webhooks/${applicationId}/${token}/messages/@original`, {
                method: "PATCH", redirect: "error", signal: AbortSignal.timeout(5000),
                headers: { "content-type": "application/json" }, body: JSON.stringify(data),
            });
            await res.body?.cancel();
            if (!res.ok) throw new Error("Private reply could not be updated");
        },
    };
}
