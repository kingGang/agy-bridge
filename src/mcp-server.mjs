import readline from 'node:readline';
import {
  registerPeer,
  listPeers,
  resolvePeer,
  sendMessage,
  getInbox,
  replyMessage,
  getMessageStatus,
  formatCliCommand,
} from './store.mjs';
import {
  hasAgentApiEnv,
  discoverAndSyncPeers,
} from './agentapi.mjs';
import { deliverMessageByAdapter } from './adapters/index.mjs';
import { collectRepoChanges } from './diff.mjs';

const SERVER_INFO = {
  name: 'agy-bridge',
  version: '0.4.1',
};

const TOOLS = [
  {
    name: 'bridge_register',
    description:
      'Register or update this AGY session/repository as a named peer (e.g. peerId="frontend", role="frontend") so other AGY sessions can discover and message it.',
    inputSchema: {
      type: 'object',
      properties: {
        peerId: {
          type: 'string',
          description: 'Stable peer identifier, e.g. "frontend", "backend-api".',
        },
        role: {
          type: 'string',
          description: 'Role label such as "frontend", "backend", "mobile".',
        },
        repoPath: {
          type: 'string',
          description: 'Absolute path to the workspace repository.',
        },
        aliases: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional lookup names for this peer.',
        },
        summary: {
          type: 'string',
          description: 'Short description of what this repository owns.',
        },
        agentType: {
          type: 'string',
          description: 'Optional agent runtime type: agy, claude-code, cursor, codex, copilot, mcp.',
        },
      },
      required: ['peerId', 'role', 'repoPath'],
    },
  },
  {
    name: 'bridge_list_peers',
    description:
      'List all AGY sessions/repositories on this machine (auto-discovering via ConversationService when available) with their roles, repo paths, active conversationIds, and message counts.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'bridge_send',
    description:
      'Send a structured notification or change request to another AGY session/repository. Automatically wakes up the target AGY via native agentapi push when available (or returns a one-line pushCommand / queues in offline inbox).',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Target peerId, role (e.g. "frontend"), alias, repo name, repo path, or conversationId.',
        },
        title: {
          type: 'string',
          description: 'Short summary title of the notification or change request.',
        },
        body: {
          type: 'string',
          description: 'Detailed instructions, API contract changes, fields, or context.',
        },
        from: {
          type: 'string',
          description: 'Optional sender peerId or role; auto-detected when omitted.',
        },
        kind: {
          type: 'string',
          description: 'Message kind: change_request, info, reply, etc. (default: change_request).',
        },
        priority: {
          type: 'string',
          description: 'Priority level: low, normal, high (default: normal).',
        },
        changes: {
          type: 'array',
          description: 'Optional structured list of changed endpoints, files, or schemas.',
          items: {
            type: 'object',
          },
        },
        wakeClaude: {
          type: 'boolean',
          description: 'If true and target is Claude Code, actively resume its session via claude CLI.',
        },
      },
      required: ['to', 'title', 'body'],
    },
  },
  {
    name: 'bridge_inbox',
    description:
      'Read messages addressed to a peer (by peerId, role, alias, or repoPath). Can optionally mark pending messages as delivered.',
    inputSchema: {
      type: 'object',
      properties: {
        peer: {
          type: 'string',
          description: 'Peer identifier (peerId, role, alias, or repoPath).',
        },
        status: {
          type: 'string',
          enum: ['pending', 'delivered', 'pushed', 'done', 'rejected', 'all'],
          description: 'Filter by message status (default: pending).',
        },
        markDelivered: {
          type: 'boolean',
          description: 'If true, mark fetched pending messages as delivered (default: false).',
        },
      },
      required: ['peer'],
    },
  },
  {
    name: 'bridge_reply',
    description:
      'Mark a received message as done or rejected and send a reply back to the original sender AGY session (auto-pushing via agentapi when available, or returning pushCommand).',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'ID of the message being replied to (e.g. msg_...).',
        },
        reply: {
          type: 'string',
          description: 'Summary of changes made or reason for rejection.',
        },
        status: {
          type: 'string',
          enum: ['done', 'rejected'],
          description: 'Completion status (default: done).',
        },
        filesChanged: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of modified file paths in the target repository.',
        },
        from: {
          type: 'string',
          description: 'Optional replying peerId.',
        },
        wakeClaude: {
          type: 'boolean',
          description: 'If true and recipient is Claude Code, actively resume its session.',
        },
      },
      required: ['messageId', 'reply'],
    },
  },
  {
    name: 'bridge_status',
    description:
      'Inspect the status and reply thread of a specific message, a threadId, or the most recent messages.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'Specific message ID to inspect.',
        },
        threadId: {
          type: 'string',
          description: 'Thread ID to inspect.',
        },
        limit: {
          type: 'number',
          description: 'Maximum recent messages to return when no ID is given (default: 20).',
        },
      },
    },
  },
  {
    name: 'bridge_collect_changes',
    description:
      'Collect git working-tree or recent commit diffs from a repository and classify changed files (api_contract, backend_route, schema_model, frontend_ui) for bridge_send.',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: {
          type: 'string',
          description: 'Repository root path (defaults to current working directory).',
        },
        baseRef: {
          type: 'string',
          description: 'Optional git base ref/range (e.g. main..HEAD). Defaults to working tree or HEAD~1..HEAD.',
        },
      },
    },
  },
];

