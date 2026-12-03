import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'dist', 'agensi-skill', 'cross-agent-bridge');

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

const UNIVERSAL_SKILL_MD = `---
name: cross-agent-bridge
description: >-
  Connect separate AI coding agents (Claude Code, Cursor, Codex CLI, Copilot,
  and Google Antigravity) across repositories on the same machine. Use whenever
  changing backend APIs/schemas to notify a frontend repo agent, inspect git
  diffs, check cross-repo inbox messages, or send completion replies.
---

# Cross-Agent Bridge (\`cross-agent-bridge\`)

Zero-dependency local MCP + hook bus (\`~/.agy-bridge\`) that lets different AI coding agents in separate repositories communicate and collaborate on API/contract changes.

## Quick Setup (Any Agent)

- **Claude Code**:
  \`\`\`bash
  node scripts/setup-agent.mjs --target claude-code --apply
  \`\`\`
  Then run the printed \`claude mcp add\` command so Claude Code gets both MCP tools and automatic \`SessionStart\` / \`UserPromptSubmit\` inbox injection.
- **Cursor**:
  \`\`\`bash
  node scripts/setup-agent.mjs --target cursor --apply
  \`\`\`
- **Codex CLI / Copilot**:
  \`\`\`bash
  node scripts/setup-agent.mjs --target codex
  node scripts/setup-agent.mjs --target copilot
  \`\`\`
- **Google Antigravity (AGY)**:
  Automatically discovers active AGY sessions and pushes live notifications via \`agentapi send-message\`.

## Workflow 1: Notify Another Repository After API Changes

1. **Collect git / API diff automatically**:
   Call \`bridge_collect_changes\` (or run \`node scripts/src/cli.mjs diff --repo <path>\`) to extract changed endpoints, schemas, and files.
2. **Discover peers**:
   Call \`bridge_list_peers\` (or \`node scripts/src/cli.mjs discover\`).
3. **Send structured change request**:
   Call \`bridge_send\` with \`to\` (e.g. \`"frontend"\`, repo folder name, or \`peerId\`), \`title\`, \`body\`, and \`changes\`.
   - If \`pushCommand\` is returned (when MCP process lacks AGY LS env), run it via shell to wake AGY immediately.
   - For Claude Code targets, messages are injected automatically on next prompt/session via hook (or pass \`wakeClaude: true\` / \`--wake-claude\` to resume immediately).

## Workflow 2: Receive & Reply in Target Repository

1. Read pending notifications via \`bridge_inbox\` (or injected automatically via hook in Claude Code / AGY).
2. Update the target repo code and run tests/build.
3. Call \`bridge_reply\` with \`messageId\`, \`status: "done"\`, \`reply\`, and \`filesChanged\` so the sender repo receives your confirmation.

## Optional Live Dashboard

Launch the zero-dependency local web dashboard (\`127.0.0.1:3789\`):
\`\`\`bash
node scripts/src/cli.mjs ui
\`\`\`
`;

const LISTING_README_MD = `# Cross-Agent Bridge (Claude Code · Cursor · Codex · Copilot · Antigravity)

> **Let your backend AI agent notify your frontend AI agent when APIs change — across different IDEs, tools, and repositories.**

## Why Cross-Agent Bridge?

Modern teams rarely code everything in one repository or one AI tool:
- You might edit a Go/Node/Python backend in **Claude Code** or **Antigravity**,
- While editing a React/Next.js/Vue frontend in **Cursor** or **Codex CLI**.

Instead of manually copying endpoint diffs and TypeScript types between windows, **Cross-Agent Bridge** gives every agent a shared local MCP bus (\`~/.agy-bridge\`), smart git API diff extraction, lifecycle hooks, and a live local dashboard.

## What's Included

- \`SKILL.md\` — Universal agent workflow compatible with the open \`SKILL.md\` standard
- \`scripts/src/mcp-server.mjs\` — Zero-dependency Node.js Stdio MCP server (7 tools)
- \`scripts/src/cli.mjs\` — Full CLI including \`diff\`, \`send\`, \`reply\`, \`inbox\`, \`discover\`, \`ui\`
- \`scripts/src/claude-hook.mjs\` & \`scripts/src/hook.mjs\` — Automatic inbox injection hooks
- \`scripts/setup-agent.mjs\` — One-command configurator for Claude Code, Cursor, Codex, Copilot, and Antigravity

## Supported Agents

| Agent | MCP Tools | Auto Hook Injection | Active Push / Wakeup |
|---|---|---|---|
| **Google Antigravity (AGY)** | Yes | \`SessionStart\` + \`PreInvocation\` | Native \`agentapi send-message\` |
| **Claude Code** | Yes | \`SessionStart\` + \`UserPromptSubmit\` | Opt-in \`--wake-claude\` (\`claude -r\`) |
| **Cursor** | Yes | Via MCP \`bridge_inbox\` | Shared Bus + Live Dashboard |
| **Codex CLI / Copilot** | Yes | Via MCP \`bridge_inbox\` | Shared Bus + Live Dashboard |

## Requirements

- Node.js \`>= 20.0.0\` (zero external npm packages required)
`;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

copyDirRecursive(path.join(REPO_ROOT, 'src'), path.join(OUT_DIR, 'scripts', 'src'));
fs.copyFileSync(
  path.join(REPO_ROOT, 'scripts', 'setup-agent.mjs'),
  path.join(OUT_DIR, 'scripts', 'setup-agent.mjs')
);
fs.copyFileSync(path.join(REPO_ROOT, 'LICENSE'), path.join(OUT_DIR, 'LICENSE'));
fs.writeFileSync(path.join(OUT_DIR, 'SKILL.md'), UNIVERSAL_SKILL_MD, 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'README.md'), LISTING_README_MD, 'utf8');

process.stdout.write(`Built Agensi skill pack at: ${OUT_DIR}\n`);
