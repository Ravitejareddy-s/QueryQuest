# Implementation Plan: Canvas Chat Revamp

## Overview

Transform the existing linear LLM chat interface into a canvas-based, node-graph conversation system. The implementation proceeds bottom-up: data model and tree engine first, then backend API changes, then frontend canvas rendering, then UI components (editor, minimap, command palette, sidebar), and finally integration wiring. JavaScript for frontend, Python for backend.

## Tasks

- [x] 1. Set up project structure and dependencies
  - Add Dagre.js and fast-check (dev) to the project via CDN or local files in `static/`
  - Add Hypothesis to Python dev dependencies
  - Create `static/canvas.js` as the new main frontend module (will replace `static/script.js` incrementally)
  - Create `static/canvas.css` for canvas-specific styles
  - Update `templates/index.html` to include Dagre.js script tag and new CSS/JS files
  - _Requirements: 1.1, 2.5_

- [x] 2. Implement TreeEngine (in-memory tree state)
  - [x] 2.1 Create TreeEngine class with core data structures
    - Implement `nodes` Map, `rootId`, `addNode`, `getNode`, `getChildren`, `getParent`
    - Implement `removeNode` (node + all descendants recursive removal)
    - Implement `getBranchPath` (walk parent chain from node to root, return in root-first order)
    - Implement `getAllDescendants`, `getLeaves`
    - _Requirements: 3.3, 3.4, 3.6, 4.1, 4.2_

  - [x] 2.2 Implement serialization and legacy migration
    - Implement `toJSON` and `fromJSON` for tree-structured chat format (format_version: 2)
    - Implement `fromLinearChat` to convert legacy v1 `{messages: [...]}` to tree nodes with parent_id chain
    - Auto-detect format: if `nodes` key exists → v2, if `messages` key → v1 auto-convert
    - _Requirements: 7.1, 7.2, 7.3_

  - [x] 2.3 Implement Dagre-based auto-layout
    - Implement `computeLayout` using Dagre.js to produce top-down tree positions
    - Configure node spacing (vertical: 150px, horizontal: 250px)
    - Return Map of nodeId → {x, y} positions
    - _Requirements: 2.5_

  - [x] 2.4 Write property test: Tree serialization round trip (Property 16)
    - **Property 16: Tree serialization round trip**
    - Generate random valid trees, serialize to JSON, deserialize, verify identical structure
    - **Validates: Requirements 7.1, 7.2, 7.5**

  - [x] 2.5 Write property test: Adding a child node preserves structure (Property 8)
    - **Property 8: Adding a child node to any tree preserves structure**
    - Generate random trees, add child to random parent, verify count +1, parent_id correct, other nodes unchanged
    - **Validates: Requirements 3.3, 3.4**

  - [x] 2.6 Write property test: Deleting a node removes descendants (Property 9)
    - **Property 9: Deleting a node removes it and all descendants**
    - Generate random trees, delete random non-root node, verify node + descendants gone, others unchanged
    - **Validates: Requirements 3.6**

  - [x] 2.7 Write property test: Branch path is root-to-node chain (Property 10)
    - **Property 10: Branch path is exactly root-to-node ancestor chain**
    - Generate random trees, pick random node, verify path is [root, ..., node] with correct parent_id chain
    - **Validates: Requirements 4.1, 4.2, 4.4**

  - [x] 2.8 Write property test: Legacy conversion produces valid single-branch tree (Property 17)
    - **Property 17: Legacy linear chat converts to valid single-branch tree**
    - Generate random v1 chats, convert, verify N nodes, single chain, matching roles/content, format_version=2
    - **Validates: Requirements 7.3**

- [x] 3. Implement ContextAssembler
  - [x] 3.1 Create ContextAssembler class
    - Implement `assembleBranchContext(nodeId)` — walk branch path, build `[{role, content}]` array
    - Handle multi-response nodes: use `selected_response` index to pick the correct response content
    - Implement `estimateTokenCount` (simple word-count * 1.3 heuristic)
    - Implement `truncateToTokenLimit` — preserve system prompt (first message) and most recent messages, drop oldest middle messages
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 5.4_

  - [x] 3.2 Write property test: Token truncation preserves system prompt and recent (Property 11)
    - **Property 11: Token truncation preserves system prompt and recent messages**
    - Generate random branch paths with system prompt, apply truncation, verify system prompt first, recent messages preserved, total under limit
    - **Validates: Requirements 4.5**

  - [x] 3.3 Write property test: Selected response used in context (Property 13)
    - **Property 13: Selected response used in context assembly**
    - Generate trees with multi-response nodes, set selected_response, verify only that response appears in assembled context
    - **Validates: Requirements 5.4**

