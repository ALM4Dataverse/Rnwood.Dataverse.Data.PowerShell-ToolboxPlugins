import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadApi() {
    window.history.replaceState({}, "", "/?token=secret-token");
    vi.resetModules();
    return await import("../src/api");
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("workspace api", () => {
    beforeEach(() => {
        vi.unstubAllGlobals();
    });

    it("sends the handshake token and returns the status payload", async () => {
        const fetchMock = vi.fn(async () => jsonResponse({ state: "ready", port: 43123 }));
        vi.stubGlobal("fetch", fetchMock);
        const { api } = await loadApi();

        await expect(api.status()).resolves.toEqual({ state: "ready", port: 43123 });

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/status");
        expect(new Headers(init.headers).get("X-Workspace-Token")).toBe("secret-token");
    });

    it("posts completion requests as JSON", async () => {
        const fetchMock = vi.fn(async () => jsonResponse({ items: [] }));
        vi.stubGlobal("fetch", fetchMock);
        const { api } = await loadApi();

        await api.complete("Get-Dataverse", 12);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/completion");
        expect(init.method).toBe("POST");
        expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
        expect(JSON.parse(String(init.body))).toEqual({ script: "Get-Dataverse", cursor: 12 });
    });

    it("uses the worker error message when a request fails", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "completion host is not ready" }, 503)));
        const { api } = await loadApi();

        await expect(api.complete("Get-", 4)).rejects.toThrow("completion host is not ready");
    });
});
