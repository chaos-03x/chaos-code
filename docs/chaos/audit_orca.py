"""Run with Python 3 in this directory. Reads local checkouts, writes one Markdown inventory."""
import re
import subprocess
from pathlib import Path
from collections import defaultdict
from rpc_scope import classify, summary, families

base = Path(__file__).resolve().parent
orca = base.parents[1] / "refs/orca"
t3 = base.parents[1] / "chaos-code"
def head(repo):
    return subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
def link(p, line=None, title=None):
    return f"[{title or p.name}{'#L'+str(line) if line else ''}](../../refs/orca/{p.relative_to(orca)}{':'+str(line) if line else ''})"
def ts(d):
    return sorted((orca / d).rglob("*.ts"))
def source(p):
    return p.read_text(encoding="utf-8")
rpc = defaultdict(list)
for p in ts("src/main/runtime/rpc/methods"):
    if ".test." in p.name or "__tests__" in p.parts:
        continue
    for i, line in enumerate(source(p).splitlines(), 1):
        m = re.match(r"""^\s*name:\s*['"]((?:bots|automation|orchestration|webhooks|google)\.[\w.]+)['"]""",line)
        if m:
            rpc[m[1]].append(link(p,i))
phone = orca / "src/main/runtime/rpc/server/runtime-rpc-mobile-bot-methods.ts"
mobile = set(re.findall(r"^\s*'([\w.]+)'",source(phone),re.M))
lines = ["# Orca Bot 源码检查索引", "",f"Orca `{head(orca)}`，Chaos Code `{head(t3)}`。由 [audit_orca.py](audit_orca.py) 从检出文件生成。","",
"检查范围为服务端 RPC 方法目录中直接写出的五类方法名、手机 Bot 路由清单、两套评测的场景文件、模板与技能。动态注册、其他命名空间和仅在界面存在的动作未必出现。下面是定位入口，不能据此判断功能已交付或手机一定有对应界面。","",
f"服务端字面量方法名共 {len(rpc)} 个。{link(phone, title='手机端专用路由清单')} 共 {len(mobile)} 个名字。手机栏中的空白仅表示此专用清单未列出，其他通用路由另查。",""]
lines += summary(set(rpc) | mobile)
for ns in ["bots","automation","orchestration","webhooks","google"]:
    keys = sorted(k for k in rpc.keys() | mobile if k.startswith(ns+"."))
    lines += [f"## {ns}","", "| 方法 | 服务端定义 | 手机清单 | 范围 | 能力 |","| --- | --- | --- | --- | --- |"]
    for k in keys:
        lines += [f"| `{k}` | {', '.join(rpc[k]) or '需另查注册方式'} | {'列出' if k in mobile else ''} | {families[classify(k)][0]} | {classify(k)} |"]
    lines += [""]
for name in ["bot-automation-eval","bot-orchestration-eval"]:
    lines += ["## "+name,"","列出直接声明的场景及 firstLook、inThread 两种辅助函数中的字面量 ID，其他动态生成的场景另看原文件。",""]
    for p in ts("src/cli/"+name):
        if "scenarios" in p.name:
            ids = re.findall(r"""^    id: ['"]([\w-]+)['"]""",source(p),re.M)
            if "thread-mute-scenarios" in p.name:
                ids += re.findall(r"""inThread\(\s*'([\w-]+)'""",source(p))
            if "adoption-scenarios" in p.name:
                ids += re.findall(r"""firstLook\(\s*'([\w-]+)'""",source(p))
            lines += ["- "+link(p)+"　"+"、".join(ids)]
    lines += [""]
lines += ["## 模板及其技能",""]
for p in ts("src/shared/bots/bot-template-catalog"):
    lines += ["- "+link(p)+"　"+"、".join(re.findall(r"^    id: '([^']+)'",source(p),re.M))]
lines += [""] + ["- "+link(p) for p in ts("src/main/bots/bot-template-skills") if ".test." not in p.name]
out=base/"orca-index.md"
out.write_text("\n".join(lines)+"\n",encoding="utf-8")
print(len(rpc),len(mobile),sorted(mobile-set(k for k,v in rpc.items() if v)))
