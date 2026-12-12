// Exercises the PowerShell completion host directly, without the UI.
// It proves that command, parameter and parameter-value completions are
// returned, and that the replacement span points at the same text PowerShell
// would replace (including the leading '-' of a parameter name).
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = join(root, "worker", "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker", "Scripts", "completion-host.ps1");

function findModuleManifest() {
    const candidate = join(
        root,
        "worker",
        "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker",
        "bin",
        "Release",
        "net10.0",
        "publish",
        "module",
        "Rnwood.Dataverse.Data.PowerShell.psd1",
    );
    if (existsSync(candidate)) {
        return candidate;
    }

    const publishDir = join(root, "worker", "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker", "bin", "Release", "net10.0", "publish");
    if (existsSync(publishDir)) {
        const found = readdirSync(publishDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .flatMap((entry) => {
                const moduleDir = join(publishDir, entry.name, "module");
                if (!existsSync(moduleDir)) {
                    return [];
                }
                const manifest = join(moduleDir, "Rnwood.Dataverse.Data.PowerShell.psd1");
                return existsSync(manifest) ? [manifest] : [];
            });
        if (found.length > 0) {
            return found[0];
        }
    }

    throw new Error("Build the worker first (pwsh -File scripts/build.ps1) so the bundled module manifest exists.");
}

const cases = [
    {
        name: "cmdlet name",
        script: "Get-DataverseCon",
        expect: (result) => result.items.some((item) => item.completionText === "Get-DataverseConnection"),
    },
    {
        name: "parameter name keeps its dash",
        script: "Get-DataverseConnection -U",
        expect: (result) => {
            const url = result.items.find((item) => item.completionText === "-Url");
            return Boolean(url) && result.replacementIndex === 24 && result.replacementLength === 2;
        },
    },
    {
        name: "parameter name after a bare dash",
        script: "Get-DataverseConnection -",
        expect: (result) => {
            const url = result.items.find((item) => item.completionText === "-Url");
            return Boolean(url) && result.replacementIndex === 24 && result.replacementLength === 1;
        },
    },
    {
        name: "ValidateSet parameter value",
        script: "Get-DataverseView -ViewType ",
        expect: (result) => {
            const values = result.items.map((item) => item.completionText);
            return values.includes("System") && values.includes("Personal") && result.replacementLength === 0;
        },
    },
    {
        name: "enum parameter value",
        script: "Get-DataverseView -QueryType ",
        expect: (result) => result.items.some((item) => item.completionText === "AddressBookFilters"),
    },
];

const manifest = findModuleManifest();
const child = spawn(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-ModulePath", manifest],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
);

let buffer = "";
const responses = new Map();
const waiters = new Map();

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) {
            continue;
        }
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            continue;
        }
        if (typeof message.id === "number") {
            responses.set(message.id, message);
            const waiter = waiters.get(message.id);
            if (waiter) {
                waiters.delete(message.id);
                waiter(message);
            }
        }
    }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) {
        console.error(`[completion-host] ${text}`);
    }
});

function request(payload, timeoutMs = 60000) {
    const id = payload.id;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            waiters.delete(id);
            reject(new Error(`Timed out waiting for completion request ${id}`));
        }, timeoutMs);
        waiters.set(id, (message) => {
            clearTimeout(timer);
            resolve(message);
        });
        child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
}

let failures = 0;
try {
    // Wait for the initial ready response, then send the completion requests.
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The completion host did not become ready.")), 120000);
        const onData = (chunk) => {
            if (String(chunk).includes('"type":"ready"')) {
                clearTimeout(timer);
                child.stdout.off("data", onData);
                resolve();
            }
        };
        child.stdout.on("data", onData);
    });

    for (let i = 0; i < cases.length; i++) {
        const testCase = cases[i];
        const result = await request({ id: i + 1, type: "complete", script: testCase.script, cursor: testCase.script.length });
        if (result.ok !== true) {
            failures++;
            console.error(`FAIL ${testCase.name}: ${result.error}`);
            continue;
        }
        if (testCase.expect(result)) {
            console.log(`PASS ${testCase.name}`);
        } else {
            failures++;
            const sample = result.items.slice(0, 8).map((item) => `${item.completionText} [${item.resultType}]`).join(", ");
            console.error(
                `FAIL ${testCase.name}: replacement=${result.replacementIndex}+${result.replacementLength}; items=${sample}`,
            );
        }
    }

    const helpCases = [
        {
            name: "help context: command and parameter",
            script: "Get-DataverseRecord -TableName acc",
            expect: (result) => result.command === "Get-DataverseRecord" && result.parameter === "TableName",
        },
        {
            name: "help context: trailing space",
            script: "Get-DataverseRecord -TableName account -Columns ",
            expect: (result) => result.command === "Get-DataverseRecord" && result.parameter === "Columns",
        },
        {
            name: "help context: command only",
            script: "Get-DataverseWhoAmI",
            expect: (result) => result.command === "Get-DataverseWhoAmI" && !result.parameter,
        },
        {
            name: "help context: no command",
            script: "   ",
            expect: (result) => !result.command,
        },
    ];

    for (let i = 0; i < helpCases.length; i++) {
        const testCase = helpCases[i];
        const result = await request({ id: 100 + i, type: "helpcontext", script: testCase.script, cursor: testCase.script.length });
        if (result.ok === true && testCase.expect(result)) {
            console.log(`PASS ${testCase.name}`);
        } else {
            failures++;
            console.error(`FAIL ${testCase.name}: command=${result.command} parameter=${result.parameter} ${result.error ?? ""}`);
        }
    }
} finally {
    child.stdin.end();
    child.kill();
}

if (failures > 0) {
    process.exitCode = 1;
}
