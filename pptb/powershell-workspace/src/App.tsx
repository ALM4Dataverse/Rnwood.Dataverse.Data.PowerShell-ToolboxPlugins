import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createHost, type HostConnection, type HostWorkerSession } from "./api/host";

type Phase = "prepare" | "starting" | "workspace" | "error";
type Theme = "light" | "dark";

interface WorkspaceStartResult {
    url: string;
    workspaceDirectory: string;
    handshakePath: string;
    connectionUrl: string;
    connectionName: string;
    port: number;
}

function describeWorkerError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    const message = raw.toLowerCase();

    if (message.includes("package_not_found")) {
        return "The PowerShell workspace worker package was not found. Publish Rnwood.Dataverse.Data.PowerShell.ToolboxWorker or update the version in pptb.config.json.";
    }
    if (message.includes("runtime") || message.includes("dotnet")) {
        return "The .NET runtime required by the workspace worker was not found. Install the .NET 10 runtime (or later) from Microsoft and try again.";
    }
    if (message.includes("consent") || message.includes("denied")) {
        return "Native worker permission was declined. Allow the PowerShell workspace worker to run, then try again.";
    }
    if (message.includes("powershell") || message.includes("pwsh")) {
        return "PowerShell 7 was not found. Install PowerShell 7 from Microsoft, then restart Power Platform ToolBox.";
    }
    if (message.includes("timeout")) {
        return "The workspace did not start in time. Check the worker log and try again.";
    }
    return raw || "The PowerShell workspace worker failed to start.";
}


