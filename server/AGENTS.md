# AGENTS.md · server/（Express 后端）

单体 Express 服务，一个 `index.js` 装下所有路由，同时托管 `public/` 静态文件。

---

## 启动与配置

```bash
npm install
node index.js          # 3000 端口
```

| 配置来源 | 内容 |
|---|---|
| `server/.env` | 密钥（**不入库**）。模板见 `.env.example` |
| `server/config.json` | 非敏感配置（**不入库**）。模板见 `config.example.json` |
| 环境变量 | 优先级最高，`YZ_PROD=1` 时缺 JWT 密钥直接拒绝启动 |

必填：`YZ_JWT_SECRET`（≥32 位）、`YZ_PROXY_SECRET`、`DEEPSEEK_KEY`。

生成密钥：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

---

## 数据表（`db.js`）

| 表 | 用途 |
|---|---|
| `users` | 账号：phone、nick_name、avatar(data URL)、ava_color |
| `otp_codes` | 验证码，存 hash 不存明文 |
| `posts` | 拼队帖 |
| `joins` | 报名关系（user × post） |
| `messages` | 留言墙 |
| `echoes` | 留言的"回声"，按 device 去重 |
| `reports` | 举报 |
| `chats` | 私聊会话 |

所有语句在 `db.js` 里用 `db.prepare()` 预编译后导出为 `stmts.xxx`，**不要在路由里现拼 SQL**。

---

## 路由全貌

```
POST   /api/auth/send-code        发验证码
POST   /api/auth/login            登录，返回 JWT
GET    /api/me                    当前用户
PATCH  /api/me                    改昵称 / 头像 / 颜色
GET    /api/me/stats              个人中心计数

GET    /api/posts                 列表（支持 offset/limit 分页）
POST   /api/posts                 发帖
PUT    /api/posts/:id             改帖（仅帖主）
DELETE /api/posts/:id             删帖（仅帖主）
POST   /api/posts/:id/join        报名
DELETE /api/posts/:id/join        退出
GET    /api/posts/:id/joins       报名名单（仅帖主）
GET    /api/posts/:id/contact     帖主联系方式（仅已报名的人）

GET    /api/messages              留言墙
POST   /api/messages              发留言
POST   /api/messages/:id/echo     回声（按 device 去重）
DELETE /api/messages/:id          删（本人或管理员）
POST   /api/report                举报

POST   /api/chats/with            按用户开会话
GET    /api/chats                 会话列表
GET    /api/chats/unread          未读数
GET    /api/chats/:id/messages    历史消息
POST   /api/chats/:id/messages    发消息

GET    /api/proxy-token           签发短时效 HMAC 口令（30 分钟）
POST   /api/ai/chat               DeepSeek 中继（需口令）
GET    /map.html                  → public/map/index.html
GET    /health                    健康检查
```

---

## 鉴权

**两种，别混：**

1. **用户态** —— `auth` 中间件，校验 `Authorization: Bearer <JWT>`，通过后 `req.user` 可用。
2. **代理口令** —— `verifyProxyToken()`，校验 `X-YZ-Token` 头里 `payload.signature` 形式的 HMAC，**不涉及用户身份**，只用来挡白嫖。

`/api/ai/chat` 用的是第 2 种。原因是 2026 年出过事故：只按 IP 限流不校验身份，被人 curl 刷空了 DeepSeek 余额。这个保护不能拆。

---

## 限流

```js
floodCheck(key, kind, gapMs, perDay)
```

- AI 通道：`('ip:'+ip, 'ai', 3000, 100)` → **每 3 秒 1 次、每天 100 次**
- 发帖 / 留言等各有自己的参数

超限返回 429。**不要为了"体验"放宽**，额度是真金白银。

---

## AI 中继（`/api/ai/chat`）

- 模型白名单：`AI_MODELS`，含 `deepseek-chat` / `deepseek-reasoner` / `deepseek-v4-pro` / `deepseek-flash`
- **`deepseek-flash` 支持图片输入**（OpenAI 兼容的 `image_url` 内容块），单图最多 384 token
- `messages` 原样透传，所以前端可以发多模态块
- 有 `aiMemo` 缓存：按 `sha256(model+messages+参数)` 去重，并发生成同一请求时后来者排队复用结果
- 超时 60s，网络类错误重试 1 次，4xx 不重试（避免重复计费）

---

## 静态托管

```js
express.static('public')
app.get('/map.html', …sendFile('public/map/index.html'))
```

新页面放 `public/` 就行，不用注册路由。只有**改写路径**的需求才加 `app.get`。

---

## 代理自愈

启动后每 30 秒探一次 `127.0.0.1:8899/health`，失联就尝试拉起 `agent/proxy.py`。找不到 python 只 warn，不退出。

`/deepseek/*` 请求会被转发到 `127.0.0.1:8899`，所以 agent 那边挂了，AI 助手页会一起挂。

---

## 不要做的事

- 不拆成多个 router 文件 —— 现在按业务分区注释已经很清晰，拆了反而难找
- 不在路由里裸写 SQL
- 不把 `express.json` 的 limit 调大来塞图片（现在是 512KB，够头像用）
- 不 `console.log` 密钥、手机号、验证码
- 不删 `.env` 里的注释 —— 那是给下一个人看的

---

## 提交前

- [ ] `node -c` 等价检查：`node --check index.js`
- [ ] 确认 `git status` 里没有 `.env` / `config.json` / `*.db`
- [ ] 新接口要么挂 `auth`，要么有明确理由不挂，并写进注释
