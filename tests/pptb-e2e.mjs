import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const desktopApp = process.argv[2];
const toolPath = process.argv[3];
const feed = process.argv[4];
if (!desktopApp || !toolPath || !feed) {
    console.error("usage: node pptb-e2e.mjs <desktop-app> <tool-path> <local-feed>");
    process.exit(2);
}

const require = createRequire(path.join(desktopApp, "package.json"));
const { _electron: electron } = require("playwright");

const userData = path.join(process.env.APPDATA, "powerplatform-toolbox");
fs.mkdirSync(path.join(userData, "tools"), { recursive: true });

const backup = path.join(os.tmpdir(), `pptb-userdata-backup-${Date.now()}`);
fs.mkdirSync(backup, { recursive: true });
for (const name of ["connections.json", "user-settings.json", path.join("tools", "manifest.json")]) {
    const source = path.join(userData, name);
    if (fs.existsSync(source)) {
        const target = path.join(backup, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
    }
}

const requestedConnectionName = process.env.PPTB_CONNECTION_NAME;
if (!requestedConnectionName) {
    const connection = {
        id: "11111111-1111-1111-1111-111111111111",
        name: "Smoke Environment",
        url: "https://smoke.crm.dynamics.com",
        environment: "Dev",
        authenticationType: "interactive",
        browserType: "default",
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(userData, "connections.json"), JSON.stringify({ connections: [connection] }, null, 2));
}

const packageJson = JSON.parse(fs.readFileSync(path.join(toolPath, "package.json"), "utf8"));
const pptbConfig = JSON.parse(fs.readFileSync(path.join(toolPath, "pptb.config.json"), "utf8"));
const manifest = {
    version: "1.0",
    tools: [
        {
            id: "local-alm4dataverse-powershell-scripting-workspace",
            name: "Dataverse PowerShell Scripting Workspace",
            version: packageJson.version,
            description: packageJson.description,
            authors: ["ALM4Dataverse"],
            icon: "icon/module.svg",
            minAPI: packageJson.features.minAPI,
            features: packageJson.features,
            cspExceptions: packageJson.cspExceptions,
            workers: pptbConfig.workers,
            packageName: packageJson.name,
            installPath: toolPath,
            installedAt: new Date().toISOString(),
            source: "local",
            repository: "https://github.com/ALM4Dataverse/Rnwood.Dataverse.Data.PowerShell-ToolboxPlugins",
            website: "https://alm4dataverse.github.io/powershell-toolbox/latest/",
        },
    ],
};
fs.writeFileSync(path.join(userData, "tools", "manifest.json"), JSON.stringify(manifest, null, 2));

// The host-API transport sends standard Dataverse headers such as Prefer. Power Platform
// ToolBox asks the user to approve headers once before passing them through, so record the
// same grant the dialog would persist for this tool.
const settingsPath = path.join(userData, "user-settings.json");
const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : {};
settings.dataverseHeaderConsents = settings.dataverseHeaderConsents || {};
settings.dataverseHeaderConsents["local-alm4dataverse-powershell-scripting-workspace"] = {
    status: "granted",
    grantedAt: new Date().toISOString(),
};
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

const electronPath = path.join(desktopApp, "node_modules", "electron", "dist", "electron.exe");
const app = await electron.launch({
    executablePath: fs.existsSync(electronPath) ? electronPath : undefined,
    args: [desktopApp],
    cwd: desktopApp,
    env: { ...process.env, PPTB_DOTNET_LOCAL_NUGET_FEED: feed, PPTB_DEVELOPER_BUILD: "1" },
    timeout: 60000,
});

app.process().stdout?.on("data", (data) => console.log("[main]", data.toString()));
app.process().stderr?.on("data", (data) => console.log("[main:err]", data.toString()));

let page = await app.firstWindow();
page.on("console", (message) => console.log(`[console:${message.type()}] ${message.text()}`));
page.on("pageerror", (error) => console.log(`[pageerror] ${error.message}`));
await page.waitForLoadState("domcontentloaded");

const apiDeadline = Date.now() + 60000;
while (Date.now() < apiDeadline) {
    for (const candidate of app.windows()) {
        try {
            if (await candidate.evaluate(() => Boolean(window.toolboxAPI?.getAllTools))) {
                page = candidate;
                break;
            }
        } catch {
            // Not the renderer window yet.
        }
    }
    if (await page.evaluate(() => Boolean(window.toolboxAPI?.getAllTools)).catch(() => false)) {
        break;
    }
    await page.waitForTimeout(1000);
}
await page.waitForFunction(() => Boolean(window.toolboxAPI?.getAllTools), null, { timeout: 10000 });
await page.waitForTimeout(2000);

let tools = [];
let tool;
const toolDeadline = Date.now() + 60000;
while (Date.now() < toolDeadline) {
    tools = await page.evaluate(async () => await window.toolboxAPI.getAllTools());
    tool = tools.find((candidate) => candidate.name.includes("Dataverse PowerShell Scripting Workspace"));
    if (tool) break;
    await page.waitForTimeout(1000);
}
if (!tool) throw new Error("The workspace tool was not loaded.");
const connectionId = await page.evaluate(
    async (name) => {
        const list = await window.toolboxAPI.connections.getAll();
        const selected = name ? list.find((candidate) => candidate.name === name) : list[0];
        return selected?.id ?? null;
    },
    requestedConnectionName ?? null,
);

// Grant the loopback frame permissions up front. In the UI this is the "Permission Request"
// modal; granting through the host API keeps the automated test focused on the tool itself.
const cspDomains = [];
for (const sources of Object.values(tool.cspExceptions ?? {})) {
    for (const source of sources) {
        cspDomains.push(typeof source === "string" ? source : source.domain);
    }
}
await page.evaluate(
    async ({ toolId, domains }) => await window.toolboxAPI.grantCspConsent(toolId, domains, [], []),
    { toolId: tool.id, domains: cspDomains },
);
console.log("granted CSP domains:", cspDomains);
const instanceId = `${tool.id}-${Date.now()}-smoke`;
const launchResult = await page.evaluate(
    async ({ selectedTool, selectedConnectionId, id }) => {
        return await window.toolboxAPI.launchToolWindow(id, selectedTool, selectedConnectionId, null, [selectedConnectionId]);
    },
    { selectedTool: tool, selectedConnectionId: connectionId, id: instanceId },
);
console.log("launch result:", launchResult);

// The API creates the BrowserView but does not select its tab. Mirror the renderer's launch steps so
// the view is visible for screenshots and window-level capture.
await page.evaluate(async (id) => {
    document.querySelectorAll(".view").forEach((view) => {
        view.classList.remove("active");
        view.style.display = "none";
    });
    const panel = document.getElementById("tool-panel");
    if (panel) panel.style.display = "flex";
    await window.toolboxAPI.switchToolWindow(id);
}, instanceId);
await page.waitForTimeout(3000);

const all = await app.evaluate(({ BrowserWindow, webContents }) => {
    const windows = BrowserWindow.getAllWindows();
    return {
        windows: windows.map((win) => ({
            title: win.getTitle(),
            views: win.getBrowserViews().map((view) => ({ id: view.webContents.id, url: view.webContents.getURL() })),
            children: win.contentView.children.map((child) => ({
                type: child.constructor?.name,
                id: child.webContents?.id,
                url: child.webContents?.getURL?.(),
            })),
        })),
        contents: webContents.getAllWebContents().map((wc) => ({ id: wc.id, type: wc.getType(), url: wc.getURL() })),
    };
});
console.log("all views:", JSON.stringify(all, null, 2));
const viewInfo = all.windows.flatMap((win) => win.views);
if (viewInfo.length === 0) {
    throw new Error("The tool BrowserView was not created.");
}
const viewId = viewInfo[0].id;

const evalInView = (script) =>
    app.evaluate(({ webContents }, { id, code }) => webContents.fromId(id).executeJavaScript(code), {
        id: viewId,
        code: script,
    });

await app.evaluate(({ webContents }, id) => {
    const view = webContents.fromId(id);
    view.on("console-message", (_event, level, message, line, sourceId) => {
        console.log(`[view:console:${level}] ${message} (${sourceId}:${line})`);
    });
    view.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        console.log(`[view:did-fail-load] ${errorCode} ${errorDescription} ${validatedURL} main=${isMainFrame}`);
    });
}, viewId);

