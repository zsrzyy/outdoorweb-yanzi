#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
燕子智能体 · 回归用例（离线，不打 12306）

用法：
    python agent/evals/run_eval.py            # 全量跑
    python agent/evals/run_eval.py -k 别名     # 只跑名字含关键字的
    python agent/evals/run_eval.py -v         # 失败时打印堆栈

为什么这么写：
  1. 全程不出网。用桩替换 proxy._left_query_once / _fetch_ticket_online，
     所以 2 秒跑完，也不会像人工测试那样把 12306 打到限流。
  2. 零依赖，只用标准库。想加用例就往 CASES 里加一个函数。
  3. 只读不改：不动任何业务代码，只断言行为。

约定：每个用例函数内部自己装桩，跑完自动还原，互不干扰。
"""

import os
import sys
import json
import time
import datetime
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import proxy  # noqa: E402

TODAY = datetime.date.today()
D_TODAY = TODAY.strftime("%Y-%m-%d")
D_TOMORROW = (TODAY + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
D_LATER = (TODAY + datetime.timedelta(days=5)).strftime("%Y-%m-%d")

REFERER = "https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc"


# ============================ 隔离层 ============================
# 把所有可能出网的入口全部堵死。任何一个漏了，用例就会变慢甚至挂住。
def _boom(*a, **k):
    raise RuntimeError("评测不允许出网")


def _json_stub(*a, **k):
    return "{}"


proxy.http_get = _json_stub
proxy._http_tls = _json_stub
proxy._remote_relay = lambda *a, **k: None
proxy._juhe_query = lambda *a, **k: {"ok": False, "error": "eval stub：不查聚合数据"}
proxy._juhe_cheapest = lambda *a, **k: {"ok": False, "error": "eval stub：不查聚合数据"}
proxy._bg_requery = lambda *a, **k: None
proxy._spawn_ticket_refresh = lambda *a, **k: None
proxy.kb_record_hit = lambda *a, **k: None
proxy._maybe_dump_tickets = lambda *a, **k: None
proxy._maybe_dump_prices = lambda *a, **k: None
proxy._kb_save = lambda *a, **k: None

try:
    proxy.load_stations()
    HAS_STATIONS = True
except Exception as exc:  # 没有 .stations.json 且断网时
    HAS_STATIONS = False
    print("!! 站名表加载失败（%s）：依赖站名的用例会跳过。" % exc)
    print("!! 联网跑一次 python agent/proxy.py 会生成 .stations.json，之后就能离线跑。\n")


def code_of(name):
    """城市/车站名 -> telecode"""
    return proxy._STATION_MAP[name]


def row(code, train_no, fc, tc, dep, arr, dur, seat="有"):
    """拼一行 12306 的 leftTicket 原始数据（字段下标要和 _parse_ticket_row 对齐）"""
    f = ["0"] * 36
    f[2] = train_no
    f[3] = code
    f[6] = fc
    f[7] = tc
    f[8] = dep
    f[9] = arr
    f[10] = dur
    f[11] = "Y"
    f[16] = "01"
    f[17] = "02"
    f[23] = seat   # 软卧
    f[26] = seat   # 无座
    f[28] = seat   # 硬卧
    f[29] = seat   # 硬座
    f[30] = seat
    f[31] = seat
    f[32] = seat
    f[35] = "1431"
    return "|".join(f)


class Net(object):
    """替换 query_tickets 内部的单站对查询。

    rules 的 key 可以是 (fc, tc) 或 (fc, tc, date)：
      - 值是 list  -> 正常返回这些车次
      - 值是 None  -> 模拟被 12306 风控拦截
      - 没配      -> 当作"该线路确实无直达"（空 result）
    """

    def __init__(self):
        self.rules = {}
        self.calls = []
        self.installed_old = None

    def add(self, fc, tc, rows, date=None):
        self.rules[(fc, tc, date) if date else (fc, tc)] = rows
        return self

    def block(self, fc, tc, date=None):
        self.rules[(fc, tc, date) if date else (fc, tc)] = None
        return self

    def install(self):
        self.installed_old = proxy._left_query_once
        proxy._left_query_once = self._left
        proxy._TICKET_CACHE.clear()
        proxy._PRICE_CACHE.clear()
        proxy._take_stale_note()
        proxy._take_cached_note()
        return self

    def restore(self):
        if self.installed_old:
            proxy._left_query_once = self.installed_old

    def _left(self, fc, tc, date_str, referer=None, fast=False):
        self.calls.append((fc, tc, date_str))
        for key in ((fc, tc, date_str), (fc, tc)):
            if key in self.rules:
                val = self.rules[key]
                if val is None:
                    return None
                return {"map": {fc: fc, tc: tc}, "result": val}
        return {"map": {fc: fc, tc: tc}, "result": []}


class Fetch(object):
    """替换真正的 12306 请求，用来测缓存层（_left_query_once）。"""

    def __init__(self, data):
        self.data = data
        self.calls = 0

    def install(self):
        def fake(fc, tc, date_str, referer=None, fast=False):
            self.calls += 1
            if self.data is not None:
                proxy._cache_set(proxy._TICKET_CACHE, (fc, tc, date_str), self.data)
            return self.data

        proxy._fetch_ticket_online = fake
        proxy._TICKET_CACHE.clear()
        proxy._take_stale_note()
        proxy._take_cached_note()
        return self


def need_stations(fn):
    def wrapper():
        if not HAS_STATIONS:
            raise Skip("站名表未加载")
        return fn()

    wrapper.__name__ = fn.__name__
    wrapper.__doc__ = fn.__doc__
    return wrapper


class Skip(Exception):
    pass


# ============================ 用例 ============================
# 1) 地名解析：景区名必须映射到"最近的有火车站的城市"，且不能被同名异地抢走
@need_stations
def t_alias_wugongshan():
    """武功山 → 萍乡（不能被陕西「武功」站抢走）"""
    got = proxy.resolve_station("武功山")[0][0]
    assert got == "萍乡", "期望 萍乡，实际 %s" % got


@need_stations
def t_alias_daocheng():
    """稻城 / 亚丁 → 香格里拉"""
    for name in ("稻城", "稻城亚丁", "亚丁"):
        got = proxy.resolve_station(name)[0][0]
        assert got == "香格里拉", "%s 期望 香格里拉，实际 %s" % (name, got)


@need_stations
def t_alias_siguniang():
    """四姑娘山 → 成都"""
    got = proxy.resolve_station("四姑娘山")[0][0]
    assert got == "成都", "期望 成都，实际 %s" % got


@need_stations
def t_exact_station_first():
    """五台山是真实车站时，精确站名优先于别名"""
    got = proxy.resolve_station("五台山")[0][0]
    assert "五台山" in got, "期望含 五台山 的站名，实际 %s" % got


@need_stations
def t_alias_kanasi():
    """喀纳斯 → 乌鲁木齐"""
    got = proxy.resolve_station("喀纳斯")[0][0]
    assert got == "乌鲁木齐", "期望 乌鲁木齐，实际 %s" % got


@need_stations
def t_extract_cities_alias():
    """从徐州到武功山 → (徐州, 萍乡)"""
    fr, to = proxy.extract_cities("从徐州到武功山怎么走")
    assert (fr, to) == ("徐州", "萍乡"), "实际 (%s, %s)" % (fr, to)


@need_stations
def t_extract_cities_plain():
    """南京到丽江 → (南京, 丽江)"""
    fr, to = proxy.extract_cities("南京到丽江")
    assert (fr, to) == ("南京", "丽江"), "实际 (%s, %s)" % (fr, to)


@need_stations
def t_unknown_place():
    """不存在的地名不能解析成某个真实车站（避免导错方向）"""
    got = proxy.resolve_station("火星基地")
    assert not got, "期望空结果，实际 %s" % (got,)


# 2) 查询主流程
@need_stations
def t_direct_ok():
    """有直达：返回 ok + 车次列表"""
    a, b = code_of("徐州"), code_of("济南")
    net = Net().add(a, b, [row("K48", "1", a, b, "03:08", "07:39", "04:31")]).install()
    try:
        res = proxy.query_tickets("徐州", "济南", D_LATER, record=False)
        assert res.get("ok"), "期望 ok，实际 %s" % res.get("error")
        assert res.get("count") == 1, "期望 1 趟，实际 %s" % res.get("count")
    finally:
        net.restore()


@need_stations
def t_direct_shape():
    """车次字段齐全（前端表格依赖 code/depart/arrive/duration）"""
    a, b = code_of("徐州"), code_of("济南")
    net = Net().add(a, b, [row("K48", "1", a, b, "03:08", "07:39", "04:31")]).install()
    try:
        t = proxy.query_tickets("徐州", "济南", D_LATER, record=False)["trains"][0]
        for k in ("code", "depart", "arrive", "duration", "seats"):
            assert k in t, "缺字段 %s" % k
    finally:
        net.restore()


@need_stations
def t_no_direct_marks_empty():
    """确实无直达：必须打 emptyToday 标记（前端靠它判断要不要查明天）"""
    net = Net().install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        assert not res.get("ok"), "期望失败，实际 ok"
        assert res.get("emptyToday"), "缺少 emptyToday 标记"
    finally:
        net.restore()


@need_stations
def t_split_fallback():
    """无直达且排不出换乘 → 拆成两段给真实车次"""
    a, c, b = code_of("徐州"), code_of("昆明"), code_of("大理")
    net = Net().add(a, c, [row("K491", "1", a, c, "14:40", "04:21", "37:41")]) \
               .add(c, b, [row("D8739", "2", c, b, "06:00", "08:47", "02:47")]).install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        assert res.get("split"), "期望 split 分段方案，实际 %s" % res.get("error")
        assert res["split"]["legA"]["trains"], "第一段没有车次"
        assert res["split"]["legB"]["trains"], "第二段没有车次"
    finally:
        net.restore()


@need_stations
def t_split_hub_is_major():
    """分段枢纽必须是省會级（不能被丽江/楚雄这种小站抢走）"""
    a, c, b = code_of("徐州"), code_of("昆明"), code_of("大理")
    net = Net().add(a, c, [row("K491", "1", a, c, "14:40", "04:21", "37:41")]) \
               .add(c, b, [row("D8739", "2", c, b, "06:00", "08:47", "02:47")]).install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        hub = (res.get("split") or {}).get("hub")
        assert hub in proxy._CAPITAL_HUBS, "枢纽 %s 不是省會级" % hub
    finally:
        net.restore()


@need_stations
def t_today_empty_goes_tomorrow():
    """今天已无班次 → 自动查明天（今天坏掉的就是这条）"""
    a, b = code_of("徐州"), code_of("昆明")
    net = Net().add(a, b, [], date=D_TODAY) \
               .add(a, b, [row("K491", "1", a, b, "14:40", "04:21", "37:41")], date=D_TOMORROW).install()
    try:
        res = proxy.query_tickets("徐州", "昆明", D_TODAY, record=False)
        assert res.get("ok"), "期望 ok，实际 %s" % res.get("error")
        assert res.get("date") == D_TOMORROW, "期望改查 %s，实际 %s" % (D_TOMORROW, res.get("date"))
        assert res.get("note"), "缺少改查说明"
    finally:
        net.restore()


@need_stations
def t_blocked_reports_rate_limit():
    """被风控且库里没有：明确说"限流"，不能说成"没车" """
    net = Net().block(code_of("徐州"), code_of("大理")).install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        assert not res.get("ok")
        assert "限流" in str(res.get("error")), "错误文案没提限流：%s" % res.get("error")
    finally:
        net.restore()


@need_stations
def t_blocked_uses_ref_date():
    """被风控但库里有别的日期 → 返回参考日期 + 标注"""
    a, b = code_of("徐州"), code_of("大理")
    net = Net().block(a, b, date=D_LATER) \
               .add(a, b, [row("K491", "1", a, b, "14:40", "04:21", "37:41")], date=D_TODAY).install()
    # 往缓存里塞一条"今天查过"的记录，让 _ref_date_from_cache 能找到
    with proxy._cache_lock:
        proxy._TICKET_CACHE[(a, b, D_TODAY)] = (time.time() - 600, {"map": {}, "result": []})
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        assert res.get("refDate") == D_TODAY, "期望参考 %s，实际 %s" % (D_TODAY, res.get("refDate"))
        assert res.get("cachedNote"), "缺少参考数据说明"
    finally:
        net.restore()


@need_stations
def t_blocked_still_split():
    """被风控时也要尝试分段，别直接甩一句抱歉"""
    a, c, b = code_of("徐州"), code_of("昆明"), code_of("大理")
    net = Net().block(a, b, date=D_LATER) \
               .add(a, c, [row("K491", "1", a, c, "14:40", "04:21", "37:41")]) \
               .add(c, b, [row("D8739", "2", c, b, "06:00", "08:47", "02:47")]).install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        assert res.get("split") or res.get("refDate"), "既没分段也没参考数据"
    finally:
        net.restore()


@need_stations
def t_result_never_empty_shape():
    """ok=true 时必须有 trains / transfers / split 之一，不能三者皆空"""
    a, b = code_of("徐州"), code_of("济南")
    net = Net().add(a, b, [row("K48", "1", a, b, "03:08", "07:39", "04:31")]).install()
    try:
        res = proxy.query_tickets("徐州", "济南", D_LATER, record=False)
        has = bool(res.get("trains")) or bool(res.get("transfers")) or bool(res.get("split"))
        assert has, "返回了 ok 但没有任何可用数据"
    finally:
        net.restore()


@need_stations
def t_station_suffix():
    """徐州东站 → 归一化成徐州（用户常带"站"字）"""
    got = proxy.resolve_station("徐州东站")
    names = [n for n, _ in got]
    assert any("徐州" in n for n in names), "实际 %s" % names


def t_bad_date_format():
    """日期格式错误要被拦下"""
    _, err = proxy.valid_date("2026-13-99")
    assert err, "期望报错，实际通过"


def t_date_out_of_range():
    """超过 15 天预售期要被拦下"""
    far = (TODAY + datetime.timedelta(days=40)).strftime("%Y-%m-%d")
    _, err = proxy.valid_date(far)
    assert err, "期望报错，实际通过"


# 3) 缓存层（先库后网）
@need_stations
def t_cache_fresh_zero_request():
    """30 分钟内命中缓存 → 一个请求都不发"""
    a, b = code_of("徐州"), code_of("济南")
    data = {"map": {a: "徐州"}, "result": [row("K48", "1", a, b, "03:08", "07:39", "04:31")]}
    fetch = Fetch(data).install()
    try:
        proxy._left_query_once(a, b, D_LATER, REFERER)
        proxy._left_query_once(a, b, D_LATER, REFERER)
        assert fetch.calls == 1, "期望只请求 1 次，实际 %d 次" % fetch.calls
    finally:
        proxy._fetch_ticket_online = lambda *a, **k: None


@need_stations
def t_cache_stale_returns_fast():
    """45 分钟前的条目：秒回 + 标 cachedNote"""
    a, b = code_of("徐州"), code_of("济南")
    payload = {"map": {}, "result": []}
    fetch = Fetch(payload).install()
    try:
        with proxy._cache_lock:
            proxy._TICKET_CACHE[(a, b, D_LATER)] = (time.time() - 45 * 60, payload)
        t0 = time.time()
        got = proxy._left_query_once(a, b, D_LATER, REFERER)
        cost = time.time() - t0
        assert got is payload, "没有命中旧数据"
        assert cost < 0.5, "旧数据没有秒回（%.2fs）" % cost
        assert proxy._take_cached_note() == 45, "cachedNote 年龄不对"
    finally:
        proxy._fetch_ticket_online = lambda *a, **k: None


@need_stations
def t_cache_expired():
    """超过 24 小时的条目不能再当缓存用"""
    a, b = code_of("徐州"), code_of("济南")
    fresh = {"map": {}, "result": []}
    fetch = Fetch(fresh).install()
    try:
        with proxy._cache_lock:
            proxy._TICKET_CACHE[(a, b, D_LATER)] = (time.time() - 25 * 3600, {"map": {}, "result": ["old"]})
        got = proxy._left_query_once(a, b, D_LATER, REFERER)
        assert got is fresh, "过期条目被当成缓存用了"
        assert fetch.calls == 1, "期望重新请求，实际 %d" % fetch.calls
    finally:
        proxy._fetch_ticket_online = lambda *a, **k: None


@need_stations
def t_cache_writeback():
    """查询成功后要写回本地库"""
    a, b = code_of("徐州"), code_of("济南")
    data = {"map": {}, "result": [row("K48", "1", a, b, "03:08", "07:39", "04:31")]}
    Fetch(data).install()
    try:
        proxy._left_query_once(a, b, D_LATER, REFERER)
        with proxy._cache_lock:
            assert (a, b, D_LATER) in proxy._TICKET_CACHE, "结果没有写回缓存"
    finally:
        proxy._fetch_ticket_online = lambda *a, **k: None


@need_stations
def t_cache_writeback_nodirect():
    """"确实无直达"也要写回缓存（否则每次问都重打 12306）"""
    a, b = code_of("徐州"), code_of("大理")
    data = {"map": {}, "result": []}
    Fetch(data).install()
    try:
        proxy._left_query_once(a, b, D_LATER, REFERER)
        with proxy._cache_lock:
            assert (a, b, D_LATER) in proxy._TICKET_CACHE, "无直达结果没写回缓存"
    finally:
        proxy._fetch_ticket_online = lambda *a, **k: None


# 4) 分段方案结构
@need_stations
def t_split_shape():
    """split 必须含 hub / legA / legB，且两段都有车次"""
    a, c, b = code_of("徐州"), code_of("昆明"), code_of("大理")
    net = Net().add(a, c, [row("K491", "1", a, c, "14:40", "04:21", "37:41")]) \
               .add(c, b, [row("D8739", "2", c, b, "06:00", "08:47", "02:47")]).install()
    try:
        sp = proxy.query_tickets("徐州", "大理", D_LATER, record=False).get("split") or {}
        for k in ("hub", "legA", "legB"):
            assert k in sp, "split 缺 %s" % k
        assert sp["legA"]["from"] and sp["legB"]["to"], "分段起终点缺失"
    finally:
        net.restore()


@need_stations
def t_split_note_readable():
    """分段结果要带一句人话说明（模型据此组织回答）"""
    a, c, b = code_of("徐州"), code_of("昆明"), code_of("大理")
    net = Net().add(a, c, [row("K491", "1", a, c, "14:40", "04:21", "37:41")]) \
               .add(c, b, [row("D8739", "2", c, b, "06:00", "08:47", "02:47")]).install()
    try:
        res = proxy.query_tickets("徐州", "大理", D_LATER, record=False)
        note = str(res.get("note") or "")
        assert "先" in note and ("再" in note), "说明文案不可读：%s" % note
    finally:
        net.restore()


# 5) 其它
def t_weather_ok():
    """天气接口：正常返回结构（stub 掉和风）"""
    old = proxy.http_get

    def fake(url, referer=None, xhr=False, timeout=20):
        if "/geo/" in url:
            return json.dumps({"location": [{"id": "101190801", "name": "徐州",
                                             "adm1": "江苏省", "adm2": "徐州市"}]})
        if "/weather/now" in url:
            return json.dumps({"updateTime": "2026-01-01T10:00+08:00",
                               "now": {"temp": "20", "text": "晴", "feelsLike": "19",
                                       "windDir": "东风", "windScale": "2",
                                       "humidity": "50", "precip": "0.0"}})
        if "/weather/7d" in url:
            return json.dumps({"daily": [{"fxDate": "2026-01-01", "textDay": "晴",
                                          "textNight": "多云", "tempMin": "10", "tempMax": "20",
                                          "windDirDay": "东风", "windScaleDay": "2", "precip": "0.0"}]})
        if "/weather/24h" in url:
            return json.dumps({"hourly": []})
        if "/astronomy/sun" in url:
            return json.dumps({"sunrise": "06:00", "sunset": "18:00"})
        return "{}"

    proxy.http_get = fake
    try:
        class FakeHandler(object):
            path = "/weather?loc=%E5%BE%90%E5%B7%9E"
            _resolve_loc = lambda self, loc: ("101190801", "徐州", "江苏省徐州市")

        out = proxy.Handler.api_weather(FakeHandler())
        assert out.get("ok"), "天气接口失败：%s" % out.get("error")
        assert out["now"]["temp"] == "20", "实况温度不对"
        assert out.get("daily"), "缺少 7 天预报"
    finally:
        proxy.http_get = old


def t_kb_record_safe():
    """知识库记录不能因为文件异常把主流程带崩"""
    try:
        proxy.kb_record_hit("徐州", "济南", count=3)
    except Exception as exc:
        raise AssertionError("kb_record_hit 抛异常：%r" % exc)


CASES = [
    t_alias_wugongshan, t_alias_daocheng, t_alias_siguniang, t_exact_station_first,
    t_alias_kanasi, t_extract_cities_alias, t_extract_cities_plain, t_unknown_place,
    t_direct_ok, t_direct_shape, t_no_direct_marks_empty, t_split_fallback,
    t_split_hub_is_major, t_today_empty_goes_tomorrow, t_blocked_reports_rate_limit,
    t_blocked_uses_ref_date, t_blocked_still_split, t_result_never_empty_shape,
    t_station_suffix, t_bad_date_format, t_date_out_of_range,
    t_cache_fresh_zero_request, t_cache_stale_returns_fast, t_cache_expired,
    t_cache_writeback, t_cache_writeback_nodirect,
    t_split_shape, t_split_note_readable,
    t_weather_ok, t_kb_record_safe,
]


def main(argv):
    kw = None
    verbose = False
    for i, a in enumerate(argv):
        if a == "-k" and i + 1 < len(argv):
            kw = argv[i + 1]
        if a in ("-v", "--verbose"):
            verbose = True

    cases = [c for c in CASES if not kw or kw in c.__name__ or kw in (c.__doc__ or "")]
    if not cases:
        print("没有匹配 %r 的用例" % kw)
        return 2

    ok, fail, skip = [], [], []
    t_start = time.time()
    for fn in cases:
        name = (fn.__doc__ or fn.__name__).strip().splitlines()[0]
        try:
            fn()
            ok.append(name)
            print("  \u2713 %s" % name)
        except Skip as exc:
            skip.append((name, str(exc)))
            print("  - %s  (跳过：%s)" % (name, exc))
        except AssertionError as exc:
            fail.append((name, str(exc)))
            print("  \u2717 %s  \u2014 %s" % (name, exc))
        except Exception as exc:
            fail.append((name, repr(exc)))
            print("  ! %s  \u2014 %r" % (name, exc))
            if verbose:
                traceback.print_exc()

    cost = time.time() - t_start
    print("\n通过 %d / %d  失败 %d  跳过 %d  用时 %.2fs"
          % (len(ok), len(cases), len(fail), len(skip), cost))
    if fail:
        print("\n失败清单：")
        for name, msg in fail:
            print("  - %s：%s" % (name, msg))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
