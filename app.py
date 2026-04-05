from flask import Flask, render_template, request, jsonify, Response
import json
import os
from datetime import datetime
import uuid
import openai
import requests
import time
import logging
from werkzeug.utils import secure_filename

app = Flask(__name__)

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] %(levelname)s in %(module)s: %(message)s'
)
logger = logging.getLogger(__name__)

# Ensure chat history directory exists
os.makedirs('chat_history', exist_ok=True)
os.makedirs('text_notes', exist_ok=True)

def extract_text_from_file(file_path):
    """Extract text content from file"""
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            return f.read()
    except:
        try:
            with open(file_path, 'r', encoding='latin-1') as f:
                return f.read()
        except:
            return f"[Could not read file: {os.path.basename(file_path)}]"

def process_uploaded_files(files):
    """Process uploaded files and extract text content"""
    file_contents = []
    for file in files:
        if file.filename:
            content = file.read().decode('utf-8', errors='ignore')
            file_contents.append({
                'name': file.filename,
                'content': content
            })
    return file_contents

def prepend_file_contents(files, message):
    """Prepend file contents to a user message before sending to the LLM.
    
    Args:
        files: list of dicts, each with 'name' and 'content' keys
        message: the original user message string
    
    Returns:
        Combined string with file contents prepended, each file formatted as:
        --- {filename} ---
        {content}
        
        Followed by the original message.
    """
    if not files:
        return message
    parts = []
    for f in files:
        parts.append(f"--- {f['name']} ---\n{f['content']}\n")
    parts.append(message)
    return "\n".join(parts)

def load_credentials():
    """Load credentials from credentials.json file"""
    try:
        with open('credentials.json', 'r') as f:
            return json.load(f)
    except FileNotFoundError:
        return {}

def load_behavior_instructions():
    """Load behavior instructions from text_notes directory"""
    behavior_file = os.path.join('text_notes', 'behavior.txt')
    try:
        with open(behavior_file, 'r', encoding='utf-8') as f:
            return f.read().strip()
    except FileNotFoundError:
        return ""

def build_context_with_system_prompt(behavior_text, branch_messages):
    """Build the final LLM context by optionally prepending a system prompt.

    Args:
        behavior_text: The behavior instructions string (may be empty).
        branch_messages: List of message dicts [{role, content}, ...].

    Returns:
        A new list of messages. If behavior_text is non-empty, a system
        message is prepended; otherwise the original list is returned unchanged.
    """
    if behavior_text:
        return [{'role': 'system', 'content': behavior_text}] + list(branch_messages)
    return list(branch_messages)


def convert_linear_to_tree(chat_data):
    """Convert legacy v1 {messages: [...]} to v2 tree format {nodes: [...]}.
    
    Each message becomes a node in a single-chain tree where each node's
    parent_id points to the previous node (first node has parent_id=None).
    """
    nodes = []
    prev_id = None
    for i, msg in enumerate(chat_data.get("messages", [])):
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

    result = {
        "id": chat_data.get("id"),
        "title": chat_data.get("title"),
        "folder_name": chat_data.get("folder_name"),
        "created_at": chat_data.get("created_at"),
        "updated_at": chat_data.get("updated_at"),
        "format_version": 2,
        "nodes": nodes
    }
    return result


def assemble_branch_path(nodes, target_node_id):
    """Walk parent chain from target_node_id to root, return messages in root-first order.
    
    Args:
        nodes: list of node dicts, each with at least 'id' and 'parent_id'
        target_node_id: the node id to start walking from
        
    Returns:
        list of node dicts ordered from root to target_node_id
    """
    node_map = {n["id"]: n for n in nodes}
    path = []
    current_id = target_node_id
    while current_id is not None:
        node = node_map.get(current_id)
        if node is None:
            break
        path.append(node)
        current_id = node.get("parent_id")
    path.reverse()
    return path


