import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

/**
 * Resolve the portable path to src/cli.mjs relative to this module.
 */
export function getCliPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.mjs').replace(/\\/g, '/');
}

/**
 * Build a shell-safe `node <cli.mjs> <subcommand>` command string.
 */
export function formatCliCommand(subcommand) {
  const cliPath = getCliPath();
  const quoted = cliPath.includes(' ') ? `"${cliPath}"` : cliPath;
  return `node ${quoted} ${subcommand}`.trim();
}

/**
 * Resolve and ensure the local AGY Bridge data directories exist.
 */
export function getBridgeDir() {
  const root = process.env.AGY_BRIDGE_DIR
    ? path.resolve(process.env.AGY_BRIDGE_DIR)
    : path.join(os.homedir(), '.agy-bridge');
  const peersDir = path.join(root, 'peers');
  const messagesDir = path.join(root, 'messages');
  const watchersDir = path.join(root, 'watchers');
  const eventsPath = path.join(root, 'events.log');
  fs.mkdirSync(peersDir, { recursive: true });
  fs.mkdirSync(messagesDir, { recursive: true });
  fs.mkdirSync(watchersDir, { recursive: true });
  return { root, peersDir, messagesDir, watchersDir, eventsPath };
}

export function getWatchersDir() {
  return getBridgeDir().watchersDir;
}

export function extractLsPort(lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS) {
  if (!lsAddress || typeof lsAddress !== 'string') return null;
  const idx = lsAddress.lastIndexOf(':');
  if (idx === -1) return null;
  const p = Number(lsAddress.slice(idx + 1));
  return Number.isInteger(p) && p > 0 ? p : null;
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export function getWatcherFilePath(conversationId) {
  return path.join(getWatchersDir(), `${slugify(conversationId)}.json`);
}

export function getGuiSidecarWatcherFilePath() {
  const { watchersDir } = getBridgeDir();
  return path.join(watchersDir, '_agy_app_sidecar.json');
}

export function getGuiSidecarWatcherInfo() {
  const filePath = getGuiSidecarWatcherFilePath();
  const info = safeReadJson(filePath);
  if (!info || !info.pid) return null;
  if (!isPidAlive(info.pid)) {
    try {
      fs.unlinkSync(filePath);
    } catch {}
    return null;
  }
  return info;
}

export function getLiveWatcherInfo(conversationId) {
  if (!conversationId) return null;
  const filePath = getWatcherFilePath(conversationId);
  const info = safeReadJson(filePath);
  if (info && info.pid) {
    if (isPidAlive(info.pid)) {
      return info;
    }
    try {
      fs.unlinkSync(filePath);
    } catch {}
  }
  const guiWatcher = getGuiSidecarWatcherInfo();
  if (guiWatcher) {
    const peer = resolvePeer(conversationId);
    if (peer && peer.runtimeSurface === 'agy-app') {
      return guiWatcher;
    }
  }
  return null;
}

export function hasLiveSelfWatcher(conversationId) {
  return Boolean(getLiveWatcherInfo(conversationId));
}

/**
 * Normalize an identifier into a safe lowercase filename slug.
 * Falls back to a short SHA-1 hash when no ASCII characters remain.
 */
export function slugify(str) {
  const raw = String(str ?? '').trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug) return slug;
  const hash = crypto.createHash('sha1').update(raw || 'empty').digest('hex').slice(0, 10);
  return `p_${hash}`;
}

function busyWaitMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Intentional short sync wait for Windows file lock release during atomic rename.
  }
}

/**
 * Atomically write JSON data to disk using a temp file and Windows-safe rename retries.
 */
export function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    const maxRetries = 5;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
        if (!retryable || attempt === maxRetries) {
          throw err;
        }
        busyWaitMs(20);
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

/**
 * Safely read and parse a JSON file, returning null if missing or unreadable.
 */
export function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Best-effort append an NDJSON event line to events.log.
 */
export function appendEvent(eventObj) {
  try {
    const { eventsPath } = getBridgeDir();
    const line = JSON.stringify({ ts: new Date().toISOString(), ...eventObj }) + '\n';
    fs.appendFileSync(eventsPath, line, 'utf8');
  } catch {
    // Audit logging is best-effort and must not fail operations.
  }
}

