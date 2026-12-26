# agybridge 行为说明

面向开发与维护者：说明 `agybridge` 各模块的真实运行机制、协议边界与安全约束。仓库概览见 [README.md](../README.md)，日常安装与命令速查见 [user-guide.md](user-guide.md)。

## 1. 宿主兼容与通信机制

### Antigravity CLI (`agy`) 接入机制

`agybridge` 同时支持 **AGY 前台 TUI** 与 **后台 `agy acp` 托管会话**两种形态：

- **AGY 前台窗口（`mode: "agy-tui"`）**：
  - 通过 `agy plugin install` 安装 `plugins/agy` 插件，向 AGY 注入 `codex` MCP 服务（工具名形如 `mcp_agybridge_codex_*`）、常驻规则 `rules/AGENTS.md`、`partner` 技能及生命周期 hooks（`SessionStart`、`PreInvocation`、`PreToolUse`、`PostToolUse`、`Stop`）。
  - **主唤醒路径（`wait_partner`）**：`mcp_config.json` 将 `wait_partner` 配置为 `eager: true` + `background: "always"` + `timeoutSeconds: -1`。AGY 发出期待回复的 `send_message(..., reply_expected: true)` 后调用 `wait_partner` 立即转入后台挂起并结束当前轮次；当 Codex 发来消息、提出问题或产生需唤醒的运行通知时，协调器立即结算该挂起请求，将消息正文直接唤醒并注入空闲的 AGY 前台窗口。
  - **兜底唤醒与防循环**：若 AGY 未挂起 `wait_partner` 而消息已在收件箱待处理，`Stop` hook（在 `continuationActive !== true` 时）返回 `{"decision": "continue", "reason": ...}` 提示调用 `receive_messages` 取件；`PreInvocation` 在 `wait_partner` 刚唤醒后的短窗口内自动抑制重复控制指令触发。
  - **AGY Orchestrator 双阶段路由与保护**：
    - `collaboration.orchestrator_mode = "dual"`（默认）通过虚拟槽位成员（`Peer.slotOf = rootPeer.id`、`sessionId = "${rootSessionId}#plan"`）为同一 AGY Orchestrator 会话维护完全隔离的 `plan` 与 `execute` 两个 1:1 Codex 配对；`plan` 槽位后台 Codex 默认使用 `partners.codex.plan`（推荐 `gpt-6.3-astra` + `xhigh` + 原生 `sandbox = "read-only"`），`execute` 槽位默认使用 `partners.codex.execute`（推荐 `gpt-6.2-sol` + `xhigh`）。`collaboration.orchestrator_mode = "single"` 则复用单一 Codex 配对并在消息上附加 `agy_phase: "plan" | "execute"` 与只读/执行 `phase_guidance` 信封（保留 Prompt Cache）。
    - AGY 侧新增只读规划工具 `codex.consult_partner`（`readOnlyHint: true`，默认 `agy_phase: "plan"` + `partner_role: "plan"`），且 `send_message` / `ask` / `status` / `receive_messages` / `partner_profile` / `choose_partner` 支持可选 `partner_role: "auto" | "plan" | "execute"`（及 `phase: "plan" | "execute"`）。
    - `PreToolUse` 对 `exit_plan_mode` 施加守卫：若 AGY 家族收件箱仍有未读回信，或仍有未收到回复且未挂起 `wait_partner` 的 `reply_expected` 消息/提问，则拒绝 `exit_plan_mode` 防止规划未吸收 Codex 审查意见就提前切入执行；放行后自动切至 `execute` 阶段，`enter_plan_mode` 或后续新用户指令再切回 `plan` 阶段。`Stop` hook 对 `TERMINAL_STEP_TYPE`（如 `exit_plan_mode`）保留待回复标记。
    - `nxref:msg:<id>` 与 `read_messages` 跨同一 AGY 根会话的 `plan`/`execute` 家族槽位解析，支持将 `plan` Codex 的审查意见零拷贝交接给 `execute` Codex。
  - **工具放行与引用展开**：`PreToolUse` hook 对 `mcp_agybridge_codex_*` 与普通 `invoke_subagent` 返回 `{"decision": "allow"}`；当 `invoke_subagent` / `send_message` / `run_workflow` / `swarm` 含有未加引号/反引号的裸 `nxref:msg:<id>` 或 `nxref:agent:<id>` 时，经 `overwrite` 展开后再放行，引用无效或 hook 逼近 10 秒总时限时均以退出码 `0` 显式输出 `{"decision": "deny"}` 拦截（兼容 AGY `1.5.14–1.5.24` 与 `1.5.25+` 的 fail-open 策略），避免泄露未展开引用。
  - **共享服务模式兼容**：针对 AGY `1.6.x` 的 `agy server` / `--hub` / `remote-control`（共享进程）以及 `acp` / `--worker`，识别并跳过共享进程 cwd 归属，按 `sessionId`（`threadId`）隔离窗口绑定与注册窗口。
  - **子代理识别兼容**：在 AGY `1.5.22+` 优先使用宿主原生传入的 `rootConversationId` 区分根会话与子代理；在旧版 AGY `1.5.14–1.5.21` 自动回退到 transcript 与 `conversation_summaries.db` 识别。

