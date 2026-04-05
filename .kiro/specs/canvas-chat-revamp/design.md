# Design Document: Canvas Chat Revamp

## Overview

This design transforms the existing linear LLM chat interface into a canvas-based, node-graph conversation system. The current `ChatInterface` class (vanilla JS, ~1300 lines) and Flask backend (`app.py`) are refactored to support a tree-structured conversation model rendered on a pannable/zoomable 2D canvas.

The core architectural shift: messages move from a flat `messages[]` array to a tree of nodes with `parent_id` references. The frontend replaces the scrolling message list with a DOM-based canvas that renders nodes as positioned HTML elements inside a transformed container. The backend gains tree-aware persistence and context assembly.

Key design decisions:
- **DOM-based canvas** (not HTML5 Canvas or SVG) — nodes are real HTML elements inside a CSS-transformed container. This preserves markdown rendering, text selection, copy/paste, and accessibility without reimplementing text layout.
- **Flat array with parent_id** for the tree data structure — simpler serialization, O(1) node lookup by id, easy branch path traversal via parent chain walking.
- **Dagre.js** for auto-layout — proven directed graph layout library, top-down tree arrangement, minimal custom code.
- **Existing Flask backend preserved** — same LLM provider integrations, SSE streaming, JSON file storage. New endpoints added for tree operations.

## Architecture

```mermaid
graph TB
    subgraph Frontend ["Frontend (static/script.js)"]
        CM[CanvasManager<br/>Pan/Zoom/Viewport]
        NR[NodeRenderer<br/>DOM Node Elements]
        ER[EdgeRenderer<br/>SVG Connection Lines]
        TE[TreeEngine<br/>In-Memory Tree State]
        CTX[ContextAssembler<br/>Branch Path Builder]
        NE[NodeEditor<br/>Message Composer]
        MM[Minimap<br/>Overview Panel]
        CP[CommandPalette<br/>Ctrl+K Actions]
        SB[Sidebar<br/>Chat List/Models/Notes]
    end

    subgraph Backend ["Backend (app.py)"]
        API[Flask API Routes]
        TC[TreeConverter<br/>Legacy Migration]
        PS[Persistence<br/>JSON File Storage]
        LLM[LLM Providers<br/>OpenAI/Anthropic/Coforge]
        SSE[SSE Streamer]
    end

    CM --> NR
    CM --> ER
    CM --> MM
    TE --> CTX
    TE --> NR
    NE --> API
    API --> PS
    API --> LLM
    API --> SSE
    SSE --> NE
    TC --> PS
    SB --> API
```

### Component Interaction Flow

1. User loads a chat → Backend reads JSON, returns tree data → `TreeEngine` builds in-memory tree → `CanvasManager` triggers layout via Dagre → `NodeRenderer` creates DOM elements → `EdgeRenderer` draws SVG lines
2. User sends message from a node → `ContextAssembler` walks parent chain to build `Branch_Path` → `NodeEditor` POSTs to backend with context + parent_id → Backend calls LLM → SSE streams response → `NodeRenderer` creates new child node with streaming content
3. User branches from existing node → Same flow as #2 but parent_id points to a mid-tree node instead of a leaf

## Components and Interfaces

### Frontend Components

#### CanvasManager
Manages the 2D viewport transform (pan, zoom) on a container `<div>`.

```javascript
class CanvasManager {
    constructor(containerEl) { }
    
    // State
    offsetX: number;       // Pan offset X
    offsetY: number;       // Pan offset Y  
    scale: number;         // Zoom level (0.1 - 3.0)
    
    // Methods
    pan(dx, dy): void;                    // Translate viewport
    zoom(delta, centerX, centerY): void;  // Zoom centered on point
    resetZoom(): void;                    // Reset to scale=1, center on root
    centerOnNode(nodeId): void;           // Animate viewport to center on node
    screenToCanvas(screenX, screenY): {x, y};  // Coordinate transform
    canvasToScreen(canvasX, canvasY): {x, y};
    getViewportBounds(): {x, y, width, height}; // Visible area in canvas coords
    applyTransform(): void;               // Apply CSS transform to container
}
```

#### TreeEngine
In-memory tree state manager. Single source of truth for conversation structure.

