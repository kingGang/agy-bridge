import fs from 'node:fs';
import {
  getBridgeDir,
  registerPeer,
  listPeers,
  resolvePeer,
  sendMessage,
  getInbox,
  getMessageById,
  replyMessage,
  getMessageStatus,
  setPeerWatching,
  clearMessages,
  formatMessagesForPrompt,
  getLiveWatcherInfo,
} from './store.mjs';
import {
  hasAgentApiEnv,
  discoverAndSyncPeers,
} from './agentapi.mjs';
import { deliverMessageByAdapter } from './adapters/index.mjs';
import { collectRepoChanges } from './diff.mjs';
import { startDashboard } from './ui.mjs';
import { ensureSelfWatcherRunning, runDaemonLoop } from './self-watcher.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        flags[key] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { command: positionals[0] || '', positionals: positionals.slice(1), flags };
}

function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
}

async function runWait(flags) {
  const peerArg = flags.peer;
  if (!peerArg || typeof peerArg !== 'string') {
    throw new Error('wait requires --peer <id>');
  }
  const timeoutSec = flags.timeout !== undefined ? Number(flags.timeout) : 0;
  if (Number.isNaN(timeoutSec) || timeoutSec < 0) {
    throw new Error('--timeout must be a non-negative number of seconds');
  }

  const { messagesDir } = getBridgeDir();
  const existing = resolvePeer(peerArg);
  const peerObj =
    flags.repo || flags.role || !existing
      ? registerPeer({
          peerId: existing?.peerId || peerArg,
          role: typeof flags.role === 'string' ? flags.role : existing?.role,
          repoPath: typeof flags.repo === 'string' ? flags.repo : existing?.repoPath,
          watching: true,
        })
      : setPeerWatching(existing.peerId, true);

  const peerId = peerObj.peerId;
  let settled = false;
  let watcher = null;
  let pollTimer = null;
  let timeoutTimer = null;

  const cleanup = () => {
    if (watcher) {
      try {
        watcher.close();
      } catch {}
      watcher = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    try {
      setPeerWatching(peerId, false);
    } catch {}
  };

  const finish = (payload) => {
    if (settled) return;
    settled = true;
    cleanup();
    printJson(payload);
    process.exit(0);
  };

  const checkNow = () => {
    if (settled) return;
    const { messages } = getInbox({
      peer: peerId,
      status: 'pending',
      markDelivered: true,
    });
    if (messages.length > 0) {
      finish({
        event: 'messages_received',
        peer: peerId,
        count: messages.length,
        summary: formatMessagesForPrompt(messages),
        messages,
      });
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  checkNow();
  if (settled) return;

  try {
    watcher = fs.watch(messagesDir, () => {
      checkNow();
    });
  } catch {
    // Fallback to interval polling if fs.watch fails.
  }

  pollTimer = setInterval(checkNow, 500);
  checkNow();
  if (settled) return;

  if (timeoutSec > 0) {
    timeoutTimer = setTimeout(() => {
      finish({
        event: 'timeout',
        peer: peerId,
        count: 0,
        messages: [],
      });
    }, timeoutSec * 1000);
  }
}

async function runSend(flags) {
  if (!flags.to || typeof flags.to !== 'string') {
    throw new Error('send requires --to <peer|repo|conversationId>');
  }
  let synced = false;
  if (!flags['no-push'] && hasAgentApiEnv()) {
    await discoverAndSyncPeers({ pageSize: 15, maxMetadataLookups: 5 });
    synced = true;
  }

  const sent = sendMessage({
    from: typeof flags.from === 'string' ? flags.from : undefined,
    to: flags.to,
    title: flags.title,
    body: flags.body,
    kind: typeof flags.kind === 'string' ? flags.kind : 'change_request',
    priority: typeof flags.priority === 'string' ? flags.priority : 'normal',
  });

  if (flags['no-push']) {
    printJson({
      ...sent,
      pushed: false,
      deliveryMode: 'offline_inbox',
      reason: 'Skipped native push due to --no-push.',
    });
    return;
  }

  const pushResult = await deliverMessageByAdapter(sent.message, {
    targetPeer: sent.targetPeer,
    wakeClaude: Boolean(flags['wake-claude']),
    alreadySynced: synced,
  });

  printJson({
    ...sent,
    ...pushResult,
    message: pushResult.message || sent.message,
  });
}

async function runPush(flags) {
  const msgId = flags.id;
  if (!msgId || typeof msgId !== 'string') {
    throw new Error('push requires --id <messageId>');
  }
  const msg = getMessageById(msgId);
  if (!msg) {
    throw new Error(`Message not found: ${msgId}`);
  }
  const explicitConv =
    typeof flags['to-conversation'] === 'string' ? flags['to-conversation'] : undefined;
  const pushResult = await deliverMessageByAdapter(msg, {
    explicitConversationId: explicitConv,
    wakeClaude: Boolean(flags['wake-claude']),
  });
  printJson(pushResult);
}

async function runReply(flags) {
  const rep = replyMessage({
    messageId: flags.id,
    reply: flags.body,
    status: typeof flags.status === 'string' ? flags.status : 'done',
    from: typeof flags.from === 'string' ? flags.from : undefined,
  });

  if (!rep.replyMessage || flags['no-push']) {
    printJson({
      ...rep,
      pushed: false,
      deliveryMode: rep.replyMessage ? 'offline_inbox' : 'none',
    });
    return;
  }

  const pushResult = await deliverMessageByAdapter(rep.replyMessage, {
    explicitConversationId:
      rep.original.from?.sessionId || rep.original.from?.conversationId || undefined,
    wakeClaude: Boolean(flags['wake-claude']),
  });

  printJson({
    ...rep,
    replyMessage: pushResult.message || rep.replyMessage,
    pushed: pushResult.pushed,
    deliveryMode: pushResult.deliveryMode,
    targetConversationId: pushResult.targetConversationId,
    targetAgentType: pushResult.targetAgentType,
    pushError: pushResult.error,
  });
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  // Opportunistically ensure the calling AGY terminal has its own in-memory self-watcher running.
  if (
    command !== 'watch-self' &&
    process.env.ANTIGRAVITY_CONVERSATION_ID &&
    hasAgentApiEnv() &&
    !process.env.AGY_BRIDGE_AGENTAPI_EXE
  ) {
    const callerPeer = resolvePeer(process.env.ANTIGRAVITY_CONVERSATION_ID) || resolvePeer(process.cwd());
    ensureSelfWatcherRunning({
      conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID,
      peerId: callerPeer?.peerId,
      repoPath: callerPeer?.repoPath || process.cwd(),
    });
  }

  switch (command) {
    case 'discover': {
      const limit = flags.limit !== undefined ? Number(flags.limit) : 25;
      const res = await discoverAndSyncPeers({ pageSize: limit });
      printJson(res);
      break;
    }
    case 'wait':
      await runWait(flags);
      break;
    case 'peers':
      printJson({ liveAvailable: hasAgentApiEnv(), peers: listPeers() });
      break;
    case 'watch-self': {
      const convId =
        (typeof flags.conversation === 'string' && flags.conversation.trim()) ||
        process.env.ANTIGRAVITY_CONVERSATION_ID ||
        '';
      if (!convId || !hasAgentApiEnv()) {
        printJson({
          ok: false,
          watching: false,
          reason: 'ANTIGRAVITY_CONVERSATION_ID or Language Server environment not available in this shell.',
        });
        break;
      }
      const repoPath = typeof flags.repo === 'string' ? flags.repo : process.cwd();
      const peer = registerPeer({
        peerId: typeof flags.peer === 'string' ? flags.peer : undefined,
        repoPath,
        conversationId: convId,
        agentType: 'agy',
      });
      if (flags.foreground) {
        const existing = getLiveWatcherInfo(convId);
        if (existing && existing.pid !== process.pid) {
          printJson({
            ok: true,
            watching: true,
            alreadyRunning: true,
            peerId: peer.peerId,
            conversationId: convId,
            watcher: existing,
          });
          break;
        }
        await runDaemonLoop({
          conversationId: convId,
          peerId: peer.peerId,
          repoPath: peer.repoPath || repoPath,
          onReady: (record) => {
            printJson({
              ok: true,
              watching: true,
              mode: 'foreground_daemon',
              peerId: peer.peerId,
              conversationId: convId,
              watcher: record,
            });
          },
        });
        await new Promise(() => {});
        break;
      }
      ensureSelfWatcherRunning({
        conversationId: convId,
        peerId: peer.peerId,
        repoPath: peer.repoPath || repoPath,
      });
      let watcher = getLiveWatcherInfo(convId);
      const deadline = Date.now() + 1200;
      while (!watcher && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 60));
        watcher = getLiveWatcherInfo(convId);
      }
      printJson({
        ok: Boolean(watcher),
        watching: Boolean(watcher),
        peerId: peer.peerId,
        conversationId: convId,
        watcher,
      });
      break;
    }
    case 'bind': {
      if (!flags.peer || !flags.conversation) {
        throw new Error('bind requires --peer <id> --conversation <conversationId>');
      }
      const existing = resolvePeer(flags.peer);
      const updated = registerPeer({
        peerId: existing?.peerId || String(flags.peer),
        repoPath: typeof flags.repo === 'string' ? flags.repo : existing?.repoPath,
        conversationId: String(flags.conversation).trim(),
        agentType: existing?.agentType || 'agy',
        pinConversation: true,
      });
      printJson(updated);
      break;
    }
    case 'inbox':
      printJson(
        getInbox({
          peer: flags.peer,
          status: typeof flags.status === 'string' ? flags.status : 'pending',
          markDelivered: Boolean(flags['mark-delivered']),
        })
      );
      break;
    case 'send':
      await runSend(flags);
      break;
    case 'push':
      await runPush(flags);
      break;
    case 'reply':
      await runReply(flags);
      break;
    case 'status':
      printJson(
        getMessageStatus({
          messageId: typeof flags.id === 'string' ? flags.id : undefined,
          threadId: typeof flags.thread === 'string' ? flags.thread : undefined,
          limit: flags.limit !== undefined ? Number(flags.limit) : 20,
        })
      );
      break;
    case 'clear':
      printJson(clearMessages({ all: Boolean(flags.all) }));
      break;
    case 'diff':
      printJson(
        collectRepoChanges({
          repoPath: typeof flags.repo === 'string' ? flags.repo : process.cwd(),
          baseRef: typeof flags.base === 'string' ? flags.base : null,
        })
      );
      break;
    case 'ui': {
      const port = flags.port !== undefined ? Number(flags.port) : 3789;
      const { server, url } = await startDashboard({ port });
      process.stdout.write(`AGY Bridge Dashboard listening on ${url}\n`);
      await new Promise((resolve) => {
        const shutdown = () => {
          server.close(() => resolve());
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
      });
      break;
    }
    default:
      process.stderr.write(
        [
          'Usage: node src/cli.mjs <command> [options]',
          'Commands:',
          '  discover   [--limit <n>]',
          '  peers',
          '  watch-self [--peer <id>] [--repo <path>]',
          '  bind       --peer <id> --conversation <convId> [--repo <path>]',
          '  send     --to <peer|repo|convId> --title <t> --body <b> [--from <id>] [--kind <k>] [--priority <p>] [--no-push] [--wake-claude]',
          '  push     --id <msgId> [--to-conversation <convId>] [--wake-claude]',
          '  reply    --id <msgId> --body <b> [--status done|rejected] [--from <id>] [--no-push] [--wake-claude]',
          '  inbox    --peer <id> [--status pending|delivered|pushed|all] [--mark-delivered]',
          '  status   [--id <msgId>] [--thread <threadId>] [--limit <n>]',
          '  diff     [--repo <path>] [--base <ref>]',
          '  ui       [--port <3789>]',
          '  clear    [--all]',
          '  wait     --peer <id> [--timeout <sec>] [--repo <path>] [--role <role>]',
        ].join('\n') + '\n'
      );
      process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err?.message || String(err)}\n`);
  process.exit(1);
});