- **后台托管 AGY 会话（`mode: "agy-acp"`）**：
  - 当从 Codex 发起协作且没有现成配对时，协调器通过 `agy acp --stdio` 启动独立后台 AGY 进程，经 JSON-RPC over stdio 完成 `initialize` 与 `session/new`（断线恢复优先走 `session/resume`，不兼容旧版自动回退 `session/load`），并在会话级注入 `codex` MCP 服务与后台协作提示。
  - 协调器直接通过 ACP `session/prompt` 投递 `<partner-message>`，无需 `wait_partner`；收到 `session/update` 时实时同步工具等待状态、模型/推理强度（`model` / `thought_level`）和 token 用量，保留 JSON-RPC 错误码（如 AGY `1.5.23+` 的 `-32602` 参数/模型拒绝与 `-32002` 会话不存在），并在 AGY `1.5.25+` 可选展示 `autoReview` 权限升级原因（旧版缺省时自动忽略）。
  - **前台接管（`agybridge open agy`）**：先安全关闭当前后台 ACP 进程（运行中轮次需显式加 `--interrupt` 中断），再在用户交互终端以 `agy --conversation <会话ID>`（兼容识别 `agy --conversation` / `--resume` / `-r` 前台进程，保留原模型与推理强度）打开同一会话；退出前台后可自动交还后台继续托管。

### Codex CLI 接入与版本兼容

Codex 最低要求 `0.164.0`；更旧或无法核验的版本在 `setup` / `update` 预检阶段直接拒绝。已在隔离协议测试中验证 `0.164.0`、`0.166.0`、`0.171.0`、`0.172.0`、`0.174.0`、`0.177.3`、`0.177.4`、`0.179.0` 等版本（带预发布后缀如 `-dev` 视为未验证）。AGY 支持 `1.5.14–1.6.4`。

按 Codex 运行形态，消息投递分为三类：

1. **agybridge 托管的专用后台 Codex（`--no-daemon app-server`）**：
   - 当 `collaboration.codex_subagents = "enabled"`（默认）时，托管启动自动附带 `--enable multi_agent_v2`（取代已废弃的 `multi_agent`），允许根 Codex 在内部通过 `spawn_agent` 拉起原生子代理并行执行独立子切片（子代理仍仅向父 Codex 汇报，禁止直接调用 `agy.*`）；设为 `host` 时仅沿用宿主自身配置。
   - **压缩历史与唤醒批处理**：支持读取 Codex `0.179.0` 的 `.jsonl.zst` 压缩 rollout（档案与剖面流式解码，缺失历史退避），并对子代理完成唤醒进行持久批处理且不阻塞普通搭档消息投递。
   - **MCP 共享连接加固**：适配 Codex `mcp_connection_sharing` 与 `mcp_lazy_stdio_startup` 稳定特性，传输层先响应 `tools/list`，超限 `PostToolUse` 事件安全跳过，禁用状态按会话线程隔离不污染共享进程。
   - 若后台 Codex 为 Orchestrator `plan` 槽位且 `partners.codex.plan.sandbox = "read-only"`（默认），启动时无论源会话权限类别如何均强制下发 `sandbox: "read-only"` 并做回执核验。
   - 空闲时，协调器通过 `thread/inject_items` 注入成对的 `agy.receive_messages` 调用与结果（带唯一 `call_id`），再以空 `input` 调用 `turn/start` 续跑；忙碌时由 Codex 在 hook 提示下主动调用 `agy.receive_messages` 取件。
   - Linux / WSL 与 Windows 在官方二进制支持 `--ws-auth` 与 `--ws-token-file` 时，优先使用带本地随机令牌认证的回环 WebSocket；macOS 默认使用私有 Unix socket 并严格核验符号链接目标与监听进程代次。
   - 连接握手先以只读 `codex-backend` 获取实际服务端版本，再以一致版本的 `codex-tui` 身份建立工作连接，确保模型请求的原生 originator 与 User-Agent 与官方 TUI 完全一致。
