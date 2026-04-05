"""Unit tests for tree persistence and legacy conversion functions in app.py."""
import unittest
import json
import os
import uuid
from hypothesis import given, settings
from hypothesis import strategies as st
from app import (
    convert_linear_to_tree, assemble_branch_path, load_chat_history,
    save_tree_chat, validate_tree_invariants, group_chats_by_folder,
    prepend_file_contents, build_context_with_system_prompt, app
)


class TestConvertLinearToTree(unittest.TestCase):
    """Tests for convert_linear_to_tree function."""

    def test_basic_conversion(self):
        """Two-message chat converts to two-node chain."""
        chat_data = {
            "id": "test-123",
            "title": "Test Chat",
            "folder_name": "test-folder",
            "created_at": "2025-01-15T10:00:00",
            "updated_at": "2025-01-15T10:30:00",
            "messages": [
                {"role": "user", "content": "Hello"},
                {"role": "assistant", "content": "Hi there!"}
            ]
        }
        result = convert_linear_to_tree(chat_data)

        self.assertEqual(result["format_version"], 2)
        self.assertEqual(result["id"], "test-123")
        self.assertEqual(result["title"], "Test Chat")
        self.assertEqual(result["folder_name"], "test-folder")
        self.assertEqual(len(result["nodes"]), 2)

        # First node: root, no parent
        self.assertIsNone(result["nodes"][0]["parent_id"])
        self.assertEqual(result["nodes"][0]["role"], "user")
        self.assertEqual(result["nodes"][0]["content"], "Hello")

        # Second node: child of first
        self.assertEqual(result["nodes"][1]["parent_id"], result["nodes"][0]["id"])
        self.assertEqual(result["nodes"][1]["role"], "assistant")
        self.assertEqual(result["nodes"][1]["content"], "Hi there!")

    def test_empty_messages(self):
        """Chat with no messages converts to tree with no nodes."""
        chat_data = {
            "id": "empty",
            "title": "Empty",
            "folder_name": None,
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": []
        }
        result = convert_linear_to_tree(chat_data)
        self.assertEqual(result["format_version"], 2)
        self.assertEqual(len(result["nodes"]), 0)

    def test_single_message(self):
        """Single message converts to single root node."""
        chat_data = {
            "id": "single",
            "title": "Single",
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": [{"role": "user", "content": "Just me"}]
        }
        result = convert_linear_to_tree(chat_data)
        self.assertEqual(len(result["nodes"]), 1)
        self.assertIsNone(result["nodes"][0]["parent_id"])
        self.assertEqual(result["nodes"][0]["content"], "Just me")

    def test_node_ids_are_unique(self):
        """All generated node IDs should be unique UUIDs."""
        chat_data = {
            "id": "ids",
            "title": "IDs",
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": [
                {"role": "user", "content": "a"},
                {"role": "assistant", "content": "b"},
                {"role": "user", "content": "c"},
                {"role": "assistant", "content": "d"},
            ]
        }
        result = convert_linear_to_tree(chat_data)
        ids = [n["id"] for n in result["nodes"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_chain_structure(self):
        """Nodes form a single chain: each node's parent_id is the previous node's id."""
        chat_data = {
            "id": "chain",
            "title": "Chain",
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": [
                {"role": "user", "content": "1"},
                {"role": "assistant", "content": "2"},
                {"role": "user", "content": "3"},
            ]
        }
        result = convert_linear_to_tree(chat_data)
        nodes = result["nodes"]
        self.assertIsNone(nodes[0]["parent_id"])
        for i in range(1, len(nodes)):
            self.assertEqual(nodes[i]["parent_id"], nodes[i - 1]["id"])

    def test_positions_increment(self):
        """Node positions should have y incrementing by 150."""
        chat_data = {
            "id": "pos",
            "title": "Pos",
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": [
                {"role": "user", "content": "a"},
                {"role": "assistant", "content": "b"},
                {"role": "user", "content": "c"},
            ]
        }
        result = convert_linear_to_tree(chat_data)
        for i, node in enumerate(result["nodes"]):
            self.assertEqual(node["position"]["x"], 0)
            self.assertEqual(node["position"]["y"], i * 150)


