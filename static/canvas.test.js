/**
 * Unit tests for TreeEngine — Tasks 2.1, 2.2, 2.3
 * Tests core data structures: addNode, getNode, getChildren, getParent,
 * removeNode, getBranchPath, getAllDescendants, getLeaves,
 * serialization, legacy migration, and Dagre-based auto-layout
 */
import { describe, it, expect, beforeEach } from 'vitest';

// Load the IIFE which sets window.TreeEngine
globalThis.window = globalThis.window || globalThis;

// Provide dagre global before importing canvas.js (loaded via CDN in browser)
const dagreLib = await import('dagre');
globalThis.dagre = dagreLib.default || dagreLib;

await import('./canvas.js');
const TreeEngine = window.TreeEngine;

function makeNode(id, parent_id = null, role = 'user', content = '') {
    return {
        id,
        parent_id,
        role,
        content,
        model: null,
        provider: null,
        timestamp: new Date().toISOString(),
        position: { x: 0, y: 0 },
        collapsed: false,
        selected_response: null,
    };
}

describe('TreeEngine', () => {
    let engine;

    beforeEach(() => {
        engine = new TreeEngine();
    });

    describe('constructor', () => {
        it('starts with empty nodes and null rootId', () => {
            expect(engine.nodes.size).toBe(0);
            expect(engine.rootId).toBeNull();
        });
    });

    describe('addNode', () => {
        it('adds a root node (parent_id null)', () => {
            const root = makeNode('r1', null);
            engine.addNode(root);
            expect(engine.nodes.size).toBe(1);
            expect(engine.rootId).toBe('r1');
            expect(engine.getNode('r1')).toBe(root);
        });

        it('adds child nodes', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));
            expect(engine.nodes.size).toBe(3);
            expect(engine.rootId).toBe('r1');
        });

        it('ignores null or missing id', () => {
            engine.addNode(null);
            engine.addNode({});
            engine.addNode({ id: undefined });
            expect(engine.nodes.size).toBe(0);
        });
    });

    describe('getNode', () => {
        it('returns the node if it exists', () => {
            const root = makeNode('r1', null);
            engine.addNode(root);
            expect(engine.getNode('r1')).toBe(root);
        });

        it('returns null for non-existent id', () => {
            expect(engine.getNode('nope')).toBeNull();
        });
    });

    describe('getChildren', () => {
        it('returns direct children of a node', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1', 'user', 'child1'));
            engine.addNode(makeNode('c2', 'r1', 'assistant', 'child2'));
            engine.addNode(makeNode('gc1', 'c1', 'user', 'grandchild'));

            const children = engine.getChildren('r1');
            expect(children).toHaveLength(2);
            expect(children.map(c => c.id).sort()).toEqual(['c1', 'c2']);
        });

        it('returns empty array for leaf node', () => {
            engine.addNode(makeNode('r1', null));
            expect(engine.getChildren('r1')).toEqual([]);
        });

        it('returns empty array for non-existent node', () => {
            expect(engine.getChildren('nope')).toEqual([]);
        });
    });

    describe('getParent', () => {
        it('returns parent node', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            const parent = engine.getParent('c1');
            expect(parent).not.toBeNull();
            expect(parent.id).toBe('r1');
        });

        it('returns null for root node', () => {
            engine.addNode(makeNode('r1', null));
            expect(engine.getParent('r1')).toBeNull();
        });

        it('returns null for non-existent node', () => {
            expect(engine.getParent('nope')).toBeNull();
        });
    });

    describe('removeNode', () => {
        it('removes a leaf node', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.removeNode('c1');
            expect(engine.nodes.size).toBe(1);
            expect(engine.getNode('c1')).toBeNull();
            expect(engine.getChildren('r1')).toEqual([]);
        });

        it('removes a node and all its descendants', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));
            engine.addNode(makeNode('gc1', 'c1'));
            engine.addNode(makeNode('gc2', 'c1'));
            engine.addNode(makeNode('ggc1', 'gc1'));

            engine.removeNode('c1');
            // c1, gc1, gc2, ggc1 should all be gone
            expect(engine.nodes.size).toBe(2); // r1 and c2 remain
            expect(engine.getNode('c1')).toBeNull();
            expect(engine.getNode('gc1')).toBeNull();
            expect(engine.getNode('gc2')).toBeNull();
            expect(engine.getNode('ggc1')).toBeNull();
            expect(engine.getNode('r1')).not.toBeNull();
            expect(engine.getNode('c2')).not.toBeNull();
        });

        it('removes root and clears rootId', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.removeNode('r1');
            expect(engine.nodes.size).toBe(0);
            expect(engine.rootId).toBeNull();
        });

        it('handles removing non-existent node gracefully', () => {
            engine.addNode(makeNode('r1', null));
            engine.removeNode('nope');
            expect(engine.nodes.size).toBe(1);
        });
    });

    describe('getBranchPath', () => {
        it('returns path from root to target node in root-first order', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('gc1', 'c1'));

            const path = engine.getBranchPath('gc1');
            expect(path.map(n => n.id)).toEqual(['r1', 'c1', 'gc1']);
        });

        it('returns single-element path for root', () => {
            engine.addNode(makeNode('r1', null));
            const path = engine.getBranchPath('r1');
            expect(path.map(n => n.id)).toEqual(['r1']);
        });

        it('returns empty array for non-existent node', () => {
            expect(engine.getBranchPath('nope')).toEqual([]);
        });

        it('follows correct branch in a tree with multiple branches', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('a1', 'r1'));
            engine.addNode(makeNode('a2', 'a1'));
            engine.addNode(makeNode('b1', 'r1'));
            engine.addNode(makeNode('b2', 'b1'));

            const pathA = engine.getBranchPath('a2');
            expect(pathA.map(n => n.id)).toEqual(['r1', 'a1', 'a2']);

            const pathB = engine.getBranchPath('b2');
            expect(pathB.map(n => n.id)).toEqual(['r1', 'b1', 'b2']);
        });
    });

    describe('getAllDescendants', () => {
        it('returns all descendants of a node', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));
            engine.addNode(makeNode('gc1', 'c1'));
            engine.addNode(makeNode('gc2', 'c1'));

            const desc = engine.getAllDescendants('r1');
            expect(desc).toHaveLength(4);
            expect(desc.map(d => d.id).sort()).toEqual(['c1', 'c2', 'gc1', 'gc2']);
        });

        it('returns empty array for leaf node', () => {
            engine.addNode(makeNode('r1', null));
            expect(engine.getAllDescendants('r1')).toEqual([]);
        });

        it('returns empty array for non-existent node', () => {
            expect(engine.getAllDescendants('nope')).toEqual([]);
        });
    });

    describe('toJSON', () => {
        it('serializes an empty tree with format_version 2', () => {
            const json = engine.toJSON();
            expect(json.format_version).toBe(2);
            expect(json.nodes).toEqual([]);
        });

        it('serializes tree nodes into nodes array', () => {
            engine.addNode(makeNode('r1', null, 'user', 'hello'));
            engine.addNode(makeNode('c1', 'r1', 'assistant', 'hi'));
            const json = engine.toJSON();
            expect(json.format_version).toBe(2);
            expect(json.nodes).toHaveLength(2);
            expect(json.nodes.map(n => n.id).sort()).toEqual(['c1', 'r1']);
        });

        it('includes metadata when provided', () => {
            engine.addNode(makeNode('r1', null));
            const json = engine.toJSON({
                id: 'chat-1',
                title: 'Test Chat',
                folder_name: 'folder-a',
                created_at: '2025-01-01T00:00:00Z',
                updated_at: '2025-01-02T00:00:00Z',
            });
            expect(json.id).toBe('chat-1');
            expect(json.title).toBe('Test Chat');
            expect(json.folder_name).toBe('folder-a');
            expect(json.created_at).toBe('2025-01-01T00:00:00Z');
            expect(json.updated_at).toBe('2025-01-02T00:00:00Z');
        });

        it('preserves node content and relationships', () => {
            engine.addNode(makeNode('r1', null, 'user', 'root msg'));
            engine.addNode(makeNode('c1', 'r1', 'assistant', 'reply'));
            const json = engine.toJSON();
            const rootNode = json.nodes.find(n => n.id === 'r1');
            const childNode = json.nodes.find(n => n.id === 'c1');
            expect(rootNode.parent_id).toBeNull();
            expect(rootNode.content).toBe('root msg');
            expect(childNode.parent_id).toBe('r1');
            expect(childNode.content).toBe('reply');
        });
    });

    describe('fromJSON', () => {
        it('loads v2 format (nodes array)', () => {
            const data = {
                format_version: 2,
                nodes: [
                    { id: 'n1', parent_id: null, role: 'user', content: 'hello' },
                    { id: 'n2', parent_id: 'n1', role: 'assistant', content: 'hi' },
                ],
            };
            engine.fromJSON(data);
            expect(engine.nodes.size).toBe(2);
            expect(engine.rootId).toBe('n1');
            expect(engine.getNode('n1').content).toBe('hello');
            expect(engine.getNode('n2').parent_id).toBe('n1');
        });

        it('auto-detects and converts v1 format (messages array)', () => {
            const data = {
                id: 'legacy-chat',
                title: 'Old Chat',
                created_at: '2025-01-01T00:00:00Z',
                messages: [
                    { role: 'user', content: 'question' },
                    { role: 'assistant', content: 'answer' },
                ],
            };
            engine.fromJSON(data);
            expect(engine.nodes.size).toBe(2);
            // Should form a single chain
            const root = engine.getNode(engine.rootId);
            expect(root.parent_id).toBeNull();
            expect(root.role).toBe('user');
            expect(root.content).toBe('question');
            const children = engine.getChildren(engine.rootId);
            expect(children).toHaveLength(1);
            expect(children[0].role).toBe('assistant');
            expect(children[0].content).toBe('answer');
        });

        it('clears existing state before loading v2', () => {
            engine.addNode(makeNode('old', null));
            engine.fromJSON({
                format_version: 2,
                nodes: [{ id: 'new', parent_id: null, role: 'user', content: 'fresh' }],
            });
            expect(engine.nodes.size).toBe(1);
            expect(engine.getNode('old')).toBeNull();
            expect(engine.getNode('new')).not.toBeNull();
        });

        it('handles null/undefined input gracefully', () => {
            engine.addNode(makeNode('r1', null));
            engine.fromJSON(null);
            // Should not crash, state unchanged
            expect(engine.nodes.size).toBe(1);
        });

        it('handles empty nodes array', () => {
            engine.fromJSON({ format_version: 2, nodes: [] });
            expect(engine.nodes.size).toBe(0);
            expect(engine.rootId).toBeNull();
        });
    });

    describe('fromLinearChat', () => {
        it('converts linear messages to a single-branch tree', () => {
            const data = {
                messages: [
                    { role: 'user', content: 'msg1' },
                    { role: 'assistant', content: 'msg2' },
                    { role: 'user', content: 'msg3' },
                ],
                created_at: '2025-01-01T00:00:00Z',
            };
            engine.fromLinearChat(data);
            expect(engine.nodes.size).toBe(3);

            // Verify single chain: root → child → grandchild
            const root = engine.getNode(engine.rootId);
            expect(root.parent_id).toBeNull();
            expect(root.role).toBe('user');
            expect(root.content).toBe('msg1');

            const child = engine.getChildren(engine.rootId);
            expect(child).toHaveLength(1);
            expect(child[0].role).toBe('assistant');
            expect(child[0].content).toBe('msg2');

            const grandchild = engine.getChildren(child[0].id);
            expect(grandchild).toHaveLength(1);
            expect(grandchild[0].role).toBe('user');
            expect(grandchild[0].content).toBe('msg3');
        });

        it('handles empty messages array', () => {
            engine.fromLinearChat({ messages: [] });
            expect(engine.nodes.size).toBe(0);
            expect(engine.rootId).toBeNull();
        });

        it('handles single message', () => {
            engine.fromLinearChat({
                messages: [{ role: 'system', content: 'You are helpful' }],
            });
            expect(engine.nodes.size).toBe(1);
            const root = engine.getNode(engine.rootId);
            expect(root.role).toBe('system');
            expect(root.content).toBe('You are helpful');
            expect(root.parent_id).toBeNull();
        });

        it('assigns sequential y positions', () => {
            engine.fromLinearChat({
                messages: [
                    { role: 'user', content: 'a' },
                    { role: 'assistant', content: 'b' },
                    { role: 'user', content: 'c' },
                ],
            });
            const path = engine.getBranchPath(engine.getLeaves()[0].id);
            expect(path[0].position.y).toBe(0);
            expect(path[1].position.y).toBe(150);
            expect(path[2].position.y).toBe(300);
        });

        it('generates unique node IDs', () => {
            engine.fromLinearChat({
                messages: [
                    { role: 'user', content: 'a' },
                    { role: 'assistant', content: 'b' },
                    { role: 'user', content: 'c' },
                    { role: 'assistant', content: 'd' },
                ],
            });
            const ids = [...engine.nodes.keys()];
            const uniqueIds = new Set(ids);
            expect(uniqueIds.size).toBe(ids.length);
        });

        it('handles null/invalid input gracefully', () => {
            engine.fromLinearChat(null);
            expect(engine.nodes.size).toBe(0);
            engine.fromLinearChat({ messages: 'not-an-array' });
            expect(engine.nodes.size).toBe(0);
        });

        it('clears existing state before converting', () => {
            engine.addNode(makeNode('old', null));
            engine.fromLinearChat({
                messages: [{ role: 'user', content: 'new' }],
            });
            expect(engine.getNode('old')).toBeNull();
            expect(engine.nodes.size).toBe(1);
        });
    });

    describe('serialization round trip', () => {
        it('toJSON → fromJSON preserves tree structure', () => {
            engine.addNode(makeNode('r1', null, 'user', 'root'));
            engine.addNode(makeNode('c1', 'r1', 'assistant', 'reply1'));
            engine.addNode(makeNode('c2', 'r1', 'assistant', 'reply2'));
            engine.addNode(makeNode('gc1', 'c1', 'user', 'follow-up'));

            const json = engine.toJSON({ id: 'chat-1', title: 'Test' });

            const engine2 = new TreeEngine();
            engine2.fromJSON(json);

            expect(engine2.nodes.size).toBe(4);
            expect(engine2.rootId).toBe('r1');
            expect(engine2.getNode('r1').content).toBe('root');
            expect(engine2.getChildren('r1')).toHaveLength(2);
            expect(engine2.getNode('gc1').parent_id).toBe('c1');
        });
    });

    describe('getLeaves', () => {
        it('returns leaf nodes only', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));
            engine.addNode(makeNode('gc1', 'c1'));

            const leaves = engine.getLeaves();
            expect(leaves).toHaveLength(2);
            expect(leaves.map(l => l.id).sort()).toEqual(['c2', 'gc1']);
        });

        it('returns root as leaf when tree has single node', () => {
            engine.addNode(makeNode('r1', null));
            const leaves = engine.getLeaves();
            expect(leaves).toHaveLength(1);
            expect(leaves[0].id).toBe('r1');
        });

        it('returns empty array for empty tree', () => {
            expect(engine.getLeaves()).toEqual([]);
        });
    });

    describe('computeLayout', () => {
        it('returns a Map with positions for all nodes', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));

            const positions = engine.computeLayout();
            expect(positions).toBeInstanceOf(Map);
            expect(positions.size).toBe(3);
            expect(positions.has('r1')).toBe(true);
            expect(positions.has('c1')).toBe(true);
            expect(positions.has('c2')).toBe(true);
        });

        it('returns {x, y} objects for each node', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));

            const positions = engine.computeLayout();
            const rootPos = positions.get('r1');
            expect(rootPos).toHaveProperty('x');
            expect(rootPos).toHaveProperty('y');
            expect(typeof rootPos.x).toBe('number');
            expect(typeof rootPos.y).toBe('number');
        });

        it('places parent above children (top-down layout)', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('gc1', 'c1'));

            const positions = engine.computeLayout();
            expect(positions.get('r1').y).toBeLessThan(positions.get('c1').y);
            expect(positions.get('c1').y).toBeLessThan(positions.get('gc1').y);
        });

        it('separates siblings horizontally', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));
            engine.addNode(makeNode('c2', 'r1'));

            const positions = engine.computeLayout();
            // Siblings should have different x positions
            expect(positions.get('c1').x).not.toBe(positions.get('c2').x);
            // Siblings should be at the same y level
            expect(positions.get('c1').y).toBe(positions.get('c2').y);
        });

        it('handles a single-node tree', () => {
            engine.addNode(makeNode('r1', null));

            const positions = engine.computeLayout();
            expect(positions.size).toBe(1);
            const pos = positions.get('r1');
            expect(typeof pos.x).toBe('number');
            expect(typeof pos.y).toBe('number');
        });

        it('handles a deep linear chain', () => {
            engine.addNode(makeNode('n0', null));
            engine.addNode(makeNode('n1', 'n0'));
            engine.addNode(makeNode('n2', 'n1'));
            engine.addNode(makeNode('n3', 'n2'));
            engine.addNode(makeNode('n4', 'n3'));

            const positions = engine.computeLayout();
            expect(positions.size).toBe(5);
            // Each node should be below its parent
            for (let i = 1; i <= 4; i++) {
                expect(positions.get(`n${i}`).y).toBeGreaterThan(positions.get(`n${i - 1}`).y);
            }
        });

        it('uses vertical spacing of 150px between ranks', () => {
            engine.addNode(makeNode('r1', null));
            engine.addNode(makeNode('c1', 'r1'));

            const positions = engine.computeLayout();
            const dy = positions.get('c1').y - positions.get('r1').y;
            // ranksep=150 + node height (100) = 250 total between centers
            expect(dy).toBe(250);
        });
    });
});