def validate_tree_invariants(nodes):
    """Validate tree invariants: no cycles, single root, valid parent_ids.
    
    Returns (is_valid, error_message) tuple.
    """
    if not nodes:
        return True, None

    node_map = {n["id"]: n for n in nodes}

    # Check all parent_ids reference existing nodes
    roots = []
    for node in nodes:
        pid = node.get("parent_id")
        if pid is None:
            roots.append(node["id"])
        elif pid not in node_map:
            return False, f"Node {node['id']} references non-existent parent {pid}"

    # Single root check
    if len(roots) == 0:
        return False, "No root node found (no node with parent_id=null)"
    if len(roots) > 1:
        return False, f"Multiple root nodes found: {roots}"

    # Cycle detection: for each node, walk parent chain and ensure it reaches root
    root_id = roots[0]
    for node in nodes:
        visited = set()
        current_id = node["id"]
        while current_id is not None:
            if current_id in visited:
                return False, f"Cycle detected involving node {current_id}"
            visited.add(current_id)
            parent = node_map.get(current_id)
            if parent is None:
                return False, f"Broken parent chain at node {current_id}"
            current_id = parent.get("parent_id")
        # The chain should have ended at the root
        if root_id not in visited:
            return False, f"Node {node['id']} does not connect to root {root_id}"

    return True, None


def save_chat_history(chat_id, messages, title="New Chat", folder_name='check'):
    """Save chat history to JSON file (legacy v1 format)"""
    chat_data = {
        'id': chat_id,
        'title': title,
        'folder_name': folder_name,
        'created_at': datetime.now().isoformat(),
        'updated_at': datetime.now().isoformat(),
        'messages': messages
    }
    
    with open(f'chat_history/{chat_id}.json', 'w') as f:
        json.dump(chat_data, f, indent=2)


def save_tree_chat(chat_id, nodes, title="New Chat", folder_name='check'):
    """Persist tree-structured chat to JSON file with format_version: 2.
    
    Args:
        chat_id: unique chat identifier
        nodes: list of node dicts (tree-structured)
        title: chat title
        folder_name: optional folder grouping
    """
    chat_data = {
        'id': chat_id,
        'title': title,
        'folder_name': folder_name,
        'format_version': 2,
        'created_at': datetime.now().isoformat(),
        'updated_at': datetime.now().isoformat(),
        'nodes': nodes
    }

    with open(f'chat_history/{chat_id}.json', 'w') as f:
        json.dump(chat_data, f, indent=2)


def load_chat_history(chat_id):
    """Load chat history from JSON file, auto-detecting format.
    
    If the file contains 'nodes' key → v2 tree format, return as-is.
    If the file contains 'messages' key → v1 linear format, auto-convert to v2.
    The original 'messages' key is preserved in converted data for backward
    compatibility with existing callers.
    """
    try:
        with open(f'chat_history/{chat_id}.json', 'r') as f:
            chat_data = json.load(f)
    except FileNotFoundError:
        return None

    # Auto-detect format: v2 has 'nodes', v1 has 'messages'
    if 'nodes' in chat_data:
        return chat_data

    if 'messages' in chat_data:
        converted = convert_linear_to_tree(chat_data)
        # Preserve original messages for backward compatibility with
        # existing callers (send_message, stream_message) until they
        # are updated to use tree format in later tasks.
        converted['messages'] = chat_data['messages']
        return converted

    # Fallback: return raw data if neither key is present
    return chat_data

def get_all_chats():
    """Get all chat histories"""
    chats = []
    if os.path.exists('chat_history'):
        for filename in os.listdir('chat_history'):
            if filename.endswith('.json'):
                try:
                    with open(f'chat_history/{filename}', 'r') as f:
                        chat = json.load(f)
                        chats.append({
                            'id': chat['id'],
                            'title': chat['title'],
                            'folder_name': chat.get('folder_name'),
                            'updated_at': chat['updated_at']
                        })
                except:
                    continue
    
    # Sort by updated_at descending
    chats.sort(key=lambda x: x['updated_at'], reverse=True)
    return chats

def group_chats_by_folder(chats):
    """Group a list of chat dicts by their folder_name field.

    Args:
        chats: List of dicts, each with at least a 'folder_name' key.

    Returns:
        Dict mapping folder_name → list of chats.
        Chats with folder_name=None are placed under the "ungrouped" key.
    """
    groups = {}
    for chat in chats:
        key = chat.get("folder_name") if chat.get("folder_name") is not None else "ungrouped"
        groups.setdefault(key, []).append(chat)
    return groups


