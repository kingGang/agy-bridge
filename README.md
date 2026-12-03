<div align="center">
  <img src="./assets/logo.svg" alt="AGY Bridge Logo" width="88" height="88" />
  <h1>AGY Bridge (<code>agy-bridge</code>)</h1>
  <p><strong>零配置、零依赖的跨仓库多端 AI Agent 实时通信桥梁</strong></p>
  <p>支持 Google Antigravity (AGY) · Claude Code · Cursor · Codex CLI · Copilot</p>
  <p>
    简体中文 | <a href="./README.en.md">English</a>
  </p>
</div>

---

## 一、为什么需要 `agy-bridge`？

在微服务或前后端分离开发中，我们经常在不同目录打开多个 AI 编程工具窗口——例如后端仓库用 **Antigravity (AGY)** 或 **Claude Code**，前端仓库用 **AGY** 或 **Cursor**。

每次后端改动接口字段、路由或返回值，都要人工总结一遍再复制到前端窗口，既繁琐又容易漏字段。

**`agy-bridge`** 在本机建立了一条纯 Node.js（零第三方依赖）的跨仓库协作总线（`~/.agy-bridge`）：
- **同工具互通**：本机所有 AGY 窗口默认自动发现、无需目标窗口提前开监听即可原生推送唤醒；
- **跨工具互通**：AGY ↔ Claude Code ↔ Cursor ↔ Codex CLI 之间同样可以通过统一 MCP 工具、Git 变更提取器和生命周期 Hook 协同修改代码并自动回执。

---

## 二、多端支持矩阵

| Agent / IDE | MCP 工具 (7 个) | 自动发现 / 登记 | 自动上下文注入 (Hook) | 主动实时唤醒 | 一键配置命令 |
|---|---|---|---|---|---|
| **Google Antigravity (AGY)** | ✅ 完整支持 | ✅ `ConversationService` 全量扫描 + Hook | ✅ `SessionStart` + `PreInvocation` | ✅ 原生 `agentapi send-message` | `agy plugin install ./agy-bridge` |
| **Claude Code** | ✅ 完整支持 | ✅ Hook 自动登记 `session_id` | ✅ `SessionStart` + `UserPromptSubmit` | ✅ 可选 `--wake-claude` (`claude -r`) | `node scripts/setup-agent.mjs --target claude-code --apply` |
| **Cursor** | ✅ 完整支持 | ✅ MCP `bridge_register` | ℹ️ 通过 `bridge_inbox` 拉取 | ℹ️ 共享总线 + Web 看板 | `node scripts/setup-agent.mjs --target cursor --apply` |
| **Codex CLI / Copilot** | ✅ 完整支持 | ✅ MCP `bridge_register` | ℹ️ 通过 `bridge_inbox` 拉取 | ℹ️ 共享总线 + Web 看板 | `node scripts/setup-agent.mjs --target codex` |

---

## 三、架构与通信流程

```mermaid
flowchart LR
    BE["发送方 Agent<br/>(AGY / Claude Code / Cursor)"] -->|"1. bridge_collect_changes<br/>提取 Git 接口变更"| DIFF["Git Diff 分类器<br/>(api_contract / backend_route / schema)"]
    DIFF -->|"2. bridge_send / cli.mjs send"| BUS["本地消息总线 ~/.agy-bridge/<br/>(peers/ + messages/ + events.log)"]
    BUS -->|"3a. 目标是 AGY<br/>agentapi send-message 原生唤醒"| AGY_FE["接收方 AGY"]
    BUS -.->|"3b. 目标是 Claude Code<br/>SessionStart / UserPromptSubmit 注入<br/>(或 --wake-claude 主动拉起)"| CC_FE["接收方 Claude Code"]
    BUS -.->|"3c. 目标是 Cursor / Codex / 离线<br/>MCP bridge_inbox + Web 看板"| OTHER["接收方 Cursor / Codex"]
    AGY_FE & CC_FE & OTHER -->|"4. 改代码并验证后<br/>bridge_reply 自动回执"| BE
    BUS <-->|"SSE 实时推送"| UI["本地 Web 看板<br/>127.0.0.1:3789"]
```

