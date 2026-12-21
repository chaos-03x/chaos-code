# Chaos Code 移植及验收清单

Orca 参考提交为 `fd496e64a`。T3 起点为 `337ffc02b`。已完成源码盘点、部分调用链核对与[隔离测试](verification.md)。尚未运行依赖真实模型的评测。本文中的“沿用”表达预期行为。“已实现”必须有 Chaos Code 的实际运行证据。

## 迁移原则

默认复刻 Orca 的个人 Bot 体验。实现者优先复制可移植的源文件、模板、提示词、技能、界面结构和测试，保留来源版本、原有声明及必要的资源清单。分开记录直接复用的文件和针对 T3 的修改。对依赖 Orca 宿主、账号或云服务的代码，逐个验证依赖是否能带过来。直接复用受阻时只替换必要的连接部分。每一项未能迁入的行为都要记录原因，不能静默省去。

- 用户已定的差异包括原生 T3 侧栏加顶部 Bot 与 Worker 视图、按指定 Thread 交接、执行机器可选、原执行机掉线后手动换机、已确认状态不丢失、继续跟踪上游。团队共享暂缓。个人多 Bot 群聊保留。
- 上游已有的触发条件、错误恢复和例外行为也在复刻范围。对话中没有枚举的细节，以固定版本的实现和测试为准。复制前先识别仅面向共享成员、Orca 官方托管或特定系统的部分。
- [源码检查索引](orca-index.md)用于反查遗漏。运行 [audit_orca.py](audit_orca.py) 可重新生成索引。对上游更新先比较方法、场景、模板和依赖变化。静态索引不等于可调用性、用户功能数或等价验收结果。

## 已追踪实例 · 主页的自动化区

截图是 [BotActivityPanel](../../refs/orca/src/renderer/src/components/bots/BotActivityPanel.tsx) 中的一部分。入口在 [BotUpcomingSection](../../refs/orca/src/renderer/src/components/bots/BotUpcomingSection.tsx)，还有全量列表、运行记录、聊天里的工具操作和手机端。不要用两行定时任务代替整个子系统。

| 验收场景 | 参考实现及预期 |
| --- | --- |
| A01　主页内容 | [构造列表](../../refs/orca/src/renderer/src/components/bots/bot-upcoming-rows.ts)按 Agent 能力决定是否显示整理记忆、巡视。还包括常规自动化和一次性等待。不能一律当成可开关的定时任务。 |
| A02　列表变长 | [卡片排序与截断](../../refs/orca/src/renderer/src/components/bots/bot-automation-card.ts:155)优先故障、执行中和临近触发，暂停靠后。五条上限只算常规自动化。内置项与等待不占名额。折叠时仍显示需要处理的异常。 |
| A03　触发与编辑 | [工具指南](../../refs/orca/src/cli/skills/guides/orca-cli/references/automations.md:34)覆盖时间、事件、组合、一次性提醒与截止时间。对照[服务端方法](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:71)验收编辑保留历史、开关、立即运行、取消运行、删除和查看记录。 |
| A04　运行与回报分开 | [目标契约](../../refs/orca/src/shared/automation-bot-target.ts)分别选择用哪段对话执行、结果交给谁、是否唤醒 Bot。独立运行可指定模型，续聊沿用该聊天的 Agent。投递为备注时不多触发一次模型回复。 |
| A05　原会话已关闭 | 用户点名的目标会话不存在时明确失败。允许回退的系统等待回到主聊天。群聊成员离开时[拒绝在原房间继续执行](../../refs/orca/src/main/bots/bot-group-automation-run.ts:36)。不能用统一的主聊天回退覆盖所有场景。 |
| A06　事件与外部投递 | [工具指南的事件规则](../../refs/orca/src/cli/skills/guides/orca-cli/references/automations.md:90)区分原话题回复、另发副本、无副本、无话题和手动运行。事件来自同一讨论时检查合并行为。连接器缺失时不能承诺已开始监听。 |
| A07　等待结束 | [一次性等待](../../refs/orca/src/main/bots/bot-waits.ts)实际执行时有运行记录，未执行即结束要让用户知道原因，关联事项保留结束结果。[等待测试](../../refs/orca/src/main/bots/bot-items-waiting.test.ts:120)还覆盖无事件等待的回查及未回答的问题不被遮蔽。 |
| A08　重启与重复 | [停机补跑](../../refs/orca/src/main/automations/dispatch/automation-restart-catch-up.ts)区分未领取、已派发和已过补跑期限。[重启测试](../../refs/orca/src/main/automations/observation/self-sent-run-restart-recovery.test.ts:93)验证尚未发送的运行只恢复一次，停止、关闭、拒绝过的消息不得复活。 |
| A09　运行归属 | [归属前置条件](../../refs/orca/src/shared/automations/ownership/automation-owner-precondition.ts)和[运行目标](../../refs/orca/src/main/automations/bot-run-target.ts)可作为防止旧环境继续调度的参考。现有逻辑不能单独证明断电后 Bot 可迁移。换机时要验证新旧执行机不会重复运行同一计划。 |
| A10　巡视与整理记忆 | 对照[巡视策略](../../refs/orca/src/main/bots/bot-look-around-policy.ts)、[失败计数](../../refs/orca/src/main/bots/bot-look-around-failures.ts)、[整理恢复测试](../../refs/orca/src/main/bots/bot-memory-tidy-up-failures.test.ts)验证只读巡视、建议的接受和忽略、记忆差异及撤销、连续失败抑制提醒与停用。休眠或额度限制与执行错误分开。 |
| A11　手机和桌面 | [手机自动化页](../../refs/orca/mobile/src/bots/MobileBotAutomationsTab.tsx)与[编辑器](../../refs/orca/mobile/src/automations/BotAutomationEditor.tsx)都在范围内。实测从手机修改、桌面看到结果、再次编辑不会生成第二份计划。 |
| A12　PR 与事项 | 对照 [watch-pr](../../refs/orca/src/cli/skills/guides/orca-cli/references/automations.md:49) 的事件、截止时间和修复后重新等待行为，与 [T3 PR 监听服务](../../chaos-code/apps/server/src/pullRequest/PullRequestWatchService.ts)逐项比较。不能让两个监听者对同一提交重复唤醒。 |