def call_openai_api(messages, model, api_key, stream=False):
    """Call OpenAI API"""
    openai.api_key = api_key
    
    # Add behavior instructions to messages
    behavior_instructions = load_behavior_instructions()
    if behavior_instructions:
        enhanced_messages = [{'role': 'system', 'content': behavior_instructions}] + messages
    else:
        enhanced_messages = messages
    
    try:
        response = openai.ChatCompletion.create(
            model=model,
            messages=enhanced_messages,
            temperature=0.7,
            max_tokens=2000,
            stream=stream
        )
        if stream:
            return response
        return response.choices[0].message.content
    except Exception as e:
        logger.exception("OpenAI API error | model=%s | stream=%s", model, stream)
        return f"Error: {str(e)}"

def call_anthropic_api(messages, model, api_key, stream=False):
    """Call Anthropic API (Claude)"""
    headers = {
        'Content-Type': 'application/json',
        'x-api-key': api_key,
        'anthropic-version': '2023-06-01'
    }
    
    # Convert messages format for Anthropic
    system_message = ""
    claude_messages = []
    
    # Add behavior instructions
    behavior_instructions = load_behavior_instructions()
    
    for msg in messages:
        if msg['role'] == 'system':
            system_message = msg['content']
        else:
            claude_messages.append(msg)
    
    # Combine behavior instructions with existing system message
    if behavior_instructions:
        if system_message:
            system_message = behavior_instructions + "\n\n" + system_message
        else:
            system_message = behavior_instructions
    
    data = {
        'model': model,
        'max_tokens': 2000,
        'messages': claude_messages,
        'stream': stream
    }
    
    if system_message:
        data['system'] = system_message
    
    try:
        response = requests.post(
            'https://api.anthropic.com/v1/messages',
            headers=headers,
            json=data,
            stream=stream
        )
        response.raise_for_status()
        if stream:
            return response
        return response.json()['content'][0]['text']
    except Exception as e:
        logger.exception("Anthropic API error | model=%s | stream=%s", model, stream)
        return f"Error: {str(e)}"


def call_coforge_api(messages, model, api_key, stream=False):
    headers = {
        "Content-Type": "application/json",
        "X-API-KEY": api_key
    }
    
    # Add behavior instructions to messages
    behavior_instructions = load_behavior_instructions()
    if behavior_instructions:
        enhanced_messages = [{'role': 'system', 'content': behavior_instructions}] + messages
    else:
        enhanced_messages = messages
    
    data = {
        'model': model,
        'messages': enhanced_messages,
        "temperature": 0.7,
        "max_tokens": 2000,
        "stream": stream
    }
    
    try:
        response = requests.post(
            'https://quasarmarket.coforge.com/qag/llmrouter-api/v2/chat/completions',
            headers=headers,
            json=data,
            stream=stream
        )
        response.raise_for_status()
        if stream:
            return response
        return response.json()['choices'][0]['message']['content']
    except Exception as e:
        logger.exception("Coforge API error | model=%s | stream=%s", model, stream)
        return f"Error: {str(e)}"

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/chat/<chat_id>')
def chat_view(chat_id):
    """Render chat page with specific chat ID"""
    return render_template('index.html', chat_id=chat_id)

@app.route('/api/credentials')
def get_credentials():
    """Get available credentials and models"""
    credentials = load_credentials()
    return jsonify(credentials)

@app.route('/api/chats')
def get_chats():
    """Get all chat histories"""
    chats = get_all_chats()
    return jsonify(chats)

@app.route('/api/chat/<chat_id>')
def get_chat(chat_id):
    """Get specific chat history"""
    chat = load_chat_history(chat_id)
    if chat:
        return jsonify(chat)
    return jsonify({'error': 'Chat not found'}), 404

