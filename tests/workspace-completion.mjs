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
fs.rmSync(path.join(process.env.LOCALAPPDATA, "Rnwood.Dataverse.Data.PowerShell.Toolbox", "workspace", "scripts.json"), { force: true });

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

    // Parameter completion must replace the leading '-' as well as the typed
    // prefix, otherwise applying it produces '--Url'.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+c");
    await delay(500);
    await page.keyboard.type("Get-DataverseConnection -U", { delay: 30 });
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".terminal-completion", { timeout: 15000 });
    await delay(800);
    const parameterPopup = await page.locator(".terminal-completion").innerText();
    console.log("parameter popup:", parameterPopup.split("\n").slice(0, 5).join(" | "));
    if (!parameterPopup.includes("Url")) throw new Error("Parameter completion did not include Url.");
    await page.keyboard.press("Enter");
    await delay(800);
    const afterParameter = await page.locator(".xterm-rows").innerText();
    console.log("parameter line:", afterParameter.split("\n").filter((row) => row.includes("-Url") || row.includes("--Url")).join(" | "));
    if (afterParameter.includes("--Url")) throw new Error("Parameter completion produced a double dash.");
    if (!afterParameter.includes("Get-DataverseConnection -Url")) throw new Error("Parameter completion did not apply -Url.");

    // ValidateSet values complete without a connection.
    await page.keyboard.press("Control+c");
    await delay(300);
    await page.keyboard.type("Get-DataverseView -ViewType ", { delay: 30 });
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".terminal-completion", { timeout: 15000 });
    await delay(800);
    const valuePopup = await page.locator(".terminal-completion").innerText();
    console.log("value popup:", valuePopup.split("\n").slice(0, 5).join(" | "));
    if (!valuePopup.includes("System") || !valuePopup.includes("Personal")) {
        throw new Error("ValidateSet value completion did not include System and Personal.");
    }
    await page.keyboard.press("Escape");

    const focusEditor = async () => {
        await page.keyboard.press("Escape");
        await delay(300);
        const box = await page.locator(".monaco-editor .view-lines").boundingBox();
        if (!box) throw new Error("The script editor is not visible.");
        await page.mouse.click(box.x + 200, box.y + 60);
        await delay(300);
        const inMonaco = await page.evaluate(() => Boolean(document.activeElement?.closest(".monaco-editor")));
        if (!inMonaco) throw new Error("Could not focus the script editor.");
    };

    // The script editor has the same replacement-span logic through Monaco.
    await focusEditor();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Get-DataverseConnection -U", { delay: 20 });
    await delay(300);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".suggest-widget.visible", { timeout: 15000 });
    await delay(800);
    const editorSuggest = await page.locator(".suggest-widget").innerText();
    console.log("editor suggestions:", editorSuggest.split("\n").slice(0, 6).join(" | "));
    if (!editorSuggest.includes("Url")) throw new Error("Editor parameter completion did not include Url.");
    await page.keyboard.press("Enter");
    await delay(500);
    const editorText = await page.locator(".monaco-editor .view-lines").innerText();
    console.log("editor line:", editorText.replace(/\s+/g, " ").slice(0, 120));
    if (editorText.includes("--Url")) throw new Error("Editor parameter completion produced a double dash.");
    if (!editorText.includes("-Url")) throw new Error("Editor parameter completion did not apply -Url.");

    // Parameter values must be visible in the editor too (Monaco hides Text-kind items).
    await focusEditor();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Get-DataverseView -ViewType ", { delay: 20 });
    await delay(300);
    await page.keyboard.press("Control+Space");
    await page.waitForSelector(".suggest-widget.visible", { timeout: 15000 });
    await delay(800);
    const editorValueSuggest = await page.locator(".suggest-widget").innerText();
    console.log("editor value suggestions:", editorValueSuggest.split("\n").slice(0, 6).join(" | "));
    if (!editorValueSuggest.includes("System") || !editorValueSuggest.includes("Personal")) {
        throw new Error("Editor parameter value completion did not include System and Personal.");
    }
    await page.keyboard.press("Escape");

    // Help follows the editor context and can be switched off.
    await page.waitForFunction(
        () => document.querySelector(".help-detail h2")?.textContent?.trim() === "Get-DataverseView",
        null,
        { timeout: 15000 },
    );
    const highlightedParameter = await page.locator(".help-parameter.highlight .help-parameter-name").innerText();
    console.log("auto help:", await page.locator(".help-detail h2").innerText(), highlightedParameter.trim());
    if (!highlightedParameter.includes("-ViewType")) {
        throw new Error("Help did not highlight the parameter at the editor cursor.");
    }
    const followCursor = page.getByRole("switch", { name: "Follow cursor" });
    if (!(await followCursor.isChecked())) {
        throw new Error("Follow cursor did not default to on.");
    }
    await followCursor.click();
    if (await followCursor.isChecked()) {
        throw new Error("Follow cursor did not turn off.");
    }
    await followCursor.click();

    // Changing the host connection must leave existing consoles on the old
    // environment and bind new consoles and script runs to the new one.
    await send("workspace/setConnection", {
        connectionUrl: "https://beta.example.crm.dynamics.com",
        connectionName: "Beta Environment",
        connectionId: "beta",
        accessToken: null,
    });
    await delay(3000);

    const consoleLabels = () =>
        page.locator(".console-pane .tab > span:first-child").allInnerTexts();
    const afterSwitch = await consoleLabels();
    console.log("console tabs after switch:", JSON.stringify(afterSwitch));
    if (!afterSwitch[0].includes("(Smoke Environment)")) {
        throw new Error("The existing console did not keep its old connection name.");
    }

    const tabsBeforeNewConsole = await page.locator(".console-pane .tab").count();
    await page.locator(".console-pane .tab-add").click();
    await delay(1000);
    const afterNewConsole = await consoleLabels();
    console.log("console tabs after new tab:", JSON.stringify(afterNewConsole));
    if ((await page.locator(".console-pane .tab").count()) !== tabsBeforeNewConsole + 1) {
        throw new Error("The new console tab did not open.");
    }
    if (afterNewConsole[afterNewConsole.length - 1].includes("(Smoke Environment)")) {
        throw new Error("The new console was bound to the old connection.");
    }

    // Script runs always open another console and carry the selected
    // ConfirmPreference into the run script.
    await focusEditor();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Write-Output 'connections-test'", { delay: 20 });
    await delay(300);
    const confirmBefore = await page.getByRole("combobox", { name: "Confirmation level for script runs" }).innerText();
    console.log("confirm default:", confirmBefore);
    if (!confirmBefore.includes("Medium")) {
        throw new Error("New script tabs did not default to the workspace Medium confirmation level.");
    }
    await page.getByRole("combobox", { name: "Confirmation level for script runs" }).click();
    await page.getByRole("option", { name: "Confirm: High (PowerShell default)" }).click();
    await delay(400);
    const tabsBeforeRun = await page.locator(".console-pane .tab").count();
    const runsDirectory = path.join(process.env.LOCALAPPDATA, "Rnwood.Dataverse.Data.PowerShell.Toolbox", "workspace", "runs");
    const runsBefore = new Set(fs.readdirSync(runsDirectory).filter((name) => name.endsWith(".ps1")));
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.waitForFunction(
        (count) => document.querySelectorAll(".console-pane .tab").length > count,
        tabsBeforeRun,
        { timeout: 30000 },
    );
    await delay(1500);
    const afterRun = await consoleLabels();
    console.log("console tabs after run:", JSON.stringify(afterRun));
    if (afterRun[afterRun.length - 1].includes("(Smoke Environment)")) {
        throw new Error("The run console was bound to the old connection.");
    }

    const created = fs.readdirSync(runsDirectory).filter((name) => name.endsWith(".ps1") && !runsBefore.has(name));
    if (created.length === 0) {
        throw new Error("Run did not create a script file.");
    }
    const runScript = fs.readFileSync(path.join(runsDirectory, created[0]), "utf8");
    console.log("run script prefix:", JSON.stringify(runScript.split(/\r?\n/).slice(0, 3)));
    if (!runScript.startsWith("$ConfirmPreference = 'High'")) {
        throw new Error("Run did not apply the selected ConfirmPreference.");
    }
    if (!runScript.includes("Write-Output 'connections-test'")) {
        throw new Error("Run did not execute the script from the active editor tab.");
    }

    const connectionsScreenshot = process.env.PPTB_CONNECTIONS_SCREENSHOT;
    if (connectionsScreenshot) {
        await delay(2000);
        await page.screenshot({ path: connectionsScreenshot });
        console.log("connections screenshot:", connectionsScreenshot);
    }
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