function normalizePathKey(p) {
  if (!p) return '';
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Load optional per-repo configuration from <repoPath>/.agy-bridge.json.
 */
export function loadRepoConfig(repoPath) {
  if (!repoPath) return {};
  const cfgPath = path.join(path.resolve(String(repoPath)), '.agy-bridge.json');
  const parsed = safeReadJson(cfgPath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return {
    peerId: typeof parsed.peerId === 'string' && parsed.peerId.trim() ? parsed.peerId.trim() : undefined,
    role: typeof parsed.role === 'string' && parsed.role.trim() ? parsed.role.trim() : undefined,
    aliases: Array.isArray(parsed.aliases) ? parsed.aliases.filter((a) => typeof a === 'string' && a.trim()) : undefined,
    summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim() : undefined,
  };
}

function readAllPeersRaw() {
  const { peersDir } = getBridgeDir();
  let entries = [];
  try {
    entries = fs.readdirSync(peersDir);
  } catch {
    return [];
  }
  const peers = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const data = safeReadJson(path.join(peersDir, name));
    if (data && data.peerId) {
      peers.push(data);
    }
  }
  return peers;
}

function readAllMessagesWithFiles() {
  const { messagesDir } = getBridgeDir();
  let entries = [];
  try {
    entries = fs.readdirSync(messagesDir);
  } catch {
    return [];
  }
  const jsonFiles = entries.filter((name) => name.endsWith('.json')).sort();
  const items = [];
  for (const name of jsonFiles) {
    const filePath = path.join(messagesDir, name);
    const data = safeReadJson(filePath);
    if (data && data.id) {
      items.push({ fileName: name, filePath, data });
    }
  }
  return items;
}

function dedupeAliases(candidates) {
  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Parse ISO / RFC3339 / RFC3339Nano timestamps safely into epoch milliseconds.
 */
export function parseTimestampMs(ts) {
  if (!ts) return 0;
  const normalized = String(ts).trim().replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function mergeKnownConversations(existingList, incoming) {
  const map = new Map();
  if (Array.isArray(existingList)) {
    for (const item of existingList) {
      if (item && item.conversationId) {
        map.set(item.conversationId, item);
      }
    }
  }
  if (incoming && incoming.conversationId) {
    const prev = map.get(incoming.conversationId) || {};
    map.set(incoming.conversationId, {
      conversationId: incoming.conversationId,
      title: incoming.title ?? prev.title ?? null,
      runState: incoming.runState ?? prev.runState ?? null,
      updatedAt: incoming.updatedAt ?? prev.updatedAt ?? null,
    });
  }
  return [...map.values()]
    .sort((a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt))
    .slice(0, 5);
}

function pickBestCandidate(candidates) {
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  return [...candidates].sort((a, b) => {
    if (Boolean(a.watching) !== Boolean(b.watching)) {
      return a.watching ? -1 : 1;
    }
    const actA = a.conversationUpdatedAt || a.lastActivityAt || a.lastSeenAt || '';
    const actB = b.conversationUpdatedAt || b.lastActivityAt || b.lastSeenAt || '';
    return parseTimestampMs(actB) - parseTimestampMs(actA);
  })[0];
}

/**
 * Resolve a peer identifier by peerId, conversationId, repoPath, repoName, alias, or role.
 */
export function resolvePeer(identifier, peers = null) {
  if (!identifier) return null;
  const query = String(identifier).trim();
  if (!query) return null;

  const list = peers ?? readAllPeersRaw();
  if (!list.length) return null;

  const qLower = query.toLowerCase();
  const qSlug = slugify(query);

  // 1. Exact peerId or slugified peerId
  const byId = list.filter(
    (p) => String(p.peerId).toLowerCase() === qLower || slugify(p.peerId) === qSlug
  );
  if (byId.length) return pickBestCandidate(byId);

  // 2. Exact conversationId, sessionId, or knownConversations
  const byConv = list.filter(
    (p) =>
      (p.conversationId && String(p.conversationId).toLowerCase() === qLower) ||
      (p.sessionId && String(p.sessionId).toLowerCase() === qLower) ||
      (Array.isArray(p.knownConversations) &&
        p.knownConversations.some((c) => c?.conversationId && String(c.conversationId).toLowerCase() === qLower))
  );
  if (byConv.length) return pickBestCandidate(byConv);

  // 3. Normalized repoPath
  if (query.includes('/') || query.includes('\\') || /^[a-zA-Z]:/.test(query)) {
    const qPath = normalizePathKey(query);
    const byPath = list.filter((p) => p.repoPath && normalizePathKey(p.repoPath) === qPath);
    if (byPath.length) return pickBestCandidate(byPath);
  }

  // 4. repoName
  const byRepoName = list.filter((p) => p.repoName && String(p.repoName).toLowerCase() === qLower);
  if (byRepoName.length) return pickBestCandidate(byRepoName);

  // 5. Aliases
  const byAlias = list.filter(
    (p) =>
      Array.isArray(p.aliases) &&
      p.aliases.some((a) => String(a).toLowerCase() === qLower || slugify(a) === qSlug)
  );
  if (byAlias.length) return pickBestCandidate(byAlias);

  // 6. Role
  const byRole = list.filter((p) => p.role && String(p.role).toLowerCase() === qLower);
  if (byRole.length) return pickBestCandidate(byRole);

  return null;
}

/**
 * Register or update a workspace/session peer without losing existing custom metadata.
 */
export function registerPeer({
  peerId,
  role,
  agentType,
  runtimeSurface,
  repoPath,
  repoName,
  conversationId,
  sessionId,
  aliases,
  summary,
  watching,
  runState,
  conversationUpdatedAt,
  conversationCreatedAt,
  pinConversation = false,
  updateExistingConversationOnlyIfNewer = false,
  keepExistingConversation = false,
} = {}) {
  const { peersDir } = getBridgeDir();
  const allPeers = readAllPeersRaw();
  const cleanRepoPath = repoPath ? path.resolve(String(repoPath)) : undefined;
  const repoCfg = loadRepoConfig(cleanRepoPath);
  const effectiveConvOrSession = conversationId || sessionId || undefined;

  let existing = null;
  if (peerId) {
    existing = resolvePeer(peerId, allPeers);
  }
  if (!existing && cleanRepoPath) {
    const targetPathKey = normalizePathKey(cleanRepoPath);
    const samePathPeers = allPeers.filter((p) => p.repoPath && normalizePathKey(p.repoPath) === targetPathKey);
    existing = pickBestCandidate(samePathPeers);
  }
  if (!existing && effectiveConvOrSession) {
    existing =
      allPeers.find(
        (p) =>
          p.conversationId === effectiveConvOrSession ||
          p.sessionId === effectiveConvOrSession ||
          (Array.isArray(p.knownConversations) &&
            p.knownConversations.some((c) => c?.conversationId === effectiveConvOrSession))
      ) || null;
  }

  const derivedRepoName =
    repoName || (cleanRepoPath ? path.basename(cleanRepoPath) : existing?.repoName || undefined);
  const resolvedPeerId =
    (typeof peerId === 'string' && peerId.trim()) ||
    existing?.peerId ||
    repoCfg.peerId ||
    derivedRepoName ||
    (effectiveConvOrSession ? `conv_${String(effectiveConvOrSession).slice(0, 8)}` : 'default');

  const safeId = slugify(resolvedPeerId);
  const peerFilePath = path.join(peersDir, `${safeId}.json`);
  const fileExisting = existing || safeReadJson(peerFilePath);

  const now = new Date().toISOString();
  const existingUpdatedAt = fileExisting?.conversationUpdatedAt || null;
  const incomingUpdatedAt = conversationUpdatedAt || null;

  let shouldUpdateConv = true;
  if (keepExistingConversation && fileExisting?.conversationId) {
    shouldUpdateConv = false;
  } else if (
    !pinConversation &&
    fileExisting?.conversationId &&
    conversationId &&
    conversationId !== fileExisting.conversationId &&
    hasLiveSelfWatcher(fileExisting.conversationId) &&
    !hasLiveSelfWatcher(conversationId)
  ) {
    // Never let an un-watched idle conversation overwrite a currently open window with a live self-watcher.
    shouldUpdateConv = false;
  } else if (
    !pinConversation &&
    fileExisting?.pinnedConversationId &&
    conversationId &&
    conversationId !== fileExisting.pinnedConversationId
  ) {
    const pinnedAtMs = parseTimestampMs(fileExisting.pinnedAt);
    const createdMs = parseTimestampMs(conversationCreatedAt);
    // Keep pinned conversation unless a brand-new conversation was created after the pin.
    if (!createdMs || createdMs <= pinnedAtMs) {
      shouldUpdateConv = false;
    }
  } else if (
    updateExistingConversationOnlyIfNewer &&
    fileExisting?.conversationId &&
    existingUpdatedAt &&
    incomingUpdatedAt &&
    parseTimestampMs(incomingUpdatedAt) < parseTimestampMs(existingUpdatedAt)
  ) {
    shouldUpdateConv = false;
  }

  const mergedRole = role ?? fileExisting?.role ?? repoCfg.role ?? null;
  const mergedAgentType = agentType ?? fileExisting?.agentType ?? 'unknown';
  const mergedRuntimeSurface = runtimeSurface ?? fileExisting?.runtimeSurface ?? null;
  const mergedRepoPath = cleanRepoPath ?? fileExisting?.repoPath ?? null;
  const mergedRepoName = derivedRepoName ?? fileExisting?.repoName ?? null;
  const mergedConversationId = shouldUpdateConv
    ? conversationId ?? fileExisting?.conversationId ?? null
    : fileExisting?.conversationId ?? conversationId ?? null;
  const mergedSessionId = shouldUpdateConv
    ? sessionId ?? conversationId ?? fileExisting?.sessionId ?? fileExisting?.conversationId ?? null
    : fileExisting?.sessionId ?? sessionId ?? null;
  const mergedConversationUpdatedAt = shouldUpdateConv
    ? incomingUpdatedAt || (effectiveConvOrSession ? now : existingUpdatedAt)
    : existingUpdatedAt;
  const mergedSummary = shouldUpdateConv
    ? summary ?? fileExisting?.summary ?? repoCfg.summary ?? null
    : fileExisting?.summary ?? summary ?? repoCfg.summary ?? null;
  const mergedRunState = shouldUpdateConv
    ? runState ?? fileExisting?.runState ?? null
    : fileExisting?.runState ?? runState ?? null;
  const mergedWatching = watching !== undefined ? Boolean(watching) : Boolean(fileExisting?.watching ?? false);

  const mergedKnownConversations = mergeKnownConversations(
    fileExisting?.knownConversations,
    effectiveConvOrSession
      ? {
          conversationId: effectiveConvOrSession,
          title: summary ?? null,
          runState: runState ?? null,
          updatedAt: incomingUpdatedAt || now,
        }
      : null
  );

  const mergedAliases = dedupeAliases([
    ...(Array.isArray(fileExisting?.aliases) ? fileExisting.aliases : []),
    ...(Array.isArray(repoCfg.aliases) ? repoCfg.aliases : []),
    ...(Array.isArray(aliases) ? aliases : []),
    resolvedPeerId,
    safeId,
    mergedRepoName,
    mergedRole,
  ]);

  const lastActivityAt =
    mergedConversationUpdatedAt && parseTimestampMs(mergedConversationUpdatedAt) > parseTimestampMs(now)
      ? mergedConversationUpdatedAt
      : mergedConversationUpdatedAt || fileExisting?.lastActivityAt || now;

  const mergedPinnedConversationId = pinConversation
    ? conversationId || fileExisting?.pinnedConversationId || null
    : shouldUpdateConv && conversationId && fileExisting?.pinnedConversationId && conversationId !== fileExisting.pinnedConversationId
      ? null
      : fileExisting?.pinnedConversationId || null;
  const mergedPinnedAt = pinConversation
    ? now
    : mergedPinnedConversationId
      ? fileExisting?.pinnedAt || now
      : null;

  const peerObj = {
    peerId: resolvedPeerId,
    safeId,
    role: mergedRole,
    agentType: mergedAgentType,
    runtimeSurface: mergedRuntimeSurface,
    repoPath: mergedRepoPath,
    repoName: mergedRepoName,
    conversationId: mergedConversationId,
    sessionId: mergedSessionId,
    pinnedConversationId: mergedPinnedConversationId,
    pinnedAt: mergedPinnedAt,
    conversationUpdatedAt: mergedConversationUpdatedAt,
    runState: mergedRunState,
    knownConversations: mergedKnownConversations,
    aliases: mergedAliases,
    summary: mergedSummary,
    watching: mergedWatching,
    createdAt: fileExisting?.createdAt || now,
    lastActivityAt,
    lastSeenAt: now,
  };

  atomicWriteJson(peerFilePath, peerObj);
  appendEvent({
    type: 'peer_register',
    peerId: peerObj.peerId,
    role: peerObj.role,
    agentType: peerObj.agentType,
    repoPath: peerObj.repoPath,
    conversationId: peerObj.conversationId,
    sessionId: peerObj.sessionId,
    watching: peerObj.watching,
  });

  return peerObj;
}

/**
 * Determine whether a message belongs to the given peer object or identifier.
 */
export function messageMatchesPeer(msg, peerOrIdentifier, allPeers = null) {
  if (!msg) return false;
  const peers = allPeers ?? readAllPeersRaw();

  let peerObj = null;
  let rawIdentifier = null;
  if (typeof peerOrIdentifier === 'string') {
    rawIdentifier = peerOrIdentifier.trim();
    peerObj = resolvePeer(rawIdentifier, peers);
  } else if (peerOrIdentifier && typeof peerOrIdentifier === 'object') {
    peerObj = peerOrIdentifier;
    rawIdentifier = peerObj.peerId;
  }

  // If the message was already resolved to a specific peerId, only match that peer.
  if (msg.toResolvedPeerId) {
    if (peerObj) {
      return (
        String(msg.toResolvedPeerId).toLowerCase() === String(peerObj.peerId).toLowerCase() ||
        slugify(msg.toResolvedPeerId) === slugify(peerObj.peerId)
      );
    }
    if (rawIdentifier) {
      return (
        String(msg.toResolvedPeerId).toLowerCase() === rawIdentifier.toLowerCase() ||
        slugify(msg.toResolvedPeerId) === slugify(rawIdentifier)
      );
    }
  }

  const keys = new Set();
  const addKey = (val) => {
    if (!val || typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed) return;
    keys.add(trimmed.toLowerCase());
    keys.add(slugify(trimmed));
  };

  if (peerObj) {
    addKey(peerObj.peerId);
    addKey(peerObj.safeId);
    addKey(peerObj.conversationId);
    addKey(peerObj.sessionId);
    addKey(peerObj.repoName);
    addKey(peerObj.role);
    if (Array.isArray(peerObj.knownConversations)) {
      for (const kc of peerObj.knownConversations) addKey(kc?.conversationId);
    }
    if (Array.isArray(peerObj.aliases)) {
      for (const a of peerObj.aliases) addKey(a);
    }
  }
  if (rawIdentifier) {
    addKey(rawIdentifier);
  }

  const msgToLower = String(msg.to || '').trim().toLowerCase();
  const msgToKey = String(msg.toKey || slugify(msg.to || '')).trim().toLowerCase();
  return keys.has(msgToLower) || keys.has(msgToKey);
}

/**
 * List all registered peers along with pending, delivered, and pushed message counts.
 */
export function listPeers() {
  const peers = readAllPeersRaw();
  const messages = readAllMessagesWithFiles().map((m) => m.data);

  const enriched = peers.map((peer) => {
    let pendingCount = 0;
    let deliveredCount = 0;
    let pushedCount = 0;
    for (const msg of messages) {
      if (!messageMatchesPeer(msg, peer, peers)) continue;
      if (msg.status === 'pending') pendingCount++;
      else if (msg.status === 'delivered') deliveredCount++;
      else if (msg.status === 'pushed') pushedCount++;
    }
    return {
      ...peer,
      watcherAlive: Boolean(peer.conversationId && hasLiveSelfWatcher(peer.conversationId)),
      pendingCount,
      deliveredCount,
      pushedCount,
    };
  });

  enriched.sort((a, b) => {
    const actA = a.conversationUpdatedAt || a.lastSeenAt || '';
    const actB = b.conversationUpdatedAt || b.lastSeenAt || '';
    return parseTimestampMs(actB) - parseTimestampMs(actA);
  });
  return enriched;
}

function resolveSenderInfo(from) {
  const peers = readAllPeersRaw();
  if (from && typeof from === 'object') {
    const matched = from.peerId ? resolvePeer(from.peerId, peers) : null;
    return {
      peerId: from.peerId || matched?.peerId || 'unknown',
      role: from.role ?? matched?.role ?? null,
      agentType: from.agentType ?? matched?.agentType ?? null,
      repoPath: from.repoPath ?? matched?.repoPath ?? null,
      conversationId:
        from.conversationId ?? matched?.conversationId ?? process.env.ANTIGRAVITY_CONVERSATION_ID ?? null,
      sessionId: from.sessionId ?? matched?.sessionId ?? null,
    };
  }
  if (typeof from === 'string' && from.trim()) {
    const matched = resolvePeer(from.trim(), peers);
    if (matched) {
      return {
        peerId: matched.peerId,
        role: matched.role ?? null,
        agentType: matched.agentType ?? null,
        repoPath: matched.repoPath ?? null,
        conversationId: matched.conversationId ?? process.env.ANTIGRAVITY_CONVERSATION_ID ?? null,
        sessionId: matched.sessionId ?? null,
      };
    }
    return {
      peerId: from.trim(),
      role: null,
      agentType: null,
      repoPath: null,
      conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID ?? null,
      sessionId: null,
    };
  }

  const envConv = process.env.ANTIGRAVITY_CONVERSATION_ID;
  if (envConv) {
    const byConv = resolvePeer(envConv, peers);
    if (byConv) {
      return {
        peerId: byConv.peerId,
        role: byConv.role ?? null,
        agentType: byConv.agentType ?? null,
        repoPath: byConv.repoPath ?? null,
        conversationId: envConv,
        sessionId: byConv.sessionId ?? envConv,
      };
    }
  }

  const byCwd = resolvePeer(process.cwd(), peers);
  if (byCwd) {
    return {
      peerId: byCwd.peerId,
      role: byCwd.role ?? null,
      agentType: byCwd.agentType ?? null,
      repoPath: byCwd.repoPath ?? null,
      conversationId: envConv ?? byCwd.conversationId ?? null,
      sessionId: byCwd.sessionId ?? null,
    };
  }

  return {
    peerId: envConv ? `conv_${envConv.slice(0, 8)}` : 'unknown',
    role: null,
    agentType: null,
    repoPath: null,
    conversationId: envConv ?? null,
    sessionId: null,
  };
}

function formatMsgIdTimestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '_' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

/**
 * Send a structured message to another AGY peer (works both online and offline).
 */
export function sendMessage({
  from,
  to,
  title,
  body,
  kind = 'change_request',
  priority = 'normal',
  changes = [],
  threadId = null,
  inReplyTo = null,
} = {}) {
  if (!to || !String(to).trim()) {
    throw new Error('Target peer ("to") is required.');
  }
  if (!title || !String(title).trim()) {
    throw new Error('Message "title" is required.');
  }
  if (body === undefined || body === null || !String(body).trim()) {
    throw new Error('Message "body" is required.');
  }

  const { messagesDir } = getBridgeDir();
  const peers = readAllPeersRaw();
  const targetPeer = resolvePeer(to, peers);
  const sender = resolveSenderInfo(from);

  const now = new Date();
  const id = `msg_${formatMsgIdTimestamp(now)}_${crypto.randomBytes(3).toString('hex')}`;
  const fileName = `${now.getTime()}_${id}.json`;
  const filePath = path.join(messagesDir, fileName);

  const message = {
    id,
    threadId: threadId || id,
    inReplyTo: inReplyTo || null,
    kind: kind || 'change_request',
    priority: priority || 'normal',
    status: 'pending',
    from: sender,
    to: String(to).trim(),
    toKey: slugify(to),
    toResolvedPeerId: targetPeer ? targetPeer.peerId : null,
    targetConversationId: targetPeer?.conversationId || null,
    title: String(title).trim(),
    body: String(body).trim(),
    changes: Array.isArray(changes) ? changes : [],
    filesChanged: [],
    createdAt: now.toISOString(),
    pushedAt: null,
    pushedToConversationId: null,
    deliveredAt: null,
    ackedAt: null,
    repliedAt: null,
    ackNote: null,
  };

  atomicWriteJson(filePath, message);
  appendEvent({
    type: 'message_send',
    id: message.id,
    from: sender.peerId,
    to: message.to,
    toResolvedPeerId: message.toResolvedPeerId,
    kind: message.kind,
    title: message.title,
  });

  return {
    message,
    targetPeer,
    targetOnline: Boolean(targetPeer),
    targetWatching: Boolean(targetPeer?.watching),
  };
}

/**
 * Retrieve a single message by ID, or null if not found.
 */
export function getMessageById(messageId) {
  if (!messageId) return null;
  const target = readAllMessagesWithFiles().find((item) => item.data.id === String(messageId).trim());
  return target ? target.data : null;
}

/**
 * Set or update targetConversationId on a pending message so the matching self-watcher wakes up.
 */
export function setMessageTargetConversation(messageId, conversationId) {
  const allItems = readAllMessagesWithFiles();
  const target = allItems.find((item) => item.data.id === String(messageId).trim());
  if (!target) return null;
  const updated = {
    ...target.data,
    targetConversationId: conversationId || null,
  };
  atomicWriteJson(target.filePath, updated);
  return updated;
}

/**
 * Atomically claim a pending message ('pending' -> 'pushing') before invoking send-message.
 */
export function claimPendingMessageForPush(messageId, { conversationId, pid } = {}) {
  const allItems = readAllMessagesWithFiles();
  const target = allItems.find((item) => item.data.id === String(messageId).trim());
  if (!target || target.data.status !== 'pending') {
    return null;
  }
  const updated = {
    ...target.data,
    status: 'pushing',
    claimingPid: pid || process.pid,
    claimingConversationId: conversationId || null,
    claimedAt: new Date().toISOString(),
  };
  atomicWriteJson(target.filePath, updated);
  return updated;
}

/**
 * Revert a 'pushing' message back to 'pending' if pushToConversation failed.
 */
export function revertClaimedMessageToPending(messageId) {
  const allItems = readAllMessagesWithFiles();
  const target = allItems.find((item) => item.data.id === String(messageId).trim());
  if (!target || target.data.status !== 'pushing') {
    return null;
  }
  const updated = {
    ...target.data,
    status: 'pending',
    claimingPid: null,
    claimingConversationId: null,
    claimedAt: null,
  };
  atomicWriteJson(target.filePath, updated);
  return updated;
}

/**
 * Mark a message as natively pushed to a target AGY conversation so hooks will not double-inject it.
 */
export function markMessagePushed(messageId, { conversationId } = {}) {
  const allItems = readAllMessagesWithFiles();
  const target = allItems.find((item) => item.data.id === String(messageId).trim());
  if (!target) {
    throw new Error(`Message not found: ${messageId}`);
  }
  const now = new Date().toISOString();
  const peers = readAllPeersRaw();
  const resolvedTarget = conversationId ? resolvePeer(conversationId, peers) : null;

  const updated = {
    ...target.data,
    status: 'pushed',
    pushedAt: now,
    deliveredAt: target.data.deliveredAt || now,
    pushedToConversationId: conversationId || target.data.pushedToConversationId || null,
    toResolvedPeerId: target.data.toResolvedPeerId || resolvedTarget?.peerId || null,
  };
  atomicWriteJson(target.filePath, updated);
  appendEvent({
    type: 'message_pushed',
    id: updated.id,
    conversationId: updated.pushedToConversationId,
  });
  return updated;
}

/**
 * Retrieve inbox messages for a peer, optionally marking pending messages as delivered.
 */
export function getInbox({ peer, status = 'pending', markDelivered = false, limit = 50 } = {}) {
  if (!peer || !String(peer).trim()) {
    throw new Error('Parameter "peer" is required.');
  }
  const peers = readAllPeersRaw();
  const resolved = resolvePeer(peer, peers);
  const allItems = readAllMessagesWithFiles();
  const now = new Date().toISOString();

  const matched = [];
  for (const item of allItems) {
    if (!messageMatchesPeer(item.data, resolved || String(peer), peers)) {
      continue;
    }
    if (status && status !== 'all' && item.data.status !== status) {
      continue;
    }
    matched.push(item);
    if (matched.length >= limit) break;
  }

  const resultMessages = [];
  for (const item of matched) {
    if (markDelivered && item.data.status === 'pending') {
      const updated = {
        ...item.data,
        status: 'delivered',
        deliveredAt: item.data.deliveredAt || now,
        toResolvedPeerId: item.data.toResolvedPeerId || resolved?.peerId || null,
      };
      atomicWriteJson(item.filePath, updated);
      appendEvent({
        type: 'message_delivered',
        id: updated.id,
        peer: resolved?.peerId || String(peer),
      });
      resultMessages.push(updated);
    } else {
      resultMessages.push(item.data);
    }
  }

  return {
    peer: resolved || String(peer),
    messages: resultMessages,
  };
}

/**
 * Acknowledge / complete a message and automatically send a reply back to the sender.
 */
export function replyMessage({
  messageId,
  status = 'done',
  reply,
  filesChanged = [],
  from,
} = {}) {
  if (!messageId || !String(messageId).trim()) {
    throw new Error('Parameter "messageId" is required.');
  }
  if (!reply || !String(reply).trim()) {
    throw new Error('Parameter "reply" is required.');
  }
  if (status !== 'done' && status !== 'rejected') {
    throw new Error('Parameter "status" must be "done" or "rejected".');
  }

  const allItems = readAllMessagesWithFiles();
  const target = allItems.find((item) => item.data.id === String(messageId).trim());
  if (!target) {
    throw new Error(`Message not found: ${messageId}`);
  }

  const now = new Date().toISOString();
  const normalizedFiles = Array.isArray(filesChanged) ? filesChanged : [];
  const updatedOrig = {
    ...target.data,
    status,
    deliveredAt: target.data.deliveredAt || now,
    ackedAt: now,
    repliedAt: now,
    ackNote: String(reply).trim(),
    filesChanged: normalizedFiles,
  };
  atomicWriteJson(target.filePath, updatedOrig);

  appendEvent({
    type: 'message_reply',
    id: updatedOrig.id,
    status,
    filesChanged: normalizedFiles,
  });

  let createdReply = null;
  const origSenderTarget = updatedOrig.from?.conversationId || updatedOrig.from?.peerId;
  if (origSenderTarget && origSenderTarget !== 'unknown') {
    const replyFrom = from || updatedOrig.toResolvedPeerId || updatedOrig.to;
    const replyTitle = updatedOrig.title.startsWith('Re: ')
      ? updatedOrig.title
      : `Re: ${updatedOrig.title}`;
    const replyChanges = normalizedFiles.map((f) =>
      typeof f === 'string' ? { file: f, action: 'modified' } : f
    );
    const sent = sendMessage({
      from: replyFrom,
      to: updatedOrig.from?.peerId && updatedOrig.from.peerId !== 'unknown'
        ? updatedOrig.from.peerId
        : origSenderTarget,
      title: replyTitle,
      body: String(reply).trim(),
      kind: 'reply',
      priority: updatedOrig.priority || 'normal',
      changes: replyChanges,
      threadId: updatedOrig.threadId || updatedOrig.id,
      inReplyTo: updatedOrig.id,
    });
    createdReply = sent.message;
  }

  return {
    original: updatedOrig,
    replyMessage: createdReply,
  };
}

/**
 * Query status of a message and its thread, or list recent messages.
 */
export function getMessageStatus({ messageId, threadId, limit = 20 } = {}) {
  const messages = readAllMessagesWithFiles().map((item) => item.data);

  if (messageId) {
    const cleanId = String(messageId).trim();
    const target = messages.find((m) => m.id === cleanId);
    if (!target) {
      throw new Error(`Message not found: ${messageId}`);
    }
    const tid = target.threadId || target.id;
    const thread = messages.filter(
      (m) => m.id === cleanId || m.threadId === tid || m.inReplyTo === cleanId
    );
    return { message: target, thread };
  }

  if (threadId) {
    const cleanTid = String(threadId).trim();
    const thread = messages.filter((m) => m.threadId === cleanTid || m.id === cleanTid);
    return { threadId: cleanTid, messages: thread };
  }

  const recent = [...messages].reverse().slice(0, limit);
  return { total: messages.length, messages: recent };
}

/**
 * Update a peer's real-time watching flag.
 */
export function setPeerWatching(peerIdentifier, watching) {
  const peers = readAllPeersRaw();
  const existing = resolvePeer(peerIdentifier, peers);
  if (!existing) {
    return registerPeer({ peerId: String(peerIdentifier), watching: Boolean(watching) });
  }
  const { peersDir } = getBridgeDir();
  const safeId = existing.safeId || slugify(existing.peerId);
  const peerFilePath = path.join(peersDir, `${safeId}.json`);
  const updated = {
    ...existing,
    watching: Boolean(watching),
    lastSeenAt: new Date().toISOString(),
  };
  atomicWriteJson(peerFilePath, updated);
  return updated;
}

/**
 * Clean completed/rejected messages or all messages from the queue.
 */
export function clearMessages({ all = false } = {}) {
  const allItems = readAllMessagesWithFiles();
  let removedCount = 0;
  for (const item of allItems) {
    if (all || item.data.status === 'done' || item.data.status === 'rejected') {
      try {
        fs.unlinkSync(item.filePath);
        removedCount++;
      } catch {
        // Ignore missing/locked files.
      }
    }
  }
  appendEvent({ type: 'messages_cleared', all: Boolean(all), removedCount });
  return { removedCount };
}

/**
 * Format messages into concise Chinese markdown for native push, hook injection, and CLI output.
 */
export function formatMessagesForPrompt(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const blocks = messages.map((m, idx) => {
    const fromParts = [`\`${m.from?.peerId || 'unknown'}\``];
    if (m.from?.repoPath) fromParts.push(`仓库: \`${m.from.repoPath}\``);
    if (m.from?.conversationId) fromParts.push(`会话: \`${m.from.conversationId}\``);

    const lines = [
      `### ${idx + 1}. [${m.id}] ${m.title}`,
      `- **来自**: ${fromParts.join(' | ')}`,
      `- **类型**: \`${m.kind}\` | **优先级**: \`${m.priority}\` | **时间**: ${m.createdAt}`,
      '',
      m.body,
    ];
    if (Array.isArray(m.changes) && m.changes.length > 0) {
      lines.push('', '**变更清单**:');
      for (const ch of m.changes) {
        if (typeof ch === 'string') {
          lines.push(`- ${ch}`);
        } else if (ch && typeof ch === 'object') {
          const parts = [ch.kind, ch.method, ch.path || ch.file, ch.summary || ch.description]
            .filter(Boolean)
            .join(' ');
          lines.push(`- ${parts || JSON.stringify(ch)}`);
        }
      }
    }
    return lines.join('\n');
  });

  const lastId = messages[messages.length - 1]?.id || '<messageId>';
  const allReplies = messages.every((m) => m.kind === 'reply');
  const footer = allReplies
    ? '这是一条回执确认消息（`kind=reply`），请直接向用户汇报对方处理结果，**不要**再次调用 `bridge_reply` 回复，避免循环回执。'
    : `请根据上述消息核对并处理当前仓库变更。处理完成后，请调用 \`bridge_reply\`（或执行 \`${formatCliCommand(`reply --id ${lastId} --body "..."`)}\`）回执发送方（会自动实时推送回对方会话）。`;
  return [
    `[agy-bridge] 收到 ${messages.length} 条来自其他 AGY 会话的跨仓库协作消息：`,
    '',
    ...blocks,
    '',
    footer,
  ].join('\n');
}
