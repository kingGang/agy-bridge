import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getBridgeDir,
  listPeers,
  registerPeer,
  resolvePeer,
  getMessageById,
  setMessageTargetConversation,
  claimPendingMessageForPush,
  revertClaimedMessageToPending,
  markMessagePushed,
  formatMessagesForPrompt,
  formatCliCommand,
  parseTimestampMs,
  getLiveWatcherInfo,
  extractLsPort,
} from './store.mjs';

/**
 * Resolve the path to the agy/agentapi executable.
 */
export function resolveAgentApiExe() {
  if (process.env.AGY_BRIDGE_AGENTAPI_EXE) {
    return process.env.AGY_BRIDGE_AGENTAPI_EXE;
  }
  if (process.env.ANTIGRAVITY_AGENTAPI_EXE) {
    return process.env.ANTIGRAVITY_AGENTAPI_EXE;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidate = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'agy';
}

/**
 * Check whether Antigravity Language Server environment variables are available.
 */
export function hasAgentApiEnv() {
  return Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
}

/**
 * Convert a file:// URI (e.g. file:///path/to/repo) into a local path.
 */
export function fileUriToPath(uri) {
  if (!uri || typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('file://')) return trimmed;
  try {
    return fileURLToPath(trimmed);
  } catch {
    return null;
  }
}

/**
 * Query local Antigravity Language Server for conversations across all repos.
 */
export async function listConversations({ pageSize = 30, includeArchived = false } = {}) {
  if (!hasAgentApiEnv()) {
    throw new Error('ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN is not set.');
  }
  const url = `http://${process.env.ANTIGRAVITY_LS_ADDRESS}/product.v1.ConversationService/ListConversations`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN,
    },
    body: JSON.stringify({ pageSize, includeArchived }),
    signal: AbortSignal.timeout(5000),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`ListConversations failed (${resp.status}): ${text}`);
  }
  const data = await resp.json();
  return Array.isArray(data?.conversations) ? data.conversations : [];
}

function runAgentApi(args, timeoutMs) {
  const exe = resolveAgentApiExe();
  const opts = { encoding: 'utf8', timeout: timeoutMs, windowsHide: true };
  if (exe.endsWith('.mjs') || exe.endsWith('.js')) {
    return execFileSync(process.execPath, [exe, ...args], opts);
  }
  return execFileSync(exe, args, opts);
}

/**
 * Fetch metadata (including workspace folder path) for a conversation via agentapi.
 */
export function getConversationMetadata(conversationId) {
  if (!conversationId) return null;
  try {
    const stdout = runAgentApi(
      ['agentapi', 'get-conversation-metadata', String(conversationId)],
      5000
    );
    const parsed = JSON.parse(stdout);
    const meta = parsed?.response?.conversationMetadata?.metadata;
    if (!meta) return null;

    const uri =
      meta.workspaces?.[0]?.workspaceFolderAbsoluteUri ||
      meta.workspaceUris?.[0] ||
      '';
    const workspacePath = fileUriToPath(uri);
    return {
      conversationId: String(conversationId),
      workspacePath,
      projectId: meta.projectId || null,
      raw: parsed,
    };
  } catch {
    return null;
  }
}

/**
 * Discover active conversations across all local repositories and sync them into the peer store.
 */