class TestAssembleBranchPath(unittest.TestCase):
    """Tests for assemble_branch_path function."""

    def test_single_node(self):
        """Path to root node is just the root."""
        nodes = [{"id": "root", "parent_id": None, "role": "user", "content": "hi"}]
        path = assemble_branch_path(nodes, "root")
        self.assertEqual(len(path), 1)
        self.assertEqual(path[0]["id"], "root")

    def test_linear_chain(self):
        """Path through a linear chain returns root-first order."""
        nodes = [
            {"id": "a", "parent_id": None, "role": "user", "content": "1"},
            {"id": "b", "parent_id": "a", "role": "assistant", "content": "2"},
            {"id": "c", "parent_id": "b", "role": "user", "content": "3"},
        ]
        path = assemble_branch_path(nodes, "c")
        self.assertEqual([n["id"] for n in path], ["a", "b", "c"])

    def test_branching_tree_picks_correct_branch(self):
        """In a tree with branches, path follows only the direct ancestor chain."""
        nodes = [
            {"id": "root", "parent_id": None, "role": "user", "content": "root"},
            {"id": "left", "parent_id": "root", "role": "assistant", "content": "left"},
            {"id": "right", "parent_id": "root", "role": "assistant", "content": "right"},
            {"id": "left-child", "parent_id": "left", "role": "user", "content": "lc"},
        ]
        path = assemble_branch_path(nodes, "left-child")
        self.assertEqual([n["id"] for n in path], ["root", "left", "left-child"])

    def test_nonexistent_target(self):
        """Nonexistent target_node_id returns empty path."""
        nodes = [{"id": "a", "parent_id": None, "role": "user", "content": "hi"}]
        path = assemble_branch_path(nodes, "nonexistent")
        self.assertEqual(path, [])

    def test_empty_nodes(self):
        """Empty nodes list returns empty path."""
        path = assemble_branch_path([], "any")
        self.assertEqual(path, [])


class TestLoadChatHistory(unittest.TestCase):
    """Tests for load_chat_history auto-detection."""

    def setUp(self):
        os.makedirs('chat_history', exist_ok=True)

    def test_load_v1_auto_converts(self):
        """Loading a v1 file auto-converts to v2 tree format."""
        chat_id = "test-v1-" + str(uuid.uuid4())
        v1_data = {
            "id": chat_id,
            "title": "V1 Chat",
            "folder_name": "test",
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "messages": [
                {"role": "user", "content": "hello"},
                {"role": "assistant", "content": "world"}
            ]
        }
        with open(f'chat_history/{chat_id}.json', 'w') as f:
            json.dump(v1_data, f)

        result = load_chat_history(chat_id)
        self.assertEqual(result["format_version"], 2)
        self.assertIn("nodes", result)
        # messages preserved for backward compatibility
        self.assertIn("messages", result)
        self.assertEqual(len(result["nodes"]), 2)
        self.assertEqual(len(result["messages"]), 2)

        # Cleanup
        os.remove(f'chat_history/{chat_id}.json')

    def test_load_v2_returns_as_is(self):
        """Loading a v2 file returns it unchanged."""
        chat_id = "test-v2-" + str(uuid.uuid4())
        v2_data = {
            "id": chat_id,
            "title": "V2 Chat",
            "folder_name": "test",
            "format_version": 2,
            "created_at": "2025-01-01T00:00:00",
            "updated_at": "2025-01-01T00:00:00",
            "nodes": [
                {"id": "n1", "parent_id": None, "role": "user", "content": "hi"}
            ]
        }
        with open(f'chat_history/{chat_id}.json', 'w') as f:
            json.dump(v2_data, f)

        result = load_chat_history(chat_id)
        self.assertEqual(result["format_version"], 2)
        self.assertEqual(result["nodes"][0]["id"], "n1")

        os.remove(f'chat_history/{chat_id}.json')

    def test_load_nonexistent_returns_none(self):
        """Loading a nonexistent chat returns None."""
        result = load_chat_history("does-not-exist-" + str(uuid.uuid4()))
        self.assertIsNone(result)


