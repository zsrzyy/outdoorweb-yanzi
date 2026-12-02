#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
燕子智能体 · 真实链路冒烟（会打 12306，手动跑）

用法：
    python agent/evals/live_smoke.py            # 跑全部 5 条
    python agent/evals/live_smoke.py -k 分段     # 只跑某一条

和 run_eval.py 的区别：
    run_eval.py  —— 打桩、不出网、2 秒、可以随时跑（改完代码就跑它）
    live_smoke.py —— 真连 12306，慢、会被限流，只在"想确认线上链路通不通"时手动跑

判定原则：
    被 12306 限流算 SKIP 不算 FAIL —— 那是环境问题，不是代码坏了。
    只有"结构不对 / 该有数据却没有"才算 FAIL。
"""

import os
import sys
import json
import time
import datetime
import urllib.parse
import urllib.request

BASE = os.environ.get("YANZI_PROXY", "http://127.0.0.1:8899")
TIMEOUT = 90


def get(path, params):
    url = BASE + path + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def is_blocked(payload):
    txt = str((payload or {}).get("error") or "")
    return ("限流" in txt) or ("风控" in txt) or ("没查成" in txt)


def check_health():
    """代理活着，并且是带新接口的版本"""
    d = get("/health", {})
    assert d.get("ok"), "代理没起来：%s" % d
    assert "/tickets" in (d.get("routes") or []), "代理版本过旧，缺 /tickets"


def check_direct():
    """有直达的线路要能查出来（徐州→济南，车次最多）"""
    d = get("/tickets", {"from": "徐州", "to": "济南",
                         "date": (datetime.date.today() + datetime.timedelta(days=2)).strftime("%Y-%m-%d")})
    if is_blocked(d):
        raise Skip("12306 限流")
    assert d.get("ok"), "查询失败：%s" % d.get("error")
    assert d.get("trains"), "有直达却返回 0 趟"


def check_split():
    """无直达的线路要给分段方案（徐州→大理，必然经昆明）"""
    d = get("/tickets", {"from": "徐州", "to": "大理",
                         "date": (datetime.date.today() + datetime.timedelta(days=3)).strftime("%Y-%m-%d")})
    if is_blocked(d):
        raise Skip("12306 限流")
    assert d.get("split") or d.get("transfers"), \
        "既没有直达也没有分段/中转方案：%s" % (d.get("error") or "空结果")
    if d.get("split"):
        sp = d["split"]
        assert sp.get("legA", {}).get("trains"), "分段第一段没车次"
        assert sp.get("legB", {}).get("trains"), "分段第二段没车次"


def check_weather():
    """天气要能返回实况 + 7 天"""
    d = get("/weather", {"loc": "徐州"})
    assert d.get("ok"), "天气失败：%s" % d.get("error")
    assert d.get("now", {}).get("temp"), "缺实况温度"
    assert d.get("daily"), "缺 7 天预报"


def check_cheapest():
    """比价要能给出一个最优方案"""
    d = get("/cheapest", {"q": "从徐州到昆明最便宜的方案",
                          "date": (datetime.date.today() + datetime.timedelta(days=3)).strftime("%Y-%m-%d")})
    if is_blocked(d):
        raise Skip("12306 限流")
    assert d.get("ok"), "比价失败：%s" % d.get("error")
    assert d.get("best") or d.get("split"), "既没有最优方案也没有分段方案"


def check_train_detail():
    """车次时刻表"""
    d = get("/train", {"code": "G101",
                       "date": (datetime.date.today() + datetime.timedelta(days=2)).strftime("%Y-%m-%d")})
    if is_blocked(d):
        raise Skip("12306 限流")
    assert d.get("ok"), "时刻表失败：%s" % d.get("error")
    assert d.get("stops"), "没有经停站"


class Skip(Exception):
    pass


CASES = [
    check_health, check_direct, check_weather, check_train_detail, check_split, check_cheapest,
]


def main(argv):
    kw = argv[1] if len(argv) > 1 and argv[0] == "-k" else None
    cases = [c for c in CASES if not kw or kw in c.__name__ or kw in (c.__doc__ or "")]

    print("目标：%s（真连 12306，慢是正常的）\n" % BASE)
    ok, fail, skip = 0, [], 0
    for fn in cases:
        name = (fn.__doc__ or fn.__name__).strip().splitlines()[0]
        t0 = time.time()
        try:
            fn()
            ok += 1
            print("  \u2713 %s  (%.1fs)" % (name, time.time() - t0))
        except Skip as exc:
            skip += 1
            print("  - %s  (跳过：%s)" % (name, exc))
        except AssertionError as exc:
            fail.append((name, str(exc)))
            print("  \u2717 %s  \u2014 %s" % (name, exc))
        except Exception as exc:
            fail.append((name, repr(exc)))
            print("  ! %s  \u2014 %r" % (name, exc))
        time.sleep(3)  # 对 12306 礼貌一点

    print("\n通过 %d  失败 %d  跳过 %d" % (ok, len(fail), skip))
    if fail:
        print("\n失败清单：")
        for name, msg in fail:
            print("  - %s：%s" % (name, msg))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