export async function discoverAndSyncPeers({ pageSize = 25, maxMetadataLookups = 15 } = {}) {
  if (!hasAgentApiEnv()) {
    return { liveAvailable: false, discoveredCount: 0, peers: listPeers() };
  }

  let conversations;
  try {
    conversations = await listConversations({ pageSize, includeArchived: false });
  } catch (err) {
    return {
      liveAvailable: false,
      error: err?.message || String(err),
      discoveredCount: 0,
      peers: listPeers(),
    };
  }

  const existingPeers = listPeers();
  const knownByConvId = new Map();
  for (const peer of existingPeers) {
    if (peer.conversationId && peer.repoPath) {
      knownByConvId.set(peer.conversationId, peer);
    }
    if (Array.isArray(peer.knownConversations)) {
      for (const kc of peer.knownConversations) {
        if (kc?.conversationId && peer.repoPath && !knownByConvId.has(kc.conversationId)) {
          knownByConvId.set(kc.conversationId, peer);
        }
      }
    }
  }

  // Sort current live snapshot by updateTime/createTime (preserving server recency order on ties),
  // skipping subagents/child conversations.
  const topLevel = conversations
    .filter((c) => c?.id && !c?.metadata?.parentConversationId)
    .sort((a, b) => {
      const ta = a?.state?.updateTime || a?.metadata?.createTime || '';
      const tb = b?.state?.updateTime || b?.metadata?.createTime || '';
      return parseTimestampMs(tb) - parseTimestampMs(ta);
    });

  let metadataLookups = 0;
  let discoveredCount = 0;
  const seenPrimaryRepo = new Set();
  const bridgeRootNorm =
    process.platform === 'win32'
      ? path.resolve(getBridgeDir().root).toLowerCase()
      : path.resolve(getBridgeDir().root);
  const tmpRootNorm =
    process.platform === 'win32'
      ? path.resolve(os.tmpdir()).toLowerCase()
      : path.resolve(os.tmpdir());
  const skipTempWorkspaces = !bridgeRootNorm.startsWith(tmpRootNorm);
  const envHint = `${process.env.ANTIGRAVITY_APP_DATA_DIR || ''} ${process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || ''}`.toLowerCase();
  const callerSurface = envHint.includes('antigravity-cli')
    ? 'agy-cli'
    : envHint.includes('antigravity')
      ? 'agy-app'
      : undefined;

  for (const conv of topLevel) {
    const convId = String(conv.id);
    const title = conv?.annotations?.title || conv?.state?.summary || undefined;
    const runState = conv?.state?.runState || undefined;
    const updatedAt = conv?.state?.updateTime || conv?.metadata?.createTime || undefined;
    const createdAt = conv?.metadata?.createTime || undefined;

    let workspacePath = knownByConvId.get(convId)?.repoPath || null;
    if (!workspacePath) {
      if (metadataLookups >= maxMetadataLookups) continue;
      metadataLookups++;
      const meta = getConversationMetadata(convId);
      workspacePath = meta?.workspacePath || null;
    }

    if (!workspacePath) continue;

    const repoKey =
      process.platform === 'win32'
        ? path.resolve(workspacePath).toLowerCase()
        : path.resolve(workspacePath);
    if (skipTempWorkspaces && repoKey.startsWith(tmpRootNorm)) {
      continue;
    }
    const isSecondaryForRepo = seenPrimaryRepo.has(repoKey);
    seenPrimaryRepo.add(repoKey);

    registerPeer({
      repoPath: workspacePath,
      conversationId: convId,
      agentType: 'agy',
      runtimeSurface: callerSurface,
      summary: title,
      runState,
      conversationUpdatedAt: updatedAt,
      conversationCreatedAt: createdAt,
      keepExistingConversation: isSecondaryForRepo,
    });
    discoveredCount++;
  }

  return {
    liveAvailable: true,
    discoveredCount,
    peers: listPeers(),
  };
}

/**
 * Directly push a message into another AGY conversation using native `agentapi send-message`.
 */
