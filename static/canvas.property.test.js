/**
 * Property-based tests for Canvas Chat Revamp
 * Uses fast-check for property-based testing with vitest
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';

// Load the IIFE which sets window.TreeEngine
globalThis.window = globalThis.window || globalThis;

// Provide dagre global before importing canvas.js
const dagreLib = await import('dagre');
globalThis.dagre = dagreLib.default || dagreLib;

await import('./canvas.js');
const TreeEngine = window.TreeEngine;

// --- Custom Generators ---

/**
 * Generate a random valid conversation tree as an array of node objects.
 * Guarantees: single root (parent_id=null), all parent_ids reference existing nodes, no cycles.
 */
function arbValidTree({ minNodes = 1, maxNodes = 20 } = {}) {
    return fc.integer({ min: minNodes, max: maxNodes }).chain((nodeCount) => {
        // Generate parent indices for each non-root node (index into previous nodes)
        const parentIndicesArb = nodeCount > 1
            ? fc.tuple(...Array.from({ length: nodeCount - 1 }, (_, i) => fc.integer({ min: 0, max: i })))
            : fc.constant([]);

        return fc.tuple(
            fc.uniqueArray(fc.uuid(), { minLength: nodeCount, maxLength: nodeCount }),
            fc.array(
                fc.record({
                    role: fc.constantFrom('user', 'assistant', 'system'),
                    content: fc.string({ minLength: 0, maxLength: 200 }),
                    model: fc.option(fc.constantFrom('gpt-4.1', 'claude-3', 'gemini-pro'), { nil: null }),
                    provider: fc.option(fc.constantFrom('openai', 'anthropic', 'google'), { nil: null }),
                    collapsed: fc.boolean(),
                }),
                { minLength: nodeCount, maxLength: nodeCount }
            ),
            parentIndicesArb
        ).map(([ids, nodeData, parentIndices]) => {
            const nodes = [];
            for (let i = 0; i < nodeCount; i++) {
                const parent_id = i === 0 ? null : ids[parentIndices[i - 1]];
                nodes.push({
                    id: ids[i],
                    parent_id,
                    role: nodeData[i].role,
                    content: nodeData[i].content,
                    model: nodeData[i].model,
                    provider: nodeData[i].provider,
                    timestamp: new Date().toISOString(),
                    position: { x: 0, y: i * 150 },
                    collapsed: nodeData[i].collapsed,
                    selected_response: null,
                });
            }
            return nodes;
        });
    });
}

// Feature: canvas-chat-revamp, Property 8: Adding a child node to any tree preserves structure
describe('Property 8: Adding a child node to any tree preserves structure', () => {
    // **Validates: Requirements 3.3, 3.4**
    it('adding a child node increases count by 1, sets correct parent_id, appears in parent children, and leaves other nodes unchanged', () => {
        fc.assert(
            fc.property(
                arbValidTree({ minNodes: 1, maxNodes: 20 }),
                fc.uuid(),
                fc.constantFrom('user', 'assistant', 'system'),
                fc.string({ minLength: 0, maxLength: 200 }),
                (treeNodes, newNodeId, role, content) => {
                    // Skip if newNodeId collides with an existing id
                    if (treeNodes.some(n => n.id === newNodeId)) return;

                    // Build the tree
                    const engine = new TreeEngine();
                    for (const node of treeNodes) {
                        engine.addNode(node);
                    }

                    const originalCount = engine.nodes.size;

                    // Snapshot all original nodes (deep copy of relevant fields)
                    const originalSnapshot = new Map();
                    for (const [id, node] of engine.nodes) {
                        originalSnapshot.set(id, {
                            id: node.id,
                            parent_id: node.parent_id,
                            role: node.role,
                            content: node.content,
                        });
                    }

                    // Pick a random existing node as parent
                    const existingIds = Array.from(engine.nodes.keys());
                    const parentId = existingIds[Math.floor(Math.random() * existingIds.length)];

                    // Add new child node
                    const newNode = {
                        id: newNodeId,
                        parent_id: parentId,
                        role,
                        content,
                        model: null,
                        provider: null,
                        timestamp: new Date().toISOString(),
                        position: { x: 0, y: 0 },
                        collapsed: false,
                        selected_response: null,
                    };
                    engine.addNode(newNode);

                    // (a) Total node count increased by 1
                    expect(engine.nodes.size).toBe(originalCount + 1);

                    // (b) New node's parent_id is the chosen parent
                    const addedNode = engine.getNode(newNodeId);
                    expect(addedNode).not.toBeNull();
                    expect(addedNode.parent_id).toBe(parentId);

                    // (c) New node appears in parent's children list
                    const parentChildren = engine.getChildren(parentId);
                    const childIds = parentChildren.map(c => c.id);
                    expect(childIds).toContain(newNodeId);

                    // (d) All other nodes and their relationships are unchanged
                    for (const [id, original] of originalSnapshot) {
                        const current = engine.getNode(id);
                        expect(current).not.toBeNull();
                        expect(current.id).toBe(original.id);
                        expect(current.parent_id).toBe(original.parent_id);
                        expect(current.role).toBe(original.role);
                        expect(current.content).toBe(original.content);
                    }
                }
            ),
            { numRuns: 100 }
        );
    });
});

