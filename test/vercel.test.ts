import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { it } from "node:test";
import endpoint from "../api/interactions.ts";

it("authenticates Discord's signed PING over the exact request bytes", async (t) => {
    const keys = generateKeyPairSync("ed25519");
    const saved = [process.env.DISCORD_APPLICATION_ID, process.env.DISCORD_PUBLIC_KEY];
    t.after(() => {
        for (const [index, key] of ["DISCORD_APPLICATION_ID", "DISCORD_PUBLIC_KEY"].entries()) {
            if (saved[index] === undefined) delete process.env[key];
            else process.env[key] = saved[index];
        }
    });
    process.env.DISCORD_APPLICATION_ID = "123";
    process.env.DISCORD_PUBLIC_KEY = keys.publicKey.export({format:"der",type:"spki"}).subarray(-32).toString("hex");
    const stamp = String(Math.floor(Date.now()/1000));
    const raw = '{ "type": 1, "application_id": "123" }\n';
    const signature = sign(null, Buffer.from(stamp+raw),keys.privateKey).toString("hex");
    const post = (body:string) => endpoint.fetch(new Request("https://example.test/api/interactions", {
        method:"POST", headers:{"x-signature-timestamp":stamp,"x-signature-ed25519":signature}, body,
    }));
    assert.deepEqual(await (await post(raw)).json(),{type:1});
    assert.equal((await post(raw.trim())).status,401);
    assert.equal((await post("0".repeat(65537))).status,413);
});