```javascript
class TreeEngine {
    constructor() { }
    
    // State
    nodes: Map<string, TreeNode>;   // nodeId → TreeNode
    rootId: string | null;
    
    // Tree operations
    addNode(node: TreeNode): void;
    removeNode(nodeId: string): void;       // Removes node + all descendants
    getNode(nodeId: string): TreeNode | null;
    getChildren(nodeId: string): TreeNode[];
    getParent(nodeId: string): TreeNode | null;
    getBranchPath(nodeId: string): TreeNode[];  // Root → nodeId path
    getAllDescendants(nodeId: string): TreeNode[];
    getLeaves(): TreeNode[];
    
    // Serialization
    toJSON(): object;
    fromJSON(data: object): void;
    fromLinearChat(messages: Array): void;  // Legacy migration
    
    // Layout
    computeLayout(): Map<string, {x, y}>;  // Dagre layout positions
}
```

#### NodeRenderer
Creates and manages DOM elements for each tree node.

```javascript
class NodeRenderer {
    constructor(canvasContainer, treeEngine) { }
    
    // Methods
    renderNode(node: TreeNode): HTMLElement;
    updateNodeContent(nodeId, content): void;   // For streaming updates
    selectNode(nodeId): void;
    deselectAll(): void;
    expandNode(nodeId): void;
    collapseNode(nodeId): void;
    setNodePosition(nodeId, x, y): void;
    removeNodeElement(nodeId): void;
    renderAllNodes(): void;
    getNodeElement(nodeId): HTMLElement | null;
}
```

#### EdgeRenderer
Draws SVG connection lines between nodes.

```javascript
class EdgeRenderer {
    constructor(svgLayer) { }
    
    // Methods
    drawEdge(parentId, childId, color): void;
    removeEdge(parentId, childId): void;
    highlightPath(nodeIds: string[]): void;   // Highlight branch path
    clearHighlights(): void;
    renderAllEdges(treeEngine): void;
    setBranchColor(parentId, childId, color): void;
}
```

#### ContextAssembler
Builds the message array to send to the LLM from a branch path.

```javascript
class ContextAssembler {
    constructor(treeEngine) { }
    
    // Methods
    assembleBranchContext(nodeId: string): Array<{role, content}>;
    estimateTokenCount(messages: Array): number;
    truncateToTokenLimit(messages: Array, limit: number): Array;
}
```

#### NodeEditor
Floating message composer that attaches to a selected node.

```javascript
class NodeEditor {
    constructor() { }
    
    // State
    parentNodeId: string | null;
    isOpen: boolean;
    
    // Methods
    open(parentNodeId: string): void;
    close(): void;
    submit(): Promise<void>;
    attachFiles(files: FileList): void;
    getContent(): string;
}
```

#### Minimap
Small overview panel showing the full tree.

```javascript
class Minimap {
    constructor(containerEl, canvasManager, treeEngine) { }
    
    // Methods
    render(): void;
    onClickNavigate(event): void;  // Click minimap → pan canvas
    updateViewportIndicator(): void;
}
```

#### CommandPalette
Ctrl+K command palette overlay.

```javascript
class CommandPalette {
    constructor() { }
    
    // Methods
    open(): void;
    close(): void;
    registerCommand(name, shortcut, handler): void;
    filterCommands(query: string): Command[];
    executeCommand(command: Command): void;
}
```

### Backend API Changes

New/modified endpoints in `app.py`:

```python
# New: Save tree-structured chat
@app.route('/api/chat/tree', methods=['POST'])
def save_tree_chat():
    """Save a conversation tree. Body: {chat_id, title, folder_name, nodes: [...]}"""

# New: Add a node to existing chat
@app.route('/api/chat/<chat_id>/node', methods=['POST'])  
def add_node(chat_id):
    """Add a node. Body: {parent_id, role, content, model, provider}"""

# New: Delete a node and descendants
@app.route('/api/chat/<chat_id>/node/<node_id>', methods=['DELETE'])
def delete_node(chat_id, node_id):
    """Delete node and all descendants."""

# Modified: Stream with parent_id context
@app.route('/api/chat/stream', methods=['POST'])
def stream_message():
    """Now accepts parent_node_id, assembles branch context server-side."""

# Existing endpoints remain for backward compatibility
# GET /api/chat/<chat_id> — returns tree format (auto-converts legacy)
# GET /api/chats — unchanged
```

### Backend Utility Functions

```python
def convert_linear_to_tree(chat_data: dict) -> dict:
    """Convert legacy {messages: [...]} to tree format {nodes: [...]}."""

def assemble_branch_path(nodes: list, target_node_id: str) -> list:
    """Walk parent chain from target to root, return messages in order."""

def save_tree_chat(chat_id, nodes, title, folder_name):
    """Persist tree-structured chat to JSON."""
```

