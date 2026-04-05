/**
 * Canvas Chat Revamp — Main Frontend Module
 * 
 * This module serves as the new entry point for the canvas-based
 * node-graph conversation system. It will incrementally replace
 * static/script.js as components are implemented.
 * 
 * Components (to be added in subsequent tasks):
 * - CanvasManager: Pan/zoom viewport
 * - TreeEngine: In-memory tree state
 * - NodeRenderer: DOM node elements
 * - EdgeRenderer: SVG connection lines
 * - ContextAssembler: Branch path builder
 * - NodeEditor: Message composer
 * - Minimap: Overview panel
 * - CommandPalette: Ctrl+K actions
 * - Sidebar: Chat list/models/notes
 */

// Module initialization — components will be wired here in Task 13
(function () {
    'use strict';

    /**
     * TreeEngine — In-memory tree state manager.
     * Single source of truth for conversation structure.
     * Uses a flat Map with parent_id references for O(1) node lookup.
     */
    class TreeEngine {
        constructor() {
            /** @type {Map<string, object>} nodeId → TreeNode */
            this.nodes = new Map();
            /** @type {string|null} */
            this.rootId = null;
        }

        /**
         * Add a node to the tree.
         * If the node has no parent_id, it becomes the root.
         * @param {object} node - TreeNode with at minimum { id, parent_id, role, content }
         */
        addNode(node) {
            if (!node || !node.id) return;
            if (node.parent_id === null || node.parent_id === undefined) {
                this.rootId = node.id;
            }
            this.nodes.set(node.id, node);
        }

        /**
         * Get a node by id.
         * @param {string} nodeId
         * @returns {object|null}
         */
        getNode(nodeId) {
            return this.nodes.get(nodeId) || null;
        }

        /**
         * Get all direct children of a node.
         * @param {string} nodeId
         * @returns {object[]}
         */
        getChildren(nodeId) {
            const children = [];
            for (const node of this.nodes.values()) {
                if (node.parent_id === nodeId) {
                    children.push(node);
                }
            }
            return children;
        }

        /**
         * Get the parent of a node.
         * @param {string} nodeId
         * @returns {object|null}
         */
        getParent(nodeId) {
            const node = this.nodes.get(nodeId);
            if (!node || node.parent_id === null || node.parent_id === undefined) return null;
            return this.nodes.get(node.parent_id) || null;
        }

        /**
         * Remove a node and all its descendants from the tree.
         * @param {string} nodeId
         */
        removeNode(nodeId) {
            const descendants = this.getAllDescendants(nodeId);
            // Remove all descendants first
            for (const desc of descendants) {
                this.nodes.delete(desc.id);
                if (desc.id === this.rootId) {
                    this.rootId = null;
                }
            }
            // Remove the node itself
            if (this.nodes.has(nodeId)) {
                if (nodeId === this.rootId) {
                    this.rootId = null;
                }
                this.nodes.delete(nodeId);
            }
        }

        /**
         * Walk parent chain from a node to the root, return in root-first order.
         * @param {string} nodeId
         * @returns {object[]} Array of nodes from root to nodeId
         */
        getBranchPath(nodeId) {
            const path = [];
            let current = this.nodes.get(nodeId);
            while (current) {
                path.push(current);
                if (current.parent_id === null || current.parent_id === undefined) break;
                current = this.nodes.get(current.parent_id);
            }
            path.reverse();
            return path;
        }

        /**
         * Get all descendants of a node (not including the node itself).
         * Uses BFS to collect all children recursively.
         * @param {string} nodeId
         * @returns {object[]}
         */
        getAllDescendants(nodeId) {
            const descendants = [];
            const queue = [nodeId];
            while (queue.length > 0) {
                const currentId = queue.shift();
                const children = this.getChildren(currentId);
                for (const child of children) {
                    descendants.push(child);
                    queue.push(child.id);
                }
            }
            return descendants;
        }

        /**
         * Generate a simple UUID v4 string.
         * Uses crypto.randomUUID() if available, otherwise falls back to a manual implementation.
         * @returns {string}
         */
        static generateId() {
            if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
                return crypto.randomUUID();
            }
            // Fallback for environments without crypto.randomUUID
            return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
                const r = (Math.random() * 16) | 0;
                const v = c === 'x' ? r : (r & 0x3) | 0x8;
                return v.toString(16);
            });
        }

        /**
         * Serialize the tree to JSON (v2 format).
         * @param {object} [metadata] - Optional metadata: { id, title, folder_name, created_at, updated_at }
         * @returns {object} JSON-serializable object with format_version: 2 and nodes array
         */
        toJSON(metadata = {}) {
            const nodes = [];
            for (const node of this.nodes.values()) {
                nodes.push({ ...node });
            }
            return {
                id: metadata.id || null,
                title: metadata.title || '',
                folder_name: metadata.folder_name || null,
                format_version: 2,
                created_at: metadata.created_at || null,
                updated_at: metadata.updated_at || null,
                nodes,
            };
        }

        /**
         * Deserialize from JSON. Auto-detects v1 (messages) vs v2 (nodes) format.
         * If v1 format is detected, auto-converts via fromLinearChat.
         * @param {object} data - Parsed JSON object
         */
        fromJSON(data) {
            if (!data || typeof data !== 'object') return;

            // Auto-detect: v2 has "nodes", v1 has "messages"
            if (Array.isArray(data.nodes)) {
                // v2 tree format — load nodes directly
                this.nodes = new Map();
                this.rootId = null;
                for (const node of data.nodes) {
                    this.addNode(node);
                }
            } else if (Array.isArray(data.messages)) {
                // v1 linear format — convert via fromLinearChat
                this.fromLinearChat(data);
            }
        }

        /**
         * Convert a legacy v1 linear chat to tree nodes.
         * Creates a single-branch chain where each message becomes a node
         * with parent_id pointing to the previous node.
         * @param {object} data - Legacy chat object with { messages: [{role, content}, ...], ... }
         */
        fromLinearChat(data) {
            if (!data || !Array.isArray(data.messages)) return;

            this.nodes = new Map();
            this.rootId = null;

            let prevId = null;
            for (let i = 0; i < data.messages.length; i++) {
                const msg = data.messages[i];
                const nodeId = TreeEngine.generateId();
                const node = {
                    id: nodeId,
                    parent_id: prevId,
                    role: msg.role,
                    content: msg.content,
                    model: msg.model || null,
                    provider: msg.provider || null,
                    timestamp: data.created_at || null,
                    position: { x: 0, y: i * 150 },
                    collapsed: false,
                    selected_response: null,
                };
                this.addNode(node);
                prevId = nodeId;
            }
        }

        /**
         * Compute auto-layout positions using Dagre.js (top-down tree).
         * Creates a dagre graph from the current tree, runs layout, and
         * returns a Map of nodeId → {x, y} positions.
         * @returns {Map<string, {x: number, y: number}>}
         */
        computeLayout() {
            const g = new dagre.graphlib.Graph();
            g.setGraph({ rankdir: 'TB', ranksep: 150, nodesep: 250 });
            g.setDefaultEdgeLabel(() => ({}));

            for (const node of this.nodes.values()) {
                g.setNode(node.id, { width: 280, height: 100 });
            }

            for (const node of this.nodes.values()) {
                if (node.parent_id !== null && node.parent_id !== undefined) {
                    g.setEdge(node.parent_id, node.id);
                }
            }

            dagre.layout(g);

            const positions = new Map();
            for (const nodeId of this.nodes.keys()) {
                const dagreNode = g.node(nodeId);
                positions.set(nodeId, { x: dagreNode.x, y: dagreNode.y });
            }
            return positions;
        }

        /**
         * Get all leaf nodes (nodes with no children).
         * @returns {object[]}
         */
        getLeaves() {
            // Build a set of all node ids that are someone's parent
            const parentIds = new Set();
            for (const node of this.nodes.values()) {
                if (node.parent_id !== null && node.parent_id !== undefined) {
                    parentIds.add(node.parent_id);
                }
            }
            const leaves = [];
            for (const node of this.nodes.values()) {
                if (!parentIds.has(node.id)) {
                    leaves.push(node);
                }
            }
            return leaves;
        }
    }

    // Expose TreeEngine globally for other modules and tests
    window.TreeEngine = TreeEngine;

    /**
     * ContextAssembler — Builds the message array to send to the LLM from a branch path.
     * Walks the tree from root to a target node, assembles {role, content} messages,
     * handles multi-response nodes via selected_response, and supports token-based truncation.
     */
    class ContextAssembler {
        /**
         * @param {TreeEngine} treeEngine - The tree engine instance to read branch paths from
         */
        constructor(treeEngine) {
            this.treeEngine = treeEngine;
        }

        /**
         * Assemble the conversation context for a given node by walking its branch path.
         * For multi-response nodes (those with a `responses` array), uses the
         * `selected_response` index to pick the correct response content.
         * @param {string} nodeId - The target node to assemble context for
         * @returns {Array<{role: string, content: string}>} Messages in root-first order
         */
        assembleBranchContext(nodeId) {
            const path = this.treeEngine.getBranchPath(nodeId);
            const messages = [];

            for (const node of path) {
                let content = node.content;

                // Handle multi-response nodes: use selected_response index
                if (Array.isArray(node.responses) && node.responses.length > 0) {
                    const selectedIdx = (typeof node.selected_response === 'number')
                        ? node.selected_response
                        : 0;
                    const clampedIdx = Math.max(0, Math.min(selectedIdx, node.responses.length - 1));
                    content = node.responses[clampedIdx].content;
                }

                messages.push({
                    role: node.role,
                    content: content || '',
                });
            }

            return messages;
        }

        /**
         * Estimate the token count for an array of messages.
         * Uses a simple heuristic: count all words across messages, multiply by 1.3.
         * @param {Array<{role: string, content: string}>} messages
         * @returns {number} Estimated token count
         */
        estimateTokenCount(messages) {
            let wordCount = 0;
            for (const msg of messages) {
                const text = msg.content || '';
                // Split on whitespace, filter out empty strings
                const words = text.split(/\s+/).filter(w => w.length > 0);
                wordCount += words.length;
            }
            return Math.ceil(wordCount * 1.3);
        }

        /**
         * Truncate messages to fit within a token limit.
         * Preserves the first message (system prompt) and the most recent messages.
         * Drops the oldest middle messages to fit within the limit.
         * @param {Array<{role: string, content: string}>} messages
         * @param {number} limit - Maximum estimated token count
         * @returns {Array<{role: string, content: string}>} Truncated messages
         */
        truncateToTokenLimit(messages, limit) {
            if (messages.length === 0) return [];

            // If already within limit, return as-is
            if (this.estimateTokenCount(messages) <= limit) {
                return [...messages];
            }

            // Preserve the first message (system prompt)
            const first = messages[0];
            const firstTokens = this.estimateTokenCount([first]);

            // If even the first message exceeds the limit, return just it
            if (firstTokens >= limit) {
                return [first];
            }

            // Build from the end: keep first message + as many recent messages as fit
            let remainingBudget = limit - firstTokens;
            const recentMessages = [];

            for (let i = messages.length - 1; i >= 1; i--) {
                const msgTokens = this.estimateTokenCount([messages[i]]);
                if (msgTokens <= remainingBudget) {
                    recentMessages.unshift(messages[i]);
                    remainingBudget -= msgTokens;
                } else {
                    break;
                }
            }

            return [first, ...recentMessages];
        }
    }

    // Expose ContextAssembler globally for other modules and tests
    window.ContextAssembler = ContextAssembler;

    /**
     * CanvasManager — Manages the 2D viewport transform (pan, zoom) on a container div.
     * Provides coordinate transforms between screen space and canvas space,
     * zoom centered on cursor, keyboard zoom controls, and smooth centering on nodes.
     *
     * State: offsetX, offsetY (pan), scale (zoom level clamped to [0.1, 3.0]).
     * Does NOT wire event listeners — that is handled externally (Task 14.2).
     */
    class CanvasManager {
        /** @type {number} Minimum allowed scale */
        static MIN_SCALE = 0.1;
        /** @type {number} Maximum allowed scale */
        static MAX_SCALE = 3.0;
        /** @type {number} Zoom step multiplier for keyboard zoom in/out */
        static ZOOM_STEP = 0.1;

        /**
         * @param {HTMLElement} containerEl - The canvas container DOM element (.canvas-container)
         */
        constructor(containerEl) {
            /** @type {HTMLElement} */
            this.containerEl = containerEl;
            /** @type {HTMLElement|null} The inner surface that receives CSS transforms */
            this.surfaceEl = containerEl
                ? containerEl.querySelector('.canvas-surface') || null
                : null;

            /** @type {number} Pan offset X in screen pixels */
            this.offsetX = 0;
            /** @type {number} Pan offset Y in screen pixels */
            this.offsetY = 0;
            /** @type {number} Zoom scale, clamped to [MIN_SCALE, MAX_SCALE] */
            this.scale = 1;

            /** @type {number|null} Animation frame id for centerOnNode */
            this._animationFrameId = null;
        }

        // --- Helpers ---

        /**
         * Return val if it is a finite number, otherwise return fallback.
         * Guards against NaN and Infinity.
         * @param {number} val
         * @param {number} fallback
         * @returns {number}
         */
        _safeNum(val, fallback) {
            return Number.isFinite(val) ? val : fallback;
        }

        /**
         * Clamp scale to [MIN_SCALE, MAX_SCALE].
         * @param {number} s
         * @returns {number}
         */
        _clampScale(s) {
            s = this._safeNum(s, 1);
            return Math.min(CanvasManager.MAX_SCALE, Math.max(CanvasManager.MIN_SCALE, s));
        }

        // --- Core transform methods ---

        /**
         * Translate the viewport by (dx, dy) in screen pixels.
         * @param {number} dx
         * @param {number} dy
         */
        pan(dx, dy) {
            dx = this._safeNum(dx, 0);
            dy = this._safeNum(dy, 0);
            this.offsetX = this._safeNum(this.offsetX + dx, 0);
            this.offsetY = this._safeNum(this.offsetY + dy, 0);
            this.applyTransform();
        }

        /**
         * Zoom by delta centered on a screen point (centerX, centerY).
         * Preserves the canvas-space point under the cursor:
         *   1. Convert screen point to canvas coords before zoom
         *   2. Apply new scale
         *   3. Adjust offset so the canvas point maps back to the same screen point
         *
         * @param {number} delta - Positive to zoom in, negative to zoom out
         * @param {number} centerX - Screen X coordinate to zoom toward
         * @param {number} centerY - Screen Y coordinate to zoom toward
         */
        zoom(delta, centerX, centerY) {
            delta = this._safeNum(delta, 0);
            centerX = this._safeNum(centerX, 0);
            centerY = this._safeNum(centerY, 0);

            const oldScale = this.scale;
            const newScale = this._clampScale(oldScale + delta);

            // If scale didn't change (already at boundary), nothing to do
            if (newScale === oldScale) return;

            // Adjust offset to keep the point under cursor stable:
            // newOffset = oldOffset - (screenPoint - oldOffset) * (newScale/oldScale - 1)
            const ratio = newScale / oldScale - 1;
            this.offsetX = this._safeNum(
                this.offsetX - (centerX - this.offsetX) * ratio,
                0
            );
            this.offsetY = this._safeNum(
                this.offsetY - (centerY - this.offsetY) * ratio,
                0
            );
            this.scale = newScale;
            this.applyTransform();
        }

        /**
         * Reset zoom to scale=1 and offset to (0, 0).
         */
        resetZoom() {
            this.offsetX = 0;
            this.offsetY = 0;
            this.scale = 1;
            this.applyTransform();
        }

        /**
         * Zoom in by one step, centered on the viewport center.
         */
        zoomIn() {
            const rect = this._getContainerRect();
            this.zoom(CanvasManager.ZOOM_STEP, rect.width / 2, rect.height / 2);
        }

        /**
         * Zoom out by one step, centered on the viewport center.
         */
        zoomOut() {
            const rect = this._getContainerRect();
            this.zoom(-CanvasManager.ZOOM_STEP, rect.width / 2, rect.height / 2);
        }

        // --- Coordinate transforms ---

        /**
         * Convert screen coordinates to canvas coordinates.
         * canvas = (screen - offset) / scale
         * @param {number} screenX
         * @param {number} screenY
         * @returns {{x: number, y: number}}
         */
        screenToCanvas(screenX, screenY) {
            screenX = this._safeNum(screenX, 0);
            screenY = this._safeNum(screenY, 0);
            const x = this._safeNum((screenX - this.offsetX) / this.scale, 0);
            const y = this._safeNum((screenY - this.offsetY) / this.scale, 0);
            return { x, y };
        }

        /**
         * Convert canvas coordinates to screen coordinates.
         * screen = canvas * scale + offset
         * @param {number} canvasX
         * @param {number} canvasY
         * @returns {{x: number, y: number}}
         */
        canvasToScreen(canvasX, canvasY) {
            canvasX = this._safeNum(canvasX, 0);
            canvasY = this._safeNum(canvasY, 0);
            const x = this._safeNum(canvasX * this.scale + this.offsetX, 0);
            const y = this._safeNum(canvasY * this.scale + this.offsetY, 0);
            return { x, y };
        }

        // --- Viewport ---

        /**
         * Get the bounding rect of the container element.
         * Returns a fallback {width: 800, height: 600} if the element has no size.
         * @returns {{width: number, height: number}}
         */
        _getContainerRect() {
            if (this.containerEl && typeof this.containerEl.getBoundingClientRect === 'function') {
                const r = this.containerEl.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) {
                    return { width: r.width, height: r.height };
                }
            }
            return { width: 800, height: 600 };
        }

        /**
         * Get the visible area in canvas coordinates.
         * @returns {{x: number, y: number, width: number, height: number}}
         */
        getViewportBounds() {
            const rect = this._getContainerRect();
            const topLeft = this.screenToCanvas(0, 0);
            const w = this._safeNum(rect.width / this.scale, 0);
            const h = this._safeNum(rect.height / this.scale, 0);
            return {
                x: topLeft.x,
                y: topLeft.y,
                width: w,
                height: h,
            };
        }

        // --- CSS transform ---

        /**
         * Apply the current offset and scale as a CSS transform on the surface element.
         * Uses translate + scale with transform-origin 0 0.
         */
        applyTransform() {
            if (!this.surfaceEl) return;
            this.surfaceEl.style.transform =
                `translate(${this.offsetX}px, ${this.offsetY}px) scale(${this.scale})`;
        }

        // --- Center on node ---

        /**
         * Animate the viewport to center on a specific node.
         * Requires the node's DOM element to exist inside the surface so we can
         * read its position. Falls back to the node's data position if a
         * getNodePosition callback is provided.
         *
         * @param {string} nodeId - The id of the node to center on
         * @param {object} [options]
         * @param {function} [options.getNodePosition] - (nodeId) => {x, y} callback to get node canvas position
         * @param {number} [options.duration] - Animation duration in ms (default 300)
         */
        centerOnNode(nodeId, options = {}) {
            const duration = this._safeNum(options.duration, 300);
            let targetX, targetY;

            // Try to get position from callback
            if (typeof options.getNodePosition === 'function') {
                const pos = options.getNodePosition(nodeId);
                if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
                    targetX = pos.x;
                    targetY = pos.y;
                }
            }

            // Try to get position from DOM element
            if (targetX === undefined && this.surfaceEl) {
                const el = this.surfaceEl.querySelector(`[data-node-id="${nodeId}"]`);
                if (el) {
                    targetX = parseFloat(el.style.left) || 0;
                    targetY = parseFloat(el.style.top) || 0;
                }
            }

            // If we still don't have a position, bail out
            if (targetX === undefined || targetY === undefined) return;

            targetX = this._safeNum(targetX, 0);
            targetY = this._safeNum(targetY, 0);

            const rect = this._getContainerRect();
            // Desired offset: center the target canvas point in the viewport
            const goalOffsetX = rect.width / 2 - targetX * this.scale;
            const goalOffsetY = rect.height / 2 - targetY * this.scale;

            // If duration is 0 or very small, snap immediately
            if (duration <= 0) {
                this.offsetX = this._safeNum(goalOffsetX, 0);
                this.offsetY = this._safeNum(goalOffsetY, 0);
                this.applyTransform();
                return;
            }

            // Animate with requestAnimationFrame
            const startOffsetX = this.offsetX;
            const startOffsetY = this.offsetY;
            const startTime = performance.now();

            // Cancel any in-progress animation
            if (this._animationFrameId !== null) {
                cancelAnimationFrame(this._animationFrameId);
            }

            const animate = (now) => {
                const elapsed = now - startTime;
                const t = Math.min(elapsed / duration, 1);
                // Ease-out cubic
                const ease = 1 - Math.pow(1 - t, 3);

                this.offsetX = this._safeNum(
                    startOffsetX + (goalOffsetX - startOffsetX) * ease,
                    goalOffsetX
                );
                this.offsetY = this._safeNum(
                    startOffsetY + (goalOffsetY - startOffsetY) * ease,
                    goalOffsetY
                );
                this.applyTransform();

                if (t < 1) {
                    this._animationFrameId = requestAnimationFrame(animate);
                } else {
                    this._animationFrameId = null;
                }
            };

            this._animationFrameId = requestAnimationFrame(animate);
        }
    }

    // Expose CanvasManager globally for other modules and tests
    window.CanvasManager = CanvasManager;

    console.log('[canvas] Canvas module loaded');
})();
