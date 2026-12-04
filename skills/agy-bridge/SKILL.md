---
name: agy-bridge
description: >-
  Zero-setup universal communication across all Antigravity (AGY), Claude Code,
  Cursor, Codex, and MCP sessions on this machine (e.g. backend notifying
  frontend of API changes). Activate whenever the user wants to discover other
  sessions, collect git/API diffs to send cross-repo, notify another repo's
  agent, check cross-repo messages, or reply to an agy-bridge notification.
---

# AGY Bridge 多端跨仓库协作指南

`agy-bridge` 通过统一本地消息总线（`~/.agy-bridge`）让本机不同仓库的 **Antigravity (AGY)**、**Claude Code**、**Cursor**、**Codex** 会话默认互通：

- **AGY 会话**：自动发现（`ConversationService/ListConversations`）+ 每终端独立内存守护（`watch-self --foreground`，由 `SessionStart`/`PreInvocation` Hook 自动按需拉起，确保通知在目标终端自己的 TUI 屏幕实时渲染）+ Hook 离线兜底。
- **Claude Code 会话**：通过 `claude-hook.mjs`（`SessionStart` + `UserPromptSubmit`）自动注入上下文，也支持 `--wake-claude` / `wakeClaude: true` 主动 `claude -r` 唤醒。
- **Cursor / Codex / Copilot**：通过通用 Stdio MCP 工具（`bridge_inbox` / `bridge_send` / `bridge_reply`）无缝互通。

> **重要（GUI 桌面端 vs CLI 终端差异）**：
> - **Antigravity 2.0 桌面端（GUI App）** 的 `run_command` 默认处于工作区沙箱中（禁止写 `~/.agy-bridge`），但 **`bridge_*` MCP 工具运行在沙箱之外**！因此在 GUI 桌面端中请始终直接调用 `bridge_list_peers` / `bridge_send` / `bridge_inbox` / `bridge_reply` / `bridge_collect_changes` MCP 工具，不要在 `run_command` 中执行 `cli.mjs` 写操作（如需 GUI 后台实时推送唤醒，可在 Antigravity App 中启用插件自带的 `agy-bridge/bridge_daemon` Sidecar）。
> - **Antigravity CLI 终端** 无沙箱限制，既可用 MCP 工具，也可直接运行 `~/.gemini/config/plugins/agy-bridge/src/cli.mjs` 执行 `discoverCommand` / `pushCommand`。

---

## 一、向任意其他仓库发送通知（支持自动提取 Git 接口变更）

1. **（推荐）自动提取当前仓库改动**：
   - 调用 `bridge_collect_changes`（或运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs diff --repo <路径>`），自动识别本次改动的 `api_contract`、`backend_route`、`schema_model`、`frontend_ui` 文件并生成可直接传入 `bridge_send` 的 `changes` 数组。
2. **发现本机可通信节点**：
   - 调用 `bridge_list_peers`。
   - 如果返回 `livePushAvailable: false`，立即用 `run_command` 执行返回值中的 `discoverCommand`（`node .../src/cli.mjs discover`）扫描本机所有 AGY 会话，同时查看已接入的 Claude Code / Cursor 节点。
3. **发送通知**：
   - 调用 `bridge_send`：
     - `to`: 目标仓库名、路径、`peerId`、`role`（如 `"frontend"`、`"mall"`），或直接填 `conversationId` / `sessionId`
     - `title`: 简明变更标题
     - `body`: 详细说明改了哪些接口/字段/兼容性要求
     - `changes`: 传入第 1 步生成的变更清单（可选）
     - `wakeClaude`: 当目标为 Claude Code 且希望直接命令行唤醒时设为 `true`（默认走 Hook 无感注入）
   - **检查返回投递模式**：
     - `pushed: true`：对方已直接唤醒。
     - `pushed: false` 且返回 `pushCommand`：立刻用 `run_command` 执行 `pushCommand` 唤醒目标 AGY。
     - `deliveryMode: "claude_hook_inbox"` / `"mcp_inbox"`：已安全投递至目标收件箱（如需立即唤醒 Claude Code，可执行返回的 `wakeCommand`）。

---

## 二、收到跨仓库通知后处理并回执

当当前会话被 `[agy-bridge]` 唤醒或由 Hook 注入通知时：

1. 根据消息中的 `messageId`、`changes` 和 `body` 核对当前仓库代码并完成适配修改与验证。
2. 完成后调用 `bridge_reply`（传入 `messageId`、`status: "done"`、`reply`、`filesChanged`）：
   - 若返回 `pushed: false` 且带有 `pushCommand`，立刻用 `run_command` 执行 `pushCommand` 自动把完成回执推回原发送方。

---

## 三、可视化面板、状态查询与多端接入

- **本地实时看板**：在终端运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs ui` 打开 `http://127.0.0.1:3789`，实时查看所有端节点状态、消息流转并手动发消息。
- **查询线程状态**：调用 `bridge_status`（或 `cli.mjs status --id <msgId>`）。
- **接入 Claude Code / Cursor / Codex**：运行 `node ~/.gemini/config/plugins/agy-bridge/scripts/setup-agent.mjs --target <claude-code|cursor|codex|copilot> [--apply]`。

---

## 四、可选：仓库别名配置 `.agy-bridge.json`

```json
{
  "peerId": "frontend",
  "role": "frontend",
  "aliases": ["web", "admin-ui"],
  "summary": "管理后台前端仓库"
}
```