const readBody = async () => await evalInView("document.body.innerText");
const clickButton = async (text) =>
    await evalInView(`(() => {
        const button = [...document.querySelectorAll('button, a')].find((element) => (element.textContent || '').includes(${JSON.stringify(text)}));
        if (button) { button.click(); return true; }
        return false;
    })()`);
console.log("tool body:", (await readBody()).slice(0, 4000));

if (process.env.PPTB_E2E_TRANSPORT === "hostApi") {
    const selected = await evalInView(`(() => {
        const label = [...document.querySelectorAll('label')].find((element) => (element.textContent || '').includes('Use the ToolBox connection API only'));
        const input = label?.querySelector('input');
        if (input) { input.click(); return input.checked; }
        return false;
    })()`);
    console.log("host api transport selected:", selected);
    await page.waitForTimeout(500);
} else {
    const selected = await evalInView(`(() => {
        const label = [...document.querySelectorAll('label')].find((element) => (element.textContent || '').includes('Use the ToolBox access token'));
        const input = label?.querySelector('input');
        if (input) { input.click(); return input.checked; }
        return false;
    })()`);
    console.log("token transport selected:", selected);
    await page.waitForTimeout(500);
}

if (process.env.PPTB_E2E_STOP_AT_PREPARE) {
    const holdMs = Number(process.env.PPTB_E2E_HOLD_MS ?? 0);
    console.log(`holding the prepare page open for ${holdMs} ms`);
    await page.waitForTimeout(holdMs);
    process.exit(0);
}

