import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Dropdown, FluentProvider, Option, Tooltip, webDarkTheme, webLightTheme } from "@fluentui/react-components";
import {
    AppsRegular,
    BroomRegular,
    CheckmarkCircleRegular,
    CircleRegular,
    DismissRegular,
    FolderOpenRegular,
    PlayRegular,
    PlugConnectedRegular,
    SaveRegular,
} from "@fluentui/react-icons";
import { api, notifyParent, type ConfirmPreference, type ConnectionStatus, type HelpCommand, type HelpDetail, type ScriptTab, type WorkspaceStatus } from "./api";
import { EditorPane } from "./components/EditorPane";
import { GalleryPane } from "./components/GalleryPane";
import { HelpPane } from "./components/HelpPane";
import { TerminalPane } from "./components/TerminalPane";

interface TerminalTab {
    id: string;
    title: string;
    connectionName?: string;
    connectionUrl?: string;
}

const DEFAULT_SCRIPT = `# Welcome to the Dataverse PowerShell Scripting Workspace
# The Rnwood.Dataverse.Data.PowerShell module is already loaded.
# The workspace reuses the environment and sign-in selected in the host application.
# Press Ctrl+Space for completion, and Ctrl+Enter to run this script.

Get-Module -Name Rnwood.Dataverse.Data.PowerShell | Select-Object Name, Version
`;

function newId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function initialScripts(): ScriptTab[] {
    return [{ id: newId(), title: "Untitled-1", content: DEFAULT_SCRIPT, confirmPreference: "Medium" }];
}