function RefreshIcon() {
    return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M15.5 8A5.5 5.5 0 0 0 5.7 5.7L4 7.5M4.5 12A5.5 5.5 0 0 0 14.3 14.3L16 12.5M4 3.5v4h4M16 16.5v-4h-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function AppHeader({
    right,
    compact,
}: {
    right?: React.ReactNode;
    compact?: boolean;
}) {
    return (
        <header className={`app-header ${compact ? "compact" : ""}`}>
            <div className="brand">
                <img src="./icon/module.svg" className="brand-icon" alt="" />
                <span className="brand-text">Dataverse PowerShell Scripting Workspace</span>
            </div>
            <div className="header-actions">
                {right}
            </div>
        </header>
    );
}

export default function App() {
    const host = useMemo(createHost, []);
    const [theme, setTheme] = useState<Theme>("light");
    const [phase, setPhase] = useState<Phase>("prepare");
    const [transport, setTransport] = useState<"token" | "hostApi">(() => {
        try {
            return window.localStorage.getItem("rnwood.transport") === "hostApi" ? "hostApi" : "token";
        } catch {
            return "token";
        }
    });
    const [connections, setConnections] = useState<HostConnection[]>([]);
    const [connection, setConnection] = useState<HostConnection | null>(null);
    const [startMessage, setStartMessage] = useState("Starting the workspace…");
    const [error, setError] = useState<string | null>(null);
    const [errorDetails, setErrorDetails] = useState<string | null>(null);
    const [workspaceUrl, setWorkspaceUrl] = useState<string | null>(null);
    const [iframeReady, setIframeReady] = useState(false);
    const sessionRef = useRef<HostWorkerSession | null>(null);
    const frameRef = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.colorScheme = theme;
        if (frameRef.current?.contentWindow) {
            frameRef.current.contentWindow.postMessage(
                { source: "pptb-rnwood-workspace", type: "theme", theme },
                "*",
            );
        }
    }, [theme]);

    useEffect(() => {
        try {
            window.localStorage.setItem("rnwood.transport", transport);
        } catch {
            // Ignore storage failures.
        }
    }, [transport]);

    useEffect(() => {
        let cancelled = false;
        void host.getTheme().then((value) => {
            if (!cancelled) {
                setTheme(value);
            }
        });
        const timer = window.setInterval(() => {
            void host.getTheme().then((value) => {
                if (!cancelled) {
                    setTheme(value);
                }
            });
        }, 3000);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [host]);

    const refreshConnections = useCallback(async () => {
        try {
            const result = await host.getConnections();
            const active = await host.getActiveConnection();
            setConnections(result);
            setConnection((current) => active ?? (current ? result.find((item) => item.id === current.id) ?? result[0] ?? null : result[0] ?? null));
        } catch (refreshError) {
            setError(describeWorkerError(refreshError));
        }
    }, [host]);

    const connectionRef = useRef<HostConnection | null>(null);
    connectionRef.current = connection;
    const phaseRef = useRef<Phase>("prepare");
    phaseRef.current = phase;
    const switchingRef = useRef(false);
    const restartRef = useRef<(next: HostConnection) => Promise<void>>(async () => undefined);

    const switchConnection = useCallback(async () => {
        if (!host.isAvailable) {
            return;
        }
        const active = await host.getActiveConnection().catch(() => null);
        if (!active) {
            return;
        }
        const current = connectionRef.current;
        if (current?.id === active.id) {
            return;
        }

        if (phaseRef.current === "starting") {
            // The worker is starting with the connection that was selected at that moment;
            // pick up any change after it reaches the workspace phase.
            return;
        }

        if (phaseRef.current !== "workspace" || !sessionRef.current) {
            setConnection(active);
            return;
        }

        if (switchingRef.current) {
            return;
        }
        switchingRef.current = true;
        try {
            const useHostApi = transport === "hostApi";
            if (useHostApi) {
                // ToolBox exposes one connection to the tool, so every console would
                // silently start using the new environment. Restart instead of mixing them.
                await host.notify({
                    title: "Workspace restarting",
                    body: `The ToolBox connection API applies to all consoles, so the workspace is restarting against ${active.name}.`,
                    type: "info",
                }).catch(() => undefined);
                await restartRef.current(active);
                return;
            }

            const accessToken = await host.getAccessToken(active.id).catch(() => null);
            if (host.supportsAccessToken() && !accessToken) {
                await host.notify({
                    title: "Connection not switched",
                    body: `Sign in to ${active.name} in Power Platform ToolBox, then select it again.`,
                    type: "warning",
                });
                return;
            }

            await sessionRef.current.request("workspace/setConnection", {
                connectionUrl: active.url,
                connectionName: active.name,
                connectionId: active.id,
                accessToken,
                transport: "token",
            });
            setConnection(active);
        } catch (switchError) {
            setError(describeWorkerError(switchError));
        } finally {
            switchingRef.current = false;
        }
    }, [host, transport]);

    useEffect(() => {
        if (!host.isAvailable) {
            return;
        }
        const unsubscribe = host.onConnectionsChanged(() => {
            void switchConnection();
        });
        const timer = window.setInterval(() => {
            void switchConnection();
        }, 3000);
        return () => {
            unsubscribe();
            window.clearInterval(timer);
        };
    }, [host, switchConnection]);

    useEffect(() => {
        if (host.isAvailable) {
            void refreshConnections();
        }
    }, [host, refreshConnections]);

    useEffect(() => {
        const handler = (event: MessageEvent) => {
            const data = event.data as { source?: string; type?: string; url?: string } | null;
            if (!data || data.source !== "rnwood-workspace") {
                return;
            }
            if (data.type === "ready") {
                setIframeReady(true);
            } else if (data.type === "open-url" && data.url) {
                void host.openExternal(data.url).catch(() => {
                    // Ignore malformed links from the workspace.
                });
            }
        };
        window.addEventListener("message", handler);
        return () => window.removeEventListener("message", handler);
    }, [host]);

    const stopWorkspace = useCallback(
        async (nextPhase: Phase = "prepare") => {
            const session = sessionRef.current;
            sessionRef.current = null;
            setWorkspaceUrl(null);
            setIframeReady(false);
            if (session) {
                try {
                    await session.request("workspace/stop");
                } catch {
                    // The worker may already be stopping.
                }
                try {
                    await session.dispose();
                } catch {
                    // Ignore cleanup errors.
                }
            }
            try {
                await host.releaseClose();
            } catch {
                // Ignore.
            }
            setPhase(nextPhase);
        },
        [host],
    );

    useEffect(() => {
        return () => {
            void sessionRef.current?.dispose().catch(() => undefined);
        };
    }, []);

    const startWorkspace = useCallback(async (nextConnection?: HostConnection) => {
        const target = nextConnection ?? connection;
        if (!target) {
            setError("Select a Dataverse connection in Power Platform ToolBox, then try again.");
            return;
        }

        setError(null);
        setErrorDetails(null);
        setPhase("starting");
        setStartMessage("Requesting native worker permission…");
        setIframeReady(false);

        try {
            const session = await host.connectWorker();
            sessionRef.current = session;

            setStartMessage("Starting the PowerShell workspace…");
            const useHostApi = transport === "hostApi";
            let accessToken: string | null = null;
            if (!useHostApi) {
                // Reuse the MSAL session PPTB already established.
                accessToken = await host.getAccessToken(target.id).catch(() => null);
                if (host.supportsAccessToken() && !accessToken) {
                    await session.dispose().catch(() => undefined);
                    sessionRef.current = null;
                    setError("Sign in to this connection in Power Platform ToolBox, then start the workspace again. The worker reuses the Power Platform ToolBox session.");
                    setPhase("error");
                    return;
                }
            }
            const result = await session.request<WorkspaceStartResult>("workspace/start", {
                connectionUrl: target.url,
                connectionName: target.name,
                connectionId: target.id,
                connectionSlot: 0,
                accessToken,
                transport: useHostApi ? "hostApi" : "token",
            });

            setStartMessage("Waiting for the workspace to become ready…");
            const url = validateStartResult(result);
            setWorkspaceUrl(url);
            await host.guardClose();
            setPhase("workspace");

            window.setTimeout(() => {
                if (frameRef.current?.contentWindow) {
                    frameRef.current.contentWindow.postMessage(
                        { source: "pptb-rnwood-workspace", type: "theme", theme },
                        "*",
                    );
                }
            }, 250);
        } catch (startError) {
            setError(describeWorkerError(startError));
            setErrorDetails(startError instanceof Error ? startError.stack ?? null : String(startError));
            setPhase("error");
            if (sessionRef.current) {
                try {
                    await sessionRef.current.dispose();
                } catch {
                    // Ignore.
                }
                sessionRef.current = null;
            }
            try {
                await host.releaseClose();
            } catch {
                // Ignore.
            }
        }
    }, [connection, host, theme, transport]);

    restartRef.current = async (next) => {
        await stopWorkspace("prepare");
        setConnection(next);
        await startWorkspace(next);
    };

    const toggleTheme = useCallback(() => {
        setTheme((current) => (current === "dark" ? "light" : "dark"));
    }, []);

    useEffect(() => {
        const handler = (event: MessageEvent) => {
            const data = event.data as { source?: string; type?: string } | null;
            if (!data || data.source !== "rnwood-workspace") {
                return;
            }
            if (data.type === "toggle-theme") {
                toggleTheme();
            } else if (data.type === "stop-workspace") {
                void stopWorkspace("prepare");
            }
        };
        window.addEventListener("message", handler);
        return () => window.removeEventListener("message", handler);
    }, [stopWorkspace, toggleTheme]);

    if (!host.isAvailable || !host.isDesktop) {
        return (
            <div className="unsupported-host">
                <div className="unsupported-card">
                    <img src="./icon/module.svg" className="unsupported-mark" alt="" />
                    <p className="eyebrow">Desktop only</p>
                    <h1>Open this tool in Power Platform ToolBox Desktop</h1>
                    <p>
                        The Dataverse PowerShell Scripting Workspace needs the native worker, loopback listener and Dataverse
                        connection provided by Power Platform ToolBox Desktop. It cannot run in a browser or the VS Code
                        extension.
                    </p>
                    <div className="unsupported-actions">
                        <a className="button primary" href="https://www.powerplatformtoolbox.com/" target="_blank" rel="noreferrer">
                            Get Power Platform ToolBox
                        </a>
                    </div>
                </div>
            </div>
        );
    }

    if (phase === "prepare") {
        return (
            <div className="app-shell">
                <AppHeader />
                <main className="app-main">
                    <div className="view">
                        <div className="prepare-grid">
                            <section className="card main-card">
                                <p className="eyebrow">PowerShell scripting for Dataverse</p>
                                <h1>Script/automate Dataverse actions using Rnwood.Dataverse.Data.PowerShell</h1>
                                <p className="lead">
                                    A full PowerShell 7 console, a multi-tab script editor with live completion, and the
                                    module help browser — using the Dataverse environment already selected in ToolBox.
                                </p>

                                <div className="form-section">
                                    <div className="section-heading">
                                        <div>
                                            <h2>Environment</h2>
                                            <p className="muted small">The workspace signs in to this connection.</p>
                                        </div>
                                        <button type="button" className="button subtle small-button" onClick={() => void refreshConnections()}>
                                            <RefreshIcon />
                                            Refresh
                                        </button>
                                    </div>
                                    {connection ? (
                                        <div className="connection-card">
                                            <div className="connection-icon">
                                                <img src="./icon/module.svg" alt="" />
                                            </div>
                                            <div className="connection-copy">
                                                <strong>{connection.name}</strong>
                                                <span className="connection-url">{connection.url}</span>
                                                <span className="connection-meta">
                                                    {connection.environment ? `${connection.environment} · ` : ""}
                                                    {connections.length} connection{connections.length === 1 ? "" : "s"} available
                                                </span>
                                            </div>
                                            <span className="pill success">Selected</span>
                                        </div>
                                    ) : (
                                        <div className="empty-connection">
                                            <p>No Dataverse connection is selected.</p>
                                            <p className="muted small">
                                                Choose a connection in the ToolBox connection bar, then refresh this page.
                                            </p>
                                        </div>
                                    )}
                                </div>

                                <div className="form-section">
                                    <div className="section-heading">
                                        <div>
                                            <h2>Sign-in</h2>
                                            <p className="muted small">The worker reuses your existing Microsoft sign-in session from Power Platform ToolBox.</p>
                                        </div>
                                    </div>
                                    <div className="notice info">
                                        <p>
                                            You do not need to log in again. This is needed because of current limitations in PPTB's
                                            worker process model: proxying every Dataverse operation back through ToolBox would
                                            serialize calls and could not cover the full SDK/REST surface used by the PowerShell module.
                                        </p>
                                        <p className="muted small">If Microsoft requires consent or MFA, a browser window opens once.</p>
                                    </div>
                                </div>

                                <div className="form-section">
                                    <div className="section-heading">
                                        <div>
                                            <h2>Data access</h2>
                                            <p className="muted small">How the workspace reaches Dataverse.</p>
                                        </div>
                                    </div>
                                    <label className="transport-option">
                                        <input
                                            type="radio"
                                            name="transport"
                                            checked={transport === "token"}
                                            onChange={() => setTransport("token")}
                                        />
                                        <span>
                                            <strong>Use the ToolBox access token</strong>
                                            <span className="muted small">
                                                The worker reuses your signed-in ToolBox session directly.
                                            </span>
                                        </span>
                                    </label>
                                    <label className="transport-option">
                                        <input
                                            type="radio"
                                            name="transport"
                                            checked={transport === "hostApi"}
                                            onChange={() => setTransport("hostApi")}
                                        />
                                        <span>
                                            <strong>Use the ToolBox connection API only</strong>
                                            <span className="muted small">
                                                The worker never receives a token. Dataverse requests are translated and executed
                                                by ToolBox, with parallel batches. Approve the one-time Dataverse header prompt.
                                                Because ToolBox exposes one connection to the tool, changing the active connection
                                                restarts the workspace.
                                            </span>
                                        </span>
                                    </label>
                                </div>

                                <div className="form-section">
                                    <div className="section-heading">
                                        <div>
                                            <h2>Safety</h2>
                                            <p className="muted small">Destructive commands prompt before changing data.</p>
                                        </div>
                                    </div>
                                    <div className="notice warning">
                                        <p>
                                            <code>$ConfirmPreference</code> is <code>Medium</code> when the workspace
                                            starts. Each script tab has a Confirm list to choose None, Low, Medium or the
                                            normal PowerShell default (High).
                                        </p>
                                    </div>
                                </div>

                                <div className="start-row">
                                    <div className="start-hint muted small">
                                        Starts the native PowerShell worker and bundled module. The first launch asks to allow it.
                                    </div>
                                    <div className="start-actions">
                                        <button type="button" className="button primary large" onClick={() => void startWorkspace()} disabled={!connection}>
                                            Start workspace
                                        </button>
                                    </div>
                                </div>
                            </section>

                            <aside className="side-column">
                                <section className="card">
                                    <h2>What you get</h2>
                                    <ul className="requirements">
                                        <li>
                                            <strong>Console</strong>
                                            <span>Interactive PowerShell 7 tabs with history, completion and colours.</span>
                                        </li>
                                        <li>
                                            <strong>Editor</strong>
                                            <span>Monaco editor with PowerShell completion, tabs, open/save and Run.</span>
                                        </li>
                                        <li>
                                            <strong>Help</strong>
                                            <span>Live command syntax, parameters and examples from the loaded module.</span>
                                        </li>
                                        <li>
                                            <strong>Bundled module</strong>
                                            <span>The released Rnwood.Dataverse.Data.PowerShell module, no separate install.</span>
                                        </li>
                                    </ul>
                                </section>

                                <section className="card">
                                    <h2>Requirements</h2>
                                    <ul className="requirements">
                                        <li>
                                            <strong>.NET 10 runtime</strong>
                                            <span>The worker is a .NET 10 tool. .NET 10 is the current LTS runtime.</span>
                                        </li>
                                        <li>
                                            <strong>PowerShell 7+</strong>
                                            <span>The console and completion host run `pwsh`.</span>
                                        </li>
                                        <li>
                                            <strong>Power Platform ToolBox Desktop</strong>
                                            <span>Native worker and connection support.</span>
                                        </li>
                                    </ul>
                                    <button
                                        type="button"
                                        className="link-button"
                                        onClick={() => void host.openExternal("https://github.com/rnwood/Rnwood.Dataverse.Data.PowerShell")}
                                    >
                                        Module documentation
                                    </button>
                                </section>
                            </aside>
                        </div>
                    </div>
                </main>
            </div>
        );
    }

    if (phase === "starting") {
        return (
            <div className="app-shell">
                <AppHeader />
                <main className="app-main">
                    <div className="starting-view">
                        <section className="starting-card">
                            <p className="eyebrow">Dataverse PowerShell Scripting Workspace</p>
                            <h1>Starting your workspace</h1>
                            <p className="muted">The worker is preparing PowerShell 7, the module and the loopback workspace.</p>
                            <div className="starting-status">
                                <span className="spinner large" />
                                <div>
                                    <strong>{startMessage}</strong>
                                    {connection ? (
                                        <p className="muted small">
                                            {connection.name} · {connection.url}
                                        </p>
                                    ) : null}
                                </div>
                            </div>
                        </section>
                    </div>
                </main>
            </div>
        );
    }

    if (phase === "error") {
        return (
            <div className="app-shell">
                <AppHeader />
                <main className="app-main">
                    <div className="view error-view">
                        <section className="error-hero">
                            <div className="error-icon">!</div>
                            <div>
                                <p className="eyebrow">Workspace did not start</p>
                                <h1>Something went wrong</h1>
                                <p>{error}</p>
                            </div>
                        </section>
                        <div className="error-actions">
                            <button type="button" className="button primary" onClick={() => void startWorkspace()}>
                                Try again
                            </button>
                            <button type="button" className="button subtle" onClick={() => setPhase("prepare")}>
                                Back
                            </button>
                        </div>
                        {errorDetails ? (
                            <details className="card error-details">
                                <summary>Technical details</summary>
                                <pre>{errorDetails}</pre>
                            </details>
                        ) : null}
                    </div>
                </main>
            </div>
        );
    }

    const frameUrl = workspaceUrl ?? "";

    return (
        <div className="app-shell workspace-shell">
            <main className="workspace-main">
                {!iframeReady ? (
                    <div className="wizard-loading">
                        <span className="spinner large" />
                        <span>Loading the PowerShell workspace…</span>
                    </div>
                ) : null}
                <iframe
                    ref={frameRef}
                    className="workspace-frame"
                    title="Dataverse PowerShell Scripting Workspace"
                    src={frameUrl}
                    allow="clipboard-read; clipboard-write"
                    onLoad={() => {
                        frameRef.current?.contentWindow?.postMessage(
                            { source: "pptb-rnwood-workspace", type: "theme", theme },
                            "*",
                        );
                    }}
                />
            </main>
        </div>
    );
}

export function validateStartResult(result: WorkspaceStartResult): string {
    let parsed: URL;
    try {
        parsed = new URL(result.url);
    } catch {
        throw new Error("The worker returned an invalid workspace URL.");
    }
    if (parsed.protocol !== "http:" || (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")) {
        throw new Error("The worker returned a workspace URL outside the loopback interface.");
    }
    if (parsed.port !== String(result.port)) {
        throw new Error("The worker returned a workspace URL with a different port.");
    }
    if (!parsed.searchParams.get("token")) {
        throw new Error("The worker returned a workspace URL without a token.");
    }
    return parsed.toString();
}

