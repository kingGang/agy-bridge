import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  registerPeer,
  listPeers,
  resolvePeer,
  sendMessage,
  getInbox,
  replyMessage,
  getMessageStatus,
} from '../src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(PROJECT_ROOT, 'src', 'cli.mjs');
const HOOK_PATH = path.join(PROJECT_ROOT, 'src', 'hook.mjs');
const MCP_PATH = path.join(PROJECT_ROOT, 'src', 'mcp-server.mjs');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bridge-test-'));
  const prev = process.env.AGY_BRIDGE_DIR;
  const prevDisable = process.env.AGY_BRIDGE_DISABLE_WATCHER;
  process.env.AGY_BRIDGE_DIR = dir;
  process.env.AGY_BRIDGE_DISABLE_WATCHER = '1';
  return {
    dir,
    cleanup() {
      if (prev === undefined) {
        delete process.env.AGY_BRIDGE_DIR;
      } else {
        process.env.AGY_BRIDGE_DIR = prev;
      }
      if (prevDisable === undefined) {
        delete process.env.AGY_BRIDGE_DISABLE_WATCHER;
      } else {
        process.env.AGY_BRIDGE_DISABLE_WATCHER = prevDisable;
      }
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
    },
  };
}

function runNodeScript(scriptPath, args, { stdinJson, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: cwd || PROJECT_ROOT,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    if (stdinJson !== undefined) {
      child.stdin.write(typeof stdinJson === 'string' ? stdinJson : JSON.stringify(stdinJson));
    }
    child.stdin.end();
  });
}

test('peer registration, alias/role resolution, and hook refresh preservation', async () => {
  const env = makeTempEnv();
  try {
    const repoDir = path.join(env.dir, 'my-frontend-repo');
    fs.mkdirSync(repoDir, { recursive: true });

    const created = registerPeer({
      peerId: 'frontend-web',
      role: 'frontend',
      repoPath: repoDir,
      conversationId: 'conv-fe-001',
      aliases: ['web-ui'],
      summary: 'React frontend',
    });

    assert.equal(created.peerId, 'frontend-web');
    assert.equal(created.role, 'frontend');
    assert.ok(created.aliases.includes('web-ui'));

    assert.equal(resolvePeer('frontend')?.peerId, 'frontend-web');
    assert.equal(resolvePeer('web-ui')?.peerId, 'frontend-web');
    assert.equal(resolvePeer('conv-fe-001')?.peerId, 'frontend-web');
    assert.equal(resolvePeer(repoDir)?.peerId, 'frontend-web');

    // Simulate hook refresh with only repoPath + conversationId (no peerId/role).
    const refreshed = registerPeer({
      repoPath: repoDir,
      conversationId: 'conv-fe-001',
    });

    assert.equal(refreshed.peerId, 'frontend-web');
    assert.equal(refreshed.role, 'frontend');
    assert.equal(refreshed.summary, 'React frontend');
    assert.equal(listPeers().length, 1);
  } finally {
    env.cleanup();
  }
});

test('offline queue delivers message after target peer registers later', async () => {
  const env = makeTempEnv();
  try {
    const sent = sendMessage({
      from: 'backend',
      to: 'frontend',
      title: 'Update user DTO',
      body: 'Added avatarUrl field to GET /api/users/:id',
      changes: [{ kind: 'api', method: 'GET', path: '/api/users/:id', summary: 'Add avatarUrl' }],
    });

    assert.equal(sent.targetOnline, false);
    assert.equal(sent.message.status, 'pending');

    const feRepo = path.join(env.dir, 'fe-app');
    fs.mkdirSync(feRepo, { recursive: true });
    registerPeer({
      peerId: 'fe-app',
      role: 'frontend',
      repoPath: feRepo,
    });

    const inbox = getInbox({ peer: 'fe-app', status: 'pending', markDelivered: true });
    assert.equal(inbox.messages.length, 1);
    assert.equal(inbox.messages[0].id, sent.message.id);
    assert.equal(inbox.messages[0].status, 'delivered');

    const secondRead = getInbox({ peer: 'fe-app', status: 'pending', markDelivered: false });
    assert.equal(secondRead.messages.length, 0);
  } finally {
    env.cleanup();
  }
});

test('real-time wait wakes up promptly on sendMessage and marks message delivered', async () => {
  const env = makeTempEnv();
  try {
    const feRepo = path.join(env.dir, 'fe-live');
    fs.mkdirSync(feRepo, { recursive: true });
    registerPeer({ peerId: 'frontend', role: 'frontend', repoPath: feRepo });

    const startedAt = Date.now();
    const waitPromise = runNodeScript(
      CLI_PATH,
      ['wait', '--peer', 'frontend', '--timeout', '10'],
      { env: { AGY_BRIDGE_DIR: env.dir } }
    );

    await new Promise((r) => setTimeout(r, 250));
    const sent = sendMessage({
      from: 'backend',
      to: 'frontend',
      title: 'Rename field',
      body: 'Rename userName -> username',
    });

    const res = await waitPromise;
    const elapsed = Date.now() - startedAt;
    assert.equal(res.code, 0, `wait stderr: ${res.stderr}`);
    assert.ok(elapsed < 3000, `Expected wakeup <3s, took ${elapsed}ms`);

    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.event, 'messages_received');
    assert.equal(parsed.count, 1);
    assert.equal(parsed.messages[0].id, sent.message.id);
    assert.equal(parsed.messages[0].status, 'delivered');

    const st = getMessageStatus({ messageId: sent.message.id });
    assert.equal(st.message.status, 'delivered');
  } finally {
    env.cleanup();
  }
});

