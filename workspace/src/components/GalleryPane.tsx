import { useCallback, useEffect, useState } from "react";
import { Avatar, Badge, Button, Checkbox, Divider, Dropdown, Input, Option, Spinner, Textarea, Tooltip } from "@fluentui/react-components";
import {
    AddRegular,
    AppsRegular,
    ArrowClockwiseRegular,
    CheckmarkRegular,
    CommentRegular,
    CopyRegular,
    DismissRegular,
    EditRegular,
    OpenRegular,
    PersonRegular,
    PlayRegular,
    SearchRegular,
    SignOutRegular,
    ThumbDislikeRegular,
    ThumbLikeRegular,
} from "@fluentui/react-icons";
import { api, openExternal, type GalleryAuthState, type GalleryComment, type GalleryItem, type GallerySave } from "../api";

interface Props {
    onClose: () => void;
    onLoadScript: (script: string, title: string) => void;
}

function extractScript(body: string): string {
    const match = /```(?:powershell|ps1)\s*([\s\S]*?)```/i.exec(body ?? "");
    return match ? match[1].trim() : "";
}

function extractDescription(body: string): string {
    const index = (body ?? "").search(/```(?:powershell|ps1)/i);
    return (index >= 0 ? body.slice(0, index) : body ?? "").trim();
}

function formatDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
}

function CommentTree({ comments }: { comments: GalleryComment[] }) {
    if (!comments.length) {
        return <p className="gallery-muted">No comments yet.</p>;
    }
    return (
        <div className="gallery-comments">
            {comments.map((comment) => (
                <div key={comment.id} className="gallery-comment">
                    <div className="gallery-comment-meta">
                        <strong>{comment.author}</strong>
                        <span>{formatDate(comment.createdAt)}</span>
                    </div>
                    <p>{comment.body}</p>
                    {comment.replies?.length ? <CommentTree comments={comment.replies} /> : null}
                </div>
            ))}
        </div>
    );
}

export function GalleryPane({ onClose, onLoadScript }: Props) {
    const [auth, setAuth] = useState<GalleryAuthState>({ authenticated: false });
    const [items, setItems] = useState<GalleryItem[]>([]);
    const [tags, setTags] = useState<string[]>([]);
    const [search, setSearch] = useState("");
    const [tag, setTag] = useState("");
    const [mine, setMine] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<GalleryItem | null>(null);
    const [detailBusy, setDetailBusy] = useState(false);
    const [comment, setComment] = useState("");
    const [device, setDevice] = useState<{ code: string; uri: string; message: string } | null>(null);
    const [signInOpen, setSignInOpen] = useState(false);
    const [signInStatus, setSignInStatus] = useState<"idle" | "starting" | "waiting" | "success" | "error">("idle");
    const [signInMessage, setSignInMessage] = useState("");
    const [token, setToken] = useState("");
    const [editor, setEditor] = useState<(GallerySave & { id?: string; number?: number }) | null>(null);
    const [copied, setCopied] = useState(false);

    const refreshAuth = useCallback(async () => {
        try {
            setAuth(await api.galleryAuth());
        } catch {
            setAuth({ authenticated: false });
        }
    }, []);

    const refreshList = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const result = await api.galleryItems(search, tag ? [tag] : [], mine);
            setItems(result.items);
            setSelected((current) => {
                if (!current) {
                    return current;
                }
                return result.items.find((item) => item.number === current.number) ?? current;
            });
        } catch (listError) {
            setError(listError instanceof Error ? listError.message : String(listError));
        } finally {
            setLoading(false);
        }
    }, [search, tag, mine]);

    useEffect(() => {
        void refreshAuth();
        void api.galleryTags().then((result) => setTags(result.items)).catch(() => undefined);
    }, [refreshAuth]);

    useEffect(() => {
        if (!auth.authenticated) {
            return;
        }
        const timer = window.setTimeout(() => void refreshList(), 300);
        return () => window.clearTimeout(timer);
    }, [auth.authenticated, refreshList]);

    useEffect(() => {
        if (!device || !signInOpen) {
            return;
        }
        let cancelled = false;
        const timer = window.setInterval(async () => {
            try {
                const result = await api.galleryPoll();
                if (cancelled) {
                    return;
                }
                if (result.success) {
                    setDevice(null);
                    setSignInStatus("success");
                    setSignInMessage(result.message || `Signed in as ${result.username ?? "GitHub user"}`);
                    await refreshAuth();
                    setSignInOpen(false);
                } else if (result.pending) {
                    setSignInStatus("waiting");
                    if (result.message) {
                        setSignInMessage(result.message);
                    }
                } else {
                    setDevice(null);
                    setSignInStatus("error");
                    setSignInMessage(result.message || "Authorization failed. Try again.");
                }
            } catch (pollError) {
                if (!cancelled) {
                    setSignInStatus("error");
                    setSignInMessage(pollError instanceof Error ? pollError.message : String(pollError));
                }
            }
        }, 5000);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [device, signInOpen, refreshAuth]);

    const openItem = async (item: GalleryItem) => {
        setSelected(item);
        setDetailBusy(true);
        setError(null);
        try {
            const result = await api.galleryItem(item.number);
            setSelected(result.item);
        } catch (detailError) {
            setError(detailError instanceof Error ? detailError.message : String(detailError));
        } finally {
            setDetailBusy(false);
        }
    };

    const signIn = async () => {
        setSignInOpen(true);
        setSignInStatus("starting");
        setSignInMessage("Contacting GitHub...");
        setDevice(null);
        setError(null);
        try {
            const result = await api.galleryDevice();
            if (!result.success) {
                throw new Error(result.message);
            }
            setDevice({ code: result.userCode, uri: result.verificationUri, message: result.message });
            setSignInStatus("waiting");
            setSignInMessage("Authorize GitHub in the browser window, then return here. This dialog updates automatically.");
            openExternal(result.verificationUri);
        } catch (signInError) {
            setSignInStatus("error");
            setSignInMessage(signInError instanceof Error ? signInError.message : String(signInError));
        }
    };

    const signInWithToken = async () => {
        setSignInStatus("starting");
        setSignInMessage("Verifying the token...");
        setError(null);
        try {
            const result = await api.galleryToken(token);
            if (!result.success) {
                throw new Error(result.message);
            }
            setToken("");
            await refreshAuth();
            setSignInStatus("success");
            setSignInMessage(result.message || "Signed in.");
            setSignInOpen(false);
        } catch (tokenError) {
            setSignInStatus("error");
            setSignInMessage(tokenError instanceof Error ? tokenError.message : String(tokenError));
        }
    };

    const cancelSignIn = () => {
        setDevice(null);
        setSignInOpen(false);
        setSignInStatus("idle");
        setSignInMessage("");
    };

    const signOut = async () => {
        await api.galleryLogout().catch(() => undefined);
        setDevice(null);
        await refreshAuth();
    };

    const startCreate = () => {
        if (!auth.authenticated) {
            void signIn();
            return;
        }
        setEditor({ title: "", description: "", script: "", tags: [] });
    };

    const startEdit = (item: GalleryItem) => {
        setEditor({
            id: item.id,
            number: item.number,
            title: item.title,
            description: extractDescription(item.body),
            script: extractScript(item.body),
            tags: item.tags,
        });
    };

    const saveEditor = async () => {
        if (!editor) {
            return;
        }
        setError(null);
        try {
            if (editor.id) {
                await api.galleryUpdate(editor.id, editor);
            } else {
                await api.galleryCreate(editor);
            }
            setEditor(null);
            await refreshList();
            await api.galleryTags().then((result) => setTags(result.items)).catch(() => undefined);
        } catch (saveError) {
            setError(saveError instanceof Error ? saveError.message : String(saveError));
        }
    };

    const addComment = async () => {
        if (!selected || !comment.trim()) {
            return;
        }
        try {
            await api.galleryComment(selected.id, comment.trim());
            setComment("");
            const result = await api.galleryItem(selected.number);
            setSelected(result.item);
            await refreshList();
        } catch (commentError) {
            setError(commentError instanceof Error ? commentError.message : String(commentError));
        }
    };

    const react = async (reaction: "UPVOTE" | "THUMBS_DOWN") => {
        if (!selected) {
            return;
        }
        try {
            if (reaction === "UPVOTE") {
                await api.galleryUpvote(selected.id);
            } else {
                await api.galleryReaction(selected.id, reaction);
            }
            const result = await api.galleryItem(selected.number);
            setSelected(result.item);
            await refreshList();
        } catch (reactionError) {
            setError(reactionError instanceof Error ? reactionError.message : String(reactionError));
        }
    };

    const closeDiscussion = async () => {
        if (!selected || !window.confirm(`Close “${selected.title}”?`)) {
            return;
        }
        try {
            await api.galleryClose(selected.id);
            await openItem(selected);
            await refreshList();
        } catch (closeError) {
            setError(closeError instanceof Error ? closeError.message : String(closeError));
        }
    };

    const script = selected ? extractScript(selected.body) : "";

    return (
        <div className="gallery-overlay" role="dialog" aria-modal="true" aria-label="Script gallery">
            <div className="gallery-dialog">
                <header className="gallery-hero">
                    <div className="gallery-hero-title">
                        <span className="gallery-hero-mark"><AppsRegular /></span>
                        <div>
                            <h2>Script gallery</h2>
                            <p>Community scripts from GitHub Discussions</p>
                        </div>
                    </div>
                    <div className="gallery-hero-actions">
                        {auth.authenticated ? (
                            <>
                                <Badge appearance="tint" color="success" icon={<PersonRegular />}>{auth.username}</Badge>
                                <Tooltip content="Sign out" relationship="label">
                                    <Button appearance="subtle" size="small" icon={<SignOutRegular />} onClick={() => void signOut()} aria-label="Sign out" />
                                </Tooltip>
                            </>
                        ) : (
                            <Button appearance="primary" size="small" icon={<PersonRegular />} onClick={() => void signIn()}>Sign in</Button>
                        )}
                        <Button appearance="primary" size="small" icon={<AddRegular />} onClick={startCreate}>New script</Button>
                        <Tooltip content="Refresh" relationship="label">
                            <Button appearance="subtle" size="small" icon={<ArrowClockwiseRegular />} onClick={() => void refreshList()} aria-label="Refresh" />
                        </Tooltip>
                        <Button appearance="subtle" size="small" icon={<DismissRegular />} onClick={onClose} aria-label="Close gallery" />
                    </div>
                </header>

                <div className="gallery-toolbar">
                    <Input
                        className="gallery-search"
                        contentBefore={<SearchRegular />}
                        type="search"
                        placeholder="Search scripts"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <Dropdown
                        className="gallery-tag-filter"
                        value={tag || "All tags"}
                        selectedOptions={[tag]}
                        onOptionSelect={(_event: unknown, data: { optionValue?: string }) => setTag(data.optionValue ?? "")}
                    >
                        <Option value="">All tags</Option>
                        {tags.map((value) => <Option key={value} value={value}>{value}</Option>)}
                    </Dropdown>
                    <Checkbox label="My submissions" checked={mine} onChange={(event) => setMine(Boolean((event.target as HTMLInputElement).checked))} />
                    <div className="gallery-count">
                        {loading ? <Spinner size="tiny" /> : <Badge appearance="outline">{items.length} scripts</Badge>}
                    </div>
                </div>

                {error ? <div className="gallery-error">{error}</div> : null}

                <div className={`gallery-body ${auth.authenticated ? "" : "signed-out"}`}>
                    {!auth.authenticated ? (
                        <div className="gallery-signin">
                            <span className="gallery-empty-icon"><PersonRegular /></span>
                            <h3>Sign in to explore the gallery</h3>
                            <p>Browse, load and share community PowerShell scripts from GitHub Discussions.</p>
                            <Button appearance="primary" icon={<PersonRegular />} onClick={() => void signIn()}>Sign in with GitHub</Button>
                            <span className="gallery-signin-hint">Or paste a personal access token above.</span>
                        </div>
                    ) : null}
                    <aside className="gallery-list" aria-label="Script list">
                        {items.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className={`gallery-card ${selected?.id === item.id ? "active" : ""}`}
                                onClick={() => void openItem(item)}
                            >
                                <div className="gallery-card-top">
                                    <span className="gallery-card-title">{item.title}</span>
                                    {item.isClosed ? <Badge appearance="tint" color="danger">Closed</Badge> : null}
                                </div>
                                <div className="gallery-card-meta">
                                    <Avatar name={item.author} size={20} />
                                    <span>{item.author}</span>
                                    <span className="gallery-dot">·</span>
                                    <span>{formatDate(item.createdAt)}</span>
                                </div>
                                <div className="gallery-card-stats">
                                    <span><ThumbLikeRegular /> {item.upvoteCount}</span>
                                    <span><CommentRegular /> {item.commentCount}</span>
                                </div>
                                {item.tags.length ? (
                                    <span className="gallery-tags">
                                        {item.tags.map((value) => <span key={value} className="gallery-tag">{value}</span>)}
                                    </span>
                                ) : null}
                            </button>
                        ))}
                        {!loading && items.length === 0 ? (
                            <div className="gallery-list-empty">
                                <SearchRegular />
                                <strong>No scripts found</strong>
                                <span>Try a different search or tag.</span>
                            </div>
                        ) : null}
                    </aside>

                    <section className="gallery-detail" aria-label="Script detail">
                        {!selected ? (
                            <div className="gallery-empty">
                                <span className="gallery-empty-icon"><AppsRegular /></span>
                                <h3>Pick a script</h3>
                                <p>Select a community script to read it, load it into the editor or join the discussion.</p>
                            </div>
                        ) : detailBusy ? (
                            <div className="gallery-empty"><Spinner label="Loading script" /></div>
                        ) : (
                            <>
                                <div className="gallery-detail-head">
                                    <div className="gallery-detail-copy">
                                        <span className="gallery-eyebrow">Script #{selected.number}</span>
                                        <h3>{selected.title}</h3>
                                        <div className="gallery-detail-meta">
                                            <Avatar name={selected.author} size={24} />
                                            <span>{selected.author}</span>
                                            <span className="gallery-dot">·</span>
                                            <span>updated {formatDate(selected.updatedAt)}</span>
                                            {selected.isClosed ? <Badge appearance="tint" color="danger">Closed</Badge> : null}
                                        </div>
                                    </div>
                                    <div className="gallery-detail-actions">
                                        <Button appearance="primary" icon={<PlayRegular />} onClick={() => onLoadScript(script, selected.title)} disabled={!script}>
                                            Load to editor
                                        </Button>
                                        <Button appearance="subtle" icon={<EditRegular />} onClick={() => startEdit(selected)}>Edit</Button>
                                        <Tooltip content="Upvote" relationship="label">
                                            <Button appearance="subtle" icon={<ThumbLikeRegular />} onClick={() => void react("UPVOTE")}>{selected.upvoteCount}</Button>
                                        </Tooltip>
                                        <Tooltip content="Thumbs down" relationship="label">
                                            <Button appearance="subtle" icon={<ThumbDislikeRegular />} onClick={() => void react("THUMBS_DOWN")}>{selected.thumbsDownCount}</Button>
                                        </Tooltip>
                                        {!selected.isClosed ? (
                                            <Button appearance="subtle" icon={<DismissRegular />} onClick={() => void closeDiscussion()}>Close</Button>
                                        ) : null}
                                    </div>
                                </div>

                                <Divider />
                                <p className="gallery-description">{extractDescription(selected.body)}</p>

                                <div className="gallery-code-card">
                                    <div className="gallery-code-head">
                                        <span><AppsRegular /> PowerShell</span>
                                        <Button
                                            appearance="subtle"
                                            size="small"
                                            icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
                                            onClick={async () => {
                                                await navigator.clipboard.writeText(script || selected.body);
                                                setCopied(true);
                                                window.setTimeout(() => setCopied(false), 1500);
                                            }}
                                        >
                                            {copied ? "Copied" : "Copy"}
                                        </Button>
                                    </div>
                                    <pre className="gallery-script">{script || selected.body}</pre>
                                </div>

                                <div className="gallery-comments-head">
                                    <h4>Comments</h4>
                                    <Badge appearance="outline">{selected.commentCount}</Badge>
                                </div>
                                <CommentTree comments={selected.comments ?? []} />
                                <div className="gallery-comment-box">
                                    <Textarea
                                        rows={3}
                                        placeholder={auth.authenticated ? "Add a comment" : "Sign in to comment"}
                                        value={comment}
                                        onChange={(event) => setComment(event.target.value)}
                                        disabled={!auth.authenticated}
                                    />
                                    <Button appearance="primary" onClick={() => void addComment()} disabled={!auth.authenticated || !comment.trim()}>
                                        Post comment
                                    </Button>
                                </div>
                            </>
                        )}
                    </section>
                </div>

                {editor ? (
                    <div className="gallery-editor">
                        <div className="gallery-editor-card">
                            <div className="gallery-editor-head">
                                <div>
                                    <span className="gallery-eyebrow">{editor.id ? "Edit" : "Share"}</span>
                                    <h3>{editor.id ? "Edit script" : "Share a script"}</h3>
                                </div>
                                <Button appearance="subtle" icon={<DismissRegular />} onClick={() => setEditor(null)} aria-label="Close editor" />
                            </div>
                            <label>Title<Input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} /></label>
                            <label>Description<Textarea rows={3} value={editor.description} onChange={(event) => setEditor({ ...editor, description: event.target.value })} /></label>
                            <label>Script<Textarea className="gallery-editor-script" rows={12} value={editor.script} onChange={(event) => setEditor({ ...editor, script: event.target.value })} /></label>
                            <label>
                                Tags
                                <Input
                                    placeholder="Comma separated"
                                    value={editor.tags.join(", ")}
                                    onChange={(event) => setEditor({ ...editor, tags: event.target.value.split(",").map((value: string) => value.trim()).filter(Boolean) })}
                                />
                            </label>
                            <div className="gallery-editor-actions">
                                <Button appearance="primary" onClick={() => void saveEditor()} disabled={!editor.title.trim() || !editor.script.trim()}>
                                    Save to gallery
                                </Button>
                                <Button appearance="subtle" onClick={() => setEditor(null)}>Cancel</Button>
                            </div>
                        </div>
                    </div>
                ) : null}
            </div>

            {signInOpen ? (
                <div
                    className="gallery-modal-backdrop"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget) {
                            cancelSignIn();
                        }
                    }}
                >
                    <div className="gallery-modal" role="dialog" aria-modal="true" aria-labelledby="gallery-auth-title">
                        <div className="gallery-modal-header">
                            <h3 id="gallery-auth-title"><PersonRegular /> Authorize GitHub</h3>
                            <div className="gallery-modal-close">
                                <Button appearance="secondary" size="small" onClick={cancelSignIn}>Cancel</Button>
                                <Button appearance="subtle" icon={<DismissRegular />} onClick={cancelSignIn} aria-label="Cancel sign-in" />
                            </div>
                        </div>
                        <p className="gallery-modal-lead">
                            Sign in to browse, load and share community PowerShell scripts. The gallery uses your GitHub account and browser session.
                        </p>

                        {device ? (
                            <div className="gallery-device">
                                <span>Enter this code at GitHub:</span>
                                <div className="gallery-device-code">
                                    <code>{device.code}</code>
                                    <Button
                                        appearance="subtle"
                                        size="small"
                                        icon={<CopyRegular />}
                                        onClick={() => void navigator.clipboard.writeText(device.code)}
                                    >
                                        Copy
                                    </Button>
                                </div>
                                <Button appearance="primary" icon={<OpenRegular />} onClick={() => openExternal(device.uri)}>
                                    Open GitHub
                                </Button>
                                <a href={device.uri} onClick={(event) => { event.preventDefault(); openExternal(device.uri); }}>{device.uri}</a>
                            </div>
                        ) : null}

                        <div className={`gallery-auth-status ${signInStatus}`}>
                            {signInStatus === "starting" || signInStatus === "waiting" ? <Spinner size="tiny" /> : null}
                            <span>{signInMessage}</span>
                        </div>

                        {signInStatus === "error" ? (
                            <>
                                <Button appearance="secondary" onClick={() => void signIn()}>Try again</Button>
                                <p className="gallery-auth-hint">
                                    If GitHub keeps returning an error, create a token at{" "}
                                    <a href="https://github.com/settings/tokens" onClick={(event) => { event.preventDefault(); openExternal("https://github.com/settings/tokens"); }}>
                                        github.com/settings/tokens
                                    </a>{" "}
                                    and paste it below.
                                </p>
                            </>
                        ) : null}

                        <Divider>or use a personal access token</Divider>
                        <div className="gallery-token-row">
                            <Input
                                type="password"
                                placeholder="GitHub personal access token"
                                value={token}
                                onChange={(event) => setToken(event.target.value)}
                            />
                            <Button appearance="secondary" onClick={() => void signInWithToken()} disabled={!token}>Use token</Button>
                        </div>

                        <div className="gallery-modal-actions">
                            <Button appearance="secondary" onClick={cancelSignIn}>Cancel</Button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
