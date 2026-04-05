# Requirements Document

## Introduction

A complete revamp of the existing LLM chat interface into a canvas-style, node-graph conversation system. The new interface replaces the linear chat view with a visual canvas where conversations are represented as connected nodes. Users can branch off at any message, creating a tree structure with automatic context management per branch. Multi-LLM comparison is a first-class feature, allowing the same prompt to be sent to multiple models with side-by-side response display. The UI targets power users (developers) and prioritizes information density, keyboard shortcuts, and advanced controls over simplicity.

## Glossary

- **Canvas**: The main interactive workspace area where conversation nodes are rendered on a pannable, zoomable 2D surface
- **Node**: A visual element on the Canvas representing a single message (user prompt or assistant response) in the conversation
- **Branch**: A divergent path in the conversation tree, created when a user sends a new prompt from a non-leaf Node
- **Branch_Path**: The ordered sequence of Nodes from the root Node to a specific leaf Node, representing the full context for that conversation thread
- **Conversation_Tree**: The complete tree data structure of a chat, consisting of all Nodes and their parent-child relationships
- **Context_Manager**: The subsystem responsible for assembling the correct message history (Branch_Path) to send to an LLM based on which Node the user is interacting from
- **Multi_Response_Node**: A special Node that contains responses from multiple LLMs to the same prompt, displayed side-by-side
- **Chat_Engine**: The backend subsystem (Flask server) that handles LLM API calls, streaming, and chat persistence
- **Node_Editor**: The UI component for composing and sending messages from a selected Node on the Canvas
- **Minimap**: A small overview panel showing the entire Conversation_Tree layout for quick navigation
- **Provider**: An LLM API service (OpenAI, Anthropic, Coforge) configured in credentials.json

## Requirements

### Requirement 1: Canvas Workspace

**User Story:** As a developer, I want a pannable and zoomable canvas workspace, so that I can visually navigate complex branching conversations.

#### Acceptance Criteria

1. THE Canvas SHALL render on the main content area as a 2D surface supporting pan (click-drag) and zoom (scroll wheel) interactions
2. WHEN the user scrolls the mouse wheel over the Canvas, THE Canvas SHALL zoom in or out centered on the cursor position
3. WHEN the user clicks and drags on an empty area of the Canvas, THE Canvas SHALL pan the viewport in the direction of the drag
4. THE Canvas SHALL display a Minimap in the bottom-right corner showing the full Conversation_Tree layout with a viewport indicator
5. WHEN the user clicks a location on the Minimap, THE Canvas SHALL center the viewport on the corresponding area of the Conversation_Tree
6. THE Canvas SHALL support keyboard shortcuts: Ctrl+0 to reset zoom to 100%, Ctrl+= to zoom in, Ctrl+- to zoom out, and Space+drag to pan

### Requirement 2: Node-Based Message Display

**User Story:** As a developer, I want each message displayed as a distinct visual node on the canvas, so that I can see the conversation structure at a glance.

#### Acceptance Criteria

1. THE Canvas SHALL render each message in the Conversation_Tree as a Node with a distinct visual style for user messages (one color) and assistant messages (another color)
2. THE Canvas SHALL draw directed edges (lines with arrows) from each parent Node to its child Nodes to visualize the tree structure
3. WHEN a Node contains a long message, THE Node SHALL display a truncated preview (first 3 lines) with an expand/collapse toggle
4. WHEN the user clicks on a Node, THE Canvas SHALL select that Node, highlight it, and display its full content in a detail panel
5. THE Canvas SHALL auto-layout Nodes in a top-down tree arrangement with configurable spacing, and allow manual repositioning of individual Nodes via drag
6. WHEN a Node has multiple child Nodes (branches), THE Canvas SHALL visually distinguish each branch with a unique accent color on the connecting edge

### Requirement 3: Conversation Branching

**User Story:** As a developer, I want to branch off at any point in a conversation, so that I can explore alternative prompts or directions without losing the original thread.

#### Acceptance Criteria

1. WHEN the user right-clicks on any Node in the Conversation_Tree, THE Canvas SHALL display a context menu with a "Branch from here" option
2. WHEN the user selects "Branch from here", THE Node_Editor SHALL open pre-focused for input, with the selected Node set as the parent for the new message
3. WHEN the user submits a message from a branch point, THE Chat_Engine SHALL create a new child Node under the selected parent Node in the Conversation_Tree
4. THE Conversation_Tree SHALL support unlimited depth and unlimited branching at any Node
5. WHEN a new branch is created, THE Canvas SHALL auto-layout the new branch and animate the transition to show the new Node
6. WHEN the user deletes a branch, THE Chat_Engine SHALL remove the selected Node and all its descendant Nodes from the Conversation_Tree

### Requirement 4: Automatic Context Management Per Branch

**User Story:** As a developer, I want each branch to automatically inherit the correct conversation context from its ancestors, so that LLM responses are coherent with the branch history.

#### Acceptance Criteria

1. WHEN the user sends a message from a Node, THE Context_Manager SHALL assemble the message history by traversing the Branch_Path from the root Node to the selected parent Node
2. THE Context_Manager SHALL include only the Nodes along the direct Branch_Path (root to parent) as the conversation history sent to the LLM, excluding sibling branches
3. WHEN the user hovers over a Node, THE Canvas SHALL highlight the full Branch_Path from root to that Node to visualize the context chain
4. THE Chat_Engine SHALL send the assembled Branch_Path messages in chronological order (root-first) to the LLM API
5. IF the assembled Branch_Path exceeds the token limit of the selected model, THEN THE Context_Manager SHALL truncate the oldest messages in the Branch_Path while preserving the system prompt and the most recent messages

### Requirement 5: Multi-LLM Comparison

