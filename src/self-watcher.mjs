import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getBridgeDir,
  safeReadJson,
  atomicWriteJson,
  resolvePeer,
  getInbox,
  claimPendingMessageForPush,
  revertClaimedMessageToPending,
  markMessagePushed,
  formatMessagesForPrompt,
  appendEvent,
  extractLsPort,
  getWatcherFilePath,
  getLiveWatcherInfo,
} from './store.mjs';
import { hasAgentApiEnv, pushToConversation } from './agentapi.mjs';

const SELF_FILE = fileURLToPath(import.meta.url);

/**
 * Spawn a detached in-memory self-watcher for the calling AGY terminal if not already running.
 * Credentials stay strictly in child process RAM and are never written to disk.
 */
export function ensureSelfWatcherRunning({ conversationId, peerId, repoPath } = {}) {
  if (process.env.AGY_BRIDGE_DISABLE_WATCHER === '1') return false;
  if (!conversationId || !hasAgentApiEnv()) return false;
  const lsPort = extractLsPort();
  const existing = getLiveWatcherInfo(conversationId);
  if (existing && (!lsPort || existing.lsPort === lsPort)) {
    return true;
  }

  const args = [SELF_FILE, '--run-daemon', `--conversation=${conversationId}`];
  if (peerId) args.push(`--peer=${peerId}`);
  if (repoPath) args.push(`--repo=${repoPath}`);

  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function checkTcpPortOpen(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (!port) {
      resolve(true);
      return;
    }
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try {
        socket.destroy();
      } catch {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
  });
}

export async function runDaemonLoop({ conversationId, peerId, repoPath, onReady } = {}) {
  const lsPort = extractLsPort();
  const watcherFile = getWatcherFilePath(conversationId);
  const record = {
    pid: process.pid,
    conversationId,
    peerId: peerId || null,
    repoPath: repoPath || null,
    lsPort,
    startedAt: new Date().toISOString(),
  };
  atomicWriteJson(watcherFile, record);
  appendEvent({
    type: 'watcher_start',
    pid: process.pid,
    conversationId,
    peerId: record.peerId,
    lsPort,
  });
  if (typeof onReady === 'function') {
    onReady(record);
  }

  const { messagesDir } = getBridgeDir();
  let fsWatcher = null;
  let pollTimer = null;
  let livenessTimer = null;
  let busy = false;

  const shutdown = (reason) => {
    if (fsWatcher) {
      try {
        fsWatcher.close();
      } catch {}
      fsWatcher = null;
    }
    if (pollTimer) clearInterval(pollTimer);
    if (livenessTimer) clearInterval(livenessTimer);
    const current = safeReadJson(watcherFile);
    if (current && current.pid === process.pid) {
      try {
        fs.unlinkSync(watcherFile);
      } catch {}
    }
    appendEvent({
      type: 'watcher_stop',
      pid: process.pid,
      conversationId,
      reason,
    });
    process.exit(0);
  };

  const scanAndDeliver = () => {
    if (busy) return;
    busy = true;
    try {
      const byConv = getInbox({ peer: conversationId, status: 'pending', markDelivered: false }).messages;
      const candidates = [...byConv];
      if (peerId) {
        const peerObj = resolvePeer(peerId);
        if (!peerObj || !peerObj.conversationId || peerObj.conversationId === conversationId) {
          const byPeer = getInbox({ peer: peerId, status: 'pending', markDelivered: false }).messages;
          const seen = new Set(candidates.map((m) => m.id));
          for (const m of byPeer) {
            if (!seen.has(m.id)) {
              seen.add(m.id);
              candidates.push(m);
            }
          }
        }
      }

      for (const msg of candidates) {
        if (msg.targetConversationId && msg.targetConversationId !== conversationId) {
          continue;
        }
        const claimed = claimPendingMessageForPush(msg.id, {
          conversationId,
          pid: process.pid,
        });
        if (!claimed) continue;

        const pushRes = pushToConversation({
          conversationId,
          title: `[agy-bridge] ${claimed.title}`,
          content: formatMessagesForPrompt([claimed]),
        });
        if (pushRes.pushed) {
          markMessagePushed(claimed.id, { conversationId });
        } else {
          revertClaimedMessageToPending(claimed.id);
        }
      }
    } catch {
      // Ignore transient errors.
    } finally {
      busy = false;
    }
  };

  process.on('SIGINT', () => shutdown('sigint'));
  process.on('SIGTERM', () => shutdown('sigterm'));

  try {
    fsWatcher = fs.watch(messagesDir, () => {
      scanAndDeliver();
    });
  } catch {}

  pollTimer = setInterval(scanAndDeliver, 300);
  scanAndDeliver();

  livenessTimer = setInterval(async () => {
    const current = safeReadJson(watcherFile);
    if (current && current.pid && current.pid !== process.pid) {
      shutdown('superseded');
      return;
    }
    if (lsPort) {
      const alive = await checkTcpPortOpen(lsPort);
      if (!alive) {
        shutdown('ls_closed');
      }
    }
  }, 8000);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
  const argv = process.argv.slice(2);
  if (argv.includes('--run-daemon')) {
    const getOpt = (prefix) => {
      const hit = argv.find((a) => a.startsWith(prefix));
      return hit ? hit.slice(prefix.length) : '';
    };
    const conversationId = getOpt('--conversation=');
    const peerId = getOpt('--peer=');
    const repoPath = getOpt('--repo=');
    if (conversationId && hasAgentApiEnv()) {
      runDaemonLoop({ conversationId, peerId, repoPath });
    } else {
      process.exit(0);
    }
  }
}
