#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
燕子智能体 · 模型层评测（会调 DeepSeek，手动跑）

用法：
    python agent/evals/run_model_eval.py
    python agent/evals/run_model_eval.py -k 天气

测的是「提示词还听不听话」：
    改了 SYSTEM_PROMPT、改了工具描述之后，模型还会不会在正确的时机调用正确的工具？
    run_eval.py 测的是"查票逻辑对不对"，测不出这个。

做法：
    直接从前端源码 public/agent/app.js 里抽出真实的 SYSTEM_PROMPT 和 AGENT_TOOLS，
    所以提示词一改，这个评测自动跟着变——不用在测试里再抄一份（抄了就会不同步）。

成本：5 次 DeepSeek 调用，几分钱。
"""

import os
import re
import sys
import json
import time
import subprocess
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
APP_JS = os.path.join(os.path.dirname(ROOT), "public", "agent", "app.js")
BASE = os.environ.get("YANZI_PROXY", "http://127.0.0.1:8899")
SITE = os.environ.get("YANZI_SITE", "http://127.0.0.1:3000")
MODEL = os.environ.get("YANZI_EVAL_MODEL", "deepseek-v4-pro")

_EXTRACT_JS = r"""
const fs = require('fs');
const src = fs.readFileSync(process.argv[process.argv.length - 1], 'utf8');
const sm = src.match(/var SYSTEM_PROMPT\s*=\s*`([\s\S]*?)`;/);
const tm = src.match(/var AGENT_TOOLS\s*=\s*(\[[\s\S]*?\n\]);/);
if (!sm || !tm) { process.stderr.write('extract failed'); process.exit(2); }
const tools = eval('(' + tm[1] + ')');
process.stdout.write(JSON.stringify({ system: sm[1], tools: tools }));
"""


def load_prompt_and_tools():
    """从 app.js 抽出真实的系统提示与工具定义（用 node 求值，避免手写解析 JS）"""
    if not os.path.exists(APP_JS):
        raise RuntimeError("找不到 %s" % APP_JS)
    out = subprocess.run(["node", "-e", _EXTRACT_JS, APP_JS],
                         capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError("从 app.js 抽提示词失败：%s" % (out.stderr or "").strip()[:200])
    data = json.loads(out.stdout)
    if not data.get("system") or not data.get("tools"):
        raise RuntimeError("抽出来的提示词或工具是空的")
    return data["system"], data["tools"]


def get_proxy_token():
    """代理若开启了口令校验（proxy_secret.txt 存在），必须带网站服务签发的口令"""
    try:
        with urllib.request.urlopen(SITE + "/api/proxy-token", timeout=10) as r:
            return json.loads(r.read().decode("utf-8", "ignore")).get("token")
    except Exception:
        return None


def ask(system, tools, question):
    """问一次模型，返回 (tool_names, content)"""
    body = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": question},
        ],
        "tools": tools,
        "stream": False,
        "temperature": 0.1,
    }
    headers = {"Content-Type": "application/json"}
    tok = get_proxy_token()
    if tok:
        headers["X-YZ-Token"] = tok
    req = urllib.request.Request(
        BASE + "/deepseek/chat/completions",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        data = json.loads(r.read().decode("utf-8", "ignore"))
    if data.get("error"):
        raise RuntimeError("模型返回错误：%s" % str(data["error"])[:200])
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    calls = [c.get("function", {}).get("name") for c in (msg.get("tool_calls") or [])]
    return calls, (msg.get("content") or "")


def expect_tool(name):
    def check(system, tools, q):
        calls, content = ask(system, tools, q)
        assert calls, "模型没调用任何工具，直接答了：%s" % content[:60]
        assert name in calls, "期望调用 %s，实际调用了 %s" % (name, calls)
    return check


def expect_no_tool(system, tools, q):
    calls, content = ask(system, tools, q)
    assert not calls, "这题不该调工具，实际调用了 %s" % calls
    assert len(content) >= 20, "没调工具但也没好好回答：%r" % content[:60]


CASES = [
    ("问车次要调 query_trains", "徐州到济南的火车有哪些？", expect_tool("query_trains")),
    ("问最便宜要调 query_cheapest", "从成都到大理最便宜怎么走？", expect_tool("query_cheapest")),
    ("问天气要调 query_weather", "五台山明天天气怎么样，适合爬山吗？", expect_tool("query_weather")),
    ("点名车次要调 query_train_detail", "G101 次列车经过哪些站？", expect_tool("query_train_detail")),
    ("纯知识问答不该调工具", "新手露营要买哪些装备？", expect_no_tool),
]


def main(argv):
    kw = None
    if len(argv) >= 2 and argv[0] == "-k":
        kw = argv[1]

    try:
        system, tools = load_prompt_and_tools()
    except Exception as exc:
        print("!! %s" % exc)
        return 2

    print("提示词 %d 字 · 工具 %d 个 · 模型 %s\n" % (len(system), len(tools), MODEL))

    cases = [c for c in CASES if not kw or kw in c[0]]
    ok, fail = 0, []
    for title, question, checker in cases:
        t0 = time.time()
        try:
            checker(system, tools, question)
            ok += 1
            print("  \u2713 %s  (%.1fs)" % (title, time.time() - t0))
        except AssertionError as exc:
            fail.append((title, str(exc)))
            print("  \u2717 %s  \u2014 %s" % (title, exc))
        except Exception as exc:
            fail.append((title, repr(exc)))
            print("  ! %s  \u2014 %r" % (title, exc))

    print("\n通过 %d / %d" % (ok, len(cases)))
    if fail:
        print("\n失败清单：")
        for title, msg in fail:
            print("  - %s：%s" % (title, msg))
        print("\n提示：如果连续多条失败，先看 SYSTEM_PROMPT 和工具描述最近改了什么。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