@app.route('/api/chat', methods=['POST'])
def send_message():
    """Send message to LLM(s)"""
    data = request.json
    message = data.get('message')
    chat_id = data.get('chat_id')
    folder_name = data.get('folder_name')
    selected_models = data.get('selected_models', [])
    
    # Handle backward compatibility for single model
    if not selected_models:
        provider = data.get('provider')
        model = data.get('model')
        if provider and model:
            selected_models = [{'provider': provider, 'model': model}]
    
    if not selected_models:
        return jsonify({'error': 'No models selected'}), 400
    
    credentials = load_credentials()
    
    # Load existing chat or create new one
    if chat_id:
        chat_data = load_chat_history(chat_id)
        if chat_data:
            messages = chat_data['messages']
            title = chat_data['title']
            folder_name = chat_data.get('folder_name')
        else:
            messages = []
            title = message[:50] + "..." if len(message) > 50 else message
    else:
        chat_id = str(uuid.uuid4())
        messages = []
        title = message[:50] + "..." if len(message) > 50 else message
        # folder_name already defined from request data
    
    # Add user message
    messages.append({'role': 'user', 'content': message})
    
    # Handle single model (backward compatibility)
    if len(selected_models) == 1:
        model_info = selected_models[0]
        provider = model_info['provider']
        model = model_info['model']
        
        if provider not in credentials:
            return jsonify({'error': f'Provider {provider} not found in credentials'}), 400
        
        provider_config = credentials[provider]
        
        try:
            if provider == 'openai':
                response = call_openai_api(messages, model, provider_config['api_key'])
            elif provider == 'anthropic':
                response = call_anthropic_api(messages, model, provider_config['api_key'])
            elif provider == 'coforge':
                response = call_coforge_api(messages, model, provider_config['api_key'])
            else:
                return jsonify({'error': 'Unsupported provider'}), 400
            
            # Add assistant response
            messages.append({'role': 'assistant', 'content': response})
            
            # Save chat history
            save_chat_history(chat_id, messages, title, folder_name)
            
            return jsonify({
                'response': response,
                'chat_id': chat_id,
                'title': title,
                'is_multi': False
            })
            
        except Exception as e:
            logger.exception("LLM request failed | provider=%s | model=%s", provider, model)
            return jsonify({'error': str(e)}), 500
    
    # Handle multiple models
    else:
        responses = []
        
        for model_info in selected_models:
            provider = model_info['provider']
            model = model_info['model']
            
            if provider not in credentials:
                responses.append({
                    'provider': provider,
                    'model': model,
                    'response': f'Error: Provider {provider} not found in credentials',
                    'success': False
                })
                continue
            
            provider_config = credentials[provider]
            
            try:
                if provider == 'openai':
                    response = call_openai_api(messages, model, provider_config['api_key'])
                elif provider == 'anthropic':
                    response = call_anthropic_api(messages, model, provider_config['api_key'])
                elif provider == 'coforge':
                    response = call_coforge_api(messages, model, provider_config['api_key'])
                else:
                    response = f'Error: Unsupported provider {provider}'
                    responses.append({
                        'provider': provider,
                        'model': model,
                        'response': response,
                        'success': False
                    })
                    continue
                
                responses.append({
                    'provider': provider,
                    'model': model,
                    'response': response,
                    'success': True
                })
                
            except Exception as e:
                logger.exception("LLM request failed | provider=%s | model=%s", provider, model)
                responses.append({
                    'provider': provider,
                    'model': model,
                    'response': f'Error: {str(e)}',
                    'success': False
                })
        
        # Create combined response for chat history
        combined_response = "\n\n---\n\n".join([
            f"**{resp['provider']} - {resp['model']}:**\n{resp['response']}"
            for resp in responses
        ])
        
        # Add assistant response to chat history
        messages.append({'role': 'assistant', 'content': combined_response})
        
        # Save chat history
        save_chat_history(chat_id, messages, title, folder_name)
        
        return jsonify({
            'responses': responses,
            'chat_id': chat_id,
            'title': title,
            'is_multi': True
        })

@app.route('/api/chat/tree', methods=['POST'])
def save_tree():
    """Save a full conversation tree.
    
    Body: {chat_id, title, folder_name, nodes: [...]}
    """
    data = request.json
    if not data:
        return jsonify({'error': 'Request body is required'}), 400

    chat_id = data.get('chat_id')
    title = data.get('title', 'New Chat')
    folder_name = data.get('folder_name', 'check')
    nodes = data.get('nodes')

    if not chat_id:
        return jsonify({'error': 'chat_id is required'}), 400
    if nodes is None:
        return jsonify({'error': 'nodes array is required'}), 400
    if not isinstance(nodes, list):
        return jsonify({'error': 'nodes must be an array'}), 400

    # Validate tree invariants (skip for empty trees)
    if nodes:
        is_valid, error_msg = validate_tree_invariants(nodes)
        if not is_valid:
            return jsonify({'error': f'Invalid tree: {error_msg}'}), 400

    save_tree_chat(chat_id, nodes, title, folder_name)
    return jsonify({'success': True, 'chat_id': chat_id}), 201


