import { app } from "../../scripts/app.js";

// Each node's editor iframe needs to know which graph node it belongs to so it
// can tag its /Poser3D pushes with that id. The iframe can't read this at
// creation (the node id isn't assigned until the node joins the graph), so it
// asks the host when it's ready and we answer here.
const iframeToNode = new Map();
const pendingFlushes = new Map();
const nodeRestorePending = new WeakSet();
const nodeRestoreTimers = new WeakMap();
const iframeReady = new WeakSet();

function markNodeRestorePending(node) {
    if (!node) return;
    nodeRestorePending.add(node);
    const prev = nodeRestoreTimers.get(node);
    if (prev) clearTimeout(prev);
    nodeRestoreTimers.set(node, setTimeout(() => {
        nodeRestorePending.delete(node);
        nodeRestoreTimers.delete(node);
    }, 15000));
}

function clearNodeRestorePending(node) {
    if (!node) return;
    nodeRestorePending.delete(node);
    const prev = nodeRestoreTimers.get(node);
    if (prev) clearTimeout(prev);
    nodeRestoreTimers.delete(node);
}

function postStoredSceneToIframe(node, iframe) {
    let scene = node?.properties?.poser3d_scene_state;
    if (!scene || !iframe?.contentWindow) return false;
    try {
        if (typeof scene === "string") scene = JSON.parse(scene);
        // ComfyUI stores properties in reactive proxies; clone to
        // plain JSON before posting across the iframe boundary.
        const scenePayload = JSON.parse(JSON.stringify(scene));
        markNodeRestorePending(node);
        iframe.contentWindow.postMessage({ type: "poser3d:restore_scene", scene: scenePayload }, "*");
        return true;
    } catch (err) {
        console.warn("3D Poser: ignoring invalid serialized scene state", err);
        clearNodeRestorePending(node);
        return false;
    }
}

// Floor under which the node must never shrink: the widget's min-height
// feeds litegraph's own min-size math, and the node floor is re-enforced by
// the guards below because the current frontend's Vue-side resize path never
// calls node.onResize and workflow restore bypasses it entirely.
const NODE_MIN_SIZE = [440, 480];
const DEFAULT_NODE_SIZE = [720, 1080];
const PRIOR_OUTPUT_HEAVY_DEFAULT_SIZE = [720, 840];
const EDITOR_MIN_HEIGHT = 340;

