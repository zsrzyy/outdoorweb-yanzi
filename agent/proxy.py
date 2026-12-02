# -*- coding: utf-8 -*-
"""
燕子户外 · 本地智能体代理（多线程版）
能力：
  1. /chat   转发 DeepSeek 问答（多线程，并发请求不再卡死）
  2. /weather 和风天气实时 + 3 天预报
  3. /train  12306 车次时刻表（按车次号，如 G101）
  4. /tickets 站站火车/高铁余票（如 徐州 -> 济南，自动覆盖城市全部车站）
  5. /cheapest 最便宜出行方案（如 从成都到大理最便宜的方案，含票价与车次信息）
  6. /deepseek/chat/completions  DeepSeek 透传（服务端注入 Key，支持流式 SSE）
用法：保持窗口运行；静默启动用同目录「静默启动.vbs」。
"""
import json
import gzip
import math
import os
import random
import re
import sys
import gzip
import ssl
import time
import base64
import hashlib
import hmac
import threading
import datetime
import urllib.request
import urllib.error
import urllib.parse
import http.cookiejar
from concurrent.futures import ThreadPoolExecutor
try:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
except ImportError:  # Python 3.6 兼容：3.7 才内置 ThreadingHTTPServer
    from http.server import BaseHTTPRequestHandler
    from socketserver import ThreadingMixIn, TCPServer

    class ThreadingHTTPServer(ThreadingMixIn, TCPServer):
        daemon_threads = True
        allow_reuse_address = True

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(BASE_DIR, "config.txt")
API_URL = "https://api.deepseek.com/v1/responses"
MODEL = "deepseek-chat"
# 监听地址：默认 127.0.0.1（本机 Nginx 直连）；若 Nginx 跑在 Docker 容器里
# （如 1Panel 的 OpenResty），需设 YANZI_HOST=0.0.0.0 让容器经 172.17.0.1 访问，
# 并确保云防火墙不放行 8899（否则代理直接暴露公网）。
HOST = os.environ.get("YANZI_HOST", "127.0.0.1")
PORT = int(os.environ.get("YANZI_PORT", "8899"))

# 安全配置：跨域白名单 + AI 通道口令（部署时用环境变量覆盖，缺省只放行本地站点）
ALLOWED_ORIGINS = [x.strip() for x in os.environ.get(
    "YZ_ALLOWED_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000,null"
).split(",") if x.strip()]
def _read_secret(path):  # 读首行文本（密钥文件通用），文件缺失返回空
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return f.readline().strip()
    except OSError:
        return ""

# 口令密钥只认 proxy_secret.txt 文件（存在=开启校验；改名/缺失=关闭）。
# 不再读环境变量：全局 env 会对所有进程强开校验，导致无口令逻辑的旧页面被 403 挡住。
PROXY_SECRET = _read_secret(os.path.join(BASE_DIR, "proxy_secret.txt"))

# 和风天气（Key 从 qweather_key.txt 读取，不入 git；Host 为账号专属 API 域名）
QWEATHER_HOST = "https://mh78m47ufw.re.qweatherapi.com"
QWEATHER_KEY_FILE = os.path.join(BASE_DIR, "qweather_key.txt")
QWEATHER_KEY = None
try:
    with open(QWEATHER_KEY_FILE, "r", encoding="utf-8") as _f:
        QWEATHER_KEY = _f.read().strip() or None
except Exception:
    pass
XZ_LOC = "101190801"  # 徐州

def get_qweather_key():
    """每次取数时重读 key 文件——用户填好 Key 立即生效，无需重启代理。"""
    global QWEATHER_KEY
    try:
        with open(QWEATHER_KEY_FILE, "r", encoding="utf-8") as _f:
            k = _f.read().strip() or None
        if k and k != "YOUR_QWEATHER_API_KEY_HERE":
            QWEATHER_KEY = k
    except Exception:
        pass
    return QWEATHER_KEY

# 聚合数据（兜底数据源）：12306 直连被风控/无数据时，用聚合数据火车时刻表接口兜底
JUHE_URL = "https://apis.juhe.cn/fapigw/train/query"
JUHE_KEY_FILE = os.path.join(BASE_DIR, "juhe_key.txt")

# 本机 Python 缺 CA 证书，外呼统一跳过证书校验
SSL_CTX = ssl._create_unverified_context()
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

# 全局 opener（带 cookie 管理，12306 需要会话 cookie）
_cj = http.cookiejar.CookieJar()
OPENER = urllib.request.build_opener(
    urllib.request.HTTPSHandler(context=SSL_CTX),
    urllib.request.HTTPCookieProcessor(_cj),
)


def http_get(url, referer=None, xhr=False, timeout=20):
    headers = {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    if referer:
        headers["Referer"] = referer
    if xhr:
        headers["X-Requested-With"] = "XMLHttpRequest"
    req = urllib.request.Request(url, headers=headers)
    with OPENER.open(req, timeout=timeout) as r:
        data = r.read()
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        return data.decode("utf-8-sig", "ignore")


# 大批量换乘查询时每个线程用独立 opener（各自 cookie + init），避免共享会话互相挤占
_tls = threading.local()

# 全局限速：所有 12306 请求发起间隔不小于 0.35 秒 + 随机抖动，宁慢不拦（风控按突发量触发）
_rl_lock = threading.Lock()
_rl_last = [0.0]

# 12306 熔断：连续多次确认被拦才拉闸（拦截是按请求概率性的，单次失败不足以定性），
# 30 秒窗口内不再逐站对硬撞；任一查询成功立即复位，避免压住刚恢复的放行窗口
_block_lock = threading.Lock()
_blocked_until = [0.0]


def _mark_blocked():
    with _block_lock:
        if time.time() > _blocked_until[0]:
            _blocked_until[0] = time.time() + 30


def _clear_blocked():
    with _block_lock:
        _blocked_until[0] = 0.0


def _is_blocked():
    with _block_lock:
        return time.time() < _blocked_until[0]


# 陈旧数据标记：回退 24h 缓存时记录最旧年龄，随响应透出 staleNote 供模型如实告知用户
_stale_lock = threading.Lock()
_stale_max = [0]


def _mark_stale(mins):
    with _stale_lock:
        if mins > _stale_max[0]:
            _stale_max[0] = mins


def _take_stale_note():
    with _stale_lock:
        m = _stale_max[0]
        _stale_max[0] = 0
    return m


def stale_note_text(mins):
    return "部分车次数据为 %d 分钟前的缓存（12306 临时限流，仅供参考）" % mins


def _rate_gate():
    with _rl_lock:
        now = time.time()
        wait = 0.35 + random.uniform(0, 0.15) - (now - _rl_last[0])
        if wait > 0:
            time.sleep(wait)
        _rl_last[0] = time.time()


# 简单 TTL 缓存：余票 30 分钟、票价 30 分钟（同一问题反复问不再打 12306）
_TICKET_CACHE = {}
_PRICE_CACHE = {}
_cache_lock = threading.Lock()

# 「先查本地库，库里没有再打 12306，查完写回库」：
#   ≤30 分钟   → 直接命中，一个请求都不发
#   30 分钟~24h → 先把旧数据给用户（秒回），同时后台线程刷新写回库
#   >24h / 没记录 → 打 12306，成功后写回库（并落盘 .ticket_cache.json，重启不丢）
TICKET_TTL_FRESH = 1800
TICKET_TTL_STALE = 24 * 3600

_REFRESHING = set()
_refresh_lock = threading.Lock()

_cached_age = [0]
_cached_lock = threading.Lock()


def _mark_cached(mins):
    """记录"本次用的是库里 30 分钟以上的旧数据"（和风控回退的 stale 区分开）。"""
    with _cached_lock:
        _cached_age[0] = max(_cached_age[0], mins)


def _take_cached_note():
    with _cached_lock:
        v = _cached_age[0]
        _cached_age[0] = 0
    return v


# ---------------- 运行轨迹（一行一次调用，出问题直接翻日志，不用复现） ----------------
TRACE_FILE = os.path.join(BASE_DIR, "trace.jsonl")
_trace_lock = threading.Lock()


def trace(event, **kw):
    """追加一行 JSONL。字段刻意保持扁平，方便 grep / 导入表格。"""
    try:
        rec = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "ev": event}
        rec.update(kw)
        line = json.dumps(rec, ensure_ascii=False, default=str)
        with _trace_lock:
            with open(TRACE_FILE, "a", encoding="utf-8") as f:
                f.write(line + "\n")
    except Exception:
        pass


def _ref_date_from_cache(from_stations, to_stations, date_str):
    """同一条线路在本地库里存着别的日期时，挑最近写入的那天作为参考。
    返回 (date, age_min) 或 None。"""
    fc_set = set(c for _, c in from_stations)
    tc_set = set(c for _, c in to_stations)
    now = time.time()
    with _cache_lock:
        items = list(_TICKET_CACHE.items())
    best = None
    for k, v in items:
        try:
            fc, tc, ds = k
        except Exception:
            continue
        if ds == date_str or fc not in fc_set or tc not in tc_set:
            continue
        if now - v[0] > TICKET_TTL_STALE:
            continue
        if best is None or v[0] > best[2]:
            best = (ds, max(1, int((now - v[0]) / 60)), v[0])
    return (best[0], best[1]) if best else None


def _cache_get(cache, key, ttl):
    with _cache_lock:
        item = cache.get(key)
        if item and time.time() - item[0] < ttl:
            return item[1]
    return None


def _cache_get_stale(cache, key, max_ttl):
    """带年龄的读取：返回 (值, 年龄分钟) 或 None。用于被风控时回退陈旧数据。"""
    with _cache_lock:
        item = cache.get(key)
        if item and time.time() - item[0] < max_ttl:
            return item[1], max(1, int((time.time() - item[0]) / 60))
    return None


def _cache_set(cache, key, val):
    with _cache_lock:
        cache[key] = (time.time(), val)
    if cache is _TICKET_CACHE:
        _cache_dirty[0] = True
    if cache is _TICKET_CACHE:
        _maybe_dump_tickets()
    elif cache is _PRICE_CACHE:
        _maybe_dump_prices()


# 余票缓存落盘：12306 风控偶尔全天收紧，磁盘缓存保证「成功过的问题 24h 内永远有答案」，
# 代理重启/换天也不丢。落盘节流：最快 30 秒一次。
_TICKET_CACHE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".ticket_cache.json")
_dump_lock = threading.Lock()
_last_dump = [0.0]


_TICKET_CACHE_MAX = 300          # 条目上限：超了淘汰最旧的，防止文件无限长
_cache_dirty = [False]           # 只有真的写进过新数据才落盘（原来每 30 秒无条件重写整份）


def _prune_ticket_cache():
    """删过期条目；仍超上限时删最旧的。调用方需持 _cache_lock。"""
    now = time.time()
    for k in [k for k, v in _TICKET_CACHE.items() if now - v[0] > TICKET_TTL_STALE]:
        _TICKET_CACHE.pop(k, None)
    over = len(_TICKET_CACHE) - _TICKET_CACHE_MAX
    if over > 0:
        victims = sorted(_TICKET_CACHE.items(), key=lambda kv: kv[1][0])[:over]
        for k, _v in victims:
            _TICKET_CACHE.pop(k, None)


def _read_json_maybe_gz(path):
    """同一个文件名，可能是 gzip 也可能是普通 JSON —— 按文件头判断，免去迁移。"""
    with open(path, "rb") as f:
        head = f.read(2)
    if head == b"\x1f\x8b":
        with gzip.open(path, "rt", encoding="utf-8") as f:
            return json.load(f)
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _maybe_dump_tickets():
    if not _cache_dirty[0]:
        return
    now = time.time()
    with _dump_lock:
        if now - _last_dump[0] < 30:
            return
        _last_dump[0] = now
        _cache_dirty[0] = False
    try:
        with _cache_lock:
            _prune_ticket_cache()
            snap = {repr(k): v for k, v in _TICKET_CACHE.items()}
        tmp = _TICKET_CACHE_FILE + ".tmp"
        # 原始 12306 响应重复度极高，gzip 后通常只有原来的 1/8 左右
        with gzip.open(tmp, "wt", encoding="utf-8") as f:
            json.dump(snap, f, ensure_ascii=False)
        os.replace(tmp, _TICKET_CACHE_FILE)
    except Exception:
        pass


def _load_ticket_cache():
    try:
        snap = _read_json_maybe_gz(_TICKET_CACHE_FILE)
        import ast
        now = time.time()
        for k, v in snap.items():
            try:
                key = ast.literal_eval(k)
            except Exception:
                continue
            if isinstance(v, list) and len(v) == 2 and now - v[0] < TICKET_TTL_STALE:
                _TICKET_CACHE[key] = (v[0], v[1])
        _prune_ticket_cache()
    except Exception:
        pass


_load_ticket_cache()


# 票价缓存同样落盘：/cheapest 需要「余票+票价」两样才能算出最便宜方案，
# 只持久化余票的话，重启后拦截波里票价全空，直达比价照样做不出来。
_PRICE_CACHE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".price_cache.json")


def _maybe_dump_prices():
    now = time.time()
    with _dump_lock:
        if now - _last_dump[0] < 30:
            return
        _last_dump[0] = now
    try:
        with _cache_lock:
            snap = {}
            for k, v in _PRICE_CACHE.items():
                if time.time() - v[0] < 24 * 3600:
                    snap[repr(k)] = v
        tmp = _PRICE_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(snap, f, ensure_ascii=False)
        os.replace(tmp, _PRICE_CACHE_FILE)
    except Exception:
        pass


