import { useCallback, useEffect, useState } from "react";
import { Button, Input, Tooltip } from "@fluentui/react-components";
import {
    AddRegular,
    ArrowClockwiseRegular,
    DismissRegular,
    EditRegular,
    PlayRegular,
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
    const [token, setToken] = useState("");
    const [editor, setEditor] = useState<(GallerySave & { id?: string; number?: number }) | null>(null);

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
            if (selected) {
                const updated = result.items.find((item) => item.number === selected.number);
                if (updated) {
                    setSelected(updated);
                }
            }
        } catch (listError) {
            setError(listError instanceof Error ? listError.message : String(listError));
        } finally {
            setLoading(false);
        }
    }, [search, tag, mine, selected]);

    useEffect(() => {
        void refreshAuth();
        void api.galleryTags().then((result) => setTags(result.items)).catch(() => undefined);
    }, [refreshAuth]);

    useEffect(() => {
        const timer = window.setTimeout(() => void refreshList(), 300);
        return () => window.clearTimeout(timer);
    }, [refreshList]);

    useEffect(() => {
        if (!device) {
            return;
        }
        const timer = window.setInterval(async () => {
            try {
                const result = await api.galleryPoll();
                if (result.success) {
                    setDevice(null);
                    await refreshAuth();
                }
            } catch {
                // Keep polling until the device code expires.
            }
        }, 5000);
        return () => window.clearInterval(timer);
    }, [device, refreshAuth]);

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
        setError(null);
        try {
            const result = await api.galleryDevice();
            if (!result.success) {
                throw new Error(result.message);
            }
            setDevice({ code: result.userCode, uri: result.verificationUri, message: result.message });
            openExternal(result.verificationUri);
        } catch (signInError) {
            setError(signInError instanceof Error ? signInError.message : String(signInError));
        }
    };

    const signInWithToken = async () => {
        setError(null);
        try {
            const result = await api.galleryToken(token);
            if (!result.success) {
                throw new Error(result.message);
            }
            setToken("");
            await refreshAuth();
        } catch (tokenError) {
            setError(tokenError instanceof Error ? tokenError.message : String(tokenError));
        }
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
                <header className="gallery-header">
                    <div>
                        <h2>Script gallery</h2>
                        <p>Browse and share scripts from GitHub Discussions.</p>
                    </div>
                    <div className="gallery-header-actions">
                        {auth.authenticated ? (
                            <>
                                <span className="chip ready">{auth.username}</span>
                                <Tooltip content="Sign out" relationship="label">
                                    <Button appearance="subtle" size="small" icon={<SignOutRegular />} onClick={() => void signOut()} aria-label="Sign out" />
                                </Tooltip>
                            </>
                        ) : (
                            <Button appearance="primary" size="small" onClick={() => void signIn()}>
                                Sign in
                            </Button>
                        )}
                        <Tooltip content="New script" relationship="label">
                            <Button appearance="subtle" size="small" icon={<AddRegular />} onClick={startCreate} aria-label="New script" />
                        </Tooltip>
                        <Tooltip content="Refresh" relationship="label">
                            <Button appearance="subtle" size="small" icon={<ArrowClockwiseRegular />} onClick={() => void refreshList()} aria-label="Refresh" />
                        </Tooltip>
                        <Button appearance="subtle" size="small" icon={<DismissRegular />} onClick={onClose} aria-label="Close gallery" />
                    </div>
                </header>

                {device ? (
                    <div className="gallery-auth">
                        <div>
                            <strong>Authorize GitHub</strong>
                            <p>
                                Open <a href={device.uri} onClick={(event) => { event.preventDefault(); openExternal(device.uri); }}>{device.uri}</a>{" "}
                                and enter code <code>{device.code}</code>. This panel will refresh automatically.
                            </p>
                        </div>
                        <Button appearance="subtle" size="small" onClick={() => setDevice(null)}>Cancel</Button>
                    </div>
                ) : null}

                {!auth.authenticated && !device ? (
                    <div className="gallery-auth">
                        <input
                            type="password"
                            placeholder="Or paste a GitHub personal access token"
                            value={token}
                            onChange={(event) => setToken(event.target.value)}
                        />
                        <Button appearance="subtle" size="small" onClick={() => void signInWithToken()} disabled={!token}>Use token</Button>
                    </div>
                ) : null}

                <div className="gallery-toolbar">
                    <Input
                        type="search"
                        placeholder="Search scripts"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <select value={tag} onChange={(event) => setTag(event.target.value)}>
                        <option value="">All tags</option>
                        {tags.map((value) => (
                            <option key={value} value={value}>
                                {value}
                            </option>
                        ))}
                    </select>
                    <label className="gallery-check">
                        <input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} />
                        My submissions
                    </label>
                    <span className="gallery-muted">{loading ? "Loading…" : `${items.length} scripts`}</span>
                </div>

                {error ? <div className="gallery-error">{error}</div> : null}

                <div className="gallery-body">
                    <aside className="gallery-list" aria-label="Script list">
                        {items.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className={`gallery-list-item ${selected?.id === item.id ? "active" : ""}`}
                                onClick={() => void openItem(item)}
                            >
                                <strong>{item.title}</strong>
                                <span>
                                    {item.author} · {formatDate(item.createdAt)}
                                </span>
                                <span className="gallery-list-meta">
                                    ▲ {item.upvoteCount} · 💬 {item.commentCount}
                                    {item.isClosed ? " · closed" : ""}
                                </span>
                                {item.tags.length ? (
                                    <span className="gallery-tags">
                                        {item.tags.map((value) => (
                                            <span key={value} className="gallery-tag">
                                                {value}
                                            </span>
                                        ))}
                                    </span>
                                ) : null}
                            </button>
                        ))}
                        {!loading && items.length === 0 ? <p className="gallery-muted">No scripts found.</p> : null}
                    </aside>

                    <section className="gallery-detail" aria-label="Script detail">
                        {!selected ? (
                            <p className="gallery-muted">Select a script to read it, load it into the editor, or comment.</p>
                        ) : detailBusy ? (
                            <p className="gallery-muted">Loading…</p>
                        ) : (
                            <>
                                <div className="gallery-detail-title">
                                    <div>
                                        <h3>{selected.title}</h3>
                                        <p className="gallery-muted">
                                            By {selected.author} · updated {formatDate(selected.updatedAt)}
                                            {selected.isClosed ? " · closed" : ""}
                                        </p>
                                    </div>
                                    <div className="gallery-detail-actions">
                                        <Button appearance="primary" size="small" icon={<PlayRegular />} onClick={() => onLoadScript(script, selected.title)} disabled={!script}>
                                            Load to editor
                                        </Button>
                                        <Button appearance="subtle" size="small" icon={<EditRegular />} onClick={() => startEdit(selected)}>
                                            Edit
                                        </Button>
                                        <Button appearance="subtle" size="small" icon={<ThumbLikeRegular />} onClick={() => void react("UPVOTE")}>
                                            {selected.upvoteCount}
                                        </Button>
                                        <Button appearance="subtle" size="small" icon={<ThumbDislikeRegular />} onClick={() => void react("THUMBS_DOWN")}>
                                            {selected.thumbsDownCount}
                                        </Button>
                                        {!selected.isClosed ? (
                                            <Button appearance="subtle" size="small" icon={<DismissRegular />} onClick={() => void closeDiscussion()}>
                                                Close
                                            </Button>
                                        ) : null}
                                    </div>
                                </div>

                                <p className="gallery-description">{extractDescription(selected.body)}</p>
                                <pre className="gallery-script">{script || selected.body}</pre>

                                <div className="gallery-comment-box">
                                    <textarea
                                        rows={3}
                                        placeholder="Add a comment"
                                        value={comment}
                                        onChange={(event) => setComment(event.target.value)}
                                        disabled={!auth.authenticated}
                                    />
                                    <Button appearance="primary" size="small" onClick={() => void addComment()} disabled={!auth.authenticated || !comment.trim()}>
                                        Comment
                                    </Button>
                                </div>
                                <CommentTree comments={selected.comments ?? []} />
                            </>
                        )}
                    </section>
                </div>

                {editor ? (
                    <div className="gallery-editor">
                        <div className="gallery-editor-card">
                            <h3>{editor.id ? "Edit script" : "Share a script"}</h3>
                            <label>
                                Title
                                <input value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
                            </label>
                            <label>
                                Description
                                <textarea rows={3} value={editor.description} onChange={(event) => setEditor({ ...editor, description: event.target.value })} />
                            </label>
                            <label>
                                Script
                                <textarea rows={12} value={editor.script} onChange={(event) => setEditor({ ...editor, script: event.target.value })} />
                            </label>
                            <label>
                                Tags (comma separated)
                                <input
                                    value={editor.tags.join(", ")}
                                    onChange={(event) =>
                                        setEditor({ ...editor, tags: event.target.value.split(",").map((value) => value.trim()).filter(Boolean) })
                                    }
                                />
                            </label>
                            <div className="gallery-editor-actions">
                                <Button appearance="primary" onClick={() => void saveEditor()} disabled={!editor.title.trim() || !editor.script.trim()}>
                                    Save to gallery
                                </Button>
                                <Button appearance="subtle" onClick={() => setEditor(null)}>
                                    Cancel
                                </Button>
                            </div>
                        </div>
                    </div>
                ) : null}
            </div>
        </div>
    );
}