function writeResponse(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

function sendResult(id, result) {
  writeResponse({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  writeResponse({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'bridge_register':
      return registerPeer({
        peerId: args.peerId,
        role: args.role,
        agentType: args.agentType || (process.env.ANTIGRAVITY_CONVERSATION_ID ? 'agy' : 'mcp'),
        repoPath: args.repoPath,
        aliases: args.aliases,
        summary: args.summary,
        conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID,
      });
    case 'bridge_list_peers': {
      const livePushAvailable = hasAgentApiEnv();
      if (livePushAvailable) {
        const synced = await discoverAndSyncPeers();
        return {
          livePushAvailable: synced.liveAvailable,
          discoveredCount: synced.discoveredCount,
          peers: synced.peers,
        };
      }
      return {
        livePushAvailable: false,
        peers: listPeers(),
        discoverCommand: formatCliCommand('discover'),
      };
    }
    case 'bridge_send': {
      let synced = false;
      if (hasAgentApiEnv()) {
        await discoverAndSyncPeers({ pageSize: 15, maxMetadataLookups: 5 });
        synced = true;
      }
      const sent = sendMessage({
        from: args.from,
        to: args.to,
        title: args.title,
        body: args.body,
        kind: args.kind,
        priority: args.priority,
        changes: args.changes,
      });
      const pushResult = await deliverMessageByAdapter(sent.message, {
        targetPeer: sent.targetPeer,
        wakeClaude: Boolean(args.wakeClaude),
        alreadySynced: synced,
      });
      return {
        ...sent,
        ...pushResult,
        message: pushResult.message || sent.message,
      };
    }
    case 'bridge_inbox':
      return getInbox({
        peer: args.peer,
        status: args.status ?? 'pending',
        markDelivered: Boolean(args.markDelivered ?? false),
      });
    case 'bridge_reply': {
      const rep = replyMessage({
        messageId: args.messageId,
        status: args.status ?? 'done',
        reply: args.reply,
        filesChanged: args.filesChanged ?? [],
        from: args.from,
      });
      if (!rep.replyMessage) {
        return {
          ...rep,
          pushed: false,
          deliveryMode: 'none',
        };
      }
      const pushResult = await deliverMessageByAdapter(rep.replyMessage, {
        explicitConversationId:
          rep.original.from?.sessionId || rep.original.from?.conversationId || undefined,
        wakeClaude: Boolean(args.wakeClaude),
      });
      return {
        ...rep,
        ...pushResult,
        replyMessage: pushResult.message || rep.replyMessage,
      };
    }
    case 'bridge_status':
      return getMessageStatus({
        messageId: args.messageId,
        threadId: args.threadId,
        limit: args.limit ?? 20,
      });
    case 'bridge_collect_changes':
      return collectRepoChanges({
        repoPath: args.repoPath || process.cwd(),
        baseRef: args.baseRef || null,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined && msg.id !== null;
  const method = msg.method;

  if (!hasId) {
    return;
  }

  switch (method) {
    case 'initialize': {
      const protocolVersion = msg.params?.protocolVersion || '2024-11-05';
      sendResult(msg.id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      break;
    }
    case 'ping':
      sendResult(msg.id, {});
      break;
    case 'tools/list':
      sendResult(msg.id, { tools: TOOLS });
      break;
    case 'tools/call': {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        sendResult(msg.id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        sendResult(msg.id, {
          content: [{ type: 'text', text: err?.message || String(err) }],
          isError: true,
        });
      }
      break;
    }
    default:
      sendError(msg.id, -32601, `Method not found: ${method}`);
      break;
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    Promise.resolve(handleRequest(parsed)).catch((err) => {
      process.stderr.write(`[agy-bridge mcp] request error: ${err.message}\n`);
    });
  } catch (err) {
    process.stderr.write(`[agy-bridge mcp] invalid JSON line: ${err.message}\n`);
  }
});

rl.on('close', () => {
  process.exit(0);
});
