import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
import { api, type ScriptTab } from "../api";


interface Props {
    tabs: ScriptTab[];
    activeId: string;
    theme: "light" | "dark";
    onChange: (id: string, content: string) => void;
    onCompletionStatus: (status: "ready" | "error", message?: string) => void;
    onContextChange?: (script: string, cursor: number) => void;
}

function completionKind(resultType?: string): monaco.languages.CompletionItemKind {
    switch (resultType) {
        case "Command":
        case "Function":
            return monaco.languages.CompletionItemKind.Function;
        case "ParameterName":
        case "Property":
            return monaco.languages.CompletionItemKind.Property;
        case "ParameterValue":
            return monaco.languages.CompletionItemKind.Value;
        case "ProviderItem":
            return monaco.languages.CompletionItemKind.File;
        case "ProviderContainer":
            return monaco.languages.CompletionItemKind.Folder;
        case "Variable":
            return monaco.languages.CompletionItemKind.Variable;
        case "Method":
            return monaco.languages.CompletionItemKind.Method;
        case "Type":
            return monaco.languages.CompletionItemKind.Class;
        case "Keyword":
            return monaco.languages.CompletionItemKind.Keyword;
        case "Provider":
            return monaco.languages.CompletionItemKind.Module;
        default:
            return monaco.languages.CompletionItemKind.Text;
    }
}

export function EditorPane({ tabs, activeId, theme, onChange, onCompletionStatus, onContextChange }: Props) {
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map());
    const activeIdRef = useRef(activeId);
    const onChangeRef = useRef(onChange);
    const statusRef = useRef(onCompletionStatus);
    const contextChangeRef = useRef(onContextChange);
    const contextTimerRef = useRef<number | null>(null);

    activeIdRef.current = activeId;
    onChangeRef.current = onChange;
    statusRef.current = onCompletionStatus;
    contextChangeRef.current = onContextChange;

    useEffect(() => {
        const host = hostRef.current;
        if (!host) {
            return;
        }

        const editor = monaco.editor.create(host, {
            value: "",
            language: "powershell",
            theme: theme === "dark" ? "vs-dark" : "vs",
            automaticLayout: true,
            fontSize: 13,
            lineHeight: 1.35,
            minimap: { enabled: true, maxColumn: 80 },
            scrollBeyondLastLine: false,
            wordWrap: "on",
            renderWhitespace: "selection",
            fontFamily: '"Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace',
            padding: { top: 8, bottom: 8 },
            suggest: { showWords: false, preview: true },
        });
        editorRef.current = editor;

        const subscription = editor.onDidChangeModelContent(() => {
            const model = editor.getModel();
            if (!model) {
                return;
            }
            const entry = Array.from(modelsRef.current.entries()).find(([, candidate]) => candidate === model);
            if (entry) {
                onChangeRef.current(entry[0], model.getValue());
            }
        });

        const reportContext = () => {
            if (contextTimerRef.current !== null) {
                window.clearTimeout(contextTimerRef.current);
            }
            contextTimerRef.current = window.setTimeout(() => {
                const model = editor.getModel();
                const position = editor.getPosition();
                if (model && position) {
                    contextChangeRef.current?.(model.getValue(), model.getOffsetAt(position));
                }
            }, 250);
        };
        const cursorSubscription = editor.onDidChangeCursorPosition(reportContext);
        const contextContentSubscription = editor.onDidChangeModelContent(reportContext);

        const completionProvider = monaco.languages.registerCompletionItemProvider("powershell", {
            triggerCharacters: ["-", "$", ".", " ", "{"],
            provideCompletionItems: async (model, position) => {
                try {
                    const offset = model.getOffsetAt(position);
                    const result = await api.complete(model.getValue(), offset);
                    // PowerShell tells us which span of the input the completion
                    // replaces. That span includes the leading '-' of a parameter
                    // and any opening quote, which Monaco's default word range does
                    // not, so use it instead of the word at the cursor.
                    let startOffset = result.replacementIndex ?? -1;
                    let endOffset = startOffset + (result.replacementLength ?? 0);
                    if (typeof result.replacementIndex !== "number" || typeof result.replacementLength !== "number" || startOffset < 0 || endOffset < startOffset) {
                        const word = model.getWordUntilPosition(position);
                        startOffset = model.getOffsetAt({ lineNumber: position.lineNumber, column: word.startColumn });
                        endOffset = model.getOffsetAt({ lineNumber: position.lineNumber, column: word.endColumn });
                    }
                    const start = model.getPositionAt(startOffset);
                    const end = model.getPositionAt(endOffset);
                    const range = {
                        startLineNumber: start.lineNumber,
                        endLineNumber: end.lineNumber,
                        startColumn: start.column,
                        endColumn: end.column,
                    };
                    statusRef.current("ready");
                    return {
                        suggestions: result.items.map((item) => ({
                            label: item.listItemText || item.completionText,
                            kind: completionKind(item.resultType),
                            insertText: item.completionText,
                            filterText: item.completionText,
                            detail: item.resultType,
                            documentation: item.toolTip
                                ? { value: item.toolTip, isTrusted: false }
                                : undefined,
                            range,
                        })),
                    };
                } catch (error) {
                    statusRef.current("error", error instanceof Error ? error.message : String(error));
                    return { suggestions: [] };
                }
            },
        });

        const observer = new ResizeObserver(() => editor.layout());
        observer.observe(host);

        return () => {
            observer.disconnect();
            completionProvider.dispose();
            subscription.dispose();
            cursorSubscription.dispose();
            contextContentSubscription.dispose();
            if (contextTimerRef.current !== null) {
                window.clearTimeout(contextTimerRef.current);
            }
            editor.dispose();
            for (const model of modelsRef.current.values()) {
                model.dispose();
            }
            modelsRef.current.clear();
            editorRef.current = null;
        };
        // Monaco is created once; tab and handler changes are handled by the effects below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) {
            return;
        }

        const models = modelsRef.current;
        // While the user is typing into the active model, React state can lag by a
        // keystroke. Writing that stale value back would drop or reorder characters.
        const typingInEditor = editor.hasTextFocus();
        for (const tab of tabs) {
            let model = models.get(tab.id);
            if (!model) {
                model = monaco.editor.createModel(tab.content, "powershell");
                models.set(tab.id, model);
            } else if (model.getValue() !== tab.content) {
                if (tab.id === activeId && typingInEditor) {
                    continue;
                }
                model.setValue(tab.content);
            }
        }

        for (const id of Array.from(models.keys())) {
            if (!tabs.some((tab) => tab.id === id)) {
                models.get(id)?.dispose();
                models.delete(id);
            }
        }

        const active = models.get(activeId);
        if (active && editor.getModel() !== active) {
            const viewState = editor.saveViewState();
            editor.setModel(active);
            if (viewState) {
                editor.restoreViewState(viewState);
            }
        }
        editor.focus();
        const activeModel = models.get(activeId);
        if (activeModel) {
            const position = editor.getPosition();
            contextChangeRef.current?.(activeModel.getValue(), position ? activeModel.getOffsetAt(position) : 0);
        }
    }, [tabs, activeId]);

    useEffect(() => {
        monaco.editor.setTheme(theme === "dark" ? "vs-dark" : "vs");
    }, [theme]);

    return <div ref={hostRef} className="editor-host" />;
}