2. **共用后台服务（Codex daemon）**：
   - 协调器只读扫描共用 daemon，绝不停止、重启或修改用户 daemon。
   - 仅当用户在搭档选择或配对码中明确选中该会话、原生线程处于 `idle` 且窗口绑定未变化时，才按严格复核直接唤醒；否则保留消息等待线程自行取件或在输入框执行 `agybridge pickup`。
3. **非本机或 embedded 兼容窗口**：
   - 无法直接挂接持久历史的会话保留在收件箱，通过已信任的 hooks 提示调用 `agy.receive_messages` 取件。

送达证据准则：

- 仅当官方 `thread.path` 持久历史或协议回执确认匹配的 `call_id` / `message_id` 进入上下文时，消息状态才推进为 `contextObserved`（收到关联 `in_reply_to` 回复后推进为 `responded`）；通过 `read_messages` 成功读取已送达的未读入站消息同样记为 `contextObserved`（断连前不标记）以防恢复投递时重复推送。
- 提交中途断连、无法确认对端是否收到时记为 `unknown`（停留超过 30 秒且不在飞行的 `sending` 记录也会收敛为 `unknown`），**绝不自动重发**。

## 2. 配对、换绑与会话转移

- **多组 1:1 并发配对**：同一台机器可同时维护多组独立的 `AGY ↔ Codex` 配对（不同项目目录或不同窗口）。
- **首次配对不静默抢占窗口**：同项目目录中若已存在未配对的对端窗口或可恢复的历史后台搭档，首次发信返回 `selection_required`，由用户明确选择“现有窗口 / 接回历史后台搭档 / 新建后台搭档 / 暂不配对”；仅在没有任何候选且 `collaboration.implicit = "on-demand"` 时，才按需自动新建后台搭档。
- **接回历史后台搭档**：解除配对或换绑后，只要原后台会话的本地历史文件仍可核验存在且未被占用，就可通过搭档选择或 `agybridge pair --restore <原配对ID>` 接回原会话与上下文。
- **Codex 会话在窗口与后台间转移**：
  - `agybridge adopt codex`：将用户关闭窗口后的原 Codex 会话转由后台专用 App Server 接着运行（保留会话 ID、配对与沙箱/审批类别）。
  - `agybridge open codex`：在交互终端临时以前台 TUI 接入后台 Codex（例如处理原生审批），退出后自动归还后台；若打开前后台空闲（或因用户打断而暂停）且已在磁盘上信任新版 hooks 但仍运行旧信任快照，会先按原会话自动重启再接入（保留历史与暂停状态）。若接手窗口内修改了审批方式、审批人或沙箱权限，关窗后会通知配对的 AGY 在正常回复中询问用户保留或改回（未回答按保留处理，不暂停协作；改回在后台空闲时执行，结果未核对清前暂缓投递）。
  - `agybridge release codex`：停止后台托管进程并将会话长期交还用户自行打开。
- **shell wrapper（可选）**：基础 `setup` 不修改任何 shell profile；如需直接敲 `codex resume <ID>` 时自动识别已在后台托管的会话，可显式运行 `agybridge install-wrapper --file <profile> [--shell powershell|bash|zsh]`，随时可通过 `agybridge remove-wrapper` 或 `uninstall` 无损移除。

## 3. 后台搭档模型与权限边界

### 模型、推理强度与服务档位（`partner-profile`）

新建后台搭档时的优先级从高到低为：

1. 创建时显式指定（如 `select_partner` 的 `create` 传入 `model` / `effort` / `service_tier`）；
2. 配置文件中的 `partners.<codex|agy>.model`、`partners.<codex|agy>.effort` 与 `partners.codex.service_tier`；
3. `partners.<codex|agy>.profile_source` 决定的默认来源：
   - `recommended`（默认）：`agybridge` 推荐默认值（后台 Codex 默认 `gpt-6.2-sol` + `xhigh` + `standard` 标准服务档位；后台 AGY 默认 `gemini-4-neon` + `high`），不受宿主全局配置变动影响；
   - `host`：遵循宿主 CLI 当前默认配置；
   - `frozen`：冻结下一个新建后台搭档首次实际生效的宿主配置，后续新建同宿主搭档继续沿用。

