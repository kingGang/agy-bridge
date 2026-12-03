<div align="center">
  <img src="./assets/logo.svg" alt="AGY Bridge Logo" width="88" height="88" />
  <h1>AGY Bridge (<code>agy-bridge</code>)</h1>
  <p><strong>零配置、零第三方依赖的 Google Antigravity (AGY) 跨仓库实时通信插件</strong></p>
  <p>
    简体中文 | <a href="./README.en.md">English</a>
  </p>
</div>

---

## 一、为什么需要 `agy-bridge`？

在前后端分离、微服务或多仓库协作开发时，开发者常常同时在多个目录打开独立的 **Antigravity (AGY)** 窗口（例如一个窗口在写 Go/Java 后端仓库，另一个窗口在写 React/Vue 前端仓库）。

传统做法痛点很明显：
- 后端改完接口字段、路径或错误码后，需要人工整理说明再复制粘贴给前端 AGY；
- 普通的本地消息队列要求接收端**先手动开启后台监听**，一旦忘了开就无法实时唤醒。

**`agy-bridge` 的目标**：让本机所有 AGY 会话**默认互通、无需预先手动监听**——后端 AGY 一句话就能扫描到前端仓库对应的 AGY 会话并直接原生唤醒对方改代码；前端改完后，再自动把改动说明和变更文件列表推回后端 AGY，形成完整闭环。

---

## 二、核心特性

- **零第三方依赖**：纯 Node.js ESM（`>= 20.0.0`）实现，无需 `npm install`。
- **零配置全本机自动发现**：通过 `ConversationService/ListConversations` 与 `agy agentapi get-conversation-metadata` 自动发现本机所有已打开或最近活跃的 AGY 仓库及其最新 `conversationId`（自动过滤子 Agent 会话，且不会用同仓旧会话覆盖新会话）。
- **原生实时唤醒**：通过 `agy agentapi send-message` 原生推送消息并触发目标会话的 Reactive Wakeup，**不需要接收端先挂载后台轮询脚本**。
- **离线收件箱 + Hook 防重注入兜底**：若目标仓库尚未打开任何 AGY 会话，消息以 `pending` 状态暂存在本地总线（默认 `~/.agy-bridge/messages/`）；下次在该仓库打开 AGY 或发起对话时，由 `SessionStart` / `PreInvocation` 生命周期钩子自动注入上下文；已原生推送的消息标记为 `pushed`，钩子绝不重复注入。
- **双向回执闭环**：接收端处理完后调用 `bridge_reply`（或 `cli.mjs reply`），自动标记原消息 `done`/`rejected` 并将回执实时推回原发送方会话。
- **多端兼容**：支持 Antigravity CLI、Antigravity App 与 Antigravity IDE，提供 Windows（PowerShell 目录联接）与 macOS/Linux（Bash 软链）安装脚本，也可通过 `agy plugin install` 标准安装。

---

## 三、架构与通信流程

```mermaid
flowchart LR
    BE["后端 AGY<br/>(例如 backend-api)"] -->|"1. bridge_list_peers / discover"| LS["Antigravity Language Server<br/>(ConversationService + agentapi)"]
    BE -->|"2. bridge_send / cli.mjs send"| BUS["本地消息总线<br/>~/.agy-bridge/<br/>(peers/ + messages/ + events.log)"]
    LS -->|"发现目标 conversationId"| BUS
    BUS -->|"3a. 目标会话存在<br/>agentapi send-message 原生唤醒<br/>(状态: pending -> pushed)"| FE["前端 AGY<br/>(例如 web-admin)"]
    BUS -.->|"3b. 目标尚未开启会话<br/>SessionStart / PreInvocation Hook<br/>下次打开自动注入 (状态: delivered)"| FE
    FE -->|"4. 改代码并验证后<br/>bridge_reply / cli.mjs reply<br/>自动推回发送方"| BE
```

---

## 四、快速安装

### 前置要求

- **Node.js `>= 20.0.0`**
- **Google Antigravity (`agy`)** 已安装且本机可用

### 方式一：标准插件命令安装（推荐）

```bash
git clone https://github.com/kingGang/agy-bridge.git
agy plugin install ./agy-bridge
```

### 方式二：开发模式挂载（本地修改源码即时生效）

将仓库克隆到任意固定目录后，通过联接/软链挂载到 `~/.gemini/config/plugins/agy-bridge`：

**Windows (PowerShell)：**
```powershell
git clone https://github.com/kingGang/agy-bridge.git
powershell -ExecutionPolicy Bypass -File .\agy-bridge\scripts\install.ps1
```

**macOS / Linux (Bash)：**
```bash
git clone https://github.com/kingGang/agy-bridge.git
bash ./agy-bridge/scripts/install.sh
```

### 验证安装

```bash
agy plugin list
agy plugin validate --strict ~/.gemini/config/plugins/agy-bridge
```

