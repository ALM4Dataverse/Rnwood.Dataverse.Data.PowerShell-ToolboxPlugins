import { describe, expect, it } from "vitest";
import { validateStartResult } from "../src/App";

const base = {
    url: "http://127.0.0.1:54321/?token=secret",
    workspaceDirectory: "C:\\workspace",
    handshakePath: "C:\\workspace\\workspace-host.json",
    connectionUrl: "https://contoso.crm.dynamics.com",
    connectionName: "Contoso",
    port: 54321,
};

describe("validateStartResult", () => {
    it("accepts a loopback URL with a token and matching port", () => {
        expect(validateStartResult(base)).toBe(base.url);
    });

    it("accepts localhost as the loopback host", () => {
        expect(validateStartResult({ ...base, url: "http://localhost:54321/?token=secret" })).toBe(
            "http://localhost:54321/?token=secret",
        );
    });

    it("rejects a URL outside the loopback interface", () => {
        expect(() => validateStartResult({ ...base, url: "http://example.com:54321/?token=secret" })).toThrow(
            /loopback/,
        );
    });

    it("rejects a non-http URL", () => {
        expect(() => validateStartResult({ ...base, url: "https://127.0.0.1:54321/?token=secret" })).toThrow(
            /loopback/,
        );
    });

    it("rejects a mismatched port", () => {
        expect(() => validateStartResult({ ...base, port: 12345 })).toThrow(/port/);
    });

    it("rejects a URL without a token", () => {
        expect(() => validateStartResult({ ...base, url: "http://127.0.0.1:54321/" })).toThrow(/token/);
    });

    it("rejects an invalid URL", () => {
        expect(() => validateStartResult({ ...base, url: "not a url" })).toThrow(/invalid/);
    });
});
