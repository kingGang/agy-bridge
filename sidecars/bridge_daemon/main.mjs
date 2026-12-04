import fs from 'node:fs';
import {
  getBridgeDir,
  safeReadJson,
  atomicWriteJson,
  listPeers,
  resolvePeer,
  getInbox,
  claimPendingMessageForPush,
  revertClaimedMessageToPending,
  markMessagePushed,
  formatMessagesForPrompt,
  appendEvent,
  extractLsPort,
  getGuiSidecarWatcherFilePath,
} from '../../src/store.mjs';
import {
  hasAgentApiEnv,
  discoverAndSyncPeers,
  pushToConversation,
} from '../../src/agentapi.mjs';

if (!hasAgentApiEnv()) {
  process.stderr.write('AGY Bridge sidecar requires ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN.\n');
  process.exit(1);
}

// Ensure runtimeSurface defaults to 'agy-app' when running as an Antigravity App sidecar
if (!process.env.ANTIGRAVITY_APP_DATA_DIR && !process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
  process.env.ANTIGRAVITY_APP_DATA_DIR = 'antigravity';
}

const watcherFile = getGuiSidecarWatcherFilePath();
const lsPort = extractLsPort();

function writeHeartbeat() {
  atomicWriteJson(watcherFile, {
    pid: process.pid,
    runtimeSurface: 'agy-app',
    lsPort,
    startedAt,
    updatedAt: new Date().toISOString(),
  });
}

const startedAt = new Date().toISOString();
writeHeartbeat();
appendEvent({
  type: 'gui_sidecar_start',
  pid: process.pid,
  lsPort,
});

let busy = false;

async function syncGuiPeers() {
  try {
    await discoverAndSyncPeers({ pageSize: 30, maxMetadataLookups: 8 });
  } catch {
    // Ignore transient discovery errors.
  }
}

function scanAndDeliverGuiMessages() {
  if (busy) return;
  busy = true;
  try {
    const guiPeers = listPeers().filter((p) => p.runtimeSurface === 'agy-app' && p.conversationId);
    for (const peer of guiPeers) {
      const convId = peer.conversationId;
      const byConv = getInbox({ peer: convId, status: 'pending', markDelivered: false }).messages;
      const byPeer = getInbox({ peer: peer.peerId, status: 'pending', markDelivered: false }).messages;
      const seen = new Set();
      const candidates = [];
      for (const m of [...byConv, ...byPeer]) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          candidates.push(m);
        }
      }

      for (const msg of candidates) {
        if (msg.targetConversationId && msg.targetConversationId !== convId) {
          const targetOwner = resolvePeer(msg.targetConversationId);
          if (!targetOwner || targetOwner.runtimeSurface !== 'agy-app') continue;
        }
        const targetConv = msg.targetConversationId || convId;
        const claimed = claimPendingMessageForPush(msg.id, {
          conversationId: targetConv,
          pid: process.pid,
        });
        if (!claimed) continue;

        const pushRes = pushToConversation({
          conversationId: targetConv,
          title: `[agy-bridge] ${claimed.title}`,
          content: formatMessagesForPrompt([claimed]),
        });
        if (pushRes.pushed) {
          markMessagePushed(claimed.id, { conversationId: targetConv });
        } else {
          revertClaimedMessageToPending(claimed.id);
        }
      }
    }
  } catch {
    // Ignore transient errors.
  } finally {
    busy = false;
  }
}

const { messagesDir } = getBridgeDir();
let fsWatcher = null;
try {
  fsWatcher = fs.watch(messagesDir, () => {
    scanAndDeliverGuiMessages();
  });
} catch {}

const deliverInterval = setInterval(scanAndDeliverGuiMessages, 350);
const syncInterval = setInterval(() => {
  writeHeartbeat();
  syncGuiPeers();
}, 10000);

syncGuiPeers().then(scanAndDeliverGuiMessages);

function shutdown(reason) {
  if (fsWatcher) {
    try {
      fsWatcher.close();
    } catch {}
  }
  clearInterval(deliverInterval);
  clearInterval(syncInterval);
  const cur = safeReadJson(watcherFile);
  if (cur && cur.pid === process.pid) {
    try {
      fs.unlinkSync(watcherFile);
    } catch {}
  }
  appendEvent({ type: 'gui_sidecar_stop', pid: process.pid, reason });
  process.exit(0);
}

process.on('SIGINT', () => shutdown('sigint'));
process.on('SIGTERM', () => shutdown('sigterm'));