class TestSaveTreeChat(unittest.TestCase):
    """Tests for save_tree_chat function."""

    def setUp(self):
        os.makedirs('chat_history', exist_ok=True)

    def test_save_and_reload(self):
        """Saved tree chat can be loaded back with correct structure."""
        chat_id = "test-save-" + str(uuid.uuid4())
        nodes = [
            {"id": "n1", "parent_id": None, "role": "user", "content": "hello",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}},
            {"id": "n2", "parent_id": "n1", "role": "assistant", "content": "hi",
             "model": "gpt-4", "provider": "openai", "timestamp": "2025-01-01T00:00:01",
             "position": {"x": 0, "y": 150}},
        ]
        save_tree_chat(chat_id, nodes, "Test Tree", "folder1")

        # Load and verify
        with open(f'chat_history/{chat_id}.json', 'r') as f:
            data = json.load(f)

        self.assertEqual(data["id"], chat_id)
        self.assertEqual(data["title"], "Test Tree")
        self.assertEqual(data["folder_name"], "folder1")
        self.assertEqual(data["format_version"], 2)
        self.assertEqual(len(data["nodes"]), 2)
        self.assertEqual(data["nodes"][0]["id"], "n1")
        self.assertEqual(data["nodes"][1]["parent_id"], "n1")

        os.remove(f'chat_history/{chat_id}.json')

    def test_save_creates_valid_json(self):
        """Saved file is valid JSON."""
        chat_id = "test-json-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [], "Empty Tree")

        with open(f'chat_history/{chat_id}.json', 'r') as f:
            data = json.load(f)  # Should not raise

        self.assertEqual(data["format_version"], 2)
        self.assertEqual(data["nodes"], [])

        os.remove(f'chat_history/{chat_id}.json')


if __name__ == '__main__':
    unittest.main()


class TestValidateTreeInvariants(unittest.TestCase):
    """Tests for validate_tree_invariants function."""

    def test_valid_single_node(self):
        nodes = [{"id": "r", "parent_id": None}]
        valid, err = validate_tree_invariants(nodes)
        self.assertTrue(valid)
        self.assertIsNone(err)

    def test_valid_chain(self):
        nodes = [
            {"id": "a", "parent_id": None},
            {"id": "b", "parent_id": "a"},
            {"id": "c", "parent_id": "b"},
        ]
        valid, err = validate_tree_invariants(nodes)
        self.assertTrue(valid)

    def test_valid_branching_tree(self):
        nodes = [
            {"id": "root", "parent_id": None},
            {"id": "left", "parent_id": "root"},
            {"id": "right", "parent_id": "root"},
            {"id": "ll", "parent_id": "left"},
        ]
        valid, err = validate_tree_invariants(nodes)
        self.assertTrue(valid)

    def test_empty_nodes(self):
        valid, err = validate_tree_invariants([])
        self.assertTrue(valid)

    def test_multiple_roots(self):
        nodes = [
            {"id": "a", "parent_id": None},
            {"id": "b", "parent_id": None},
        ]
        valid, err = validate_tree_invariants(nodes)
        self.assertFalse(valid)
        self.assertIn("Multiple root", err)

    def test_no_root(self):
        nodes = [
            {"id": "a", "parent_id": "b"},
            {"id": "b", "parent_id": "a"},
        ]
        valid, err = validate_tree_invariants(nodes)
        self.assertFalse(valid)
        self.assertIn("No root", err)

    def test_invalid_parent_id(self):
        nodes = [
            {"id": "a", "parent_id": None},
            {"id": "b", "parent_id": "nonexistent"},
        ]
        valid, err = validate_tree_invariants(nodes)
        self.assertFalse(valid)
        self.assertIn("non-existent parent", err)

    def test_cycle_detection(self):
        nodes = [
            {"id": "root", "parent_id": None},
            {"id": "a", "parent_id": "b"},
            {"id": "b", "parent_id": "a"},
        ]
        # a->b->a is a cycle, but also a and b don't connect to root
        valid, err = validate_tree_invariants(nodes)
        self.assertFalse(valid)