@app.route('/api/chat/<chat_id>/node', methods=['POST'])
def add_node(chat_id):
    """Add a node to an existing chat tree.
    
    Body: {parent_id, role, content, model, provider}
    """
    data = request.json
    if not data:
        return jsonify({'error': 'Request body is required'}), 400

    parent_id = data.get('parent_id')
    role = data.get('role')
    content = data.get('content', '')
    model = data.get('model')
    provider = data.get('provider')

    if not role:
        return jsonify({'error': 'role is required'}), 400
    if role not in ('user', 'assistant', 'system'):
        return jsonify({'error': 'role must be user, assistant, or system'}), 400

    # Load existing chat
    chat_data = load_chat_history(chat_id)
    if not chat_data:
        return jsonify({'error': 'Chat not found'}), 404

    nodes = chat_data.get('nodes', [])

    # Validate parent_id exists (unless this is the first node / root)
    if parent_id is not None:
        node_ids = {n['id'] for n in nodes}
        if parent_id not in node_ids:
            return jsonify({'error': f'Parent node {parent_id} not found'}), 400
    elif nodes:
        # parent_id is None but nodes already exist → would create second root
        return jsonify({'error': 'parent_id is required when tree already has nodes'}), 400

    # Create new node
    new_node = {
        'id': str(uuid.uuid4()),
        'parent_id': parent_id,
        'role': role,
        'content': content,
        'model': model,
        'provider': provider,
        'timestamp': datetime.now().isoformat(),
        'position': {'x': 0, 'y': len(nodes) * 150}
    }
    nodes.append(new_node)

    # Validate tree invariants after mutation
    is_valid, error_msg = validate_tree_invariants(nodes)
    if not is_valid:
        return jsonify({'error': f'Invalid tree after adding node: {error_msg}'}), 400

    save_tree_chat(
        chat_id, nodes,
        chat_data.get('title', 'New Chat'),
        chat_data.get('folder_name', 'check')
    )
    return jsonify({'success': True, 'node': new_node}), 201


@app.route('/api/chat/<chat_id>/node/<node_id>', methods=['DELETE'])
def delete_node(chat_id, node_id):
    """Delete a node and all its descendants from a chat tree."""
    chat_data = load_chat_history(chat_id)
    if not chat_data:
        return jsonify({'error': 'Chat not found'}), 404

    nodes = chat_data.get('nodes', [])
    node_map = {n['id']: n for n in nodes}

    if node_id not in node_map:
        return jsonify({'error': f'Node {node_id} not found'}), 404

    # Check if trying to delete root
    target_node = node_map[node_id]
    if target_node.get('parent_id') is None:
        return jsonify({'error': 'Cannot delete root node'}), 400

    # Collect node + all descendants via BFS
    to_remove = set()
    queue = [node_id]
    while queue:
        current = queue.pop(0)
        to_remove.add(current)
        for n in nodes:
            if n['parent_id'] == current and n['id'] not in to_remove:
                queue.append(n['id'])

    # Remove collected nodes
    remaining_nodes = [n for n in nodes if n['id'] not in to_remove]

    save_tree_chat(
        chat_id, remaining_nodes,
        chat_data.get('title', 'New Chat'),
        chat_data.get('folder_name', 'check')
    )
    return jsonify({
        'success': True,
        'removed_count': len(to_remove),
        'removed_ids': list(to_remove)
    }), 200