## Data Models

### TreeNode (Frontend + Backend)

```javascript
// Frontend JS object / Backend JSON node
{
    "id": "uuid-string",
    "parent_id": "uuid-string | null",  // null for root node
    "role": "user" | "assistant" | "system",
    "content": "message text",
    "model": "gpt-4.1" | null,          // null for user messages
    "provider": "openai" | null,         // null for user messages
    "timestamp": "2025-01-15T10:30:00Z",
    "position": { "x": 0, "y": 0 },     // Canvas coordinates
    "collapsed": false,                   // UI state: truncated preview
    "selected_response": null             // For multi-response: chosen response index
}
```

### MultiResponseNode

A node where `role === "assistant"` and content contains multiple model responses:

```javascript
{
    "id": "uuid-string",
    "parent_id": "uuid-string",
    "role": "assistant",
    "content": null,                      // null when multi-response
    "responses": [                        // Array of model responses
        {
            "model": "gpt-4.1",
            "provider": "openai",
            "content": "response text",
            "success": true,
            "response_time_ms": 1234
        },
        {
            "model": "claude-3-opus-20240229",
            "provider": "anthropic",
            "content": "response text",
            "success": true,
            "response_time_ms": 2345
        }
    ],
    "selected_response": 0,              // Index of chosen response for context
    "timestamp": "2025-01-15T10:30:00Z",
    "position": { "x": 0, "y": 0 }
}
```

### Tree-Structured Chat File (JSON)

New format for `chat_history/{id}.json`:

```json
{
    "id": "uuid-string",
    "title": "Chat Title",
    "folder_name": "optional-folder",
    "format_version": 2,
    "created_at": "2025-01-15T10:00:00Z",
    "updated_at": "2025-01-15T10:30:00Z",
    "nodes": [
        {
            "id": "node-1",
            "parent_id": null,
            "role": "user",
            "content": "Hello",
            "model": null,
            "provider": null,
            "timestamp": "2025-01-15T10:00:00Z",
            "position": { "x": 0, "y": 0 }
        },
        {
            "id": "node-2",
            "parent_id": "node-1",
            "role": "assistant",
            "content": "Hi there!",
            "model": "gpt-4.1",
            "provider": "openai",
            "timestamp": "2025-01-15T10:00:05Z",
            "position": { "x": 0, "y": 150 }
        }
    ]
}
```

### Legacy Format (v1, backward compatible)

Existing 555 chat files remain in this format until opened:

```json
{
    "id": "uuid-string",
    "title": "Chat Title",
    "folder_name": "optional-folder",
    "created_at": "...",
    "updated_at": "...",
    "messages": [
        { "role": "user", "content": "..." },
        { "role": "assistant", "content": "..." }
    ]
}
```

Detection: if `"nodes"` key exists → v2 tree format. If `"messages"` key exists → v1 linear format, auto-convert on load.

### Conversion Logic (v1 → v2)