test('hook contract registers peer, injects pending messages once, and avoids duplicates', async () => {
  const env = makeTempEnv();
  try {
    const feRepo = path.join(env.dir, 'web-client');
    fs.mkdirSync(feRepo, { recursive: true });

    // SessionStart when inbox is empty -> {}
    const startRes = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'SessionStart',
          conversationId: 'conv-web-1',
          workspacePaths: [feRepo],
          cwd: feRepo,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(startRes.code, 0);
    assert.deepEqual(JSON.parse(startRes.stdout), {});

    const peers = listPeers();
    assert.equal(peers.length, 1);
    assert.equal(peers[0].peerId, 'web-client');

    // Send a message to web-client
    sendMessage({
      from: 'backend-api',
      to: 'web-client',
      title: 'Add pagination header',
      body: 'Response now includes X-Total-Count',
    });

    // First PreInvocation injects systemMessage
    const pre1 = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-web-1',
          workspacePaths: [feRepo],
          cwd: feRepo,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(pre1.code, 0);
    const pre1Json = JSON.parse(pre1.stdout);
    assert.ok(Array.isArray(pre1Json.injectSteps));
    assert.equal(pre1Json.injectSteps.length, 1);
    const injected = pre1Json.injectSteps[0].systemMessage.systemMessage;
    assert.ok(injected.includes('Add pagination header'));
    assert.ok(injected.includes('Response now includes X-Total-Count'));

    // Second PreInvocation should return {} (no duplicate injection)
    const pre2 = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-web-1',
          workspacePaths: [feRepo],
          cwd: feRepo,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(pre2.code, 0);
    assert.deepEqual(JSON.parse(pre2.stdout), {});
  } finally {
    env.cleanup();
  }
});

test('reply round-trip marks original done and delivers reply to sender inbox', async () => {
  const env = makeTempEnv();
  try {
    const beRepo = path.join(env.dir, 'be');
    const feRepo = path.join(env.dir, 'fe');
    fs.mkdirSync(beRepo, { recursive: true });
    fs.mkdirSync(feRepo, { recursive: true });

    registerPeer({ peerId: 'backend', role: 'backend', repoPath: beRepo });
    registerPeer({ peerId: 'frontend', role: 'frontend', repoPath: feRepo });

    const sent = sendMessage({
      from: 'backend',
      to: 'frontend',
      title: 'Auth endpoint changed',
      body: 'Use /api/v2/login',
    });

    const rep = replyMessage({
      messageId: sent.message.id,
      status: 'done',
      reply: 'Updated src/api/auth.ts to /api/v2/login',
      filesChanged: ['src/api/auth.ts'],
    });

    assert.equal(rep.original.status, 'done');
    assert.equal(rep.original.ackNote, 'Updated src/api/auth.ts to /api/v2/login');
    assert.ok(rep.replyMessage);
    assert.equal(rep.replyMessage.kind, 'reply');
    assert.equal(rep.replyMessage.inReplyTo, sent.message.id);

    const beInbox = getInbox({ peer: 'backend', status: 'pending', markDelivered: true });
    assert.equal(beInbox.messages.length, 1);
    assert.equal(beInbox.messages[0].id, rep.replyMessage.id);
    assert.equal(beInbox.messages[0].title, 'Re: Auth endpoint changed');
  } finally {
    env.cleanup();
  }
});

test('MCP stdio protocol end-to-end handles initialize, tools/list, and all 6 tools', async () => {
  const env = makeTempEnv();
  const isolatedEnv = { ...process.env, AGY_BRIDGE_DIR: env.dir };
  delete isolatedEnv.ANTIGRAVITY_LS_ADDRESS;
  delete isolatedEnv.ANTIGRAVITY_CSRF_TOKEN;
  const child = spawn(process.execPath, [MCP_PATH], {
    cwd: PROJECT_ROOT,
    env: isolatedEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pendingResponses = new Map();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pendingResponses.has(msg.id)) {
      const resolve = pendingResponses.get(msg.id);
      pendingResponses.delete(msg.id);
      resolve(msg);
    }
  });

  let nextId = 1;
  function rpc(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
      pendingResponses.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  try {
    const initRes = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(initRes.result.serverInfo.name, 'agy-bridge');
    assert.equal(initRes.result.protocolVersion, '2024-11-05');

    notify('notifications/initialized', {});

    const listRes = await rpc('tools/list', {});
    const toolNames = listRes.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'bridge_register',
      'bridge_list_peers',
      'bridge_send',
      'bridge_inbox',
      'bridge_reply',
      'bridge_status',
      'bridge_collect_changes',
    ]);

    const beRepo = path.join(env.dir, 'mcp-be');
    const feRepo = path.join(env.dir, 'mcp-fe');
    fs.mkdirSync(beRepo, { recursive: true });
    fs.mkdirSync(feRepo, { recursive: true });

    const regBe = await rpc('tools/call', {
      name: 'bridge_register',
      arguments: { peerId: 'backend', role: 'backend', repoPath: beRepo },
    });
    assert.equal(JSON.parse(regBe.result.content[0].text).peerId, 'backend');

    const regFe = await rpc('tools/call', {
      name: 'bridge_register',
      arguments: { peerId: 'frontend', role: 'frontend', repoPath: feRepo },
    });
    assert.equal(JSON.parse(regFe.result.content[0].text).peerId, 'frontend');

    const peersRes = await rpc('tools/call', {
      name: 'bridge_list_peers',
      arguments: {},
    });
    assert.equal(JSON.parse(peersRes.result.content[0].text).peers.length, 2);

    const sendRes = await rpc('tools/call', {
      name: 'bridge_send',
      arguments: {
        from: 'backend',
        to: 'frontend',
        title: 'MCP test change',
        body: 'Added /api/health',
      },
    });
    const sendData = JSON.parse(sendRes.result.content[0].text);
    assert.equal(sendData.targetOnline, true);

    const inboxRes = await rpc('tools/call', {
      name: 'bridge_inbox',
      arguments: { peer: 'frontend', status: 'pending', markDelivered: true },
    });
    const inboxData = JSON.parse(inboxRes.result.content[0].text);
    assert.equal(inboxData.messages.length, 1);
    const msgId = inboxData.messages[0].id;

    const replyRes = await rpc('tools/call', {
      name: 'bridge_reply',
      arguments: {
        messageId: msgId,
        reply: 'Integrated /api/health',
        filesChanged: ['src/health.ts'],
      },
    });
    const replyData = JSON.parse(replyRes.result.content[0].text);
    assert.equal(replyData.original.status, 'done');

    const statusRes = await rpc('tools/call', {
      name: 'bridge_status',
      arguments: { messageId: msgId },
    });
    const statusData = JSON.parse(statusRes.result.content[0].text);
    assert.equal(statusData.message.status, 'done');
    assert.equal(statusData.thread.length, 2);
  } finally {
    rl.close();
    child.stdin.end();
    child.kill();
    env.cleanup();
  }
});

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { discoverAndSyncPeers } from '../src/agentapi.mjs';