export default function App() {
    const [status, setStatus] = useState<WorkspaceStatus | null>(null);
    const [connection, setConnection] = useState<ConnectionStatus | null>(null);
    const [scripts, setScripts] = useState<ScriptTab[]>(initialScripts);
    const [activeScript, setActiveScript] = useState("");
    const [terminals, setTerminals] = useState<TerminalTab[]>([]);
    const [activeTerminal, setActiveTerminal] = useState<string | null>(null);
    const [readyTerminals, setReadyTerminals] = useState<Set<string>>(new Set());
    const [theme, setTheme] = useState<"light" | "dark">(
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    );
    const [completionState, setCompletionState] = useState("starting");
    const [completionError, setCompletionError] = useState<string | null>(null);
    const [commands, setCommands] = useState<HelpCommand[]>([]);
    const [helpSelected, setHelpSelected] = useState<string | null>(null);
    const [helpDetail, setHelpDetail] = useState<HelpDetail | null>(null);
    const [helpLoading, setHelpLoading] = useState(false);
    const [helpError, setHelpError] = useState<string | null>(null);
    const [helpParameter, setHelpParameter] = useState<string | null>(null);
    const [autoHelp, setAutoHelp] = useState<boolean>(() => {
        try {
            return window.localStorage.getItem("rnwood.autoHelp") !== "false";
        } catch {
            return true;
        }
    });
    const helpContextSeq = useRef(0);
    const [notice, setNotice] = useState<string | null>(null);
    const [connectBusy, setConnectBusy] = useState(false);
    const [galleryOpen, setGalleryOpen] = useState(false);
    const autoConnectRef = useRef<string | null>(null);
    const [leftWidth, setLeftWidth] = useState(64);
    const [editorHeight, setEditorHeight] = useState(42);
    const loadedScripts = useRef(false);
    const workspaceRef = useRef<HTMLDivElement>(null);
    const leftRef = useRef<HTMLDivElement>(null);
    const terminalCounter = useRef(1);
    const readyTerminalsRef = useRef<Set<string>>(new Set());
    const currentConnectionNameRef = useRef<string | undefined>(undefined);
    readyTerminalsRef.current = readyTerminals;
    const activeScriptTab = scripts.find((tab) => tab.id === activeScript) ?? scripts[0];

    useEffect(() => {
        if (!activeScript && scripts.length > 0) {
            setActiveScript(scripts[0].id);
        }
    }, [activeScript, scripts]);

    useEffect(() => {
        const onTheme = (event: Event) => {
            const value = (event as CustomEvent<string>).detail;
            if (value === "light" || value === "dark") {
                setTheme(value);
            }
        };
        window.addEventListener("rnwood-theme", onTheme);
        return () => window.removeEventListener("rnwood-theme", onTheme);
    }, []);

    const addTerminal = useCallback((): string => {
        const id = newId();
        const title = `PowerShell ${terminalCounter.current++}`;
        const connectionName = currentConnectionNameRef.current;
        setTerminals((current) => [...current, { id, title, connectionName }]);
        setActiveTerminal(id);
        return id;
    }, []);

    useEffect(() => {
        addTerminal();
        // Start with one interactive session.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const applyStatus = useCallback((result: WorkspaceStatus) => {
        setStatus(result);
        setConnection(result.connection);
        setCompletionState(result.completion.state);
        setCompletionError(result.completion.error ?? null);
        currentConnectionNameRef.current = result.connectionName;
        const sessions = new Map(result.terminals.map((terminal) => [terminal.id, terminal]));
        setTerminals((current) => {
            let changed = false;
            const next = current.map((tab) => {
                const info = sessions.get(tab.id);
                if (info && (tab.connectionName !== info.connectionName || tab.connectionUrl !== info.connectionUrl)) {
                    changed = true;
                    return { ...tab, connectionName: info.connectionName, connectionUrl: info.connectionUrl };
                }
                return tab;
            });
            return changed ? next : current;
        });
    }, []);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            try {
                const [scriptsResult, statusResult] = await Promise.all([api.scripts(), api.status()]);
                if (cancelled) {
                    return;
                }
                const loaded = Array.isArray(scriptsResult) && scriptsResult.length > 0 ? scriptsResult : initialScripts();
                const normalized = loaded.map((tab) => ({ ...tab, confirmPreference: tab.confirmPreference ?? "Medium" }));
                setScripts(normalized);
                setActiveScript((current) => current || normalized[0].id);
                loadedScripts.current = true;
                applyStatus(statusResult);
            } catch (error) {
                if (!cancelled) {
                    setNotice(error instanceof Error ? error.message : String(error));
                    loadedScripts.current = true;
                }
            }
        };
        void load();

        const timer = window.setInterval(async () => {
            try {
                const result = await api.status();
                if (cancelled) {
                    return;
                }
                applyStatus(result);
            } catch {
                // The worker may be stopping.
            }
        }, 2000);

        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [applyStatus]);

    useEffect(() => {
        if (!loadedScripts.current) {
            return;
        }
        const timer = window.setTimeout(() => {
            void api.saveScripts(scripts).catch(() => {
                // Persistence is best-effort.
            });
        }, 600);
        return () => window.clearTimeout(timer);
    }, [scripts]);

    useEffect(() => {
        if (completionState !== "ready") {
            return;
        }
        void api
            .commands()
            .then((result) => {
                setCommands(result.items);
                if (!helpSelected && result.items.length > 0) {
                    setHelpSelected(result.items[0].name);
                }
            })
            .catch((error) => setHelpError(error instanceof Error ? error.message : String(error)));
        // Only load once when the host becomes ready.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [completionState]);

    useEffect(() => {
        if (!helpSelected) {
            return;
        }
        let cancelled = false;
        setHelpLoading(true);
        setHelpError(null);
        void api
            .help(helpSelected)
            .then((detail) => {
                if (!cancelled) {
                    setHelpDetail(detail);
                }
            })
            .catch((error) => {
                if (!cancelled) {
                    setHelpError(error instanceof Error ? error.message : String(error));
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setHelpLoading(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [helpSelected]);

    const updateHelpFromEditor = useCallback(
        (script: string, cursor: number) => {
            if (!autoHelp || commands.length === 0) {
                return;
            }
            const sequence = ++helpContextSeq.current;
            void api
                .helpContext(script, cursor)
                .then((context) => {
                    if (sequence !== helpContextSeq.current) {
                        return;
                    }
                    const name = context.command?.trim();
                    if (!name) {
                        return;
                    }
                    const match = commands.find((command) => command.name.toLowerCase() === name.toLowerCase());
                    if (!match) {
                        return;
                    }
                    setHelpSelected(match.name);
                    setHelpParameter(context.parameter?.trim() || null);
                })
                .catch(() => {
                    // Context help is best-effort; completion status already reports problems.
                });
        },
        [autoHelp, commands],
    );

    const changeAutoHelp = useCallback((value: boolean) => {
        setAutoHelp(value);
        if (!value) {
            setHelpParameter(null);
        }
    }, []);

    useEffect(() => {
        try {
            window.localStorage.setItem("rnwood.autoHelp", String(autoHelp));
        } catch {
            // Ignore storage failures.
        }
    }, [autoHelp]);

    useEffect(() => {
        notifyParent({
            type: "state",
            state: {
                connected: connection?.state === "connected",
                connectionName: connection?.name ?? status?.connectionName ?? "",
                terminals: terminals.length,
                completion: completionState,
            },
        });
    }, [connection, status, terminals.length, completionState]);

    const updateScript = useCallback((id: string, content: string) => {
        setScripts((current) => current.map((tab) => (tab.id === id ? { ...tab, content } : tab)));
    }, []);

    const addScript = useCallback(() => {
        const count = scripts.length + 1;
        const tab: ScriptTab = { id: newId(), title: `Untitled-${count}`, content: "", confirmPreference: "Medium" };
        setScripts((current) => [...current, tab]);
        setActiveScript(tab.id);
    }, [scripts.length]);

    const setConfirmPreference = useCallback((value: ConfirmPreference) => {
        if (!activeScriptTab) {
            return;
        }
        setScripts((current) =>
            current.map((tab) => (tab.id === activeScriptTab.id ? { ...tab, confirmPreference: value } : tab)),
        );
    }, [activeScriptTab]);

    const closeScript = useCallback(
        (id: string) => {
            setScripts((current) => {
                const remaining = current.filter((tab) => tab.id !== id);
                const next = remaining.length > 0 ? remaining : initialScripts();
                if (activeScript === id) {
                    setActiveScript(next[0].id);
                }
                return next;
            });
        },
        [activeScript],
    );

    const saveScript = useCallback(() => {
        if (!activeScriptTab) {
            return;
        }
        const blob = new Blob([activeScriptTab.content], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = activeScriptTab.title.endsWith(".ps1") ? activeScriptTab.title : `${activeScriptTab.title}.ps1`;
        anchor.click();
        URL.revokeObjectURL(url);
    }, [activeScriptTab]);

    const openScript = useCallback(() => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".ps1,.psm1,.txt";
        input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) {
                return;
            }
            const content = await file.text();
            const tab: ScriptTab = { id: newId(), title: file.name, content, path: file.name, confirmPreference: "Medium" };
            setScripts((current) => [...current, tab]);
            setActiveScript(tab.id);
        };
        input.click();
    }, []);

    const waitForTerminal = useCallback(
        async (id: string): Promise<boolean> => {
            for (let attempt = 0; attempt < 120; attempt++) {
                if (readyTerminalsRef.current.has(id)) {
                    return true;
                }
                await new Promise((resolve) => window.setTimeout(resolve, 250));
            }
            return readyTerminalsRef.current.has(id);
        },
        [],
    );

    const connect = useCallback(async () => {
        setNotice(null);
        setConnectBusy(true);
        try {
            const activeTab = terminals.find((tab) => tab.id === activeTerminal);
            const activeIsCurrent =
                activeTab &&
                (!activeTab.connectionName || !status?.connectionName || activeTab.connectionName === status.connectionName);
            const id = activeIsCurrent && activeTerminal ? activeTerminal : addTerminal();
            const ready = await waitForTerminal(id);
            if (!ready) {
                throw new Error("The PowerShell session did not start in time.");
            }
            await api.sendCommand(id, "Connect-DataverseWorkspace -Interactive");
        } catch (error) {
            setNotice(error instanceof Error ? error.message : String(error));
        } finally {
            setConnectBusy(false);
        }
    }, [activeTerminal, addTerminal, status?.connectionName, terminals, waitForTerminal]);

    useEffect(() => {
        if (!connection || status?.tokenProvided || connection.name === "Smoke Environment" || connection.state === "connected" || connection.state === "connecting") {
            return;
        }
        if (!activeTerminal || !readyTerminals.has(activeTerminal)) {
            return;
        }
        const key = connection.url ?? "";
        if (!key || autoConnectRef.current === key) {
            return;
        }
        autoConnectRef.current = key;
        void connect();
    }, [activeTerminal, connect, connection, readyTerminals, status?.tokenProvided]);

    const runScript = useCallback(async () => {
        if (!activeScriptTab || !activeScriptTab.content.trim()) {
            return;
        }
        setNotice(null);
        try {
            // Each run gets a fresh console window, bound to the current connection.
            const id = addTerminal();
            const ready = await waitForTerminal(id);
            if (!ready) {
                throw new Error("The PowerShell session did not start in time.");
            }
            await api.runScript(id, activeScriptTab.content, activeScriptTab.confirmPreference ?? "Medium");
        } catch (error) {
            setNotice(error instanceof Error ? error.message : String(error));
        }
    }, [activeScriptTab, addTerminal, waitForTerminal]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void runScript();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [runScript]);

    const closeTerminal = useCallback(
        (id: string) => {
            setTerminals((current) => {
                const remaining = current.filter((tab) => tab.id !== id);
                if (activeTerminal === id) {
                    setActiveTerminal(remaining[0]?.id ?? null);
                }
                return remaining;
            });
            setReadyTerminals((current) => {
                const next = new Set(current);
                next.delete(id);
                return next;
            });
        },
        [activeTerminal],
    );

    const clearTerminal = useCallback(() => {
        if (activeTerminal) {
            void api.sendCommand(activeTerminal, "Clear-Host").catch(() => undefined);
        }
    }, [activeTerminal]);

    const beginVerticalDrag = (event: React.PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const container = workspaceRef.current;
        if (!container) {
            return;
        }
        const onMove = (move: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            const percent = ((move.clientX - rect.left) / rect.width) * 100;
            setLeftWidth(Math.min(80, Math.max(35, percent)));
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    const beginHorizontalDrag = (event: React.PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const container = leftRef.current;
        if (!container) {
            return;
        }
        const onMove = (move: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            const percent = ((move.clientY - rect.top) / rect.height) * 100;
            setEditorHeight(Math.min(80, Math.max(20, percent)));
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    const connectionLabel = useMemo(() => {
        if (connection?.state === "connected") {
            return status?.connectionName || connection.name || "Connected";
        }
        if (connection?.state === "connecting") {
            return "Connecting…";
        }
        if (connection?.state === "error") {
            return "Connection failed";
        }
        return status?.connectionName || "Not connected";
    }, [connection, status]);

    const connected = connection?.state === "connected";
    const confirmValue = activeScriptTab?.confirmPreference ?? "Medium";
    const confirmLabel = `Confirm: ${confirmValue}${confirmValue === "Medium" ? " (default)" : confirmValue === "High" ? " (PowerShell default)" : ""}`;

    const loadGalleryScript = (script: string, title: string) => {
        const tab: ScriptTab = { id: newId(), title: title || "Gallery script", content: script, confirmPreference: "Medium" };
        setScripts((current) => [...current, tab]);
        setActiveScript(tab.id);
        setGalleryOpen(false);
    };

    return (
        <FluentProvider theme={theme === "dark" ? webDarkTheme : webLightTheme} style={{ height: "100%" }}>
        <div className="workspace-shell">
            <header className="workspace-header">
                <div className="workspace-brand">
                    <img src="./icon/module.svg" alt="" className="workspace-brand-icon" />
                    <div>
                        <div className="workspace-brand-title">Dataverse PowerShell Scripting Workspace</div>
                        <div className="workspace-brand-subtitle">Rnwood.Dataverse.Data.PowerShell</div>
                    </div>
                </div>

                <div className="workspace-header-actions">
                    <Tooltip content={connectionLabel} relationship="label">
                        <Badge
                            appearance="tint"
                            size="small"
                            color={connected ? "success" : connection?.state === "error" ? "danger" : "subtle"}
                            icon={<PlugConnectedRegular />}
                        >
                            {connectionLabel}
                        </Badge>
                    </Tooltip>
                    <Tooltip content={`Completion: ${completionState}`} relationship="label">
                        <Badge
                            appearance="tint"
                            size="small"
                            color={completionState === "ready" ? "success" : completionState === "error" ? "danger" : "warning"}
                            icon={completionState === "ready" ? <CheckmarkCircleRegular /> : <CircleRegular />}
                        >
                            {completionState}
                        </Badge>
                    </Tooltip>
                    <Button
                        appearance="primary"
                        size="small"
                        icon={<PlugConnectedRegular />}
                        onClick={() => void connect()}
                        disabled={connectBusy}
                    >
                        {connected ? "Reconnect" : "Connect"}
                    </Button>
                    <Button appearance="subtle" size="small" icon={<AppsRegular />} onClick={() => setGalleryOpen(true)}>
                        Script gallery
                    </Button>
                </div>
            </header>

            {notice ? (
                <div className="workspace-notice">
                    <span>{notice}</span>
                    <Button appearance="subtle" size="small" icon={<DismissRegular />} aria-label="Dismiss" onClick={() => setNotice(null)} />
                </div>
            ) : null}

            <div
                ref={workspaceRef}
                className="workspace-body"
                style={{ gridTemplateColumns: `${leftWidth}% 6px minmax(280px, 1fr)` }}
            >
                <div
                    ref={leftRef}
                    className="workspace-left"
                    style={{ gridTemplateRows: `${editorHeight}% 6px minmax(120px, 1fr)` }}
                >
                    <section className="editor-pane" aria-label="Script editor">
                        <div className="pane-toolbar">
                            <div className="tab-strip">
                                {scripts.map((tab) => (
                                    <button
                                        type="button"
                                        key={tab.id}
                                        className={`tab ${activeScriptTab?.id === tab.id ? "active" : ""}`}
                                        onClick={() => setActiveScript(tab.id)}
                                        title={tab.path ?? tab.title}
                                    >
                                        <span>{tab.title}</span>
                                        <span
                                            className="tab-close"
                                            role="button"
                                            tabIndex={0}
                                            aria-label={`Close ${tab.title}`}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                closeScript(tab.id);
                                            }}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter" || event.key === " ") {
                                                    event.stopPropagation();
                                                    closeScript(tab.id);
                                                }
                                            }}
                                        >
                                            ×
                                        </span>
                                    </button>
                                ))}
                                <button type="button" className="tab-add" onClick={addScript} aria-label="New script">
                                    +
                                </button>
                            </div>
                            <div className="pane-toolbar-actions">
                                <Button appearance="subtle" size="small" icon={<FolderOpenRegular />} onClick={openScript}>
                                    Open
                                </Button>
                                <Button appearance="subtle" size="small" icon={<SaveRegular />} onClick={saveScript}>
                                    Save
                                </Button>
                                <Dropdown
                                    size="small"
                                    title="PowerShell ConfirmPreference used when this script runs"
                                    aria-label="Confirmation level for script runs"
                                    value={confirmLabel}
                                    selectedOptions={[confirmValue]}
                                    onOptionSelect={(_event: unknown, data: { optionValue?: string }) => {
                                        if (data.optionValue) {
                                            setConfirmPreference(data.optionValue as ConfirmPreference);
                                        }
                                    }}
                                    style={{ minWidth: 210 }}
                                >
                                    <Option value="None">Confirm: None</Option>
                                    <Option value="Low">Confirm: Low</Option>
                                    <Option value="Medium">Confirm: Medium (default)</Option>
                                    <Option value="High">Confirm: High (PowerShell default)</Option>
                                </Dropdown>
                                <Button appearance="primary" size="small" icon={<PlayRegular />} onClick={() => void runScript()}>
                                    Run
                                </Button>
                            </div>
                        </div>
                        <EditorPane
                            tabs={scripts}
                            activeId={activeScriptTab?.id ?? ""}
                            theme={theme}
                            onChange={updateScript}
                            onCompletionStatus={(state, message) => {
                                setCompletionState(state === "ready" ? "ready" : "error");
                                setCompletionError(message ?? null);
                            }}
                            onContextChange={updateHelpFromEditor}
                        />
                    </section>

                    <div
                        className="splitter horizontal"
                        role="separator"
                        aria-orientation="horizontal"
                        aria-label="Resize editor and console"
                        onPointerDown={beginHorizontalDrag}
                    />

                    <section className="console-pane" aria-label="PowerShell console">
                        <div className="pane-toolbar">
                            <div className="tab-strip">
                                {terminals.map((terminal) => {
                                    const label =
                                        terminal.connectionName &&
                                        status?.connectionName &&
                                        terminal.connectionName !== status.connectionName
                                            ? `${terminal.title} (${terminal.connectionName})`
                                            : terminal.title;
                                    return (
                                    <button
                                        type="button"
                                        key={terminal.id}
                                        className={`tab ${activeTerminal === terminal.id ? "active" : ""}`}
                                        onClick={() => setActiveTerminal(terminal.id)}
                                        title={terminal.connectionUrl ? `${label} — ${terminal.connectionUrl}` : label}
                                    >
                                        <span>{label}</span>
                                        <span
                                            className="tab-close"
                                            role="button"
                                            tabIndex={0}
                                            aria-label={`Close ${label}`}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                closeTerminal(terminal.id);
                                            }}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter" || event.key === " ") {
                                                    event.stopPropagation();
                                                    closeTerminal(terminal.id);
                                                }
                                            }}
                                        >
                                            ×
                                        </span>
                                    </button>
                                    );
                                })}
                                <button type="button" className="tab-add" onClick={addTerminal} aria-label="New console">
                                    +
                                </button>
                            </div>
                            <div className="pane-toolbar-actions">
                                <span className={`session-state ${activeTerminal && readyTerminals.has(activeTerminal) ? "ready" : ""}`}>
                                    {activeTerminal && readyTerminals.has(activeTerminal) ? "session ready" : "starting session"}
                                </span>
                                <Button appearance="subtle" size="small" icon={<BroomRegular />} onClick={clearTerminal}>
                                    Clear
                                </Button>
                            </div>
                        </div>
                        <div className="terminal-stack">
                            {terminals.map((terminal) => (
                                <div key={terminal.id} className={`terminal-wrap ${activeTerminal === terminal.id ? "active" : ""}`}>
                                    <TerminalPane
                                        id={terminal.id}
                                        title={terminal.title}
                                        token={api.token}
                                        active={activeTerminal === terminal.id}
                                        theme={theme}
                                        onReady={(id) =>
                                            setReadyTerminals((current) => {
                                                const next = new Set(current);
                                                next.add(id);
                                                return next;
                                            })
                                        }
                                        onExit={(id) => {
                                            setReadyTerminals((current) => {
                                                const next = new Set(current);
                                                next.delete(id);
                                                return next;
                                            });
                                            setTerminals((current) => {
                                                const remaining = current.filter((candidate) => candidate.id !== id);
                                                if (remaining.length > 0) {
                                                    if (activeTerminal === id) {
                                                        setActiveTerminal(remaining[0].id);
                                                    }
                                                    return remaining;
                                                }
                                                const replacement = {
                                                    id: newId(),
                                                    title: `PowerShell ${terminalCounter.current++}`,
                                                };
                                                setActiveTerminal(replacement.id);
                                                return [replacement];
                                            });
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                    </section>
                </div>

                <div
                    className="splitter vertical"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize workspace and help"
                    onPointerDown={beginVerticalDrag}
                />

                <HelpPane
                    commands={commands}
                    selected={helpSelected}
                    detail={helpDetail}
                    loading={helpLoading}
                    error={helpError ?? completionError}
                    completionState={completionState}
                    highlightParameter={helpParameter}
                    autoHelp={autoHelp}
                    onAutoHelpChange={changeAutoHelp}
                    onSelect={(name) => {
                        setHelpParameter(null);
                        setHelpSelected(name);
                    }}
                />
            </div>

            {galleryOpen ? <GalleryPane onClose={() => setGalleryOpen(false)} onLoadScript={loadGalleryScript} /> : null}
        </div>
        </FluentProvider>
    );
}