服务档位（`service_tier`，仅限 Codex）接受 Codex 档位名并原样转发：`standard` 转为原生 `default`、`fast` 转为原生 `priority`，其余档位（如 `ultrafast`）原样传给 Codex；模型不支持时照原文展示 Codex 报错。模型、推理强度或服务档位的待生效、未核验或不一致仅在 `partner_profile` 状态与 `warnings` 中如实报告（`delivery_held` 始终为 `false`，不再扣留投递）；AGY 不可识别的配置选项记为 `unknown`。运行中可通过命令行 `agybridge partner-profile codex|agy --model <M> --effort <E> [--service-tier <档位>]` 或 MCP 工具 `partner_profile` 在搭档空闲时无损切换；只允许修改 `agybridge` 自有后台搭档，用户自己打开的窗口一律拒绝代改。

### 启动权限准则

- **后台 Codex**：根据配对端权限类别选择启动参数（bypass 类对应 `danger-full-access` + `never`；prompting 类优先 `on-request` + `approvalsReviewer: auto_review`），只通过进程启动参数传递，永不改写用户的 `~/.codex/config.toml`。
- **后台 AGY ACP**：通过 `--stdio` 与会话级参数启动，隔离配置目录通过 `--gemini-dir` 传入；ACP `session/request_permission` 按当前后台会话授权策略响应。

## 4. 运行健康监测、恢复与按成员开关

- **轮次健康与在途工具核验**：协调器持续跟踪双端轮次状态，并结合 Codex 原生 rollout 尾部核查仍在执行的函数/内置工具调用（含 `sleep`、`function_call`、`custom_tool_call`），确认处于工具等待（`waitingTool`）时不误报停滞；若轮次无进展超过阈值或遇到供应商重试（`networkRetrying`）/ 阻断，如实生成只读 `runtime monitor` 事实通知，绝不擅自杀死进程或重发任务。
- **显式轮次恢复（`recover codex`）与冷重启（`restart codex`）**：
  - `agybridge recover codex --dry-run` / `--turn <turn ID>`：由用户在外部交互终端确认后中断卡住的后台轮次或让失败停下的轮次检查进度后继续。
  - `agybridge restart codex`：在后台 Codex 空闲且无在途投递时，按原会话 ID 平滑重启专用 App Server 以加载新版插件、规则或配置；命令开始即输出请求 ID 并最多等待 3 分钟，未结束或无法确认时给出 `agybridge restart codex --result <请求ID>` 只读查询结果，不重复重启。重启前会核验运行时内无其他活跃工作进程（已核实的 MCP 服务及其进程组、Windows 系统控制台与同目录 Codex 原生助手 `codex-code-mode-host` 除外）；重启后若有旧 MCP 进程组未确认退出，会在 `status` 与 `doctor` 中列出进程号，确认退出后自动清除提示。
- **Codex hooks 自动刷新与中断恢复**：当 `setup` / `update` 修改了 Codex 插件缓存或 `agybridge` 程序入口时，自动记录受影响的运行中后台 Codex 与用户自开窗口。对应配置目录在 `/hooks` 重新信任 `agybridge` 后，协调器在后台会话及其子代理/后台终端均空闲时逐个按原会话自动重启（同一时间一个，被打断暂停的会话重启后仍保持暂停，并跳过意外中断残留的半行历史按最后完整记录续跑）；用户自行打开的旧 Codex 窗口不会被自动重启，会在 `agybridge status` 与 `doctor` 中持续列出各自恢复办法直到对应窗口或共用后台退出。若后台因配置缺失等原因暂时无法按原设置恢复，协调器会暂停投递并自动重试，修好配置后自动恢复；不想等待时可运行 `agybridge unpair --member <成员ID>` 解除配对（原会话与历史保留，尚未发出的消息作废）。Windows 未运行 `agybridge bootstrap` 或后台协调器版本尚未接班时，暂停自动重启并在状态中提示前置步骤。
- **结构化搭档问答（`ask` / `answer_question`）**：处理搭档委派的任务遇到歧义时，通过 `ask` 向搭档提问（默认 10 分钟超时），避免后台无人值守会话卡在原生交互提问；需最终用户拍板时可提交 `action: "needs_user"` 交由前台窗口向用户确认。
- **按成员启用/关闭（`on` / `off`）**：关闭期间（`enabled = false`）持久写入 `member-control.json`，协调器、MCP 与 hooks 对该成员停止一切投递、唤醒与自动恢复；关闭可由用户指令或授权的 `set_enabled` 触发，**重新开启（`on`）只接受人工在输入框或独立交互终端亲手执行**。
- **协调器断线自愈提醒（`broker_outage`）**：协调器连续不可达时，由用户窗口原子认领一次诊断提醒（`agybridge doctor` / `agybridge bootstrap`），无界面后台会话不参与认领，同一目录带冷却上限防止循环唤醒。