T3 已有 [ScheduledTask 契约](../../chaos-code/packages/contracts/src/scheduledTask.ts)、[调度与 Webhook 服务](../../chaos-code/apps/server/src/scheduledTasks/ScheduledTaskService.ts)、[线程自动化面板](../../chaos-code/apps/web/src/components/chat/ThreadAutomationsPanel.tsx)。对照测试后，建议使用 T3 Scheduler 驱动 Orca 日历计算，细节见[实施分工](execution.md)。A03、A04、A08 仍需完整链路验证。保留普通 T3 任务原来的行为。一个计划只能由一处负责触发。

## 其他模块的覆盖入口

下表是后续实现和审查的起点。每行都需要检查桌面、手机、Agent 可调用动作、数据和失败恢复。尚未完成逐项移植评估。

| 范围 | 上游证据 | 应防止漏掉的行为 |
| --- | --- | --- |
| 创建、模板、导入 | [模板应用](../../refs/orca/src/main/bots/bot-template-create.ts)、[首次运行](../../refs/orca/src/main/bots/bot-first-run.ts)、[重试](../../refs/orca/src/main/bots/bot-kickoff-retry.test.ts)、[导入](../../refs/orca/docs/site/content/docs/bots/import.mdx) | 模板技能和暂停计划、链接创建、失败重试、重复导入保留用户修改 |
| 已有工作 | [主动发现的评测](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-adoption-scenarios.ts:65)、[手动交接](../../refs/orca/src/shared/bots/hand-over-workspace.ts) | 根据工作内容而非名称判断，排除已由其他 Bot 负责的工作，交接失败恢复，适配 T3 的 Thread 粒度 |
| 持续对话 | [主聊天测试](../../refs/orca/src/main/bots/bot-chat-session.test.ts:555)、[排队消息跟随](../../refs/orca/src/main/bots/bot-run-send-follow.ts)、[关支线](../../refs/orca/src/main/bots/bot-side-chat-handover.ts) | 新主聊天激活失败、模型切换、排队请求跟随、尚未结束的工作仍有人接收 |
| 主页与事项 | [需要用户](../../refs/orca/src/shared/bots/bot-now.ts)、[事项操作](../../refs/orca/src/cli/skills/guides/orca-cli/references/items.md)、[交互测试](../../refs/orca/src/shared/bots/bot-item-walk.test.ts) | 问题、审批、登录汇总，评论与附件、转交、暂缓、逐条处理及并发修改 |
| Worker 与协作 | [编排指南](../../refs/orca/src/cli/skills/guides/orchestration.md)、[追问评测](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-scenarios.ts:154)、[投递](../../refs/orca/src/main/bots/bot-mail-chat.ts) | 同一聊天与跨聊天追问、已结束 Worker 的后续任务、回报归属、停止与清理 |
| 群聊 | [群组运行时](../../refs/orca/src/main/bots/bot-group-runtime.ts)、[群聊恢复测试](../../refs/orca/src/main/bots/bot-group-recovery-integrity.test.ts) | 多话题、跨机器成员、交接、退出、停止与迟到报告。与团队成员共享分开 |
| 记忆与工具 | [记忆方法](../../refs/orca/src/main/runtime/rpc/methods/bots-memory.ts)、[工具](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts)、[运行时更新](../../refs/orca/src/main/bots/bot-turn-context.ts) | 历史撤销、项目技能、运行中上下文更新、工具登录失效。外部 MCP 无特殊地位 |
| 连接器 | [本地连接](../../refs/orca/src/main/local-connectors)、[云投递](../../refs/orca/src/main/connector-cloud)、[Telegram](../../refs/orca/src/main/telegram)、[飞书](../../refs/orca/src/main/lark) | 渠道身份、配对、事件合并、原话题回复、静音、失败补发与诊断。先查源码和测试，缺失托管服务时单列替代依赖 |
| 手机与远端 | [手机方法清单](../../refs/orca/src/main/runtime/rpc/server/runtime-rpc-mobile-bot-methods.ts)、[手机 Bot 组件](../../refs/orca/mobile/src/bots)、[T3 迁移](../../chaos-code/apps/server/src/peer/handoff/ThreadHandoff.ts) | 连接通不代表手机能操作 Bot。加入设备离线、状态过期、重连、双端答复与重复投递测试 |

## 下一阶段验收准备

1. 以各模块现成评测、测试和界面样例列出验收用例。对[自动化评测](../../refs/orca/src/cli/bot-automation-eval)和[编排评测](../../refs/orca/src/cli/bot-orchestration-eval)保留输入、模拟世界和判定条件，替换调用 Orca 的驱动。区分模型行为、确定性运行时与真实客户端验收。
2. 先验证三处影响架构的差异。T3 线程交接不改变原项目和正在执行的工作。Bot 状态可在执行机丢失后恢复。自动化及连接器事件在新旧机器间只产生一个有效交办。没有证据时不得承诺已兼容。
3. 按[实施分工](execution.md)推进，每项记录上游路径、复用文件、适配点、未覆盖场景、验证结果和回退方式。普通 T3 工作流作为回归基线。向用户提出的仅限真实新增的体验取舍、外部费用或部署边界。
