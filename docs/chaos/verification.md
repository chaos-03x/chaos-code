# Orca 与 T3 的隔离验证

在本机 Mac 上从两个 Git 提交重新导出源码，以独立的用户目录、临时目录和依赖运行 Vitest。应用仓库未修改。结果记录在 [verified.json](checks/verified.json)，其中列出了每个文件实际通过的用例数。

| 来源 | 测试文件 | 通过 | 主要范围 |
| --- | ---: | ---: | --- |
| Orca 原测试（上游基线） | 113 | 953 | Orca 上游自测：模板、交接、主页、事项、自动化、会话、群聊恢复等选定模块（仅证明 Orca 基线行为，非 T3 集成测试） |
| T3 原测试（上游基线） | 4 | 23 | Scheduler、日历计算、Webhook 条件与模板（仅证明 T3 基线行为） |
| 新增验证 | 3 | 12 | 模板落盘与失败清理请求、列表排序、工作区回滚、日历差异、T3 调度接入、`receipt-boundary.test.ts`（2 项，实证同库重启去重、跨库同 ID 可重插） |
| 合计 | 120 | 988 | 本次选定的用例均通过，无跳过 |

这批结果不是产品端到端验收。没有启动已安装的 T3 或 Orca，没有调用付费模型、实际外部平台、真实手机或第二台机器。没有运行 Orca 两个依赖模型的 eval，也未做生产构建或完整类型检查。

## 能直接用于决策的证据

1. **模板和技能可优先迁入。** [模板测试](checks/parity.test.ts)对 24 份内置模板调用原有打包与写入代码，核查所选技能、事件建议和计划。目录含 13 份技能。真实写入发生在临时目录。计划创建用回调记录，MCP 配置路径被设为一旦误用就失败。注入计划写入失败后检查请求移除半成品 Bot，不声称已测真实存储清理。
2. **主页沿用现成规则。** 用 8 条常规自动化、一次等待和两项内置任务构造场景。五条上限只计常规自动化，失败和运行中的项先展示，内置项与等待保留。参考实现中整理记忆对所有 Bot Agent 可用，巡视只对 Claude 和 Codex 开放。新增 Provider 要单独验证只读能力。
3. **保留 Orca 的日历规则。** 16 条内置计划中 14 条能映射到一条 T3 固定时间规则。对这 14 条分别比较上海、洛杉矶、UTC 三个时区，在春季转时、秋季转时和跨年三个起点各比较后续 8 次名义触发时间，共 1,008 个时间点一致。这个检查没有比较实际发起时刻、错过后的补跑和错峰延时。
4. **两条计划不可简化为单个固定时间。** [工单分诊](../../refs/orca/src/shared/bots/bot-template-catalog/support.ts:21)要求每个工作日 9 至 17 点每两小时一次。[积压事项清理](../../refs/orca/src/shared/bots/bot-template-catalog/planning.ts:99)要求每月首日 9 点。[组合验证](checks/clock-bridge.test.ts)用真实 T3 Scheduler、Orca 日历和测试时钟，分别跨过周五末次和月初触发点，检查前一轮未触发、到期一轮触发、下一轮不重复，以及下个时间正确。测试用内存记录接收结果，没有实际派工。
5. **计划时区要持久化。** 在同一基准时刻，设为上海工作日 9 点的计划与在 UTC 执行机上重新解释为当地 9 点的计划相差 8 小时。T3 的 [timeZone 字段](../../chaos-code/packages/contracts/src/scheduledTask.ts:333)表示服务器所在时区。应保存用户创建规则时的时区。
6. **恢复和等待有可复用的行为测试。** 已运行[重启后仅恢复一次](../../refs/orca/src/main/automations/observation/self-sent-run-restart-recovery.test.ts:93)、[关闭支线后移交](../../refs/orca/src/main/bots/bot-side-chat-handover.test.ts:248)、[等待结束与取消竞争](../../refs/orca/src/main/bots/item-wait-ended.test.ts:407)、[重启后补跑与卡死恢复](../../refs/orca/src/main/automations/automation-run-hang-recovery.test.ts:333)。它们验证 Orca 的原有逻辑，移植后要对 T3 的实现重放。
7. **T3 命令回执仅限单库作用域（[receipt-boundary.test.ts](checks/receipt-boundary.test.ts)）。** 直接运行 T3 真实的 `CommandReceiptStoreV2` 实证：同一 `commandId` 在原库重启后会被识别并保留原目标线程（冲突插入被忽略）；但在另一台执行环境的数据库上，同一 `commandId` 会再次插入成功。因此换机或离线恢复时，不能把结果不明的动作重绑到新环境盲发，必须通过双库 Outbox 与核查对账收口。

## 复跑

在工作区根目录运行以下命令。需要 Node 24、npm、Git、tar 与 Python 3。首次运行需要从 npm 获取锁文件对应的依赖。

```sh
python3 playground/chaos-code-design/checks/verify.py
```

[运行脚本](checks/verify.py)使用锁定的两个提交。测试配置见 [vitest.config.mjs](checks/vitest.config.mjs)。临时目录退出即清理，所有测试均通过才刷新结果文件。Orca 启动的 SQLite 测试 Worker 是 CommonJS，临时文件夹需与 ESM 工程并列，不能嵌入其中。第一次全量复跑暴露了这一隔离问题，修改目录布局后重新完整运行通过。