确认输出包含 `agy-bridge (enabled, 0.2.0)` 及 `skills 1 · rules 1 · hooks 1 · mcpServers 1`。

> 新开（或重启）各仓库的 AGY 会话即可自动加载该插件的 MCP 工具、生命周期 Hooks 与协作规则。

---

## 五、实战使用场景

### 场景 1：后端改完接口，一句话通知前端修改并收回执

1. 在**后端仓库**的 AGY 会话里，你刚新增了字段或调整了接口路径，直接对它说：
   > 「用 `agy-bridge` 扫描本机 AGY 会话，把刚才 `/api/v1/orders/:id` 新增 `trackingNo` 字段和状态枚举的改动通知给前端仓库 `web-admin`。」
2. 后端 AGY 会自动：
   - 发现 `web-admin` 对应的仓库路径和当前最新 `conversationId`；
   - 发送结构化变更通知，并原生调用 `agentapi send-message` 直接唤醒 `web-admin` 会话。
3. **前端仓库**的 AGY 会自动醒来，上下文里已包含 `[agy-bridge]` 通知与 `messageId`：
   - 它会核对前端 TypeScript 类型与页面请求代码，完成修改并跑构建/测试；
   - 完成后调用 `bridge_reply`（附带修改摘要和 `filesChanged`），自动把回执推送回后端 AGY。

### 场景 2：前端当时还没开 AGY（离线队列自动兜底）

如果发消息时你还没有打开前端仓库的 AGY：
- 消息会安全地以 `status: "pending"` 留在 `~/.agy-bridge/messages/`；
- 当你稍后在前端仓库启动 AGY（或发送第一条消息）时，`SessionStart` / `PreInvocation` Hook 会自动把积压通知通过 `systemMessage` 注入给前端 AGY，并将其状态标记为 `delivered` 防止重复提示。

### 场景 3：同时协作 3 个以上仓库（用 `.agy-bridge.json` 固定角色与别名）

默认情况下，`agy-bridge` 直接使用文件夹名称（例如 `mall`、`web-admin`、`mobile-app`）自动路由。如果你的仓库目录名不够直观，或有多个同类型仓库，可以在仓库根目录放置可选的 `.agy-bridge.json`（不放也能正常工作）：

```json
{
  "peerId": "web-admin",
  "role": "frontend",
  "aliases": ["frontend", "admin-ui", "管理后台"],
  "summary": "React + TypeScript 运营管理后台"
}
```

路由解析优先级依次为：`peerId` → `conversationId`（含历史 `knownConversations`）→ 规范化 `repoPath` → `repoName` → `aliases` → `role`（同角色多个节点时优先选活跃或最新会话）。

---

## 六、完整参考手册

### 1. MCP 工具（`agy-bridge`）

插件通过 Stdio MCP Server 暴露以下 6 个工具：

| 工具名 | 必填参数 | 可选参数 | 功能说明 |
|---|---|---|---|
| `bridge_list_peers` | 无 | 无 | 列出本机所有 AGY 节点（若当前进程带有 LS 环境变量则先自动触发 `discoverAndSyncPeers`），返回角色、路径、`conversationId` 及各状态消息计数；若 MCP 进程无 LS 环境变量，会附带 `discoverCommand` 供终端执行。 |
| `bridge_register` | `peerId`, `role`, `repoPath` | `aliases`, `summary` | 显式登记或更新当前仓库的身份、角色、别名与职责描述。 |
| `bridge_send` | `to`, `title`, `body` | `from`, `kind`, `priority`, `changes` | 发送结构化通知或变更请求。若环境可用则直接原生推送并标记 `pushed`；若 MCP 进程无 LS 环境变量但目标有 `conversationId`，则返回 `pushCommand`；若目标暂无会话，则保留 `pending` 进离线队列。 |
| `bridge_inbox` | `peer` | `status`, `markDelivered` | 查询指定节点收件箱（`status` 可选 `pending` / `delivered` / `pushed` / `done` / `rejected` / `all`）。 |
| `bridge_reply` | `messageId`, `reply` | `status`, `filesChanged`, `from` | 将收到的消息标记为 `done` 或 `rejected`，并自动生成一条 `kind: "reply"` 消息回传给原发送方（同样支持自动原生推送或返回 `pushCommand`）。 |
| `bridge_status` | 无 | `messageId`, `threadId`, `limit` | 查询指定消息及其完整往来回复线程，或查看最近 `limit` 条消息（默认 `20`）。 |

### 2. CLI 命令参考

脚本位于插件目录 `src/cli.mjs`（全局安装后路径为 `~/.gemini/config/plugins/agy-bridge/src/cli.mjs`）：