def _load_price_cache():
    try:
        with open(_PRICE_CACHE_FILE, "r", encoding="utf-8") as f:
            snap = json.load(f)
        import ast
        now = time.time()
        for k, v in snap.items():
            try:
                key = ast.literal_eval(k)
            except Exception:
                continue
            if isinstance(v, list) and len(v) == 2 and isinstance(v[1], dict) and now - v[0] < 24 * 3600:
                _PRICE_CACHE[key] = (v[0], v[1])
    except Exception:
        pass


_load_price_cache()


# ===================== 线路知识库（KB）=====================
# 热门线路每天清晨预刷新进缓存：热门问题秒回、基本不碰 12306，天然免疫风控；
# 用户查过的线路自动记热度，热门的自动纳入预热轮换。
# 稳定性三原则：① 所有读写吞异常，KB 出任何问题都不影响正常查询；
# ② 落盘 tmp + os.replace 原子写，掉电/崩溃不会留下半截文件；
# ③ 容量上限 + 热度淘汰，文件不会无限膨胀。

KB_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kb_routes.json")
KB_HOT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kb_hot_routes.txt")
KB_MAX_ROUTES = 2000   # 学习线路容量上限
KB_WARM_HOUR = 6       # 每天预热时刻（12306 售票系统 5 点开，6 点稳妥）
KB_WARM_GAP = 3.0      # 预热请求间隔（秒）
_KB_LOCK = threading.Lock()
_KB = {"routes": {}}   # "出发-到达" -> {"hits": n, "last": ts}
_KB_LAST_SAVE = [0.0]

KB_DEFAULT_ROUTES = [
    "徐州-北京", "北京-徐州", "徐州-上海", "上海-徐州", "徐州-南京", "南京-徐州",
    "徐州-青岛", "青岛-徐州", "徐州-泰安", "泰安-徐州", "徐州-曲阜", "曲阜-徐州",
    "徐州-合肥", "合肥-徐州", "徐州-西安", "西安-徐州", "徐州-武汉", "武汉-徐州",
    "徐州-郑州", "郑州-徐州", "徐州-济南", "济南-徐州", "徐州-杭州", "杭州-徐州",
    "徐州-泰山", "泰山-徐州", "徐州-黄山", "黄山-徐州", "徐州-张家界", "张家界-徐州",
    "徐州-成都", "成都-徐州", "徐州-重庆", "重庆-徐州", "徐州-昆明", "昆明-徐州",
    "徐州-厦门", "厦门-徐州", "徐州-贵阳", "贵阳-徐州", "徐州-长沙", "长沙-徐州",
    "徐州-洛阳", "洛阳-徐州", "徐州-南昌", "南昌-徐州",
]


def _kb_load():
    try:
        with open(KB_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("routes"), dict):
            _KB["routes"] = data["routes"]
    except FileNotFoundError:
        pass
    except Exception:
        # 文件损坏：改名隔离保存现场，从空白重建，绝不崩
        try:
            os.replace(KB_FILE, KB_FILE + ".corrupt-%d" % int(time.time()))
        except Exception:
            pass


def _kb_save():
    try:
        tmp = KB_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_KB, f, ensure_ascii=False)
        os.replace(tmp, KB_FILE)
        _KB_LAST_SAVE[0] = time.time()
    except Exception:
        pass


def kb_record_hit(fr, to, count=None):
    """查询成功后记热度 + 线路摘要（车次数 / 是否无直达 / 最近成功时间）。吞异常，绝不影响主流程。"""
    try:
        key = "%s-%s" % (fr, to)
        with _KB_LOCK:
            r = _KB["routes"].setdefault(key, {"hits": 0, "last": 0})
            r["hits"] = int(r.get("hits", 0)) + 1
            r["last"] = time.time()
            if count is not None:
                r["lastOk"] = time.time()
                r["count"] = int(count)
                r["noDirect"] = (int(count) == 0)
            if len(_KB["routes"]) > KB_MAX_ROUTES:  # 超容量：淘汰热度最低的
                victims = sorted(_KB["routes"].items(),
                                 key=lambda kv: kv[1].get("hits", 0))[:len(_KB["routes"]) - KB_MAX_ROUTES]
                for vk, _ in victims:
                    _KB["routes"].pop(vk, None)
        # 落盘节流：最快 10 秒一次（查询不密集，文件只有几十 KB）
        if time.time() - _KB_LAST_SAVE[0] >= 10:
            _kb_save()
    except Exception:
        pass


def _kb_hot_list():
    """预热清单 = kb_hot_routes.txt（可手动增删）+ 学习热度 ≥3 的线路，去重。"""
    routes = []
    try:
        with open(KB_HOT_FILE, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "-" in line:
                    routes.append(line)
    except FileNotFoundError:
        try:
            with open(KB_HOT_FILE, "w", encoding="utf-8") as f:
                f.write("# 热门线路清单：一行一条，格式 出发-到达。改完重启代理生效。\n")
                f.write("\n".join(KB_DEFAULT_ROUTES) + "\n")
        except Exception:
            pass
        routes = list(KB_DEFAULT_ROUTES)
    except Exception:
        routes = list(KB_DEFAULT_ROUTES)
    try:
        with _KB_LOCK:
            learned = sorted(((v.get("hits", 0), k) for k, v in _KB["routes"].items()
                              if v.get("hits", 0) >= 3), reverse=True)
        for _, k in learned:
            if "-" in k and k not in routes:
                routes.append(k)
    except Exception:
        pass
    return routes[:240]


def _kb_warm_one(route, date_str):
    """预热一条线路：已有新鲜缓存就跳过（不白发请求），否则实时查一次填缓存。"""
    try:
        fr, to = route.split("-", 1)
        from_stations = resolve_station(fr)
        to_stations = resolve_station(to)
        if not from_stations or not to_stations:
            return False
        if _cache_get(_TICKET_CACHE, (from_stations[0][1], to_stations[0][1], date_str), 1200) is not None:
            return True
        data = query_tickets(fr, to, date_str, record=False)
        return bool(data.get("ok"))
    except Exception:
        return False


def _kb_warmup_round():
    routes = _kb_hot_list()
    today = datetime.date.today()
    dates = [today.strftime("%Y-%m-%d"), (today + datetime.timedelta(days=1)).strftime("%Y-%m-%d")]
    for route in routes:
        if "-" not in route:
            continue
        for ds in dates:
            _kb_warm_one(route, ds)
            time.sleep(KB_WARM_GAP)


def _kb_warmup_loop():
    # 启动后先温和补一轮（有新鲜缓存的自动跳过），之后每天 KB_WARM_HOUR 点整一轮
    while True:
        try:
            _kb_warmup_round()
        except Exception:
            pass
        try:
            now = datetime.datetime.now()
            nxt = now.replace(hour=KB_WARM_HOUR, minute=0, second=0, microsecond=0)
            if nxt <= now:
                nxt += datetime.timedelta(days=1)
            time.sleep(max(60.0, (nxt - now).total_seconds()))
        except Exception:
            time.sleep(3600)


_kb_load()


def _tls_opener():
    op = getattr(_tls, "op", None)
    if op is None:
        cj = http.cookiejar.CookieJar()
        op = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=SSL_CTX),
            urllib.request.HTTPCookieProcessor(cj),
        )
        headers = {"User-Agent": UA}
        _rate_gate()
        with op.open(urllib.request.Request(
            "https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc",
            headers=headers), timeout=20) as r:
            r.read()
        _tls.op = op
    return op