---

## 四、快速安装

### 前置要求

- **Node.js `>= 20.0.0`**（零第三方 npm 依赖，无需 `npm install`）

### 1. Google Antigravity (AGY)

**方式 A：标准插件命令安装（推荐）**
```bash
git clone https://github.com/kingGang/agy-bridge.git
agy plugin install ./agy-bridge
```

**方式 B：开发模式同步安装（自动移除旧 Junction 并同步真实插件目录，兼容 Windows 实时热加载）**
- Windows (PowerShell)：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\agy-bridge\scripts\install.ps1
  ```
- macOS / Linux (Bash)：
  ```bash
  bash ./agy-bridge/scripts/install.sh
  ```

> **多终端窗口实时渲染机制（v0.4.0+）**：在 Windows / 多终端 CLI 下，每个 `agy` 终端进程拥有独立的本地 Language Server 端口。`agy-bridge` 通过 `SessionStart` / `PreInvocation` Hook 自动在每个终端内按需拉起内存级 `watch-self --foreground` 守护任务（零凭证落盘），确保跨窗口通知直接在**目标终端自己的 TUI 屏幕**上实时流式渲染，不会在发送方后台静默偷跑。

校验插件状态：
```bash
agy plugin list
agy plugin validate --strict ~/.gemini/config/plugins/agy-bridge
```

### 2. 接入 Claude Code / Cursor / Codex / Copilot

使用内置一键配置器（默认仅打印配置，加 `--apply` 自动合并写入用户配置并生成 `.bak` 备份）：

```bash
# 为 Claude Code 安装 SessionStart + UserPromptSubmit 钩子，并打印 claude mcp add 命令
node scripts/setup-agent.mjs --target claude-code --apply

# 为 Cursor 写入 ~/.cursor/mcp.json
node scripts/setup-agent.mjs --target cursor --apply

