# 燕子户外 · 项目规范（合并版）

> 由五份 `AGENTS.md`（根 / `public/` / `public/map/` / `server/` / `agent/`）合并去重而来，供通读。
> 在具体目录里干活时，优先读那一级的 `AGENTS.md`，它更聚焦。

---

## 0. 速览

徒步路线与周末出行站点。三层结构，边界很硬：

```
public/     纯静态站点，无构建、无打包、无前端依赖
server/     Express + better-sqlite3，托管 public/ 并提供全部 API
agent/      Python 数据代理（12306 / 和风天气 / DeepSeek），只听 127.0.0.1:8899
```

线上：nginx → Node(3000) → 静态文件 + API；Python 代理不对外。

---

## 1. 全局硬约束

违反会出事，没有例外：

1. **前端不加构建步骤。** 没有 webpack / vite / npm 前端依赖，浏览器直接加载 `.js`。
2. **密钥只放服务端。** `server/.env`、`server/config.json`、`agent/config.txt` 里的值不进前端、不进仓库。
3. **`.env*` / `*.db` / `*_key.txt` / `_anchor/` 永不提交。** 提交前跑 `git status` 看一眼。
4. **不往 SQLite 塞大图。** 头像走 data URL 且限 350KB；其他图片走文件系统。
5. **改完写中文注释。** 注释记"为什么这么写"（尤其踩过的坑），不是复述代码。

---

## 2. 关键文件

| 路径 | 作用 |
|---|---|
| `public/assets/js/layout.js` | **导航与页脚唯一来源**，改菜单只改这里 |
| `public/assets/css/style.css` | 全站设计系统，所有页面样式都在这一个文件 |
| `public/assets/js/main.js` | 导航滚动、移动端菜单、`.rv` 淡入，**每页必引** |
| `public/assets/js/auth.js` | 登录态与鉴权请求封装 `YZAuth.api()` |
| `server/index.js` | 全部路由，单体，4000+ 行 |
| `server/db.js` | 表结构与预编译语句 |
| `agent/proxy.py` | 数据代理，单文件，只用标准库 |

---

## 3. 起服务

```bash
cd server && node index.js        # http://localhost:3000
```

Windows 优先 `server/start-node.bat`（带守护循环）。bat 里的 node 是绝对路径，版本目录会变，失效时报 `exit 127`，改一下即可。

启动后自己探 `127.0.0.1:8899/health`，失联就尝试拉起 `agent/proxy.py`。

---

## 4. 前端（`public/`）

### 4.1 页面模板

照 `wall.html` 抄，别自己发明：

```html
<head>
  <link rel="stylesheet" href="assets/fonts/fonts.css">
  <link rel="stylesheet" href="assets/css/style.css?v=1017">
  <script src="assets/js/layout.js?v=1025"></script>   <!-- head -->
</head>
<body class="xxx-page">
<div class="sentinel"></div>
<div id="yz-nav"></div><script>YzLayout.nav();</script>

<main>
  <section class="page-hero">…</section>
  <section class="wrap">…</section>
</main>

<div id="yz-foot"></div><script>YzLayout.foot();</script>

<script src="assets/js/main.js?v=1007"></script>        <!-- 底部，必须有 -->
<script src="assets/js/xxx.js?v=1"></script>
</body>
```

### 4.2 设计系统

全站变量在 `style.css` 顶部的 `:root`，**别另起变量**：

```css
--bg: #0a0e0c        --bg-2: #0f1512      --card: #121a16
--ink: #ece7dc       --ink-dim: #9aa39b   --ink-faint: #7d867f
--accent: #e8703a    /* 曙橙，全站唯一强调色 */
--serif: "Noto Serif SC"   标题
--sans: "Space Grotesk" + 中文回退   正文
```

**只有一个强调色**。圆角固定：卡片 20px、输入 12px、按钮全圆。

组件：`.wrap` `.page-hero` `.ghost-bg` `.btn/.btn-primary/.btn-ghost` `.chip` `.rv` `.section`

### 4.3 JS 规范

```js
/* 中文说明：干什么、为什么这么写 */
(function () {
  "use strict";
  var x = 1;                 // 用 var
  function foo() { … }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else { boot(); }
})();
```

- IIFE + `"use strict"`，不污染全局
- 全局只挂 `YzLayout`、`YZAuth`
- 不用 `import/export`（没有打包器）
- `async/await` 可以，但接口优先走 `YZAuth.api()`
- 原生 `querySelector`，不引 jQuery

### 4.4 调接口

```js
YZAuth.api("/api/messages", { method: "POST", body: JSON.stringify({ text }) })
  .then(function (res) { if (res.error) { … } });

YZAuth.requireLogin(function () { /* 登录后才执行 */ });
YZAuth.user      // { id, phone(脱敏), nick_name, ava_color, avatar } 或 null
YZAuth.ready     // Promise
```

