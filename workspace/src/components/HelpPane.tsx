import { useEffect, useMemo, useRef, useState } from "react";
import { Switch } from "@fluentui/react-components";
import { openExternal, type HelpCommand, type HelpDetail } from "../api";

interface Props {
    commands: HelpCommand[];
    selected: string | null;
    detail: HelpDetail | null;
    loading: boolean;
    error: string | null;
    completionState: string;
    highlightParameter?: string | null;
    autoHelp: boolean;
    onAutoHelpChange: (value: boolean) => void;
    onSelect: (name: string) => void;
}

export function HelpPane({
    commands,
    selected,
    detail,
    loading,
    error,
    completionState,
    highlightParameter,
    autoHelp,
    onAutoHelpChange,
    onSelect,
}: Props) {
    const [filter, setFilter] = useState("");
    const [showGettingStarted, setShowGettingStarted] = useState(false);
    const detailRef = useRef<HTMLDivElement>(null);
    const parameterRefs = useRef<Map<string, HTMLDivElement>>(new Map());

    useEffect(() => {
        if (selected) {
            setShowGettingStarted(false);
        }
    }, [selected]);

    useEffect(() => {
        if (detailRef.current) {
            detailRef.current.scrollTo({ top: 0 });
        }
    }, [detail?.name]);

    useEffect(() => {
        if (!highlightParameter) {
            return;
        }
        const element = parameterRefs.current.get(highlightParameter.toLowerCase());
        if (!element) {
            return;
        }
        const timer = window.setTimeout(() => {
            element.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }, 50);
        return () => window.clearTimeout(timer);
    }, [highlightParameter, detail]);

    const filtered = useMemo(() => {
        const value = filter.trim().toLowerCase();
        if (!value) {
            return commands;
        }
        return commands.filter((command) => command.name.toLowerCase().includes(value));
    }, [commands, filter]);

    return (
        <section className="help-pane" aria-label="Help">
            <div className="pane-toolbar">
                <div className="pane-toolbar-title">Help</div>
                <Switch
                    className="help-auto-switch"
                    checked={autoHelp}
                    onChange={(_event, data) => onAutoHelpChange(data.checked)}
                    label="Follow cursor"
                />
                <button
                    type="button"
                    className="button subtle small-button"
                    onClick={() => {
                        setShowGettingStarted(true);
                        setFilter("");
                    }}
                >
                    Getting started
                </button>
            </div>

            {showGettingStarted ? (
                <div className="help-detail">
                    <h2>Getting started</h2>
                    <p>
                        This workspace runs PowerShell 7 with the <strong>Rnwood.Dataverse.Data.PowerShell</strong> module
                        pre-loaded. Use the Connect button to sign in to the Dataverse environment selected in Power
                        Platform ToolBox.
                    </p>
                    <h3>Editor</h3>
                    <p>
                        Write a script, then press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> or click <strong>Run</strong> to
                        execute it in the active console. Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> for command and parameter
                        completion.
                    </p>
                    <h3>Console</h3>
                    <ul>
                        <li><kbd>Ctrl</kbd>+<kbd>C</kbd> cancels the current command.</li>
                        <li><kbd>Tab</kbd> completes inline.</li>
                        <li><kbd>Ctrl</kbd>+<kbd>R</kbd> searches command history.</li>
                    </ul>
                    <h3>Useful commands</h3>
                    <pre>{`Connect-DataverseWorkspace
Get-DataverseRecord -TableName account -Top 10
Get-DataverseConnection | Select-Object ConnectedOrgFriendlyName, ConnectedOrgUriActual`}</pre>
                    <div className="help-links">
                        <button
                            type="button"
                            className="link-button"
                            onClick={() => openExternal("https://github.com/rnwood/Rnwood.Dataverse.Data.PowerShell")}
                        >
                            Module documentation
                        </button>
                        <button
                            type="button"
                            className="link-button"
                            onClick={() => openExternal("https://learn.microsoft.com/powershell/scripting/learn/ps101/00-introduction")}
                        >
                            PowerShell 101
                        </button>
                    </div>
                    <button type="button" className="button subtle" onClick={() => setShowGettingStarted(false)}>
                        Back to command help
                    </button>
                </div>
            ) : (
                <>
                    <div className="help-search">
                        <input
                            type="search"
                            placeholder="Filter module commands"
                            value={filter}
                            onChange={(event) => setFilter(event.target.value)}
                            aria-label="Filter module commands"
                        />
                    </div>
                    <div className="help-body">
                        <div className="help-command-list" role="listbox" aria-label="Module commands">
                            {completionState !== "ready" ? (
                                <p className="muted small help-empty">
                                    {completionState === "error"
                                        ? "Command help could not be loaded."
                                        : "Loading module commands…"}
                                </p>
                            ) : filtered.length === 0 ? (
                                <p className="muted small help-empty">No commands match the filter.</p>
                            ) : (
                                filtered.map((command) => (
                                    <button
                                        type="button"
                                        key={command.name}
                                        className={`help-command ${selected === command.name ? "selected" : ""}`}
                                        onClick={() => onSelect(command.name)}
                                        role="option"
                                        aria-selected={selected === command.name}
                                    >
                                        <span>{command.name}</span>
                                    </button>
                                ))
                            )}
                        </div>
                        <div className="help-detail" ref={detailRef}>
                            {loading ? (
                                <p className="muted">Loading help…</p>
                            ) : error ? (
                                <p className="notice danger">{error}</p>
                            ) : detail ? (
                                <>
                                    <h2>{detail.name}</h2>
                                    {detail.synopsis ? <p className="help-synopsis">{detail.synopsis}</p> : null}
                                    {detail.syntax ? (
                                        <>
                                            <h3>Syntax</h3>
                                            <pre>{detail.syntax}</pre>
                                        </>
                                    ) : null}
                                    {detail.description ? (
                                        <>
                                            <h3>Description</h3>
                                            <p className="help-description">{detail.description}</p>
                                        </>
                                    ) : null}
                                    {detail.parameters && detail.parameters.length > 0 ? (
                                        <>
                                            <h3>Parameters</h3>
                                            <div className="help-parameters">
                                                {detail.parameters.map((parameter) => (
                                                    <div
                                                        className={`help-parameter ${
                                                            highlightParameter &&
                                                            highlightParameter.toLowerCase() === parameter.name.toLowerCase()
                                                                ? "highlight"
                                                                : ""
                                                        }`}
                                                        key={parameter.name}
                                                        ref={(element) => {
                                                            if (element) {
                                                                parameterRefs.current.set(parameter.name.toLowerCase(), element);
                                                            } else {
                                                                parameterRefs.current.delete(parameter.name.toLowerCase());
                                                            }
                                                        }}
                                                    >
                                                        <div className="help-parameter-name">
                                                            -{parameter.name}
                                                            {parameter.required ? <span className="required">required</span> : null}
                                                        </div>
                                                        <div className="help-parameter-type">{parameter.type}</div>
                                                        <div className="help-parameter-description">{parameter.description}</div>
                                                    </div>
                                                ))}
                                            </div>
                                        </>
                                    ) : null}
                                    {detail.examples && detail.examples.length > 0 ? (
                                        <>
                                            <h3>Examples</h3>
                                            {detail.examples.map((example, index) => (
                                                <div className="help-example" key={`${example.title ?? "example"}-${index}`}>
                                                    {example.title ? <h4>{example.title}</h4> : null}
                                                    <pre>{example.code}</pre>
                                                    {example.remarks ? <p>{example.remarks}</p> : null}
                                                </div>
                                            ))}
                                        </>
                                    ) : null}
                                </>
                            ) : (
                                <div className="help-welcome">
                                    <h2>Command help</h2>
                                    <p className="muted">
                                        Select a command to see its syntax, parameters and examples. Completion uses the same live
                                        module metadata as the console.
                                    </p>
                                    <button
                                        type="button"
                                        className="link-button"
                                        onClick={() => openExternal("https://github.com/rnwood/Rnwood.Dataverse.Data.PowerShell")}
                                    >
                                        Open the module documentation
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </>
            )}
        </section>
    );
}