- [x] 4. Checkpoint — Verify tree engine and context assembler
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Implement backend tree API endpoints
  - [x] 5.1 Add tree persistence and legacy conversion to app.py
    - Implement `convert_linear_to_tree(chat_data)` function in `app.py`
    - Implement `assemble_branch_path(nodes, target_node_id)` function
    - Modify `load_chat_history` to auto-detect format and convert v1→v2 on load
    - Implement `save_tree_chat(chat_id, nodes, title, folder_name)` with `format_version: 2`
    - _Requirements: 7.1, 7.3, 7.4, 7.5_

  - [x] 5.2 Add new tree CRUD API routes
    - `POST /api/chat/tree` — save full conversation tree
    - `POST /api/chat/<chat_id>/node` — add a node (body: parent_id, role, content, model, provider)
    - `DELETE /api/chat/<chat_id>/node/<node_id>` — delete node + descendants
    - Validate tree invariants on mutation: no cycles, single root, valid parent_ids
    - _Requirements: 3.3, 3.6, 7.1, 7.4_

  - [x] 5.3 Modify streaming endpoint for tree context
    - Update `POST /api/chat/stream` to accept `parent_node_id` parameter
    - Assemble branch path server-side using `assemble_branch_path`
    - Create new node in tree after streaming completes
    - Maintain backward compatibility: if no `parent_node_id`, fall back to existing linear behavior
    - _Requirements: 4.1, 4.4, 9.1_

  - [x] 5.4 Write property test: Legacy conversion (Property 17, backend)
    - **Property 17: Legacy linear chat converts to valid single-branch tree**
    - Use Hypothesis to generate random v1 chat dicts, convert, verify chain structure
    - **Validates: Requirements 7.3**

  - [x] 5.5 Write property test: Multi-model sends identical context (Property 12)
    - **Property 12: Multi-model requests send identical context**
    - Use Hypothesis to verify `assemble_branch_path` produces same result regardless of which model is selected
    - **Validates: Requirements 5.1**

  - [x] 5.6 Write property test: Chat folder grouping (Property 18)
    - **Property 18: Chat folder grouping is correct**
    - Use Hypothesis to generate random chat lists with folder_names, verify grouping correctness
    - **Validates: Requirements 8.4**

  - [x] 5.7 Write property test: File contents prepended (Property 20)
    - **Property 20: File contents prepended to message**
    - Use Hypothesis to generate random file lists and messages, verify prepend format
    - **Validates: Requirements 10.3**

  - [x] 5.8 Write property test: System prompt included (Property 21)
    - **Property 21: System prompt included in all LLM contexts**
    - Use Hypothesis to verify behavior.txt content appears as first system message
    - **Validates: Requirements 11.4**

- [x] 6. Checkpoint — Verify backend API and persistence
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement CanvasManager (pan/zoom viewport)
  - [x] 7.1 Create CanvasManager class
    - Implement pan (click-drag on empty area), zoom (scroll wheel centered on cursor), and CSS transform application
    - Implement `screenToCanvas` and `canvasToScreen` coordinate transforms
    - Implement `resetZoom` (Ctrl+0), zoom in (Ctrl+=), zoom out (Ctrl+-)
    - Implement `centerOnNode(nodeId)` with smooth animation
    - Implement `getViewportBounds` for visible area calculation
    - Clamp scale to [0.1, 3.0], guard against NaN/Infinity
    - _Requirements: 1.1, 1.2, 1.3, 1.6_

  - [x] 7.2 Write property test: Zoom preserves point under cursor (Property 1)
    - **Property 1: Zoom preserves point under cursor**
    - Generate random canvas states and cursor positions, apply zoom, verify point stability
    - **Validates: Requirements 1.2**

  - [x] 7.3 Write property test: Pan translates viewport exactly (Property 2)
    - **Property 2: Pan translates viewport exactly**
    - Generate random canvas states and drag deltas, verify offset changes and scale unchanged
    - **Validates: Requirements 1.3**

