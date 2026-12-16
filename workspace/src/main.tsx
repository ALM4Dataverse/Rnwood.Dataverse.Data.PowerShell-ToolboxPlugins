import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import App from "./App";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { notifyParent } from "./api";

// Monaco falls back to a blob worker with relative imports when this is not set. Vite cannot
// resolve those imports inside a blob, so hand Monaco a bundled worker instead.
self.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
};

function applyTheme(theme: "light" | "dark"): void {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
}

const initialTheme =
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
applyTheme(initialTheme);

window.addEventListener("message", (event) => {
    const data = event.data as { source?: string; type?: string; theme?: string } | null;
    if (!data || data.source !== "pptb-rnwood-workspace" || data.type !== "theme") {
        return;
    }
    if (data.theme === "light" || data.theme === "dark") {
        applyTheme(data.theme);
        window.dispatchEvent(new CustomEvent("rnwood-theme", { detail: data.theme }));
    }
});

const container = document.getElementById("root");
if (!container) {
    throw new Error("The workspace root element was not found.");
}

createRoot(container).render(
    <StrictMode>
        <App />
    </StrictMode>,
);

notifyParent({ type: "ready" });
