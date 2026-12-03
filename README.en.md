<div align="center">
  <img src="./assets/logo.svg" alt="AGY Bridge Logo" width="88" height="88" />
  <h1>AGY Bridge (<code>agy-bridge</code>)</h1>
  <p><strong>Zero-setup, zero-dependency cross-repository communication bridge for Google Antigravity (AGY)</strong></p>
  <p>
    <a href="./README.md">简体中文</a> | English
  </p>
</div>

---

## Overview

When working across separated repositories (for example, a backend API repo and a frontend web repo) in separate **Antigravity (AGY)** sessions, `agy-bridge` lets any AGY session on the same machine automatically discover and wake up any other repo's AGY session—**without requiring the target session to manually start a listener beforehand**.

- **Zero external dependencies**: Pure Node.js ESM (`>= 20.0.0`).
- **Zero-setup peer discovery**: Automatically scans active conversations across all local repositories via Antigravity's `ConversationService/ListConversations` and `agy agentapi get-conversation-metadata`.
- **Native real-time wakeup**: Pushes notifications and completion replies directly into any target conversation via `agy agentapi send-message`.
- **Offline inbox + Hook fallback**: If the target repo has no active AGY conversation yet, messages queue safely in `~/.agy-bridge/messages/` as `pending` and are injected once via `SessionStart` / `PreInvocation` hooks when that repo is opened.

---

## Architecture

```mermaid
flowchart LR
    BE["Backend AGY<br/>(e.g. backend-api)"] -->|"1. bridge_list_peers / discover"| LS["Antigravity Language Server<br/>(ConversationService + agentapi)"]
    BE -->|"2. bridge_send / cli.mjs send"| BUS["Local Message Bus<br/>~/.agy-bridge/<br/>(peers/ + messages/ + events.log)"]
    LS -->|"Resolve target conversationId"| BUS
    BUS -->|"3a. Target conversation exists<br/>agentapi send-message wakeup<br/>(status: pending -> pushed)"| FE["Frontend AGY<br/>(e.g. web-admin)"]
    BUS -.->|"3b. Target not opened yet<br/>SessionStart / PreInvocation Hook<br/>Auto-inject on next turn (status: delivered)"| FE
    FE -->|"4. Apply changes & reply<br/>bridge_reply / cli.mjs reply<br/>Auto-push back to sender"| BE
```

---

## Installation

### Prerequisites

- **Node.js `>= 20.0.0`**
- **Google Antigravity (`agy`)** installed locally

### Option 1: Install via Antigravity CLI (Recommended)

```bash
git clone https://github.com/kingGang/agy-bridge.git
agy plugin install ./agy-bridge
```

### Option 2: Link for Local Development

**Windows (PowerShell):**
```powershell
git clone https://github.com/kingGang/agy-bridge.git
powershell -ExecutionPolicy Bypass -File .\agy-bridge\scripts\install.ps1
```

**macOS / Linux (Bash):**
```bash
git clone https://github.com/kingGang/agy-bridge.git
bash ./agy-bridge/scripts/install.sh
```

### Verify Installation

```bash
agy plugin list
agy plugin validate --strict ~/.gemini/config/plugins/agy-bridge
```

---

## Usage

Once installed, open new (or restart existing) AGY sessions in your repositories:

1. **Notify another repository from Backend AGY**:
   > "Use `agy-bridge` to discover local AGY sessions and notify the `web-admin` frontend repo about the new `trackingNo` field on `GET /api/v1/orders/:id`."
2. **Automatic wakeup & reply from Frontend AGY**:
   - The frontend AGY wakes up with the structured `[agy-bridge]` payload and `messageId`.
   - After updating frontend code and running checks, it calls `bridge_reply` (or `cli.mjs reply`), which automatically pushes the summary and `filesChanged` back to the backend AGY session.

### Optional Per-Repo Config (`.agy-bridge.json`)

Place `.agy-bridge.json` in a repository root if you want custom roles or aliases in addition to folder-name matching:

```json
{
  "peerId": "web-admin",
  "role": "frontend",
  "aliases": ["frontend", "admin-ui"],
  "summary": "React + TypeScript admin dashboard"
}
```

---

## Reference

### MCP Tools

- `bridge_list_peers` — List all discovered/registered peers, repo paths, `conversationId`s, and message counts.
- `bridge_register` — Register or update a peer (`peerId`, `role`, `repoPath`, `aliases`, `summary`).
- `bridge_send` — Send a structured notification (`to`, `title`, `body`, `kind`, `priority`, `changes`) and trigger native push when available (or return `pushCommand` / queue offline).
- `bridge_inbox` — Read messages for a peer (`pending`, `delivered`, `pushed`, `done`, `rejected`, `all`).
- `bridge_reply` — Mark a message `done` or `rejected` with `filesChanged` and push a reply back to the original sender.
- `bridge_status` — Inspect a message thread or recent messages.

### CLI Commands (`src/cli.mjs`)

```bash
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs discover [--limit 25]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs peers
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs send --to <target> --title "<title>" --body "<body>" [--no-push]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs push --id <messageId> [--to-conversation <uuid>]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs reply --id <messageId> --body "<reply>" [--status done|rejected]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs inbox --peer <target> [--status all] [--mark-delivered]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs status [--id <messageId>]
node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs clear [--all]
```

### Data Directory

State is stored under `~/.agy-bridge` (override with `AGY_BRIDGE_DIR`):

- `peers/<safePeerId>.json` — Atomic per-peer state and recent `knownConversations`
- `messages/<epochMs>_<msgId>.json` — Atomic per-message state (`pending` / `pushed` / `delivered` / `done` / `rejected`)
- `events.log` — NDJSON audit log

---

## Development & Testing

```bash
npm test
agy plugin validate --strict .
```

## License

[MIT](./LICENSE)
