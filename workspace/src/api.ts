export interface ConnectionStatus {
    state: "ready" | "connecting" | "connected" | "error" | string;
    name?: string;
    uniqueName?: string;
    organizationId?: string;
    environmentId?: string;
    userId?: string;
    url?: string;
    error?: string;
    at?: string;
}

export interface TerminalInfo {
    id: string;
    title: string;
    pid?: number;
    startedAt?: string;
}

export interface WorkspaceStatus {
    state: string;
    url: string;
    port: number;
    pid: number;
    connectionUrl: string;
    connectionName: string;
    connection: ConnectionStatus | null;
    workspaceDirectory: string;
    handshakePath: string;
    completion: {
        state: string;
        error?: string | null;
        moduleVersion?: string | null;
    };
    terminals: TerminalInfo[];
    startedAt: string;
}

export interface ScriptTab {
    id: string;
    title: string;
    content: string;
    path?: string;
}

export interface CompletionItem {
    completionText: string;
    listItemText: string;
    toolTip?: string;
    resultType?: string;
}

export interface HelpCommand {
    name: string;
    type: string;
}

export interface HelpParameter {
    name: string;
    type?: string;
    description?: string;
    required?: boolean;
    position?: string;
    defaultValue?: string;
}

export interface HelpExample {
    title?: string;
    code?: string;
    remarks?: string;
}

export interface HelpDetail {
    name: string;
    synopsis?: string;
    syntax?: string;
    description?: string;
    parameters?: HelpParameter[];
    examples?: HelpExample[];
}

const token = new URLSearchParams(window.location.search).get("token") ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set("X-Workspace-Token", token);
    if (init?.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
    }

    const response = await fetch(path, { ...init, headers });
    if (!response.ok) {
        let message = `${response.status} ${response.statusText}`;
        try {
            const payload = (await response.json()) as { error?: string };
            if (payload.error) {
                message = payload.error;
            }
        } catch {
            // Keep the status text.
        }
        throw new Error(message);
    }

    if (response.status === 204) {
        return undefined as T;
    }

    return (await response.json()) as T;
}

export const api = {
    token,
    status: () => request<WorkspaceStatus>("/api/status"),
    complete: (script: string, cursor: number) =>
        request<{ items: CompletionItem[] }>("/api/completion", {
            method: "POST",
            body: JSON.stringify({ script, cursor }),
        }),
    commands: () => request<{ items: HelpCommand[] }>("/api/help/commands"),
    help: (name: string) => request<HelpDetail>(`/api/help/command?name=${encodeURIComponent(name)}`),
    scripts: () => request<ScriptTab[]>("/api/scripts"),
    saveScripts: (tabs: ScriptTab[]) =>
        request<{ ok: boolean }>("/api/scripts", {
            method: "PUT",
            body: JSON.stringify(tabs),
        }),
    runScript: (sessionId: string, script: string) =>
        request<{ ok: boolean; path: string }>(`/api/sessions/${sessionId}/run`, {
            method: "POST",
            body: JSON.stringify({ script, sendBlock: true }),
        }),
    sendCommand: (sessionId: string, command: string) =>
        request<{ ok: boolean }>(`/api/sessions/${sessionId}/command`, {
            method: "POST",
            body: JSON.stringify({ command }),
        }),
};

export function notifyParent(message: Record<string, unknown>): void {
    if (window.parent !== window) {
        window.parent.postMessage({ source: "rnwood-workspace", ...message }, "*");
    }
}

export function openExternal(url: string): void {
    notifyParent({ type: "open-url", url });
}


