import { createServer, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { config, interaction } from "./interactions.ts";

const maxBytes = 65536;
function respond(res: ServerResponse, status: number, reply: object) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(reply));
}

export function createAdapter(settings: ReturnType<typeof config>, send: typeof fetch = fetch) {
    return createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
        if (req.url !== "/interactions") return respond(res, 404, {});
        if (req.method !== "POST") { res.setHeader("allow", "POST"); return respond(res, 405, {}); }
        const parts: Buffer[] = [];
        let length = 0;
        try {
            for await (const part of req.iterator({ destroyOnReturn: false })) {
                length += part.length;
                if (length > maxBytes) {
                    req.resume();
                    return respond(res, 413, {});
                }
                parts.push(part);
            }
            const stamp = req.headers["x-signature-timestamp"], sig = req.headers["x-signature-ed25519"];
            const { status, reply, finish } = interaction(settings, Buffer.concat(parts),
                typeof stamp === "string" ? stamp : undefined, typeof sig === "string" ? sig : undefined, send);
            if (finish) res.once("finish", () => { void finish().catch(() => console.error("Private reply delivery failed.")); });
            respond(res, status, reply);
        } catch { if (!res.destroyed && !res.headersSent) respond(res, 400, {}); }
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const port = Number(process.env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT.");
    createAdapter(config(process.env)).listen(port);
}