class TestTreeCRUDRoutes(unittest.TestCase):
    """Tests for the tree CRUD API routes."""

    def setUp(self):
        self.app = app
        self.app.config['TESTING'] = True
        self.client = self.app.test_client()
        os.makedirs('chat_history', exist_ok=True)

    def _cleanup(self, chat_id):
        path = f'chat_history/{chat_id}.json'
        if os.path.exists(path):
            os.remove(path)

    # --- POST /api/chat/tree ---

    def test_save_tree_success(self):
        chat_id = "test-tree-" + str(uuid.uuid4())
        nodes = [
            {"id": "n1", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}},
            {"id": "n2", "parent_id": "n1", "role": "assistant", "content": "hello",
             "model": "gpt-4", "provider": "openai", "timestamp": "2025-01-01T00:00:01",
             "position": {"x": 0, "y": 150}},
        ]
        resp = self.client.post('/api/chat/tree', json={
            'chat_id': chat_id, 'title': 'Test', 'folder_name': 'f', 'nodes': nodes
        })
        self.assertEqual(resp.status_code, 201)
        data = resp.get_json()
        self.assertTrue(data['success'])
        self.assertEqual(data['chat_id'], chat_id)

        # Verify persisted
        with open(f'chat_history/{chat_id}.json', 'r') as f:
            saved = json.load(f)
        self.assertEqual(saved['format_version'], 2)
        self.assertEqual(len(saved['nodes']), 2)
        self._cleanup(chat_id)

    def test_save_tree_empty_nodes(self):
        chat_id = "test-empty-tree-" + str(uuid.uuid4())
        resp = self.client.post('/api/chat/tree', json={
            'chat_id': chat_id, 'title': 'Empty', 'nodes': []
        })
        self.assertEqual(resp.status_code, 201)
        self._cleanup(chat_id)

    def test_save_tree_missing_chat_id(self):
        resp = self.client.post('/api/chat/tree', json={
            'title': 'No ID', 'nodes': []
        })
        self.assertEqual(resp.status_code, 400)

    def test_save_tree_missing_nodes(self):
        resp = self.client.post('/api/chat/tree', json={
            'chat_id': 'x', 'title': 'No nodes'
        })
        self.assertEqual(resp.status_code, 400)

    def test_save_tree_invalid_invariants(self):
        """Two roots should be rejected."""
        resp = self.client.post('/api/chat/tree', json={
            'chat_id': 'x', 'title': 'Bad',
            'nodes': [
                {"id": "a", "parent_id": None, "role": "user", "content": "1"},
                {"id": "b", "parent_id": None, "role": "user", "content": "2"},
            ]
        })
        self.assertEqual(resp.status_code, 400)
        self.assertIn('Invalid tree', resp.get_json()['error'])

    # --- POST /api/chat/<chat_id>/node ---

    def test_add_node_success(self):
        chat_id = "test-addnode-" + str(uuid.uuid4())
        # Create initial tree
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}}
        ], "Test", "f")

        resp = self.client.post(f'/api/chat/{chat_id}/node', json={
            'parent_id': 'root', 'role': 'assistant', 'content': 'hello',
            'model': 'gpt-4', 'provider': 'openai'
        })
        self.assertEqual(resp.status_code, 201)
        data = resp.get_json()
        self.assertTrue(data['success'])
        self.assertEqual(data['node']['parent_id'], 'root')
        self.assertEqual(data['node']['role'], 'assistant')

        # Verify persisted
        with open(f'chat_history/{chat_id}.json', 'r') as f:
            saved = json.load(f)
        self.assertEqual(len(saved['nodes']), 2)
        self._cleanup(chat_id)

    def test_add_node_chat_not_found(self):
        resp = self.client.post('/api/chat/nonexistent-chat-id/node', json={
            'parent_id': 'x', 'role': 'user', 'content': 'hi'
        })
        self.assertEqual(resp.status_code, 404)

    def test_add_node_invalid_parent(self):
        chat_id = "test-badparent-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}}
        ], "Test", "f")

        resp = self.client.post(f'/api/chat/{chat_id}/node', json={
            'parent_id': 'nonexistent', 'role': 'user', 'content': 'hi'
        })
        self.assertEqual(resp.status_code, 400)
        self._cleanup(chat_id)

    def test_add_node_missing_role(self):
        chat_id = "test-norole-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}}
        ], "Test", "f")

        resp = self.client.post(f'/api/chat/{chat_id}/node', json={
            'parent_id': 'root', 'content': 'hi'
        })
        self.assertEqual(resp.status_code, 400)
        self._cleanup(chat_id)

    def test_add_node_invalid_role(self):
        chat_id = "test-badrole-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}}
        ], "Test", "f")

        resp = self.client.post(f'/api/chat/{chat_id}/node', json={
            'parent_id': 'root', 'role': 'invalid', 'content': 'hi'
        })
        self.assertEqual(resp.status_code, 400)
        self._cleanup(chat_id)

    def test_add_node_second_root_rejected(self):
        """Adding a node with parent_id=None when tree already has nodes should fail."""
        chat_id = "test-2ndroot-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}}
        ], "Test", "f")

        resp = self.client.post(f'/api/chat/{chat_id}/node', json={
            'parent_id': None, 'role': 'user', 'content': 'second root'
        })
        self.assertEqual(resp.status_code, 400)
        self._cleanup(chat_id)

    # --- DELETE /api/chat/<chat_id>/node/<node_id> ---

    def test_delete_node_success(self):
        chat_id = "test-delnode-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:00",
             "position": {"x": 0, "y": 0}},
            {"id": "child", "parent_id": "root", "role": "assistant", "content": "bye",
             "model": None, "provider": None, "timestamp": "2025-01-01T00:00:01",
             "position": {"x": 0, "y": 150}},
        ], "Test", "f")

        resp = self.client.delete(f'/api/chat/{chat_id}/node/child')
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertTrue(data['success'])
        self.assertEqual(data['removed_count'], 1)

        # Verify only root remains
        with open(f'chat_history/{chat_id}.json', 'r') as f:
            saved = json.load(f)
        self.assertEqual(len(saved['nodes']), 1)
        self.assertEqual(saved['nodes'][0]['id'], 'root')
        self._cleanup(chat_id)

    def test_delete_node_with_descendants(self):
        chat_id = "test-deldesc-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "r",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 0, "y": 0}},
            {"id": "a", "parent_id": "root", "role": "assistant", "content": "a",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 0, "y": 150}},
            {"id": "b", "parent_id": "a", "role": "user", "content": "b",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 0, "y": 300}},
            {"id": "c", "parent_id": "a", "role": "user", "content": "c",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 100, "y": 300}},
        ], "Test", "f")

        resp = self.client.delete(f'/api/chat/{chat_id}/node/a')
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data['removed_count'], 3)  # a, b, c
        self.assertIn('a', data['removed_ids'])
        self.assertIn('b', data['removed_ids'])
        self.assertIn('c', data['removed_ids'])

        with open(f'chat_history/{chat_id}.json', 'r') as f:
            saved = json.load(f)
        self.assertEqual(len(saved['nodes']), 1)
        self._cleanup(chat_id)

    def test_delete_root_rejected(self):
        chat_id = "test-delroot-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 0, "y": 0}},
        ], "Test", "f")

        resp = self.client.delete(f'/api/chat/{chat_id}/node/root')
        self.assertEqual(resp.status_code, 400)
        self.assertIn('Cannot delete root', resp.get_json()['error'])
        self._cleanup(chat_id)

    def test_delete_node_chat_not_found(self):
        resp = self.client.delete('/api/chat/nonexistent-id/node/x')
        self.assertEqual(resp.status_code, 404)

    def test_delete_node_not_found(self):
        chat_id = "test-delnf-" + str(uuid.uuid4())
        save_tree_chat(chat_id, [
            {"id": "root", "parent_id": None, "role": "user", "content": "hi",
             "model": None, "provider": None, "timestamp": "t", "position": {"x": 0, "y": 0}},
        ], "Test", "f")

        resp = self.client.delete(f'/api/chat/{chat_id}/node/nonexistent')
        self.assertEqual(resp.status_code, 404)
        self._cleanup(chat_id)