// Feature: canvas-chat-revamp, Property 16: Tree serialization round trip
describe('Property 16: Tree serialization round trip', () => {
    // **Validates: Requirements 7.1, 7.2, 7.5**
    it('serializing to JSON and deserializing back produces identical tree structure', () => {
        fc.assert(
            fc.property(arbValidTree({ minNodes: 1, maxNodes: 30 }), (treeNodes) => {
                // Load nodes into a TreeEngine
                const engine1 = new TreeEngine();
                for (const node of treeNodes) {
                    engine1.addNode(node);
                }

                // Serialize to JSON
                const json = engine1.toJSON({ id: 'test-chat', title: 'Round Trip Test' });

                // Deserialize into a new TreeEngine
                const engine2 = new TreeEngine();
                engine2.fromJSON(json);

                // Verify identical node count
                expect(engine2.nodes.size).toBe(engine1.nodes.size);

                // Verify identical node ids
                const ids1 = new Set(engine1.nodes.keys());
                const ids2 = new Set(engine2.nodes.keys());
                expect(ids2).toEqual(ids1);

                // Verify identical parent-child relationships and content for every node
                for (const [nodeId, node1] of engine1.nodes) {
                    const node2 = engine2.getNode(nodeId);
                    expect(node2).not.toBeNull();
                    expect(node2.parent_id).toBe(node1.parent_id);
                    expect(node2.role).toBe(node1.role);
                    expect(node2.content).toBe(node1.content);
                    expect(node2.model).toBe(node1.model);
                    expect(node2.provider).toBe(node1.provider);
                    expect(node2.collapsed).toBe(node1.collapsed);
                    expect(node2.selected_response).toBe(node1.selected_response);
                }

                // Verify root is preserved
                expect(engine2.rootId).toBe(engine1.rootId);

                // Verify children relationships match
                for (const nodeId of engine1.nodes.keys()) {
                    const children1 = engine1.getChildren(nodeId).map(c => c.id).sort();
                    const children2 = engine2.getChildren(nodeId).map(c => c.id).sort();
                    expect(children2).toEqual(children1);
                }
            }),
            { numRuns: 100 }
        );
    });
});

