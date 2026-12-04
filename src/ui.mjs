import http from 'node:http';
import fs from 'node:fs';
import {
  getBridgeDir,
  listPeers,
  sendMessage,
  replyMessage,
  getMessageStatus,
} from './store.mjs';
import { deliverMessageByAdapter } from './adapters/index.mjs';

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AGY Bridge Dashboard</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111827;
      --border: #1f2937;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --accent: #38bdf8;
      --green: #34d399;
      --amber: #fbbf24;
      --rose: #fb7185;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      padding: 16px 24px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #0f172a;
    }
    header h1 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 10px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green); display: inline-block; }
    .grid {
      display: grid;
      grid-template-columns: 360px 1fr;
      gap: 18px;
      padding: 20px 24px;
      max-width: 1400px;
      margin: 0 auto;
    }
    @media (max-width: 960px) { .grid { grid-template-columns: 1fr; } }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; color: #f9fafb; }
    .peer {
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      margin-bottom: 8px;
      background: #0f172a;
    }
    .peer-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: #1e293b;
      color: var(--accent);
      border: 1px solid #334155;
    }
    .badge.agy { color: #38bdf8; }
    .badge.claude-code { color: #fbbf24; }
    .badge.cursor { color: #a78bfa; }
    .badge.done { color: var(--green); }
    .badge.pending { color: var(--amber); }
    .badge.pushed, .badge.delivered { color: var(--accent); }
    .badge.rejected { color: var(--rose); }
    .meta { font-size: 12px; color: var(--muted); word-break: break-all; margin-top: 4px; }
    .msg {
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 8px;
      margin-bottom: 10px;
      background: #0f172a;
    }
    .msg-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .msg pre {
      white-space: pre-wrap;
      word-break: break-word;
      margin: 8px 0 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #d1d5db;
    }
    label { display: block; font-size: 12px; color: var(--muted); margin: 8px 0 4px; }
    input, textarea, select {
      width: 100%;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid #334155;
      background: #020617;
      color: var(--text);
      font-size: 13px;
    }
    button {
      margin-top: 10px;
      padding: 8px 14px;
      border: 0;
      border-radius: 6px;
      background: var(--accent);
      color: #082f49;
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary { background: #1e293b; color: var(--text); border: 1px solid #334155; }
    .status-line { font-size: 12px; color: var(--muted); margin-top: 8px; }
  </style>
</head>
<body>
  <header>
    <h1><span class="dot" id="sse-dot"></span> AGY Bridge Dashboard</h1>
    <div style="display:flex;align-items:center;gap:12px;">
      <div class="meta" id="bus-dir">Loading...</div>
      <button type="button" class="secondary" id="refresh-btn" style="margin-top:0;padding:5px 10px;font-size:12px;">刷新</button>
    </div>
  </header>
  <div class="grid">
    <div>
      <div class="card">
        <h2>Peers (<span id="peer-count">0</span>)</h2>
        <div id="peers"></div>
      </div>
      <div class="card">
        <h2>Send Cross-Repo Message</h2>
        <form id="send-form">
          <label>To (peerId / role / repo / conversationId)</label>
          <input id="send-to" required placeholder="frontend" />
          <label>From (optional)</label>
          <input id="send-from" placeholder="backend" />
          <label>Title</label>
          <input id="send-title" required placeholder="API contract updated" />
          <label>Body</label>
          <textarea id="send-body" rows="4" required placeholder="Describe endpoint/schema changes..."></textarea>
          <button type="submit">Send Message</button>
          <div class="status-line" id="send-status"></div>
        </form>
      </div>
    </div>
    <div>
      <div class="card">
        <h2>Recent Messages (<span id="msg-count">0</span>)</h2>
        <div id="messages"></div>
      </div>
    </div>
  </div>
  <script>
    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    function render(state) {
      document.getElementById('bus-dir').textContent = 'Bus: ' + (state.bridgeDir || '');
      const peers = state.peers || [];
      document.getElementById('peer-count').textContent = peers.length;
      document.getElementById('peers').innerHTML = peers.length ? peers.map(p => {
        const surf = p.runtimeSurface === 'agy-app' ? 'AGY GUI' : p.runtimeSurface === 'agy-cli' ? 'AGY CLI' : (p.agentType || 'unknown');
        const liveDot = p.watcherAlive
          ? '<span class="badge done" style="margin-left:4px;">● 实时监听</span>'
          : '';
        return '<div class="peer">' +
          '<div class="peer-head"><strong>' + esc(p.peerId) + '</strong>' +
          '<div><span class="badge ' + esc(p.agentType || 'unknown') + '">' + esc(surf) + '</span>' + liveDot + '</div></div>' +
          '<div class="meta">' + esc(p.repoPath || p.repoName || '-') + '</div>' +
          (p.summary ? '<div class="meta" style="color:#d1d5db;">' + esc(p.summary) + '</div>' : '') +
          '<div class="meta">pending: ' + (p.pendingCount||0) + ' | pushed: ' + (p.pushedCount||0) + ' | delivered: ' + (p.deliveredCount||0) + '</div>' +
        '</div>';
      }).join('') : '<div class="meta">No peers registered yet.</div>';

      const msgs = state.messages || [];
      document.getElementById('msg-count').textContent = msgs.length;
      document.getElementById('messages').innerHTML = msgs.length ? msgs.map(m =>
        '<div class="msg">' +
          '<div class="msg-head">' +
            '<strong>' + esc(m.title) + '</strong>' +
            '<span class="badge ' + esc(m.status) + '">' + esc(m.status) + '</span>' +
          '</div>' +
          '<div class="meta">' + esc(m.id) + ' | ' + esc(m.from?.peerId || 'unknown') + ' &rarr; ' + esc(m.to) + ' | ' + esc(m.createdAt) + '</div>' +
          '<pre>' + esc(m.body) + '</pre>' +
          (m.ackNote ? '<div class="meta" style="color:#34d399;margin-top:6px;">Reply: ' + esc(m.ackNote) + '</div>' : '') +
        '</div>'
      ).join('') : '<div class="meta">No messages yet.</div>';
    }
    async function refresh() {
      const res = await fetch('/api/state');
      render(await res.json());
    }
    document.getElementById('send-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const statusEl = document.getElementById('send-status');
      statusEl.textContent = 'Sending...';
      try {
        const res = await fetch('/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: document.getElementById('send-to').value,
            from: document.getElementById('send-from').value || undefined,
            title: document.getElementById('send-title').value,
            body: document.getElementById('send-body').value
          })
        });
        const data = await res.json();
        statusEl.textContent = res.ok ? ('Sent: ' + data.message.id + ' (' + data.deliveryMode + ')') : ('Error: ' + data.error);
        refresh();
      } catch (err) {
        statusEl.textContent = 'Error: ' + err.message;
      }
    });
    document.getElementById('refresh-btn').addEventListener('click', () => refresh());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    refresh();
    setInterval(refresh, 4000);
    let es = null;
    function connectSse() {
      if (es) { try { es.close(); } catch {} }
      es = new EventSource('/api/events');
      es.addEventListener('state', (ev) => render(JSON.parse(ev.data)));
      es.onerror = () => { document.getElementById('sse-dot').style.background = '#fbbf24'; };
      es.onopen = () => { document.getElementById('sse-dot').style.background = '#34d399'; refresh(); };
    }
    connectSse();
  </script>
</body>
</html>`;

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw.trim() ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function buildStateSnapshot() {
  return {
    peers: listPeers(),
    ...getMessageStatus({ limit: 50 }),
    bridgeDir: getBridgeDir().root,
  };
}

/**
 * Create a local HTTP + SSE dashboard server bound to loopback only.
 */
export function createDashboardServer() {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/state') {
      sendJson(res, 200, buildStateSnapshot());
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const pushSnapshot = () => {
        try {
          res.write(`event: state\ndata: ${JSON.stringify(buildStateSnapshot())}\n\n`);
        } catch {}
      };
      pushSnapshot();

      const { peersDir, messagesDir, watchersDir } = getBridgeDir();
      let debounce = null;
      const schedulePush = () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(pushSnapshot, 80);
      };

      const watchers = [];
      for (const dir of [peersDir, messagesDir, watchersDir]) {
        try {
          watchers.push(fs.watch(dir, schedulePush));
        } catch {}
      }
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {}
      }, 15000);

      req.on('close', () => {
        clearInterval(heartbeat);
        if (debounce) clearTimeout(debounce);
        for (const w of watchers) {
          try {
            w.close();
          } catch {}
        }
      });
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/send') {
      try {
        const body = await readJsonBody(req);
        const sent = sendMessage({
          from: body.from,
          to: body.to,
          title: body.title,
          body: body.body,
          kind: body.kind,
          priority: body.priority,
          changes: body.changes,
        });
        const delivery = await deliverMessageByAdapter(sent.message, {
          targetPeer: sent.targetPeer,
          wakeClaude: Boolean(body.wakeClaude),
        });
        sendJson(res, 200, {
          ...sent,
          ...delivery,
          message: delivery.message || sent.message,
        });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/reply') {
      try {
        const body = await readJsonBody(req);
        const rep = replyMessage({
          messageId: body.messageId,
          status: body.status || 'done',
          reply: body.reply,
          filesChanged: body.filesChanged || [],
          from: body.from,
        });
        let delivery = { pushed: false, deliveryMode: 'none' };
        if (rep.replyMessage) {
          delivery = await deliverMessageByAdapter(rep.replyMessage, {
            explicitConversationId: rep.original.from?.conversationId || undefined,
            wakeClaude: Boolean(body.wakeClaude),
          });
        }
        sendJson(res, 200, {
          ...rep,
          ...delivery,
          replyMessage: delivery.message || rep.replyMessage,
        });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || String(err) });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  });
}

/**
 * Start the local dashboard server on 127.0.0.1.
 */
export function startDashboard({ port = 3789, host = '127.0.0.1' } = {}) {
  const server = createDashboardServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const url = `http://${host}:${addr.port}`;
      resolve({ server, url, port: addr.port });
    });
  });
}