export function pushToConversation({ conversationId, title, content } = {}) {
  if (!hasAgentApiEnv()) {
    return {
      pushed: false,
      conversationId: conversationId || null,
      error: 'ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN is not set.',
    };
  }
  if (!conversationId || !String(conversationId).trim()) {
    return {
      pushed: false,
      conversationId: null,
      error: 'Target conversationId is missing.',
    };
  }

  const targetId = String(conversationId).trim();
  const args = ['agentapi', 'send-message'];
  if (title && String(title).trim()) {
    args.push(`--title=${String(title).trim()}`);
  }
  args.push(targetId, String(content ?? ''));

  try {
    const output = runAgentApi(args, 10000);
    return {
      pushed: true,
      conversationId: targetId,
      output: String(output || '').trim(),
    };
  } catch (err) {
    return {
      pushed: false,
      conversationId: targetId,
      error: err?.stderr ? String(err.stderr).trim() : err?.message || String(err),
    };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Attempt to natively push a bridge message into the target AGY conversation.
 * Prefers the target window's own in-memory self-watcher so multi-process CLI TUI screens render live.
 */
export async function tryNativePushForMessage(
  message,
  { explicitConversationId, targetPeer, alreadySynced = false } = {}
) {
  const isDirectUuid = UUID_RE.test(String(message.to || '').trim());

  if (!explicitConversationId && !isDirectUuid && !alreadySynced && hasAgentApiEnv()) {
    await discoverAndSyncPeers({ pageSize: 15, maxMetadataLookups: 5 });
  }

  const resolvedPeer =
    (!alreadySynced && hasAgentApiEnv() ? null : targetPeer) ||
    resolvePeer(message.toResolvedPeerId || message.to);
  const convId =
    explicitConversationId ||
    resolvedPeer?.conversationId ||
    (isDirectUuid ? String(message.to).trim() : null);

  if (!convId) {
    return {
      pushed: false,
      deliveryMode: 'offline_inbox',
      targetConversationId: null,
      reason: 'Target repository has no active AGY conversation yet; queued in offline inbox.',
    };
  }

  // 1. If target window has its own live self-watcher, let THAT window push into its own LS
  //    so its terminal TUI visibly renders the turn on screen!
  const liveWatcher = getLiveWatcherInfo(convId);
  if (liveWatcher) {
    setMessageTargetConversation(message.id, convId);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const latest = getMessageById(message.id);
      if (latest && latest.status === 'pushed') {
        return {
          pushed: true,
          deliveryMode: 'self_watcher_push',
          targetConversationId: convId,
          watcherPid: liveWatcher.pid,
          message: latest,
        };
      }
      await sleepMs(60);
    }
  }

  if (!hasAgentApiEnv()) {
    return {
      pushed: false,
      deliveryMode: 'needs_cli_push_or_offline',
      targetConversationId: convId,
      pushCommand: formatCliCommand(`push --id ${message.id}`),
      reason: 'Language server env vars are not present in this process; run pushCommand in a shell to wake target immediately.',
    };
  }

  // 2. Guard against multi-process CLI headless hijacking:
  //    In Antigravity CLI, each terminal runs a separate LS port. Pushing a different convId into
  //    the sender's LS runs it invisibly in the sender's background and desyncs the target TUI!
  const isCliSurface = String(process.env.ANTIGRAVITY_APP_DATA_DIR || '')
    .toLowerCase()
    .includes('antigravity-cli');
  const isMockTest = Boolean(process.env.AGY_BRIDGE_AGENTAPI_EXE);
  const isSameConversation = convId === process.env.ANTIGRAVITY_CONVERSATION_ID;
  const isSameLsPort = Boolean(
    liveWatcher && liveWatcher.lsPort && liveWatcher.lsPort === extractLsPort()
  );

  if (isCliSurface && !isMockTest && !isSameConversation && !isSameLsPort) {
    setMessageTargetConversation(message.id, convId);
    const isTargetGuiApp = resolvedPeer?.runtimeSurface === 'agy-app';
    return {
      pushed: false,
      deliveryMode: 'awaiting_target_window_hook',
      targetConversationId: convId,
      reason: isTargetGuiApp
        ? 'Target project is open in Antigravity GUI App without an active bridge_daemon sidecar yet. Message is queued and will auto-deliver on its next turn (or enable the agy-bridge/bridge_daemon sidecar in Antigravity App for instant live push).'
        : 'Target CLI window does not have an active self-watcher yet (either closed or opened before global hooks were installed). Message is queued and will auto-deliver when that window runs a turn or restarts (`agy -c`).',
    };
  }

  const claimed =
    message.status === 'pending'
      ? claimPendingMessageForPush(message.id, { conversationId: convId, pid: process.pid }) || message
      : message;

  const pushRes = pushToConversation({
    conversationId: convId,
    title: `[agy-bridge] ${claimed.title}`,
    content: formatMessagesForPrompt([claimed]),
  });

  if (pushRes.pushed) {
    const updatedMsg = markMessagePushed(claimed.id, { conversationId: convId });
    return {
      pushed: true,
      deliveryMode: 'native_push',
      targetConversationId: convId,
      message: updatedMsg,
      output: pushRes.output,
    };
  }

  revertClaimedMessageToPending(claimed.id);
  return {
    pushed: false,
    deliveryMode: 'offline_inbox',
    targetConversationId: convId,
    error: pushRes.error,
  };
}
