<div align="center">
  <img src="./assets/logo.svg" alt="AGY Bridge Logo" width="88" height="88" />
  <h1>AGY Bridge (<code>agy-bridge</code>)</h1>
  <p><strong>Zero-setup, zero-dependency cross-repository communication bridge for AI coding agents</strong></p>
  <p>Google Antigravity (AGY) · Claude Code · Cursor · Codex CLI · Copilot</p>
  <p>
    <a href="./README.md">简体中文</a> | English
  </p>
</div>

---

## Overview

When working across separated repositories (such as a backend API repo and a frontend web repo) using different AI coding agents—**Antigravity (AGY)**, **Claude Code**, **Cursor**, **Codex CLI**, or **Copilot**—`agy-bridge` provides a shared local bus (`~/.agy-bridge`), smart git/API diff collection, lifecycle hooks, and a live local dashboard so agents can notify each other and reply with completion summaries.

## Multi-Agent Support Matrix

| Agent / IDE | MCP Tools (7) | Auto Discovery / Registration | Auto Hook Injection | Active Wakeup | Quick Setup |
|---|---|---|---|---|---|
| **Google Antigravity (AGY)** | Yes | `ConversationService` + Hook | `SessionStart` + `PreInvocation` | Native `agentapi send-message` | `agy plugin install ./agy-bridge` |
| **Claude Code** | Yes | Hook auto-registers `session_id` | `SessionStart` + `UserPromptSubmit` | Opt-in `--wake-claude` (`claude -r`) | `node scripts/setup-agent.mjs --target claude-code --apply` |
| **Cursor** | Yes | Via `bridge_register` | Via `bridge_inbox` | Shared Bus + Web Dashboard | `node scripts/setup-agent.mjs --target cursor --apply` |
| **Codex CLI / Copilot** | Yes | Via `bridge_register` | Via `bridge_inbox` | Shared Bus + Web Dashboard | `node scripts/setup-agent.mjs --target codex` |

## Architecture

```mermaid
flowchart LR
    BE["Sender Agent<br/>(AGY / Claude Code / Cursor)"] -->|"1. bridge_collect_changes"| DIFF["Git Diff Classifier<br/>(api_contract / backend_route / schema)"]
    DIFF -->|"2. bridge_send / cli.mjs send"| BUS["Local Bus ~/.agy-bridge/<br/>(peers/ + messages/ + events.log)"]
    BUS -->|"3a. AGY target<br/>agentapi send-message wakeup"| AGY_FE["Target AGY"]
    BUS -.->|"3b. Claude Code target<br/>SessionStart / UserPromptSubmit hook<br/>(or --wake-claude resume)"| CC_FE["Target Claude Code"]
    BUS -.->|"3c. Cursor / Codex / Offline<br/>MCP bridge_inbox + Dashboard"| OTHER["Target Cursor / Codex"]
    AGY_FE & CC_FE & OTHER -->|"4. bridge_reply back to sender"| BE
    BUS <-->|"SSE live updates"| UI["Local Dashboard<br/>127.0.0.1:3789"]
```

## Installation

### Prerequisites

- **Node.js `>= 20.0.0`** (zero external npm dependencies)

### Antigravity (AGY)

```bash
git clone https://github.com/kingGang/agy-bridge.git
agy plugin install ./agy-bridge
```

Or sync directly from a local checkout (automatically replaces legacy junctions/symlinks with a real plugin directory for live hot-reload):
- Windows: `powershell -ExecutionPolicy Bypass -File .\agy-bridge\scripts\install.ps1`
- macOS / Linux: `bash ./agy-bridge/scripts/install.sh`

> **Multi-Process CLI Live TUI Rendering (v0.4.0+)**: Each `agy` CLI terminal runs its own local Language Server port. `agy-bridge` uses `SessionStart` / `PreInvocation` hooks to automatically bootstrap a per-window in-memory `watch-self --foreground` daemon (zero credentials ever written to disk), ensuring cross-repo notifications wake up and stream visibly on the **target terminal's own TUI screen**.

### Claude Code / Cursor / Codex / Copilot

```bash
# Dry-run prints exact config; add --apply to merge safely with .bak backup
node scripts/setup-agent.mjs --target claude-code --apply
node scripts/setup-agent.mjs --target cursor --apply
node scripts/setup-agent.mjs --target codex
node scripts/setup-agent.mjs --target copilot
```

## Key Workflows

1. **Collect Git Diff & Notify Another Repo**:
   - Call `bridge_collect_changes` (or `node src/cli.mjs diff`) to classify changed API contracts, routes, schemas, and UI files.
   - Call `bridge_list_peers` (or `node src/cli.mjs discover`) and `bridge_send` to route the change request via the target agent's adapter.
2. **Receive & Reply**:
   - Target AGY or Claude Code receives the `[agy-bridge]` payload automatically (Cursor/Codex reads via `bridge_inbox`), applies updates, and calls `bridge_reply` with `filesChanged`.
3. **Live Local Dashboard**:
   ```bash
   node src/cli.mjs ui
   # Opens http://127.0.0.1:3789 (loopback-only HTTP + SSE)
   ```

## Build Standalone Universal Skill Pack (for Agensi.io / `SKILL.md` Marketplaces)

```bash
npm run build:skill
# Output: dist/agensi-skill/cross-agent-bridge/
```

## Antigravity Marketplace Submission

Ready-to-submit partner intake details are in [docs/MARKETPLACE_SUBMISSION.md](./docs/MARKETPLACE_SUBMISSION.md).

## Testing & Validation

```bash
npm test
agy plugin validate --strict .
```

## License

[MIT](./LICENSE)