// Feature: canvas-chat-revamp, Property 9: Deleting a node removes it and all descendants
describe('Property 9: Deleting a node removes it and all descendants', () => {
    // **Validates: Requirements 3.6**
    it('deleting a non-root node removes it and all descendants, leaves others unchanged, and parent no longer lists it as child', () => {
        fc.assert(
            fc.property(
                arbValidTree({ minNodes: 2, maxNodes: 20 }),
                (treeNodes) => {
                    // Build the tree
                    const engine = new TreeEngine();
                    for (const node of treeNodes) {
                        engine.addNode(node);
                    }

                    const originalCount = engine.nodes.size;

                    // Pick a random non-root node to delete
                    const nonRootNodes = treeNodes.filter(n => n.parent_id !== null);
                    if (nonRootNodes.length === 0) return; // skip if no non-root nodes
                    const targetNode = nonRootNodes[Math.floor(Math.random() * nonRootNodes.length)];
                    const targetId = targetNode.id;
                    const parentId = targetNode.parent_id;

                    // Collect descendants before deletion
                    const descendants = engine.getAllDescendants(targetId);
                    const descendantIds = new Set(descendants.map(d => d.id));

                    // Set of all node ids that should be removed (target + descendants)
                    const removedIds = new Set([targetId, ...descendantIds]);

                    // Snapshot all nodes that should survive (deep copy of relevant fields)
                    const survivorSnapshot = new Map();
                    for (const [id, node] of engine.nodes) {
                        if (!removedIds.has(id)) {
                            survivorSnapshot.set(id, {
                                id: node.id,
                                parent_id: node.parent_id,
                                role: node.role,
                                content: node.content,
                            });
                        }
                    }

                    // Perform deletion
                    engine.removeNode(targetId);

                    // (a) The deleted node is gone
                    expect(engine.getNode(targetId)).toBeNull();

                    // (b) All descendants are gone
                    for (const descId of descendantIds) {
                        expect(engine.getNode(descId)).toBeNull();
                    }

                    // (c) Total node count decreased by exactly the removed count
                    expect(engine.nodes.size).toBe(originalCount - removedIds.size);

                    // (d) All surviving nodes are unchanged
                    for (const [id, original] of survivorSnapshot) {
                        const current = engine.getNode(id);
                        expect(current).not.toBeNull();
                        expect(current.id).toBe(original.id);
                        expect(current.parent_id).toBe(original.parent_id);
                        expect(current.role).toBe(original.role);
                        expect(current.content).toBe(original.content);
                    }

                    // (e) Parent of deleted node no longer lists it as a child
                    if (parentId !== null) {
                        const parentChildren = engine.getChildren(parentId);
                        const childIds = parentChildren.map(c => c.id);
                        expect(childIds).not.toContain(targetId);
                    }
                }
            ),
            { numRuns: 100 }
        );
    });
});

// Feature: canvas-chat-revamp, Property 10: Branch path is exactly root-to-node ancestor chain
describe('Property 10: Branch path is exactly root-to-node ancestor chain', () => {
    // **Validates: Requirements 4.1, 4.2, 4.4**
    it('for any node, getBranchPath returns [root, ..., node] with correct parent_id chain and no extra nodes', () => {
        fc.assert(
            fc.property(
                arbValidTree({ minNodes: 1, maxNodes: 20 }),
                (treeNodes) => {
                    // Build the tree
                    const engine = new TreeEngine();
                    for (const node of treeNodes) {
                        engine.addNode(node);
                    }

                    // Pick a random node from the tree
                    const allIds = Array.from(engine.nodes.keys());
                    const targetId = allIds[Math.floor(Math.random() * allIds.length)];

                    // Get the branch path
                    const path = engine.getBranchPath(targetId);

                    // (a) Path must not be empty
                    expect(path.length).toBeGreaterThan(0);

                    // (b) First element is the root (parent_id is null)
                    expect(path[0].parent_id).toBeNull();
                    expect(path[0].id).toBe(engine.rootId);

                    // (c) Last element is the target node
                    expect(path[path.length - 1].id).toBe(targetId);

                    // (d) Each element's parent_id equals the previous element's id
                    for (let i = 1; i < path.length; i++) {
                        expect(path[i].parent_id).toBe(path[i - 1].id);
                    }

                    // (e) No duplicates in the path
                    const pathIds = path.map(n => n.id);
                    const uniquePathIds = new Set(pathIds);
                    expect(uniquePathIds.size).toBe(path.length);

                    // (f) Every node in the path is a direct ancestor of the target
                    //     Verify by independently walking from target to root
                    const expectedAncestors = new Set();
                    let current = engine.getNode(targetId);
                    while (current) {
                        expectedAncestors.add(current.id);
                        if (current.parent_id === null || current.parent_id === undefined) break;
                        current = engine.getNode(current.parent_id);
                    }

                    // Path should contain exactly the ancestor chain, no extra nodes
                    expect(uniquePathIds.size).toBe(expectedAncestors.size);
                    for (const nodeId of pathIds) {
                        expect(expectedAncestors.has(nodeId)).toBe(true);
                    }
                }
            ),
            { numRuns: 100 }
        );
    });
});

