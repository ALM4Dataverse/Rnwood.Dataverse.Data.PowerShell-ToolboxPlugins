import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openExternal } from "../api";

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

    return <div ref={hostRef} className={`terminal-host ${active ? "active" : ""}`} aria-hidden={!active} />;
}