## 5. 配置文件与落盘保护

`agybridge` 配置位于私有目录（默认 `~/.agybridge`，仅受环境变量 `AGYBRIDGE_HOME` 控制）下的两个 TOML 文件：

| 文件 | 维护方 | 说明 |
|---|---|---|
| `config.toml` | 用户手写 | `agybridge` 永不改写；直接保存后协调器约 1 秒内自动热重载 |
| `config.managed.toml` | `setup` 与 `agybridge config` | 程序维护并经 `fsync` + 目录同步原子替换；手写 `config.toml` 同名键优先级更高 |

主要配置键（`agybridge config list` 可查看完整实时状态）：

| 键名 | 说明 |
|---|---|
| `collaboration.implicit` | `on-demand`（默认，无候选时按需新建后台搭档）或 `never` |
| `collaboration.orchestrator_mode` | `dual`（默认，AGY Orchestrator 拆分为独立只读 `plan` 与 `execute` 两个 Codex 配对）或 `single`（单配对共享上下文并附带 `agy_phase` 信封） |
| `collaboration.codex_subagents` | `enabled`（默认，托管后台 Codex 启动传 `--enable multi_agent_v2` 允许主 Codex 拉起原生子代理）或 `host`（沿用宿主配置） |
| `collaboration.routing_profile` | 全局默认任务分工配置名：`default`（默认，预设 AGY/Codex 擅长分工）、`autonomous`（别名 `auto`/`negotiate`，双方自由协商分工）或 `~/.agybridge/routing-profiles/<name>.md` 中的自定义配置；优先级：`pair` 临时覆盖 > 本地项目绑定（`routing-projects.json`）> 仓库 `.agybridge/routing.md` > 全局配置 |
| `collaboration.compatibility_wake` | `notify`（默认）或 `strict` |
| `collaboration.subagent_send` | `allow-verified`（默认）或 `deny` |
| `collaboration.sync_tip_minutes` | 长时间独自忙碌且搭档空闲时的协作提醒间隔（默认 `30`，`0` 关闭） |
| `collaboration.context_tip_tokens` | 输入侧长上下文提醒阈值数组（默认 `[400000, 600000, 850000]`） |
| `collaboration.idle_notice_minutes` | 搭档空闲但未回复 `reply_expected` 消息的提醒分钟数（默认 `5`，`0` 关闭） |
| `questions.timeout_ms` | 搭档结构化问答超时毫秒数（默认 `600000`） |
| `hosts.{codex,agy}.binary / command / home` | 指定宿主可执行文件路径、wrapper 启动命令数组或配置目录 |
| `hosts.codex.endpoint / auth_token_env` | 连接指定外部 Codex App Server 端点及认证令牌环境变量名 |
| `partners.{codex,agy}.model / effort / profile_source` | 新建后台搭档的默认模型、推理强度及来源策略（`recommended`、`host` 或 `frozen`）；Codex 另支持 `partners.codex.service_tier` 原样转发服务档位，以及 `partners.codex.{plan,execute}.{model,effort,service_tier}` 与 `partners.codex.plan.sandbox`（`read-only` 默认或 `host-default`）为 Orchestrator 双槽位分别配置异构模型与只读沙箱 |
| `retention.*` | 事件、消息历史、归档配对、`nxref` 引用缓存与日志轮转保留上限 |

敏感配置项在独立交互终端可通过 `agybridge config set <key> <value>` 直接修改；若由模型在会话内通过 `config` 工具发起，则只生成待确认提案，必须由用户本人在输入框输入 `agybridge config pending` 查看差异并用 `agybridge config confirm <确认码>` 批准后才会生效。
