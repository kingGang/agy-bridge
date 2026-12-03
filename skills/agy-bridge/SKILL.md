---
name: agy-bridge
description: >-
  Zero-setup universal communication across all Antigravity (AGY) sessions and
  repositories on this machine (e.g. backend notifying frontend of API changes).
  Activate whenever the user wants to discover other AGY sessions, notify
  another repo's AGY, check cross-repo messages, or reply to an agy-bridge
  notification.
---

# AGY Bridge 跨仓库零配置互信互呼指南

`agy-bridge` 让**本机所有 AGY 窗口默认互通**，不需要目标窗口先手动"开启监听"：

- **原生自动发现**：通过 `ConversationService/ListConversations` 与 `agy agentapi get-conversation-metadata` 自动扫描本机所有仓库的活跃 AGY 会话。
- **原生实时唤醒**：通过 `agy agentapi send-message <conversationId> <content>` 直接把消息推送到任意目标 AGY 会话并触发唤醒。
- **离线收件箱兜底**：若目标仓库当前还没有任何 AGY 会话，消息以 `pending` 状态暂存在 `~/.agy-bridge/messages/`，等用户下次在该仓库打开 AGY 时由 `SessionStart`/`PreInvocation` Hook 自动注入。

> 提示：若在终端直接调用 `cli.mjs`，可使用全局插件路径 `~/.gemini/config/plugins/agy-bridge/src/cli.mjs`（Windows PowerShell 可用 `$env:USERPROFILE\.gemini\config\plugins\agy-bridge\src\cli.mjs`），或优先直接执行 MCP 返回的 `discoverCommand` / `pushCommand`（已自动解析为当前真实路径）。

---

## 一、向任意其他 AGY 发送通知（如后端通知前端）

1. **发现本机所有 AGY 会话**：
   - 调用 `bridge_list_peers`。
   - 如果返回 `livePushAvailable: false`（MCP 进程未继承 Language Server 环境变量），立即用 `run_command` 执行返回值中的 `discoverCommand`（或 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs discover`），即可看到本机所有已打开或最近使用过的仓库及其 `conversationId`、`repoPath`、`summary`。
2. **发送并实时唤醒目标 AGY**：
   - 调用 `bridge_send`：
     - `to`: 目标仓库名、路径、`peerId`、`role`（如 `"frontend"`、`"mall"`），或直接填 `conversationId`
     - `title`: 简明变更标题
     - `body`: 详细说明改了哪些接口/字段/兼容性要求
     - `changes`: 结构化变更数组（可选）
   - **重要**：检查 `bridge_send` 返回结果：
     - 若 `pushed: true`：目标 AGY 已直接唤醒，可直接告知用户。
     - 若 `pushed: false` 且返回了 `pushCommand`：立刻用 `run_command` 执行该 `pushCommand`（例如 `node <plugin_dir>/src/cli.mjs push --id msg_...`），因为终端环境始终带有 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN`，执行后即可 1 秒内原生推送唤醒目标 AGY。
     - 也可直接一步用终端发送并推送：
       ```bash
       node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs send --to <目标仓库或role> --title "<标题>" --body "<正文>"
       ```

---

## 二、收到跨仓库通知后处理并回执

当当前会话被 `[agy-bridge]` 唤醒或由 Hook 注入通知时：

1. 根据消息中的 `messageId`、`changes` 和 `body` 核对当前仓库代码并完成适配修改与验证。
2. 完成后调用 `bridge_reply`（传入 `messageId`、`status: "done"`、`reply`、`filesChanged`）：
   - 若返回 `pushed: false` 且带有 `pushCommand`，同样立刻用 `run_command` 执行 `pushCommand`（或直接运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs reply --id <messageId> --body "..."`），自动把完成回执实时推送唤醒原发送方 AGY。

---

## 三、查看历史与清理

- 查看某条消息及来往线程：调用 `bridge_status`（或 `cli.mjs status --id <msgId>`）
- 查看本地收件箱：`bridge_inbox`（或 `cli.mjs inbox --peer <id> --status all`）
- 清理已完成消息：`node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs clear`

---

## 四、可选：仓库别名配置 `.agy-bridge.json`

如果同一台机器上有多套前端/后端仓库，可在仓库根目录放 `.agy-bridge.json` 固定角色和别名（不放也能用文件夹名自动识别）：

```json
{
  "peerId": "frontend",
  "role": "frontend",
  "aliases": ["web", "admin-ui"],
  "summary": "管理后台前端仓库"
}
```