function flushAllPoser3DIframes(timeoutMs = 2500) {
    const promises = [];
    for (const [iframe] of iframeToNode) {
        if (!iframe?.isConnected || !iframe.contentWindow) continue;
        const requestId = `flush_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        promises.push(new Promise((resolve) => {
            const timer = setTimeout(() => {
                pendingFlushes.delete(requestId);
                resolve();
            }, timeoutMs);
            pendingFlushes.set(requestId, () => {
                clearTimeout(timer);
                resolve();
            });
            try {
                iframe.contentWindow.postMessage({ type: "poser3d:flush_sync", request_id: requestId }, "*");
            } catch {
                clearTimeout(timer);
                pendingFlushes.delete(requestId);
                resolve();
            }
        }));
    }
    return Promise.all(promises);
}

window.addEventListener("message", (event) => {
    if (!event.source || !event.data?.type) return;
    if (event.data.type === "poser3d:flush_done") {
        const resolver = pendingFlushes.get(event.data.request_id);
        if (resolver) {
            pendingFlushes.delete(event.data.request_id);
            resolver();
        }
        return;
    }
    for (const [iframe, node] of iframeToNode) {
        if (iframe.contentWindow !== event.source) continue;
        if (event.data.type === "poser3d:request_node_id") {
            event.source.postMessage(
                { type: "poser3d:node_id", node_id: String(node.id) },
                "*"
            );
            return;
        }
        if (event.data.type === "poser3d:request_stored_scene") {
            iframeReady.add(iframe);
            postStoredSceneToIframe(node, iframe);
            return;
        }
        if (event.data.type === "poser3d:restore_complete") {
            clearNodeRestorePending(node);
            return;
        }
        if (event.data.type === "poser3d:scene_state" && event.data.scene) {
            if (nodeRestorePending.has(node)) {
                return;
            }
            const serialized = JSON.stringify(event.data.scene);
            if (node.properties?.poser3d_scene_state !== serialized) {
                node.properties = node.properties || {};
                node.properties.poser3d_scene_state = serialized;
                node.setDirtyCanvas?.(true, true);
            }
            return;
        }
    }
});

app.registerExtension({
    name: "Poser3D.3DViewer",
    async setup() {
        if (typeof BroadcastChannel === "function" && !window.__poser3dBroadcastSyncBound) {
            window.__poser3dBroadcastSyncBound = true;
            const channel = new BroadcastChannel("poser3d-window-sync");
            channel.addEventListener("message", (event) => {
                if (event.data?.type === "poser3d:trigger_queue") {
                    app.queuePrompt?.(0, 1);
                }
            });
        }
        if (typeof app.queuePrompt === "function" && !app.__poser3dQueuePromptWrapped) {
            const origQueuePrompt = app.queuePrompt.bind(app);
            app.__poser3dQueuePromptWrapped = true;
            app.queuePrompt = async function (...args) {
                try {
                    await flushAllPoser3DIframes(2500);
                } catch (err) {
                    console.warn("3D Poser pre-queue flush skipped:", err);
                }
                return origQueuePrompt(...args);
            };
        }
    },
    async beforeRegisterNodeDef(nodeType, nodeData, app) {
        // Find our python class name
        if (nodeData.name === "Poser3D") {
            // Keep the original onNodeCreated if any
            const onNodeCreated = nodeType.prototype.onNodeCreated;

            nodeType.prototype.onNodeCreated = function () {
                const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;

                // Create an iframe to embed our natively hosted frontend
                const iframe = document.createElement("iframe");

                // Point to the native aiohttp static route we registered in __init__.py
                // Use a relative path from ComfyUI root and a timestamp to bust cache
                iframe.src = "/poser3d_ui/index.html?t=" + Date.now();
                Object.assign(iframe.style, {
                    width: "100%",
                    height: "100%",
                    border: "none",
                    borderRadius: "8px",
                    colorScheme: "inherit",
                });

                function parseHostColor(value) {
                    if (!value) return null;
                    value = value.trim();
                    let r, g, b, a = 1;
                    let m = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
                    if (m) {
                        let hex = m[1];
                        if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
                        r = parseInt(hex.slice(0, 2), 16);
                        g = parseInt(hex.slice(2, 4), 16);
                        b = parseInt(hex.slice(4, 6), 16);
                        if (hex.length === 8) a = parseInt(hex.slice(6, 8), 16) / 255;
                    } else {
                        m = value.match(/^rgba?\(([^)]+)\)$/i);
                        if (!m) return null;
                        const parts = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
                        if (parts.length < 3 || parts.slice(0, 3).some(Number.isNaN)) return null;
                        [r, g, b] = parts;
                        if (parts.length > 3 && !Number.isNaN(parts[3])) a = parts[3];
                    }
                    if (a <= 0.05) return null;
                    return { r, g, b };
                }

                function hostPaletteScheme() {
                    const rootStyle = getComputedStyle(document.documentElement);
                    const bodyStyle = document.body ? getComputedStyle(document.body) : null;
                    const samples = [
                        rootStyle.getPropertyValue("--comfy-menu-bg"),
                        rootStyle.getPropertyValue("--bg-color"),
                        bodyStyle ? bodyStyle.backgroundColor : "",
                        rootStyle.backgroundColor,
                    ];
                    for (const sample of samples) {
                        const color = parseHostColor(sample);
                        if (!color) continue;
                        const luminance = (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
                        return luminance >= 0.55 ? "light" : "dark";
                    }
                    const hostScheme = rootStyle.colorScheme || (bodyStyle && bodyStyle.colorScheme) || "";
                    if (hostScheme.includes("light") && !hostScheme.includes("dark")) return "light";
                    return "dark";
                }

                let lastScheme = "";
                function syncIframeColorScheme() {
                    const scheme = hostPaletteScheme();
                    if (scheme !== lastScheme) {
                        iframe.style.colorScheme = scheme;
                        lastScheme = scheme;
                    }
                }

                syncIframeColorScheme();
                const schemeObserver = new MutationObserver(syncIframeColorScheme);
                schemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-palette", "data-bv-theme", "data-bv-appearance"] });
                if (document.body) {
                    schemeObserver.observe(document.body, { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-palette", "data-bv-theme", "data-bv-appearance"] });
                }
                let themeSyncCleaned = false;
                const cleanupThemeSync = () => {
                    if (themeSyncCleaned) return;
                    themeSyncCleaned = true;
                    schemeObserver.disconnect();
                };

                const statusButton = document.createElement("button");
                statusButton.type = "button";
                statusButton.textContent = "Check last send";
                statusButton.title = "Query the backend memory snapshot for this node";
                Object.assign(statusButton.style, {
                    width: "100%",
                    minHeight: "24px",
                    border: "1px solid rgba(127,127,127,0.35)",
                    borderRadius: "6px",
                    background: "rgba(127,127,127,0.12)",
                    color: "inherit",
                    cursor: "pointer",
                    fontSize: "11px",
                    lineHeight: "1.25",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                });
                statusButton.addEventListener("click", async () => {
                    const idleLabel = "Check last send";
                    statusButton.disabled = true;
                    statusButton.textContent = "Checking last send…";
                    try {
                        const response = await fetch(`/Poser3D/Status?node_id=${encodeURIComponent(String(this.id))}`, { cache: "no-store" });
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        const report = await response.json();
                        const summary = report.summary || "No 3D Poser status summary available.";
                        statusButton.textContent = summary;
                        statusButton.title = [
                            summary,
                            report.sent_at ? `Sent at: ${report.sent_at}` : "Sent at: unknown",
                            report.errors?.length ? `Errors: ${report.errors.join(" | ")}` : "Errors: none",
                            report.warnings?.length ? `Warnings: ${report.warnings.join(" | ")}` : "Warnings: none",
                        ].join("\n");
                    } catch (error) {
                        statusButton.textContent = "Last-send status unavailable — restart ComfyUI?";
                        statusButton.title = `Could not query /Poser3D/Status: ${error.message}`;
                    } finally {
                        statusButton.disabled = false;
                        setTimeout(() => {
                            if (!statusButton.disabled) statusButton.textContent = idleLabel;
                        }, 8000);
                    }
                });
                this.addDOMWidget("Poser3DStatus", "button", statusButton, {
                    serialize: false,
                    hideOnZoom: false,
                    margin: 4,
                    getMinHeight: () => 24,
                    getMaxHeight: () => 24,
                });

                // Add the editor widget as a DOM widget in LiteGraph. The row is
                // growable and uncapped, so the layout hands it every pixel
                // left under the rows above — the editor fills the node's
                // content area at any size instead of clipping or floating.
                //
                // It must NOT carry a computeSize on frontends that read
                // computeLayoutSize: computeSize wins the sizing lookup and
                // pins the row to a fixed height derived from the node height,
                // which feeds back into the node's min-height math and makes
                // the node grow itself taller (the "very tall node" bug).
                const widget = this.addDOMWidget("Poser3DViewer", "iframe", iframe, {
                    serialize: false,
                    hideOnZoom: false,
                    margin: 4,
                    // Floor the editor can degrade to before the node itself
                    // must grow; no maxHeight so the row fills all spare space.
                    getMinHeight: () => EDITOR_MIN_HEIGHT,
                });

                // Store editor state in node properties rather than widgets: it
                // still serializes with the workflow, but does not become a
                // backend prompt input or visible widget row.
                iframe.addEventListener("load", () => setTimeout(() => {
                    if (this.properties?.poser3d_scene_state && !iframeReady.has(iframe)) {
                        postStoredSceneToIframe(this, iframe);
                    }
                }, 500));

                // Legacy frontends whose widget object has no
                // computeLayoutSize still size DOM rows from computeSize —
                // give that path the same "fill the space below my y offset"
                // math against the same floor.
                if (!("computeLayoutSize" in widget)) {
                    widget.computeSize = () => [
                        this.size?.[0] ?? 600,
                        Math.max((this.size?.[1] ?? 650) - (widget.y || 0) - (widget.margin ?? 0) - 4, EDITOR_MIN_HEIGHT),
                    ];
                }

                // Register the iframe so its node_id handshake can be answered
                iframeToNode.set(iframe, this);
                const releaseIframe = () => iframeToNode.delete(iframe);

                // Enforce the node size floor from every direction: min_size
                // for frontends that honor it, onResize for canvas-side
                // resizes/setSize calls, onConfigure for workflow restores
                // (which write size without firing onResize), and a
                // ResizeObserver on the iframe for Vue-side resizes that
                // bypass onResize entirely.
                this.min_size = [...NODE_MIN_SIZE];
                this.setSize([...DEFAULT_NODE_SIZE]);

                const enforceMinSize = () => {
                    const w = this.size?.[0] ?? 0;
                    const h = this.size?.[1] ?? 0;
                    if (w === PRIOR_OUTPUT_HEAVY_DEFAULT_SIZE[0] && h === PRIOR_OUTPUT_HEAVY_DEFAULT_SIZE[1]) {
                        this.setSize([...DEFAULT_NODE_SIZE]);
                        return;
                    }
                    if (w < NODE_MIN_SIZE[0] || h < NODE_MIN_SIZE[1]) {
                        this.setSize([
                            Math.max(w, NODE_MIN_SIZE[0]),
                            Math.max(h, NODE_MIN_SIZE[1]),
                        ]);
                    }
                };

                const nodeOnResize = this.onResize;
                this.onResize = function () {
                    const r = nodeOnResize ? nodeOnResize.apply(this, arguments) : undefined;
                    enforceMinSize();
                    return r;
                };

                const nodeOnConfigure = this.onConfigure;
                this.onConfigure = function () {
                    const r = nodeOnConfigure ? nodeOnConfigure.apply(this, arguments) : undefined;
                    enforceMinSize();
                    if (this.properties?.poser3d_scene_state) {
                        markNodeRestorePending(this);
                        if (iframeReady.has(iframe)) {
                            postStoredSceneToIframe(this, iframe);
                        } else {
                            setTimeout(() => postStoredSceneToIframe(this, iframe), 400);
                        }
                    }
                    return r;
                };

                const minSizeGuard = new ResizeObserver(enforceMinSize);
                minSizeGuard.observe(iframe);

                const widgetOnRemove = widget.onRemove;
                widget.onRemove = function () {
                    minSizeGuard.disconnect();
                    cleanupThemeSync();
                    releaseIframe();
                    return widgetOnRemove ? widgetOnRemove.apply(this, arguments) : undefined;
                };
                const nodeOnRemoved = this.onRemoved;
                this.onRemoved = function () {
                    minSizeGuard.disconnect();
                    cleanupThemeSync();
                    releaseIframe();
                    return nodeOnRemoved ? nodeOnRemoved.apply(this, arguments) : undefined;
                };

                return r;
            };
        }
    }
});
