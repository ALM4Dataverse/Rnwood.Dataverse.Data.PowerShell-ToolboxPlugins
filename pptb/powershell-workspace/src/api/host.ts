export interface HostConnection {
    id: string;
    name: string;
    url: string;
    environment?: string;
}

export interface HostNotification {
    title: string;
    body: string;
    type?: "info" | "success" | "warning" | "error";
    duration?: number;
}

export interface HostWorkerSession {
    ready: Promise<void>;
    request<T = unknown>(method: string, params?: unknown): Promise<T>;
    notify(method: string, params?: unknown): Promise<void>;
    stop(): Promise<void>;
    dispose(): Promise<void>;
}

export interface Host {
    kind: "desktop" | "vscode" | "browser";
    isAvailable: boolean;
    isDesktop: boolean;
    getTheme(): Promise<"light" | "dark">;
    getConnections(): Promise<HostConnection[]>;
    getActiveConnection(): Promise<HostConnection | null>;
    getAccessToken(connectionId: string): Promise<string | null>;
    supportsAccessToken(): boolean;
    onConnectionsChanged(handler: () => void): () => void;
    connectWorker(): Promise<HostWorkerSession>;
    openExternal(url: string): Promise<void>;
    copyText(text: string): Promise<void>;
    notify(options: HostNotification): Promise<void>;
    guardClose(): Promise<void>;
    releaseClose(): Promise<void>;
    getSetting<T>(key: string): Promise<T | undefined>;
    setSetting(key: string, value: unknown): Promise<void>;
}

type ToolboxWindow = Window & { toolboxAPI?: ToolBoxAPI.API };

function detectKind(): "desktop" | "vscode" | "browser" {
    const hasVsCodeApi = typeof (window as unknown as { acquireVsCodeApi?: unknown }).acquireVsCodeApi === "function";
    if (hasVsCodeApi || window.location.protocol === "vscode-webview:") {
        return "vscode";
    }
    if (typeof window.toolboxAPI !== "undefined") {
        return "desktop";
    }
    return "browser";
}

function requireApi(): ToolBoxAPI.API {
    const api = (window as ToolboxWindow).toolboxAPI;
    if (!api) {
        throw new Error("Power Platform ToolBox is not available in this window.");
    }
    return api;
}

interface HostBatchRequest {
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    url: string;
    headers?: Record<string, string>;
    body?: string;
    contentId?: string;
    changesetId?: string;
}

interface HostBatchParams {
    target?: DataverseAPI.ConnectionTarget;
    requests?: HostBatchRequest[];
    continueOnError?: boolean;
    headers?: Record<string, string>;
}