# Feature: canvas-chat-revamp, Property 12: Multi-model requests send identical context
# **Validates: Requirements 5.1**

# Strategy: generate valid tree structures (nodes with parent_id chains),
# pick a random target node, call assemble_branch_path multiple times
# (simulating different model selections), and verify the result is identical each time.

@st.composite
def _tree_with_target(draw):
    """Generate a random valid tree and pick a random target node from it."""
    # Generate between 1 and 30 nodes
    num_nodes = draw(st.integers(min_value=1, max_value=30))
    nodes = []
    node_ids = []

    for i in range(num_nodes):
        node_id = f"node-{i}"
        node_ids.append(node_id)
        if i == 0:
            parent_id = None
        else:
            parent_id = draw(st.sampled_from(node_ids[:i]))
        role = "user" if i % 2 == 0 else "assistant"
        content = draw(st.text(min_size=0, max_size=100))
        nodes.append({
            "id": node_id,
            "parent_id": parent_id,
            "role": role,
            "content": content,
        })

    target_id = draw(st.sampled_from(node_ids))
    return nodes, target_id


# Strategy for model names to simulate multi-model selection
_model_names = st.lists(
    st.sampled_from([
        "gpt-4", "gpt-3.5-turbo", "claude-3-opus", "claude-3-sonnet",
        "gemini-pro", "llama-3-70b", "mistral-large", "coforge-v1",
    ]),
    min_size=2,
    max_size=5,
    unique=True,
)