// --- ContextAssembler access ---
const ContextAssembler = window.ContextAssembler;

// Feature: canvas-chat-revamp, Property 11: Token truncation preserves system prompt and recent messages
describe('Property 11: Token truncation preserves system prompt and recent messages', () => {
    // **Validates: Requirements 4.5**

    /**
     * Generator for a message array where the first message is a system prompt,
     * followed by alternating user/assistant messages with random content.
     */
    function arbBranchMessages({ minExtra = 1, maxExtra = 30 } = {}) {
        return fc.integer({ min: minExtra, max: maxExtra }).chain((extraCount) => {
            return fc.tuple(
                // System prompt content
                fc.string({ minLength: 1, maxLength: 200 }),
                // Extra messages (user/assistant alternating)
                fc.array(
                    fc.string({ minLength: 1, maxLength: 200 }),
                    { minLength: extraCount, maxLength: extraCount }
                )
            ).map(([systemContent, extraContents]) => {
                const messages = [{ role: 'system', content: systemContent }];
                for (let i = 0; i < extraContents.length; i++) {
                    messages.push({
                        role: i % 2 === 0 ? 'user' : 'assistant',
                        content: extraContents[i],
                    });
                }
                return messages;
            });
        });
    }

    it('truncation preserves system prompt first, recent messages, total tokens under limit, and messages are an ordered subset', () => {
        fc.assert(
            fc.property(
                arbBranchMessages({ minExtra: 1, maxExtra: 30 }),
                // Token limit: at least enough for the system prompt alone (min 2 tokens worth)
                fc.integer({ min: 2, max: 5000 }),
                (messages, limit) => {
                    // Build a minimal tree with a single branch so we can use ContextAssembler
                    const engine = new TreeEngine();
                    const assembler = new ContextAssembler(engine);

                    const result = assembler.truncateToTokenLimit(messages, limit);

                    // (a) System prompt is the first message if any messages are returned
                    if (result.length > 0) {
                        expect(result[0].role).toBe('system');
                        expect(result[0].content).toBe(messages[0].content);
                    }

                    // (b) Total estimated tokens do not exceed the limit
                    const totalTokens = assembler.estimateTokenCount(result);
                    expect(totalTokens).toBeLessThanOrEqual(limit);

                    // (c) Recent messages are preserved: the tail of the result (excluding system prompt)
                    //     should be a contiguous suffix of the original messages (excluding system prompt)
                    if (result.length > 1) {
                        const resultTail = result.slice(1);
                        const originalTail = messages.slice(1);

                        // The result tail should match the last resultTail.length messages from originalTail
                        const expectedStart = originalTail.length - resultTail.length;
                        expect(expectedStart).toBeGreaterThanOrEqual(0);

                        for (let i = 0; i < resultTail.length; i++) {
                            expect(resultTail[i].role).toBe(originalTail[expectedStart + i].role);
                            expect(resultTail[i].content).toBe(originalTail[expectedStart + i].content);
                        }
                    }

                    // (d) All messages in result are a subset of the original, in order
                    let searchFrom = 0;
                    for (const msg of result) {
                        let found = false;
                        for (let j = searchFrom; j < messages.length; j++) {
                            if (messages[j].role === msg.role && messages[j].content === msg.content) {
                                searchFrom = j + 1;
                                found = true;
                                break;
                            }
                        }
                        expect(found).toBe(true);
                    }
                }
            ),
            { numRuns: 100 }
        );
    });
});

// --- Legacy Chat Generator ---

/**
 * Generate a random v1 (legacy) chat object with 1-50 messages.
 * Messages alternate user/assistant roles starting with user.
 * Returns { messages: [{role, content}, ...], created_at, ... }
 */
