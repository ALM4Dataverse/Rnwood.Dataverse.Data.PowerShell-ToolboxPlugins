// Drives the workspace UI directly (without Power Platform ToolBox) to prove that
// Ctrl+Space completion sees only the typed command and renders suggestions.
//
// usage: node workspace-completion.mjs <worker.dll> [screenshot.png] [desktop-app]
// The desktop app provides the Playwright package used to drive the browser.

import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const dll = process.argv[2];
const screenshot = process.argv[3];
if (!dll) {
    console.error("usage: node workspace-completion.mjs <worker.dll> [screenshot.png]");
    process.exit(2);
}

const desktopApp = process.argv[4] ?? process.env.PPTB_DESKTOP_APP ?? process.cwd();
const requireFromApp = createRequire(path.join(desktopApp, "package.json"));
const { chromium } = requireFromApp("playwright");

// A stale status file from an earlier run can make the UI start an interactive sign-in
// before this worker publishes its own status.
fs.rmSync(path.join(process.env.LOCALAPPDATA, "Rnwood.Dataverse.Data.PowerShell.Toolbox", "workspace", "connection-status.json"), { force: true });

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

let browser;
try {
    await send("platform/initialize", { protocol: "jsonrpc-stdio-v1", protocolVersion: 1 });
    const start = await send("workspace/start", {
        connectionUrl: "https://example.crm.dynamics.com",
        connectionName: "Smoke Environment",
        connectionId: "completion",
        connectionSlot: 0,
    });

    // The playground ships a Playwright version whose bundled Chromium may not be installed.
    // Edge is always available on supported Windows hosts, so prefer it over downloading.
    browser = await chromium
        .launch({ headless: true, channel: "msedge" })
        .catch(() => chromium.launch({ headless: true }));
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.on("request", (request) => {
        if (request.url().includes("/api/completion")) console.log("completion request:", request.postData());
    });
    page.on("response", async (response) => {
        if (response.url().includes("/api/completion")) {
            try {
                const payload = await response.json();
                console.log("completion response:", response.status(), JSON.stringify(payload.items?.slice(0, 2)));
            } catch (error) {
                console.log("completion response:", response.status(), String(error));
            }
        }
    });
    page.on("pageerror", (error) => console.log("page error:", error.message));
    await page.goto(start.url, { waitUntil: "networkidle" });
    await page.waitForSelector(".xterm-screen", { timeout: 30000 });
    await page.waitForFunction(
        () => [...document.querySelectorAll(".xterm-rows > div")].some((row) => row.textContent.includes("PS ")),
        null,
        { timeout: 30000 },
    );

    await page.locator(".xterm-screen").click();
    await page.keyboard.type("Get-Dat", { delay: 60 });
    await delay(1200);
    console.log("typed rows:", JSON.stringify(await page.evaluate(() =>
        [...document.querySelectorAll(".xterm-rows > div")].map((row) => row.textContent).filter((row) => row.includes("Get-Dat")))));
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".terminal-completion", { timeout: 15000 });
    await delay(1500);

    const text = await page.locator(".terminal-completion").innerText();
    const lines = await page.locator(".xterm-rows").innerText();
    const terminal = await page.evaluate(() => {
        const buffer = document.querySelector(".xterm-helper-textarea");
        return {
            value: buffer?.value ?? null,
            rows: [...document.querySelectorAll(".xterm-rows > div")].map((row) => row.textContent).filter(Boolean).slice(-3),
        };
    });
    console.log("completion popup:", text.split("\n").slice(0, 8).join(" | "));
    console.log("terminal rows:", JSON.stringify(terminal.rows));
    console.log("textarea:", JSON.stringify(terminal.value));

    if (screenshot) {
        await page.screenshot({ path: screenshot });
        console.log("screenshot:", screenshot);
    }

    if (!text.includes("Get-Dataverse")) throw new Error("Completion did not include Dataverse commands.");
    if (text.split("\n").length < 5) throw new Error("Completion did not render a list of suggestions.");
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    try {
        await browser?.close();
    } catch {
        // Ignore.
    }
    try {
        await send("workspace/stop", {});
    } catch {
        // Ignore.
    }
    child.kill();
}
