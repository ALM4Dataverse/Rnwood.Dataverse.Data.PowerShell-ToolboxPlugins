import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { api, openExternal, type CompletionItem } from "../api";

interface TerminalCompletion {
    items: CompletionItem[];
    left: number;
    top: number;
    backspaces: number;
    selected: number;
}

interface Props {
    id: string;
    title: string;
    token: string;
    active: boolean;
    theme: "light" | "dark";
    onReady: (id: string) => void;
    onExit: (id: string) => void;
}

function terminalTheme(theme: "light" | "dark") {
    if (theme === "dark") {
        return {
            background: "#1f1f1f",
            foreground: "#f3f2f1",
            cursor: "#f3f2f1",
            selectionBackground: "#264f78",
            black: "#000000",
            red: "#f1707b",
            green: "#6ccb5f",
            yellow: "#fce100",
            blue: "#479ef5",
            magenta: "#c586c0",
            cyan: "#4ec9b0",
            white: "#f3f2f1",
            brightBlack: "#666666",
            brightRed: "#ff8b8b",
            brightGreen: "#8ce68c",
            brightYellow: "#fff176",
            brightBlue: "#62abf5",
            brightMagenta: "#d7a6e0",
            brightCyan: "#73e0c8",
            brightWhite: "#ffffff",
        };
    }
    return {
        background: "#ffffff",
        foreground: "#242424",
        cursor: "#242424",
        selectionBackground: "#add6ff",
        black: "#242424",
        red: "#c50f1f",
        green: "#107c10",
        yellow: "#9a6700",
        blue: "#0f6cbd",
        magenta: "#881798",
        cyan: "#038387",
        white: "#f3f2f1",
        brightBlack: "#616161",
        brightRed: "#dc626d",
        brightGreen: "#1a7f1a",
        brightYellow: "#bf8803",
        brightBlue: "#115ea3",
        brightMagenta: "#a125b3",
        brightCyan: "#0b6a6f",
        brightWhite: "#ffffff",
    };
}