function arbLegacyChat({ minMessages = 1, maxMessages = 50 } = {}) {
    return fc.integer({ min: minMessages, max: maxMessages }).chain((msgCount) => {
        return fc.tuple(
            fc.array(
                fc.string({ minLength: 0, maxLength: 300 }),
                { minLength: msgCount, maxLength: msgCount }
            ),
            fc.uuid(),
            fc.option(fc.string({ minLength: 1, maxLength: 50 }), { nil: null }),
        ).map(([contents, chatId, title]) => {
            const messages = [];
            for (let i = 0; i < msgCount; i++) {
                messages.push({
                    role: i % 2 === 0 ? 'user' : 'assistant',
                    content: contents[i],
                });
            }
            return {
                id: chatId,
                title: title || 'Legacy Chat',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                messages,
            };
        });
    });
}

// Feature: canvas-chat-revamp, Property 17: Legacy linear chat converts to valid single-branch tree
describe('Property 17: Legacy linear chat converts to valid single-branch tree', () => {
    // **Validates: Requirements 7.3**
    it('converting a v1 linear chat produces N nodes in a single chain with matching roles/content and format_version=2', () => {
        fc.assert(
            fc.property(arbLegacyChat({ minMessages: 1, maxMessages: 50 }), (legacyChat) => {
                const engine = new TreeEngine();
                engine.fromLinearChat(legacyChat);

                const msgCount = legacyChat.messages.length;

                // (a) Exactly N nodes produced
                expect(engine.nodes.size).toBe(msgCount);

                // (b) Exactly one root (parent_id === null)
                const roots = [];
                for (const node of engine.nodes.values()) {
                    if (node.parent_id === null || node.parent_id === undefined) {
                        roots.push(node);
                    }
                }
                expect(roots.length).toBe(1);
                expect(roots[0].id).toBe(engine.rootId);

                // (c) Single chain: walk from root following children, each node has 0 or 1 children
                const visited = [];
                let current = roots[0];
                while (current) {
                    visited.push(current);
                    const children = engine.getChildren(current.id);
                    expect(children.length).toBeLessThanOrEqual(1);
                    current = children.length === 1 ? children[0] : null;
                }

                // All nodes visited (chain covers entire tree)
                expect(visited.length).toBe(msgCount);

                // (d) Roles and content match original messages in order
                for (let i = 0; i < msgCount; i++) {
                    expect(visited[i].role).toBe(legacyChat.messages[i].role);
                    expect(visited[i].content).toBe(legacyChat.messages[i].content);
                }

                // (e) Parent chain is correct: each node's parent_id equals previous node's id
                expect(visited[0].parent_id).toBeNull();
                for (let i = 1; i < visited.length; i++) {
                    expect(visited[i].parent_id).toBe(visited[i - 1].id);
                }

                // (f) format_version is 2 when serialized
                const json = engine.toJSON({ id: legacyChat.id, title: legacyChat.title });
                expect(json.format_version).toBe(2);
                expect(json.nodes.length).toBe(msgCount);
            }),
            { numRuns: 100 }
        );
    });
});

