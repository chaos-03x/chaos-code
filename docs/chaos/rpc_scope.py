"""Review buckets for the Orca source inventory. Keep new upstream names visible."""
from collections import Counter

# Order here also controls the generated summary. Keys are family labels, not wire IDs.
families = {
    "创建和主聊天": ("首轮", "1", "T3 服务与原生线程"),
    "事项与交办": ("首轮", "2", "Bot 状态与 T3 委派"),
    "执行与提问": ("首轮", "2", "复用 T3 运行、审批与回报"),
    "自动化与记忆": ("首轮", "3", "Orca 规则与 T3 调度"),
    "本机消息": ("首轮", "3", "Telegram、飞书本机适配"),
    "连接状态": ("首轮", "3", "按已实现渠道提供状态和入口"),
    "跨机执行": ("后续", "4", "T3 关联环境与执行权切换"),
    "多 Bot": ("后续", "5", "群聊与 Bot 提议"),
    "工具与导入": ("后续", "5", "扩展工具与导入"),
    "副本链接": ("后续", "5", "区分本机复制与托管分享"),
    "Mac 消息": ("后续", "5", "需要 Mac 执行环境"),
    "Google": ("后续", "5", "直连第三方账户"),
    "事件入口": ("后续", "5", "先核对 T3 Webhook 差异"),
    "托管连接": ("后续", "5", "需替代 Orca 托管能力"),
    "外部请求者": ("后续", "5", "外部身份与接入请求"),
    "第三方扩展": ("后续", "5", "Composio 服务依赖"),
    "团队成员": ("暂缓", "—", "多人共享及其账号绑定"),
}

def names(ns, members):
    return {ns+"."+m for m in members.split()}

exact = {}
def add(label, values):
    for method in values:
        if method in exact:
            raise ValueError(method)
        exact[method] = label

add("创建和主聊天", names("bots", "activity agentChoices avatar.read avatar.upload chat.open chat.reset chatTree chats chats.adoptContinuedHome chats.open chats.own chats.search chats.seen chats.unseen create delete kickoff.retry list roster session.start update memory.edit memory.forget memory.history memory.undo templates.suggest"))
add("事项与交办", names("bots", "asks takeOver request.outcome work.list work.forget"))
add("自动化与记忆", names("bots","sendRunAgain suggest"))
add("连接状态", names("bots","connectors connector.offer"))
add("多 Bot", names("bots","createOffer"))
add("托管连接", names("bots","avatar.slackIcon.upload avatar.slackIcon.wanted"))
add("执行与提问", names("orchestration","approvalAnswer ask brief callerShow check dispatch dispatchShow inbox reply requestShow run runCreate runCurrent runList runShow runStop runUse send sessionAddress taskCreate taskList taskUpdate workerList workerRead workerShow workerStart workerStop workerApprovalsSubscribe workerApprovalsUnsubscribe"))
add("跨机执行", names("orchestration","peerMailAck peerMailDeliver peerMailPull peerMailReturn peerRunCancel"))
add("工具与导入", names("orchestration","gateCreate gateList gateResolve partyLocation partyOpen reset workerAbandon workerAutoClose workerChatTouch workerDockAcknowledge workerDockRead workerDockResult workerDockStop workerDockSubscribe workerKeepOpen workerRelease workerRetain workerTerminalUserInput"))
prefixes = {
    "事项与交办": ("bots.items",),
    "自动化与记忆": ("automation", "bots.tidyUp", "bots.lookAround", "bots.suggestions", "bots.upNext"),
    "本机消息": ("bots.telegram","bots.lark"),
    "多 Bot": ("bots.groups","bots.offer"),
    "工具与导入": ("bots.tools","bots.import","bots.skillProjects"),
    "副本链接": ("bots.share",),
    "Mac 消息": ("bots.imessage",),
    "Google": ("google","bots.googleSetup"),
    "事件入口": ("webhooks",),
    "托管连接": ("bots.connect","bots.github","bots.slack","bots.discord","bots.linear"),
    "外部请求者": ("bots.access",),
    "第三方扩展": ("bots.composio",),
    "团队成员": ("bots.teamShares","bots.links"),
}

def classify(method):
    matches = [label for label, keys in prefixes.items() if any(method.startswith(k+".") for k in keys)]
    if method in exact:
        matches.append(exact[method])
    if len(matches) != 1:
        raise ValueError(f"{method}: expected one scope label, got {matches}")
    return matches[0]

def summary(names):
    counts = Counter(classify(name) for name in names)
    totals = Counter(families[classify(name)][0] for name in names)
    lines = [
        "## 交付范围建议", "",
        "按行为首次需要处理的阶段分类。首轮含阶段 1 至 3，后续为 4 至 5。分类面向评估和移植，不要求每个 Orca 方法都变成同名 T3 接口。阶段 0 先验证跨机和移动关键路径。仅团队共享暂缓，后续渠道没有被排除。更换上游版本时逐项检查方法差异。", "",
        "，".join(f"{key} {totals[key]} 项" for key in ("首轮","后续","暂缓"))+"。", "",
        "| 能力 | 范围 | 阶段 | 方法数 | 处理方式 |","| --- | --- | --- | ---: | --- |"
    ]
    for label,(scope,phase,reason) in families.items():
        lines.append(f"| {label} | {scope} | {phase} | {counts[label]} | {reason} |")
    return lines+[""]