console.log("click start:", await clickButton("Start workspace"));

async function findWindowByTitle(title, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        for (const candidate of app.windows()) {
            if ((await candidate.title()) === title) return candidate;
        }
        await page.waitForTimeout(500);
    }
    return null;
}

const modal = await findWindowByTitle("Native worker permission");
if (!modal) {
    console.log("native worker consent modal did not appear");
    console.log("windows:", await Promise.all(app.windows().map(async (w) => ({ title: await w.title(), url: w.url() }))));
} else {
    console.log("modal body:", (await modal.locator("body").innerText()).slice(0, 1500));
    await modal.screenshot({ path: path.join(process.cwd(), "pptb-consent.png") });
    const allow = modal.locator("#allow-once-button");
    if ((await allow.count()) > 0) {
        await allow.click();
        console.log("clicked allow once");
    } else {
        console.log("allow once button not found");
    }
}

async function waitFor(predicate, description, timeoutMs = 180000, intervalMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await predicate();
        if (value) return value;
        await page.waitForTimeout(intervalMs);
    }
    throw new Error(`Timed out waiting for ${description}`);
}

const iframeSrc = await waitFor(
    async () => await evalInView("document.querySelector('iframe')?.src ?? null"),
    "the workspace iframe",
);
console.log("workspace iframe:", iframeSrc);

// Wait for the inner workspace to mount and tell the host it is ready.
await waitFor(
    async () => !(await readBody()).includes("Loading the PowerShell workspace"),
    "the workspace ready handshake",
    120000,
);
let body = await readBody();
console.log("after start body:", body.slice(0, 4000));

const details = await evalInView(`(() => {
    const frame = document.querySelector('iframe');
    return JSON.stringify({
        iframe: frame ? frame.src : null,
        text: document.body.innerText.slice(0, 3000),
        buttons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean),
    });
})()`);
console.log("details:", details);

await page.waitForTimeout(15000);
console.log("final body:", (await readBody()).slice(0, 3000));
console.log("final iframe:", await evalInView("document.querySelector('iframe')?.src ?? null"));

// Inspect the iframe frame inside the tool BrowserView.
const workspaceBody = await app.evaluate(async ({ webContents }, { id, url }) => {
    const view = webContents.fromId(id);
    const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
    const frame = frames.find((candidate) => candidate.url === url) ?? frames.find((candidate) => candidate.url.startsWith("http://127.0.0.1"));
    if (!frame) return null;
    return await frame.executeJavaScript("document.body.innerText");
}, { id: viewId, url: iframeSrc });
console.log("workspace body:", String(workspaceBody).slice(0, 6000));

const workspaceDiagnostics = await app.evaluate(async ({ webContents }, { id, url }) => {
    const view = webContents.fromId(id);
    const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
    const frame = frames.find((candidate) => candidate.url === url);
    if (!frame) return null;
    return await frame.executeJavaScript(`JSON.stringify({
        text: document.body.innerText,
        html: document.body.innerHTML.slice(0, 4000),
        width: window.innerWidth,
        height: window.innerHeight,
        rootChildren: document.getElementById("root")?.children.length ?? -1,
    })`);
}, { id: viewId, url: iframeSrc });
console.log("workspace diagnostics:", workspaceDiagnostics);