// Feature: canvas-chat-revamp, Property 13: Selected response used in context assembly
describe('Property 13: Selected response used in context assembly', () => {
    // **Validates: Requirements 5.4**

    /**
     * Generator for a single response object within a multi-response node.
     * Each response has model, provider, content, success, and response_time_ms.
     */
    function arbResponse() {
        return fc.record({
            model: fc.constantFrom('gpt-4.1', 'claude-3', 'gemini-pro', 'llama-3'),
            provider: fc.constantFrom('openai', 'anthropic', 'google', 'meta'),
            content: fc.string({ minLength: 1, maxLength: 200 }),
            success: fc.constant(true),
            response_time_ms: fc.integer({ min: 100, max: 10000 }),
        });
    }

    /**
     * Generator for a tree that contains at least one multi-response node.
     * Returns { nodes, multiResponseNodeId, selectedIndex } so the test
     * knows which node to check and which response was selected.
     *
     * Structure: root (user) → ... → user node → multi-response assistant node (leaf)
     * The multi-response node has 2-5 responses with a randomly selected index.
     */
    function arbTreeWithMultiResponse() {
        // Number of prefix user/assistant pairs before the multi-response node
        return fc.integer({ min: 0, max: 5 }).chain((prefixPairs) => {
            const prefixCount = prefixPairs * 2; // alternating user/assistant
            return fc.tuple(
                // IDs for all nodes: prefix nodes + 1 user node before multi-resp + 1 multi-resp node
                fc.uniqueArray(fc.uuid(), { minLength: prefixCount + 2, maxLength: prefixCount + 2 }),
                // Content for prefix nodes
                fc.array(fc.string({ minLength: 1, maxLength: 100 }), { minLength: prefixCount, maxLength: prefixCount }),
                // Content for the user node right before multi-response
                fc.string({ minLength: 1, maxLength: 100 }),
                // Responses array (2-5 responses with unique content)
                fc.integer({ min: 2, max: 5 }).chain((respCount) =>
                    fc.tuple(
                        fc.array(arbResponse(), { minLength: respCount, maxLength: respCount }),
                        fc.integer({ min: 0, max: respCount - 1 })
                    )
                )
            ).map(([ids, prefixContents, userContent, [responses, selectedIndex]]) => {
                // Ensure all response contents are unique so we can distinguish them
                const usedContents = new Set();
                for (const resp of responses) {
                    while (usedContents.has(resp.content)) {
                        resp.content = resp.content + '_' + Math.random().toString(36).slice(2, 6);
                    }
                    usedContents.add(resp.content);
                }

                const nodes = [];
                let prevId = null;

                // Build prefix chain (alternating user/assistant)
                for (let i = 0; i < prefixCount; i++) {
                    const nodeId = ids[i];
                    nodes.push({
                        id: nodeId,
                        parent_id: prevId,
                        role: i % 2 === 0 ? 'user' : 'assistant',
                        content: prefixContents[i],
                        model: i % 2 === 1 ? 'gpt-4.1' : null,
                        provider: i % 2 === 1 ? 'openai' : null,
                        timestamp: new Date().toISOString(),
                        position: { x: 0, y: i * 150 },
                        collapsed: false,
                        selected_response: null,
                    });
                    prevId = nodeId;
                }

                // Add user node before multi-response
                const userNodeId = ids[prefixCount];
                nodes.push({
                    id: userNodeId,
                    parent_id: prevId,
                    role: 'user',
                    content: userContent,
                    model: null,
                    provider: null,
                    timestamp: new Date().toISOString(),
                    position: { x: 0, y: prefixCount * 150 },
                    collapsed: false,
                    selected_response: null,
                });

                // Add multi-response assistant node
                const multiRespNodeId = ids[prefixCount + 1];
                nodes.push({
                    id: multiRespNodeId,
                    parent_id: userNodeId,
                    role: 'assistant',
                    content: null,
                    responses: responses,
                    selected_response: selectedIndex,
                    model: null,
                    provider: null,
                    timestamp: new Date().toISOString(),
                    position: { x: 0, y: (prefixCount + 1) * 150 },
                    collapsed: false,
                });

                return {
                    nodes,
                    multiResponseNodeId: multiRespNodeId,
                    selectedIndex,
                    responses,
                };
            });
        });
    }

    it('assembleBranchContext uses only the content from the selected response, not any other response', () => {
        fc.assert(
            fc.property(
                arbTreeWithMultiResponse(),
                ({ nodes, multiResponseNodeId, selectedIndex, responses }) => {
                    // Build the tree
                    const engine = new TreeEngine();
                    for (const node of nodes) {
                        engine.addNode(node);
                    }

                    // Assemble context ending at the multi-response node
                    const assembler = new ContextAssembler(engine);
                    const context = assembler.assembleBranchContext(multiResponseNodeId);

                    // The last message in context corresponds to the multi-response node
                    const lastMsg = context[context.length - 1];

                    // (a) The last message role should be 'assistant'
                    expect(lastMsg.role).toBe('assistant');

                    // (b) The content should be exactly the selected response's content
                    expect(lastMsg.content).toBe(responses[selectedIndex].content);

                    // (c) The content should NOT be any other response's content
                    for (let i = 0; i < responses.length; i++) {
                        if (i !== selectedIndex) {
                            expect(lastMsg.content).not.toBe(responses[i].content);
                        }
                    }

                    // (d) Context length should match the number of nodes in the branch
                    expect(context.length).toBe(nodes.length);

                    // (e) All non-multi-response nodes should have their original content
                    for (let i = 0; i < context.length - 1; i++) {
                        expect(context[i].content).toBe(nodes[i].content);
                    }
                }
            ),
            { numRuns: 100 }
        );
    });
});