export async function executeBatchInHost(params: HostBatchParams): Promise<unknown[]> {
    const requests = (params.requests ?? []).map((request) => ({
        method: request.method,
        url: request.url,
        headers: request.headers ?? undefined,
        body: request.body,
        contentId: request.contentId,
        changesetId: request.changesetId,
    }));

    const headers = { ...(params.headers ?? {}) };
    if (params.continueOnError && requests.length > 1) {
        const preferKey = Object.keys(headers).find((key) => key.toLowerCase() === "prefer") ?? "Prefer";
        headers[preferKey] = headers[preferKey] ? `${headers[preferKey]},odata.continue-on-error` : "odata.continue-on-error";
    }

    try {
        const results = await window.dataverseAPI.executeBatch(requests, params.target ?? "primary", headers);
        // The worker bridge rejects objects with explicit undefined properties, so only
        // include optional fields when they have a value. A 204 response has no body.
        return results.map((result) => {
            const mapped: Record<string, unknown> = {
                status: result.status,
                headers: result.headers ?? {},
                batchHeaders: result.batchHeaders ?? {},
            };
            if (result.contentId !== undefined) {
                mapped.contentId = result.contentId;
            }
            if (result.statusText !== undefined) {
                mapped.statusText = result.statusText;
            }
            if (result.body !== undefined) {
                mapped.body = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
            }
            return mapped;
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return requests.map((request) => {
            const mapped: Record<string, unknown> = {
                status: 500,
                statusText: "Internal Server Error",
                headers: {},
                batchHeaders: {},
                body: JSON.stringify({ error: { code: "", message } }),
            };
            if (request.contentId !== undefined) {
                mapped.contentId = request.contentId;
            }
            return mapped;
        });
    }
}

export function createHost(): Host {
    const kind = detectKind();
    const isAvailable = typeof window.toolboxAPI !== "undefined";

    return {
        kind,
        isAvailable,
        isDesktop: kind === "desktop",
        async getTheme() {
            if (!isAvailable) {
                return "light";
            }
            try {
                return await requireApi().utils.getCurrentTheme();
            } catch {
                return "light";
            }
        },
        async getConnections() {
            if (!isAvailable) {
                return [];
            }
            const connections = await requireApi().connections.getConnections();
            return connections
                .filter((connection): connection is ToolBoxAPI.Connection => connection !== null)
                .map((connection) => ({
                    id: connection.id,
                    name: connection.name,
                    url: connection.url,
                    environment: connection.environment,
                }));
        },
        async getActiveConnection() {
            if (!isAvailable) {
                return null;
            }
            const connection = await requireApi().connections.getActiveConnection();
            return connection
                ? {
                      id: connection.id,
                      name: connection.name,
                      url: connection.url,
                      environment: connection.environment,
                  }
                : null;
        },
        // Reusing the host's MSAL access token is the only clean bridge for the native
        // worker. Proxying every Dataverse operation back through PPTB would serialize the
        // worker (it can run calls in parallel) and mapping every SDK type to the host's
        // REST API would be incomplete; the PowerShell module covers the full SDK and REST
        // surface.
        async getAccessToken(_connectionId: string) {
            if (!isAvailable) {
                return null;
            }
            const connections = requireApi().connections as ToolBoxAPI.ConnectionsAPI & {
                getAccessToken?: (target?: "primary" | "secondary" | number) => Promise<string | null>;
            };
            if (typeof connections.getAccessToken !== "function") {
                return null;
            }
            try {
                return await connections.getAccessToken("primary");
            } catch {
                return null;
            }
        },
        supportsAccessToken() {
            if (!isAvailable) {
                return false;
            }
            const connections = requireApi().connections as ToolBoxAPI.ConnectionsAPI & {
                getAccessToken?: (target?: "primary" | "secondary" | number) => Promise<string | null>;
            };
            return typeof connections.getAccessToken === "function";
        },
        onConnectionsChanged(handler) {
            if (!isAvailable) {
                return () => undefined;
            }
            const api = requireApi();
            const listener = (_event: unknown, payload: ToolBoxAPI.ToolBoxEventPayload) => {
                if (
                    payload?.event === "connection:updated" ||
                    payload?.event === "connection:created" ||
                    payload?.event === "connection:deleted"
                ) {
                    handler();
                }
            };
            api.events.on(listener);
            return () => api.events.off(listener);
        },
        async connectWorker() {
            const session = await requireApi().workers.connect("workspace", {
                requests: {
                    "dataverse/executeBatch": async (params: unknown) => executeBatchInHost(params as HostBatchParams),
                },
            });
            await session.ready;
            return session;
        },
        async openExternal(url: string) {
            const parsed = new URL(url);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                throw new Error("Only http and https links can be opened.");
            }
            try {
                await requireApi().utils.openInConnectionBrowser(url);
            } catch {
                window.open(url, "_blank", "noopener,noreferrer");
            }
        },
        async copyText(text: string) {
            await requireApi().utils.copyToClipboard(text);
        },
        async notify(options: HostNotification) {
            if (!isAvailable) {
                return;
            }
            await requireApi().utils.showNotification(options);
        },
        async guardClose() {
            if (!isAvailable) {
                return;
            }
            await requireApi().preventClose();
        },
        async releaseClose() {
            if (!isAvailable) {
                return;
            }
            await requireApi().releasePreventClose();
        },
        async getSetting<T>(key: string) {
            if (!isAvailable) {
                return undefined;
            }
            try {
                return (await requireApi().settings.get(key)) as T | undefined;
            } catch {
                return undefined;
            }
        },
        async setSetting(key: string, value: unknown) {
            if (!isAvailable) {
                return;
            }
            await requireApi().settings.set(key, value);
        },
    };
}