@app.route('/api/chat/stream', methods=['POST'])
def stream_message():
    """Stream message response using Server-Sent Events"""
    data = request.json
    message = data.get('message')
    chat_id = data.get('chat_id')
    folder_name = data.get('folder_name')
    selected_models = data.get('selected_models', [])
    
    if not selected_models:
        provider = data.get('provider')
        model = data.get('model')
        if provider and model:
            selected_models = [{'provider': provider, 'model': model}]
    
    if not selected_models:
        return jsonify({'error': 'No models selected'}), 400
    
    credentials = load_credentials()
    
    def generate():
        nonlocal chat_id
        current_folder_name = folder_name
        use_tree_mode = parent_node_id is not None

        # Load existing chat or create new one
        chat_data = None
        if chat_id:
            chat_data = load_chat_history(chat_id)

        if chat_data:
            title = chat_data.get('title', 'New Chat')
            current_folder_name = chat_data.get('folder_name', folder_name)
        else:
            if not chat_id:
                chat_id = str(uuid.uuid4())
            title = message[:50] + "..." if len(message) > 50 else message
            yield f"data: {json.dumps({'type': 'chat_id', 'chat_id': chat_id, 'title': title})}\n\n"

        # --- Tree mode: assemble context from branch path ---
        if use_tree_mode:
            nodes = list(chat_data.get('nodes', [])) if chat_data else []

            # Create user node
            user_node_id = str(uuid.uuid4())
            user_node = {
                'id': user_node_id,
                'parent_id': parent_node_id,
                'role': 'user',
                'content': message,
                'model': None,
                'provider': None,
                'timestamp': datetime.now().isoformat(),
                'position': {'x': 0, 'y': 0}
            }
            nodes.append(user_node)

            # Assemble branch path context (root -> user_node)
            branch_path = assemble_branch_path(nodes, user_node_id)

            # Build messages array from branch path
            behavior = load_behavior_instructions()
            messages = []
            if behavior:
                messages.append({'role': 'system', 'content': behavior})
            for node in branch_path:
                role = node['role']
                content = node.get('content', '')
                # For multi-response nodes, use the selected response
                if node.get('responses') and node.get('selected_response') is not None:
                    idx = node['selected_response']
                    if 0 <= idx < len(node['responses']):
                        content = node['responses'][idx].get('content', '')
                if role in ('user', 'assistant', 'system') and content:
                    messages.append({'role': role, 'content': content})

            # Emit user node id so frontend can track it
            yield f"data: {json.dumps({'type': 'user_node', 'node_id': user_node_id})}\n\n"
        else:
            # --- Legacy linear mode ---
            if chat_data and 'messages' in chat_data:
                messages = list(chat_data['messages'])
            else:
                messages = []
            messages.append({'role': 'user', 'content': message})

        # ---- Streaming to LLM(s) ----
        if len(selected_models) == 1:
            model_info = selected_models[0]
            provider_name = model_info['provider']
            model_name = model_info['model']

            if provider_name not in credentials:
                yield f"data: {json.dumps({'type': 'error', 'error': f'Provider {provider_name} not found'})}\n\n"
                return

            provider_config = credentials[provider_name]
            full_response = ""

            try:
                if provider_name == 'openai':
                    stream = call_openai_api(messages, model_name, provider_config['api_key'], stream=True)
                    for chunk in stream:
                        if chunk.choices[0].delta.get('content'):
                            content = chunk.choices[0].delta.content
                            full_response += content
                            yield f"data: {json.dumps({'type': 'content', 'content': content})}\n\n"
                elif provider_name == 'anthropic':
                    stream = call_anthropic_api(messages, model_name, provider_config['api_key'], stream=True)
                    for line in stream.iter_lines():
                        if line:
                            line = line.decode('utf-8')
                            if line.startswith('data: '):
                                try:
                                    chunk_data = json.loads(line[6:])
                                    if chunk_data.get('type') == 'content_block_delta':
                                        content = chunk_data.get('delta', {}).get('text', '')
                                        if content:
                                            full_response += content
                                            yield f"data: {json.dumps({'type': 'content', 'content': content})}\n\n"
                                except json.JSONDecodeError:
                                    continue
                elif provider_name == 'coforge':
                    stream = call_coforge_api(messages, model_name, provider_config['api_key'], stream=True)
                    for line in stream.iter_lines():
                        if line:
                            line = line.decode('utf-8')
                            if line.startswith('data: '):
                                try:
                                    chunk_data = json.loads(line[6:])
                                    if chunk_data.get('choices') and chunk_data['choices'][0].get('delta', {}).get('content'):
                                        content = chunk_data['choices'][0]['delta']['content']
                                        full_response += content
                                        yield f"data: {json.dumps({'type': 'content', 'content': content})}\n\n"
                                except json.JSONDecodeError:
                                    continue

                # Persist result
                if use_tree_mode:
                    assistant_node_id = str(uuid.uuid4())
                    assistant_node = {
                        'id': assistant_node_id,
                        'parent_id': user_node_id,
                        'role': 'assistant',
                        'content': full_response,
                        'model': model_name,
                        'provider': provider_name,
                        'timestamp': datetime.now().isoformat(),
                        'position': {'x': 0, 'y': 0}
                    }
                    nodes.append(assistant_node)
                    save_tree_chat(chat_id, nodes, title, current_folder_name)
                    yield f"data: {json.dumps({'type': 'assistant_node', 'node_id': assistant_node_id})}\n\n"
                else:
                    messages.append({'role': 'assistant', 'content': full_response})
                    save_chat_history(chat_id, messages, title, current_folder_name)

                yield f"data: {json.dumps({'type': 'done'})}\n\n"

            except Exception as e:
                logger.exception("LLM stream failed | provider=%s | model=%s", provider_name, model_name)
                yield f"data: {json.dumps({'type': 'error', 'error': str(e)})}\n\n"
        else:
            # Multi-model streaming
            responses = []
            for model_info in selected_models:
                provider_name = model_info['provider']
                model_name = model_info['model']

                yield f"data: {json.dumps({'type': 'model_start', 'provider': provider_name, 'model': model_name})}\n\n"

                if provider_name not in credentials:
                    error_msg = f'Provider {provider_name} not found'
                    responses.append({'provider': provider_name, 'model': model_name, 'response': f'Error: {error_msg}', 'success': False, 'response_time_ms': 0})
                    yield f"data: {json.dumps({'type': 'model_error', 'provider': provider_name, 'model': model_name, 'error': error_msg})}\n\n"
                    continue

                provider_config = credentials[provider_name]
                full_response = ""
                start_time = time.time()

                try:
                    if provider_name == 'openai':
                        stream = call_openai_api(messages, model_name, provider_config['api_key'], stream=True)
                        for chunk in stream:
                            if chunk.choices[0].delta.get('content'):
                                content = chunk.choices[0].delta.content
                                full_response += content
                                yield f"data: {json.dumps({'type': 'model_content', 'provider': provider_name, 'model': model_name, 'content': content})}\n\n"
                    elif provider_name == 'anthropic':
                        stream = call_anthropic_api(messages, model_name, provider_config['api_key'], stream=True)
                        for line in stream.iter_lines():
                            if line:
                                line = line.decode('utf-8')
                                if line.startswith('data: '):
                                    try:
                                        chunk_data = json.loads(line[6:])
                                        if chunk_data.get('type') == 'content_block_delta':
                                            content = chunk_data.get('delta', {}).get('text', '')
                                            if content:
                                                full_response += content
                                                yield f"data: {json.dumps({'type': 'model_content', 'provider': provider_name, 'model': model_name, 'content': content})}\n\n"
                                    except json.JSONDecodeError:
                                        continue
                    elif provider_name == 'coforge':
                        stream = call_coforge_api(messages, model_name, provider_config['api_key'], stream=True)
                        for line in stream.iter_lines():
                            if line:
                                line = line.decode('utf-8')
                                if line.startswith('data: '):
                                    try:
                                        chunk_data = json.loads(line[6:])
                                        if chunk_data.get('choices') and chunk_data['choices'][0].get('delta', {}).get('content'):
                                            content = chunk_data['choices'][0]['delta']['content']
                                            full_response += content
                                            yield f"data: {json.dumps({'type': 'model_content', 'provider': provider_name, 'model': model_name, 'content': content})}\n\n"
                                    except json.JSONDecodeError:
                                        continue

                    elapsed_ms = int((time.time() - start_time) * 1000)
                    responses.append({'provider': provider_name, 'model': model_name, 'response': full_response, 'success': True, 'response_time_ms': elapsed_ms})
                    yield f"data: {json.dumps({'type': 'model_done', 'provider': provider_name, 'model': model_name})}\n\n"

                except Exception as e:
                    logger.exception("LLM stream failed | provider=%s | model=%s", provider_name, model_name)
                    elapsed_ms = int((time.time() - start_time) * 1000)
                    error_msg = str(e)
                    responses.append({'provider': provider_name, 'model': model_name, 'response': f'Error: {error_msg}', 'success': False, 'response_time_ms': elapsed_ms})
                    yield f"data: {json.dumps({'type': 'model_error', 'provider': provider_name, 'model': model_name, 'error': error_msg})}\n\n"

            # Persist result
            if use_tree_mode:
                assistant_node_id = str(uuid.uuid4())
                assistant_node = {
                    'id': assistant_node_id,
                    'parent_id': user_node_id,
                    'role': 'assistant',
                    'content': None,
                    'responses': [
                        {
                            'model': r['model'],
                            'provider': r['provider'],
                            'content': r['response'],
                            'success': r['success'],
                            'response_time_ms': r['response_time_ms']
                        }
                        for r in responses
                    ],
                    'selected_response': 0,
                    'model': None,
                    'provider': None,
                    'timestamp': datetime.now().isoformat(),
                    'position': {'x': 0, 'y': 0}
                }
                nodes.append(assistant_node)
                save_tree_chat(chat_id, nodes, title, current_folder_name)
                yield f"data: {json.dumps({'type': 'assistant_node', 'node_id': assistant_node_id})}\n\n"
            else:
                combined_response = "\n\n---\n\n".join([
                    f"**{resp['provider']} - {resp['model']}:**\n{resp['response']}"
                    for resp in responses
                ])
                messages.append({'role': 'assistant', 'content': combined_response})
                save_chat_history(chat_id, messages, title, current_folder_name)

            yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return Response(generate(), mimetype='text/event-stream')