async function startMockAntigravityEnv(tempDir, { conversations, workspaceByConv }) {
  const sendLogPath = path.join(tempDir, 'sent-pushes.ndjson');
  const mockAgyPath = path.join(tempDir, 'mock-agy.mjs');
  fs.writeFileSync(
    mockAgyPath,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const wsMap = ${JSON.stringify(workspaceByConv)};
const logPath = ${JSON.stringify(sendLogPath)};
if (args[0] === 'agentapi' && args[1] === 'get-conversation-metadata') {
  const convId = args[2];
  const repo = wsMap[convId] || '';
  const uri = repo ? new URL('file:///' + repo.replace(/\\\\/g, '/')).href : '';
  process.stdout.write(JSON.stringify({
    response: {
      conversationMetadata: {
        metadata: {
          projectId: 'default-cli-project',
          workspaces: uri ? [{ workspaceFolderAbsoluteUri: uri }] : [],
          workspaceUris: uri ? [uri] : [],
        },
      },
    },
  }));
} else if (args[0] === 'agentapi' && args[1] === 'send-message') {
  let title = '';
  const rest = [];
  for (const a of args.slice(2)) {
    if (a.startsWith('--title=')) title = a.slice(8);
    else rest.push(a);
  }
  fs.appendFileSync(logPath, JSON.stringify({ title, recipient: rest[0], content: rest[1] }) + '\\n');
  process.stdout.write('ok');
} else {
  process.exit(1);
}
`,
    'utf8'
  );

  const server = http.createServer((req, res) => {
    if (req.url === '/product.v1.ConversationService/ListConversations' && req.method === 'POST') {
      if (req.headers['x-antigravity-csrf-token'] !== 'test-csrf-token') {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ conversations }));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const lsAddress = `127.0.0.1:${addr.port}`;

  return {
    lsAddress,
    csrfToken: 'test-csrf-token',
    mockAgyPath,
    sendLogPath,
    readSentPushes() {
      if (!fs.existsSync(sendLogPath)) return [];
      return fs
        .readFileSync(sendLogPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('discoverAndSyncPeers syncs cross-repo conversations and keeps newest conversation per repo', async () => {
  const env = makeTempEnv();
  const feRepo = path.join(env.dir, 'web-frontend');
  const beRepo = path.join(env.dir, 'go-backend');
  fs.mkdirSync(feRepo, { recursive: true });
  fs.mkdirSync(beRepo, { recursive: true });

  const mock = await startMockAntigravityEnv(env.dir, {
    conversations: [
      {
        id: 'conv-fe-old',
        metadata: { parentConversationId: '', createTime: '2026-12-01T08:00:00Z' },
        annotations: { title: 'Old FE task' },
        state: { summary: 'Old FE', runState: 'RUN_STATE_IDLE', updateTime: '2026-12-01T08:00:00Z' },
      },
      {
        id: 'conv-fe-new',
        metadata: { parentConversationId: '', createTime: '2026-12-02T10:00:00Z' },
        annotations: { title: 'Active FE task' },
        state: { summary: 'Active FE', runState: 'RUN_STATE_IDLE', updateTime: '2026-12-02T10:00:00Z' },
      },
      {
        id: 'conv-be-1',
        metadata: { parentConversationId: '', createTime: '2026-12-02T09:00:00Z' },
        annotations: { title: 'Backend API work' },
        state: { summary: 'BE work', runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-02T09:00:00Z' },
      },
      {
        id: 'conv-subagent-ignored',
        metadata: { parentConversationId: 'conv-be-1', createTime: '2026-12-02T11:00:00Z' },
        state: { summary: 'Subagent', runState: 'RUN_STATE_IDLE', updateTime: '2026-12-02T11:00:00Z' },
      },
    ],
    workspaceByConv: {
      'conv-fe-old': feRepo,
      'conv-fe-new': feRepo,
      'conv-be-1': beRepo,
      'conv-subagent-ignored': beRepo,
    },
  });

  const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const prevExe = process.env.AGY_BRIDGE_AGENTAPI_EXE;
  process.env.ANTIGRAVITY_LS_ADDRESS = mock.lsAddress;
  process.env.ANTIGRAVITY_CSRF_TOKEN = mock.csrfToken;
  process.env.AGY_BRIDGE_AGENTAPI_EXE = mock.mockAgyPath;

  try {
    const res = await discoverAndSyncPeers();
    assert.equal(res.liveAvailable, true);
    assert.equal(res.discoveredCount, 3);
    assert.equal(res.peers.length, 2);

    const fePeer = resolvePeer('web-frontend');
    assert.ok(fePeer);
    assert.equal(fePeer.conversationId, 'conv-fe-new');
    assert.equal(fePeer.summary, 'Active FE task');
    assert.equal(fePeer.knownConversations.length, 2);

    const bePeer = resolvePeer('go-backend');
    assert.ok(bePeer);
    assert.equal(bePeer.conversationId, 'conv-be-1');
  } finally {
    if (prevLs === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS;
    else process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
    if (prevCsrf === undefined) delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    else process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    if (prevExe === undefined) delete process.env.AGY_BRIDGE_AGENTAPI_EXE;
    else process.env.AGY_BRIDGE_AGENTAPI_EXE = prevExe;
    await mock.close();
    env.cleanup();
  }
});

test('cli send auto-discovers target repo, pushes via agentapi, and hook avoids duplicate injection', async () => {
  const env = makeTempEnv();
  const feRepo = path.join(env.dir, 'mall-web');
  const beRepo = path.join(env.dir, 'mall-api');
  fs.mkdirSync(feRepo, { recursive: true });
  fs.mkdirSync(beRepo, { recursive: true });

  const mock = await startMockAntigravityEnv(env.dir, {
    conversations: [
      {
        id: 'conv-mall-web',
        metadata: { parentConversationId: '' },
        annotations: { title: 'Mall Web UI' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T01:00:00Z' },
      },
      {
        id: 'conv-mall-api',
        metadata: { parentConversationId: '' },
        annotations: { title: 'Mall API' },
        state: { runState: 'RUN_STATE_RUNNING', updateTime: '2026-12-03T01:05:00Z' },
      },
    ],
    workspaceByConv: {
      'conv-mall-web': feRepo,
      'conv-mall-api': beRepo,
    },
  });

  const childEnv = {
    AGY_BRIDGE_DIR: env.dir,
    ANTIGRAVITY_LS_ADDRESS: mock.lsAddress,
    ANTIGRAVITY_CSRF_TOKEN: mock.csrfToken,
    AGY_BRIDGE_AGENTAPI_EXE: mock.mockAgyPath,
    ANTIGRAVITY_CONVERSATION_ID: 'conv-mall-api',
  };

  try {
    const sendRes = await runNodeScript(
      CLI_PATH,
      ['send', '--to', 'mall-web', '--title', 'Order field added', '--body', 'Add trackingNo'],
      { env: childEnv, cwd: beRepo }
    );
    assert.equal(sendRes.code, 0, sendRes.stderr);
    const sendData = JSON.parse(sendRes.stdout);
    assert.equal(sendData.pushed, true);
    assert.equal(sendData.deliveryMode, 'native_push');
    assert.equal(sendData.targetConversationId, 'conv-mall-web');
    assert.equal(sendData.message.status, 'pushed');

    const pushes = mock.readSentPushes();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].recipient, 'conv-mall-web');
    assert.ok(pushes[0].title.includes('Order field added'));
    assert.ok(pushes[0].content.includes(sendData.message.id));

    // Hook running in mall-web should NOT double-inject an already pushed message
    const hookRes = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-mall-web',
          workspacePaths: [feRepo],
          cwd: feRepo,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(hookRes.code, 0);
    assert.deepEqual(JSON.parse(hookRes.stdout), {});

    // Reply from mall-web auto-pushes back to mall-api (conv-mall-api)
    const replyRes = await runNodeScript(
      CLI_PATH,
      ['reply', '--id', sendData.message.id, '--body', 'Added trackingNo to OrderDetail.tsx'],
      {
        env: {
          ...childEnv,
          ANTIGRAVITY_CONVERSATION_ID: 'conv-mall-web',
        },
        cwd: feRepo,
      }
    );
    assert.equal(replyRes.code, 0, replyRes.stderr);
    const replyData = JSON.parse(replyRes.stdout);
    assert.equal(replyData.original.status, 'done');
    assert.equal(replyData.pushed, true);
    assert.equal(replyData.targetConversationId, 'conv-mall-api');

    const pushesAfterReply = mock.readSentPushes();
    assert.equal(pushesAfterReply.length, 2);
    assert.equal(pushesAfterReply[1].recipient, 'conv-mall-api');
    assert.ok(pushesAfterReply[1].content.includes('Added trackingNo to OrderDetail.tsx'));
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('MCP server returns pushCommand when LS env is absent and auto-pushes when LS env is present', async () => {
  async function runMcpSession(envVars, beRepo, feRepo) {
    const child = spawn(process.execPath, [MCP_PATH], {
      cwd: PROJECT_ROOT,
      env: envVars,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const pending = new Map();
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const res = pending.get(msg.id);
        pending.delete(msg.id);
        res(msg);
      }
    });
    let nextId = 1;
    const rpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => reject(new Error(`Timeout: ${method}`)), 5000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
      const sendRes = await rpc('tools/call', {
        name: 'bridge_send',
        arguments: {
          from: 'backend-repo',
          to: 'frontend-repo',
          title: 'Sync API',
          body: 'Updated /api/items',
        },
      });
      return JSON.parse(sendRes.result.content[0].text);
    } finally {
      rl.close();
      child.stdin.end();
      child.kill();
    }
  }

  // Case 1: LS env absent -> returns pushCommand
  const env1 = makeTempEnv();
  try {
    const be1 = path.join(env1.dir, 'backend-repo');
    const fe1 = path.join(env1.dir, 'frontend-repo');
    fs.mkdirSync(be1, { recursive: true });
    fs.mkdirSync(fe1, { recursive: true });
    registerPeer({ peerId: 'backend-repo', repoPath: be1, conversationId: 'conv-be-1' });
    registerPeer({ peerId: 'frontend-repo', repoPath: fe1, conversationId: 'conv-fe-1' });

    const cleanEnv = { ...process.env, AGY_BRIDGE_DIR: env1.dir };
    delete cleanEnv.ANTIGRAVITY_LS_ADDRESS;
    delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;

    const res1 = await runMcpSession(cleanEnv, be1, fe1);
    assert.equal(res1.pushed, false);
    assert.equal(res1.deliveryMode, 'needs_cli_push_or_offline');
    assert.ok(res1.pushCommand.includes(`push --id ${res1.message.id}`));
  } finally {
    env1.cleanup();
  }

  // Case 2: LS env present -> auto-pushes directly
  const env2 = makeTempEnv();
  const be2 = path.join(env2.dir, 'backend-repo');
  const fe2 = path.join(env2.dir, 'frontend-repo');
  fs.mkdirSync(be2, { recursive: true });
  fs.mkdirSync(fe2, { recursive: true });
  const mock = await startMockAntigravityEnv(env2.dir, {
    conversations: [
      {
        id: 'conv-fe-2',
        metadata: { parentConversationId: '' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T02:00:00Z' },
      },
    ],
    workspaceByConv: { 'conv-fe-2': fe2 },
  });
  try {
    const res2 = await runMcpSession(
      {
        ...process.env,
        AGY_BRIDGE_DIR: env2.dir,
        ANTIGRAVITY_LS_ADDRESS: mock.lsAddress,
        ANTIGRAVITY_CSRF_TOKEN: mock.csrfToken,
        AGY_BRIDGE_AGENTAPI_EXE: mock.mockAgyPath,
      },
      be2,
      fe2
    );
    assert.equal(res2.pushed, true);
    assert.equal(res2.deliveryMode, 'native_push');
    assert.equal(res2.targetConversationId, 'conv-fe-2');
    assert.equal(mock.readSentPushes().length, 1);
  } finally {
    await mock.close();
    env2.cleanup();
  }
});

import { execFileSync } from 'node:child_process';
import { collectRepoChanges } from '../src/diff.mjs';
import { createDashboardServer } from '../src/ui.mjs';
import { deliverMessageByAdapter } from '../src/adapters/index.mjs';

const CLAUDE_HOOK_PATH = path.join(PROJECT_ROOT, 'src', 'claude-hook.mjs');
const BUILD_SKILL_PATH = path.join(PROJECT_ROOT, 'scripts', 'build-skill-pack.mjs');

test('claude-hook registers claude-code peer, injects additionalContext once, and avoids duplicates', async () => {
  const env = makeTempEnv();
  try {
    const repoDir = path.join(env.dir, 'claude-fe');
    fs.mkdirSync(repoDir, { recursive: true });

    const r1 = await runNodeScript(
      CLAUDE_HOOK_PATH,
      [],
      {
        stdinJson: {
          hook_event_name: 'SessionStart',
          session_id: 'claude-sess-001',
          cwd: repoDir,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(r1.code, 0);
    assert.deepEqual(JSON.parse(r1.stdout), {});

    const peer = resolvePeer('claude-fe');
    assert.ok(peer);
    assert.equal(peer.agentType, 'claude-code');
    assert.equal(peer.sessionId, 'claude-sess-001');

    sendMessage({
      from: 'backend-agy',
      to: 'claude-fe',
      title: 'GraphQL schema updated',
      body: 'Added order.trackingNo',
    });

    const r2 = await runNodeScript(
      CLAUDE_HOOK_PATH,
      [],
      {
        stdinJson: {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'claude-sess-001',
          cwd: repoDir,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(r2.code, 0);
    const out2 = JSON.parse(r2.stdout);
    assert.equal(out2.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.ok(out2.hookSpecificOutput.additionalContext.includes('GraphQL schema updated'));
    assert.ok(out2.hookSpecificOutput.additionalContext.includes('Added order.trackingNo'));

    const r3 = await runNodeScript(
      CLAUDE_HOOK_PATH,
      [],
      {
        stdinJson: {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'claude-sess-001',
          cwd: repoDir,
        },
        env: { AGY_BRIDGE_DIR: env.dir },
      }
    );
    assert.equal(r3.code, 0);
    assert.deepEqual(JSON.parse(r3.stdout), {});
  } finally {
    env.cleanup();
  }
});

test('cross-agent routing supports claude-code hook/resume push and cursor mcp_inbox', async () => {
  const env = makeTempEnv();
  try {
    const ccRepo = path.join(env.dir, 'cc-app');
    const cursorRepo = path.join(env.dir, 'cursor-app');
    fs.mkdirSync(ccRepo, { recursive: true });
    fs.mkdirSync(cursorRepo, { recursive: true });

    registerPeer({
      peerId: 'cc-app',
      role: 'frontend',
      agentType: 'claude-code',
      repoPath: ccRepo,
      sessionId: 'cc-session-99',
    });
    registerPeer({
      peerId: 'cursor-app',
      role: 'mobile',
      agentType: 'cursor',
      repoPath: cursorRepo,
    });

    // Cursor target -> mcp_inbox
    const sentCursor = sendMessage({
      from: 'backend',
      to: 'cursor-app',
      title: 'Mobile API',
      body: 'Use /v2/feed',
    });
    const delivCursor = await deliverMessageByAdapter(sentCursor.message, {
      targetPeer: sentCursor.targetPeer,
    });
    assert.equal(delivCursor.pushed, false);
    assert.equal(delivCursor.deliveryMode, 'mcp_inbox');
    assert.equal(delivCursor.targetAgentType, 'cursor');

    // Claude Code without wakeClaude -> claude_hook_inbox
    const sentCc1 = sendMessage({
      from: 'backend',
      to: 'cc-app',
      title: 'Hook queued',
      body: 'Wait for next turn',
    });
    const delivCc1 = await deliverMessageByAdapter(sentCc1.message, {
      targetPeer: sentCc1.targetPeer,
      wakeClaude: false,
    });
    assert.equal(delivCc1.pushed, false);
    assert.equal(delivCc1.deliveryMode, 'claude_hook_inbox');
    assert.ok(delivCc1.wakeCommand.includes('--wake-claude'));

    // Claude Code with wakeClaude + mock claude executable -> claude_resume_push
    const claudeLog = path.join(env.dir, 'claude-calls.ndjson');
    const mockClaude = path.join(env.dir, 'mock-claude.mjs');
    fs.writeFileSync(
      mockClaude,
      `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write('claude resumed');
`,
      'utf8'
    );
    const prevClaudeExe = process.env.AGY_BRIDGE_CLAUDE_EXE;
    process.env.AGY_BRIDGE_CLAUDE_EXE = mockClaude;
    try {
      const delivCc2 = await deliverMessageByAdapter(sentCc1.message, {
        targetPeer: sentCc1.targetPeer,
        wakeClaude: true,
      });
      assert.equal(delivCc2.pushed, true);
      assert.equal(delivCc2.deliveryMode, 'claude_resume_push');
      assert.equal(delivCc2.message.status, 'pushed');

      const logged = fs.readFileSync(claudeLog, 'utf8').trim();
      assert.ok(logged.includes('cc-session-99'));
    } finally {
      if (prevClaudeExe === undefined) delete process.env.AGY_BRIDGE_CLAUDE_EXE;
      else process.env.AGY_BRIDGE_CLAUDE_EXE = prevClaudeExe;
    }
  } finally {
    env.cleanup();
  }
});

test('collectRepoChanges detects and classifies git working-tree API and UI diffs', () => {
  const env = makeTempEnv();
  try {
    const repo = path.join(env.dir, 'sample-git-repo');
    fs.mkdirSync(path.join(repo, 'src', 'handlers'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
    execFileSync('git', ['init'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), 'init\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    fs.writeFileSync(path.join(repo, 'api.proto'), 'syntax = "proto3";\n');
    fs.writeFileSync(path.join(repo, 'src', 'handlers', 'order.go'), 'package handlers\n');
    fs.writeFileSync(path.join(repo, 'web', 'OrderPage.tsx'), 'export const P = () => null;\n');

    const diff = collectRepoChanges({ repoPath: repo });
    assert.equal(diff.isGitRepo, true);
    assert.equal(diff.files.length, 3);
    const byFile = Object.fromEntries(diff.files.map((f) => [f.file, f]));
    assert.equal(byFile['api.proto'].kind, 'api_contract');
    assert.equal(byFile['src/handlers/order.go'].kind, 'backend_route');
    assert.equal(byFile['web/OrderPage.tsx'].kind, 'frontend_ui');
  } finally {
    env.cleanup();
  }
});

test('local web dashboard serves HTML, state, send, and reply APIs on loopback', async () => {
  const env = makeTempEnv();
  const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
  const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  const prevConv = process.env.ANTIGRAVITY_CONVERSATION_ID;
  delete process.env.ANTIGRAVITY_LS_ADDRESS;
  delete process.env.ANTIGRAVITY_CSRF_TOKEN;
  delete process.env.ANTIGRAVITY_CONVERSATION_ID;

  const server = createDashboardServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    registerPeer({ peerId: 'be-svc', role: 'backend', agentType: 'agy' });
    registerPeer({ peerId: 'fe-ui', role: 'frontend', agentType: 'cursor' });

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('AGY Bridge Dashboard'));

    const stateRes = await fetch(`${baseUrl}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.peers.length, 2);

    const sendRes = await fetch(`${baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'be-svc',
        to: 'fe-ui',
        title: 'Dashboard test',
        body: 'Check /api/v1/ping',
      }),
    });
    assert.equal(sendRes.status, 200);
    const sentData = await sendRes.json();
    assert.equal(sentData.deliveryMode, 'mcp_inbox');

    const replyRes = await fetch(`${baseUrl}/api/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: sentData.message.id,
        reply: 'Done from UI test',
      }),
    });
    assert.equal(replyRes.status, 200);
    const replyData = await replyRes.json();
    assert.equal(replyData.original.status, 'done');
  } finally {
    if (prevLs !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
    if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    if (prevConv !== undefined) process.env.ANTIGRAVITY_CONVERSATION_ID = prevConv;
    await new Promise((resolve) => server.close(resolve));
    env.cleanup();
  }
});