class TestMultiModelIdenticalContextProperty(unittest.TestCase):
    """Property-based test: multi-model requests send identical context."""

    @given(tree_and_target=_tree_with_target(), models=_model_names)
    @settings(max_examples=150)
    def test_property12_multi_model_sends_identical_context(self, tree_and_target, models):
        """Property 12: Multi-model requests send identical context.

        For any valid tree and any target node, calling assemble_branch_path
        once per selected model must produce the exact same result each time.
        The context assembled for the LLM is model-agnostic.
        """
        nodes, target_id = tree_and_target

        # Call assemble_branch_path once per "model" — simulating sending
        # the same context to each selected model in parallel
        results = []
        for model in models:
            path = assemble_branch_path(nodes, target_id)
            results.append(path)

        # All results must be identical
        first = results[0]
        for i, result in enumerate(results[1:], start=1):
            assert len(result) == len(first), (
                f"Model {models[i]} got path length {len(result)}, "
                f"but model {models[0]} got {len(first)}"
            )
            for j, (a, b) in enumerate(zip(first, result)):
                assert a["id"] == b["id"], (
                    f"Path position {j}: model {models[0]} has node {a['id']}, "
                    f"model {models[i]} has node {b['id']}"
                )
                assert a["role"] == b["role"], (
                    f"Path position {j}: role mismatch between models"
                )
                assert a["content"] == b["content"], (
                    f"Path position {j}: content mismatch between models"
                )


# Feature: canvas-chat-revamp, Property 17: Legacy linear chat converts to valid single-branch tree
# **Validates: Requirements 7.3**

# Strategy: generate a v1 chat message with alternating user/assistant roles
_role_cycle = st.just(["user", "assistant"])

_v1_message = st.fixed_dictionaries({
    "role": st.sampled_from(["user", "assistant"]),
    "content": st.text(min_size=0, max_size=200),
})

_v1_chat = st.fixed_dictionaries({
    "id": st.uuids().map(str),
    "title": st.text(min_size=0, max_size=100),
    "folder_name": st.one_of(st.none(), st.text(min_size=1, max_size=50)),
    "created_at": st.just("2025-01-15T10:00:00"),
    "updated_at": st.just("2025-01-15T10:30:00"),
    "messages": st.lists(_v1_message, min_size=0, max_size=50),
})


class TestLegacyConversionProperty(unittest.TestCase):
    """Property-based test: legacy v1 linear chat converts to valid single-branch tree."""

    @given(chat_data=_v1_chat)
    @settings(max_examples=150)
    def test_property17_legacy_conversion_produces_valid_chain(self, chat_data):
        """Property 17: Legacy linear chat converts to valid single-branch tree.

        For any v1 chat dict with N messages, convert_linear_to_tree must produce:
        (a) exactly N nodes
        (b) first node has parent_id=None, each subsequent node's parent_id = previous node's id
        (c) each node's role and content match the original message at the same position
        (d) format_version is 2
        """
        messages = chat_data["messages"]
        n = len(messages)

        result = convert_linear_to_tree(chat_data)

        # (d) format_version is 2
        assert result["format_version"] == 2

        # Metadata preserved
        assert result["id"] == chat_data["id"]
        assert result["title"] == chat_data["title"]
        assert result["folder_name"] == chat_data["folder_name"]

        nodes = result["nodes"]

        # (a) exactly N nodes
        assert len(nodes) == n

        if n == 0:
            return

        # (b) single chain structure
        # First node has parent_id = None
        assert nodes[0]["parent_id"] is None

        # Each subsequent node's parent_id equals the previous node's id
        for i in range(1, n):
            assert nodes[i]["parent_id"] == nodes[i - 1]["id"], (
                f"Node {i} parent_id={nodes[i]['parent_id']} != "
                f"previous node id={nodes[i - 1]['id']}"
            )

        # All node IDs are unique
        ids = [node["id"] for node in nodes]
        assert len(ids) == len(set(ids)), "Node IDs are not unique"

        # (c) roles and content match original messages
        for i in range(n):
            assert nodes[i]["role"] == messages[i]["role"], (
                f"Node {i} role={nodes[i]['role']} != message role={messages[i]['role']}"
            )
            assert nodes[i]["content"] == messages[i]["content"], (
                f"Node {i} content mismatch"
            )