@app.route('/api/upload', methods=['POST'])
def upload_files():
    """Handle file uploads"""
    if 'files' not in request.files:
        return jsonify({'error': 'No files uploaded'}), 400
    
    files = request.files.getlist('files')
    file_contents = process_uploaded_files(files)
    
    return jsonify({'files': file_contents})

@app.route('/api/chat/<chat_id>/folder', methods=['PUT'])
def update_chat_folder(chat_id):
    """Update chat folder"""
    data = request.json
    folder_name = data.get('folder_name')
    
    try:
        chat_data = load_chat_history(chat_id)
        if not chat_data:
            return jsonify({'error': 'Chat not found'}), 404
        
        chat_data['folder_name'] = folder_name
        chat_data['updated_at'] = datetime.now().isoformat()
        
        with open(f'chat_history/{chat_id}.json', 'w') as f:
            json.dump(chat_data, f, indent=2)
        
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/chat/<chat_id>/title', methods=['PUT'])
def update_chat_title(chat_id):
    """Update chat title"""
    data = request.json
    title = data.get('title')
    
    try:
        chat_data = load_chat_history(chat_id)
        if not chat_data:
            return jsonify({'error': 'Chat not found'}), 404
        
        chat_data['title'] = title
        chat_data['updated_at'] = datetime.now().isoformat()
        
        with open(f'chat_history/{chat_id}.json', 'w') as f:
            json.dump(chat_data, f, indent=2)
        
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/chat/<chat_id>', methods=['DELETE'])
def delete_chat(chat_id):
    """Delete a chat"""
    try:
        os.remove(f'chat_history/{chat_id}.json')
        return jsonify({'success': True})
    except FileNotFoundError:
        return jsonify({'error': 'Chat not found'}), 404