if (process.env.PPTB_GALLERY_TOKEN) {
    const authResult = await app.evaluate(async ({ webContents }, { id, url, token }) => {
        const galleryToken = token;
        const view = webContents.fromId(id);
        const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
        const frame = frames.find((candidate) => candidate.url === url);
        if (!frame) return null;
        return await frame.executeJavaScript(`(async () => {
            const response = await fetch("/api/gallery/auth/token", {
                method: "POST",
                headers: {
                    "X-Workspace-Token": new URLSearchParams(location.search).get("token") || "",
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ token: ${JSON.stringify(galleryToken)} }),
            });
            return { status: response.status, body: await response.text() };
        })()`);
    }, { id: viewId, url: iframeSrc, token: process.env.PPTB_GALLERY_TOKEN });
    console.log("gallery auth:", authResult);
}

if (!process.env.PPTB_E2E_SKIP_ACTIONS) {
const galleryOpened = await app.evaluate(async ({ webContents }, { id, url }) => {
    const view = webContents.fromId(id);
    const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
    const frame = frames.find((candidate) => candidate.url === url);
    if (!frame) return null;
    return await frame.executeJavaScript(`(async () => {
        const button = document.querySelector('[aria-label="Script gallery"]') ??
            [...document.querySelectorAll("button")].find((candidate) => candidate.textContent.trim() === "Gallery");
        if (!button) return "no gallery button";
        button.click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        return document.querySelector(".gallery-overlay")?.innerText.slice(0, 1200) ?? "no overlay";
    })()`);
}, { id: viewId, url: iframeSrc });
console.log("gallery:", galleryOpened);

if (process.env.PPTB_GALLERY_STATE) {
    const state = process.env.PPTB_GALLERY_STATE;
    await app.evaluate(async ({ webContents }, { id, url, state }) => {
        const view = webContents.fromId(id);
        const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
        const frame = frames.find((candidate) => candidate.url === url);
        if (!frame) return;
        await frame.executeJavaScript(`(async () => {
            for (let attempt = 0; attempt < 40; attempt++) {
                if (document.querySelector(".gallery-card")) break;
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (${JSON.stringify(state)} === "detail") {
                document.querySelector(".gallery-card")?.click();
            } else if (${JSON.stringify(state)} === "editor") {
                [...document.querySelectorAll("button")].find((button) => button.textContent.includes("New script"))?.click();
            }
            await new Promise((resolve) => setTimeout(resolve, 1200));
        })()`);
    }, { id: viewId, url: iframeSrc, state });
    await page.waitForTimeout(3000);
}

if (!process.env.PPTB_E2E_KEEP_GALLERY) {
    await app.evaluate(async ({ webContents }, { id, url }) => {
        const view = webContents.fromId(id);
        const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
        const frame = frames.find((candidate) => candidate.url === url);
        if (!frame) return;
        await frame.executeJavaScript(`document.querySelector('[aria-label="Close gallery"]')?.click()`);
    }, { id: viewId, url: iframeSrc });
}
}