# Feature: canvas-chat-revamp, Property 18: Chat folder grouping is correct
# **Validates: Requirements 8.4**

# Strategy: generate random lists of chat dicts with various folder_name values
# (some None, some strings), call group_chats_by_folder, and verify correctness.

_chat_with_folder = st.fixed_dictionaries({
    "id": st.uuids().map(str),
    "title": st.text(min_size=0, max_size=50),
    "folder_name": st.one_of(st.none(), st.text(min_size=1, max_size=30)),
    "updated_at": st.just("2025-01-15T10:00:00"),
})

_chat_list = st.lists(_chat_with_folder, min_size=0, max_size=50)


class TestChatFolderGroupingProperty(unittest.TestCase):
    """Property-based test: chat folder grouping is correct."""

    @given(chats=_chat_list)
    @settings(max_examples=150)
    def test_property18_chat_folder_grouping_is_correct(self, chats):
        """Property 18: Chat folder grouping is correct.

        For any set of chats with various folder_name values, the grouping
        function should produce groups where:
        (a) each group contains exactly the chats with that folder_name
        (b) the sum of all group sizes equals the total chat count
        (c) no chat appears in more than one group
        """
        groups = group_chats_by_folder(chats)

        # (b) sum of all group sizes equals total chat count
        total_in_groups = sum(len(v) for v in groups.values())
        assert total_in_groups == len(chats), (
            f"Total chats in groups ({total_in_groups}) != input count ({len(chats)})"
        )

        # (a) each group contains exactly the chats with that folder_name
        for folder_name, group_chats in groups.items():
            for chat in group_chats:
                expected_key = chat.get("folder_name") if chat.get("folder_name") is not None else "ungrouped"
                assert expected_key == folder_name, (
                    f"Chat with folder_name={chat.get('folder_name')!r} "
                    f"found in group {folder_name!r}"
                )

        # Verify all original chats appear in the correct group
        for chat in chats:
            expected_key = chat.get("folder_name") if chat.get("folder_name") is not None else "ungrouped"
            assert expected_key in groups, (
                f"Expected group {expected_key!r} not found in groups"
            )
            assert chat in groups[expected_key], (
                f"Chat {chat['id']} not found in its expected group {expected_key!r}"
            )

        # (c) no chat appears in more than one group
        all_chat_ids = []
        for group_chats in groups.values():
            for chat in group_chats:
                all_chat_ids.append(id(chat))
        assert len(all_chat_ids) == len(set(all_chat_ids)), (
            "A chat object appears in more than one group"
        )


# Feature: canvas-chat-revamp, Property 20: File contents prepended to message
# **Validates: Requirements 10.3**

# Strategy: generate random lists of file dicts (name + content) and a random
# user message, call prepend_file_contents, and verify the output format.

_file_dict = st.fixed_dictionaries({
    "name": st.text(
        alphabet=st.characters(whitelist_categories=("L", "N", "P"), blacklist_characters="\n\r"),
        min_size=1,
        max_size=50,
    ),
    "content": st.text(min_size=0, max_size=200),
})

_file_list = st.lists(_file_dict, min_size=0, max_size=10)

_user_message = st.text(min_size=0, max_size=300)


