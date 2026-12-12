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
    connectionName?: string;
    connectionUrl?: string;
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
    tokenProvided?: boolean;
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

export type ConfirmPreference = "None" | "Low" | "Medium" | "High";

export interface ScriptTab {
    id: string;
    title: string;
    content: string;
    path?: string;
    confirmPreference?: ConfirmPreference;
}

export interface CompletionItem {
    completionText: string;
    listItemText: string;
    toolTip?: string;
    resultType?: string;
}

export interface CompletionResult {
    items: CompletionItem[];
    replacementIndex?: number;
    replacementLength?: number;
}

export interface EditorHelpContext {
    command?: string | null;
    parameter?: string | null;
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

export interface GalleryComment {
    id: string;
    body: string;
    author: string;
    createdAt: string;
    replies?: GalleryComment[];
}

export interface GalleryItem {
    id: string;
    number: number;
    title: string;
    body: string;
    author: string;
    createdAt: string;
    updatedAt: string;
    upvoteCount: number;
    commentCount: number;
    tags: string[];
    comments?: GalleryComment[];
    isClosed: boolean;
    thumbsUpCount: number;
    thumbsDownCount: number;
    totalReactionCount: number;
}

export interface GalleryAuthState {
    authenticated: boolean;
    username?: string | null;
}

export interface GallerySave {
    title: string;
    description: string;
    script: string;
    tags: string[];
}

export const api = {
    token,
    status: () => request<WorkspaceStatus>("/api/status"),
    complete: (script: string, cursor: number) =>
        request<CompletionResult>("/api/completion", {
            method: "POST",
            body: JSON.stringify({ script, cursor }),
        }),
    commands: () => request<{ items: HelpCommand[] }>("/api/help/commands"),
    help: (name: string) => request<HelpDetail>(`/api/help/command?name=${encodeURIComponent(name)}`),
    helpContext: (script: string, cursor: number) =>
        request<EditorHelpContext>("/api/help/context", {
            method: "POST",
            body: JSON.stringify({ script, cursor }),
        }),
    scripts: () => request<ScriptTab[]>("/api/scripts"),
    saveScripts: (tabs: ScriptTab[]) =>
        request<{ ok: boolean }>("/api/scripts", {
            method: "PUT",
            body: JSON.stringify(tabs),
        }),
    runScript: (sessionId: string, script: string, confirmPreference?: string) =>
        request<{ ok: boolean; path: string }>(`/api/sessions/${sessionId}/run`, {
            method: "POST",
            body: JSON.stringify({ script, sendBlock: true, confirmPreference }),
        }),
    sendCommand: (sessionId: string, command: string) =>
        request<{ ok: boolean }>(`/api/sessions/${sessionId}/command`, {
            method: "POST",
            body: JSON.stringify({ command }),
        }),
    galleryAuth: () => request<GalleryAuthState>("/api/gallery/auth"),
    galleryDevice: () =>
        request<{ success: boolean; message: string; userCode: string; verificationUri: string }>("/api/gallery/auth/device", {
            method: "POST",
        }),
    galleryPoll: () =>
        request<{ success: boolean; message: string; pending: boolean; username?: string }>("/api/gallery/auth/poll", {
            method: "POST",
        }),
    galleryToken: (token: string) =>
        request<{ success: boolean; message: string; username?: string }>("/api/gallery/auth/token", {
            method: "POST",
            body: JSON.stringify({ token }),
        }),
    galleryLogout: () => request<{ ok: boolean }>("/api/gallery/auth/logout", { method: "POST" }),
    galleryTags: () => request<{ items: string[] }>("/api/gallery/tags"),
    galleryItems: (search: string, tags: string[], mine: boolean) => {
        const query = new URLSearchParams();
        if (search) query.set("search", search);
        if (tags.length) query.set("tags", tags.join(","));
        if (mine) query.set("mine", "true");
        return request<{ items: GalleryItem[] }>(`/api/gallery/items?${query.toString()}`);
    },
    galleryItem: (number: number) => request<{ item: GalleryItem }>(`/api/gallery/items/${number}`),
    galleryCreate: (save: GallerySave) =>
        request<{ item: GalleryItem }>("/api/gallery/items", {
            method: "POST",
            body: JSON.stringify(save),
        }),
    galleryUpdate: (id: string, save: GallerySave) =>
        request<{ ok: boolean }>("/api/gallery/items/update", {
            method: "POST",
            body: JSON.stringify({ id, ...save }),
        }),
    galleryUpvote: (id: string) =>
        request<{ ok: boolean }>("/api/gallery/items/upvote", { method: "POST", body: JSON.stringify({ id }) }),
    galleryReaction: (id: string, reaction: string) =>
        request<{ ok: boolean }>("/api/gallery/items/reaction", { method: "POST", body: JSON.stringify({ id, reaction }) }),
    galleryClose: (id: string) =>
        request<{ ok: boolean }>("/api/gallery/items/close", { method: "POST", body: JSON.stringify({ id }) }),
    galleryComment: (id: string, body: string, replyToId?: string) =>
        request<{ ok: boolean }>("/api/gallery/items/comments", {
            method: "POST",
            body: JSON.stringify({ id, body, replyToId }),
        }),
};

export function notifyParent(message: Record<string, unknown>): void {
    if (window.parent !== window) {
        window.parent.postMessage({ source: "rnwood-workspace", ...message }, "*");
    }
}

export function openExternal(url: string): void {
    if (window.parent !== window) {
        notifyParent({ type: "open-url", url });
        return;
    }
    // XrmToolBox (and browser previews) host the workspace as the top window.
    window.open(url, "_blank", "noopener,noreferrer");
}


