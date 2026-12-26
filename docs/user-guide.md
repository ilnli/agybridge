# agybridge 使用说明

`agybridge` 让同一台电脑上的 **Antigravity (`agy` CLI / 2.0 桌面端 / IDE)** 和 **Codex (CLI / ChatGPT 桌面端 / VS Code 扩展)** 互相发消息，像两个平等的同事一样异步协作。两边仍然是各自的官方客户端，保留各自独立的登录、模型服务、上下文与权限边界；同时支持桌面端与 IDE 的多对话/多线程共享进程隔离，确保 MCP 与 hooks 正常调用（`agybridge open` 前台接管仍通过终端 CLI 会话打开）。

`agybridge` 只在本机传递消息与核验运行状态，不调用第三方模型，不会替你批准宿主敏感操作，也不会把一方降级为另一方的子代理。

## 一分钟了解

**常见用法（AGY 主窗口 ↔ Codex 后台/前台）：** 在项目目录里打开 `agy` TUI，照常交代任务或明确要求与 Codex 分工（例如“把后端实现和单测交给 Codex，你负责整体架构和前端”）。如果同目录没有已打开的 Codex 窗口，`agybridge` 会自动在后台启动一个专用 Codex App Server 搭档；AGY 通过 `codex.send_message` 发信并调用 `codex.wait_partner` 在后台挂起监听，Codex 完成后通过 `agy.send_message` 回信，**空闲中的 AGY 前台窗口会被自动唤醒并收到完整回复**。

**AGY Orchestrator 双阶段编排与 Codex 子代理：** 当你在 AGY 中使用 Orchestrator（Plan + Execute 双阶段模式）时，`agybridge` 默认启用 `dual` 模式：在 Plan 阶段 AGY 通过只读工具 `codex.consult_partner` 与专用**只读 `plan` Codex**（默认 `gpt-6.3-astra` `xhigh` + `read-only` 沙箱）审查架构与边界（未收到或未读完 Codex 回复前会自动拦截 `exit_plan_mode`）；进入 Execute 阶段后自动路由到 **`execute` Codex**（默认 `gpt-6.2-sol` `xhigh`），并通过 `nxref:msg:<plan_reply_id>` 零拷贝交接规划结论。若希望只保留单个 Codex 搭档复用 Prompt Cache，可通过 `agybridge config set collaboration.orchestrator_mode single` 切换为单配对模式；两种模式下后台 Codex 默认开启原生多代理（`collaboration.codex_subagents = "enabled"`，传 `--enable multi_agent_v2`），支持 Codex 自己用 `spawn_agent` 拉起内部子代理并行协作。

**双向对等协作（Codex 窗口 ↔ AGY 后台/前台）：** 从 Codex 窗口发起协作时，若同目录没有未配对的 AGY 窗口，`agybridge` 可通过 **`agy acp --stdio`** 在后台拉起并托管 AGY 会话，支持 `session/resume` 断线续接、动态切换模型与推理强度（`thought_level`）、ACP 执行模式（`default` / `accept-edits` / `plan`）与细粒度权限对齐（非 `bypass` 源会话绝不静默跳过审批，遇到权限请求时自动转为 `needsHuman` 等待 `agybridge open agy` 前台接管），同时兼容 Antigravity CLI（`~/.gemini/antigravity-cli`）与 Antigravity 2.0 IDE（`~/.gemini/antigravity`）双路径会话历史及本地 `ConversationService` 配对标签自动同步（`agybridge:paired`）。

