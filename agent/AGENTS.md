# AGENTS.md · agent/（Python 数据代理）

单文件 `proxy.py`，**不引第三方 Web 框架**（只用标准库 `http.server`），跑在 `127.0.0.1:8899`，只给本机的 Node 用。

---

## 它解决什么

12306、和风天气、聚合数据这些外部服务，Key 不能进前端，而且 12306 会按出口 IP 做风控。所以放一个本地代理：

```
浏览器 → Node(3000) → python proxy(8899) → 外部服务
```

外网访问不到 8899，nginx 只暴露 Node。

---

## 启动

```bash
start-proxy.bat            # Windows
python proxy.py            # 通用
```

Node 启动后会自己检测 8899，挂了会尝试拉起（见 `server/index.js` 的 guard 逻辑）。

---

## 接口

| 路径 | 作用 |
|---|---|
| `/health` | 健康检查，Node 靠它判断存活 |
| `/weather` | 和风天气 |
| `/train` | 车次查询 |
| `/tickets` | 余票 |
| `/price` | 票价 |
| `/cheapest` | 最省钱的组合 |
| `/trace` | 智能体运行轨迹（调试用） |
| `/deepseek/chat/completions` | DeepSeek 转发，供 AI 助手页用 |

Node 侧用固定前缀转发，路径保持一致。

---

## 密钥

全在纯文本文件里，**一律不入库**（`.gitignore` 已覆盖）：

| 文件 | 内容 |
|---|---|
| `config.txt` | 代理共享密钥 |
| `proxy_secret.txt` | `/deepseek` 的 HMAC 校验密钥 |
| `juhe_key.txt` | 聚合数据 |
| `qweather_key.txt` | 和风天气 |

`proxy_secret.txt` 缺失 = **关闭校验**。历史上正是这样被白嫖刷空了 DeepSeek 余额，别让它缺失。

---

## 云端兜底

```python
_REMOTE_BASE = os.environ.get("YZ_REMOTE_BASE", "").strip()
```

- 默认**空**：不启用兜底（仓库里不写死任何公网地址）
- 本地开发要用第二出口：`YZ_REMOTE_BASE=http://你的云端地址`
- 云端本机部署：故意留空，避免自己调自己

触发条件：本机被 12306 风控且无缓存时，把同一查询转给云端同款代理，返回结构必须和本地一致，前端无感。限速 1.1s/次（云端 nginx 是 2r/s）。

---

## 缓存

| 文件 | 内容 |
|---|---|
| `.price_cache.json` | 票价缓存 |
| `.ticket_cache.json` | 余票缓存 |
| `.stations.json` | 车站字典（169KB，本地生成） |
| `trace.jsonl` | 调用轨迹，只追加 |

这些都是运行时产物，已在 `.gitignore` 里，**不要提交**。

---

## 写代码的规矩

- **只用标准库。** 需要 HTTP 就 `urllib`，需要并发就 `threading`，别 pip install
- **单文件。** 沿用一个 `proxy.py`，按 `# ===== 分区 =====` 组织
- **中文注释写清楚"为什么"。** 尤其是绕过风控、限速、重试间隔这类决定，都是试出来的
- **异常一律兜住。** 外部服务超时/风控/返回脏数据时，返回 `ok:false` 而不是 500
- **日志不带密钥。** 打印 URL 时把 key 参数打码

---

## 检查

```bash
python -c "import ast; ast.parse(open('proxy.py',encoding='utf-8').read())"
curl -s http://127.0.0.1:8899/health     # 期望 {"ok": true, ...}
```

---

## 部署

`deploy/` 里有 systemd 单元和部署脚本。生产环境用 systemd 常驻，`Environment=` 里注入 `YZ_REMOTE_BASE`（云端留空）。

细节见 `部署说明.txt`。
