# AGY Bridge 跨仓库协作规则

本机所有 Antigravity (AGY) 会话（以及接入了同一总线的 Claude Code / Cursor / Codex 会话）均已接入 `agy-bridge`，无需提前手动开启监听即可相互发现和跨仓协作：

1. **收到 `[agy-bridge]` 消息时**：
   - 先根据 `messageId`、变更清单和影响接口检查当前仓库代码，再动手修改。
   - 改完并验证后，优先调用 MCP 工具 `bridge_reply`（在 CLI 终端中若返回 `pushed: false` 且带有 `pushCommand`，可用 `run_command` 执行该 `pushCommand`；在 Antigravity 2.0 桌面端 GUI 中 `run_command` 受沙箱限制无法写 `~/.agy-bridge`，请直接使用 `bridge_*` MCP 工具，不要在 `run_command` 里直接写 `~/.agy-bridge`）。若无需改动，请用 `status: "rejected"` 回复原因。
2. **需要通知其他仓库时（严禁越界代跑）**：
   - 当用户说「通知 `<其他仓库/项目>` 发布/修改/执行某任务」时，**严禁在当前窗口直接 `cd` 到对方仓库目录代替对方执行命令或修改对方代码**！
   - 必须先加载 `agy-bridge` 技能，通过 `bridge_send`（或 `cli.mjs send`）把任务投递并原生唤醒目标仓库自己的会话去执行。