| 组成部分 | 作用 |
|---|---|
| AGY 插件 (`plugins/agy`) | 通过 `agy plugin install` 安装到 `~/.gemini/config/plugins/agybridge/`，跨 Antigravity CLI、Antigravity 2.0 桌面端与 Antigravity IDE 共享生效，提供 `codex` MCP 服务（含 `wait_partner` 后台常驻唤醒）、生命周期 hooks（`SessionStart`、`PreInvocation` 快捷指令拦截、`PreToolUse` 自动放行 `call_mcp_tool` / `mcp_agybridge_codex_*` 与 `invoke_subagent` `nxref:` 展开、`PostToolUse`、`Stop` 兜底唤醒）、`rules/AGENTS.md` 与 `partner` 技能 |
| Codex 插件 (`plugins/codex`) | 通过 `agybridge-local` 本地市场安装到 Codex，提供 `agy.*` MCP 工具、兼容 hooks 与 `partner` 技能 |
| 本机协调器 | 独立私有目录 `~/.agybridge`（可用 `AGYBRIDGE_HOME` 指定）与 SQLite 持久账本 `agybridge.db`，负责可靠投递、自动唤醒、断线恢复与运行健康监测 |
| `agybridge` 命令 | 安装更新、配对管理、前台接管、搭档模型配置、消息观察与诊断 |

## 环境要求

- **Node.js `>=24`**（需要内置 `node:sqlite`，运行 `node -v` 确认）
- **Antigravity CLI (`agy`)**：已登录（支持 `1.5.14–1.6.4`）
- **Codex CLI (`codex`)**：已登录，支持 `0.164.0–0.179.0`

## 安装、更新与卸载

### 从发行版压缩包安装

解压下载的 `agybridge-<版本>.zip`，在解压后的 `agybridge-<版本>` 目录中执行：

```sh
node agybridge.mjs setup --dry-run   # 预演检查，不写入任何文件
node agybridge.mjs setup             # 正式安装
```

### 从源码目录安装

```sh
npm ci
npm run build:publish
node publish/agybridge.mjs setup
```

安装过程会将独立运行时复制到 `~/.agybridge/runtime/`，为两端官方 CLI 安装插件，并在当前用户可写的 `PATH` 目录（如 `~/.local/bin`）放置 `agybridge` 命令。安装完成后，解压的临时目录可以删除。

### 让插件生效并自检

1. **AGY**：新开 `agy` 窗口，或恢复已有会话（`agy --conversation <会话ID>`，AGY `1.5.16+` 也支持 `agy -r <会话ID>`）加载 `agybridge` 插件。若 AGY `1.6.2+` 的 `/plugin` 提示审核 hooks，请按 `y`/`Y` 确认启用。
2. **Codex**：新开一个会话，在 `/hooks` 中信任 `agybridge` 的 hooks（后台专用 App Server 主路径通过原生接口收信，embedded / 共用 daemon 兼容路径需信任 hooks）。更新插件后重新信任一次即可：`agybridge` 会在后台 Codex 空闲时自动按原会话重启以加载新 hooks（若因配置变更暂时无法按原设置恢复，修好后会自动恢复；不想等可运行 `agybridge unpair` 解除配对，会保留原会话历史但作废未发消息）；用户自行打开的旧 Codex 窗口（包括运行在 Codex 共用后台里、可能需要重启共用后台的窗口）会在 `agybridge status` 中持续列出各自恢复方式，按清单处理即可。
3. **检查状态**：运行 `agybridge doctor` 核对两端 CLI、插件、MCP 与本地 IPC 状态。

### 更新与卸载

```sh
node <新版本目录>/agybridge.mjs update --from <新版本目录>   # 推荐：由新版本自己的安装程序升级（源码构建后运行 node publish/agybridge.mjs update --from publish）
agybridge update --from <新版本目录>                        # 也可直接升级，但使用当前已装版本的安装程序（对更新过程本身的修复在下一次更新生效）
agybridge setup --prepare-only         # 仅在私有目录生成插件文件，不改动 CLI 配置
agybridge uninstall --dry-run          # 预览卸载操作
agybridge uninstall                    # 卸载插件与命令（加 --purge 同时清理私有运行目录）
```

## 常用命令