**User Story:** As a developer, I want to send the same prompt to multiple LLMs simultaneously and compare their responses side-by-side, so that I can evaluate model quality and choose the best response.

#### Acceptance Criteria

1. WHEN the user selects multiple models and sends a message, THE Chat_Engine SHALL send the same prompt and context to each selected model in parallel
2. THE Canvas SHALL render a Multi_Response_Node that displays each model's response in a side-by-side tabbed or columnar layout within a single Node
3. WHEN streaming responses from multiple models, THE Multi_Response_Node SHALL display each model's streaming output independently with individual progress indicators
4. WHEN the user selects a preferred response from a Multi_Response_Node, THE Context_Manager SHALL use only the selected response as the assistant message for subsequent context assembly on that branch
5. IF one or more LLM calls fail in a multi-model request, THEN THE Multi_Response_Node SHALL display the error for the failed model while continuing to show successful responses from other models
6. THE Multi_Response_Node SHALL display the model name, Provider name, and response time for each response

### Requirement 6: Sleek Power-User Interface

**User Story:** As a developer, I want a dark, information-dense UI with keyboard-driven workflows, so that I can work efficiently without excessive mouse interaction.

#### Acceptance Criteria

1. THE Canvas SHALL use a dark theme with high-contrast syntax highlighting for code blocks within Nodes
2. THE Canvas SHALL support a command palette (Ctrl+K) that provides quick access to actions: new chat, search nodes, switch branch, toggle minimap, and change model
3. WHEN the user presses Ctrl+Enter in the Node_Editor, THE Chat_Engine SHALL send the message
4. WHEN the user presses Escape, THE Node_Editor SHALL close without sending
5. THE Canvas SHALL support Ctrl+F to open a search overlay that filters and highlights Nodes containing the search term
6. THE Canvas SHALL display a status bar at the bottom showing: current branch depth, total node count, selected model, and streaming status

### Requirement 7: Chat Persistence with Tree Structure

**User Story:** As a developer, I want my branching conversations saved and loaded correctly, so that I can resume complex explorations across sessions.

#### Acceptance Criteria

1. THE Chat_Engine SHALL persist each Conversation_Tree as a JSON file in the chat_history directory, using a tree-structured data format with parent-child Node references
2. WHEN the user loads an existing chat, THE Canvas SHALL reconstruct the full Conversation_Tree from the persisted JSON and render all Nodes and edges
3. THE Chat_Engine SHALL maintain backward compatibility by loading existing linear chat JSON files and converting them to single-branch Conversation_Trees
4. WHEN any Node is added, deleted, or modified, THE Chat_Engine SHALL save the updated Conversation_Tree to disk within 1 second
5. THE Chat_Engine SHALL store each Node with: id, parent_id, role, content, model, provider, timestamp, and position coordinates on the Canvas

### Requirement 8: Sidebar and Chat Management

**User Story:** As a developer, I want a sidebar to manage my chats, folders, and model selection, so that I can organize and access my conversations efficiently.

#### Acceptance Criteria

1. THE Canvas SHALL display a collapsible sidebar on the left containing: chat list, folder groups, model selector, and notes section
2. WHEN the user creates a new chat, THE Chat_Engine SHALL initialize an empty Conversation_Tree with a root Node placeholder and display it on the Canvas
3. WHEN the user selects a chat from the sidebar, THE Canvas SHALL load and render the corresponding Conversation_Tree
4. THE sidebar SHALL support folder-based grouping of chats with collapsible folder headers and chat counts
5. THE sidebar SHALL provide both single-model and multi-model selection modes, consistent with the existing provider/model configuration from credentials.json
6. WHEN the user toggles the sidebar with Ctrl+B, THE Canvas SHALL expand or collapse the sidebar with an animated transition

### Requirement 9: Streaming Response Display

**User Story:** As a developer, I want to see LLM responses stream in real-time within canvas nodes, so that I get immediate feedback while waiting for full responses.

#### Acceptance Criteria

1. WHEN the Chat_Engine receives a streaming response, THE target Node SHALL display the response text incrementally as chunks arrive via Server-Sent Events
2. WHILE a response is streaming, THE target Node SHALL display a pulsing indicator and the text "Generating..." in its status area
3. WHEN streaming completes, THE target Node SHALL render the full response with markdown formatting (headings, code blocks, lists, tables)
4. IF a streaming connection is interrupted, THEN THE target Node SHALL display the partial response received so far with an error indicator and a "Retry" button
5. WHILE a response is streaming, THE Node_Editor SHALL disable the send button to prevent concurrent requests on the same branch

### Requirement 10: File Upload Integration

**User Story:** As a developer, I want to attach files to my prompts, so that I can provide code or documents as context to the LLM.

#### Acceptance Criteria

1. THE Node_Editor SHALL include a file attachment button that opens a file picker supporting both individual files and folder selection
2. WHEN files are attached, THE Node_Editor SHALL display file tags showing the filename and a remove button for each attached file
3. WHEN a message with attached files is sent, THE Chat_Engine SHALL prepend the file contents to the message text before sending to the LLM
4. THE user Node SHALL display an attachment indicator showing the count of attached files

### Requirement 11: Notes System

**User Story:** As a developer, I want an integrated notes editor, so that I can keep reference material alongside my conversations.

#### Acceptance Criteria

1. THE sidebar SHALL include a notes section listing all text notes from the text_notes directory
2. WHEN the user opens a note, THE Canvas main area SHALL display a full-screen text editor overlay with the note content
3. WHEN the user saves a note (Ctrl+S), THE Chat_Engine SHALL persist the note content to the text_notes directory
4. THE Chat_Engine SHALL load behavior instructions from text_notes/behavior.txt and include them as the system prompt for all LLM requests
