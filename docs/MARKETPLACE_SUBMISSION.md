# Antigravity Marketplace Submission Kit

Use this checklist and pre-filled metadata to submit **AGY Bridge (`agy-bridge`)** to the official Antigravity Marketplace via the Partner Intake Form:

- **Submission Form**: https://forms.gle/2EX5RFYPoJe1UgxR9

---

## Pre-Submission Verification Checklist

Run these commands from the repository root and confirm all pass with zero warnings:

```bash
npm test
agy plugin validate --strict .
```

Verified manifest requirements:
- [x] `plugin.json` includes `$schema`, `name` (`agy-bridge`), `displayName` (`AGY Bridge`), `version` (`0.3.2`), `description`, `logo` (`assets/logo.svg`), `suggestedPrompts`, `author`, `homepage`, `repository`, and `license`.
- [x] `assets/logo.svg` is a bundled 1:1 square SVG (`128x128` viewBox).
- [x] `mcp_config.json` uses `${PLUGIN_ROOT}/src/mcp-server.mjs` (zero hardcoded local paths).
- [x] `hooks.json` uses relative path `node src/hook.mjs` and flat arrays for `SessionStart` and `PreInvocation`.
- [x] `skills/agy-bridge/SKILL.md` frontmatter `name` matches its directory name (`agy-bridge`).
- [x] Zero multi-tool shadow files (`.claude-plugin/`, `.cursor-plugin/`, `.mcp.json`, root `AGENTS.md`) inside the plugin root.

---

## Ready-to-Copy Form Values

- **Plugin Name (`name`)**: `agy-bridge`
- **Display Name**: `AGY Bridge`
- **Version**: `0.3.2`
- **Repository URL**: `https://github.com/kingGang/agy-bridge`
- **Homepage / Docs URL**: `https://github.com/kingGang/agy-bridge#readme`
- **License**: `MIT`
- **Category / Keywords**: `multi-agent`, `cross-repo`, `mcp`, `developer-tools`, `productivity`
- **Short Description**:
  > Zero-setup cross-repository communication bridge for Antigravity (AGY) and multi-agent workflows. Automatically discovers local AGY sessions, extracts git/API diffs, wakes up target repositories natively via `agentapi`, and bridges Claude Code, Cursor, and Codex via shared MCP + hooks.
- **Suggested Prompts**:
  1. `用 agy-bridge 扫描并列出本机所有可通信的仓库会话（AGY / Claude Code / Cursor）`
  2. `用 bridge_collect_changes 提取当前仓库接口改动，并通过 agy-bridge 通知前端仓库同步修改`
  3. `查看当前仓库通过 agy-bridge 收到的最新跨仓协作消息`

---

## Post-Approval Deep Links (for `README.md`)

Once approved in the partner marketplace, you can embed these links in `README.md`:

```html
<a href="antigravity://customizations/marketplaces/antigravity-plugins-partners/plugins/agy-bridge">
  Open in Antigravity
</a>
```

```bash
agy plugin install agy-bridge@antigravity-plugins-partners
```
