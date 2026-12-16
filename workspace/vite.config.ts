import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
    base: "./",
    plugins: [react()],
    build: {
        outDir: "dist",
        emptyOutDir: true,
        sourcemap: false,
        chunkSizeWarningLimit: 4096,
    },
    test: {
        environment: "jsdom",
        globals: true,
        include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
        restoreMocks: true,
    },
});