class TestFileContentsPrependedProperty(unittest.TestCase):
    """Property-based test: file contents prepended to message."""

    @given(files=_file_list, message=_user_message)
    @settings(max_examples=150)
    def test_property20_file_contents_prepended_to_message(self, files, message):
        """Property 20: File contents prepended to message.

        For any user message text and any set of attached files, the message
        sent to the LLM should start with the concatenated file contents
        (each prefixed with the filename) followed by the original user message text.
        """
        result = prepend_file_contents(files, message)

        # (a) result ends with the original user message
        assert result.endswith(message), (
            f"Result does not end with the original message.\n"
            f"Expected suffix: {message!r}\nGot: {result[-len(message)-20:]!r}"
        )

        # (b) all file contents appear in the result
        for f in files:
            assert f["content"] in result, (
                f"File content for {f['name']!r} not found in result"
            )

        # (c) each file is prefixed with its filename in the expected format
        for f in files:
            header = f"--- {f['name']} ---"
            assert header in result, (
                f"File header {header!r} not found in result"
            )

        # (d) if no files, result is exactly the message
        if not files:
            assert result == message, (
                "With no files, result should equal the original message"
            )

        # (e) if there are files, result starts with the first file header
        if files:
            expected_start = f"--- {files[0]['name']} ---"
            assert result.startswith(expected_start), (
                f"Result should start with first file header {expected_start!r}, "
                f"but starts with {result[:len(expected_start)+10]!r}"
            )

        # (f) file headers appear in order
        if len(files) > 1:
            search_start = 0
            for f in files:
                header = f"--- {f['name']} ---"
                pos = result.find(header, search_start)
                assert pos >= search_start, (
                    f"File header {header!r} not found at or after position {search_start}"
                )
                search_start = pos + len(header)


# Feature: canvas-chat-revamp, Property 21: System prompt included in all LLM contexts
# **Validates: Requirements 11.4**

# Strategy: generate random non-empty behavior text and random branch message lists,
# call build_context_with_system_prompt, and verify the system prompt is correctly
# prepended. Also test with empty behavior text to verify messages are unchanged.

_branch_message = st.fixed_dictionaries({
    "role": st.sampled_from(["user", "assistant"]),
    "content": st.text(min_size=0, max_size=200),
})

_branch_messages = st.lists(_branch_message, min_size=0, max_size=30)

_nonempty_behavior_text = st.text(min_size=1, max_size=300).filter(lambda s: s.strip() != "")


class TestSystemPromptIncludedProperty(unittest.TestCase):
    """Property-based test: system prompt included in all LLM contexts."""

    @given(behavior_text=_nonempty_behavior_text, messages=_branch_messages)
    @settings(max_examples=100)
    def test_property21_system_prompt_prepended_when_nonempty(self, behavior_text, messages):
        """Property 21: System prompt included in all LLM contexts (non-empty case).

        For any non-empty behavior text and any branch message list:
        (a) the first message is a system role message with the behavior text
        (b) the remaining messages match the original branch messages in order
        """
        result = build_context_with_system_prompt(behavior_text, messages)

        # (a) first message is system prompt
        assert len(result) == len(messages) + 1, (
            f"Expected {len(messages) + 1} messages, got {len(result)}"
        )
        assert result[0]["role"] == "system", (
            f"First message role should be 'system', got {result[0]['role']!r}"
        )
        assert result[0]["content"] == behavior_text, (
            f"First message content should be behavior text"
        )

        # (b) remaining messages match original in order
        for i, msg in enumerate(messages):
            assert result[i + 1]["role"] == msg["role"], (
                f"Message {i} role mismatch: {result[i + 1]['role']!r} != {msg['role']!r}"
            )
            assert result[i + 1]["content"] == msg["content"], (
                f"Message {i} content mismatch"
            )

    @given(messages=_branch_messages)
    @settings(max_examples=100)
    def test_property21_messages_unchanged_when_empty_behavior(self, messages):
        """Property 21: System prompt included in all LLM contexts (empty case).

        For empty behavior text, messages are returned unchanged.
        """
        result = build_context_with_system_prompt("", messages)

        assert len(result) == len(messages), (
            f"Expected {len(messages)} messages, got {len(result)}"
        )
        for i, msg in enumerate(messages):
            assert result[i]["role"] == msg["role"], (
                f"Message {i} role mismatch"
            )
            assert result[i]["content"] == msg["content"], (
                f"Message {i} content mismatch"
            )


if __name__ == '__main__':
    unittest.main()