| 命令 | 示例 | 说明 |
|---|---|---|
| `discover` | `node .../src/cli.mjs discover [--limit 25]` | 扫描 Antigravity `ListConversations` 并同步本机所有仓库会话到本地 `peers/`。 |
| `peers` | `node .../src/cli.mjs peers` | 查看当前已登记的节点与积压计数。 |
| `send` | `node .../src/cli.mjs send --to web --title "新增字段" --body "..." [--from backend] [--kind change_request] [--priority high] [--no-push]` | 写入总线并默认尝试自动发现 + 原生推送唤醒目标 AGY；传 `--no-push` 仅写入离线队列。 |
| `push` | `node .../src/cli.mjs push --id msg_xxx [--to-conversation <uuid>]` | 对已写入总线但尚未推送的消息补发原生唤醒推送（MCP 返回的 `pushCommand` 即调用此命令）。 |
| `reply` | `node .../src/cli.mjs reply --id msg_xxx --body "已完成适配" [--status done\|rejected] [--no-push]` | 回执消息并自动原生推送回原发送方会话。 |
| `inbox` | `node .../src/cli.mjs inbox --peer web [--status all] [--mark-delivered]` | 查看指定节点收件箱。 |
| `status` | `node .../src/cli.mjs status [--id msg_xxx] [--thread <tid>] [--limit 20]` | 查看消息状态与线程详情。 |
| `clear` | `node .../src/cli.mjs clear [--all]` | 默认仅清理已完成（`done`/`rejected`）消息；加 `--all` 清空全部消息。 |
| `wait` | `node .../src/cli.mjs wait --peer frontend [--timeout 600]` | 兼容旧模式的阻塞等待器（`fs.watch` + 500ms 轮询兜底），正常情况下已无需使用。 |

### 3. 生命周期 Hooks 与防重复机制

`hooks.json` 在 `SessionStart` 与 `PreInvocation` 两个生命周期节点执行 `node src/hook.mjs`：
1. 读取 stdin 中的 `conversationId`、`workspacePaths`、`cwd` 并调用 `registerPeer`，保留用户已自定义的 `peerId`/`role`/`aliases`；
2. 仅查询该节点状态为 **`pending`** 的离线消息并立即标记为 **`delivered`**；
3. 若存在消息，通过 `injectSteps: [{ systemMessage: { systemMessage: "..." } }]` 注入本轮上下文；否则输出 `{}`；
4. 任何异常均兜底输出 `{}` 并以 `0` 退出，绝不阻塞或中断正常对话。

### 4. 数据存储结构

默认数据目录为 `~/.agy-bridge`（可通过环境变量 `AGY_BRIDGE_DIR` 自定义，测试与多实例隔离非常方便）：

```text
~/.agy-bridge/
├── peers/
│   └── <safePeerId>.json       # 每个仓库/节点一份原子 JSON（含最新与历史 conversationId）
├── messages/
│   └── <epochMs>_<msgId>.json  # 每条消息一份原子 JSON（Windows rename 重试保障原子性）
└── events.log                  # NDJSON 审计日志（peer_register / message_send / message_pushed / ...）
```

---

## 七、常见问题与排障（FAQ）

1. **为什么调用 `bridge_list_peers` 返回 `livePushAvailable: false`？**
   - 因为部分客户端拉起的独立 MCP Server 进程不会继承 `ANTIGRAVITY_LS_ADDRESS` 和 `ANTIGRAVITY_CSRF_TOKEN`；而在 AGY 内部通过 `run_command` 启动的终端命令一定会带这两个变量。遇到这种情况时，按返回的 `discoverCommand` / `pushCommand` 用终端执行一次 `cli.mjs` 即可完成实时扫描与唤醒（`rules/AGENTS.md` 和 `SKILL.md` 已引导 Agent 自动这样处理）。
2. **同一个仓库开过多个历史对话，消息会发到旧对话里吗？**
   - 不会。`discoverAndSyncPeers` 会按 `updateTime` 降序同步，当同仓库存在更新的对话时，旧对话仅记录进 `knownConversations`，不会覆盖主 `conversationId`。你也可以直接在 `--to` / `to` 里指定目标对话的 UUID 精确投递。
3. **如何排查投递失败或查看历史记录？**
   - 运行 `node ~/.gemini/config/plugins/agy-bridge/src/cli.mjs status` 查看消息状态（`pending` / `pushed` / `delivered` / `done`）；
   - 查看 `~/.agy-bridge/events.log` 中的时间线审计日志。
4. **如何卸载？**
   - 若用 `agy plugin install` 安装：`agy plugin uninstall agy-bridge`
   - 若用开发脚本挂载：
     - Windows：`powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1`
     - macOS / Linux：`bash ./scripts/uninstall.sh`

---

## 八、本地测试与校验

```bash
# 运行全部自动化测试（涵盖节点路由、离线队列、实时唤醒、Hook 防重、模拟 LS 发现/推送、MCP Stdio 全流程）
npm test

# 使用 Antigravity CLI 严格校验插件清单与全部组件
agy plugin validate --strict .
```

## License

[MIT](./LICENSE)