const ContextAssembler = window.ContextAssembler;

function makeMultiResponseNode(id, parent_id, responses, selectedIndex = 0) {
    return {
        id,
        parent_id,
        role: 'assistant',
        content: null,
        responses,
        selected_response: selectedIndex,
        model: null,
        provider: null,
        timestamp: new Date().toISOString(),
        position: { x: 0, y: 0 },
        collapsed: false,
    };
}

describe('ContextAssembler', () => {
    let engine;
    let assembler;

    beforeEach(() => {
        engine = new TreeEngine();
        assembler = new ContextAssembler(engine);
    });

    describe('constructor', () => {
        it('stores the treeEngine reference', () => {
            expect(assembler.treeEngine).toBe(engine);
        });
    });

    describe('assembleBranchContext', () => {
        it('returns messages in root-first order for a linear chain', () => {
            engine.addNode(makeNode('r1', null, 'system', 'You are helpful'));
            engine.addNode(makeNode('c1', 'r1', 'user', 'Hello'));
            engine.addNode(makeNode('c2', 'c1', 'assistant', 'Hi there'));

            const ctx = assembler.assembleBranchContext('c2');
            expect(ctx).toEqual([
                { role: 'system', content: 'You are helpful' },
                { role: 'user', content: 'Hello' },
                { role: 'assistant', content: 'Hi there' },
            ]);
        });

        it('returns empty array for non-existent node', () => {
            const ctx = assembler.assembleBranchContext('nope');
            expect(ctx).toEqual([]);
        });

        it('returns single message for root node', () => {
            engine.addNode(makeNode('r1', null, 'user', 'Just me'));
            const ctx = assembler.assembleBranchContext('r1');
            expect(ctx).toEqual([{ role: 'user', content: 'Just me' }]);
        });

        it('follows the correct branch in a tree with multiple branches', () => {
            engine.addNode(makeNode('r1', null, 'user', 'root'));
            engine.addNode(makeNode('a1', 'r1', 'assistant', 'branch A'));
            engine.addNode(makeNode('b1', 'r1', 'assistant', 'branch B'));
            engine.addNode(makeNode('a2', 'a1', 'user', 'follow-up A'));

            const ctx = assembler.assembleBranchContext('a2');
            expect(ctx).toEqual([
                { role: 'user', content: 'root' },
                { role: 'assistant', content: 'branch A' },
                { role: 'user', content: 'follow-up A' },
            ]);
        });

        it('handles multi-response node using selected_response index', () => {
            engine.addNode(makeNode('r1', null, 'user', 'Hello'));
            engine.addNode(makeMultiResponseNode('m1', 'r1', [
                { model: 'gpt-4', provider: 'openai', content: 'Response A', success: true, response_time_ms: 100 },
                { model: 'claude', provider: 'anthropic', content: 'Response B', success: true, response_time_ms: 200 },
            ], 1));
            engine.addNode(makeNode('c1', 'm1', 'user', 'Follow up'));

            const ctx = assembler.assembleBranchContext('c1');
            expect(ctx).toEqual([
                { role: 'user', content: 'Hello' },
                { role: 'assistant', content: 'Response B' },
                { role: 'user', content: 'Follow up' },
            ]);
        });

        it('defaults to index 0 when selected_response is null', () => {
            engine.addNode(makeNode('r1', null, 'user', 'Hello'));
            const multiNode = makeMultiResponseNode('m1', 'r1', [
                { model: 'gpt-4', provider: 'openai', content: 'First', success: true, response_time_ms: 100 },
                { model: 'claude', provider: 'anthropic', content: 'Second', success: true, response_time_ms: 200 },
            ], 0);
            multiNode.selected_response = null;
            engine.addNode(multiNode);

            const ctx = assembler.assembleBranchContext('m1');
            expect(ctx[1].content).toBe('First');
        });

        it('clamps out-of-range selected_response to valid bounds', () => {
            engine.addNode(makeNode('r1', null, 'user', 'Hello'));
            engine.addNode(makeMultiResponseNode('m1', 'r1', [
                { model: 'gpt-4', provider: 'openai', content: 'Only one', success: true, response_time_ms: 100 },
            ], 5));

            const ctx = assembler.assembleBranchContext('m1');
            expect(ctx[1].content).toBe('Only one');
        });

        it('uses empty string for nodes with null/undefined content and no responses', () => {
            const node = makeNode('r1', null, 'user');
            node.content = null;
            engine.addNode(node);

            const ctx = assembler.assembleBranchContext('r1');
            expect(ctx[0].content).toBe('');
        });
    });

    describe('estimateTokenCount', () => {
        it('returns 0 for empty messages array', () => {
            expect(assembler.estimateTokenCount([])).toBe(0);
        });

        it('estimates tokens as word count * 1.3 (rounded up)', () => {
            const messages = [
                { role: 'user', content: 'hello world' }, // 2 words
            ];
            // 2 * 1.3 = 2.6 → ceil = 3
            expect(assembler.estimateTokenCount(messages)).toBe(3);
        });

        it('counts words across multiple messages', () => {
            const messages = [
                { role: 'system', content: 'You are helpful' }, // 3 words
                { role: 'user', content: 'Tell me a joke' },    // 4 words
            ];
            // 7 * 1.3 = 9.1 → ceil = 10
            expect(assembler.estimateTokenCount(messages)).toBe(10);
        });

        it('handles empty content strings', () => {
            const messages = [
                { role: 'user', content: '' },
                { role: 'assistant', content: '' },
            ];
            expect(assembler.estimateTokenCount(messages)).toBe(0);
        });

        it('handles content with extra whitespace', () => {
            const messages = [
                { role: 'user', content: '  hello   world  ' }, // 2 words
            ];
            expect(assembler.estimateTokenCount(messages)).toBe(3);
        });

        it('handles null content gracefully', () => {
            const messages = [
                { role: 'user', content: null },
            ];
            expect(assembler.estimateTokenCount(messages)).toBe(0);
        });
    });

    describe('truncateToTokenLimit', () => {
        it('returns all messages when within limit', () => {
            const messages = [
                { role: 'system', content: 'Be helpful' },
                { role: 'user', content: 'Hi' },
            ];
            const result = assembler.truncateToTokenLimit(messages, 100);
            expect(result).toEqual(messages);
        });

        it('returns empty array for empty input', () => {
            expect(assembler.truncateToTokenLimit([], 100)).toEqual([]);
        });

        it('preserves first message (system prompt) and most recent messages', () => {
            const messages = [
                { role: 'system', content: 'System prompt here' },
                { role: 'user', content: 'Old message one two three four five' },
                { role: 'assistant', content: 'Old reply one two three four five' },
                { role: 'user', content: 'Recent question' },
                { role: 'assistant', content: 'Recent answer' },
            ];
            // Use a limit that fits system prompt + last 2 messages but not all
            const systemTokens = assembler.estimateTokenCount([messages[0]]);
            const lastTwo = assembler.estimateTokenCount([messages[3], messages[4]]);
            const limit = systemTokens + lastTwo;

            const result = assembler.truncateToTokenLimit(messages, limit);
            expect(result[0]).toEqual(messages[0]); // system prompt preserved
            expect(result[result.length - 1]).toEqual(messages[4]); // most recent preserved
            expect(result[result.length - 2]).toEqual(messages[3]); // second most recent preserved
        });

        it('returns only first message when limit is very small', () => {
            const messages = [
                { role: 'system', content: 'Short' },
                { role: 'user', content: 'A very long message with many words that exceeds the limit' },
            ];
            // Set limit to just fit the system prompt
            const systemTokens = assembler.estimateTokenCount([messages[0]]);
            const result = assembler.truncateToTokenLimit(messages, systemTokens);
            expect(result).toEqual([messages[0]]);
        });

        it('returns first message even when it alone exceeds limit', () => {
            const messages = [
                { role: 'system', content: 'A system prompt with several words in it' },
                { role: 'user', content: 'Hello' },
            ];
            const result = assembler.truncateToTokenLimit(messages, 1);
            expect(result).toEqual([messages[0]]);
        });

        it('drops oldest middle messages first', () => {
            const messages = [
                { role: 'system', content: 'sys' },       // ~2 tokens
                { role: 'user', content: 'msg1' },         // ~2 tokens
                { role: 'assistant', content: 'msg2' },    // ~2 tokens
                { role: 'user', content: 'msg3' },         // ~2 tokens
                { role: 'assistant', content: 'msg4' },    // ~2 tokens
            ];
            // Limit that fits system + last 2 messages (~6 tokens) but not all 5
            const result = assembler.truncateToTokenLimit(messages, 6);
            expect(result[0].content).toBe('sys');
            // Should have system + some recent messages, middle dropped
            expect(result.length).toBeLessThan(messages.length);
            expect(result[result.length - 1].content).toBe('msg4');
        });

        it('does not mutate the original array', () => {
            const messages = [
                { role: 'system', content: 'sys' },
                { role: 'user', content: 'hello world foo bar baz' },
                { role: 'assistant', content: 'response one two three four' },
            ];
            const original = [...messages];
            assembler.truncateToTokenLimit(messages, 5);
            expect(messages).toEqual(original);
        });
    });
});
