import { afterEach, describe, expect, it, vi } from "vitest";
import { executeBatchInHost } from "../src/api/host";

function hasUndefined(value: unknown): boolean {
    if (value === undefined) {
        return true;
    }
    if (Array.isArray(value)) {
        return value.some(hasUndefined);
    }
    if (value && typeof value === "object") {
        return Object.values(value).some(hasUndefined);
    }
    return false;
}

describe("executeBatchInHost", () => {
    afterEach(() => {
        delete (window as unknown as { dataverseAPI?: unknown }).dataverseAPI;
    });

    it("omits optional fields for a no-content response", async () => {
        const executeBatch = vi.fn().mockResolvedValue([{ status: 204, headers: {} }]);
        (window as unknown as { dataverseAPI: unknown }).dataverseAPI = { executeBatch };

        const result = await executeBatchInHost({
            requests: [{ method: "POST", url: "accounts/Microsoft.Dynamics.CRM.UpdateMultiple" }],
        });

        expect(result).toEqual([{ status: 204, headers: {}, batchHeaders: {} }]);
        expect(hasUndefined(result)).toBe(false);
        expect(Object.keys(result[0] as object)).not.toContain("body");
        expect(executeBatch).toHaveBeenCalledWith(
            [{ method: "POST", url: "accounts/Microsoft.Dynamics.CRM.UpdateMultiple" }],
            "primary",
            {},
        );
    });

    it("serializes object bodies and preserves text bodies", async () => {
        (window as unknown as { dataverseAPI: unknown }).dataverseAPI = {
            executeBatch: vi.fn().mockResolvedValue([
                { contentId: "1", status: 200, statusText: "OK", headers: {}, batchHeaders: {}, body: { value: 1 } },
                { contentId: "2", status: 200, statusText: "OK", headers: {}, batchHeaders: {}, body: "raw text" },
            ]),
        };

        const result = (await executeBatchInHost({
            requests: [
                { method: "GET", url: "accounts" },
                { method: "GET", url: "contacts" },
            ],
        })) as Array<Record<string, unknown>>;

        expect(result[0].body).toBe('{"value":1}');
        expect(result[1].body).toBe("raw text");
        expect(hasUndefined(result)).toBe(false);
    });

    it("returns aligned error results without undefined fields", async () => {
        (window as unknown as { dataverseAPI: unknown }).dataverseAPI = {
            executeBatch: vi.fn().mockRejectedValue(new Error("bridge failure")),
        };

        const result = (await executeBatchInHost({
            requests: [{ method: "GET", url: "accounts" }],
        })) as Array<Record<string, unknown>>;

        expect(result[0].status).toBe(500);
        expect(typeof result[0].body).toBe("string");
        expect(result[0].contentId).toBeUndefined();
        expect(hasUndefined(result)).toBe(false);
    });
});
