import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const dll = process.argv[2];
if (!dll) {
    console.error("usage: node worker-smoke.mjs <worker.dll>");
    process.exit(2);
}

const child = spawn("dotnet", [dll], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let buffer = Buffer.alloc(0);
const pending = new Map();
let nextId = 1;

child.stderr.on("data", (data) => process.stderr.write(`[worker] ${data}`));

child.stdout.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) throw new Error(`Bad header: ${header}`);
        const length = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + length) return;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
        buffer = buffer.subarray(bodyStart + length);
        const message = JSON.parse(body);
        if (message.id && pending.has(message.id)) {
            const { resolve, reject } = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        }
    }
});

function send(method, params) {
    const id = nextId++;
    const json = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const length = Buffer.byteLength(json);
    child.stdin.write(`Content-Length: ${length}\r\n\r\n${json}`);
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        setTimeout(() => {
            if (pending.delete(id)) reject(new Error(`Timeout waiting for ${method}`));
        }, 120000);
    });
}

try {
    console.log("initialize", await send("platform/initialize", { protocol: "jsonrpc-stdio-v1", protocolVersion: 1 }));
    const start = await send("workspace/start", {
        connectionUrl: "https://example.crm.dynamics.com",
        connectionName: "Smoke Test",
        connectionId: "smoke",
        connectionSlot: 0,
    });
    console.log("started", JSON.stringify(start));
    const url = new URL(start.url);
    const token = url.searchParams.get("token");
    const base = `http://${url.host}`;

    const root = await fetch(`${base}/?token=${encodeURIComponent(token)}`);
    const indexHtml = await root.text();
    console.log("index", root.status, indexHtml.includes("root") ? "html ok" : "unexpected html");

    const assetPath = /(?:src|href)="\.?(\/assets\/[^"]+)"/.exec(indexHtml)?.[1];
    if (!assetPath) throw new Error("The index HTML did not reference a bundled asset.");
    const asset = await fetch(`${base}${assetPath}`);
    console.log("asset without token", asset.status, assetPath);
    if (asset.status !== 200) throw new Error("Static workspace assets must load inside a cross-site iframe.");

    const anonymousStatus = await fetch(`${base}/api/status`);
    console.log("anonymous status", anonymousStatus.status);
    if (anonymousStatus.status !== 403) throw new Error("API calls without the workspace token must be rejected.");

    const status = await fetch(`${base}/api/status`, { headers: { "X-Workspace-Token": token } });
    console.log("status", status.status, await status.text());

    const ws = new WebSocket(`ws://${url.host}/ws/terminal/smoke?token=${encodeURIComponent(token)}&title=Smoke&cols=120&rows=30`);
    const received = [];
    ws.addEventListener("message", async (event) => {
        if (typeof event.data === "string") received.push(event.data);
        else if (event.data instanceof Blob) received.push(Buffer.from(await event.data.arrayBuffer()).toString("utf8"));
        else received.push(Buffer.from(event.data).toString("utf8"));
    });
    await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve);
        ws.addEventListener("error", reject);
        setTimeout(() => reject(new Error("WebSocket timeout")), 15000);
    });
    await delay(8000);
    console.log("terminal output:", received.join("").slice(0, 800).replace(/\x1b\[[0-9;]*m/g, ""));

    const run = await fetch(`${base}/api/sessions/smoke/run`, {
        method: "POST",
        headers: { "X-Workspace-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ script: "$PSVersionTable.PSVersion.ToString()", sendBlock: true }),
    });
    console.log("run", run.status, await run.text());
    await delay(2500);
    console.log("run output:", received.join("").slice(-500).replace(/\x1b\[[0-9;]*m/g, ""));

    const completion = await fetch(`${base}/api/completion`, {
        method: "POST",
        headers: { "X-Workspace-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ script: "Get-Dat", cursor: 7 }),
    });
    console.log("completion", completion.status, (await completion.json()).items?.length);

    const help = await fetch(`${base}/api/help/command?name=Get-DataverseRecord`, {
        headers: { "X-Workspace-Token": token },
    });
    console.log("help", help.status, await help.text());

    const gallery = await fetch(`${base}/api/gallery/auth`, { headers: { "X-Workspace-Token": token } });
    console.log("gallery auth", gallery.status, await gallery.text());

    ws.close();

    for (let attempt = 0; attempt < 40; attempt++) {
        const response = await fetch(`${base}/api/help/commands`, { headers: { "X-Workspace-Token": token } });
        if (response.ok) {
            const commands = await response.json();
            console.log("commands", commands.items?.length);
            break;
        }
        await delay(500);
    }

    await send("workspace/stop", {});
    console.log("stopped");
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    child.kill();
}