@app.route('/api/notes')
def get_notes():
    """Get all text notes"""
    notes = []
    if os.path.exists('text_notes'):
        for filename in os.listdir('text_notes'):
            if filename.endswith('.txt'):
                filepath = os.path.join('text_notes', filename)
                try:
                    stat = os.stat(filepath)
                    notes.append({
                        'filename': filename,
                        'name': filename[:-4],
                        'modified': datetime.fromtimestamp(stat.st_mtime).isoformat()
                    })
                except:
                    continue
    notes.sort(key=lambda x: x['modified'], reverse=True)
    return jsonify(notes)

@app.route('/api/notes/<filename>')
def get_note(filename):
    """Get specific text note"""
    if not filename.endswith('.txt'):
        filename += '.txt'
    filepath = os.path.join('text_notes', filename)
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            content = f.read()
        return jsonify({'content': content, 'filename': filename})
    except FileNotFoundError:
        return jsonify({'error': 'Note not found'}), 404

@app.route('/api/notes', methods=['POST'])
def save_note():
    """Save text note"""
    data = request.json
    filename = data.get('filename', '').strip()
    content = data.get('content', '')
    if not filename:
        return jsonify({'error': 'Filename required'}), 400
    if not filename.endswith('.txt'):
        filename += '.txt'
    filename = "".join(c for c in filename if c.isalnum() or c in (' ', '-', '_', '.')).rstrip()
    filepath = os.path.join('text_notes', filename)
    try:
        with open(filepath, 'w', encoding='utf-8') as f:
            f.write(content)
        return jsonify({'success': True, 'filename': filename})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/notes/<filename>', methods=['DELETE'])
def delete_note(filename):
    """Delete text note"""
    if not filename.endswith('.txt'):
        filename += '.txt'
    filepath = os.path.join('text_notes', filename)
    try:
        os.remove(filepath)
        return jsonify({'success': True})
    except FileNotFoundError:
        return jsonify({'error': 'Note not found'}), 404
    except Exception as e:
        return jsonify({'error': str(e)}), 500

if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5000)