def _http_tls(url, referer=None, xhr=False, timeout=20):
    headers = {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    if referer:
        headers["Referer"] = referer
    if xhr:
        headers["X-Requested-With"] = "XMLHttpRequest"
    op = _tls_opener()
    _rate_gate()
    with op.open(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
        data = r.read()
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        return data.decode("utf-8-sig", "ignore")


def load_key():
    """DeepSeek Key：环境变量 DEEPSEEK_KEY 优先；本地开发兜底读 config.txt（git 已忽略）。"""
    env = os.environ.get("DEEPSEEK_KEY")
    if env:
        return env.strip()
    with open(CONFIG, "r", encoding="utf-8") as f:
        return f.read().strip()


def load_juhe_key():
    """读取聚合数据 key（juhe_key.txt，git 忽略）；未配置返回 None。"""
    try:
        with open(JUHE_KEY_FILE, "r", encoding="utf-8") as f:
            k = f.read().strip()
        return k or None
    except Exception:
        return None


def _mins(s):
    p = (s or "").split(":")
    return int(p[0]) * 60 + int(p[1]) if len(p) == 2 else 0


# ===================== 12306 火车票 =====================

_STATION_MAP = None  # 站名 -> telecode
_CITY_MAP = None     # 城市名 -> [(站名, code)]


def _norm_city(name):
    return (name or "").strip().rstrip("市县区").strip()


# 户外目的地 → 最近的有火车站的城市
# 12306 站名表里没有「稻城」「武功山」这类景区名，直接查会「认不出」；
# 更糟的是模糊匹配会命中同名异地（武功山 → 陕西「武功」站），把用户导到反方向。
# 这里显式建立景区到最近车站城市的映射，优先于站名模糊匹配。
OUTDOOR_ALIAS = {
    # 华东
    "武功山": "萍乡", "羊狮慕": "萍乡", "明月山": "宜春", "三清山": "玉山",
    "庐山": "九江", "龙虎山": "鹰潭", "武夷山": "武夷山", "雁荡山": "雁荡山",
    "东极岛": "舟山", "枸杞岛": "舟山", "花鸟岛": "舟山", "南麂岛": "平阳",
    "婺源": "婺源", "黄山": "黄山", "宏村": "黄山", "塔川": "黄山", "徽杭古道": "绩溪",
    # 华北 / 太行
    "太白山": "宝鸡", "鳌太": "宝鸡", "华山": "华山", "嵩山": "登封",
    "老君山": "洛阳", "云台山": "焦作", "太行山": "新乡", "郭亮村": "新乡",
    "五台山": "五台山", "坝上草原": "承德", "乌兰布统": "赤峰",
    # 西南
    "稻城": "香格里拉", "稻城亚丁": "香格里拉", "亚丁": "香格里拉",
    "雨崩": "香格里拉", "梅里雪山": "香格里拉", "德钦": "香格里拉",
    "虎跳峡": "丽江", "泸沽湖": "丽江", "哈巴雪山": "丽江", "玉龙雪山": "丽江",
    "四姑娘山": "成都", "贡嘎山": "成都", "牛背山": "雅安", "海螺沟": "泸定",
    "毕棚沟": "成都", "达古冰川": "成都", "色达": "成都",
    "神农架": "神农架", "恩施大峡谷": "恩施", "屏山峡谷": "恩施",
    "张家界": "张家界", "凤凰古城": "吉首", "墨脱": "林芝",
    "珠峰大本营": "日喀则", "冈仁波齐": "拉萨", "纳木错": "拉萨",
    # 西北 / 东北
    "喀纳斯": "乌鲁木齐", "禾木": "乌鲁木齐", "可可托海": "富蕴",
    "呼伦贝尔": "海拉尔", "额济纳": "额济纳", "腾格里": "中卫", "沙坡头": "中卫",
    "青海湖": "西宁", "祁连": "祁连", "张掖丹霞": "张掖",
    "赛里木湖": "博乐", "伊犁": "伊宁", "那拉提": "伊宁",
    "长白山": "白河", "雪乡": "亚布力", "五大连池": "五大连池",
}


def alias_station(name):
    """景区/别名 → 最近火车站城市；不是别名则原样返回"""
    t = _norm_city(name)
    return OUTDOOR_ALIAS.get(t) or (name or "").strip()


def _city_candidates(station_name):
    """徐州东 -> ['徐州']；济南西 -> ['济南']；石家庄 -> ['石家庄']"""
    suffixes = ["东", "西", "南", "北", "新", "老", "站"]
    cands = [station_name]
    for sfx in suffixes:
        if station_name.endswith(sfx) and len(station_name) > 2:
            cands.append(station_name[:-1])
    out = []
    for c in cands:
        c = _norm_city(c)
        if c and c not in out:
            out.append(c)
    return out


# 站名码表落盘：12306 的 station_name.js 半年才变一次，没必要每次冷启动都去拉一次
# （既能省一个 12306 请求，也让离线/评测场景能跑起来）
_STATION_CACHE_FILE = os.path.join(BASE_DIR, ".stations.json")
_STATION_CACHE_DAYS = 7


def _station_body_from_disk():
    try:
        if time.time() - os.path.getmtime(_STATION_CACHE_FILE) < _STATION_CACHE_DAYS * 86400:
            with open(_STATION_CACHE_FILE, "r", encoding="utf-8") as f:
                return f.read() or None
    except Exception:
        pass
    return None


def load_stations():
    """加载 12306 站名码表：@缩写|站名|telecode|拼音|首字母|序号@..."""
    global _STATION_MAP, _CITY_MAP
    if _STATION_MAP is not None:
        return
    body = _station_body_from_disk()
    if not body:
        raw = http_get("https://kyfw.12306.cn/otn/resources/js/framework/station_name.js",
                       referer="https://www.12306.cn/")
        body = raw.strip().rstrip(";").split("=", 1)[-1].strip("'\"\n ")
        try:
            with open(_STATION_CACHE_FILE, "w", encoding="utf-8") as f:
                f.write(body)
        except Exception:
            pass
    name2code = {}
    for chunk in body.split("@"):
        p = chunk.split("|")
        if len(p) >= 3 and p[1]:
            name2code[p[1]] = p[2]
    city = {}
    for name, code in name2code.items():
        for cn in _city_candidates(name):
            city.setdefault(cn, []).append((name, code))
    _STATION_MAP = name2code
    _CITY_MAP = city


def resolve_station(text):
    """把用户输入的城市/车站名解析为 [(站名, telecode)]，精确车站优先，其次城市全部车站。
    景区/户外地名先过别名表（武功山 → 萍乡），避免模糊匹配命中同名异地。"""
    load_stations()
    t = _norm_city(text)
    # 用户常说"徐州东站""北京南站"，站名表里存的是"徐州东"，去掉尾字"站"再匹配
    if len(t) > 2 and t.endswith("站"):
        t = t[:-1]
    if t in _STATION_MAP:
        return [(t, _STATION_MAP[t])]
    a = OUTDOOR_ALIAS.get(t)
    if a:
        t = _norm_city(a)
        if t in _STATION_MAP:
            return [(t, _STATION_MAP[t])]
    if t in _CITY_MAP:
        stations = list(_CITY_MAP[t])
        stations.sort(key=lambda x: (0 if _norm_city(x[0]) == t else 1, x[0]))
        return stations[:4]
    hits = [(n, c) for n, c in _STATION_MAP.items() if t in n]
    return hits[:4]


def query_train_code(code, date_str):
    """按车次号查时刻表"""
    code = code.strip().upper()
    load_stations()
    ymd = date_str.replace("-", "")
    search_url = ("https://search.12306.cn/search/v1/train/search?keyword=%s&date=%s"
                  % (urllib.parse.quote(code), ymd))
    raw = http_get(search_url, referer="https://www.12306.cn/")
    data = json.loads(raw).get("data") or []
    if not data:
        return {"ok": False, "error": "没查到车次 %s，确认一下车次号和日期（只能查今天起 15 天内）。" % code}
    item = next((x for x in data if x.get("station_train_code", "").upper() == code), data[0])
    from_name, to_name = item["from_station"], item["to_station"]
    fc = _STATION_MAP.get(from_name) or resolve_station(from_name)[0][1]
    tc = _STATION_MAP.get(to_name) or resolve_station(to_name)[0][1]
    tt_url = ("https://www.12306.cn/index/otn/czxx/queryByTrainNo?train_no=%s"
              "&from_station_telecode=%s&to_station_telecode=%s&depart_date=%s"
              % (item["train_no"], fc, tc, date_str))
    raw2 = http_get(tt_url, referer="https://www.12306.cn/")
    d2 = json.loads(raw2)
    stops_raw = (d2.get("data") or {}).get("data") or []
    if not stops_raw:
        return {"ok": False, "error": "12306 暂未返回 %s 在 %s 的时刻表，换个日期试试。" % (code, date_str)}
    stops = []
    for s in stops_raw:
        stops.append({
            "no": s.get("station_no", ""),
            "name": s.get("station_name", ""),
            "arrive": s.get("arrive_time", ""),
            "start": s.get("start_time", ""),
            "stop": s.get("stopover_time", "") or "----",
        })
    return {
        "ok": True, "code": item["station_train_code"], "date": date_str,
        "from": from_name, "to": to_name, "train_no": item["train_no"],
        "total": len(stops), "stops": stops,
    }


def _seat_cells(code, rows):
    """根据车次类型提取余票"""
    cells = rows.split("|")

    def v(i):
        x = cells[i] if i < len(cells) else ""
        return x if x else "--"
    if code[:1] in ("G", "D", "C"):
        return [
            {"label": "二等座", "value": v(30)},
            {"label": "一等座", "value": v(31)},
            {"label": "商务/特等", "value": v(32)},
            {"label": "无座", "value": v(26)},
        ]
    return [
        {"label": "硬座", "value": v(29)},
        {"label": "硬卧", "value": v(28)},
        {"label": "软卧", "value": v(23)},
        {"label": "无座", "value": v(26)},
    ]


def query_tickets(from_text, to_text, date_str, record=True, allow_ref=True, light=False, fast=False, max_st=None, budget=24.0):
    """站站余票：城市自动展开为全部车站，两两查询后合并去重。record=False 供 KB 预热用（不计热度）。

    budget：整次查询的时间上限（秒）。超了就跳过后面那些"锦上添花"的兜底，
    宁可少给一个方案，也别让用户干等一分钟。"""
    _t0 = time.time()

    def _left():
        return budget - (time.time() - _t0)

    from_stations = resolve_station(from_text)
    to_stations = resolve_station(to_text)
    # max_st：兜底路径只查每侧最主要的几个站，避免 4×4=16 个站对被限速器串行拖成 20 多秒
    if max_st:
        from_stations = from_stations[:max_st]
        to_stations = to_stations[:max_st]
    if not from_stations:
        return {"ok": False, "error": "没认出出发地「%s」，请用车站所在城市名，如 徐州" % from_text}
    if not to_stations:
        return {"ok": False, "error": "没认出到达地「%s」，请用车站所在城市名，如 济南" % to_text}

    # 各线程独立会话，_left_query_once 内部会先 init 并在被风控时退避重试
    referer = "https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc"

    def one_pair(pair):
        (fn, fc), (tn, tc) = pair
        return _left_query_once(fc, tc, date_str, referer, fast=fast)

    pairs = [(a, b) for a in from_stations for b in to_stations]
    merged, seen, name_map = [], set(), {}
    got_any = False  # 是否至少有一个站对拿到了正常载荷（区分限流与真无车）
    with ThreadPoolExecutor(max_workers=6) as ex:
        for data in ex.map(one_pair, pairs):
            if data is None:
                continue  # 该站对被风控拦截，未查成
            got_any = True
            name_map.update(data.get("map", {}))
            for row in data.get("result", []):
                f = row.split("|")
                if len(f) < 33:
                    continue
                key = f[2] + f[6] + f[7] + f[8]
                if key in seen:
                    continue
                seen.add(key)
                code = f[3]
                merged.append({
                    "code": code,
                    "fromStation": name_map.get(f[6], f[6]),
                    "toStation": name_map.get(f[7], f[7]),
                    "depart": f[8],
                    "arrive": f[9],
                    "duration": f[10],
                    "canBuy": f[11] == "Y",
                    "seats": _seat_cells(code, row),
                    "trainNo": f[2],
                    "fromNo": f[16],
                    "toNo": f[17],
                    "seatTypes": f[35] if len(f) > 35 else "",
                })
    if got_any and record:
        try:
            kb_record_hit(from_text, to_text, count=len(merged))
        except Exception:
            pass
    if not merged:
        if not got_any:
            # 本机 IP 被 12306 风控拦截且无缓存 → 走云端服务器中转（不同出口 IP，通常不被拦）
            remote = None
            if _left() > 9:
                remote = _remote_relay("/tickets", {"from": from_text, "to": to_text, "date": date_str})
            if remote is not None and remote.get("ok"):
                remote["note"] = "本机直连 12306 被限流，已自动经云端服务器查询（数据仍为 12306 实时数据）"
                return remote
            # 跨日期兜底：同一条线路库里往往存着别的日期（热门线路尤其如此）。
            # 宁可给"参考日期的真实车次 + 明确标注"，也别只回一句"查不到"。
            if allow_ref:
                # 顺序按"值不值"排：分段方案 > 别的日期的参考数据。
                # 分段只需两段各自命中本地库就能成，而跨日期查询是整条线路重查一遍，更贵。
                if not light and _left() > 4:
                    split = query_split_fallback(from_text, to_text, date_str, referer,
                                                  timeout=min(10.0, max(3.0, _left() - 3)))
                    if split:
                        return {
                            "ok": True, "date": date_str,
                            "fromQuery": from_text, "toQuery": to_text,
                            "fromStations": [n for n, _ in from_stations],
                            "toStations": [n for n, _ in to_stations],
                            "count": 0, "trains": [], "split": split,
                            "noDirect": True, "source": "12306",
                            "note": "12306 这会儿在限流，直达没查成；但可以拆成两段走："
                                    "先从 %s 到 %s，再从 %s 到 %s（两段需分别购票、自行衔接）。"
                                    % (from_text, split["hub"], split["hub"], to_text),
                        }
                ref = _ref_date_from_cache(from_stations, to_stations, date_str)
                if ref and _left() > 2:
                    r2 = query_tickets(from_text, to_text, ref[0], record=False,
                                       allow_ref=False, light=True, fast=True,
                                       budget=min(8.0, max(2.0, _left())))
                    if r2.get("ok") and r2.get("trains"):
                        r2["refDate"] = ref[0]
                        r2["cachedNote"] = ("12306 正在限流，这是本地线路库里 %s 的车次（%d 分钟前查询），"
                                            "仅供参考；具体余票请以 12306 为准" % (ref[0], ref[1]))
                        return r2
            return {"ok": False,
                    "error": "12306 正在限流（风控拦截），这次没查成。这不是没有车，请稍等 30 秒后再问一次。"}
        # 今天全天空车 → 多半是当天班次已全部发出：先看明天，别急着跑昂贵的中转规划。
        # （这一步能在最常见场景下把 40 秒压到几秒，也避免"今天没车"被误判成"去不了"）
        if allow_ref and _left() > 6 and date_str == datetime.date.today().strftime("%Y-%m-%d"):
            tmr0 = (datetime.date.today() + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
            r2 = query_tickets(from_text, to_text, tmr0, record=False, allow_ref=False, light=True)
            if r2.get("ok") and r2.get("trains"):
                r2["note"] = ("今天（%s）已无可乘班次（可能已全部发出，现在 %s），"
                              "已自动改查明天 %s 的班次；如需其他日期请直接告诉我。"
                              % (date_str, datetime.datetime.now().strftime("%H:%M"), tmr0))
                return r2
        if light:
            return {"ok": False, "emptyToday": True,
                    "error": "%s %s 到 %s 没有直达车次" % (date_str, from_text, to_text)}
        # 12306 正常返回但确实没有直达车次：自动找一次换乘方案，
        # 否则用户只会看到「查不到车次」，而这通常意味着"要中转"，不是"去不了"。
        plans = []
        if _left() > 5:
            plans = _try_transfers_quick(from_text, to_text, date_str, referer,
                                         timeout=min(12.0, max(3.0, _left() - 2)))
        if plans:
            return {
                "ok": True, "date": date_str,
                "fromQuery": from_text, "toQuery": to_text,
                "fromStations": [n for n, _ in from_stations],
                "toStations": [n for n, _ in to_stations],
                "count": 0, "trains": [], "transfers": plans,
                "noDirect": True, "source": "12306",
                "note": "%s 到 %s 当天没有直达车次，已自动规划 %d 条一次换乘方案（最低合计 ¥%s）"
                        % (from_text, to_text, len(plans), plans[0].get("total")),
            }
        # 一次换乘也排不出来：最后退成「先到 C，再从 C 到 B」的分段车次，别让用户空手而归
        split = None
        if _left() > 3:
            split = query_split_fallback(from_text, to_text, date_str, referer,
                                          timeout=min(30.0, max(3.0, _left() - 1)))
        if split:
            return {
                "ok": True, "date": date_str,
                "fromQuery": from_text, "toQuery": to_text,
                "fromStations": [n for n, _ in from_stations],
                "toStations": [n for n, _ in to_stations],
                "count": 0, "trains": [], "split": split,
                "noDirect": True, "source": "12306",
                "note": "%s 到 %s 没有直达车次，也没排到合适的当日衔接方案；"
                        "已拆成两段：先 %s→%s，再 %s→%s，两段车次都需要你自己衔接（中间留足换乘时间）。"
                        % (from_text, to_text, from_text, split["hub"], split["hub"], to_text),
            }
        hub = _suggest_hub(to_text, from_text)
        if hub:
            return {"ok": False,
                    "emptyToday": True,
                    "error": "%s %s 到 %s 没有直达车次，通常需要在「%s」换乘（可先查 %s→%s，"
                             "再查 %s→%s）；也可以换个日期或改用附近大城市再试。"
                             % (date_str, from_text, to_text, hub, from_text, hub, hub, to_text)}
        return {"ok": False, "emptyToday": True,
                "error": "%s %s 到 %s 既没有直达车次，也没找到合适的一次换乘方案；"
                         "可以换个大城市（如省会）作为出发/到达地，或换个日期再试。"
                % (date_str, from_text, to_text)}

    def tmin(s):
        p = s.split(":")
        return int(p[0]) * 60 + int(p[1]) if len(p) == 2 else 0
    merged.sort(key=lambda x: tmin(x["depart"]))
    res = {
        "ok": True, "date": date_str,
        "fromQuery": from_text, "toQuery": to_text,
        "fromStations": [n for n, _ in from_stations],
        "toStations": [n for n, _ in to_stations],
        "count": len(merged), "trains": merged,
        "source": "12306",
    }
    sm = _take_stale_note()
    if sm:
        res["staleNote"] = stale_note_text(sm)
    cm = _take_cached_note()
    if cm:
        res["cachedNote"] = "本次结果直接取自本地线路库（%d 分钟前查询），余票可能已变化，后台正在更新" % cm
    return res


# 聚合数据免费版限流：每秒最多 1 次调用。全局限速，避免自己撞上限流。
_JUHE_LOCK = threading.Lock()
_JUHE_LAST = [0.0]
_JUHE_MIN_INTERVAL = 1.1


def _juhe_gate():
    with _JUHE_LOCK:
        wait = _JUHE_MIN_INTERVAL - (time.time() - _JUHE_LAST[0])
        if wait > 0:
            time.sleep(wait)
        _JUHE_LAST[0] = time.time()


def _juhe_query(from_text, to_text, date_str):
    """聚合数据站到站时刻表（兜底数据源）。返回结构与 query_tickets 对齐，方便前端复用。"""
    key = load_juhe_key()
    if not key:
        return {"ok": False, "error": "聚合数据兜底未配置（缺少 juhe_key.txt）"}
    url = (JUHE_URL + "?key=" + urllib.parse.quote(key)
           + "&search_type=1"
           + "&departure_station=" + urllib.parse.quote(from_text)
           + "&arrival_station=" + urllib.parse.quote(to_text)
           + "&date=" + date_str)
    # 聚合数据免费版限流：每秒最多 1 次。主动节流 + 撞限流自动重试一次。
    data = None
    for attempt in range(2):
        _juhe_gate()
        try:
            data = json.loads(http_get(url))
        except Exception as e:
            if attempt == 1:
                return {"ok": False, "error": "聚合数据接口调用失败：%s" % e}
            time.sleep(1.5)
            continue
        reason = str(data.get("reason") or "")
        if "频率" in reason or "限制" in reason:
            if attempt == 0:
                time.sleep(1.5)
                continue
            return {"ok": False, "error": "聚合数据调用频率受限（免费版每秒 1 次），请稍后重试"}
        break
    if data is None:
        return {"ok": False, "error": "聚合数据无响应"}
    if data.get("reason") != "success" and data.get("error_code", 0) != 0:
        return {"ok": False, "error": "聚合数据接口返回异常：%s" % (data.get("reason") or data.get("error_code"))}
    rows = data.get("result") or []
    if not rows:
        return {"ok": False, "error": "%s %s 到 %s 聚合数据也没查到车次" % (date_str, from_text, to_text)}
    trains = []
    for r in rows:
        seats = []
        for p in (r.get("prices") or []):
            num = p.get("num") or ""
            val = "有" if num == "有" else ("--" if num in ("无", "") else str(num))
            seats.append({
                "label": p.get("seat_name") or "",
                "value": val,
                "price": p.get("price"),
            })
        trains.append({
            "code": r.get("train_no"),
            "fromStation": r.get("departure_station"),
            "toStation": r.get("arrival_station"),
            "depart": r.get("departure_time"),
            "arrive": r.get("arrival_time"),
            "duration": r.get("duration"),
            "canBuy": r.get("enable_booking") == "Y",
            "seats": seats,
            "trainNo": r.get("train_no"),
        })
    trains.sort(key=lambda x: _mins(x["depart"]))
    return {
        "ok": True, "date": date_str,
        "fromQuery": from_text, "toQuery": to_text,
        "fromStations": [from_text], "toStations": [to_text],
        "count": len(trains), "trains": trains,
        "source": "juhe",
    }


def _juhe_cheapest(fr, to, date_str):
    """聚合数据兜底的最便宜方案：只有直达比价（聚合无中转能力），结构对齐 query_cheapest。"""
    jr = _juhe_query(fr, to, date_str)
    if not jr.get("ok"):
        return {"ok": False, "error": jr.get("error") or "聚合数据查询失败"}
    priced = []
    for t in jr.get("trains") or []:
        opts = []
        for s in (t.get("seats") or []):
            if s.get("price") is None:
                continue
            avail = s.get("value") or "--"
            opts.append({
                "label": s.get("label") or "",
                "avail": avail,
                "price": s["price"],
                "wuzuo": "无座" in (s.get("label") or ""),
                "bookable": avail != "--",
            })
        if not opts:
            continue
        # 有票的优先，其次按价格升序；无座排在等价席别之后
        opts.sort(key=lambda o: (0 if o["bookable"] else 1, o["price"], 1 if o["wuzuo"] else 0))
        priced.append((t, opts))
    if not priced:
        return {"ok": False, "error": "聚合数据未返回带票价的车次"}
    priced.sort(key=lambda x: x[1][0]["price"])

    def slim(t, o):
        return {
            "code": t["code"], "fromStation": t["fromStation"], "toStation": t["toStation"],
            "depart": t["depart"], "arrive": t["arrive"], "duration": t["duration"],
            "seatLabel": o["label"], "avail": o["avail"], "price": o["price"],
        }

    t0, opts0 = priced[0]
    best_opts = [{"label": o["label"], "avail": o["avail"], "price": o["price"], "wuzuo": o["wuzuo"]}
                 for o in opts0]
    best = {
        "kind": "direct",
        "code": t0["code"], "fromStation": t0["fromStation"], "toStation": t0["toStation"],
        "depart": t0["depart"], "arrive": t0["arrive"], "duration": t0["duration"],
        "best": best_opts[0], "options": best_opts,
    }
    return {
        "ok": True, "date": date_str, "fromQuery": fr, "toQuery": to,
        "directCount": len(priced), "transferCount": 0,
        "best": best,
        "direct": {"count": len(priced), "cheapest": best,
                   "top": [slim(t, o[0]) for t, o in priced[1:6]]},
        "transfers": [],
        "source": "juhe",
        "note": "12306 直连本次被拦截，以上为「聚合数据」查询结果（仅直达 · 不支持中转比价）",
    }


# ===================== 票价 / 最便宜方案 =====================

# 席别余票顺序（_seat_cells）对应的 12306 票价编码（一个席别可能对应多个编码，取第一个有值的）
PRICE_KEYS_HIGH = [["O"], ["M"], ["P", "A9", "9"], ["WZ"]]       # 二等座 / 一等座 / 商务特等 / 无座
PRICE_KEYS_NORMAL = [["A1", "1"], ["A3", "3"], ["A4", "4"], ["WZ"]]  # 硬座 / 硬卧 / 软卧 / 无座


def extract_cities(text):
    """从自然语言里识别「X 到 Y」的城市/车站名，返回 (出发, 到达)。
    景区名（武功山/稻城）优先于站名匹配，否则会被「武功」这种同名站抢先命中。"""
    load_stations()
    names = sorted(set(list(_STATION_MAP) + list(_CITY_MAP) + list(OUTDOOR_ALIAS)), key=len, reverse=True)
    for m in re.finditer(r"[到去往至回]", text):
        i = m.start()
        before = text[max(0, i - 8):i]
        after = text[i + 1:i + 9]
        fr = next((n for n in names if before.endswith(n)), None)
        to = next((n for n in names if after.startswith(n)), None)
        if fr and to and fr != to:
            return alias_station(fr), alias_station(to)
    return None, None


def query_price(train, date_str, getter=None):
    """查单趟车各席别票价，返回 {席别: 价格数字}，失败返回 {}"""
    getter = getter or http_get
    if not train.get("seatTypes"):
        return {}
    ck = (train["trainNo"], train["fromNo"], train["toNo"], train["seatTypes"], date_str)
    cached = _cache_get(_PRICE_CACHE, ck, 1800)
    if cached is not None:
        return cached
    url = ("https://kyfw.12306.cn/otn/leftTicket/queryTicketPrice?train_no=%s"
           "&from_station_no=%s&to_station_no=%s&seat_types=%s&train_date=%s"
           % (train["trainNo"], train["fromNo"], train["toNo"], train["seatTypes"], date_str))
    try:
        data = json.loads(getter(
            url, referer="https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc", xhr=True)
        ).get("data") or {}
    except Exception:
        data = {}
    prices = {}
    for k, v in data.items():
        if k in ("OT", "train_no"):
            continue
        mm = re.search(r"(\d+(?:\.\d+)?)", str(v))
        if mm:
            prices[k] = float(mm.group(1))
    if prices:
        _cache_set(_PRICE_CACHE, ck, prices)
        return prices
    # 被风控拦到（软拦截/反爬页）：回退 24h 内最近一次成功票价，
    # 配合票价落盘，保证「成功查过的问题重启后也拿得到完整比价」
    stale = _cache_get_stale(_PRICE_CACHE, ck, 24 * 3600)
    if stale is not None:
        val, age_min = stale
        _mark_stale(age_min)
        return val
    return {}


def _seat_bookable(value):
    return value == "有" or (value.isdigit() and int(value) > 0)


def _attach_prices(train, date_str):
    """给一趟车的每个席别附上票价（seat["price"]）。查不到的席别不加字段。
    走 30 分钟票价缓存 + 24h 陈旧兜底；吞异常，绝不影响余票主流程。"""
    try:
        prices = query_price(train, date_str, getter=_http_tls)
        if not prices:
            return
        keys = PRICE_KEYS_HIGH if train.get("code", "")[:1] in ("G", "D", "C") else PRICE_KEYS_NORMAL
        for seat, candidates in zip(train.get("seats") or [], keys):
            for pk in candidates:
                if pk in prices:
                    seat["price"] = prices[pk]
                    break
    except Exception:
        pass


def _train_options(train, date_str, getter=None):
    """给一趟车查票价，筛出当前可售席别，返回选项列表（按价格升序）"""
    prices = query_price(train, date_str, getter=getter)
    keys = PRICE_KEYS_HIGH if train["code"][:1] in ("G", "D", "C") else PRICE_KEYS_NORMAL
    options = []
    for seat, candidates in zip(train["seats"], keys):
        price = None
        for pk in candidates:
            if pk in prices:
                price = prices[pk]
                break
        if price is None:
            continue
        if _seat_bookable(seat["value"]):
            options.append({
                "label": seat["label"], "avail": seat["value"],
                "price": price, "wuzuo": seat["label"] == "无座",
            })
    options.sort(key=lambda o: (o["price"], 1 if o["wuzuo"] else 0))
    return options


# ===================== 中转换乘规划（DIY，一次换乘） =====================

# 全国主要铁路枢纽 + 大理方向门户站，作为候选换乘点
HUB_CITIES = [
    "北京", "上海", "广州", "武汉", "郑州", "西安", "重庆", "昆明", "贵阳", "南宁",
    "长沙", "南昌", "南京", "杭州", "济南", "徐州", "洛阳", "襄阳", "怀化", "鹰潭",
    "安康", "宝鸡", "汉中", "广元", "西昌", "攀枝花", "曲靖", "楚雄", "兰州", "广通北",
    "成都", "乌鲁木齐",
]

# 省级枢纽（用于"无直达时建议在哪换乘"的提示，避免推出没车可接的小站）
_CAPITAL_HUBS = {"北京", "上海", "广州", "武汉", "郑州", "西安", "重庆", "昆明",
                 "贵阳", "南宁", "长沙", "南昌", "南京", "杭州", "济南", "兰州",
                 "成都", "乌鲁木齐", "西宁", "银川", "太原", "石家庄", "沈阳",
                 "长春", "哈尔滨", "合肥", "福州", "拉萨", "呼和浩特"}

# 城市坐标（约值，仅用于"绕路排序"筛选顺路枢纽，不用于任何展示）
CITY_COORDS = {
    # 30 个枢纽
    "北京": (39.90, 116.41), "上海": (31.23, 121.47), "广州": (23.13, 113.26),
    "武汉": (30.59, 114.31), "郑州": (34.75, 113.63), "西安": (34.34, 108.94),
    "重庆": (29.56, 106.55), "昆明": (25.04, 102.71), "贵阳": (26.65, 106.63),
    "南宁": (22.82, 108.32), "长沙": (28.23, 112.94), "南昌": (28.68, 115.86),
    "南京": (32.06, 118.80), "杭州": (30.27, 120.16), "济南": (36.65, 117.12),
    "徐州": (34.26, 117.19), "洛阳": (34.62, 112.45), "襄阳": (32.04, 112.12),
    "怀化": (27.55, 109.97), "鹰潭": (28.26, 117.07), "安康": (32.69, 109.03),
    "宝鸡": (34.36, 107.24), "汉中": (33.07, 107.03), "广元": (32.43, 105.84),
    "西昌": (27.89, 102.27), "攀枝花": (26.58, 101.72), "曲靖": (25.49, 103.80),
    "楚雄": (25.04, 101.55), "兰州": (36.06, 103.83), "广通北": (25.55, 101.66),
    # 常见出发地/目的地
    "天津": (39.08, 117.20), "深圳": (22.55, 114.06), "苏州": (31.30, 120.58),
    "无锡": (31.49, 120.31), "常州": (31.78, 119.95), "南通": (31.98, 120.89),
    "合肥": (31.82, 117.23), "蚌埠": (32.92, 117.39), "芜湖": (31.35, 118.38),
    "青岛": (36.07, 120.38), "烟台": (37.46, 121.44), "威海": (37.51, 122.12),
    "石家庄": (38.04, 114.51), "太原": (37.87, 112.55), "大同": (40.08, 113.30),
    "呼和浩特": (40.84, 111.75), "包头": (40.66, 109.84), "沈阳": (41.80, 123.43),
    "大连": (38.91, 121.60), "长春": (43.88, 125.32), "哈尔滨": (45.80, 126.53),
    "成都": (30.57, 104.07), "绵阳": (31.47, 104.68), "乐山": (29.55, 103.77),
    "宜宾": (28.75, 104.64), "南充": (30.84, 106.08), "达州": (31.21, 107.47),
    "万州": (30.81, 108.40), "宜昌": (30.69, 111.29), "荆州": (30.33, 112.24),
    "张家界": (29.13, 110.48), "常德": (29.03, 111.70), "岳阳": (29.36, 113.13),
    "九江": (29.71, 116.00), "赣州": (25.83, 114.93), "泉州": (24.87, 118.68),
    "厦门": (24.48, 118.09), "福州": (26.07, 119.30), "温州": (28.00, 120.70),
    "宁波": (29.87, 121.55), "金华": (29.08, 119.65), "上饶": (28.45, 117.94),
    "阜阳": (32.89, 115.81), "信阳": (32.15, 114.09), "南阳": (32.99, 112.53),
    "商丘": (34.41, 115.66), "菏泽": (35.23, 115.48), "邯郸": (36.63, 114.54),
    "保定": (38.87, 115.46), "唐山": (39.63, 118.18), "延安": (36.59, 109.49),
    "天水": (34.58, 105.72), "银川": (38.49, 106.23), "西宁": (36.62, 101.78),
    "乌鲁木齐": (43.83, 87.62), "拉萨": (29.65, 91.14), "遵义": (27.73, 106.93),
    "六盘水": (26.59, 104.83), "安顺": (26.25, 105.95), "毕节": (27.28, 105.28),
    "内江": (29.58, 105.06), "遂宁": (30.53, 105.57), "雅安": (30.01, 103.04),
    "株洲": (27.83, 113.13), "湘潭": (27.83, 112.94), "衡阳": (26.89, 112.57),
    "郴州": (25.77, 113.01), "吉首": (28.31, 109.74), "铜仁": (27.73, 109.19),
    "凯里": (26.58, 107.98), "都匀": (26.26, 107.52), "桂林": (25.27, 110.29),
    "柳州": (24.33, 109.42), "北海": (21.48, 109.12), "湛江": (21.27, 110.36),
    "汕头": (23.35, 116.68), "佛山": (23.02, 113.12), "东莞": (23.02, 113.75),
    "韶关": (24.81, 113.60), "武夷山": (27.76, 118.03), "黄山": (29.71, 118.34),
    "连云港": (34.60, 119.22), "盐城": (33.35, 120.16), "扬州": (32.39, 119.41),
    "镇江": (32.19, 119.42), "嘉兴": (30.75, 120.76), "绍兴": (30.03, 120.58),
    "台州": (28.66, 121.42), "衢州": (28.94, 118.87), "泰安": (36.20, 117.09),
    "泰山": (36.20, 117.09), "曲阜": (35.58, 116.99), "枣庄": (34.81, 117.32),
    "大理": (25.61, 100.27), "丽江": (26.86, 100.23), "保山": (25.11, 99.16),
    "临沧": (23.88, 100.09), "普洱": (22.79, 100.97), "西双版纳": (22.01, 100.80),
    "蒙自": (23.37, 103.38), "渭南": (34.50, 109.51), "三门峡": (34.77, 111.20),
    "咸阳": (34.33, 108.71), "九江庐山": (29.71, 116.00),
    # 户外目的地补充（丽香铁路 / 川西 / 滇西）
    "香格里拉": (27.83, 99.70), "德钦": (28.49, 98.91), "稻城": (29.04, 100.30),
    "腾冲": (25.02, 98.49), "康定": (30.05, 101.96), "泸定": (29.91, 102.23),
    "新都桥": (30.05, 101.50), "马尔康": (31.90, 102.21), "九寨沟": (33.26, 103.92),
}

# 顺路枢纽筛选参数：中转查询从 40+ 连发降到 ~15 次（10 个枢纽 × 两段）
TRANSFER_HUB_MAX = 10
TRANSFER_HUB_PAD = 4      # 筛选后至少保留的枢纽数，防止极端情况筛光


def _city_coord(name):
    """查城市坐标。方向后缀站名（昆明南/曲靖北）自动回退主名；找不到返回 None。"""
    for c in _city_candidates(name):
        if c in CITY_COORDS:
            return CITY_COORDS[c]
    return None


def _dist_km(a, b):
    """球面距离（公里）。只用于枢纽排序，精度要求不高。"""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def _pick_transfer_hubs(fr_city, to_city, hubs):
    """按"绕路距离"筛选+排序中转枢纽（B-风控优化1/3）。
    - 门户枢纽（距终点 ≤300km）必留：它们决定最后一程能接上什么车（如大理←昆明）；
    - 其余名额按绕路升序（起点→枢纽→终点 比直线多绕多少）补满到上限；
    - 全部按绕路升序返回，最好的方案先查；
    - 任一端城市没坐标时保持全量枢纽（老行为，靠限速兜底）。"""
    cfr = _city_coord(fr_city)
    cto = _city_coord(to_city)
    if not cfr or not cto:
        return hubs
    d_od = _dist_km(cfr, cto)
    detour_cap = max(250.0, d_od * 0.25)

    det = {}
    gateways, scored, unknown = [], [], []
    for h, hname, hcode in hubs:
        ch = _city_coord(_norm_city(hname))
        if ch is None:
            unknown.append((h, hname, hcode))
            continue
        det[(h, hname, hcode)] = _dist_km(cfr, ch) + _dist_km(ch, cto) - d_od
        # 门户半径 400km：昆明→丽江直线 320km、昆明→大理 250km，
        # 原来卡 300km 会把「去丽江/大理必须经昆明」这种唯一门户筛掉，导致规划出 0 个方案。
        if _dist_km(ch, cto) <= 400.0:
            gateways.append((h, hname, hcode))
        elif det[(h, hname, hcode)] <= detour_cap:
            scored.append((h, hname, hcode))
    picked = list(gateways)
    picked += sorted(scored, key=lambda k: det[k])[:max(TRANSFER_HUB_MAX - len(picked), 0)]
    if len(picked) < TRANSFER_HUB_PAD:  # 兜底：别把枢纽筛光
        for hb in hubs:
            if hb not in picked:
                picked.append(hb)
            if len(picked) >= TRANSFER_HUB_PAD:
                break
    if unknown:  # 没坐标的枢纽垫底保留（当前 HUB_CITIES 全有坐标，实际为空）
        picked += unknown
    picked.sort(key=lambda k: det.get(k, float("inf")))
    return picked


def _station_city(station_name):
    """昆明南 -> 昆明；广州南 -> 广州"""
    return _city_candidates(station_name)[0]


def _fetch_ticket_online(fc, tc, date_str, referer, fast=False):
    """真正打 12306 的那一层：成功（含"该线路确实无直达"）就把结果写回本地库。"""
    key = (fc, tc, date_str)
    url = ("https://kyfw.12306.cn/otn/leftTicket/query?leftTicketDTO.train_date=%s"
           "&leftTicketDTO.from_station=%s&leftTicketDTO.to_station=%s&purpose_codes=ADULT"
           % (date_str, fc, tc))
    # fast=True：兜底路径用，只试一次、不长时间退避，宁可快速失败也别让用户干等
    delays = (0.5,) if fast else (0.6, 1.2, 2.5)
    for attempt in range(len(delays)):
        # 熔断判定放宽：前 3 次尝试总是执行（拦截是概率性的，多试一次就多一分成功），
        # 连续 3 次失败已足以定性为风控波次，后续站对才走熔断快速失败
        if _is_blocked() and attempt >= 3:
            break
        try:
            raw = _http_tls(url, referer=referer, xhr=True)
            if raw.lstrip().startswith("<"):
                raise ValueError("blocked by anti-bot page")
            payload = json.loads(raw)
            data = payload.get("data")
            if isinstance(data, dict) and data.get("map"):
                _cache_set(_TICKET_CACHE, key, data)
                _clear_blocked()  # 放行窗口回来了：立即解除熔断，让后续查询吃到同一窗口
                return data
            # 真无车（B-风控修复）：status:true + 无 messages 的空 result 是 12306 的
            # 正常"该线路无直达车"应答（实测 2026-10：徐州→大理稳定返回此结构；
            # 风控/缺指纹返回的是 HTML 页或 status:false，不是这种 JSON）。
            # 此前误判为软拦截 → 无直达线路 100% 报"限流"、中转规划被整体跳过。
            if isinstance(data, dict) and payload.get("status") is True and not payload.get("messages"):
                _cache_set(_TICKET_CACHE, key, data)
                _clear_blocked()
                return data
            raise ValueError("soft block: empty map")
        except Exception:
            pass
        _mark_blocked()
        # 被风控拦到：丢弃被污染的会话，重新 init，再退避
        if hasattr(_tls, "op"):
            del _tls.op
        if attempt < len(delays) - 1:
            time.sleep(delays[attempt])
    return None  # 明确区分：这是"风控没查成且无缓存"，不是"真没车"


def _spawn_ticket_refresh(fc, tc, date_str, referer, key):
    """后台刷新：用户先拿到库里的旧数据，这里悄悄把 12306 最新结果写回库。"""
    with _refresh_lock:
        if key in _REFRESHING:
            return
        _REFRESHING.add(key)

    def work():
        try:
            _fetch_ticket_online(fc, tc, date_str, referer)
        except Exception:
            pass
        finally:
            with _refresh_lock:
                _REFRESHING.discard(key)

    threading.Thread(target=work, daemon=True).start()


def _left_query_once(fc, tc, date_str, referer, fast=False):
    """查余票的统一入口：本地库优先 → 旧数据先给 + 后台刷新 → 都没有才打 12306。
    返回 dict（正常，result 可能为空=真无车）或 None（风控拦截且库里没有）。"""
    key = (fc, tc, date_str)
    cached = _cache_get(_TICKET_CACHE, key, TICKET_TTL_FRESH)
    if cached is not None:
        return cached
    # 30 分钟~24 小时：先给旧数据（秒回、不打 12306），同时后台刷新
    stale = _cache_get_stale(_TICKET_CACHE, key, TICKET_TTL_STALE)
    if stale is not None:
        val, age_min = stale
        _mark_cached(age_min)
        _spawn_ticket_refresh(fc, tc, date_str, referer, key)
        return val
    data = _fetch_ticket_online(fc, tc, date_str, referer, fast=fast)
    if data is not None:
        return data
    # 全部被拦且库里没有 → 24h 内若曾有成功数据，退回它（此时才标 stale，区别于上面的常规旧数据）
    fallback = _cache_get_stale(_TICKET_CACHE, key, TICKET_TTL_STALE)
    if fallback is not None:
        val, age_min = fallback
        _mark_stale(age_min)
        return val
    return None


def _parse_ticket_row(row, mp):
    f = row.split("|")
    if len(f) < 36:
        return None
    code = f[3]
    return {
        "code": code,
        "fromStation": mp.get(f[6], f[6]),
        "toStation": mp.get(f[7], f[7]),
        "depart": f[8], "arrive": f[9], "duration": f[10],
        "trainNo": f[2], "fromNo": f[16], "toNo": f[17],
        "seatTypes": f[35], "seats": _seat_cells(code, row),
    }


def _hub_pool(fr_city, to_city, limit=None):
    """候选中转点池：固定大站 ∪ 坐标表里的全部城市，按"绕路升序"取前 limit 个。

    以前只用 HUB_CITIES 那 32 个站，去冷门目的地（丽江/敦煌/喀什/长白山）经常一个顺路的都没有，
    表现为"没直达就彻底没方案"。把坐标表里的 100+ 个城市也放进候选，拆分才有落点。"""
    pool, seen = [], set()
    for h in HUB_CITIES:
        rs = resolve_station(h)
        if not rs:
            continue
        hname, hcode = rs[0]
        if _norm_city(hname) in (fr_city, to_city):
            continue
        pool.append((h, hname, hcode))
        seen.add(h)
    if _city_coord(fr_city) and _city_coord(to_city):
        for c in CITY_COORDS:
            if c in seen or c in (fr_city, to_city):
                continue
            rs = resolve_station(c)
            if not rs:
                continue
            pool.append((c, rs[0][0], rs[0][1]))
            seen.add(c)
    picked = _pick_transfer_hubs(fr_city, to_city, pool)
    return picked[:limit] if limit else picked


def query_transfers(fr, to, date_str, referer, require_price=True, hubs=None):
    """经枢纽规划一次换乘方案：两段余票 -> 时刻拼接 -> 逐段查票价，按总价升序。
    hubs 为空时用固定大站池；传入 _hub_pool() 的结果可以覆盖更全的候选点。"""
    from_stations = resolve_station(fr)
    to_stations = resolve_station(to)
    if not from_stations or not to_stations:
        return []
    fc = from_stations[0][1]
    tc = to_stations[0][1]
    fr_city = _norm_city(from_stations[0][0])
    to_city = _norm_city(to_stations[0][0])

    if hubs:
        hubs = [h for h in hubs
                if _norm_city(h[1]) not in (fr_city, to_city) and h[0] not in (fr, to)]
    else:
        hubs = []
        for h in HUB_CITIES:
            rs = resolve_station(h)
            if not rs:
                continue
            hname, hcode = rs[0]
            if _norm_city(hname) in (fr_city, to_city) or h in (fr, to):
                continue
            hubs.append((h, hname, hcode))

    # 顺路筛选+排序（B-风控优化1/3）：只查顺路枢纽且最好的方案先查，
    # 单次中转查询的 12306 请求从 40+ 降到 ~15 次，大幅降低触发风控的概率
    hubs = _pick_transfer_hubs(fr_city, to_city, hubs)

    # 第一段：出发城市 -> 各枢纽
    # 本地/云端双出口分流（B-风控优化3/3）：奇偶分组，两个 IP 各查一半，
    # 云端失败自动回退本地补查；结果结构一致直接合并
    leg1_rows = []

    def leg1_local(hub):
        h, hname, hcode = hub
        data = _left_query_once(fc, hcode, date_str, referer)
        out = []
        if data is None:
            return out  # 被风控拦截，跳过该枢纽
        for row in data.get("result", []):
            t = _parse_ticket_row(row, data.get("map", {}))
            if t:
                t["hub"] = h
                out.append(t)
        return out

    def leg1_any(job):
        hub, use_remote = job
        h, hname, hcode = hub
        if use_remote:
            remote = _remote_relay("/tickets", {"from": fr, "to": h, "date": date_str})
            if remote is not None and remote.get("ok"):
                out = []
                for t in (remote.get("trains") or []):
                    t["hub"] = h
                    out.append(t)
                return out
            # 云端失败 → 本地补查（退化到单出口，不会更糟）
        return leg1_local(hub)

    jobs = [(hub, i % 2 == 1) for i, hub in enumerate(hubs)]
    with ThreadPoolExecutor(max_workers=2) as ex:
        for rs in ex.map(leg1_any, jobs):
            leg1_rows.extend(rs)

    reach = {}
    for t in leg1_rows:
        reach.setdefault(t["hub"], []).append(t)
    if not reach:
        return []

    # 第二段：各可达枢纽 -> 到达城市，当天和次日各查一次
    d0 = datetime.datetime.strptime(date_str, "%Y-%m-%d").date()
    d1 = d0 + datetime.timedelta(days=1)
    last_day = datetime.date.today() + datetime.timedelta(days=15)
    leg_dates = [date_str]
    if d1 <= last_day:
        leg_dates.append(d1.strftime("%Y-%m-%d"))
    hub_code = dict((h, (hname, hcode)) for h, hname, hcode in hubs)

    leg2_jobs = [(h, ds) for h in reach for ds in leg_dates]
    leg2_rows = []

    def leg2(job):
        h, ds = job
        hname, hcode = hub_code[h]
        data = _left_query_once(hcode, tc, ds, referer)
        out = []
        if data is None:
            return out  # 被风控拦截，跳过
        for row in data.get("result", []):
            t = _parse_ticket_row(row, data.get("map", {}))
            if t:
                t["hub"] = h
                t["date"] = ds
                t["dayOffset"] = 0 if ds == date_str else 1
                out.append(t)
        return out

    with ThreadPoolExecutor(max_workers=2) as ex:
        for rs in ex.map(leg2, leg2_jobs):
            leg2_rows.extend(rs)

    byhub = {}
    for t in leg2_rows:
        byhub.setdefault(t["hub"], []).append(t)

    def mins(x):
        p = x.split(":")
        return int(p[0]) * 60 + int(p[1]) if len(p) == 2 else -1

    def dur_mins(t):
        p = (t.get("duration") or "").split(":")
        return int(p[0]) * 60 + int(p[1]) if len(p) == 2 else 0

    def arrive_day(t):
        """根据发车时刻与历时推算到达跨几天：0=当天 1=次日"""
        dep, dm = mins(t["depart"]), dur_mins(t)
        if dep < 0:
            return 0
        return (dep + dm) // 1440

    # 时刻拼接：同站换乘至少等 25 分钟；同城不同站（昆明站/昆明南）至少 90 分钟
    combos = []
    for hub, trains1 in reach.items():
        hub_combos = []
        seen_a = set()
        for a in sorted(trains1, key=lambda x: arrive_day(x) * 1440 + mins(x["arrive"])):
            ta = mins(a["arrive"])
            a_abs = arrive_day(a) * 1440 + ta
            for b in byhub.get(hub, []):
                tb = mins(b["depart"])
                if ta < 0 or tb < 0:
                    continue
                wait = b["dayOffset"] * 1440 + tb - a_abs  # 第一段可能次日才到
                same_station = a["toStation"] == b["fromStation"]
                if same_station:
                    if wait < 25 or wait > 480:
                        continue
                else:
                    if _station_city(a["toStation"]) != _station_city(b["fromStation"]):
                        continue
                    if wait < 90 or wait > 600:
                        continue
                if a["trainNo"] in seen_a:
                    continue  # 每个第一趟车次只保留最早可行接续
                seen_a.add(a["trainNo"])
                hub_combos.append({
                    "hub": hub, "wait": wait, "cross": 0 if same_station else 1,
                    "a": a, "b": b,
                    "aDay": arrive_day(a),
                    "bDay": b["dayOffset"] + arrive_day(b),
                })
                if len(hub_combos) >= 3:
                    break
            if len(hub_combos) >= 3:
                break
        combos.extend(hub_combos)
    if not combos:
        return []

    # 逐段查票价（同车次同区间只查一次），去重后并发拉取
    price_cache = {}
    distinct_legs, seen_leg = [], set()
    for c in combos:
        for leg in (c["a"], c["b"]):
            key = (leg["trainNo"], leg["fromNo"], leg["toNo"], leg.get("date", date_str))
            if key not in seen_leg:
                seen_leg.add(key)
                distinct_legs.append((key, leg))

    def fetch_price(item):
        key, leg = item
        return key, _train_options(leg, leg.get("date", date_str), getter=_http_tls)

    with ThreadPoolExecutor(max_workers=4) as ex:
        for key, opts in ex.map(fetch_price, distinct_legs):
            price_cache[key] = opts

    def leg_price(leg):
        key = (leg["trainNo"], leg["fromNo"], leg["toNo"], leg.get("date", date_str))
        opts = price_cache.get(key) or []
        return opts[0] if opts else None

    plans = []
    for c in combos:
        oa = leg_price(c["a"])
        ob = leg_price(c["b"])
        # require_price=False（无直达兜底）时，票价查不到也要把车次给出来：
        # 用户最需要的是"坐哪两趟车"，票价可以标"待查"，不能因此判定"无方案"。
        if require_price and (not oa or not ob):
            continue

        def leg_view(t, opt, arr_day):
            opt = opt or {"label": "票价待查", "avail": "", "price": None}
            return {
                "code": t["code"], "fromStation": t["fromStation"], "toStation": t["toStation"],
                "depart": t["depart"], "arrive": t["arrive"], "duration": t["duration"],
                "date": t.get("date", date_str), "arrDay": arr_day,
                "seatLabel": opt["label"], "avail": opt["avail"], "price": opt["price"],
            }

        both = bool(oa and ob)
        plans.append({
            "kind": "transfer", "hubCity": c["hub"], "waitMin": c["wait"],
            "crossCity": c["cross"],
            "total": round(oa["price"] + ob["price"], 1) if both else None,
            "legs": [leg_view(c["a"], oa, c["aDay"]), leg_view(c["b"], ob, c["bDay"])],
        })

    # 票价齐全的排前面（按总价升序），票价待查的排后面（按等待时间升序）
    plans.sort(key=lambda p: (p["total"] is None, p["total"] or 0, p["waitMin"]))
    return plans[:6]


def _suggest_hub(to_city, fr_city=""):
    """无直达又没规划出中转时，给一个"通常在哪换乘"的提示（纯坐标计算，不消耗 12306 配额）。
    只在省會级枢纽里挑最近的，避免给出"经楚雄换乘"这种没车可接的答案。"""
    cto = _city_coord(to_city)
    if not cto:
        return ""
    best = None
    for h in HUB_CITIES:
        if h not in _CAPITAL_HUBS:
            continue
        if _norm_city(h) == _norm_city(to_city) or h == fr_city:
            continue
        ch = _city_coord(h)
        if not ch:
            continue
        d = _dist_km(ch, cto)
        if best is None or d < best[1]:
            best = (h, d)
    return best[0] if best else ""


def query_split_fallback(fr, to, date_str, referer, timeout=30):
    """一次换乘也排不出方案时的最后手段：把 A→B 拆成 A→C + C→B，给两段真实车次。
    不做时刻衔接校验（让用户自行衔接），但至少给出真实存在的车次，而不是一句"查不到"。
    代价是每个候选枢纽 2 次查询，所以只试离终点最近的 3 个，并严格限时。"""
    box = {"v": None}

    def work():
        try:
            fs = resolve_station(fr)
            ts = resolve_station(to)
            if not fs or not ts:
                return
            fr_city = _norm_city(fs[0][0])
            to_city = _norm_city(ts[0][0])
            pool = _hub_pool(fr_city, to_city, limit=8)
            cto = _city_coord(to_city)

            def _dist_to_end(h):
                return _dist_km(_city_coord(_norm_city(h[1])) or cto, cto) if cto else 0.0

            # 排序依据是"这站接不接得上车"，不是"离终点多近"。
            # 之前纯按距离排会先选丽江/广通北/楚雄这种小站：离大理近，但徐州根本没车过去，
            # 两段都查不到，白跑一堆请求。省會级枢纽（昆明/成都/贵阳…）才是真门户。
            pool = sorted(pool, key=lambda h: (0 if h[0] in _CAPITAL_HUBS else 1, _dist_to_end(h)))
            for C in pool[:2]:
                a = query_tickets(fr, C[0], date_str, record=False, light=True, fast=True, max_st=2)
                if not (a.get("ok") and a.get("trains")):
                    continue
                b = query_tickets(C[0], to, date_str, record=False, light=True, fast=True, max_st=2)
                if not (b.get("ok") and b.get("trains")):
                    continue
                box["v"] = {
                    "hub": C[0],
                    "legA": {"from": fr, "to": C[0], "trains": a["trains"][:8]},
                    "legB": {"from": C[0], "to": to, "trains": b["trains"][:8]},
                }
                return
        except Exception:
            pass

    th = threading.Thread(target=work, daemon=True)
    th.start()
    th.join(timeout)
    if th.is_alive():
        return None
    return box["v"]


def _try_transfers_quick(fr, to, date_str, referer, timeout=12):
    """无直达时的兜底：限时跑一次换乘规划。
    超时或异常一律返回 []，绝不让"顺手找中转"拖垮 /tickets 主查询。"""
    box = {"v": []}

    def work():
        try:
            box["v"] = query_transfers(fr, to, date_str, referer, require_price=False) or []
        except Exception:
            box["v"] = []

    th = threading.Thread(target=work, daemon=True)
    th.start()
    th.join(timeout)
    if th.is_alive():
        return []
    return box["v"] or []


def query_cheapest(raw_text, date_str):
    """识别城市 -> 直达比价 + 一次中转换乘比价 -> 返回最便宜方案与备选"""
    fr, to = extract_cities(raw_text)
    if not fr:
        return {"ok": False,
                "error": "没认出出发地和目的地，试试这样问：从成都到大理最便宜的方案"}

    # 12306 要求先 init 拿 JSESSIONID（预热线程会话）
    referer = "https://kyfw.12306.cn/otn/leftTicket/init?linktypeid=dc"
    try:
        _tls_opener()
    except Exception:
        pass

    # ---- 直达比价 ----
    direct_payload = None
    risk_blocked = False  # 12306 是否明确风控拦截（拦截时中转必然也失败，直接兜底更快）
    data = query_tickets(fr, to, date_str)
    # 余票来自 24h 陈旧缓存 = 网络此刻正被风控拦截：中转规划（~30 枢纽×2 段全跑重试链）
    # 必然也被拦，跳过以免 90 秒挂死；票价靠价格缓存兜底
    stale_used = bool(data.get("staleNote"))
    if stale_used:
        risk_blocked = True
    # 用的是别的日期的参考数据 = 12306 此刻被拦，中转规划必然也失败，别再白等
    if data.get("refDate"):
        risk_blocked = True
    if data.get("ok"):
        with ThreadPoolExecutor(max_workers=4) as ex:
            trains = list(ex.map(
                lambda t: (t.update(options=_train_options(t, date_str, getter=_http_tls)) or t),
                data["trains"]))
        priced = [t for t in trains if t.get("options")]
        if priced:
            priced.sort(key=lambda t: (t["options"][0]["price"],
                                       1 if t["options"][0]["wuzuo"] else 0, t["duration"]))
            cheapest = priced[0]

            def slim(t):
                o = t["options"][0]
                return {
                    "code": t["code"], "fromStation": t["fromStation"], "toStation": t["toStation"],
                    "depart": t["depart"], "arrive": t["arrive"], "duration": t["duration"],
                    "seatLabel": o["label"], "avail": o["avail"], "price": o["price"],
                }

            direct_payload = {
                "count": len(priced),
                "cheapest": {
                    "code": cheapest["code"], "fromStation": cheapest["fromStation"],
                    "toStation": cheapest["toStation"], "depart": cheapest["depart"],
                    "arrive": cheapest["arrive"], "duration": cheapest["duration"],
                    "best": cheapest["options"][0], "options": cheapest["options"],
                },
                "top": [slim(t) for t in priced[1:6]],
            }
    elif "限流" in (data.get("error") or ""):
        risk_blocked = True  # 被风控：中转查询也会被拦，跳过以免白等

    # ---- 中转比价（12306 明确风控时跳过，直接进兜底）----
    transfers = []
    if not risk_blocked:
        try:
            # 候选池用「固定大站 + 坐标表全部城市」，比只看 32 个大站覆盖更全，
            # 冷门目的地才拆得出 A→C→B
            pool = _hub_pool(_norm_city(fr), _norm_city(to), limit=10)
            transfers = query_transfers(fr, to, date_str, referer, hubs=pool)
        except Exception:
            transfers = []

    if not direct_payload and not transfers:
        # 本机被拦且无缓存 → 云端服务器中转（12306 实时数据，仅出口 IP 不同）
        remote = _remote_relay("/cheapest", {"q": "%s到%s最便宜的方案" % (fr, to), "date": date_str})
        if remote is not None and remote.get("ok"):
            remote["note"] = "本机直连 12306 被限流，已自动经云端服务器查询（数据仍为 12306 实时数据）"
            return remote
        # 12306 直连完全失败（风控/无数据）→ 聚合数据兜底（仅直达，聚合无中转比价能力）
        juhe_res = _juhe_cheapest(fr, to, date_str)
        if juhe_res.get("ok"):
            return juhe_res
        # 最后一道：拆成 A→C + C→B 两段给真实车次（徐州→大理 → 先到昆明，再从昆明到大理）
        split = query_split_fallback(fr, to, date_str, referer)
        if split:
            return {
                "ok": True, "date": date_str, "fromQuery": fr, "toQuery": to,
                "directCount": 0, "transferCount": 0, "best": None, "direct": None,
                "transfers": [], "split": split, "noDirect": True, "source": "12306",
                "note": "%s 到 %s 没有直达车次，也没比出可用的一步换乘方案；"
                        "建议拆成两段：先从 %s 到 %s，再从 %s 到 %s（两段需分别购票、自行衔接）。"
                        % (fr, to, fr, split["hub"], split["hub"], to),
            }
        return {"ok": False,
                "error": "%s 到 %s 在 %s 这次没查成：12306 临时限流拦截了查询（不是没有车），"
                         "聚合数据兜底也不可用（%s）。"
                         "我已在后台自动持续重试，你过 1-2 分钟再问一次通常就能查到；也可以换个日期再试。"
                         % (fr, to, date_str, juhe_res.get("error") or "未知原因")}

    # ---- 汇总最便宜 ----
    candidates = []
    if direct_payload:
        c = direct_payload["cheapest"]
        candidates.append(("direct", c["best"]["price"]))
    if transfers:
        candidates.append(("transfer", transfers[0]["total"]))
    best_kind, best_price = sorted(candidates, key=lambda x: x[1])[0]
    if best_kind == "direct":
        c = direct_payload["cheapest"]
        best = {"kind": "direct"}
        for k in ("code", "fromStation", "toStation", "depart", "arrive",
                  "duration", "best", "options"):
            best[k] = c[k]
    else:
        best = dict(transfers[0])

    res = {
        "ok": True, "date": date_str, "fromQuery": fr, "toQuery": to,
        "directCount": direct_payload["count"] if direct_payload else 0,
        "transferCount": len(transfers),
        "best": best,
        "direct": direct_payload,
        "transfers": transfers,
    }
    sm = _take_stale_note()
    if sm:
        res["staleNote"] = stale_note_text(sm)
    elif stale_used:
        # query_tickets 已经消费过全局 stale 标记，从它的结果里把提示接过来
        res["staleNote"] = data.get("staleNote")
    return res


def valid_date(date_str):
    try:
        d = datetime.datetime.strptime(date_str, "%Y-%m-%d").date()
    except Exception:
        return None, "日期格式应为 YYYY-MM-DD"
    today = datetime.date.today()
    if d < today:
        return None, "查不了过去的车次，请选今天或以后的日期"
    if d > today + datetime.timedelta(days=15):
        return None, "12306 预售期为 15 天，再远的车次还没放票"
    return d, None


# ===================== 云端中转兜底 =====================
# 12306 风控按出口 IP 拦截：家里宽带 IP 可能被限流，而云服务器机房 IP 通常不被拦。
# 本机被拦且无缓存时，把同一查询转给云端部署的同款代理（nginx 已暴露 /tickets /cheapest 等），
# 返回结构与本地完全一致，前端无感。只在本机明确被拦时才用，不增加正常流量。

_REMOTE_BASE = os.environ.get("YZ_REMOTE_BASE", "").strip()
# 部署在云端服务器本机时，systemd 里设 Environment=YZ_REMOTE_BASE= （空值）关闭自调用；
# 本地开发要用这个第二出口，自己设 YZ_REMOTE_BASE=http://你的云端地址。
# 默认留空：仓库里不写死任何公网地址。
_REMOTE_LOCK = threading.Lock()
_REMOTE_LAST = [0.0]
_REMOTE_MIN_INTERVAL = 1.1  # 服务器 nginx 限流 2r/s，礼貌限速
_REMOTE_TIMEOUT = 8


def _remote_relay(path, params):
    """调云端代理的同名接口。成功返回 dict（ok=True），任何失败返回 None（调用方继续走原有兜底）。"""
    if not _REMOTE_BASE:
        return None  # 云端服务器本机部署时关闭自调用（systemd 设 YZ_REMOTE_BASE= 空值）
    try:
        qs = urllib.parse.urlencode(params)
    except Exception:
        return None
    url = "%s%s?%s" % (_REMOTE_BASE, path, qs)
    with _REMOTE_LOCK:
        wait = _REMOTE_MIN_INTERVAL - (time.time() - _REMOTE_LAST[0])
        if wait > 0:
            time.sleep(wait)
        _REMOTE_LAST[0] = time.time()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=_REMOTE_TIMEOUT) as r:
            data = json.loads(r.read().decode("utf-8"))
        return data if isinstance(data, dict) and data.get("ok") else None
    except Exception:
        return None


# ===================== HTTP 服务 =====================

# 后台自动重试：查询失败（风控拦截）后，守护线程每 45 秒重打一次完整查询，
# 持续 ~9 分钟。一旦撞上放行窗口成功，余票/票价缓存即被填满，
# 用户过一两分钟再问同一个问题时直接命中缓存——把「首次失败」的代价降到最低。
_BG_REQUERY_LOCK = threading.Lock()
_BG_REQUERY_INFLIGHT = set()


def _bg_requery(kind, raw_or_fr, date_str, to=None):
    if kind == "cheapest":
        key = ("cheapest", raw_or_fr, date_str)
    else:
        key = ("tickets", raw_or_fr, to, date_str)

    def worker():
        try:
            for _ in range(12):
                time.sleep(45)
                try:
                    if kind == "cheapest":
                        r = query_cheapest(raw_or_fr, date_str)
                    else:
                        r = query_tickets(raw_or_fr, to, date_str)
                    if r.get("ok"):
                        return  # 成功：缓存已填满，后续提问直接命中
                except Exception:
                    pass
        finally:
            with _BG_REQUERY_LOCK:
                _BG_REQUERY_INFLIGHT.discard(key)

    with _BG_REQUERY_LOCK:
        if key in _BG_REQUERY_INFLIGHT:
            return  # 同一问题已有后台重试在跑，不叠加
        _BG_REQUERY_INFLIGHT.add(key)
    threading.Thread(target=worker, daemon=True, name="bg-requery").start()


class Handler(BaseHTTPRequestHandler):
    def _cors_origin(self):
        """Origin 在白名单里才回显，否则不给 CORS 头（浏览器侧拦截）。"""
        o = self.headers.get("Origin") or ""
        return o if o in ALLOWED_ORIGINS else ""

    def _check_token(self):
        """AI 通道口令校验。

        规则（2026-11 加固）：
          · 有 proxy_secret.txt  → 必须携带 /api/proxy-token 签发的短时效口令；
          · 没有该文件         → 只允许本机回环地址（本地开发），
                                对外一律拒绝。

        为什么要这样改：
          原来「没有文件就 return True」，等于线上部署时忘了放这个文件，
          接口就完全敞开 —— 任何人 curl 一下域名就能消耗站长的 DeepSeek
          余额（2026-11-05 就是被这么刷空的）。
          安全策略必须是「默认关门」，而不是「默认开门」。
        """
        if not PROXY_SECRET:
            # 注意：proxy 在 nginx 后面，client_address 永远是 127.0.0.1，
            # 直接拿它判断等于「线上也放行」。必须看 nginx 写的真实 IP 头。
            # nginx 每次都覆盖 X-Real-IP，外部伪造不了。
            ip = (self.headers.get("X-Real-IP") or "").strip()
            if not ip:
                ip = (self.client_address[0] or "") if self.client_address else ""
            return ip in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

        tok = self.headers.get("X-YZ-Token") or ""
        try:
            p, sig = tok.split(".", 1)
            payload = json.loads(base64.urlsafe_b64decode(p + "==").decode("utf-8"))
            want = hmac.new(PROXY_SECRET.encode("utf-8"), ("proxy:" + p).encode("utf-8"), hashlib.sha256).digest()
            sig_want = base64.urlsafe_b64encode(want).rstrip(b"=").decode("utf-8")
            if not hmac.compare_digest(sig, sig_want):
                return False
            return time.time() * 1000 < float(payload.get("exp", 0))
        except Exception:
            return False

    def _send(self, obj, code=200):
        out = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        _o = self._cors_origin()
        if _o:
            self.send_header("Access-Control-Allow-Origin", _o)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-YZ-Token")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def _send_raw(self, raw, code=200, ctype="application/json"):
        """透传上游原始响应（文本/字节），用于 /deepseek 转发，保持与 DeepSeek 一致的错误结构。"""
        out = raw.encode("utf-8") if isinstance(raw, str) else raw
        self.send_response(code)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        _o = self._cors_origin()
        if _o:
            self.send_header("Access-Control-Allow-Origin", _o)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-YZ-Token")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def _err_json(self, msg, code):
        self._send_raw(json.dumps({"error": {"message": msg}}, ensure_ascii=False), code)

    def do_OPTIONS(self):
        self._send({"ok": True})

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        t0 = time.time()
        try:
            if parsed.path == "/health":
                # 健康检查：返回版本与能力清单，前端据此判断代理是否完整可用
                self._send({
                    "ok": True,
                    "name": "yanzi-outdoor-proxy",
                    "version": "2.0.0",
                    "routes": ["/health", "/weather", "/train", "/tickets", "/price", "/cheapest", "/deepseek/chat/completions"],
                    "kb": {"routes": len(_KB.get("routes", {})), "file": os.path.basename(KB_FILE)},
                    "auth": {"proxyToken": bool(PROXY_SECRET)},
                    "time": time.strftime("%Y-%m-%d %H:%M:%S"),
                })
            elif parsed.path == "/weather":
                _w = self.api_weather()
                trace("weather", loc=qs.get("loc", [""])[0], ok=_w.get("ok"),
                      name=((_w.get("location") or {}).get("name") or ""),
                      ms=int((time.time() - t0) * 1000), err=(_w.get("error") or "")[:60])
                self._send(_w)
            elif parsed.path == "/train":
                date = qs.get("date", [datetime.date.today().strftime("%Y-%m-%d")])[0]
                code = qs.get("code", [""])[0]
                if not code:
                    self._send({"ok": False, "error": "缺少 code 参数，例如 /train?code=G101"}, 400)
                    return
                _, err = valid_date(date)
                if err:
                    self._send({"ok": False, "error": err}, 400)
                    return
                self._send(query_train_code(code, date))
            elif parsed.path == "/tickets":
                date = qs.get("date", [datetime.date.today().strftime("%Y-%m-%d")])[0]
                fr = qs.get("from", [""])[0]
                to = qs.get("to", [""])[0]
                if not fr or not to:
                    self._send({"ok": False, "error": "缺少 from / to 参数"}, 400)
                    return
                _, err = valid_date(date)
                if err:
                    self._send({"ok": False, "error": err}, 400)
                    return
                res = query_tickets(fr, to, date)
                # 12306 直连失败（限流/无数据/异常）→ 聚合数据兜底，保证"查车次"永远有结果
                if not res.get("ok"):
                    juhe = _juhe_query(fr, to, date)
                    if juhe.get("ok"):
                        juhe["note"] = "12306 直连本次未取到数据，已自动切换「聚合数据」查询"
                        res = juhe
                    else:
                        res["fallbackError"] = juhe.get("error")
                        if "限流" in str(res.get("error") or ""):
                            _bg_requery("tickets", fr, date, to=to)
                if res.get("ok"):
                    pass
                # 今天查空（trains 空或"没查到车次"）→ 班次多半已全部发出：自动改查明天并明确标注
                _empty_today = (((res.get("ok") and not res.get("trains"))
                                or (not res.get("ok") and "没查到车次" in str(res.get("error") or "")))
                                or res.get("emptyToday"))
                _empty_today = _empty_today and not res.get("transfers") and not res.get("split")
                if _empty_today and date == datetime.date.today().strftime("%Y-%m-%d"):
                    try:
                        tmr = (datetime.date.today() + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
                        res2 = query_tickets(fr, to, tmr, record=False)
                        if res2.get("ok") and res2.get("trains"):
                            res2["note"] = ("今天（%s）已无可乘班次（可能已全部发出，现在 %s），"
                                            "已自动改查明天 %s 的班次；如需其他日期请直接告诉我。"
                                            % (date, datetime.datetime.now().strftime("%H:%M"), tmr))
                            res = res2
                    except Exception:
                        pass
                trace("tickets", **{"from": fr, "to": to, "date": date, "ok": res.get("ok"),
                                    "count": res.get("count"), "src": res.get("source"),
                                    "cached": bool(res.get("cachedNote")), "refDate": res.get("refDate") or "",
                                    "transfers": len(res.get("transfers") or []), "split": bool(res.get("split")),
                                    "ms": int((time.time() - t0) * 1000), "err": (res.get("error") or "")[:80]})
                self._send(res)
            elif parsed.path == "/price":
                # 单趟车票价（前端懒加载用）：走票价缓存，未命中才发 1 次 12306 请求
                g = lambda k: (qs.get(k, [""])[0] or "").strip()
                train = {"trainNo": g("trainNo"), "fromNo": g("fromNo"),
                         "toNo": g("toNo"), "seatTypes": g("seatTypes"), "code": g("code")}
                date = g("date")
                if not (train["trainNo"] and train["fromNo"] and train["toNo"] and date):
                    self._send({"ok": False, "error": "缺少 trainNo/fromNo/toNo/date 参数"}, 400)
                    return
                _, err = valid_date(date)
                if err:
                    self._send({"ok": False, "error": err}, 400)
                    return
                prices = query_price(train, date, getter=_http_tls)
                labels = ["二等座", "一等座", "商务/特等", "无座"] \
                    if train["code"][:1] in ("G", "D", "C") else ["硬座", "硬卧", "软卧", "无座"]
                keys = PRICE_KEYS_HIGH if train["code"][:1] in ("G", "D", "C") else PRICE_KEYS_NORMAL
                out = {}
                for label, candidates in zip(labels, keys):
                    for pk in candidates:
                        if pk in prices:
                            out[label] = prices[pk]
                            break
                self._send({"ok": True, "code": train["code"], "date": date, "prices": out})
            elif parsed.path == "/cheapest":
                date = qs.get("date", [datetime.date.today().strftime("%Y-%m-%d")])[0]
                raw = qs.get("q", [""])[0]
                if not raw:
                    self._send({"ok": False, "error": "缺少 q 参数，例如 /cheapest?q=从成都到大理最便宜的方案"}, 400)
                    return
                _, err = valid_date(date)
                if err:
                    self._send({"ok": False, "error": err}, 400)
                    return
                res = query_cheapest(raw, date)
                if not res.get("ok") and "限流" in str(res.get("error") or ""):
                    # 失败即挂后台重试：撞上放行窗口后缓存自动填满，用户再问就能查到
                    _bg_requery("cheapest", raw, date)
                # 今天查空 → 班次多半已全部发出：自动改查明天（与 /tickets 同款兜底）
                _err_txt = str(res.get("error") or "")
                _empty_today = ((not res.get("ok")) and ("没有查到可购票" in _err_txt or "没查到车次" in _err_txt)) \
                    or (res.get("ok") and res.get("directCount") == 0 and res.get("transferCount") == 0)
                if _empty_today and date == datetime.date.today().strftime("%Y-%m-%d"):
                    try:
                        tmr = (datetime.date.today() + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
                        res2 = query_cheapest(raw, tmr)
                        if res2.get("ok"):
                            res2["note"] = ("今天（%s）已无可乘班次（可能已全部发出），已自动改查明天 %s 的比价；"
                                            "如需其他日期请直接告诉我。" % (date, tmr))
                            res = res2
                    except Exception:
                        pass
                trace("cheapest", **{"from": res.get("fromQuery"), "to": res.get("toQuery"), "date": date,
                                     "ok": res.get("ok"), "direct": res.get("directCount"),
                                     "transfers": res.get("transferCount"), "split": bool(res.get("split")),
                                     "best": ((res.get("best") or {}).get("kind") or ""),
                                     "ms": int((time.time() - t0) * 1000), "err": (res.get("error") or "")[:80]})
                self._send(res)
            else:
                self._send({"ok": False, "error": "not found"}, 404)
        except urllib.error.HTTPError as e:
            hint = ""
            if e.code == 401:
                hint = "（密钥未配置或已失效：请把和风天气 Key 填入 agent/qweather_key.txt、聚合数据 Key 填入 agent/juhe_key.txt，填好刷新页面即生效）"
            self._send({"ok": False, "error": "上游接口错误 %s %s" % (e.code, hint)}, 502)
        except Exception as e:
            self._send({"ok": False, "error": "服务异常: %s" % e}, 502)

    def _resolve_loc(self, loc):
        """把地点名或经纬度解析为 location 对象。loc 支持：
           - 地名：五台山 / 徐州 / 济南
           - 经纬度：经度,纬度 如 117.28,34.20
        返回 (loc_id, loc_name, loc_adm) 或抛 ValueError。"""
        loc = (loc or "").strip()
        if not loc:
            return XZ_LOC, "徐州", "江苏省徐州市"
        # 经纬度格式：两个数字用逗号分隔（经度,纬度）
        m = re.match(r"^\s*(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)\s*$", loc)
        if m:
            lon, lat = m.group(1), m.group(2)
            try:
                rev = json.loads(http_get(
                    QWEATHER_HOST + "/geo/v2/city/lookup?location="
                    + urllib.parse.quote(lon + "," + lat) + "&key=" + get_qweather_key() + "&number=1"))
            except urllib.error.HTTPError as e:
                raise ValueError("定位查询失败（HTTP %s）" % e.code)
            hits = rev.get("location") or []
            if not hits:
                raise ValueError("当前位置附近没有可用的天气数据，请手动输入城市或景区名")
            hit = hits[0]
            return str(hit["id"]), hit.get("name", "当前位置"), (hit.get("adm1", "") or "") + (hit.get("adm2", "") or "")
        try:
            lookup = json.loads(http_get(
                QWEATHER_HOST + "/geo/v2/city/lookup?location="
                + urllib.parse.quote(loc) + "&key=" + get_qweather_key() + "&number=1"))
        except urllib.error.HTTPError:
            raise ValueError("没认出地点「%s」，请用城市或景区名，如 五台山 / 济南" % loc)
        hits = lookup.get("location") or []
        if not hits:
            raise ValueError("没认出地点「%s」，请用城市或景区名，如 五台山 / 济南" % loc)
        hit = hits[0]
        return str(hit["id"]), hit.get("name", loc), (hit.get("adm1", "") or "") + (hit.get("adm2", "") or "")

    def api_weather(self):
        if not get_qweather_key():
            return {"ok": False, "error": "天气服务未配置：请在 proxy.py 同目录创建 qweather_key.txt 并填入和风天气 Key。"}
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        loc = (qs.get("loc", [""])[0] or "").strip()
        try:
            loc_id, loc_name, loc_adm = self._resolve_loc(loc)
        except ValueError as e:
            return {"ok": False, "error": str(e)}
        now = json.loads(http_get(
            QWEATHER_HOST + "/v7/weather/now?location=" + loc_id + "&key=" + get_qweather_key()))
        d7 = json.loads(http_get(
            QWEATHER_HOST + "/v7/weather/7d?location=" + loc_id + "&key=" + get_qweather_key()))
        # 逐小时预报（未来 24h）
        hourly = []
        try:
            h24 = json.loads(http_get(
                QWEATHER_HOST + "/v7/weather/24h?location=" + loc_id + "&key=" + get_qweather_key()))
            hourly = h24.get("hourly", [])
        except Exception:
            hourly = []
        # 日出日落（未来几天）
        sun = []
        try:
            astro = json.loads(http_get(
                QWEATHER_HOST + "/v7/astronomy/sun?location=" + loc_id + "&key=" + get_qweather_key()
                + "&date=" + datetime.date.today().strftime("%Y%m%d")))
            sun = astro.get("sunrise", "") or ""
            sunset = astro.get("sunset", "")
            if sunset:
                sun = [sun, sunset] if isinstance(sun, str) else sun
        except Exception:
            sun = []
        return {
            "ok": True,
            "location": {"id": loc_id, "name": loc_name, "adm": loc_adm},
            "query": loc or "徐州",
            "updateTime": now.get("updateTime", ""),
            "now": now.get("now", {}),
            "daily": d7.get("daily", []),
            "hourly": hourly,
            "sun": sun,
        }

    def _proxy_deepseek(self):
        """POST /deepseek/chat/completions 透传：
        优先读环境变量 DEEPSEEK_KEY（本地兜底 config.txt），在服务端拼接 Authorization，把前端请求体原样转发到
        https://api.deepseek.com/chat/completions，并原样返回。支持 stream:true 的 SSE 逐块透传
        （逐行 readline + flush，不整包缓存），前端全程不持有密钥。
        设置 YZ_PROXY_SECRET 后，本通道还要求后端签发的短时效口令（防外站白嫖）。"""
        if not self._check_token():
            self._err_json("AI 通道口令无效或已过期。口令由网站服务（3000 端口）签发：请确认 server 已启动，然后刷新页面重试", 403)
            return
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            self._err_json("请求体不是合法 JSON", 400)
            return
        try:
            key = load_key()
        except Exception:
            self._err_json("未找到 config.txt，请把完整 DeepSeek Key 填进去。", 500)
            return

        stream = bool(body.get("stream"))
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            "https://api.deepseek.com/chat/completions",
            data=payload,
            headers={
                "Authorization": "Bearer " + key,
                "Content-Type": "application/json",
                "Accept": "text/event-stream" if stream else "application/json",
            },
            method="POST",
        )
        _t0 = time.time()
        try:
            upstream = urllib.request.urlopen(req, timeout=300, context=SSL_CTX)
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "ignore")
            trace("ai", model=body.get("model"), stream=stream, ok=False, code=e.code,
                  ms=int((time.time() - _t0) * 1000), err=detail[:120])
            self._send_raw(detail, e.code, "application/json")
            return
        except Exception as e:
            self._err_json("上游连接失败: %s" % e, 502)
            return

        status = upstream.getcode()
        if stream:
            # 流式 SSE：逐行透传，关闭 Nginx 缓冲，靠连接关闭界定 body 长度
            self.protocol_version = "HTTP/1.1"
            self.send_response(status)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Accel-Buffering", "no")
            _o = self._cors_origin()
            if _o:
                self.send_header("Access-Control-Allow-Origin", _o)
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            try:
                while True:
                    line = upstream.readline()
                    if not line:
                        break
                    self.wfile.write(line)
                    self.wfile.flush()
            except Exception:
                pass
            finally:
                upstream.close()
        else:
            data = upstream.read()
            upstream.close()
            _m = ""
            try:
                _j = json.loads(data.decode("utf-8", "ignore"))
                _m = ((_j.get("choices") or [{}])[0].get("message") or {}).get("content", "")[:60]
            except Exception:
                pass
            trace("ai", model=body.get("model"), stream=stream, ok=True, code=status,
                  ms=int((time.time() - _t0) * 1000), reply=_m)
            self._send_raw(data.decode("utf-8", "ignore"), status, "application/json")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/trace":
            # 前端每轮对话打一条：用户问了什么、选了哪个模型、调了哪些工具。
            # 代理侧的 trace 只能看到"数据被查了"，看不到"模型压根没调工具"。
            try:
                n = int(self.headers.get("Content-Length", 0) or 0)
                body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
            except Exception:
                body = {}
            safe = {}
            for k in ("ev", "q", "model", "tools", "cards", "ms", "ok", "err"):
                if k in body:
                    safe[k] = str(body.get(k))[:120]
            trace("turn", **safe)
            self._send({"ok": True})
            return
        if parsed.path == "/deepseek/chat/completions":
            self._proxy_deepseek()
            return
        if parsed.path != "/chat":
            self._send({"ok": False, "error": "not found"}, 404)
            return
        length = int(self.headers.get("Content-Length", 0))
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            messages = body.get("messages", [])
            if not messages:
                raise ValueError("empty messages")
        except Exception as e:
            self._send({"ok": False, "error": "请求格式错误: %s" % e}, 400)
            return
        try:
            key = load_key()
        except Exception:
            self._send({"ok": False, "error": "未找到 config.txt，请把完整 DeepSeek Key 填进去。"}, 500)
            return
        payload = json.dumps({
            "model": MODEL,
            "input": messages,
            "tools": [{"type": "web_search"}],
        }).encode("utf-8")
        req = urllib.request.Request(
            API_URL, data=payload,
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=120, context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            answer = ""
            if "output" in data:
                for item in data["output"]:
                    for c in item.get("content", []):
                        if "text" in c:
                            answer += c["text"]
            elif "choices" in data:
                answer = data["choices"][0]["message"]["content"]
            if not answer:
                self._send({"ok": False, "error": "DeepSeek 返回为空，请重试。"}, 502)
            else:
                self._send({"ok": True, "answer": answer})
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "ignore")
            try:
                detail = json.loads(detail).get("error", {}).get("message", detail)
            except Exception:
                pass
            self._send({"ok": False, "error": "DeepSeek 返回错误 (%s): %s" % (e.code, detail)}, 502)
        except Exception as e:
            self._send({"ok": False, "error": "网络请求失败: %s" % e}, 502)

    def log_message(self, fmt, *args):
        sys.stdout.write("[proxy %s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))


if __name__ == "__main__":
    # 端口自愈：优先用 YANZI_PORT，被占用则依次尝试 8899/8901/8902/8903
    ports = []
    if os.environ.get("YANZI_PORT"):
        ports.append(int(os.environ["YANZI_PORT"]))
    for p in (8899, 8901, 8902, 8903):
        if p not in ports:
            ports.append(p)

    server = None
    bound_port = None
    for p in ports:
        try:
            server = ThreadingHTTPServer((HOST, p), Handler)
            bound_port = p
            break
        except OSError as e:
            print("[跳过] 端口 %s 不可用（%s），尝试下一个..." % (p, e))
            server = None
    if server is None:
        print("错误：8899/8901/8902/8903 全部被占用，无法启动。请先关闭旧代理窗口。")
        sys.exit(1)

    print("=" * 48)
    print("燕子户外本地代理已启动：http://%s:%s" % (HOST, bound_port))
    print("能力：/health 健康检查 · /weather 天气 · /train 车次时刻")
    print("      /tickets 站站余票 · /cheapest 最便宜方案 · /deepseek 对话透传")
    print("      KB 线路知识库已启用：热门线路每天 6 点预刷新，热门问题秒回")
    print("AI 通道口令校验：%s" % ("开启（口令由 3000 端口的网站服务签发）" if PROXY_SECRET else "关闭（本地开发模式）"))
    print("前端会自动发现本端口，无需手动配置。请保持本窗口打开。")
    print("=" * 48)
    try:
        threading.Thread(target=_kb_warmup_loop, daemon=True, name="kb-warmup").start()
    except Exception as e:
        print("[KB] 预热线程启动失败（不影响其他功能）：%s" % e)
    server.serve_forever()
