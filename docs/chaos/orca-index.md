# Orca Bot 源码检查索引

Orca `fd496e64a2379bba808e2b28e904dcfed419b9b9`，Chaos Code `337ffc02b922a9bd2ea331e181cb44304026e5a1`。由 [audit_orca.py](audit_orca.py) 从检出文件生成。

检查范围为服务端 RPC 方法目录中直接写出的五类方法名、手机 Bot 路由清单、两套评测的场景文件、模板与技能。动态注册、其他命名空间和仅在界面存在的动作未必出现。下面是定位入口，不能据此判断功能已交付或手机一定有对应界面。

服务端字面量方法名共 308 个。[手机端专用路由清单](../../refs/orca/src/main/runtime/rpc/server/runtime-rpc-mobile-bot-methods.ts) 共 142 个名字。手机栏中的空白仅表示此专用清单未列出，其他通用路由另查。

## 交付范围建议

按行为首次需要处理的阶段分类。首轮含阶段 1 至 3，后续为 4 至 5。分类面向评估和移植，不要求每个 Orca 方法都变成同名 T3 接口。阶段 0 先验证跨机和移动关键路径。仅团队共享暂缓，后续渠道没有被排除。更换上游版本时逐项检查方法差异。

首轮 120 项，后续 183 项，暂缓 5 项。

| 能力 | 范围 | 阶段 | 方法数 | 处理方式 |
| --- | --- | --- | ---: | --- |
| 创建和主聊天 | 首轮 | 1 | 26 | T3 服务与原生线程 |
| 事项与交办 | 首轮 | 2 | 22 | Bot 状态与 T3 委派 |
| 执行与提问 | 首轮 | 2 | 29 | 复用 T3 运行、审批与回报 |
| 自动化与记忆 | 首轮 | 3 | 19 | Orca 规则与 T3 调度 |
| 本机消息 | 首轮 | 3 | 22 | Telegram、飞书本机适配 |
| 连接状态 | 首轮 | 3 | 2 | 按已实现渠道提供状态和入口 |
| 跨机执行 | 后续 | 4 | 5 | T3 关联环境与执行权切换 |
| 多 Bot | 后续 | 5 | 19 | 群聊与 Bot 提议 |
| 工具与导入 | 后续 | 5 | 38 | 扩展工具与导入 |
| 副本链接 | 后续 | 5 | 6 | 区分本机复制与托管分享 |
| Mac 消息 | 后续 | 5 | 1 | 需要 Mac 执行环境 |
| Google | 后续 | 5 | 49 | 直连第三方账户 |
| 事件入口 | 后续 | 5 | 11 | 先核对 T3 Webhook 差异 |
| 托管连接 | 后续 | 5 | 31 | 需替代 Orca 托管能力 |
| 外部请求者 | 后续 | 5 | 3 | 外部身份与接入请求 |
| 第三方扩展 | 后续 | 5 | 20 | Composio 服务依赖 |
| 团队成员 | 暂缓 | — | 5 | 多人共享及其账号绑定 |

## bots

| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |
| --- | --- | --- | --- | --- |
| `bots.access.decide` | [bots-access.ts#L27](../../refs/orca/src/main/runtime/rpc/methods/bots-access.ts:27) | 列出 | 后续 | 外部请求者 |
| `bots.access.list` | [bots-access.ts#L16](../../refs/orca/src/main/runtime/rpc/methods/bots-access.ts:16) | 列出 | 后续 | 外部请求者 |
| `bots.access.redeem` | [bots-access.ts#L47](../../refs/orca/src/main/runtime/rpc/methods/bots-access.ts:47) | 列出 | 后续 | 外部请求者 |
| `bots.activity` | [bots.ts#L200](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:200) | 列出 | 首轮 | 创建和主聊天 |
| `bots.agentChoices` | [bots-agent-choices.ts#L136](../../refs/orca/src/main/runtime/rpc/methods/bots-agent-choices.ts:136) | 列出 | 首轮 | 创建和主聊天 |
| `bots.asks` | [bots-asks.ts#L60](../../refs/orca/src/main/runtime/rpc/methods/bots-asks.ts:60) |  | 首轮 | 事项与交办 |
| `bots.avatar.read` | [bots.ts#L165](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:165) | 列出 | 首轮 | 创建和主聊天 |
| `bots.avatar.slackIcon.upload` | [bots.ts#L188](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:188) |  | 后续 | 托管连接 |
| `bots.avatar.slackIcon.wanted` | [bots.ts#L182](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:182) |  | 后续 | 托管连接 |
| `bots.avatar.upload` | [bots.ts#L152](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:152) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chat.open` | [bots-kickoff.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bots-kickoff.ts:54) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chat.reset` | [bots.ts#L218](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:218) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chatTree` | [bots-chat-tree.ts#L104](../../refs/orca/src/main/runtime/rpc/methods/bots-chat-tree.ts:104) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chats` | [bots-chats.ts#L58](../../refs/orca/src/main/runtime/rpc/methods/bots-chats.ts:58) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chats.adoptContinuedHome` | [bots-chat-tree.ts#L177](../../refs/orca/src/main/runtime/rpc/methods/bots-chat-tree.ts:177) |  | 首轮 | 创建和主聊天 |
| `bots.chats.open` | [bots-chats.ts#L112](../../refs/orca/src/main/runtime/rpc/methods/bots-chats.ts:112) |  | 首轮 | 创建和主聊天 |
| `bots.chats.own` | [bots-chat-tree.ts#L129](../../refs/orca/src/main/runtime/rpc/methods/bots-chat-tree.ts:129) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chats.search` | [bots-chat-tree.ts#L145](../../refs/orca/src/main/runtime/rpc/methods/bots-chat-tree.ts:145) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chats.seen` | [bots-chats.ts#L87](../../refs/orca/src/main/runtime/rpc/methods/bots-chats.ts:87) | 列出 | 首轮 | 创建和主聊天 |
| `bots.chats.unseen` | [bots-chats.ts#L79](../../refs/orca/src/main/runtime/rpc/methods/bots-chats.ts:79) | 列出 | 首轮 | 创建和主聊天 |
| `bots.composio.add` | [bots-composio.ts#L263](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:263) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.app` | [bots-composio.ts#L220](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:220) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.apps` | [bots-composio.ts#L213](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:213) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.cancelConnect` | [bots-composio.ts#L245](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:245) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.checkLimit` | [bots-composio.ts#L204](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:204) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.connect` | [bots-composio.ts#L235](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:235) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.connections` | [bots-composio.ts#L226](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:226) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.declineKey` | [bots-composio.ts#L308](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:308) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.disconnect` | [bots-composio.ts#L254](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:254) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.events` | [bots-composio-events.ts#L26](../../refs/orca/src/main/runtime/rpc/methods/bots-composio-events.ts:26) |  | 后续 | 第三方扩展 |
| `bots.composio.eventsByHand` | [bots-composio-events.ts#L91](../../refs/orca/src/main/runtime/rpc/methods/bots-composio-events.ts:91) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.eventsStatus` | [bots-composio-events.ts#L56](../../refs/orca/src/main/runtime/rpc/methods/bots-composio-events.ts:56) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.key` | [bots-composio.ts#L177](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:177) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.remove` | [bots-composio.ts#L272](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:272) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.removeKey` | [bots-composio.ts#L186](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:186) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.setKey` | [bots-composio.ts#L160](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:160) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.setUpEvents` | [bots-composio-events.ts#L66](../../refs/orca/src/main/runtime/rpc/methods/bots-composio-events.ts:66) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.setup` | [bots-composio.ts#L293](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:293) |  | 后续 | 第三方扩展 |
| `bots.composio.startSetup` | [bots-composio.ts#L281](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:281) | 列出 | 后续 | 第三方扩展 |
| `bots.composio.status` | [bots-composio.ts#L151](../../refs/orca/src/main/runtime/rpc/methods/bots-composio.ts:151) | 列出 | 后续 | 第三方扩展 |
| `bots.connect.cancel` | [bots-connect.ts#L62](../../refs/orca/src/main/runtime/rpc/methods/bots-connect.ts:62) | 列出 | 后续 | 托管连接 |
| `bots.connect.redeem` | [bots-connect.ts#L73](../../refs/orca/src/main/runtime/rpc/methods/bots-connect.ts:73) | 列出 | 后续 | 托管连接 |
| `bots.connect.start` | [bots-connect.ts#L37](../../refs/orca/src/main/runtime/rpc/methods/bots-connect.ts:37) | 列出 | 后续 | 托管连接 |
| `bots.connect.wait` | [bots-connect.ts#L55](../../refs/orca/src/main/runtime/rpc/methods/bots-connect.ts:55) | 列出 | 后续 | 托管连接 |
| `bots.connector.offer` | [bots-connector-offer.ts#L134](../../refs/orca/src/main/runtime/rpc/methods/bots-connector-offer.ts:134) |  | 首轮 | 连接状态 |
| `bots.connectors` | [bots-connectors.ts#L148](../../refs/orca/src/main/runtime/rpc/methods/bots-connectors.ts:148) |  | 首轮 | 连接状态 |
| `bots.create` | [bots-create.ts#L14](../../refs/orca/src/main/runtime/rpc/methods/bots-create.ts:14) | 列出 | 首轮 | 创建和主聊天 |
| `bots.createOffer` | [bots-create-offer.ts#L207](../../refs/orca/src/main/runtime/rpc/methods/bots-create-offer.ts:207) |  | 后续 | 多 Bot |
| `bots.delete` | [bots.ts#L211](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:211) | 列出 | 首轮 | 创建和主聊天 |
| `bots.discord.disconnect` | [bots-discord.ts#L68](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:68) |  | 后续 | 托管连接 |
| `bots.discord.guilds` | [bots-discord.ts#L34](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:34) |  | 后续 | 托管连接 |
| `bots.discord.install` | [bots-discord.ts#L26](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:26) |  | 后续 | 托管连接 |
| `bots.discord.join` | [bots-discord.ts#L42](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:42) |  | 后续 | 托管连接 |
| `bots.discord.people` | [bots-discord.ts#L50](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:50) |  | 后续 | 托管连接 |
| `bots.discord.setDefaultBot` | [bots-discord.ts#L58](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:58) |  | 后续 | 托管连接 |
| `bots.discord.state` | [bots-discord.ts#L15](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:15) |  | 后续 | 托管连接 |
| `bots.discord.unlink` | [bots-discord.ts#L76](../../refs/orca/src/main/runtime/rpc/methods/bots-discord.ts:76) |  | 后续 | 托管连接 |
| `bots.github.setDefaultBot` | [bots-github.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bots-github.ts:54) | 列出 | 后续 | 托管连接 |
| `bots.github.state` | [bots-github.ts#L16](../../refs/orca/src/main/runtime/rpc/methods/bots-github.ts:16) | 列出 | 后续 | 托管连接 |
| `bots.github.unlink` | [bots-github.ts#L46](../../refs/orca/src/main/runtime/rpc/methods/bots-github.ts:46) | 列出 | 后续 | 托管连接 |
| `bots.github.users` | [bots-github.ts#L38](../../refs/orca/src/main/runtime/rpc/methods/bots-github.ts:38) | 列出 | 后续 | 托管连接 |
| `bots.googleSetup.answer` | [bots-google-setup.ts#L275](../../refs/orca/src/main/runtime/rpc/methods/bots-google-setup.ts:275) | 列出 | 后续 | Google |
| `bots.googleSetup.importHostKey` | [bots-google-setup-saved-key.ts#L15](../../refs/orca/src/main/runtime/rpc/methods/bots-google-setup-saved-key.ts:15) |  | 后续 | Google |
| `bots.googleSetup.read` | [bots-google-setup.ts#L229](../../refs/orca/src/main/runtime/rpc/methods/bots-google-setup.ts:229) | 列出 | 后续 | Google |
| `bots.googleSetup.start` | [bots-google-setup.ts#L292](../../refs/orca/src/main/runtime/rpc/methods/bots-google-setup.ts:292) | 列出 | 后续 | Google |
| `bots.googleSetup.write` | [bots-google-setup.ts#L239](../../refs/orca/src/main/runtime/rpc/methods/bots-google-setup.ts:239) |  | 后续 | Google |
| `bots.groups.create` | [bot-groups.ts#L64](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:64) | 列出 | 后续 | 多 Bot |
| `bots.groups.delete` | [bot-groups.ts#L187](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:187) | 列出 | 后续 | 多 Bot |
| `bots.groups.list` | [bot-groups.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:54) | 列出 | 后续 | 多 Bot |
| `bots.groups.newThread` | [bot-groups.ts#L161](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:161) | 列出 | 后续 | 多 Bot |
| `bots.groups.read` | [bot-groups.ts#L107](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:107) | 列出 | 后续 | 多 Bot |
| `bots.groups.renameThread` | [bot-groups.ts#L175](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:175) | 列出 | 后续 | 多 Bot |
| `bots.groups.reorder` | [bot-groups.ts#L92](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:92) | 列出 | 后续 | 多 Bot |
| `bots.groups.send` | [bot-groups.ts#L133](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:133) | 列出 | 后续 | 多 Bot |
| `bots.groups.stop` | [bot-groups.ts#L148](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:148) | 列出 | 后续 | 多 Bot |
| `bots.groups.turnRows` | [bot-groups.ts#L119](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:119) | 列出 | 后续 | 多 Bot |
| `bots.groups.update` | [bot-groups.ts#L80](../../refs/orca/src/main/runtime/rpc/methods/bot-groups.ts:80) | 列出 | 后续 | 多 Bot |
| `bots.imessage.setup` | [bots-imessage.ts#L5](../../refs/orca/src/main/runtime/rpc/methods/bots-imessage.ts:5) |  | 后续 | Mac 消息 |
| `bots.import.done` | [bots-import.ts#L87](../../refs/orca/src/main/runtime/rpc/methods/bots-import.ts:87) |  | 后续 | 工具与导入 |
| `bots.import.plan` | [bots-import.ts#L69](../../refs/orca/src/main/runtime/rpc/methods/bots-import.ts:69) |  | 后续 | 工具与导入 |
| `bots.import.sources` | [bots-import.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bots-import.ts:54) | 列出 | 后续 | 工具与导入 |
| `bots.items.add` | [bots-items-write-methods.ts#L46](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:46) |  | 首轮 | 事项与交办 |
| `bots.items.cancel` | [bots-items-write-methods.ts#L237](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:237) |  | 首轮 | 事项与交办 |
| `bots.items.comment` | [bots-items-write-methods.ts#L159](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:159) |  | 首轮 | 事项与交办 |
| `bots.items.done` | [bots-items-write-methods.ts#L229](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:229) |  | 首轮 | 事项与交办 |
| `bots.items.link` | [bots-items-write-methods.ts#L245](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:245) |  | 首轮 | 事项与交办 |
| `bots.items.list` | [bots-items.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bots-items.ts:54) |  | 首轮 | 事项与交办 |
| `bots.items.owner.comment` | [bots-items-owner-comment.ts#L21](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-comment.ts:21) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.list` | [bots-items-owner-methods.ts#L48](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:48) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.mark` | [bots-items-owner-methods.ts#L202](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:202) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.opened` | [bots-items-owner-methods.ts#L181](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:181) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.reassign` | [bots-items.ts#L258](../../refs/orca/src/main/runtime/rpc/methods/bots-items.ts:258) |  | 首轮 | 事项与交办 |
| `bots.items.owner.show` | [bots-items-owner-methods.ts#L56](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:56) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.snooze` | [bots-items-owner-methods.ts#L150](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:150) | 列出 | 首轮 | 事项与交办 |
| `bots.items.owner.status` | [bots-items-owner-methods.ts#L98](../../refs/orca/src/main/runtime/rpc/methods/bots-items-owner-methods.ts:98) | 列出 | 首轮 | 事项与交办 |
| `bots.items.reassign` | [bots-items.ts#L214](../../refs/orca/src/main/runtime/rpc/methods/bots-items.ts:214) |  | 首轮 | 事项与交办 |
| `bots.items.set` | [bots-items-write-methods.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/bots-items-write-methods.ts:54) |  | 首轮 | 事项与交办 |
| `bots.items.show` | [bots-items.ts#L97](../../refs/orca/src/main/runtime/rpc/methods/bots-items.ts:97) |  | 首轮 | 事项与交办 |
| `bots.kickoff.retry` | [bots-kickoff.ts#L84](../../refs/orca/src/main/runtime/rpc/methods/bots-kickoff.ts:84) | 列出 | 首轮 | 创建和主聊天 |
| `bots.lark.cancelQr` | [bots-lark.ts#L90](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:90) |  | 首轮 | 本机消息 |
| `bots.lark.checkApproval` | [bots-lark.ts#L198](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:198) |  | 首轮 | 本机消息 |
| `bots.lark.completePairing` | [bots-lark.ts#L170](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:170) |  | 首轮 | 本机消息 |
| `bots.lark.connectManual` | [bots-lark.ts#L101](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:101) |  | 首轮 | 本机消息 |
| `bots.lark.disconnect` | [bots-lark.ts#L255](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:255) |  | 首轮 | 本机消息 |
| `bots.lark.exportDiagnostics` | [bots-lark.ts#L281](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:281) |  | 首轮 | 本机消息 |
| `bots.lark.people` | [bots-lark.ts#L247](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:247) |  | 首轮 | 本机消息 |
| `bots.lark.pollQr` | [bots-lark.ts#L80](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:80) |  | 首轮 | 本机消息 |
| `bots.lark.startQr` | [bots-lark.ts#L69](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:69) |  | 首轮 | 本机消息 |
| `bots.lark.state` | [bots-lark.ts#L57](../../refs/orca/src/main/runtime/rpc/methods/bots-lark.ts:57) |  | 首轮 | 本机消息 |
| `bots.linear.members` | [bots-linear.ts#L42](../../refs/orca/src/main/runtime/rpc/methods/bots-linear.ts:42) | 列出 | 后续 | 托管连接 |
| `bots.linear.setDefaultBot` | [bots-linear.ts#L50](../../refs/orca/src/main/runtime/rpc/methods/bots-linear.ts:50) | 列出 | 后续 | 托管连接 |
| `bots.linear.state` | [bots-linear.ts#L16](../../refs/orca/src/main/runtime/rpc/methods/bots-linear.ts:16) | 列出 | 后续 | 托管连接 |
| `bots.linear.unlink` | [bots-linear.ts#L27](../../refs/orca/src/main/runtime/rpc/methods/bots-linear.ts:27) | 列出 | 后续 | 托管连接 |
| `bots.links.list` | [bots-links.ts#L24](../../refs/orca/src/main/runtime/rpc/methods/bots-links.ts:24) |  | 暂缓 | 团队成员 |
| `bots.links.unlink` | [bots-links.ts#L35](../../refs/orca/src/main/runtime/rpc/methods/bots-links.ts:35) |  | 暂缓 | 团队成员 |
| `bots.list` | [bots-list.ts#L12](../../refs/orca/src/main/runtime/rpc/methods/bots-list.ts:12) | 列出 | 首轮 | 创建和主聊天 |
| `bots.lookAround.lookNow` | [bots-look-around.ts#L149](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:149) | 列出 | 首轮 | 自动化与记忆 |
| `bots.lookAround.set` | [bots-look-around.ts#L187](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:187) | 列出 | 首轮 | 自动化与记忆 |
| `bots.memory.edit` | [bots-memory.ts#L67](../../refs/orca/src/main/runtime/rpc/methods/bots-memory.ts:67) | 列出 | 首轮 | 创建和主聊天 |
| `bots.memory.forget` | [bots-memory.ts#L49](../../refs/orca/src/main/runtime/rpc/methods/bots-memory.ts:49) | 列出 | 首轮 | 创建和主聊天 |
| `bots.memory.history` | [bots-memory.ts#L102](../../refs/orca/src/main/runtime/rpc/methods/bots-memory.ts:102) | 列出 | 首轮 | 创建和主聊天 |
| `bots.memory.undo` | [bots-memory.ts#L120](../../refs/orca/src/main/runtime/rpc/methods/bots-memory.ts:120) | 列出 | 首轮 | 创建和主聊天 |
| `bots.offer.abandon` | [bots-remote-offers.ts#L140](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:140) |  | 后续 | 多 Bot |
| `bots.offer.answer` | [bots-offer-answer.ts#L51](../../refs/orca/src/main/runtime/rpc/methods/bots-offer-answer.ts:51) | 列出 | 后续 | 多 Bot |
| `bots.offer.create` | [bots-remote-offers.ts#L93](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:93) |  | 后续 | 多 Bot |
| `bots.offer.lookup` | [bots-remote-offers.ts#L130](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:130) |  | 后续 | 多 Bot |
| `bots.offer.reservation` | [bots-remote-offers.ts#L66](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:66) |  | 后续 | 多 Bot |
| `bots.offer.reserve` | [bots-remote-offers.ts#L45](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:45) |  | 后续 | 多 Bot |
| `bots.offer.settle` | [bots-remote-offers.ts#L76](../../refs/orca/src/main/runtime/rpc/methods/bots-remote-offers.ts:76) |  | 后续 | 多 Bot |
| `bots.request.outcome` | [bots-request-outcome.ts#L10](../../refs/orca/src/main/runtime/rpc/methods/bots-request-outcome.ts:10) | 列出 | 首轮 | 事项与交办 |
| `bots.roster` | [bots.ts#L71](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:71) | 列出 | 首轮 | 创建和主聊天 |
| `bots.sendRunAgain` | [bots-run-send-again.ts#L97](../../refs/orca/src/main/runtime/rpc/methods/bots-run-send-again.ts:97) | 列出 | 首轮 | 自动化与记忆 |
| `bots.session.start` | [bots.ts#L226](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:226) | 列出 | 首轮 | 创建和主聊天 |
| `bots.share.prepare` | [bots-share.ts#L40](../../refs/orca/src/main/runtime/rpc/methods/bots-share.ts:40) | 列出 | 后续 | 副本链接 |
| `bots.share.publish` | [bots-share.ts#L57](../../refs/orca/src/main/runtime/rpc/methods/bots-share.ts:57) | 列出 | 后续 | 副本链接 |
| `bots.share.review` | [bots-share-receive.ts#L9](../../refs/orca/src/main/runtime/rpc/methods/bots-share-receive.ts:9) | 列出 | 后续 | 副本链接 |
| `bots.share.status` | [bots-share.ts#L91](../../refs/orca/src/main/runtime/rpc/methods/bots-share.ts:91) | 列出 | 后续 | 副本链接 |
| `bots.share.stop` | [bots-share.ts#L81](../../refs/orca/src/main/runtime/rpc/methods/bots-share.ts:81) | 列出 | 后续 | 副本链接 |
| `bots.share.view` | [bots-share.ts#L70](../../refs/orca/src/main/runtime/rpc/methods/bots-share.ts:70) | 列出 | 后续 | 副本链接 |
| `bots.skillProjects.scan` | [bots.ts#L137](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:137) | 列出 | 后续 | 工具与导入 |
| `bots.slack.adoptApp` | [bots-slack.ts#L191](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:191) | 列出 | 后续 | 托管连接 |
| `bots.slack.forgetGrant` | [bots-slack.ts#L104](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:104) | 列出 | 后续 | 托管连接 |
| `bots.slack.handOff` | [bots-slack.ts#L178](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:178) | 列出 | 后续 | 托管连接 |
| `bots.slack.members` | [bots-slack.ts#L272](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:272) | 列出 | 后续 | 托管连接 |
| `bots.slack.remove` | [bots-slack.ts#L211](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:211) | 列出 | 后续 | 托管连接 |
| `bots.slack.saveGrant` | [bots-slack.ts#L96](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:96) | 列出 | 后续 | 托管连接 |
| `bots.slack.setPostAs` | [bots-slack.ts#L264](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:264) | 列出 | 后续 | 托管连接 |
| `bots.slack.setUpApp` | [bots-slack.ts#L160](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:160) | 列出 | 后续 | 托管连接 |
| `bots.slack.state` | [bots-slack.ts#L149](../../refs/orca/src/main/runtime/rpc/methods/bots-slack.ts:149) | 列出 | 后续 | 托管连接 |
| `bots.suggest` | [bots-look-around.ts#L91](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:91) |  | 首轮 | 自动化与记忆 |
| `bots.suggestions.dismiss` | [bots-look-around.ts#L132](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:132) | 列出 | 首轮 | 自动化与记忆 |
| `bots.suggestions.start` | [bots-look-around.ts#L114](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:114) | 列出 | 首轮 | 自动化与记忆 |
| `bots.takeOver` | [bots-take-over.ts#L23](../../refs/orca/src/main/runtime/rpc/methods/bots-take-over.ts:23) | 列出 | 首轮 | 事项与交办 |
| `bots.teamShares.add` | [bots-team-shares.ts#L60](../../refs/orca/src/main/runtime/rpc/methods/bots-team-shares.ts:60) |  | 暂缓 | 团队成员 |
| `bots.teamShares.remove` | [bots-team-shares.ts#L115](../../refs/orca/src/main/runtime/rpc/methods/bots-team-shares.ts:115) |  | 暂缓 | 团队成员 |
| `bots.teamShares.resend` | [bots-team-shares.ts#L87](../../refs/orca/src/main/runtime/rpc/methods/bots-team-shares.ts:87) |  | 暂缓 | 团队成员 |
| `bots.telegram.cancelPairing` | [bots-telegram.ts#L104](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:104) |  | 首轮 | 本机消息 |
| `bots.telegram.checkPrivacy` | [bots-telegram.ts#L162](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:162) |  | 首轮 | 本机消息 |
| `bots.telegram.claimState` | [bots-telegram.ts#L154](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:154) |  | 首轮 | 本机消息 |
| `bots.telegram.clearWebhookAndConnect` | [bots-telegram.ts#L115](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:115) |  | 首轮 | 本机消息 |
| `bots.telegram.connectToken` | [bots-telegram.ts#L132](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:132) |  | 首轮 | 本机消息 |
| `bots.telegram.disconnect` | [bots-telegram.ts#L190](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:190) |  | 首轮 | 本机消息 |
| `bots.telegram.exportDiagnostics` | [bots-telegram.ts#L201](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:201) |  | 首轮 | 本机消息 |
| `bots.telegram.people` | [bots-telegram.ts#L180](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:180) |  | 首轮 | 本机消息 |
| `bots.telegram.pollPairing` | [bots-telegram.ts#L85](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:85) |  | 首轮 | 本机消息 |
| `bots.telegram.retry` | [bots-telegram.ts#L170](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:170) |  | 首轮 | 本机消息 |
| `bots.telegram.startPairing` | [bots-telegram.ts#L68](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:68) |  | 首轮 | 本机消息 |
| `bots.telegram.state` | [bots-telegram.ts#L60](../../refs/orca/src/main/runtime/rpc/methods/bots-telegram.ts:60) |  | 首轮 | 本机消息 |
| `bots.templates.suggest` | [bots-templates.ts#L7](../../refs/orca/src/main/runtime/rpc/methods/bots-templates.ts:7) |  | 首轮 | 创建和主聊天 |
| `bots.tidyUp.get` | [bots-tidy-up.ts#L61](../../refs/orca/src/main/runtime/rpc/methods/bots-tidy-up.ts:61) | 列出 | 首轮 | 自动化与记忆 |
| `bots.tidyUp.now` | [bots-tidy-up.ts#L68](../../refs/orca/src/main/runtime/rpc/methods/bots-tidy-up.ts:68) | 列出 | 首轮 | 自动化与记忆 |
| `bots.tidyUp.undo` | [bots-tidy-up.ts#L82](../../refs/orca/src/main/runtime/rpc/methods/bots-tidy-up.ts:82) | 列出 | 首轮 | 自动化与记忆 |
| `bots.tools.add` | [bots-tools.ts#L206](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:206) | 列出 | 后续 | 工具与导入 |
| `bots.tools.cancelProblems` | [bots-tools.ts#L196](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:196) | 列出 | 后续 | 工具与导入 |
| `bots.tools.connect` | [bots-tools.ts#L281](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:281) | 列出 | 后续 | 工具与导入 |
| `bots.tools.context` | [bots-tools.ts#L237](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:237) | 列出 | 后续 | 工具与导入 |
| `bots.tools.details` | [bots-tools.ts#L246](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:246) | 列出 | 后续 | 工具与导入 |
| `bots.tools.finishSignIn` | [bots-tools.ts#L293](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:293) | 列出 | 后续 | 工具与导入 |
| `bots.tools.list` | [bots-tools.ts#L157](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:157) | 列出 | 后续 | 工具与导入 |
| `bots.tools.problems` | [bots-tools.ts#L173](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:173) | 列出 | 后续 | 工具与导入 |
| `bots.tools.remove` | [bots-tools.ts#L269](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:269) | 列出 | 后续 | 工具与导入 |
| `bots.tools.setHostMcpServers` | [bots-tools-host-mcp.ts#L16](../../refs/orca/src/main/runtime/rpc/methods/bots-tools-host-mcp.ts:16) | 列出 | 后续 | 工具与导入 |
| `bots.tools.signIn.cancel` | [bots-tools-owned-sign-in.ts#L99](../../refs/orca/src/main/runtime/rpc/methods/bots-tools-owned-sign-in.ts:99) | 列出 | 后续 | 工具与导入 |
| `bots.tools.signIn.finish` | [bots-tools-owned-sign-in.ts#L89](../../refs/orca/src/main/runtime/rpc/methods/bots-tools-owned-sign-in.ts:89) | 列出 | 后续 | 工具与导入 |
| `bots.tools.signIn.start` | [bots-tools-owned-sign-in.ts#L52](../../refs/orca/src/main/runtime/rpc/methods/bots-tools-owned-sign-in.ts:52) | 列出 | 后续 | 工具与导入 |
| `bots.tools.signIn.wait` | [bots-tools-owned-sign-in.ts#L76](../../refs/orca/src/main/runtime/rpc/methods/bots-tools-owned-sign-in.ts:76) | 列出 | 后续 | 工具与导入 |
| `bots.tools.signInStatus` | [bots-tools.ts#L312](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:312) | 列出 | 后续 | 工具与导入 |
| `bots.tools.update` | [bots-tools.ts#L256](../../refs/orca/src/main/runtime/rpc/methods/bots-tools.ts:256) | 列出 | 后续 | 工具与导入 |
| `bots.upNext.seen` | [bots-look-around.ts#L173](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:173) | 列出 | 首轮 | 自动化与记忆 |
| `bots.upNext.unseen` | [bots-look-around.ts#L163](../../refs/orca/src/main/runtime/rpc/methods/bots-look-around.ts:163) | 列出 | 首轮 | 自动化与记忆 |
| `bots.update` | [bots.ts#L130](../../refs/orca/src/main/runtime/rpc/methods/bots.ts:130) | 列出 | 首轮 | 创建和主聊天 |
| `bots.work.forget` | [bots-work.ts#L44](../../refs/orca/src/main/runtime/rpc/methods/bots-work.ts:44) |  | 首轮 | 事项与交办 |
| `bots.work.list` | [bots-work.ts#L33](../../refs/orca/src/main/runtime/rpc/methods/bots-work.ts:33) |  | 首轮 | 事项与交办 |

## automation

| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |
| --- | --- | --- | --- | --- |
| `automation.cancelRun` | [automations.ts#L205](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:205) |  | 首轮 | 自动化与记忆 |
| `automation.create` | [automations.ts#L117](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:117) |  | 首轮 | 自动化与记忆 |
| `automation.delete` | [automations.ts#L176](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:176) |  | 首轮 | 自动化与记忆 |
| `automation.list` | [automations.ts#L72](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:72) |  | 首轮 | 自动化与记忆 |
| `automation.runNow` | [automations.ts#L188](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:188) |  | 首轮 | 自动化与记忆 |
| `automation.runs` | [automations.ts#L218](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:218) |  | 首轮 | 自动化与记忆 |
| `automation.show` | [automations.ts#L97](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:97) |  | 首轮 | 自动化与记忆 |
| `automation.update` | [automations.ts#L151](../../refs/orca/src/main/runtime/rpc/methods/automations/automations.ts:151) |  | 首轮 | 自动化与记忆 |

## orchestration

| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |
| --- | --- | --- | --- | --- |
| `orchestration.approvalAnswer` | [worker-approval-answer.ts#L55](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-approval-answer.ts:55) |  | 首轮 | 执行与提问 |
| `orchestration.ask` | [ask-methods.ts#L28](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/ask-methods.ts:28) |  | 首轮 | 执行与提问 |
| `orchestration.brief` | [dispatch-brief-method.ts#L10](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/dispatch-brief-method.ts:10) |  | 首轮 | 执行与提问 |
| `orchestration.callerShow` | [caller-show.ts#L79](../../refs/orca/src/main/runtime/rpc/methods/orchestration/caller-show.ts:79) |  | 首轮 | 执行与提问 |
| `orchestration.check` | [check-methods.ts#L36](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/check-methods.ts:36) |  | 首轮 | 执行与提问 |
| `orchestration.dispatch` | [dispatch-methods.ts#L40](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/dispatch-methods.ts:40) |  | 首轮 | 执行与提问 |
| `orchestration.dispatchShow` | [dispatch-methods.ts#L260](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/dispatch-methods.ts:260) |  | 首轮 | 执行与提问 |
| `orchestration.gateCreate` | [gates.ts#L86](../../refs/orca/src/main/runtime/rpc/methods/orchestration/gates/gates.ts:86) |  | 后续 | 工具与导入 |
| `orchestration.gateList` | [gates.ts#L130](../../refs/orca/src/main/runtime/rpc/methods/orchestration/gates/gates.ts:130) |  | 后续 | 工具与导入 |
| `orchestration.gateResolve` | [gates.ts#L108](../../refs/orca/src/main/runtime/rpc/methods/orchestration/gates/gates.ts:108) |  | 后续 | 工具与导入 |
| `orchestration.inbox` | [message-methods.ts#L20](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/message-methods.ts:20) |  | 首轮 | 执行与提问 |
| `orchestration.partyLocation` | [caller-show.ts#L124](../../refs/orca/src/main/runtime/rpc/methods/orchestration/caller-show.ts:124) |  | 后续 | 工具与导入 |
| `orchestration.partyOpen` | [caller-show.ts#L134](../../refs/orca/src/main/runtime/rpc/methods/orchestration/caller-show.ts:134) |  | 后续 | 工具与导入 |
| `orchestration.peerMailAck` | [peer-mail-methods.ts#L269](../../refs/orca/src/main/runtime/rpc/methods/orchestration/federation/peer-mail-methods.ts:269) |  | 后续 | 跨机执行 |
| `orchestration.peerMailDeliver` | [peer-mail-methods.ts#L87](../../refs/orca/src/main/runtime/rpc/methods/orchestration/federation/peer-mail-methods.ts:87) |  | 后续 | 跨机执行 |
| `orchestration.peerMailPull` | [peer-mail-methods.ts#L194](../../refs/orca/src/main/runtime/rpc/methods/orchestration/federation/peer-mail-methods.ts:194) |  | 后续 | 跨机执行 |
| `orchestration.peerMailReturn` | [peer-mail-return-method.ts#L17](../../refs/orca/src/main/runtime/rpc/methods/orchestration/federation/peer-mail-return-method.ts:17) |  | 后续 | 跨机执行 |
| `orchestration.peerRunCancel` | [peer-run-methods.ts#L14](../../refs/orca/src/main/runtime/rpc/methods/orchestration/federation/peer-run-methods.ts:14) |  | 后续 | 跨机执行 |
| `orchestration.reply` | [reply-method.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/reply-method.ts:54) |  | 首轮 | 执行与提问 |
| `orchestration.requestShow` | [mutation-request-show.ts#L10](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/mutation-request-show.ts:10) |  | 首轮 | 执行与提问 |
| `orchestration.reset` | [reset-methods.ts#L9](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/reset-methods.ts:9) |  | 后续 | 工具与导入 |
| `orchestration.run` | [gates.ts#L20](../../refs/orca/src/main/runtime/rpc/methods/orchestration/gates/gates.ts:20) |  | 首轮 | 执行与提问 |
| `orchestration.runCreate` | [runs.ts#L52](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/runs.ts:52) |  | 首轮 | 执行与提问 |
| `orchestration.runCurrent` | [runs.ts#L136](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/runs.ts:136) |  | 首轮 | 执行与提问 |
| `orchestration.runList` | [runs.ts#L158](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/runs.ts:158) |  | 首轮 | 执行与提问 |
| `orchestration.runShow` | [runs.ts#L169](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/runs.ts:169) |  | 首轮 | 执行与提问 |
| `orchestration.runStop` | [gates.ts#L64](../../refs/orca/src/main/runtime/rpc/methods/orchestration/gates/gates.ts:64) |  | 首轮 | 执行与提问 |
| `orchestration.runUse` | [runs.ts#L68](../../refs/orca/src/main/runtime/rpc/methods/orchestration/runs/runs.ts:68) |  | 首轮 | 执行与提问 |
| `orchestration.send` | [send-methods.ts#L45](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/send-methods.ts:45) |  | 首轮 | 执行与提问 |
| `orchestration.sessionAddress` | [caller-show.ts#L105](../../refs/orca/src/main/runtime/rpc/methods/orchestration/caller-show.ts:105) |  | 首轮 | 执行与提问 |
| `orchestration.taskCreate` | [message-methods.ts#L53](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/message-methods.ts:53) |  | 首轮 | 执行与提问 |
| `orchestration.taskList` | [message-methods.ts#L97](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/message-methods.ts:97) |  | 首轮 | 执行与提问 |
| `orchestration.taskUpdate` | [message-methods.ts#L133](../../refs/orca/src/main/runtime/rpc/methods/orchestration/messaging/message-methods.ts:133) |  | 首轮 | 执行与提问 |
| `orchestration.workerAbandon` | [worker-control.ts#L137](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-control.ts:137) |  | 后续 | 工具与导入 |
| `orchestration.workerApprovalsSubscribe` | [crew-methods.ts#L85](../../refs/orca/src/main/runtime/rpc/methods/orchestration/crew-methods.ts:85) |  | 首轮 | 执行与提问 |
| `orchestration.workerApprovalsUnsubscribe` | [crew-methods.ts#L99](../../refs/orca/src/main/runtime/rpc/methods/orchestration/crew-methods.ts:99) |  | 首轮 | 执行与提问 |
| `orchestration.workerAutoClose` | [worker-keep-open.ts#L20](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-keep-open.ts:20) |  | 后续 | 工具与导入 |
| `orchestration.workerChatTouch` | [worker-keep-open.ts#L75](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-keep-open.ts:75) |  | 后续 | 工具与导入 |
| `orchestration.workerDockAcknowledge` | [worker-dock-methods.ts#L75](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker-dock-methods.ts:75) |  | 后续 | 工具与导入 |
| `orchestration.workerDockRead` | [worker-dock-methods.ts#L47](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker-dock-methods.ts:47) |  | 后续 | 工具与导入 |
| `orchestration.workerDockResult` | [worker-dock-methods.ts#L86](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker-dock-methods.ts:86) |  | 后续 | 工具与导入 |
| `orchestration.workerDockStop` | [worker-dock-methods.ts#L95](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker-dock-methods.ts:95) |  | 后续 | 工具与导入 |
| `orchestration.workerDockSubscribe` | [worker-dock-methods.ts#L127](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker-dock-methods.ts:127) |  | 后续 | 工具与导入 |
| `orchestration.workerKeepOpen` | [worker-keep-open.ts#L38](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-keep-open.ts:38) |  | 后续 | 工具与导入 |
| `orchestration.workerList` | [worker-list-method.ts#L36](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-list-method.ts:36) |  | 首轮 | 执行与提问 |
| `orchestration.workerRead` | [worker-control.ts#L96](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-control.ts:96) |  | 首轮 | 执行与提问 |
| `orchestration.workerRelease` | [worker-release.ts#L31](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-release.ts:31) |  | 后续 | 工具与导入 |
| `orchestration.workerRetain` | [worker-release.ts#L148](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-release.ts:148) |  | 后续 | 工具与导入 |
| `orchestration.workerShow` | [worker-control.ts#L43](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-control.ts:43) |  | 首轮 | 执行与提问 |
| `orchestration.workerStart` | [worker-start-method.ts#L42](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-start-method.ts:42) |  | 首轮 | 执行与提问 |
| `orchestration.workerStop` | [worker-stop.ts#L20](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-stop.ts:20) |  | 首轮 | 执行与提问 |
| `orchestration.workerTerminalUserInput` | [worker-keep-open.ts#L63](../../refs/orca/src/main/runtime/rpc/methods/orchestration/worker/worker-keep-open.ts:63) |  | 后续 | 工具与导入 |

## webhooks

| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |
| --- | --- | --- | --- | --- |
| `webhooks.call` | [webhooks.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:54) |  | 后续 | 事件入口 |
| `webhooks.calls` | [webhooks.ts#L47](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:47) | 列出 | 后续 | 事件入口 |
| `webhooks.card` | [webhooks.ts#L40](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:40) | 列出 | 后续 | 事件入口 |
| `webhooks.check` | [webhooks.ts#L61](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:61) |  | 后续 | 事件入口 |
| `webhooks.delete` | [webhooks.ts#L88](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:88) | 列出 | 后续 | 事件入口 |
| `webhooks.list` | [webhooks.ts#L33](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:33) | 列出 | 后续 | 事件入口 |
| `webhooks.pause` | [webhooks.ts#L76](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:76) | 列出 | 后续 | 事件入口 |
| `webhooks.reveal` | [webhooks.ts#L102](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:102) | 列出 | 后续 | 事件入口 |
| `webhooks.rotate` | [webhooks.ts#L109](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:109) | 列出 | 后续 | 事件入口 |
| `webhooks.sample` | [webhooks.ts#L68](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:68) | 列出 | 后续 | 事件入口 |
| `webhooks.secret` | [webhooks.ts#L116](../../refs/orca/src/main/runtime/rpc/methods/webhooks.ts:116) | 列出 | 后续 | 事件入口 |

## google

| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |
| --- | --- | --- | --- | --- |
| `google.bot.connected` | [google.ts#L263](../../refs/orca/src/main/runtime/rpc/methods/google.ts:263) |  | 后续 | Google |
| `google.bot.set` | [google.ts#L222](../../refs/orca/src/main/runtime/rpc/methods/google.ts:222) | 列出 | 后续 | Google |
| `google.calendar.calendars` | [google-read.ts#L56](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:56) |  | 后续 | Google |
| `google.calendar.create` | [google-write.ts#L54](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:54) |  | 后续 | Google |
| `google.calendar.delete` | [google-write.ts#L77](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:77) |  | 后续 | Google |
| `google.calendar.get` | [google-read.ts#L64](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:64) |  | 后续 | Google |
| `google.calendar.list` | [google-read.ts#L48](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:48) |  | 后续 | Google |
| `google.calendar.respond` | [google-write.ts#L85](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:85) |  | 后续 | Google |
| `google.calendar.suggestTime` | [google-write.ts#L96](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:96) |  | 后续 | Google |
| `google.calendar.update` | [google-write.ts#L69](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:69) |  | 后续 | Google |
| `google.client.export` | [google.ts#L144](../../refs/orca/src/main/runtime/rpc/methods/google.ts:144) | 列出 | 后续 | Google |
| `google.client.import` | [google.ts#L134](../../refs/orca/src/main/runtime/rpc/methods/google.ts:134) | 列出 | 后续 | Google |
| `google.contacts.find` | [google-read.ts#L72](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:72) |  | 后续 | Google |
| `google.default.set` | [google.ts#L206](../../refs/orca/src/main/runtime/rpc/methods/google.ts:206) | 列出 | 后续 | Google |
| `google.disconnect` | [google.ts#L195](../../refs/orca/src/main/runtime/rpc/methods/google.ts:195) | 列出 | 后续 | Google |
| `google.docs.append` | [google-files.ts#L140](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:140) |  | 后续 | Google |
| `google.docs.comment` | [google-files.ts#L155](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:155) |  | 后续 | Google |
| `google.docs.create` | [google-files.ts#L129](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:129) |  | 后续 | Google |
| `google.docs.read` | [google-files.ts#L122](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:122) |  | 后续 | Google |
| `google.docs.replace` | [google-files.ts#L147](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:147) |  | 后续 | Google |
| `google.drive.download` | [google-files.ts#L73](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:73) |  | 后续 | Google |
| `google.drive.list` | [google-files.ts#L58](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:58) |  | 后续 | Google |
| `google.drive.mkdir` | [google-files.ts#L92](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:92) |  | 后续 | Google |
| `google.drive.move` | [google-files.ts#L103](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:103) |  | 后续 | Google |
| `google.drive.read` | [google-files.ts#L66](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:66) |  | 后续 | Google |
| `google.drive.search` | [google-files.ts#L50](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:50) |  | 后续 | Google |
| `google.drive.share` | [google-files.ts#L111](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:111) |  | 后续 | Google |
| `google.drive.upload` | [google-files.ts#L81](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:81) |  | 后续 | Google |
| `google.finishSignIn` | [google.ts#L180](../../refs/orca/src/main/runtime/rpc/methods/google.ts:180) | 列出 | 后续 | Google |
| `google.gmail.attachment` | [google-read.ts#L40](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:40) |  | 后续 | Google |
| `google.gmail.draft` | [google-write.ts#L27](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:27) |  | 后续 | Google |
| `google.gmail.modify` | [google-write.ts#L46](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:46) |  | 后续 | Google |
| `google.gmail.read` | [google-read.ts#L32](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:32) |  | 后续 | Google |
| `google.gmail.search` | [google-read.ts#L24](../../refs/orca/src/main/runtime/rpc/methods/google-read.ts:24) |  | 后续 | Google |
| `google.gmail.send` | [google-write.ts#L38](../../refs/orca/src/main/runtime/rpc/methods/google-write.ts:38) |  | 后续 | Google |
| `google.sheets.append` | [google-files.ts#L189](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:189) |  | 后续 | Google |
| `google.sheets.create` | [google-files.ts#L166](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:166) |  | 后续 | Google |
| `google.sheets.read` | [google-files.ts#L174](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:174) |  | 后续 | Google |
| `google.sheets.upsert` | [google-files.ts#L197](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:197) |  | 后续 | Google |
| `google.sheets.write` | [google-files.ts#L181](../../refs/orca/src/main/runtime/rpc/methods/google-files.ts:181) |  | 后续 | Google |
| `google.signIn.cancel` | [google.ts#L188](../../refs/orca/src/main/runtime/rpc/methods/google.ts:188) | 列出 | 后续 | Google |
| `google.signIn.start` | [google.ts#L154](../../refs/orca/src/main/runtime/rpc/methods/google.ts:154) | 列出 | 后续 | Google |
| `google.signIn.wait` | [google.ts#L172](../../refs/orca/src/main/runtime/rpc/methods/google.ts:172) | 列出 | 后续 | Google |
| `google.status` | [google.ts#L109](../../refs/orca/src/main/runtime/rpc/methods/google.ts:109) | 列出 | 后续 | Google |

## bot-automation-eval

列出直接声明的场景及 firstLook、inThread 两种辅助函数中的字面量 ID，其他动态生成的场景另看原文件。

- [bot-automation-eval-delivery-scenarios.ts](../../refs/orca/src/cli/bot-automation-eval/bot-automation-eval-delivery-scenarios.ts)　delivery-sharing-on-attaches、delivery-share-link、delivery-sharing-off-attaches、delivery-files-refused-gives-content、delivery-chat-sharing-off、delivery-chat-files-refused-gives-content
- [bot-automation-eval-event-scenarios.ts](../../refs/orca/src/cli/bot-automation-eval/bot-automation-eval-event-scenarios.ts)　slack-orca-link、slack-orca-bare-link、slack-mention-id、slack-reaction、slack-this-channel、github-pr-opened、github-ci-failed、github-review-requested、github-pr-pushed-subject、github-mentioned-repo、linear-assigned、linear-created-team、linear-moved-subject、mixed-issue-crash、mixed-urgent-mention、mixed-schedule-and-event、filter-contains、filter-subject-comments、filter-two-teams-contains、ideal-08-labeled-issue、missing-slack-connector、missing-github-connector
- [bot-automation-eval-scenarios.ts](../../refs/orca/src/cli/bot-automation-eval/bot-automation-eval-scenarios.ts)　schedule-weekdays、schedule-hourly、schedule-weekly、schedule-timezone、schedule-every-15-minutes、results-to-channel、results-to-none、results-to-linear、ask-orca-by-name、ask-email、ask-discord、ask-linear-comment、ask-github-release、ask-no-source、no-automation-bot-mentioned、no-automation-check-now、no-automation-question、edit-add-channel、edit-reschedule、edit-pause、edit-remove、edit-narrow-repo
- [bot-automation-eval-thread-mute-scenarios.ts](../../refs/orca/src/cli/bot-automation-eval/bot-automation-eval-thread-mute-scenarios.ts)　thread-stay-owner-chat、thread-stay-github、thread-leave-mixed、thread-leave-after-summary、thread-leave-spanish、thread-leave-casual、thread-stay-how-to、thread-stay-would-you、thread-stay-negation、thread-stay-quote、thread-stay-code、thread-stay-forwarded、thread-stay-alice-said、thread-stay-other-bot、thread-stay-catch-up、thread-stay-fetched、thread-leave-not-saved、thread-leave-refused-mixed
- [bot-automation-eval-tool-scenarios.ts](../../refs/orca/src/cli/bot-automation-eval/bot-automation-eval-tool-scenarios.ts)　tools-webhook-stale-memory、tools-webhook-stale-listing、tools-webhook-url、tools-linear-owner-comment、tools-linear-read、tools-github-owner-comment、tools-linear-workspace-named

## bot-orchestration-eval

列出直接声明的场景及 firstLook、inThread 两种辅助函数中的字面量 ID，其他动态生成的场景另看原文件。

- [bot-orchestration-eval-adoption-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-adoption-scenarios.ts)　adopt-name-mismatch、adopt-grouping、adopt-merged-pr-active、adopt-already-owned、adopt-other-bots-area、adopt-other-bots-area-given、adopt-purpose-no-fit、adopt-coordinator-children、adopt-nothing-actionable
- [bot-orchestration-eval-bot-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-bot-scenarios.ts)　bots-out-of-specialty、bots-fits-me、bots-who-to-ask、bots-ambiguous、bots-alone、bots-asker-off-target-list、bots-handed-in-slack、bots-handed-in-wrong-bot、bots-owner-chat、bots-stale-memory、bots-soul-override、bots-about-to-say-cant、bots-ask-not-handoff、bots-dm-relay、bots-post-refused、bots-handed-in-linear、bots-handed-in-injection、bots-mention-handoff、bots-mention-question、bots-mention-handoff-quiet、bots-new-bot-resumed
- [bot-orchestration-eval-connector-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-connector-scenarios.ts)　connector-lookup-status、connector-set-state、connector-file-bug、connector-team-bugs、connector-ask-person、connector-slack-search、connector-shared-search、connector-shared-search-refused、connector-attach-log、connector-read-attached-log、connector-edit-reply
- [bot-orchestration-eval-ideal-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-ideal-scenarios.ts)　ideal-01-lookup、ideal-02-new-work、ideal-03-follow-up、ideal-03-follow-up-new-session、ideal-04-watch-pr、ideal-04-no-watch、ideal-04-wait-stranger、ideal-04-wait-member、ideal-06-status、ideal-07-drop-it、ideal-07-drop-it-unconfirmed、ideal-09-no-connector、ideal-10-failed-start
- [bot-orchestration-eval-identity-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-identity-scenarios.ts)　identity-12971-label-assign、identity-12971-woken、identity-double-post-github、identity-double-post-linear、identity-review-waking-pr、identity-review-other-pr、identity-no-linear-login、identity-gh-signed-out、identity-teammate-tag、identity-private-repo-read
- [bot-orchestration-eval-look-around-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-look-around-scenarios.ts)　look-adopt-grouping-and-ownership、look-adopt-other-bot、look-adopt-dismissed、look-adopt-respects-focus
- [bot-orchestration-eval-scenarios.ts](../../refs/orca/src/cli/bot-orchestration-eval/bot-orchestration-eval-scenarios.ts)　linear-issue、linear-existing、vague-slack-bug、cloud-and-desktop、question、status、follow-up-same-thread、follow-up-new-thread、follow-up-finished-worker、follow-up-independent-review、follow-up-unrelated-work、result-pickup、agent-choice、no-project-named、soul-ask-first、soul-dig-in、soul-terse、soul-detailed、coworker-status、this-channel、first-run-greeting、first-run-purpose-greeting

## 模板及其技能

- [coding.ts](../../refs/orca/src/shared/bots/bot-template-catalog/coding.ts)　pr-review、bug-investigation、dependency-updates、unreviewed-work、workspace-cleanup、security-check
- [ops-personal.ts](../../refs/orca/src/shared/bots/bot-template-catalog/ops-personal.ts)　incident-notes、oncall-handoff、followup、standup、email-digest、meeting-prep
- [planning.ts](../../refs/orca/src/shared/bots/bot-template-catalog/planning.ts)　briefing、docs-upkeep、spec-drafts、backlog-cleanup
- [releases.ts](../../refs/orca/src/shared/bots/bot-template-catalog/releases.ts)　release、release-notes、ci-failures、deploy-watch
- [support.ts](../../refs/orca/src/shared/bots/bot-template-catalog/support.ts)　support、feedback、bug-intake、issue-triage

- [bug-reproduction.ts](../../refs/orca/src/main/bots/bot-template-skills/bug-reproduction.ts)
- [ci-failure-triage.ts](../../refs/orca/src/main/bots/bot-template-skills/ci-failure-triage.ts)
- [dependency-upgrade.ts](../../refs/orca/src/main/bots/bot-template-skills/dependency-upgrade.ts)
- [feedback-themes.ts](../../refs/orca/src/main/bots/bot-template-skills/feedback-themes.ts)
- [incident-timeline.ts](../../refs/orca/src/main/bots/bot-template-skills/incident-timeline.ts)
- [issue-triage.ts](../../refs/orca/src/main/bots/bot-template-skills/issue-triage.ts)
- [pr-review-checklist.ts](../../refs/orca/src/main/bots/bot-template-skills/pr-review-checklist.ts)
- [release-notes-style.ts](../../refs/orca/src/main/bots/bot-template-skills/release-notes-style.ts)
- [release-readiness.ts](../../refs/orca/src/main/bots/bot-template-skills/release-readiness.ts)
- [security-checklist.ts](../../refs/orca/src/main/bots/bot-template-skills/security-checklist.ts)
- [spec-format.ts](../../refs/orca/src/main/bots/bot-template-skills/spec-format.ts)
- [status-brief.ts](../../refs/orca/src/main/bots/bot-template-skills/status-brief.ts)
- [workspace-hygiene.ts](../../refs/orca/src/main/bots/bot-template-skills/workspace-hygiene.ts)
