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

interface RemoteState {
    connected?: boolean;
    connectionName?: string;
    terminals?: number;
    completion?: string;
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

function BrandIcon({ className }: { className?: string }) {
    return (
        <svg className={className} viewBox="0 0 64 64" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="currentColor" opacity="0.14" />
            <path d="M16 20l13 12-13 12" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M34 44h16" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" opacity="0.65" />
        </svg>
    );
}

function SunIcon() {
    return (
        <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
            <circle cx="10" cy="10" r="3.5" fill="currentColor" />
            <path d="M10 1v2M10 17v2M1 10h2M17 10h2M3.6 3.6l1.4 1.4M15 15l1.4 1.4M16.4 3.6L15 5M5 15l-1.4 1.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
    );
}

function MoonIcon() {
    return (
        <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
            <path d="M16.5 12.5A7 7 0 0 1 7.5 3.5 7 7 0 1 0 16.5 12.5z" fill="currentColor" />
        </svg>
    );
}

function RefreshIcon() {
    return (
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M15.5 8A5.5 5.5 0 0 0 5.7 5.7L4 7.5M4.5 12A5.5 5.5 0 0 0 14.3 14.3L16 12.5M4 3.5v4h4M16 16.5v-4h-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function StopIcon() {
    return (
        <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
            <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
        </svg>
    );
}

function ExternalIcon() {
    return (
        <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
            <path d="M11 4h5v5M16 4l-7 7M14 12v4H4V6h4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function AppHeader({
    theme,
    onToggleTheme,
    right,
    compact,
}: {
    theme: Theme;
    onToggleTheme: () => void;
    right?: React.ReactNode;
    compact?: boolean;
}) {
    return (
        <header className={`app-header ${compact ? "compact" : ""}`}>
            <div className="brand">
                <BrandIcon className="brand-icon" />
                <span className="brand-text">Dataverse PowerShell Scripting Workspace</span>
            </div>
            <div className="header-actions">
                {right}
                <button type="button" className="icon-button" onClick={onToggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
                    {theme === "dark" ? <SunIcon /> : <MoonIcon />}
                </button>
            </div>
        </header>
    );
}

export default function App() {
    const host = useMemo(createHost, []);
    const [theme, setTheme] = useState<Theme>("light");
    const [phase, setPhase] = useState<Phase>("prepare");
    const [connections, setConnections] = useState<HostConnection[]>([]);
    const [connection, setConnection] = useState<HostConnection | null>(null);
    const [startMessage, setStartMessage] = useState("Starting the workspace…");
    const [error, setError] = useState<string | null>(null);
    const [errorDetails, setErrorDetails] = useState<string | null>(null);
    const [workspaceUrl, setWorkspaceUrl] = useState<string | null>(null);
    const [workspacePort, setWorkspacePort] = useState<number | null>(null);
    const [workspaceConnectionName, setWorkspaceConnectionName] = useState<string | null>(null);
    const [iframeReady, setIframeReady] = useState(false);
    const [remoteState, setRemoteState] = useState<RemoteState | null>(null);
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

    useEffect(() => {
        if (host.isAvailable) {
            void refreshConnections();
        }
    }, [host, refreshConnections]);

    useEffect(() => {
        const handler = (event: MessageEvent) => {
            const data = event.data as
                | { source?: string; type?: string; url?: string; state?: RemoteState }
                | null;
            if (!data || data.source !== "rnwood-workspace") {
                return;
            }
            if (data.type === "ready") {
                setIframeReady(true);
            } else if (data.type === "open-url" && data.url) {
                void host.openExternal(data.url).catch(() => {
                    // Ignore malformed links from the workspace.
                });
            } else if (data.type === "state" && data.state) {
                setRemoteState(data.state);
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
            setWorkspacePort(null);
            setWorkspaceConnectionName(null);
            setIframeReady(false);
            setRemoteState(null);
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

    const startWorkspace = useCallback(async () => {
        if (!connection) {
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
            const result = await session.request<WorkspaceStartResult>("workspace/start", {
                connectionUrl: connection.url,
                connectionName: connection.name,
                connectionId: connection.id,
                connectionSlot: 0,
            });

            setStartMessage("Waiting for the workspace to become ready…");
            const url = validateStartResult(result);
            setWorkspacePort(result.port);
            setWorkspaceConnectionName(result.connectionName || null);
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
    }, [connection, host, theme]);

    const toggleTheme = useCallback(() => {
        setTheme((current) => (current === "dark" ? "light" : "dark"));
    }, []);

    if (!host.isAvailable || !host.isDesktop) {
        return (
            <div className="unsupported-host">
                <div className="unsupported-card">
                    <BrandIcon className="unsupported-mark" />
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
                <AppHeader theme={theme} onToggleTheme={toggleTheme} />
                <main className="app-main">
                    <div className="view">
                        <div className="prepare-grid">
                            <section className="card main-card">
                                <p className="eyebrow">PowerShell scripting for Dataverse</p>
                                <h1>Run the Rnwood.Dataverse.Data.PowerShell module inside ToolBox</h1>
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
                                                <BrandIcon />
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
                                            <p className="muted small">Explicit and visible — the workspace never reads ToolBox tokens.</p>
                                        </div>
                                    </div>
                                    <div className="notice info">
                                        <div>
                                            <strong>Windows Account Manager</strong>
                                            <p>
                                                On Windows the workspace tries WAM first, then falls back to interactive browser
                                                sign-in. On macOS and Linux it uses the interactive browser flow. You can retry
                                                at any time with <code>Connect-DataverseWorkspace</code>.
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                <div className="form-section">
                                    <div className="section-heading">
                                        <div>
                                            <h2>Safety</h2>
                                            <p className="muted small">Destructive commands are confirmed by default.</p>
                                        </div>
                                    </div>
                                    <div className="notice warning">
                                        <div>
                                            <strong>Standard confirmations are on</strong>
                                            <p>
                                                The workspace sets PowerShell's <code>$ConfirmPreference</code> to{" "}
                                                <code>Medium</code>, so cmdlets that support confirmation ask before changing
                                                data or metadata. Use <code>Set-RnwoodWorkspaceConfirmation</code> to change the
                                                level and <code>Reset-RnwoodWorkspaceConfirmation</code> to restore the standard
                                                default at any time.
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                <div className="start-row">
                                    <div className="start-hint muted small">
                                        Starts a native PowerShell 7 worker, a loopback workspace and the bundled module. The
                                        first launch may ask you to allow the native worker.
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
                <AppHeader theme={theme} onToggleTheme={toggleTheme} />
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
                <AppHeader theme={theme} onToggleTheme={toggleTheme} />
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
    const activeConnectionName = remoteState?.connectionName || workspaceConnectionName || connection?.name || "Dataverse";
    const connected = remoteState?.connected === true;

    return (
        <div className="app-shell workspace-shell">
            <AppHeader
                theme={theme}
                onToggleTheme={toggleTheme}
                compact
                right={
                    <>
                        <span className={`connection-chip ${connected ? "connected" : ""}`}>
                            <span className="dot" />
                            {activeConnectionName}
                        </span>
                        <button type="button" className="button subtle small-button" onClick={() => void stopWorkspace("prepare")}>
                            <StopIcon />
                            Stop
                        </button>
                    </>
                }
            />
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
            <footer className="workspace-footer">
                <div className="footer-actions">
                    <span className={`status-dot ${connected ? "connected" : ""}`} />
                    <span>{connected ? "Connected" : "Sign in from the workspace"}</span>
                    {remoteState?.completion ? <span className="muted">· Completion {remoteState.completion}</span> : null}
                    {workspacePort ? <span className="muted">· port {workspacePort}</span> : null}
                </div>
                <div className="footer-actions">
                    <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                            if (frameUrl) {
                                void host.openExternal(frameUrl);
                            }
                        }}
                    >
                        <ExternalIcon />
                        Open in browser
                    </button>
                    <button type="button" className="link-button danger" onClick={() => void stopWorkspace("prepare")}>
                        Stop workspace
                    </button>
                </div>
            </footer>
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