- [ ] 8. Implement NodeRenderer and EdgeRenderer
  - [ ] 8.1 Create NodeRenderer class
    - Implement `renderNode` — create DOM element with role-based styling (user: blue, assistant: gray)
    - Implement truncated preview (first 3 lines) with expand/collapse toggle
    - Implement `selectNode` / `deselectAll` with highlight styling
    - Implement `updateNodeContent` for streaming text updates
    - Implement `setNodePosition` using CSS `left`/`top` on absolutely positioned elements
    - Implement `removeNodeElement` for node deletion
    - Implement attachment indicator showing file count on user nodes
    - _Requirements: 2.1, 2.3, 2.4, 9.1, 9.2, 9.3, 10.4_

  - [ ] 8.2 Create EdgeRenderer class
    - Implement SVG-based edge drawing between parent and child nodes (directed arrows)
    - Implement `highlightPath` to highlight branch path on node hover
    - Implement distinct branch colors for nodes with multiple children
    - Implement `renderAllEdges` from TreeEngine state
    - _Requirements: 2.2, 2.6, 4.3_

  - [ ] 8.3 Write property test: Edge set matches parent-child relationships (Property 4)
    - **Property 4: Edge set matches parent-child relationships**
    - Generate random trees, render edges, verify edge count = N-1 and each edge matches a parent-child pair
    - **Validates: Requirements 2.2**

  - [ ] 8.4 Write property test: Message truncation respects 3-line limit (Property 5)
    - **Property 5: Message truncation respects 3-line limit**
    - Generate random multi-line strings, truncate, verify at most 3 lines in preview
    - **Validates: Requirements 2.3**

  - [ ] 8.5 Write property test: Auto-layout produces valid positions (Property 6)
    - **Property 6: Auto-layout produces valid tree positions**
    - Generate random trees, compute layout, verify parent.y < child.y and no sibling overlap
    - **Validates: Requirements 2.5**

  - [ ] 8.6 Write property test: Branch children get distinct edge colors (Property 7)
    - **Property 7: Branch children get distinct edge colors**
    - Generate random trees with multi-child nodes, verify distinct colors per parent's edges
    - **Validates: Requirements 2.6**

- [ ] 9. Checkpoint — Verify canvas rendering pipeline
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Implement NodeEditor and multi-response handling
  - [ ] 10.1 Create NodeEditor class
    - Implement floating message composer that opens attached to a selected node
    - Implement `open(parentNodeId)` / `close()` / `submit()`
    - Implement file attachment with file picker (files + folders), file tags with remove buttons
    - Wire Ctrl+Enter to send, Escape to close
    - Disable send button while streaming is active
    - _Requirements: 3.1, 3.2, 6.3, 6.4, 9.5, 10.1, 10.2, 10.3_

  - [ ] 10.2 Implement multi-response node rendering
    - Render Multi_Response_Node with tabbed/columnar layout showing each model's response
    - Display model name, provider, response time per response
    - Support selecting a preferred response (sets `selected_response` index)
    - Show individual streaming progress per model
    - Display errors for failed models alongside successful responses
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6_

  - [ ] 10.3 Write property test: Multi-response node required fields (Property 14)
    - **Property 14: Multi-response node contains required fields for all responses**
    - Generate random multi-response nodes, verify each response has model, provider, content, success, response_time_ms
    - **Validates: Requirements 5.5, 5.6**

- [ ] 11. Implement Minimap, CommandPalette, and Sidebar
  - [ ] 11.1 Create Minimap component
    - Render scaled-down overview of full tree in bottom-right corner
    - Draw viewport indicator rectangle
    - Implement click-to-navigate: click on minimap pans canvas to corresponding area
    - Update on pan/zoom/tree changes
    - _Requirements: 1.4, 1.5_

  - [ ] 11.2 Create CommandPalette component
    - Implement Ctrl+K overlay with fuzzy-filtered command list
    - Register commands: new chat, search nodes, switch branch, toggle minimap, change model
    - Implement Ctrl+F search overlay that filters and highlights nodes by content
    - _Requirements: 6.2, 6.5_

  - [ ] 11.3 Refactor Sidebar for canvas integration
    - Preserve existing chat list, folder groups, model selector, notes section
    - Wire chat selection to load tree into canvas (instead of rendering linear messages)
    - Wire new chat to initialize empty tree with root placeholder
    - Implement Ctrl+B toggle with animated collapse/expand
    - Implement single-model and multi-model selection modes
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

  - [ ] 11.4 Implement status bar
    - Display current branch depth, total node count, selected model, and streaming status at bottom of canvas
    - _Requirements: 6.6_

  - [ ] 11.5 Write property test: Minimap click maps to correct canvas center (Property 3)
    - **Property 3: Minimap click maps to correct canvas center**
    - Generate random minimap dimensions, canvas bounds, click positions, verify proportional mapping
    - **Validates: Requirements 1.5**

  - [ ] 11.6 Write property test: Node search returns exactly matching nodes (Property 15)
    - **Property 15: Node search returns exactly matching nodes**
    - Generate random trees and search terms, verify result set matches case-insensitive content search
    - **Validates: Requirements 6.5**

