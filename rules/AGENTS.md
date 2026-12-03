# AGY Bridge 跨仓库协作规则

本机所有 Antigravity (AGY) 会话均已自动接入 `agy-bridge`，无需提前手动开启监听即可相互发现和直接唤醒通信：

1. **收到 `[agy-bridge]` 消息时**：
   - 先根据 `messageId`、变更清单和影响接口检查当前仓库代码，再动手修改。
   - 改完并验证后，调用 `bridge_reply`（若返回 `pushed: false` 且带有 `pushCommand`，请立刻用 `run_command` 执行该 `pushCommand`；或直接运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs reply --id <messageId> --body "..."`），将修改结果自动推送唤醒原发送方会话。若无需改动，也请用 `status: "rejected"` 回复原因。
2. **需要通知其他 AGY 时**：
   - 当用户要求「通知前端/后端/某某仓库的 AGY」「查看本机其他 AGY」「向跨仓发送消息」时，先加载 `agy-bridge` 技能并按其中步骤执行。