# 打印 Codex CLI 或 Copilot 配置片段
node scripts/setup-agent.mjs --target codex
node scripts/setup-agent.mjs --target copilot
```

---

## 五、实战使用场景

### 场景 1：后端改完接口，自动提取 Diff 并唤醒前端

1. 在后端仓库对 Agent 说：
   > 「用 `bridge_collect_changes` 提取刚才改动的接口文件，并通过 `agy-bridge` 通知前端仓库 `web-admin` 同步修改。」
2. 后端 Agent 会自动扫描工作区变更（识别 `api_contract` / `backend_route` / `schema_model`），发现 `web-admin` 的当前会话并投递结构化变更单。
3. 若前端用 **AGY**，会直接原生唤醒修改并自动 `bridge_reply` 回传结果；若前端用 **Claude Code**，下一次交互（或加 `--wake-claude`）会自动注入上下文；若用 **Cursor**，调用 `bridge_inbox` 即可接单处理。

### 场景 2：打开本地可视化实时看板

想直观查看本机注册了哪些仓库（AGY / Claude Code / Cursor）、消息处于 `pending` / `pushed` / `delivered` / `done` 哪种状态，或手动发送一条测试通知：

```bash
node src/cli.mjs ui
# 浏览器打开 http://127.0.0.1:3789 （基于 SSE 实时刷新，仅监听本机回环地址）
```

### 场景 3：用 `.agy-bridge.json` 固定多仓库角色与别名

在仓库根目录可选放置 `.agy-bridge.json`（不放也能通过文件夹名自动路由）：

```json
{
  "peerId": "web-admin",
  "role": "frontend",
  "aliases": ["frontend", "admin-ui", "管理后台"],
  "summary": "React + TypeScript 运营管理后台"
}
```

---

## 六、完整参考手册

### 1. MCP 工具（共 7 个）

| 工具名 | 必填参数 | 可选参数 | 功能说明 |
|---|---|---|---|
| `bridge_list_peers` | 无 | 无 | 列出本机所有节点（若带 LS 环境则先自动同步 AGY 会话），包含 `agentType`、路径、会话 ID 与计数。 |
| `bridge_register` | `peerId`, `role`, `repoPath` | `aliases`, `summary`, `agentType` | 显式登记当前仓库节点身份。 |
| `bridge_collect_changes` | 无 | `repoPath`, `baseRef` | 采集当前 Git 工作区或指定分支 Diff，自动按接口契约/后端路由/数据模型/前端 UI 分类。 |
| `bridge_send` | `to`, `title`, `body` | `from`, `kind`, `priority`, `changes`, `wakeClaude` | 发送消息并根据目标 `agentType` 自动选择 AGY 原生推送、Claude Hook/Resume 或 MCP 收件箱。 |
| `bridge_inbox` | `peer` | `status`, `markDelivered` | 查询指定节点收件箱（`pending` / `delivered` / `pushed` / `done` / `rejected` / `all`）。 |
| `bridge_reply` | `messageId`, `reply` | `status`, `filesChanged`, `from`, `wakeClaude` | 标记原消息完成/拒绝并向原发送方回传回执。 |
| `bridge_status` | 无 | `messageId`, `threadId`, `limit` | 查看指定消息及其往来回复线程，或最近 `limit` 条消息。 |

### 2. CLI 命令参考（`src/cli.mjs`）

| 命令 | 说明 |
|---|---|
| `discover [--limit 25]` | 扫描 Antigravity `ListConversations` 并同步本机所有 AGY 仓库会话。 |
| `peers` | 查看所有已登记节点（AGY / Claude Code / Cursor 等）。 |
| `watch-self [--foreground]` | 为当前 AGY 终端窗口启动内存级实时监听守护进程（Hook 会在首次交互时自动拉起）。 |
| `bind --peer <id> --conversation <uuid>` | 将某仓库显式固定绑定到指定活跃会话窗口。 |
| `diff [--repo <path>] [--base <ref>]` | 提取 Git 改动并按文件类型分类输出 JSON。 |
| `send --to <target> --title <t> --body <b> [--no-push] [--wake-claude]` | 发送消息并按目标适配器自动推送或入队。 |
| `push --id <msgId> [--to-conversation <convId>] [--wake-claude]` | 对总线中已有消息触发一次主动推送唤醒。 |
| `reply --id <msgId> --body <b> [--status done\|rejected] [--wake-claude]` | 回执消息并推送回原发送方。 |
| `inbox --peer <id> [--status pending\|all] [--mark-delivered]` | 查询收件箱。 |
| `status [--id <msgId>] [--thread <tid>] [--limit 20]` | 查看消息与线程状态。 |
| `ui [--port 3789]` | 启动本地 HTTP + SSE 实时看板（`127.0.0.1`）。 |
| `clear [--all]` | 清理已完成（或全部）消息。 |

---

## 七、打包通用 Skill（用于 Agensi.io 等 `SKILL.md` 市场）

仓库内置了打包脚本，可生成自包含、无外部依赖的通用 Skill 目录（适配 Claude Code / Cursor / Codex / Copilot / Antigravity）：

```bash
npm run build:skill
# 生成产物位于 dist/agensi-skill/cross-agent-bridge/
```

---

## 八、Antigravity 官方 Marketplace 上架资料

已将官方 Partner Intake 表单所需字段与检查清单整理在 [docs/MARKETPLACE_SUBMISSION.md](./docs/MARKETPLACE_SUBMISSION.md)。

## 九、测试与校验

```bash
# 运行全部自动化测试
npm test

# 使用 Antigravity CLI 进行严格插件校验
agy plugin validate --strict .
```

## License

[MIT](./LICENSE)