- [ ] 12. Checkpoint — Verify all UI components
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 13. Integration wiring and streaming
  - [ ] 13.1 Wire frontend components together
    - Initialize all components in `canvas.js`: CanvasManager, TreeEngine, NodeRenderer, EdgeRenderer, ContextAssembler, NodeEditor, Minimap, CommandPalette, Sidebar
    - Wire NodeEditor submit → ContextAssembler → fetch POST to backend → SSE stream → NodeRenderer update
    - Wire branching: right-click context menu on node → "Branch from here" → NodeEditor.open(parentId)
    - Wire node selection → detail panel display
    - Wire branch path highlight on node hover
    - _Requirements: 3.1, 3.2, 3.3, 3.5, 4.3, 9.1_

  - [ ] 13.2 Wire streaming response display
    - Connect SSE stream events to NodeRenderer.updateNodeContent for real-time text display
    - Show pulsing "Generating..." indicator during stream
    - Render full markdown on stream completion
    - Handle stream interruption: show partial content + error indicator + Retry button
    - Handle multi-model streaming: independent progress per model in Multi_Response_Node
    - _Requirements: 9.1, 9.2, 9.3, 9.4_

  - [ ] 13.3 Wire file upload and notes integration
    - Connect file attachment in NodeEditor to existing `/api/upload` endpoint
    - Prepend file contents to message before sending
    - Wire notes section to existing notes API, display full-screen editor overlay
    - Ensure behavior.txt loaded as system prompt
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 11.1, 11.2, 11.3, 11.4_

  - [ ] 13.4 Update templates/index.html for canvas layout
    - Replace main content area with canvas container div + SVG overlay for edges
    - Add minimap container, command palette overlay, status bar elements
    - Add context menu HTML for right-click branching
    - Keep sidebar structure, update wiring to canvas
    - _Requirements: 1.1, 1.4, 6.6_

  - [ ] 13.5 Write property test: Streaming chunk accumulation (Property 19)
    - **Property 19: Streaming chunk accumulation equals full response**
    - Generate random chunk sequences, accumulate, verify concatenation matches full string
    - **Validates: Requirements 9.1, 9.4**

- [ ] 14. Canvas styles and keyboard shortcuts
  - [ ] 14.1 Create canvas.css with dark theme styles
    - Style canvas container, node elements (user/assistant colors), edges, selection highlights
    - Style minimap, command palette overlay, status bar, context menu
    - Style NodeEditor floating panel, multi-response tabbed layout
    - High-contrast syntax highlighting for code blocks in nodes
    - Responsive adjustments for sidebar collapse
    - _Requirements: 6.1_

  - [ ] 14.2 Wire all keyboard shortcuts
    - Ctrl+0: reset zoom, Ctrl+=: zoom in, Ctrl+-: zoom out, Space+drag: pan
    - Ctrl+K: command palette, Ctrl+F: search, Ctrl+B: toggle sidebar
    - Ctrl+Enter: send message, Escape: close editor
    - Ctrl+S: save note (in notes view)
    - _Requirements: 1.6, 6.2, 6.3, 6.4, 6.5, 8.6, 11.3_

- [ ] 15. Backward compatibility and auto-save
  - [ ] 15.1 Ensure backward compatibility for 555 existing chats
    - Verify `load_chat_history` auto-detects v1 format and converts to v2 tree on load
    - Converted chats render correctly as single-branch trees on canvas
    - Original files preserved until explicitly saved in new format
    - _Requirements: 7.3_

  - [ ] 15.2 Implement auto-save on tree mutations
    - Save updated tree to disk within 1 second of any node add/delete/modify
    - Use debounced save to avoid excessive writes
    - Implement atomic write (write to temp file, rename) to prevent corruption
    - _Requirements: 7.4_

- [ ] 16. Final checkpoint — Full integration verification
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document (21 properties total)
- Frontend tests use fast-check, backend tests use Hypothesis
- The existing `static/script.js` is preserved during development; `canvas.js` is the new entry point
- Legacy chat files (555 existing) are auto-converted on load, not batch-migrated