export function TerminalPane({ id, title, token, active, theme, onReady, onExit }: Props) {
    const hostRef = useRef<HTMLDivElement>(null);
    const terminalRef = useRef<Terminal | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const socketRef = useRef<WebSocket | null>(null);
    const [completion, setCompletion] = useState<TerminalCompletion | null>(null);
    const completionRef = useRef<TerminalCompletion | null>(null);
    completionRef.current = completion;

    const insertCompletion = (item: CompletionItem) => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
            return;
        }
        const backspaces = completionRef.current?.backspaces ?? 0;
        const encoder = new TextEncoder();
        socket.send(encoder.encode(`${"\x7f".repeat(backspaces)}${item.completionText}`));
        setCompletion(null);
    };

    useEffect(() => {
        const host = hostRef.current;
        if (!host) {
            return;
        }

        const terminal = new Terminal({
            fontFamily: '"Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
            fontSize: 13,
            lineHeight: 1.25,
            cursorBlink: true,
            allowProposedApi: true,
            scrollback: 10000,
            theme: terminalTheme(theme),
            convertEol: false,
        });
        const fit = new FitAddon();
        terminal.loadAddon(fit);
        terminal.loadAddon(
            new WebLinksAddon((event, uri) => {
                event.preventDefault();
                openExternal(uri);
            }),
        );
        terminal.open(host);
        terminalRef.current = terminal;
        fitRef.current = fit;
        // Fit before the shell starts so PowerShell receives its final size in the initial
        // request. Starting at the default 80x24 and resizing afterwards makes PSReadLine
        // redraw the prompt on a new bottom row, leaving a stale prompt behind.
        try {
            fit.fit();
        } catch {
            // The pane may not be visible yet.
        }

        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const query = new URLSearchParams({
            token,
            title,
            cols: String(Math.max(20, terminal.cols)),
            rows: String(Math.max(5, terminal.rows)),
        });
        const socket = new WebSocket(`${protocol}//${window.location.host}/ws/terminal/${encodeURIComponent(id)}?${query.toString()}`);
        socket.binaryType = "arraybuffer";
        socketRef.current = socket;
        const encoder = new TextEncoder();

        socket.onopen = () => {
            onReady(id);
            requestAnimationFrame(() => {
                fit.fit();
                terminal.focus();
            });
        };

        socket.onmessage = (event) => {
            if (typeof event.data === "string") {
                try {
                    const message = JSON.parse(event.data) as { type?: string; code?: number };
                    if (message.type === "exit") {
                        terminal.writeln(`\r\n\x1b[90m[process exited${typeof message.code === "number" ? ` (${message.code})` : ""}]\x1b[0m`);
                        onExit(id);
                    }
                } catch {
                    terminal.write(event.data);
                }
                return;
            }

            if (event.data instanceof ArrayBuffer) {
                terminal.write(new Uint8Array(event.data));
            }
        };

        socket.onclose = () => {
            onExit(id);
        };

        socket.onerror = () => {
            terminal.writeln("\r\n\x1b[31m[workspace connection failed]\x1b[0m");
        };

        terminal.onData((data) => {
            const current = completionRef.current;
            if (current) {
                if (data === "\x1b") {
                    setCompletion(null);
                    return;
                }
                if (data === "\x1b[B" || data === "\x1b[A") {
                    const items = current.items;
                    if (items.length > 0) {
                        const delta = data === "\x1b[B" ? 1 : -1;
                        const selected = (current.selected + delta + items.length) % items.length;
                        setCompletion({ ...current, selected });
                    }
                    return;
                }
                if (data === "\r") {
                    if (current.items.length > 0) {
                        insertCompletion(current.items[current.selected]);
                    } else {
                        setCompletion(null);
                    }
                    return;
                }
                if (data !== "\x00") {
                    setCompletion(null);
                }
            }

            if (data === "\x00") {
                const buffer = terminal.buffer.active;
                const line = buffer.getLine(buffer.cursorY + buffer.baseY)?.translateToString(true) ?? "";
                const cursor = Math.min(buffer.cursorX, line.length);
                // The terminal buffer contains the prompt on the same line. Completion must see
                // only the typed command, otherwise PowerShell parses the prompt as a command.
                const promptEnd = line.lastIndexOf(">");
                const commandStart = promptEnd >= 0 ? promptEnd + 1 : 0;
                const commandLine = line.slice(commandStart).replace(/^\s+/, "");
                const commandCursor = Math.max(0, Math.min(cursor - commandStart - (line.slice(commandStart).length - commandLine.length), commandLine.length));
                const prefix = commandLine.slice(0, commandCursor);
                const match = /([\w-]*)$/.exec(prefix);
                const word = match?.[1] ?? "";
                const fallbackBackspaces = Math.min(commandCursor, word.length);
                const screen = host.querySelector(".xterm-screen") as HTMLElement | null;
                const hostRect = host.getBoundingClientRect();
                const screenRect = screen?.getBoundingClientRect() ?? hostRect;
                const cellWidth = screenRect.width / Math.max(1, terminal.cols);
                const cellHeight = screenRect.height / Math.max(1, terminal.rows);
                const left = Math.min(
                    Math.max(4, screenRect.left - hostRect.left + buffer.cursorX * cellWidth),
                    Math.max(4, hostRect.width - 360),
                );
                const top = screenRect.top - hostRect.top + (buffer.cursorY + 1) * cellHeight;
                void api.complete(commandLine, commandCursor).then((result) => {
                    // Replace the same span PowerShell would replace, so parameter
                    // names keep their leading '-' and quoted values keep their quote.
                    const backspaces =
                        typeof result.replacementIndex === "number" && result.replacementIndex >= 0 && result.replacementIndex <= commandCursor
                            ? commandCursor - result.replacementIndex
                            : fallbackBackspaces;
                    setCompletion({
                        items: result.items.slice(0, 20),
                        left,
                        top,
                        backspaces,
                        selected: 0,
                    });
                }).catch(() => {
                    setCompletion({ items: [], left, top, backspaces: fallbackBackspaces, selected: 0 });
                });
                return;
            }

            if (socket.readyState === WebSocket.OPEN) {
                socket.send(encoder.encode(data));
            }
        });

        const resizeObserver = new ResizeObserver(() => {
            if (!host.isConnected) {
                return;
            }
            try {
                fit.fit();
                if (socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: "resize", cols: terminal.cols, rows: terminal.rows }));
                }
            } catch {
                // The terminal may be hidden during a tab change.
            }
        });
        resizeObserver.observe(host);

        return () => {
            resizeObserver.disconnect();
            try {
                socket.close();
            } catch {
                // Ignore.
            }
            terminal.dispose();
            terminalRef.current = null;
            fitRef.current = null;
            socketRef.current = null;
        };
        // The terminal identity is stable for the lifetime of the tab.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    useEffect(() => {
        if (!active) {
            return;
        }
        const terminal = terminalRef.current;
        const fit = fitRef.current;
        if (!terminal || !fit) {
            return;
        }
        requestAnimationFrame(() => {
            try {
                fit.fit();
                terminal.focus();
            } catch {
                // Hidden panes can fail to fit until they are visible.
            }
        });
    }, [active]);

    useEffect(() => {
        const terminal = terminalRef.current;
        if (terminal) {
            terminal.options.theme = terminalTheme(theme);
        }
    }, [theme]);

    return (
        <div ref={hostRef} className={`terminal-host ${active ? "active" : ""}`} aria-hidden={!active}>
            {completion ? (
                <div className="terminal-completion" style={{ left: completion.left, top: completion.top }}>
                    {completion.items.length === 0 ? (
                        <div className="terminal-completion-empty">No suggestions</div>
                    ) : (
                        completion.items.map((item, index) => (
                            <button
                                key={`${item.completionText}-${index}`}
                                type="button"
                                className={`terminal-completion-item ${index === completion.selected ? "selected" : ""}`}
                                onMouseDown={(event) => {
                                    event.preventDefault();
                                    insertCompletion(item);
                                }}
                            >
                                <span>{item.listItemText || item.completionText}</span>
                                {item.resultType ? <small>{item.resultType}</small> : null}
                            </button>
                        ))
                    )}
                </div>
            ) : null}
        </div>
    );
}