// --- CanvasManager access ---
const CanvasManager = window.CanvasManager;

// Feature: canvas-chat-revamp, Property 1: Zoom preserves point under cursor
describe('Property 1: Zoom preserves point under cursor', () => {
    // **Validates: Requirements 1.2**

    /**
     * Generator for a random canvas state within valid ranges.
     * offsetX, offsetY in [-1000, 1000], scale in [0.1, 3.0]
     */
    function arbCanvasState() {
        return fc.record({
            offsetX: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
            offsetY: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
            scale: fc.double({ min: 0.1, max: 3.0, noNaN: true, noDefaultInfinity: true }),
        });
    }

    it('after zooming centered on a cursor position, the canvas point under the cursor maps back to approximately the same screen position', () => {
        fc.assert(
            fc.property(
                arbCanvasState(),
                fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
                fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
                fc.double({ min: -0.5, max: 0.5, noNaN: true, noDefaultInfinity: true }),
                (state, screenX, screenY, zoomDelta) => {
                    // Create a CanvasManager with null container (pure math testing)
                    const cm = new CanvasManager(null);
                    cm.offsetX = state.offsetX;
                    cm.offsetY = state.offsetY;
                    cm.scale = state.scale;

                    // Compute what the new scale would be after zoom
                    const newScale = Math.min(3.0, Math.max(0.1, state.scale + zoomDelta));

                    // If scale won't change (already at boundary), skip — zoom() returns early
                    if (newScale === state.scale) return;

                    // Convert cursor screen position to canvas coords BEFORE zoom
                    const canvasBefore = cm.screenToCanvas(screenX, screenY);

                    // Apply zoom centered on cursor
                    cm.zoom(zoomDelta, screenX, screenY);

                    // Convert the SAME canvas coords back to screen coords AFTER zoom
                    const screenAfter = cm.canvasToScreen(canvasBefore.x, canvasBefore.y);

                    // Verify the screen position is approximately the same (within floating point tolerance)
                    expect(screenAfter.x).toBeCloseTo(screenX, 1);
                    expect(screenAfter.y).toBeCloseTo(screenY, 1);
                }
            ),
            { numRuns: 100 }
        );
    });
});

// Feature: canvas-chat-revamp, Property 2: Pan translates viewport exactly
describe('Property 2: Pan translates viewport exactly', () => {
    // **Validates: Requirements 1.3**

    /**
     * Generator for a random canvas state within valid ranges.
     */
    function arbCanvasState() {
        return fc.record({
            offsetX: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
            offsetY: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
            scale: fc.double({ min: 0.1, max: 3.0, noNaN: true, noDefaultInfinity: true }),
        });
    }

    it('panning by (dx, dy) adds exactly dx to offsetX and dy to offsetY, and scale remains unchanged', () => {
        fc.assert(
            fc.property(
                arbCanvasState(),
                fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
                fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
                (state, dx, dy) => {
                    // Create a CanvasManager with null container (pure math testing)
                    const cm = new CanvasManager(null);
                    cm.offsetX = state.offsetX;
                    cm.offsetY = state.offsetY;
                    cm.scale = state.scale;

                    // Record original values
                    const originalOffsetX = cm.offsetX;
                    const originalOffsetY = cm.offsetY;
                    const originalScale = cm.scale;

                    // Apply pan
                    cm.pan(dx, dy);

                    // (a) New offsetX = old offsetX + dx
                    expect(cm.offsetX).toBeCloseTo(originalOffsetX + dx, 10);

                    // (b) New offsetY = old offsetY + dy
                    expect(cm.offsetY).toBeCloseTo(originalOffsetY + dy, 10);

                    // (c) Scale is unchanged
                    expect(cm.scale).toBe(originalScale);
                }
            ),
            { numRuns: 100 }
        );
    });
});
