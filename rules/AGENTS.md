# AGY Bridge 跨仓库协作规则

本机所有 Antigravity (AGY) 会话（以及接入了同一总线的 Claude Code / Cursor / Codex 会话）均已接入 `agy-bridge`，无需提前手动开启监听即可相互发现和跨仓协作：

1. **收到 `[agy-bridge]` 消息时**：
   - 先根据 `messageId`、变更清单和影响接口检查当前仓库代码，再动手修改。
   - 改完并验证后，调用 `bridge_reply`（若返回 `pushed: false` 且带有 `pushCommand`，请立刻用 `run_command` 执行该 `pushCommand`；或直接运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs reply --id <messageId> --body "..."`），将修改结果自动回传原发送方会话。若无需改动，也请用 `status: "rejected"` 回复原因。
2. **需要通知其他仓库时**：
   - 当用户要求「通知前端/后端/某某仓库的 AGY / Claude Code / Cursor」「查看本机其他会话」「提取当前仓库改动并跨仓发送」时，先加载 `agy-bridge` 技能并按其中步骤执行（可优先用 `bridge_collect_changes` 提取 git 接口变更）。