if (!process.env.PPTB_E2E_SKIP_ACTIONS) {
const marker = path.join(os.tmpdir(), `pptb-ui-run-${Date.now()}.txt`);
const runScript = `[System.IO.File]::WriteAllText('${marker.replace(/'/g, "''")}', 'ui-e2e-ok')`;
const workspaceCalls = await app.evaluate(async ({ webContents }, { id, url, runScript }) => {
    const view = webContents.fromId(id);
    const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
    const frame = frames.find((candidate) => candidate.url === url);
    if (!frame) return null;
    return await frame.executeJavaScript(`(async () => {
        const token = new URLSearchParams(location.search).get("token") || "";
        const headers = { "X-Workspace-Token": token, "Content-Type": "application/json" };
        const status = await (await fetch("/api/status", { headers })).json();
        const session = status.terminals[0];
        if (!session) return { error: "no terminal session" };
        const script = ${JSON.stringify(runScript)};
        const run = await fetch("/api/sessions/" + encodeURIComponent(session.id) + "/run", {
            method: "POST",
            headers,
            body: JSON.stringify({ script, sendBlock: true }),
        });
        const completion = await fetch("/api/completion", {
            method: "POST",
            headers,
            body: JSON.stringify({ script: "Get-Dat", cursor: 7 }),
        });
        const help = await fetch("/api/help/command?name=Get-DataverseRecord", { headers });
        return {
            session: session.id,
            run: run.status,
            completion: completion.status,
            completionItems: (await completion.json()).items?.length ?? 0,
            help: help.status,
            helpName: (await help.json()).name,
        };
    })()`);
}, { id: viewId, url: iframeSrc, runScript });
console.log("workspace calls:", JSON.stringify(workspaceCalls));
await waitFor(() => fs.existsSync(marker), "the script run from the workspace", 30000);
console.log("workspace script marker:", fs.readFileSync(marker, "utf8").trim());
fs.unlinkSync(marker);

// Exercise the editor's Run button. Every run writes the submitted script to the workspace runs
// folder, so a new file proves the editor model reached the worker.
const runsDirectory = path.join(
    process.env.LOCALAPPDATA,
    "Rnwood.Dataverse.Data.PowerShell.Toolbox",
    "workspace",
    "runs",
);
const runFiles = () =>
    fs.existsSync(runsDirectory)
        ? fs.readdirSync(runsDirectory).filter((name) => name.startsWith("run-") && name.endsWith(".ps1"))
        : [];
const runsBefore = new Set(runFiles());
const clickedRun = await app.evaluate(async ({ webContents }, { id, url }) => {
    const view = webContents.fromId(id);
    const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
    const frame = frames.find((candidate) => candidate.url === url);
    if (!frame) return false;
    return await frame.executeJavaScript(`(() => {
        const button = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent.trim() === "Run");
        if (!button) return false;
        button.click();
        return true;
    })()`);
}, { id: viewId, url: iframeSrc });
console.log("clicked editor Run:", clickedRun);
const runFile = await waitFor(() => {
    const created = runFiles().find((name) => !runsBefore.has(name));
    return created ? path.join(runsDirectory, created) : null;
}, "the Run button to submit the editor script", 30000);
const submitted = fs.readFileSync(runFile, "utf8");
console.log("editor run script includes module check:", submitted.includes("Get-Module -Name Rnwood.Dataverse.Data.PowerShell"));
}

if (process.env.PPTB_E2E_TERMINAL_COMMAND) {
    const command = process.env.PPTB_E2E_TERMINAL_COMMAND;
    const terminalText = await app.evaluate(async ({ webContents }, { id, url, command }) => {
        const view = webContents.fromId(id);
        const frames = view.mainFrame.framesInSubtree ?? view.mainFrame.frames ?? [];
        const frame = frames.find((candidate) => candidate.url === url);
        if (!frame) return "no-frame";
        return await frame.executeJavaScript(`(async () => {
            for (let attempt = 0; attempt < 120; attempt++) {
                if (document.querySelector(".xterm-helper-textarea")) break;
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            const textarea = document.querySelector(".xterm-helper-textarea");
            if (!textarea) return "no-textarea";
            // Wait for the bootstrap to finish connecting before running the command; the
            // console shows "OK" once the default connection is ready.
            for (let attempt = 0; attempt < 360; attempt++) {
                const rows = [...document.querySelectorAll(".xterm-rows > div")].map((row) => row.textContent);
                if (rows.some((row) => row.trim() === "OK")) break;
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
            textarea.focus();
            textarea.value = ${JSON.stringify("COMMAND")}.replace("COMMAND", ${JSON.stringify(command)}) + "\\r";
            textarea.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: textarea.value }));
            await new Promise((resolve) => setTimeout(resolve, 500));
            textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve, 15000));
            return [...document.querySelectorAll(".xterm-rows > div")].map((row) => row.textContent).filter(Boolean).slice(-25).join("\\n");
        })()`);
    }, { id: viewId, url: iframeSrc, command });
    console.log("terminal command output:", terminalText);
    await page.waitForTimeout(1000);
}
const holdMs = Number(process.env.PPTB_E2E_HOLD_MS ?? 0);
if (holdMs > 0) {
    console.log(`holding the workspace open for ${holdMs} ms`);
    await page.waitForTimeout(holdMs);
}

try {
    await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 20000))]);
} catch {
    // The app may already be gone.
}
try {
    app.process().kill();
} catch {
    // Ignore.
}
for (const name of ["connections.json", "user-settings.json", path.join("tools", "manifest.json")]) {
    const source = path.join(backup, name);
    const target = path.join(userData, name);
    if (fs.existsSync(source)) {
        fs.copyFileSync(source, target);
    } else if (fs.existsSync(target)) {
        fs.unlinkSync(target);
    }
}
process.exit(0);