自动带 `Content-Type` 和 `Authorization: Bearer <token>`。

### 4.5 子目录

| 目录 | 说明 |
|---|---|
| `assets/css/` | 只有 `style.css`，按 `/* ---- 分区 ---- */` 组织 |
| `assets/js/` | `layout.js` / `main.js` / `auth.js` |
| `assets/img/` | 摄影图，按用途命名 `route-*.jpg`、`season-*.jpg` |
| `map/` | 山河舆图子站，**独立**一套 JS/CSS/字体 |
| `agent/` | AI 行程助手前端，`vendor/` 里的 SDK 不要动 |

---

## 5. 地图子站（`public/map/`）

对外地址是 **`/map.html`**（`server/index.js` 做了 sendFile），实际文件 `public/map/index.html`。

### 5.1 与主站的区别

| | 主站 | 子站 |
|---|---|---|
| JS 语法 | ES5：`var` + `function` | **现代**：`let` / `const` / `async` / 模板字符串 |
| 样式 | 共用 `style.css` | 自带 `map/css/style.css` |
| 字体 | 共用 | 自带 |
| 依赖 | 零依赖 | echarts（本地 `lib/`） |
| 导航 | `YzLayout.nav()` | 自己一套 |

**两边语法不要互相污染。**

### 5.2 脚本顺序不能调

```html
lib/echarts.min.js → js/api.js → js/docx.js → js/map.js → js/panel.js → js/poster.js
```

| 文件 | 职责 |
|---|---|
| `api.js` | 所有 fetch 封装；AI 请求带 `AbortController` |
| `map.js` | echarts 实例、渲染、下钻 |
| `panel.js` | 信息面板、tab |
| `poster.js` | 分享海报 |
| `docx.js` | 导出文档 |

### 5.3 接口与数据

```
GET  /map-api/geo/:adcode?full=1     行政区边界
GET  /map-api/health
POST /map-api/travel                 AI 攻略
```

| 目录 | 内容 | 入库 |
|---|---|---|
| `server/map/geo/` | 边界 GeoJSON（18MB） | ✅ |
| `server/map/cache/` | 上游结果缓存，`router.js` 按需写盘 | ❌ 已忽略 |
| `server/map/knowledge/` | 景区知识库 md，供 RAG | ✅ |

### 5.4 省额度

```js
let _travelCtl = null;
if (_travelCtl) _travelCtl.abort();   // 切 tab / 地区先掐掉旧的
```

**必须保留**——用户快速切地区时不掐旧请求等于白烧额度。新加 AI 请求照此写。

---

## 6. 后端（`server/`）

### 6.1 配置

| 来源 | 内容 |
|---|---|
| `server/.env` | 密钥（**不入库**），模板 `.env.example` |
| `server/config.json` | 非敏感配置（**不入库**），模板 `config.example.json` |
| 环境变量 | 优先级最高，`YZ_PROD=1` 时缺 JWT 密钥拒绝启动 |

必填：`YZ_JWT_SECRET`（≥32 位）、`YZ_PROXY_SECRET`、`DEEPSEEK_KEY`。

生成：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

### 6.2 数据表

| 表 | 用途 |
|---|---|
| `users` | 账号：phone、nick_name、avatar、ava_color |
| `otp_codes` | 验证码，存 hash |
| `posts` | 拼队帖 |
| `joins` | 报名关系 |
| `messages` | 留言墙 |
| `echoes` | 留言回声，按 device 去重 |
| `reports` | 举报 |
| `chats` | 私聊 |

语句在 `db.js` 里 `db.prepare()` 预编译后导出为 `stmts.xxx`，**不在路由里现拼 SQL**。

### 6.3 路由

```
POST   /api/auth/send-code        POST   /api/auth/login
GET    /api/me                    PATCH  /api/me
GET    /api/me/stats

GET    /api/posts                 POST   /api/posts
PUT    /api/posts/:id             DELETE /api/posts/:id
POST   /api/posts/:id/join        DELETE /api/posts/:id/join
GET    /api/posts/:id/joins       GET    /api/posts/:id/contact

GET    /api/messages              POST   /api/messages
POST   /api/messages/:id/echo     DELETE /api/messages/:id
POST   /api/report

POST   /api/chats/with            GET    /api/chats
GET    /api/chats/unread          GET    /api/chats/:id/messages
POST   /api/chats/:id/messages

GET    /api/proxy-token           POST   /api/ai/chat
GET    /map.html                  GET    /health
```

### 6.4 两种鉴权，别混

1. **用户态** —— `auth` 中间件校验 `Authorization: Bearer <JWT>`，通过后 `req.user`。
2. **代理口令** —— `verifyProxyToken()` 校验 `X-YZ-Token` 的 HMAC，**不涉及身份**，只挡白嫖。

`/api/ai/chat` 用第 2 种。2026 年出过事故：只按 IP 限流不校验身份，被人 curl 刷空了 DeepSeek 余额。这个保护不能拆。