```sh
agybridge status                                             # 查看所有配对、成员状态与投递计数
agybridge pair                                               # 查看未配对窗口与可接回的历史后台搭档
agybridge pair --agy <ID> --codex <ID> [--role plan|execute] [--replace]  # 手动指定两端配对（可选指定 Orchestrator 槽位）
agybridge pair --restore <原配对ID>                          # 接回已结束的原配对与原会话
agybridge open codex                                         # 在前台临时接管后台 Codex 会话（待刷新 hooks 且空闲时先按原会话重启；关窗后由配对 AGY 询问权限改动）
agybridge open agy [--interrupt]                             # 暂停后台 AGY ACP 并在前台 agy --conversation 接管
agybridge adopt codex [--session <ID>]                       # 将前台关闭后的 Codex 会话转交后台托管
agybridge release codex                                      # 将后台 Codex 会话交还用户窗口
agybridge retire --member <ID>                               # 重新核验并回收已解除配对的残留自有后台
agybridge partner-profile codex|agy [--role plan|execute] [--model <M>] [--effort <E>] [--service-tier <档位>] [--reset]  # 查看或修改后台搭档（或指定 Orchestrator 槽位）模型、推理强度与 Codex 服务档位
agybridge routing [list | show [name] | use <name> | save <name> [描述] | reset | delete <name>] [--global | --project [dir] | --pair/--member/--session <id>] [--repo] [--use] [--json]  # 查看、创建、切换、重置或删除任务分工偏好配置（内置 default、autonomous/auto/negotiate）
agybridge pause / resume / unpair                            # 暂停、恢复或解除当前配对
agybridge restart codex [--result <请求ID>]                  # 空闲时平滑冷重启后台 Codex 运行时，或按请求 ID 只读查询结果
agybridge recover codex --dry-run / --turn <turn ID>         # 查看或显式恢复卡住/失败的后台 Codex 轮次
agybridge recover codex --recycle [--dry-run | --incident <ID> --revision <REV> --reason <原因>]  # 按原会话与设置回收恢复卡死的后台 Codex
agybridge watch [--once] [--json]                            # 实时查看双方消息流与问答状态
agybridge config list / get / set / unset                    # 查看或修改 ~/.agybridge 配置项
agybridge doctor [--current]                                 # 诊断全局安装或当前窗口配对状态
```

### 窗口内快捷指令

在 AGY 或 Codex 对话输入框中可直接输入以下指令：

- `agybridge status` — 查看当前窗口的配对与搭档状态
- `agybridge on [self|agy|codex]` / `agybridge off [self|agy|codex]` — 开启或关闭本窗口/搭档的 `agybridge` 协作
- `agybridge pair` / `agybridge pair <4位配对码>` — 打开原生搭档选择，或使用 4 位配对码完成配对
- `agybridge pickup`（或 `agybridge 收信`）— 手动触发收取待处理消息
- `agybridge config pending` / `agybridge config confirm <确认码>` — 查看或确认模型提交的敏感配置变更提案
- `agybridge routing [list | show [name] | use <name> [global|project|pair] | reset [global|project|pair] | save <name> <描述> | delete <name>]` — 查看或管理自定义任务分工偏好配置（也可直接用自然语言让模型调用 `routing_profile` 工具保存或切换）

## 隐私、可靠性与安全边界

- **本地隔离存储**：所有状态、SQLite 账本与本地连接文件保存在当前用户私有的 `~/.agybridge`（`0700` 权限，可通过 `AGYBRIDGE_HOME` 覆盖），与原项目 `~/.nxbridge` 完全隔离，互不干扰。
- **落盘与认证保护**：关键状态与配置文件经 `fsync` 落盘后再原子替换；本地协调器 IPC 使用 64 位十六进制随机令牌认证，损坏时拒绝连接并可通过 `agybridge update` 安全修复。
- **不越权、不盲重发**：协调器绝不代用户批准宿主权限或敏感配置；投递结果不明（`unknown`）的消息如实标记，绝不自动重放。
