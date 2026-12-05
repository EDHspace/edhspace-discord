import { waitUntil } from "@vercel/functions";
import { config, interaction } from "../src/interactions.ts";

const limit = 65536;
const headers = { "cache-control": "no-store" };

export default {
    async fetch(request: Request) {
        if (request.method !== "POST")
            return new Response(null, { status: 405, headers: { ...headers, allow: "POST" } });
        const reader = request.body?.getReader();
        if (!reader) return new Response(null, { status: 400, headers });
        const parts: Uint8Array[] = [];
        let length = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                length += value.length;
                if (length > limit) {
                    await reader.cancel();
                    return new Response(null, { status: 413, headers });
                }
                parts.push(value);
            }
        } finally {
            reader.releaseLock();
        }
        const answer = interaction(config(process.env), Buffer.concat(parts),
            request.headers.get("x-signature-timestamp") ?? undefined,
            request.headers.get("x-signature-ed25519") ?? undefined, fetch);
        if (answer.finish)
            waitUntil(answer.finish().catch(() => console.error("Private reply delivery failed.")));
        return Response.json(answer.reply, { status: answer.status, headers });
    },
};