### 6.5 限流

```js
floodCheck(key, kind, gapMs, perDay)
```

AI 通道：`('ip:'+ip, 'ai', 3000, 100)` → **每 3 秒 1 次、每天 100 次**。

超限 429。**不要为了体验放宽**，额度是真金白银。

### 6.6 AI 中继

- 白名单 `AI_MODELS`：`deepseek-chat` / `deepseek-reasoner` / `deepseek-v4-pro` / `deepseek-flash`
- **`deepseek-flash` 支持图片输入**（OpenAI 兼容 `image_url` 块），单图最多 384 token
- `messages` 原样透传，前端可发多模态块
- `aiMemo` 缓存：按 `sha256(model+messages+参数)` 去重，并发同请求后来者排队复用
- 超时 60s，网络错误重试 1 次，4xx 不重试（避免重复计费）

### 6.7 静态托管

`express.static('public')`。新页面放 `public/` 即可，不用注册路由；只有**改写路径**才加 `app.get`（如 `/map.html`）。

---

## 7. 数据代理（`agent/`）

单文件 `proxy.py`，只用标准库 `http.server`，听 `127.0.0.1:8899`。

```
浏览器 → Node(3000) → proxy(8899) → 外部服务
```

启动：`start-proxy.bat` 或 `python proxy.py`。

| 接口 | 作用 |
|---|---|
| `/health` | 健康检查，Node 靠它判存活 |
| `/weather` | 和风天气 |
| `/train` `/tickets` `/price` `/cheapest` | 车票相关 |
| `/trace` | 运行轨迹（调试） |
| `/deepseek/chat/completions` | DeepSeek 转发 |

### 7.1 密钥文件（全部不入库）

`config.txt`、`proxy_secret.txt`、`juhe_key.txt`、`qweather_key.txt`

`proxy_secret.txt` 缺失 = **关闭校验**，历史上正是这样被刷空额度，别让它缺。

### 7.2 云端兜底

```python
_REMOTE_BASE = os.environ.get("YZ_REMOTE_BASE", "").strip()
```

- 默认**空**：不启用（仓库里不写死公网地址）
- 本地要第二出口：`YZ_REMOTE_BASE=http://你的云端地址`
- 云端本机部署：故意留空，避免自己调自己

触发条件：本机被 12306 风控且无缓存时转给云端同款代理，返回结构一致，前端无感。限速 1.1s/次（云端 nginx 2r/s）。

### 7.3 写代码的规矩

- **只用标准库**，需要 HTTP 用 `urllib`，并发用 `threading`，别 pip install
- **单文件**，按 `# ===== 分区 =====` 组织
- 异常一律兜住，返回 `ok:false` 而不是 500
- 日志不带密钥，打印 URL 时把 key 打码

### 7.4 缓存（不入库）

`.price_cache.json`、`.ticket_cache.json`、`.stations.json`、`trace.jsonl`

---

## 8. 已知的坑

| 现象 | 原因 / 解法 |
|---|---|
| 页面标题区整块空白 | `.rv` 靠 `main.js` 的 IntersectionObserver 加 `.on`，漏引就永远 `opacity:0` |
| AI 接口 429 | `floodCheck` 限流：3 秒 1 次 / 每天 100 次。被刷空额度后加的，别放宽 |
| 双击 HTML 打开报错 | `file://` 下接口全废，`layout.js` 会跳到 `localhost:3000` |
| 后台服务 `exit 127` | node 不在稳定 PATH，用绝对路径启动 |
| 地图页 404 | `/map.html` 是路由，实际文件 `public/map/index.html` |
| `git push` 报 502 / `server closed abruptly` | 代理对 `github.com` 分流坏了，换可用端口（本仓库已固定 7890） |

---

## 9. 提交前检查

- [ ] `git status` 里没有 `.env` / `config.json` / `*.db` / `*_key.txt`
- [ ] 改过的 css/js 版本号 +1
- [ ] 新页面在 `layout.js` 的 `PAGES` 里有入口，底部引了 `main.js`
- [ ] `sitemap.xml` 有对应条目
- [ ] 390px 宽度无横向滚动
- [ ] 标题层级只有一个 `<h1>`，装饰元素 `aria-hidden="true"`
- [ ] `node --check` 过一遍改动的 js

---

## 10. 不要做的事

- 不引入 React / Vue / Tailwind / 任何构建工具
- 不把 `public/` 拆成 `src → dist`
- 不为一处样式新建 css 文件，写进 `style.css` 对应分区
- 不把 `server/index.js` 拆成多个 router（现在按业务分区注释已够清晰）
- 不在路由里裸写 SQL
- 不调大 `express.json` 的 limit 来塞图片（512KB 够头像用）
- 不在前端硬编码任何密钥、口令、内网地址
- 不 `console.log` 密钥、手机号、验证码
- 不删 `.env` 里的注释，那是给下一个人看的