```python
def convert_linear_to_tree(chat_data):
    nodes = []
    prev_id = None
    for i, msg in enumerate(chat_data["messages"]):
        node_id = str(uuid.uuid4())
        nodes.append({
            "id": node_id,
            "parent_id": prev_id,
            "role": msg["role"],
            "content": msg["content"],
            "model": None,
            "provider": None,
            "timestamp": chat_data.get("created_at"),
            "position": {"x": 0, "y": i * 150}
        })
        prev_id = node_id
    return {
        **chat_data,
        "format_version": 2,
        "nodes": nodes
    }
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Zoom preserves point under cursor

*For any* canvas state (offsetX, offsetY, scale) and any cursor position (screenX, screenY), after applying a zoom delta centered on that cursor position, the canvas-space point that was under the cursor before the zoom should still map to the same screen position after the zoom.

**Validates: Requirements 1.2**

### Property 2: Pan translates viewport exactly

*For any* canvas state (offsetX, offsetY, scale) and any drag delta (dx, dy), after panning by (dx, dy), the new offset should equal (offsetX + dx, offsetY + dy) and the scale should remain unchanged.

**Validates: Requirements 1.3**

### Property 3: Minimap click maps to correct canvas center

*For any* minimap dimensions, canvas bounds, and click position within the minimap, the resulting canvas viewport center should correspond proportionally to the click position relative to the minimap's representation of the full tree bounds.

**Validates: Requirements 1.5**

### Property 4: Edge set matches parent-child relationships

*For any* conversation tree with N nodes, the set of rendered edges should be exactly the set of (parent_id, id) pairs for all nodes where parent_id is not null, and the total edge count should equal N - 1 (excluding the root).

**Validates: Requirements 2.2**

### Property 5: Message truncation respects 3-line limit

*For any* message content string, the truncated preview should contain at most 3 lines of text. If the original content has more than 3 lines, the preview should end with a truncation indicator.

**Validates: Requirements 2.3**

### Property 6: Auto-layout produces valid tree positions

*For any* conversation tree, the auto-layout algorithm should produce positions where: (a) every parent node's y-coordinate is strictly less than all its children's y-coordinates, and (b) no two sibling subtrees overlap in x-coordinate ranges.

**Validates: Requirements 2.5**

### Property 7: Branch children get distinct edge colors

*For any* node with K > 1 children, the K edges connecting the parent to its children should each be assigned a distinct color.

**Validates: Requirements 2.6**

### Property 8: Adding a child node to any tree preserves structure

*For any* valid conversation tree of arbitrary depth and branching factor, and any existing node chosen as parent, adding a new child node should: (a) increase the total node count by 1, (b) set the new node's parent_id to the chosen parent, (c) make the new node appear in the parent's children list, and (d) leave all other nodes and their relationships unchanged.

**Validates: Requirements 3.3, 3.4**

### Property 9: Deleting a node removes it and all descendants

*For any* conversation tree and any non-root node selected for deletion, after deletion: (a) the selected node and all its descendants should be absent from the tree, (b) all other nodes should remain unchanged, and (c) the parent of the deleted node should no longer list it as a child.

**Validates: Requirements 3.6**

### Property 10: Branch path is exactly root-to-node ancestor chain

*For any* conversation tree and any node N, the assembled branch path should be the ordered sequence [root, ..., N] where each element's parent_id equals the previous element's id. No node outside this direct ancestor chain should appear in the path.

**Validates: Requirements 4.1, 4.2, 4.4**

### Property 11: Token truncation preserves system prompt and recent messages

*For any* branch path that exceeds a given token limit, after truncation: (a) the system prompt message (if present) should remain as the first message, (b) the most recent K messages should be preserved (where K is the maximum that fits within the limit alongside the system prompt), and (c) the total estimated token count should not exceed the limit.

**Validates: Requirements 4.5**

### Property 12: Multi-model requests send identical context

*For any* set of selected models (size >= 2) and any branch path context, the message array sent to each model's API should be identical.

**Validates: Requirements 5.1**

### Property 13: Selected response used in context assembly

*For any* multi-response node with a `selected_response` index, when assembling the branch path through that node, the context should include only the content of the response at the selected index — not the content of any other response in the node.

**Validates: Requirements 5.4**

### Property 14: Multi-response node contains required fields for all responses

*For any* multi-response node, each entry in the `responses` array should contain: model, provider, content (or error message), success boolean, and response_time_ms. Both successful and failed responses should be present in the array.

**Validates: Requirements 5.5, 5.6**

### Property 15: Node search returns exactly matching nodes

*For any* conversation tree and any search term, the filtered result set should contain exactly those nodes whose content includes the search term (case-insensitive), and no others.

**Validates: Requirements 6.5**

### Property 16: Tree serialization round trip

*For any* valid conversation tree, serializing it to JSON and then deserializing it back should produce a tree with identical node count, identical node ids, identical parent-child relationships, and identical content for every node.

**Validates: Requirements 7.1, 7.2, 7.5**

### Property 17: Legacy linear chat converts to valid single-branch tree

*For any* legacy chat with N messages in linear format, converting to tree format should produce exactly N nodes forming a single chain where: (a) the first node has parent_id = null, (b) each subsequent node's parent_id equals the previous node's id, (c) each node's role and content match the original message at the same position, and (d) the format_version is set to 2.

**Validates: Requirements 7.3**

### Property 18: Chat folder grouping is correct

*For any* set of chats with various folder_name values, the grouping function should produce groups where: (a) each group contains exactly the chats with that folder_name, (b) the sum of all group sizes plus ungrouped chats equals the total chat count, and (c) no chat appears in more than one group.

**Validates: Requirements 8.4**

### Property 19: Streaming chunk accumulation equals full response

*For any* sequence of text chunks, accumulating them into a node's content should produce a string equal to the concatenation of all chunks in order. If the stream is interrupted after K chunks, the node content should equal the concatenation of the first K chunks.

**Validates: Requirements 9.1, 9.4**

### Property 20: File contents prepended to message

*For any* user message text and any set of attached files, the message sent to the LLM should start with the concatenated file contents (each prefixed with the filename) followed by the original user message text.

**Validates: Requirements 10.3**

### Property 21: System prompt included in all LLM contexts

*For any* branch path context assembly, if behavior.txt content exists, the first message in the assembled context should be a system role message containing the behavior.txt content.

**Validates: Requirements 11.4**

## Error Handling

### Frontend Errors

| Error Scenario | Handling Strategy |
|---|---|
| Canvas transform produces NaN/Infinity | Clamp scale to [0.1, 3.0], reset offset if NaN detected |
| Node DOM element fails to render | Log error, skip node, show error indicator on parent edge |
| WebSocket/SSE connection drops mid-stream | Preserve partial content in node, show error indicator + "Retry" button |
| Dagre layout fails (cyclic graph, etc.) | Fall back to simple vertical stack layout, log warning |
| LocalStorage/JSON parse error on chat load | Show error toast, offer to delete corrupted file |
| Legacy chat conversion fails | Preserve original file, show error, allow manual retry |
| Command palette action throws | Catch in executor, show error in palette, don't crash |

### Backend Errors

| Error Scenario | Handling Strategy |
|---|---|
| LLM API call fails (timeout, auth, rate limit) | Return error in SSE stream with `type: "error"` or `type: "model_error"`, preserve partial response |
| Invalid node_id in request | Return 404 with descriptive error message |
| Chat file corrupted/unreadable | Return 500, log error, don't delete file |
| Concurrent writes to same chat file | Use file locking (fcntl/msvcrt) or atomic write (write to temp, rename) |
| Token count estimation overflow | Cap at model's max context, truncate aggressively |
| File upload too large | Return 413, configurable max size (default 10MB per file) |

### Data Integrity

- All tree mutations (add/delete node) validate tree invariants before persisting: no cycles, single root, all parent_ids reference existing nodes
- Conversion from v1→v2 format is non-destructive: original file is backed up before overwrite
- Node IDs are UUIDs — collision probability is negligible

## Testing Strategy

### Unit Tests

Focus on specific examples and edge cases:
- Empty tree operations (add first node, delete only node)
- Single-node tree edge cases
- Legacy conversion with empty messages array
- Legacy conversion with multi-model response format (the `---` separator pattern)
- Token truncation with exactly-at-limit messages
- Search with empty string, special regex characters
- Zoom at scale boundaries (0.1, 3.0)
- Pan with zero delta
- File attachment with empty file content
- Multi-response node with all failures
- Multi-response node with single model (should behave like regular node)

### Property-Based Tests

Use **fast-check** (JavaScript) for frontend properties and **Hypothesis** (Python) for backend properties. Each property test runs a minimum of 100 iterations.

Each test is tagged with a comment referencing the design property:
```
// Feature: canvas-chat-revamp, Property {N}: {property title}
```

**Frontend (fast-check):**
- Property 1: Zoom preserves point under cursor
- Property 2: Pan translates viewport exactly
- Property 3: Minimap click maps to correct canvas center
- Property 4: Edge set matches parent-child relationships
- Property 5: Message truncation respects 3-line limit
- Property 6: Auto-layout produces valid tree positions
- Property 7: Branch children get distinct edge colors
- Property 8: Adding a child node to any tree preserves structure
- Property 9: Deleting a node removes it and all descendants
- Property 10: Branch path is exactly root-to-node ancestor chain
- Property 11: Token truncation preserves system prompt and recent messages
- Property 13: Selected response used in context assembly
- Property 15: Node search returns exactly matching nodes
- Property 16: Tree serialization round trip
- Property 19: Streaming chunk accumulation equals full response

**Backend (Hypothesis):**
- Property 12: Multi-model requests send identical context
- Property 14: Multi-response node contains required fields
- Property 17: Legacy linear chat converts to valid single-branch tree
- Property 18: Chat folder grouping is correct
- Property 20: File contents prepended to message
- Property 21: System prompt included in all LLM contexts

### Test Generators

Custom generators needed for property tests:

**Tree Generator**: Generate random valid conversation trees with configurable max depth (1-20), max branching factor (1-5), and random message content. Ensures single root, no cycles, valid parent_id references.

**Legacy Chat Generator**: Generate random v1-format chat objects with 0-50 messages, random roles alternating user/assistant, random content strings.

**Canvas State Generator**: Generate random (offsetX, offsetY, scale) tuples within valid ranges.

**Multi-Response Generator**: Generate random multi-response nodes with 2-8 responses, mix of success/failure, random content and timing.