test('build-skill-pack produces self-contained universal Agensi skill bundle', async () => {
  const res = await runNodeScript(BUILD_SKILL_PATH, [], {});
  assert.equal(res.code, 0, res.stderr);

  const packDir = path.join(PROJECT_ROOT, 'dist', 'agensi-skill', 'cross-agent-bridge');
  assert.ok(fs.existsSync(path.join(packDir, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(packDir, 'README.md')));
  assert.ok(fs.existsSync(path.join(packDir, 'scripts', 'setup-agent.mjs')));
  assert.ok(fs.existsSync(path.join(packDir, 'scripts', 'src', 'cli.mjs')));

  const env = makeTempEnv();
  try {
    const cliCheck = await runNodeScript(
      path.join(packDir, 'scripts', 'src', 'cli.mjs'),
      ['peers'],
      { env: { AGY_BRIDGE_DIR: env.dir } }
    );
    assert.equal(cliCheck.code, 0, cliCheck.stderr);
    const parsed = JSON.parse(cliCheck.stdout);
    assert.ok(Array.isArray(parsed.peers));
  } finally {
    env.cleanup();
  }
});

test('send refreshes ListConversations even when peer exists and routes to newest RFC3339Nano window', async () => {
  const env = makeTempEnv();
  const cicdRepo = path.join(env.dir, 'punkCICD');
  const mallRepo = path.join(env.dir, 'mall');
  fs.mkdirSync(cicdRepo, { recursive: true });
  fs.mkdirSync(mallRepo, { recursive: true });

  // Pre-seed punkCICD with an older cached conversation (whole-second Z timestamp).
  registerPeer({
    peerId: 'punkCICD',
    agentType: 'agy',
    repoPath: cicdRepo,
    conversationId: 'conv-cicd-old',
    conversationUpdatedAt: '2026-12-03T09:20:53Z',
  });

  // Mock LS now also has a newer conversation in the same repo with 9-digit nanoseconds (.850122100Z > .000Z).
  const mock = await startMockAntigravityEnv(env.dir, {
    conversations: [
      {
        id: 'conv-cicd-old',
        metadata: { parentConversationId: '' },
        annotations: { title: 'Old CICD Window' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T09:20:53Z' },
      },
      {
        id: 'conv-cicd-new',
        metadata: { parentConversationId: '' },
        annotations: { title: 'Newly Opened CICD Window' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T09:20:53.850122100Z' },
      },
    ],
    workspaceByConv: {
      'conv-cicd-old': cicdRepo,
      'conv-cicd-new': cicdRepo,
    },
  });

  try {
    const sendRes = await runNodeScript(
      CLI_PATH,
      ['send', '--to', 'punkCICD', '--title', 'Deploy latest main', '--body', 'Trigger rollout'],
      {
        cwd: mallRepo,
        env: {
          AGY_BRIDGE_DIR: env.dir,
          ANTIGRAVITY_LS_ADDRESS: mock.lsAddress,
          ANTIGRAVITY_CSRF_TOKEN: mock.csrfToken,
          AGY_BRIDGE_AGENTAPI_EXE: mock.mockAgyPath,
        },
      }
    );
    assert.equal(sendRes.code, 0, sendRes.stderr);
    const sendData = JSON.parse(sendRes.stdout);
    assert.equal(sendData.pushed, true);
    assert.equal(sendData.targetConversationId, 'conv-cicd-new');

    const pushes = mock.readSentPushes();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].recipient, 'conv-cicd-new');
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('live snapshot winner overrides stale disk transient timestamp, and bind pins target window', async () => {
  const env = makeTempEnv();
  const cicdRepo = path.join(env.dir, 'punkCICD');
  fs.mkdirSync(cicdRepo, { recursive: true });

  // Simulate conv-old having recorded a transient high updateTime (09:31:55Z) while running earlier.
  registerPeer({
    peerId: 'punkCICD',
    agentType: 'agy',
    repoPath: cicdRepo,
    conversationId: 'conv-old',
    conversationUpdatedAt: '2026-12-03T09:31:55Z',
  });

  // Now conv-old finished and reverted to 08:38:28Z, while conv-new is at 09:21:24Z (< stale disk 09:31:55Z).
  const mock = await startMockAntigravityEnv(env.dir, {
    conversations: [
      {
        id: 'conv-new',
        metadata: { parentConversationId: '', createTime: '2026-12-03T09:20:53Z' },
        annotations: { title: 'New Window' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T09:21:24Z' },
      },
      {
        id: 'conv-old',
        metadata: { parentConversationId: '', createTime: '2026-11-25T07:25:07Z' },
        annotations: { title: 'Old Window' },
        state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-12-03T08:38:28Z' },
      },
    ],
    workspaceByConv: {
      'conv-new': cicdRepo,
      'conv-old': cicdRepo,
    },
  });

  try {
    const syncRes = await runNodeScript(
      CLI_PATH,
      ['discover'],
      {
        env: {
          AGY_BRIDGE_DIR: env.dir,
          ANTIGRAVITY_LS_ADDRESS: mock.lsAddress,
          ANTIGRAVITY_CSRF_TOKEN: mock.csrfToken,
          AGY_BRIDGE_AGENTAPI_EXE: mock.mockAgyPath,
        },
      }
    );
    assert.equal(syncRes.code, 0, syncRes.stderr);
    assert.equal(resolvePeer('punkCICD')?.conversationId, 'conv-new');

    // Pin conv-new explicitly via bind; even if conv-old transiently updates later, conv-new stays pinned.
    const bindRes = await runNodeScript(
      CLI_PATH,
      ['bind', '--peer', 'punkCICD', '--conversation', 'conv-new'],
      { env: { AGY_BRIDGE_DIR: env.dir } }
    );
    assert.equal(bindRes.code, 0, bindRes.stderr);
    assert.equal(resolvePeer('punkCICD')?.pinnedConversationId, 'conv-new');
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('multi-process self-watcher delivers message into target process own LS instead of sender LS', async () => {
  const env = makeTempEnv();
  const senderRepo = path.join(env.dir, 'sender-repo');
  const targetRepo = path.join(env.dir, 'target-repo');
  fs.mkdirSync(senderRepo, { recursive: true });
  fs.mkdirSync(targetRepo, { recursive: true });

  // Mock agy records WHICH ANTIGRAVITY_LS_ADDRESS was used when send-message ran!
  const sendLogPath = path.join(env.dir, 'ls-pushes.ndjson');
  const mockAgyPath = path.join(env.dir, 'mock-agy-ls.mjs');
  fs.writeFileSync(
    mockAgyPath,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'agentapi' && args[1] === 'send-message') {
  const rest = args.slice(2).filter(a => !a.startsWith('--title='));
  fs.appendFileSync(${JSON.stringify(sendLogPath)}, JSON.stringify({
    lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
    recipient: rest[0],
    content: rest[1],
  }) + '\\n');
  process.stdout.write('ok');
} else {
  process.stdout.write('{}');
}
`,
    'utf8'
  );

  // Target process LS TCP server (portB) and Sender process LS TCP server (portA)
  const targetLsServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ conversations: [] }));
  });
  const senderLsServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ conversations: [] }));
  });
  await new Promise((r) => targetLsServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => senderLsServer.listen(0, '127.0.0.1', r));
  const targetLsAddr = `127.0.0.1:${targetLsServer.address().port}`;
  const senderLsAddr = `127.0.0.1:${senderLsServer.address().port}`;

  // Spawn target window's self-watcher directly (inheriting targetLsAddr in RAM)
  const watcherPath = path.join(PROJECT_ROOT, 'src', 'self-watcher.mjs');
  const watcherChild = spawn(
    process.execPath,
    [watcherPath, '--run-daemon', '--conversation=conv-target-tui', '--peer=target-repo', `--repo=${targetRepo}`],
    {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        AGY_BRIDGE_DIR: env.dir,
        ANTIGRAVITY_LS_ADDRESS: targetLsAddr,
        ANTIGRAVITY_CSRF_TOKEN: 'target-secret-csrf',
        AGY_BRIDGE_AGENTAPI_EXE: mockAgyPath,
      },
      stdio: 'ignore',
    }
  );

  try {
    registerPeer({
      peerId: 'target-repo',
      agentType: 'agy',
      repoPath: targetRepo,
      conversationId: 'conv-target-tui',
    });

    // Wait briefly for watcher lockfile to appear
    await new Promise((r) => setTimeout(r, 250));

    // Sender runs cli.mjs send with senderLsAddr (!== targetLsAddr)
    const sendRes = await runNodeScript(
      CLI_PATH,
      ['send', '--to', 'target-repo', '--from', 'sender-repo', '--title', 'Live TUI Wakeup', '--body', 'Hello Target TUI'],
      {
        cwd: senderRepo,
        env: {
          AGY_BRIDGE_DIR: env.dir,
          ANTIGRAVITY_LS_ADDRESS: senderLsAddr,
          ANTIGRAVITY_CSRF_TOKEN: 'sender-secret-csrf',
          ANTIGRAVITY_APP_DATA_DIR: path.join(env.dir, 'antigravity-cli'),
          AGY_BRIDGE_AGENTAPI_EXE: mockAgyPath,
        },
      }
    );

    assert.equal(sendRes.code, 0, sendRes.stderr);
    const sendData = JSON.parse(sendRes.stdout);
    assert.equal(sendData.pushed, true);
    assert.equal(sendData.deliveryMode, 'self_watcher_push');
    assert.equal(sendData.targetConversationId, 'conv-target-tui');

    const pushes = fs
      .readFileSync(sendLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(pushes.length, 1);
    // Crucial assertion: delivered via TARGET's LS port, NOT sender's LS port!
    assert.equal(pushes[0].lsAddress, targetLsAddr);
    assert.notEqual(pushes[0].lsAddress, senderLsAddr);

    // Once live watcher is running, hook.mjs with AGY_BRIDGE_ENABLE_WATCHER=1 stays completely silent ({})
    const hookWithWatcher = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-target-tui',
          workspacePaths: [targetRepo],
          cwd: targetRepo,
        },
        env: {
          AGY_BRIDGE_DIR: env.dir,
          AGY_BRIDGE_DISABLE_WATCHER: '0',
          AGY_BRIDGE_ENABLE_WATCHER: '1',
          ANTIGRAVITY_LS_ADDRESS: '',
          ANTIGRAVITY_CSRF_TOKEN: '',
        },
      }
    );
    assert.equal(hookWithWatcher.code, 0);
    assert.deepEqual(JSON.parse(hookWithWatcher.stdout), {});

    // Whereas for an unwatched CLI conversation, hook.mjs injects the one-time watch-self --foreground bootstrap
    const hookWithoutWatcher = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'SessionStart',
          conversationId: 'conv-unwatched-tui',
          transcriptPath: 'C:/Users/Test/.gemini/antigravity-cli/brain/conv-unwatched-tui/transcript.jsonl',
          workspacePaths: [senderRepo],
          cwd: senderRepo,
        },
        env: {
          AGY_BRIDGE_DIR: env.dir,
          AGY_BRIDGE_DISABLE_WATCHER: '0',
          AGY_BRIDGE_ENABLE_WATCHER: '1',
          ANTIGRAVITY_LS_ADDRESS: '',
          ANTIGRAVITY_CSRF_TOKEN: '',
        },
      }
    );
    assert.equal(hookWithoutWatcher.code, 0);
    const bootOut = JSON.parse(hookWithoutWatcher.stdout);
    assert.ok(
      bootOut.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('watch-self --foreground')
    );

    // And for an Antigravity 2.0 GUI App conversation ('antigravity/'), hook.mjs sets runtimeSurface='agy-app'
    // and NEVER injects run_command watch-self (avoiding GUI sandbox EPERM)
    const guiRepo = path.join(env.dir, 'punk-douzi');
    fs.mkdirSync(guiRepo, { recursive: true });
    const hookGuiApp = await runNodeScript(
      HOOK_PATH,
      [],
      {
        stdinJson: {
          hookEventName: 'SessionStart',
          conversationId: 'conv-gui-douzi',
          transcriptPath: 'C:/Users/Test/.gemini/antigravity/brain/conv-gui-douzi/transcript.jsonl',
          workspacePaths: [guiRepo],
          cwd: guiRepo,
        },
        env: {
          AGY_BRIDGE_DIR: env.dir,
          AGY_BRIDGE_DISABLE_WATCHER: '0',
          AGY_BRIDGE_ENABLE_WATCHER: '1',
          ANTIGRAVITY_LS_ADDRESS: '',
          ANTIGRAVITY_CSRF_TOKEN: '',
        },
      }
    );
    assert.equal(hookGuiApp.code, 0);
    assert.deepEqual(JSON.parse(hookGuiApp.stdout), {});
    assert.equal(resolvePeer('punk-douzi')?.runtimeSurface, 'agy-app');
  } finally {
    watcherChild.kill();
    await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => targetLsServer.close(r));
    await new Promise((r) => senderLsServer.close(r));
    env.cleanup();
  }
});
